// src/ui/cameraWallControls.test.mjs — the LIVE wall's owner, against a fake
// layer, store, document and actions: it switches Cameras on only when they
// are off (and only then clears the provisional opening camera), refuses
// while another surface owns the screen, words a failed start as
// unavailable, publishes each session change, closes when the session does,
// and leaves no session, timer or observer behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import {
  CAMERA_WALL_ENABLED,
  CameraWallControls,
} from './cameraWallControls.js';
import { useCameraWallStore } from './stores/cameraWall.js';
import { EXCLUSIVE_SURFACE_CLASSES } from '../exclusiveSurfaces.js';

const PICKS = Array.from({ length: 12 }, (_, i) => ({
  id: `cam-${i}`,
  name: `Camera ${i}`,
  city: `City ${i}`,
  operator: `op-${i}`,
  lat: 10 + i,
  lon: 100 - i * 20,
  daylight: i < 8,
  sunDeg: i < 8 ? 30 : -20,
}));
const BENCH = [
  {
    id: 'bench-0',
    name: 'Bench 0',
    city: 'Bench City',
    operator: 'op-bench',
    lat: 1,
    lon: 1,
    daylight: true,
    sunDeg: 12,
  },
];

/** A store that records what the owner hands it. */
function fakeStore() {
  const store = {
    controls: null,
    view: null,
    views: [],
    connect(next) {
      store.controls = next;
    },
    publish(next) {
      store.view = next;
      store.views.push(next);
    },
  };
  return store;
}

/** A document whose body classes the test sets; MutationObserver is faked. */
function fakeDocument(classes = []) {
  const set = new Set(classes);
  const observers = new Set();
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
    }
  }
  const body = {
    classList: {
      contains: (name) => set.has(name),
    },
  };
  return {
    body,
    defaultView: { MutationObserver: FakeObserver },
    observers,
    addClass(name) {
      set.add(name);
      for (const observer of [...observers])
        observer.callback([{ type: 'attributes', attributeName: 'class' }]);
    },
  };
}

/** A layer whose wall session the test drives. */
function fakeLayer({ tiles = PICKS, bench = BENCH, count = 13348 } = {}) {
  const calls = [];
  const sessions = [];
  const layer = {
    calls,
    sessions,
    worldSample(options) {
      calls.push(['worldSample', options]);
      return { tiles: tiles.slice(), bench: bench.slice() };
    },
    openWallSession(options) {
      calls.push(['openWallSession', options]);
      const session = {
        options,
        closed: 0,
        close() {
          session.closed += 1;
        },
      };
      sessions.push(session);
      return session;
    },
    deactivateActiveCamera() {
      calls.push(['deactivateActiveCamera']);
      return true;
    },
    selectCamera(id) {
      calls.push(['selectCamera', id]);
      return true;
    },
    focusCamera(id, seconds) {
      calls.push(['focusCamera', id, seconds]);
      return 'focused';
    },
    getStats() {
      return { count };
    },
  };
  return layer;
}

/** Actions whose Cameras state the test controls. */
function fakeActions({ enabled = false, enableResult = true } = {}) {
  const calls = [];
  const state = { enabled };
  let release = null;
  const actions = {
    calls,
    state,
    hold() {
      // The next enable waits until release() is called.
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      actions._gate = gate;
      return () => release();
    },
    isLayerEnabled: () => state.enabled,
    async enableLayer() {
      calls.push(['enableLayer']);
      if (actions._gate) await actions._gate;
      if (enableResult instanceof Error) throw enableResult;
      if (enableResult !== false) state.enabled = true;
      return enableResult;
    },
    runExplicitFocus(activate, focus) {
      calls.push(['runExplicitFocus']);
      const id = activate();
      if (!id) return false;
      return focus(id);
    },
  };
  return actions;
}

function build(options = {}) {
  const store = options.store ?? fakeStore();
  const layer = options.layer ?? fakeLayer();
  const documentRef = options.documentRef ?? fakeDocument();
  const actions = options.actions ?? fakeActions();
  const controls = new CameraWallControls({
    store,
    layer,
    documentRef,
    actions,
  });
  return { store, layer, documentRef, actions, controls };
}

const names = (calls) => calls.map(([name]) => name);

test('the kill switch is on', () => {
  assert.equal(CAMERA_WALL_ENABLED, true);
});

test('it connects its commands and publishes a closed wall', () => {
  const { store, controls } = build();
  assert.equal(store.view, null);
  assert.equal(typeof store.controls.open, 'function');
  assert.equal(typeof store.controls.close, 'function');
  assert.equal(typeof store.controls.pick, 'function');
  controls.destroy();
  assert.equal(store.controls, null);
  assert.equal(store.view, null);
});

test('open publishes LOADING at once, before any wait', () => {
  const { store, controls } = build();
  const opening = controls.open();
  assert.deepEqual(store.view, {
    open: true,
    phase: 'loading',
    count: null,
    tiles: [],
  });
  return opening;
});

test('Cameras off: it switches them on, then clears the opening camera, then samples', async () => {
  const { layer, actions, controls, store } = build();
  assert.equal(await controls.open(), true);
  assert.deepEqual(names(actions.calls), ['enableLayer']);
  assert.deepEqual(names(layer.calls), [
    'deactivateActiveCamera',
    'worldSample',
    'openWallSession',
  ]);
  assert.equal(layer.sessions.length, 1);
  assert.deepEqual(layer.sessions[0].options.tiles, PICKS);
  assert.deepEqual(layer.sessions[0].options.bench, BENCH);
  assert.equal(store.view.phase, 'ready');
  assert.equal(store.view.open, true);
  assert.equal(store.view.count, 13348);
  // Before the session's first change, every pick shows as a loading tile.
  assert.equal(store.view.tiles.length, 12);
  assert.deepEqual(store.view.tiles[3], {
    slot: 3,
    id: 'cam-3',
    name: 'Camera 3',
    city: 'City 3',
    operator: 'op-3',
    daylight: true,
    state: 'loading',
    frame: null,
    stamp: 0,
    frameAt: null,
  });
  controls.destroy();
});

test('Cameras already on: no enable and the active camera is left alone', async () => {
  const actions = fakeActions({ enabled: true });
  const { layer, controls } = build({ actions });
  assert.equal(await controls.open(), true);
  assert.deepEqual(actions.calls, []);
  assert.deepEqual(names(layer.calls), ['worldSample', 'openWallSession']);
  controls.destroy();
});

test('it refuses while another surface owns the screen, or Stories', async () => {
  for (const name of [...EXCLUSIVE_SURFACE_CLASSES, 'stories-mode']) {
    const documentRef = fakeDocument([name]);
    const { store, layer, actions, controls } = build({ documentRef });
    assert.equal(await controls.open(), false, name);
    assert.deepEqual(store.views, [null], name);
    assert.deepEqual(layer.calls, [], name);
    assert.deepEqual(actions.calls, [], name);
    controls.destroy();
  }
});

test('a failed enable shows CAMERA LIST UNAVAILABLE and starts nothing', async () => {
  for (const enableResult of [false, new Error('init failed')]) {
    const actions = fakeActions({ enableResult });
    const { store, layer, controls } = build({ actions });
    assert.equal(await controls.open(), false);
    assert.deepEqual(store.view, {
      open: true,
      phase: 'unavailable',
      count: null,
      tiles: [],
    });
    assert.deepEqual(layer.calls, []);
    controls.destroy();
  }
});

test('an empty sample shows CAMERA LIST UNAVAILABLE without a session', async () => {
  const layer = fakeLayer({ tiles: [], bench: [], count: 0 });
  const { store, controls } = build({
    layer,
    actions: fakeActions({ enabled: true }),
  });
  assert.equal(await controls.open(), false);
  assert.equal(store.view.phase, 'unavailable');
  assert.equal(layer.sessions.length, 0);
  controls.destroy();
});

test('a layer that throws while sampling or opening shows unavailable', async () => {
  for (const broken of ['worldSample', 'openWallSession']) {
    const layer = fakeLayer();
    layer[broken] = () => {
      throw new Error(`${broken} failed`);
    };
    const { store, controls } = build({
      layer,
      actions: fakeActions({ enabled: true }),
    });
    assert.equal(await controls.open(), false, broken);
    assert.equal(store.view.phase, 'unavailable', broken);
    controls.destroy();
  }
});

test('each session change is published with its tiles', async () => {
  const { store, layer, controls } = build();
  await controls.open();
  const tiles = PICKS.map((pick, slot) => ({
    slot,
    id: pick.id,
    name: pick.name,
    city: pick.city,
    operator: pick.operator,
    daylight: pick.daylight,
    state: slot === 0 ? 'live' : 'loading',
    frame: null,
    stamp: slot === 0 ? 1 : 0,
    frameAt: slot === 0 ? 1000 : null,
  }));
  layer.sessions[0].options.onChange({ closed: false, tiles });
  assert.equal(store.view.phase, 'ready');
  assert.equal(store.view.tiles, tiles);
  assert.equal(store.view.count, 13348);
  controls.destroy();
});

test('a session that reports closed closes the wall', async () => {
  const { store, layer, controls } = build();
  await controls.open();
  layer.sessions[0].options.onChange({ closed: true, tiles: [] });
  assert.equal(store.view, null);
  // A change from that session after it closed is not shown.
  layer.sessions[0].options.onChange({ closed: false, tiles: [] });
  assert.equal(store.view, null);
  controls.destroy();
});

test('a session that closes while it is being opened leaves the wall closed', async () => {
  const layer = fakeLayer();
  const open = layer.openWallSession;
  layer.openWallSession = (options) => {
    const session = open(options);
    options.onChange({ closed: true, tiles: [] });
    return session;
  };
  const { store, controls } = build({
    layer,
    actions: fakeActions({ enabled: true }),
  });
  assert.equal(await controls.open(), false);
  assert.equal(store.view, null);
  assert.ok(layer.sessions[0].closed >= 1);
  controls.destroy();
});

test('pick closes the wall first, then flies to the tile once at 3.5 s', async () => {
  const { store, layer, actions, controls } = build();
  await controls.open();
  const session = layer.sessions[0];
  const order = [];
  const close = session.close;
  session.close = () => {
    order.push('session.close');
    close();
  };
  const run = actions.runExplicitFocus;
  actions.runExplicitFocus = (activate, focus) => {
    order.push(
      `focus with the wall ${store.view === null ? 'closed' : 'open'}`,
    );
    return run(activate, focus);
  };
  assert.equal(controls.pick('cam-2'), 'focused');
  assert.deepEqual(order, ['session.close', 'focus with the wall closed']);
  assert.deepEqual(names(actions.calls), ['enableLayer', 'runExplicitFocus']);
  assert.deepEqual(layer.calls.slice(-2), [
    ['selectCamera', 'cam-2'],
    ['focusCamera', 'cam-2', 3.5],
  ]);
  controls.destroy();
});

test('pick does not fly to a camera the layer could not select', async () => {
  const layer = fakeLayer();
  layer.selectCamera = (id) => {
    layer.calls.push(['selectCamera', id]);
    return false;
  };
  const { controls } = build({ layer });
  await controls.open();
  assert.equal(controls.pick('cam-1'), false);
  assert.ok(!names(layer.calls).includes('focusCamera'));
  controls.destroy();
});

test('close() and destroy() leave no session', async () => {
  const { store, layer, controls, documentRef } = build();
  await controls.open();
  assert.equal(documentRef.observers.size, 1);
  controls.close();
  assert.equal(layer.sessions[0].closed, 1);
  assert.equal(store.view, null);
  assert.equal(documentRef.observers.size, 0);
  await controls.open();
  assert.equal(layer.sessions.length, 2);
  controls.destroy();
  assert.equal(layer.sessions[1].closed, 1);
  assert.equal(store.view, null);
  assert.equal(store.controls, null);
  assert.equal(documentRef.observers.size, 0);
  // A destroyed owner opens nothing.
  assert.equal(await controls.open(), false);
  assert.equal(layer.sessions.length, 2);
});

// Fix round (M3): the wall switched Cameras on, so the opening camera the
// layer then made active is the wall's doing even when the sheet was closed
// meanwhile; left alone it stayed active, its panel opened and it was
// refreshed although nobody chose it.
test('a close during the enable wait starts no session and clears the opening camera', async () => {
  const actions = fakeActions();
  const release = actions.hold();
  const { store, layer, controls } = build({ actions });
  const opening = controls.open();
  assert.equal(store.view.phase, 'loading');
  controls.close();
  assert.equal(store.view, null);
  release();
  assert.equal(await opening, false);
  assert.deepEqual(names(layer.calls), ['deactivateActiveCamera']);
  assert.equal(layer.sessions.length, 0);
  assert.equal(store.view, null);
  controls.destroy();
});

test('a destroy during the enable wait starts no session', async () => {
  const actions = fakeActions();
  const release = actions.hold();
  const { store, layer, controls } = build({ actions });
  const opening = controls.open();
  controls.destroy();
  release();
  assert.equal(await opening, false);
  assert.deepEqual(layer.calls, []);
  assert.equal(store.view, null);
});

test('a second open while the wall is open starts no second session', async () => {
  const { layer, controls } = build({
    actions: fakeActions({ enabled: true }),
  });
  assert.equal(await controls.open(), true);
  assert.equal(await controls.open(), true);
  assert.equal(layer.sessions.length, 1);
  controls.destroy();
});

test('an open asked while one is starting waits for that one', async () => {
  const actions = fakeActions();
  const release = actions.hold();
  const { layer, controls } = build({ actions });
  const first = controls.open();
  const second = controls.open();
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(layer.sessions.length, 1);
  assert.equal(names(actions.calls).length, 1);
  controls.destroy();
});

test('another surface taking the screen closes the open wall', async () => {
  for (const name of [...EXCLUSIVE_SURFACE_CLASSES, 'stories-mode']) {
    const { store, layer, controls, documentRef } = build({
      actions: fakeActions({ enabled: true }),
    });
    await controls.open();
    const [observer] = documentRef.observers;
    assert.equal(observer.target, documentRef.body);
    assert.deepEqual(observer.options, {
      attributes: true,
      attributeFilter: ['class'],
    });
    documentRef.addClass('some-other-class');
    assert.equal(store.view.open, true, name);
    documentRef.addClass(name);
    assert.equal(store.view, null, name);
    assert.equal(layer.sessions[0].closed, 1, name);
    assert.equal(documentRef.observers.size, 0, name);
    controls.destroy();
  }
});

test('without a layer the owner connects nothing it cannot answer', async () => {
  const store = fakeStore();
  const controls = new CameraWallControls({
    store,
    layer: null,
    documentRef: fakeDocument(),
    actions: fakeActions(),
  });
  assert.equal(await controls.open(), false);
  assert.equal(controls.pick('x'), false);
  controls.destroy();
  assert.equal(store.controls, null);
});

test('the real store receives the same view', async () => {
  const store = useCameraWallStore(createPinia());
  const { controls, layer } = build({
    store,
    actions: fakeActions({ enabled: true }),
  });
  assert.ok(store.controls);
  await controls.open();
  assert.equal(store.view.phase, 'ready');
  assert.equal(store.view.tiles.length, 12);
  layer.sessions[0].options.onChange({ closed: true, tiles: [] });
  assert.equal(store.view, null);
  controls.destroy();
  assert.equal(store.controls, null);
});
