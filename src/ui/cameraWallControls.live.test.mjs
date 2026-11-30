// src/ui/cameraWallControls.live.test.mjs — LIVE ONLY (SPEC 22.5): the
// owner opens the live wall when the layer's option says so, publishes the
// mode, says NO LIVE CAMERA ON AIR (phase 'empty') without a camera, and
// keeps the still wall otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CameraWallControls } from './cameraWallControls.js';

function fakeStore() {
  const store = {
    view: null,
    connect() {},
    publish(next) {
      store.view = next;
    },
  };
  return store;
}

function fakeLayer({ liveOnly, liveTiles = [], worldTiles = [] }) {
  const calls = [];
  return {
    calls,
    getParams: () => ({ liveOnly }),
    getStats: () => ({ count: 900 }),
    liveSample: () => ({ tiles: liveTiles, bench: [], columns: 2 }),
    worldSample: () => ({ tiles: worldTiles, bench: [] }),
    openLiveWallSession: (options) => {
      calls.push(['live', options]);
      return { close: () => calls.push(['close-live']) };
    },
    openWallSession: (options) => {
      calls.push(['world', options]);
      return { close: () => calls.push(['close-world']) };
    },
    deactivateActiveCamera() {},
  };
}

const actions = { isLayerEnabled: () => true };
const TILE = {
  id: 'a',
  name: 'A',
  city: '',
  operator: 'X',
  feedType: 'mjpeg',
  daylight: true,
  sunUp: true,
};

test('liveOnly true opens the live wall and publishes mode live', async () => {
  const store = fakeStore();
  const layer = fakeLayer({
    liveOnly: true,
    liveTiles: [TILE, { ...TILE, id: 'b', feedType: 'hls' }],
  });
  const owner = new CameraWallControls({
    store,
    layer,
    documentRef: null,
    actions,
  });
  assert.equal(await owner.open(), true);
  assert.equal(layer.calls[0][0], 'live');
  assert.equal(store.view.mode, 'live');
  assert.equal(store.view.columns, 2);
  assert.equal(store.view.rows, 1);
  assert.deepEqual(
    store.view.tiles.map((t) => [t.id, t.state, t.feedType]),
    [
      ['a', 'connecting', 'mjpeg'],
      ['b', 'connecting', 'hls'],
    ],
  );
  layer.calls[0][1].onChange({
    closed: false,
    columns: 2,
    rows: 1,
    tiles: [{ ...TILE, state: 'playing', element: null }],
  });
  assert.equal(store.view.tiles[0].state, 'playing');
  owner.close();
  assert.equal(store.view, null);
  assert.deepEqual(layer.calls.at(-1), ['close-live']);
});

test('a live wall without a camera says NO LIVE CAMERA ON AIR (phase empty)', async () => {
  const store = fakeStore();
  const owner = new CameraWallControls({
    store,
    layer: fakeLayer({ liveOnly: true }),
    documentRef: null,
    actions,
  });
  assert.equal(await owner.open(), false);
  assert.equal(store.view.phase, 'empty');
  assert.equal(store.view.mode, 'live');
});

test('any other liveOnly keeps the still wall, its view unchanged, its mode world', async () => {
  for (const liveOnly of [false, undefined]) {
    const store = fakeStore();
    const layer = fakeLayer({
      liveOnly,
      worldTiles: [
        { id: 'w', name: 'W', city: '', operator: 'Y', daylight: true },
      ],
    });
    const owner = new CameraWallControls({
      store,
      layer,
      documentRef: null,
      actions,
    });
    assert.equal(await owner.open(), true);
    assert.equal(layer.calls[0][0], 'world');
    assert.equal(store.view.mode, 'world');
    assert.deepEqual(Object.keys(store.view), [
      'open',
      'phase',
      'count',
      'tiles',
    ]);
    owner.close();
  }
});

/** A layer whose live list loads until `finish()`; it tells subscribers. */
function loadingLayer(tiles) {
  const listeners = new Set();
  let pending = true;
  const calls = [];
  return {
    calls,
    getParams: () => ({ liveOnly: true }),
    getStats: () => ({ count: 2 }),
    getUIState: () => ({ catalogLoading: pending }),
    subscribe(fn) {
      listeners.add(fn);
      fn({ catalogLoading: pending });
      return () => listeners.delete(fn);
    },
    listeners,
    liveSample: () =>
      pending
        ? { tiles: [], bench: [], columns: 1, pending: true }
        : { tiles, bench: [], columns: 2 },
    openLiveWallSession: (options) => {
      calls.push(['live', options]);
      return {
        close: (how) => calls.push(['close-live', how]),
      };
    },
    selectCamera: (id) => {
      calls.push(['select', id]);
      return true;
    },
    focusCamera: () => 'focused',
    deactivateActiveCamera() {},
    finish() {
      pending = false;
      for (const fn of [...listeners]) fn({ catalogLoading: false });
    },
  };
}

function fakeIntervals() {
  const timers = new Set();
  return {
    timers,
    setInterval: (fn) => {
      const t = { fn };
      timers.add(t);
      return t;
    },
    clearInterval: (t) => timers.delete(t),
  };
}

test('a live wall opened while the list loads says LOADING (checking), never empty, and opens by itself (SPEC 22.8)', async () => {
  const store = fakeStore();
  const layer = loadingLayer([TILE, { ...TILE, id: 'b', feedType: 'hls' }]);
  const runtime = fakeIntervals();
  const owner = new CameraWallControls({
    store,
    layer,
    documentRef: null,
    actions,
    runtime,
  });
  const opening = owner.open();
  await Promise.resolve();
  assert.equal(store.view.phase, 'loading');
  assert.equal(store.view.mode, 'live');
  assert.equal(store.view.checking, true);
  assert.equal(layer.calls.length, 0);
  assert.equal(layer.listeners.size, 1);
  // The once-a-second look finds it still loading: nothing changes.
  for (const t of runtime.timers) t.fn();
  assert.equal(store.view.phase, 'loading');
  layer.finish();
  assert.equal(await opening, true);
  assert.equal(store.view.phase, 'ready');
  assert.equal(store.view.checking, false);
  assert.equal(store.view.tiles.length, 2);
  assert.equal(layer.listeners.size, 0);
  assert.equal(runtime.timers.size, 0);
  // The live session suspends the active camera.
  assert.equal(layer.calls[0][1].suspendActive, true);
  owner.destroy();
});

test('closing a wall that waits for the list stops the wait and opens nothing', async () => {
  const store = fakeStore();
  const layer = loadingLayer([TILE]);
  const runtime = fakeIntervals();
  const owner = new CameraWallControls({
    store,
    layer,
    documentRef: null,
    actions,
    runtime,
  });
  const opening = owner.open();
  await Promise.resolve();
  owner.close();
  assert.equal(await opening, false);
  assert.equal(layer.listeners.size, 0);
  assert.equal(runtime.timers.size, 0);
  layer.finish();
  assert.equal(layer.calls.length, 0);
  assert.equal(store.view, null);
});

test('close without a pick resumes the suspended camera; a pick does not', async () => {
  const store = fakeStore();
  const layer = loadingLayer([TILE, { ...TILE, id: 'b', feedType: 'hls' }]);
  layer.finish();
  const owner = new CameraWallControls({
    store,
    layer,
    documentRef: null,
    actions: {
      ...actions,
      runExplicitFocus: (activate, focus) => focus(activate()),
    },
    runtime: fakeIntervals(),
  });
  assert.equal(await owner.open(), true);
  owner.close();
  assert.deepEqual(layer.calls.at(-1), ['close-live', { resume: true }]);
  assert.equal(await owner.open(), true);
  owner.pick('b');
  const closeAt = layer.calls.findLastIndex((c) => c[0] === 'close-live');
  assert.deepEqual(layer.calls[closeAt], ['close-live', { resume: false }]);
  assert.deepEqual(layer.calls[closeAt + 1], ['select', 'b']);
  owner.destroy();
});

test('a list that never comes gives CAMERA LIST UNAVAILABLE after the wait, not NO LIVE CAMERA ON AIR', async () => {
  const store = fakeStore();
  const layer = loadingLayer([TILE]);
  const runtime = fakeIntervals();
  let clock = 0;
  const owner = new CameraWallControls({
    store,
    layer,
    documentRef: null,
    actions,
    runtime: { ...runtime, now: () => clock },
  });
  const opening = owner.open();
  await Promise.resolve();
  clock = 90_000;
  for (const t of [...runtime.timers]) t.fn();
  assert.equal(await opening, false);
  assert.equal(store.view.phase, 'unavailable');
  owner.destroy();
});
