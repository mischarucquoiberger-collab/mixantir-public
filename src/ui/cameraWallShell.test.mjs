// src/ui/cameraWallShell.test.mjs — the shell's wiring of the camera wall and
// FOLLOW THE SUN (StyleManager._initCameraWall) over a fake layer and data
// manager. Bring-up 2026-11-22: FOLLOW THE SUN pressed while the wall's own
// Cameras switch-on was still loading asked the data manager to enable
// Cameras a second time; setEnabled supersedes even a same-target request
// (src/data/lifecycle.js), so the first switch-on was cancelled (the app
// showed LOAD CANCELLED) and the layer started again. Both owners now share
// one switch-on.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { StyleManager } from './applicationShell.js';
import { useCameraWallStore } from './stores/cameraWall.js';
import { applicationPinia } from './vueRuntime.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeShell() {
  const calls = [];
  let enabled = false;
  let finish = null;
  const dataManager = {
    isEnabled: (id) => id === 'cctv' && enabled,
    setEnabled(id, on, options) {
      calls.push(['setEnabled', id, on, options?.origin]);
      return new Promise((resolve) => {
        finish = () => {
          enabled = on;
          resolve(true);
        };
      });
    },
  };
  const tiles = ['delhi', 'berlin', 'sydney'].map((id, slot) => ({
    id,
    slot,
    name: id,
    city: id,
    operator: `op-${id}`,
    daylight: true,
  }));
  const layer = {
    worldSample: () => ({ tiles, bench: [] }),
    openWallSession: () => ({ close() {} }),
    deactivateActiveCamera: () => calls.push(['deactivate']),
    selectCamera: (id) => (calls.push(['select', id]), true),
    focusCamera: (id) => (calls.push(['focus', id]), 'focused'),
    getStats: () => ({ count: tiles.length }),
  };
  // The camera-handoff channel: the real shell publishes it on every
  // explicit navigation (NavigationController._stampNavigation), the
  // patrol's own stops included.
  const handoffs = new Set();
  const handoff = () => {
    for (const listener of [...handoffs]) listener({ change: null });
  };
  const shell = {
    services: { cctvLayer: layer },
    _dataManager: dataManager,
    viewer: null,
    subscribeCameraHandoff(listener) {
      handoffs.add(listener);
      return () => handoffs.delete(listener);
    },
    _runExplicitCctvFocus(activate, focus) {
      const id = activate();
      if (!id) return false;
      handoff();
      return focus(id);
    },
    _showToast: (message) => calls.push(['toast', message]),
  };
  StyleManager.prototype._initCameraWall.call(shell);
  return { shell, calls, finish: () => finish?.(), handoff, handoffs };
}

test('FOLLOW THE SUN during the wall’s switch-on joins it: Cameras is enabled once', async (t) => {
  const { shell, calls, finish } = fakeShell();
  const store = useCameraWallStore(applicationPinia());
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
    store.connect(null);
    store.connectPatrol(null);
    store.publish(null);
    store.publishPatrol(null);
  });
  assert.equal(typeof store.controls?.open, 'function');
  assert.equal(typeof store.patrolControls?.start, 'function');
  const opening = store.controls.open();
  await tick();
  // The wall closes and the patrol starts while Cameras is still loading.
  store.controls.close();
  const starting = store.patrolControls.start();
  await tick();
  assert.deepEqual(
    calls.filter(([name]) => name === 'setEnabled'),
    [['setEnabled', 'cctv', true, 'user']],
    'one switch-on, not two',
  );
  finish();
  assert.equal(await starting, true, 'the patrol runs');
  assert.equal(await opening, false, 'the closed wall starts no session');
  assert.deepEqual(
    calls.filter(([name]) => name === 'select' || name === 'focus'),
    [
      ['select', 'delhi'],
      ['focus', 'delhi'],
    ],
  );
  assert.equal(store.patrol?.running, true);
  // Fix round (M3, the lead's decision): the closed wall still clears the
  // opening camera of its late switch-on, once, and before the patrol's
  // first stop, so the patrol's camera stays selected.
  assert.deepEqual(
    calls
      .filter(([name]) => ['deactivate', 'select'].includes(name))
      .map(([name]) => name),
    ['deactivate', 'select'],
  );
});

test('after a switch-on settles, the next request asks again', async (t) => {
  const { shell, calls, finish } = fakeShell();
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
  });
  const store = useCameraWallStore(applicationPinia());
  const first = store.controls.open();
  await tick();
  finish();
  assert.equal(await first, true);
  store.controls.close();
  // Cameras was switched off elsewhere meanwhile: a new switch-on is a new
  // request, not the settled one.
  shell._dataManager.isEnabled = () => false;
  store.controls.open();
  await tick();
  assert.equal(calls.filter(([name]) => name === 'setEnabled').length, 2);
  finish();
});

test('a flight the person starts during FOLLOW THE SUN stops it; the tour’s own stops do not', async (t) => {
  const { shell, finish, handoff, handoffs } = fakeShell();
  const store = useCameraWallStore(applicationPinia());
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
    store.publishPatrol(null);
  });
  assert.equal(handoffs.size, 1, 'the shell listens to camera handoffs');
  const starting = store.patrolControls.start();
  await tick();
  finish();
  assert.equal(await starting, true);
  assert.equal(
    shell._cameraPatrol.isRunning(),
    true,
    'its own stop counts not',
  );
  assert.equal(store.patrol?.running, true);
  // A search result, Reset view, the compass or a voice command.
  handoff();
  assert.equal(shell._cameraPatrol.isRunning(), false, 'the patrol gave way');
  assert.equal(store.patrol?.running, false, 'the pill reads LIVE again');
});

test('wiring the wall again leaves one handoff listener', (t) => {
  const { shell, handoffs } = fakeShell();
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
  });
  assert.equal(handoffs.size, 1);
  StyleManager.prototype._initCameraWall.call(shell);
  assert.equal(handoffs.size, 1, 'the earlier listener was removed');
});
