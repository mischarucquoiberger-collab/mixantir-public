// SPEC 22.4 (lane P): LIVE ONLY, the page's camera list of cameras whose live
// video is on air now, and its reload in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCctvSource } from './source.js';
import {
  createCatalog,
  CAMERA_LIST_NOTE,
  CAMERA_LIST_NOTE_LIVE,
  NO_LIVE_CAMERA_NOTE,
  liveSummaryFrom,
} from './catalog.js';
import {
  createLifecycle,
  liveRecheckStep,
  LIVE_LIST_RECHECK_STEPS_MS,
  LIVE_LIST_RECHECK_MS,
  LIVE_LIST_RECHECK_MAX,
  LIVE_LIST_WATCH_MS,
  LIVE_LIST_QUIET_LOOK_MS,
  LIVE_LIST_DOWN_ASK_MS,
  LIVE_LIST_DOWN_ASK_GAP_MS,
} from './lifecycle.js';
import { createGround } from './ground.js';
import { uiEnabled } from './presentation.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import {
  decodeLayerStateParams,
  encodeLayerStateParams,
} from '../../data/layerState.js';
import { SHARE_VIEW_LAYER_OPTION_ABSENT } from '../../share/viewCodec.js';
import {
  presentCctvPackNotes,
  presentCctvPanel,
} from '../../ui/cctvPresentation.js';

const inert = (own = {}) =>
  new Proxy(own, {
    get: (target, name) => (name in target ? target[name] : () => {}),
  });

async function flush() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

const LIVE_ALL = { enabled: true, complete: true, total: 3, on: 2, off: 1 };

test('getCatalog asks the live list only when liveOnly is true', async () => {
  const asked = [];
  const source = createCctvSource({
    fetchImpl: async (path) => {
      asked.push(path);
      return { ok: true, json: async () => ({ sources: [] }) };
    },
  });
  await source.getCatalog({ liveOnly: true });
  await source.getCatalog({ liveOnly: false });
  await source.getCatalog();
  assert.deepEqual(asked, [
    '/api/cctv/sources?live=1',
    '/api/cctv/sources',
    '/api/cctv/sources',
  ]);
});

test('the live summary is read as counts and booleans', () => {
  assert.equal(liveSummaryFrom(null), null);
  assert.deepEqual(
    { ...liveSummaryFrom({ complete: false, total: '5', on: 2, off: -1 }) },
    {
      enabled: true,
      complete: false,
      ready: false,
      total: 5,
      on: 2,
      off: 0,
      unknown: 0,
    },
  );
  // SPEC 22.12: `ready` is the server's own when it sends one.
  assert.equal(liveSummaryFrom({ complete: false, ready: true }).ready, true);
  assert.equal(liveSummaryFrom({ complete: true, ready: false }).ready, false);
});

function catalogWith(t, answers, state = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Object.assign(state, {
    _sourceAbort: new AbortController(),
    _packNotes: Object.freeze([]),
  });
  const asked = [];
  const source = {
    async getCatalog({ signal, liveOnly }) {
      asked.push(liveOnly);
      const next = answers.shift();
      if (typeof next === 'function') return next(signal);
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const part = createCatalog({
    state,
    services: { locations: { CITY_POIS: {} } },
    parts: {},
    source,
  });
  return { state, part, asked };
}

test('a live read keeps the summary and the choice it was read with', async (t) => {
  const h = catalogWith(t, [{ sources: [{ id: 'v' }], live: LIVE_ALL }], {
    _liveOnly: true,
  });
  const sources = await h.part.loadCameraSources();
  assert.deepEqual(sources, [{ id: 'v' }]);
  assert.deepEqual(h.asked, [true]);
  assert.equal(h.state._loadedLiveOnly, true);
  assert.equal(h.state._liveCensus.complete, true);
  // The panel's catalogLoading is init's (SPEC 22.8): the read leaves it be.
  assert.equal(h.state._catalogLoading, undefined);
});

test('an empty live list is an answer with the NO LIVE note, never samples', async (t) => {
  const h = catalogWith(t, [{ sources: [], live: { ...LIVE_ALL, on: 0 } }], {
    _liveOnly: true,
  });
  assert.deepEqual(await h.part.loadCameraSources(), []);
  assert.equal(h.state._packNotes[0], NO_LIVE_CAMERA_NOTE);
});

test('with LIVE ONLY off an empty list behaves as before (no note)', async (t) => {
  const h = catalogWith(t, [{ sources: [] }], { _liveOnly: false });
  assert.deepEqual(await h.part.loadCameraSources(), []);
  assert.deepEqual(h.asked, [false]);
  assert.equal(h.state._packNotes.length, 0);
  assert.equal(h.state._liveCensus, null);
});

test('a live list that cannot be read says so without claiming samples', async (t) => {
  const h = catalogWith(t, [new Error('one'), new Error('two')], {
    _liveOnly: true,
  });
  const run = h.part.loadCameraSources();
  await flush();
  t.mock.timers.tick(60_000);
  await flush();
  assert.deepEqual(await run, []);
  assert.deepEqual(h.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
  assert.notEqual(CAMERA_LIST_NOTE_LIVE, CAMERA_LIST_NOTE);
});

// Bug pass 2 (SPEC 22.14): at a cold start the server answers within 2 s
// with live.ready false; an empty list then said NO LIVE CAMERA ON AIR
// although the server had not finished checking.
test('an empty live list says CHECKING until the server has checked; a failed read says unavailable', async (t) => {
  const panelOf = (state) => {
    const view = presentCctvPanel(
      {
        liveOnly: true,
        count: 0,
        catalogLoading: false,
        packNotes: state._packNotes,
        live: state._liveCensus,
      },
      true,
    );
    return {
      meta: view.meta,
      notes: presentCctvPackNotes(state._packNotes).map((n) => n.title),
    };
  };
  const NOT_READY = {
    enabled: true,
    complete: false,
    ready: false,
    total: 40,
    on: 0,
    unknown: 40,
  };

  const checking = catalogWith(
    t,
    [{ sources: [], packs: [], live: NOT_READY }],
    {
      _liveOnly: true,
    },
  );
  assert.deepEqual(await checking.part.loadCameraSources(), []);
  assert.equal(checking.state._liveCensus.ready, false);
  assert.ok(
    !checking.state._packNotes.some((n) => n.kind === 'no-live'),
    'no NO LIVE note before the server has checked',
  );
  assert.deepEqual(panelOf(checking.state), {
    meta: 'CHECKING WHICH CAMERAS ARE ON AIR',
    notes: [],
  });

  t.mock.timers.reset();
  const none = catalogWith(
    t,
    [{ sources: [], packs: [], live: { ...NOT_READY, ready: true } }],
    { _liveOnly: true },
  );
  assert.deepEqual(await none.part.loadCameraSources(), []);
  assert.equal(none.state._packNotes[0], NO_LIVE_CAMERA_NOTE);
  assert.deepEqual(panelOf(none.state), {
    meta: 'NO LIVE CAMERA ON AIR',
    notes: ['NO LIVE CAMERA ON AIR'],
  });

  t.mock.timers.reset();
  const failed = catalogWith(t, [new Error('one'), new Error('two')], {
    _liveOnly: true,
  });
  const run = failed.part.loadCameraSources();
  await flush();
  t.mock.timers.tick(60_000);
  await flush();
  assert.deepEqual(await run, []);
  assert.deepEqual(failed.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
  assert.equal(failed.state._liveCensus, null);
  const view = panelOf(failed.state);
  assert.deepEqual(view.notes, ['CAMERA LIST UNAVAILABLE']);
  assert.notEqual(view.meta, 'CHECKING WHICH CAMERAS ARE ON AIR');
  assert.notEqual(view.meta, 'NO LIVE CAMERA ON AIR');
});

test('a change while the list is read asks again and ends with the last choice', async (t) => {
  const state = { _liveOnly: true };
  const hang = (signal) =>
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  const h = catalogWith(
    t,
    [hang, hang, hang, { sources: [{ id: 'still' }, { id: 'v' }] }],
    state,
  );
  const run = h.part.loadCameraSources();
  await flush();
  assert.ok(state._catalogRequest, 'the read is in flight');
  // Two changes during the read: off, on, off.
  state._liveOnly = false;
  state._catalogRequest.abort();
  await flush();
  state._liveOnly = true;
  state._catalogRequest.abort();
  await flush();
  state._liveOnly = false;
  // This read already asked with `true`: the loop asks again with `false`.
  state._catalogRequest.abort();
  await flush();
  assert.deepEqual(await run, [{ id: 'still' }, { id: 'v' }]);
  assert.deepEqual(h.asked, [true, false, true, false]);
  assert.equal(state._loadedLiveOnly, false);
});

/** A whole lifecycle over a catalog part that reads by the choice. */
function liveLayer(t, lists, { health = async () => {} } = {}) {
  const viewer = {};
  bindRenderer(viewer, { camera: fakeCameraPort().port });
  viewer.scene = { canvas: {}, pick: () => null };
  const input = fakeInput(viewer);
  t.after(() => input.destroy());
  const state = {
    _liveOnly: true,
    _packNotes: Object.freeze([]),
    _records: [],
    _recordById: new Map(),
    _listeners: new Set(),
    _cctvOverlayHost: { setVisible() {} },
  };
  const asked = [];
  const told = [];
  const calls = { enable: 0, disable: 0, coverageDestroyed: 0 };
  const source = {
    async getCatalog({ liveOnly, signal }) {
      asked.push(liveOnly);
      const list = lists[liveOnly ? 'live' : 'all'];
      return typeof list === 'function' ? list(signal) : list;
    },
  };
  const services = {
    activation: {},
    picking: inert(),
    focus: { onFocusTargetAppear: () => () => {} },
    render: inert(),
    ground: { resolveGroundFloorCells: async () => {} },
    terrain: {
      resolveEllipsoidalGround: async (coords) =>
        coords.map(() => ({ ellipsoid: 0, source: 'reearth' })),
    },
    locations: { CITY_POIS: {} },
  };
  const parts = {};
  const realCatalog = createCatalog({ state, services, parts, source });
  Object.assign(parts, {
    calibration: { loadCalibrationStore: () => new Map() },
    catalog: {
      loadCameraSources: realCatalog.loadCameraSources,
      buildCatalogFromSources: (sources) =>
        sources.map((s) => ({
          id: s.id,
          feedType: s.feedType,
          lat: 40,
          lon: -83,
          mountHeightM: 6,
          groundElevationM: 0,
        })),
      seedCatalog: () => [
        { id: 'sample', lat: 1, lon: 1, mountHeightM: 6, groundElevationM: 0 },
      ],
    },
    model: inert(),
    rendering: inert({ refreshHorizonCulling: () => false }),
    health: { syncHealthState: health },
    presentation: {
      notifyListeners: () => {
        told.push({ loading: state._catalogLoading, count: state._count });
        // As presentation.js: every subscriber hears it.
        for (const listener of state._listeners) listener();
      },
    },
    geometryQueue: inert(),
    geometry: inert({
      destroyCoverageEntities: () => (calls.coverageDestroyed += 1),
    }),
    cards: inert(),
    drawSets: inert(),
    projection: inert(),
    frames: inert(),
    wall: inert(),
    navigation: inert({
      openingCameraId: () => state._records[0]?.camera.id ?? null,
    }),
    hover: inert(),
    selection: inert({
      bindCctvWorldClickGesture: () => () => {},
      getActiveRecord: () => state._recordById.get(state._activeCameraId),
    }),
  });
  parts.ground = createGround({ state, services, parts });
  const lifecycle = createLifecycle({ state, services, parts, source });
  parts.lifecycle = lifecycle;
  const { enable, disable } = lifecycle.methods;
  lifecycle.methods.enable = (...args) => {
    calls.enable += 1;
    return enable(...args);
  };
  lifecycle.methods.disable = (...args) => {
    calls.disable += 1;
    return disable(...args);
  };
  t.after(() => lifecycle.methods.destroy());
  const ids = () => state._records.map((r) => r.camera.id);
  const notify = () => parts.presentation.notifyListeners();
  return { viewer, state, lifecycle, asked, calls, ids, told, notify };
}

const VIDEO = [
  { id: 'cal-1', feedType: 'hls' },
  { id: 'tw-1', feedType: 'mjpeg' },
];
const ALL = [...VIDEO, { id: 'still-1', feedType: 'image' }];

test('the default start reads the live list only', async (t) => {
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: { sources: ALL },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  assert.deepEqual(layer.asked, [true]);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
});

test('an empty live list builds no sample camera; LIVE ONLY off does', async (t) => {
  const layer = liveLayer(t, {
    live: { sources: [], live: { ...LIVE_ALL, on: 0 } },
    all: { sources: [] },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  assert.deepEqual(layer.ids(), []);
  assert.equal(layer.state._packNotes[0].kind, 'no-live');
  layer.lifecycle.setLiveOnly(false);
  await flush();
  assert.deepEqual(layer.ids(), ['sample'], 'as before: samples');
});

test('a change reloads in place, keeps the layer on and the active camera', async (t) => {
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: { sources: ALL },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  layer.lifecycle.methods.enable();
  layer.state._activeCameraId = 'tw-1';
  layer.state._openingCameraProvisional = false;
  const viewer = layer.state._viewer;

  assert.equal(layer.lifecycle.setLiveOnly(false), true);
  assert.equal(layer.state._enabled, false, 'the old list is released');
  assert.equal(layer.calls.coverageDestroyed, 1);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1', 'still-1']);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._viewer, viewer, 'the same viewer');
  assert.equal(layer.state._activeCameraId, 'tw-1');
  assert.equal(layer.state._openingCameraProvisional, false);

  // Back to live with a snapshot camera active: it is cleared, and enable
  // opens on a live one.
  layer.state._activeCameraId = 'still-1';
  layer.lifecycle.setLiveOnly(true);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._activeCameraId, 'cal-1');
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.equal(layer.state._catalogReload, null);
  assert.deepEqual(layer.asked, [true, false, true]);
});

test('a layer that was off stays off after the reload', async (t) => {
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: { sources: ALL },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  layer.lifecycle.setLiveOnly(false);
  await flush();
  assert.equal(layer.state._enabled, false);
  assert.equal(layer.calls.enable, 0);
  assert.equal(layer.ids().length, 3);
});

test('switches while the reload loads end with the last choice', async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: async () => {
      await gate;
      return { sources: ALL };
    },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  layer.lifecycle.methods.enable();
  layer.lifecycle.setLiveOnly(false);
  await flush();
  layer.lifecycle.setLiveOnly(true);
  layer.lifecycle.setLiveOnly(false);
  layer.lifecycle.setLiveOnly(true);
  release();
  for (let i = 0; i < 5; i++) {
    await flush();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(layer.state._loadedLiveOnly, true);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._catalogReload, null);
  assert.equal(layer.state._catalogLoading, false);
});

// SPEC 22.12: a list that grew is loaded under the opening camera only by
// the first ready answer (was: by every answer while the list was incomplete).
test('a not-ready live list is asked again soon and loaded under the opening camera once ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let live = {
    sources: VIDEO.slice(0, 1),
    live: { ...LIVE_ALL, complete: false },
  };
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  const run = layer.lifecycle.methods.init(layer.viewer);
  await flush();
  t.mock.timers.tick(5000);
  await run;
  layer.lifecycle.methods.enable();
  assert.deepEqual(layer.ids(), ['cal-1']);
  assert.ok(layer.state._liveRecheckTimer, 'a later read waits');
  live = { sources: VIDEO, live: { ...LIVE_ALL, complete: false } };
  t.mock.timers.tick(LIVE_LIST_RECHECK_MS);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  // Grown but not ready: the opening camera is not restarted for it.
  assert.deepEqual(layer.ids(), ['cal-1']);
  assert.equal(layer.state._liveListStale, true);
  assert.equal(layer.state._liveRecheckCount, 1);
  live = { sources: VIDEO, live: LIVE_ALL };
  t.mock.timers.tick(LIVE_LIST_RECHECK_MS);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.state._enabled, true);
  // Ready: the series ends, the 4 minute watch follows.
  assert.ok(layer.state._liveRecheckTimer, 'the next later read waits');
  assert.equal(layer.state._liveRecheckCount, 0);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  assert.deepEqual(layer.asked, [true, true, true]);
});

test('the later read does not reload under a camera the person picked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let live = {
    sources: VIDEO.slice(0, 1),
    live: { ...LIVE_ALL, complete: false },
  };
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  const run = layer.lifecycle.methods.init(layer.viewer);
  await flush();
  t.mock.timers.tick(5000);
  await run;
  layer.lifecycle.methods.enable();
  layer.state._openingCameraProvisional = false; // the person picked cal-1
  live = { sources: VIDEO, live: LIVE_ALL };
  t.mock.timers.tick(LIVE_LIST_RECHECK_MS);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1']);
  assert.deepEqual(layer.asked, [true, true]);
});

test('a complete list arms no later read; destroy clears a waiting one', async (t) => {
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: { sources: ALL },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  assert.equal(layer.state._liveRecheckTimer, 0);
  layer.state._liveCensus = { complete: false };
  layer.state._loadedLiveOnly = true;
  layer.lifecycle.methods.destroy();
  assert.equal(layer.state._liveRecheckTimer, 0);
});

test('destroy resets every live list field to its declared default', async (t) => {
  // As declared in state.js (state.liveList.test.mjs checks the declaration).
  const LIVE_LIST_DEFAULTS = {
    _liveLastReady: true,
    _prefetchInFlight: null,
    _listAnsweredAt: 0,
    _liveListReadFailed: false,
    _liveListStale: false,
    _liveRecheckCount: 0,
  };
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: { sources: ALL },
  });
  await layer.lifecycle.methods.init(layer.viewer);
  Object.assign(layer.state, {
    _liveLastReady: false,
    _prefetchInFlight: { liveOnly: true, at: 1, promise: null },
    _listAnsweredAt: 123,
    _liveListReadFailed: true,
    _liveListStale: true,
    _liveRecheckCount: 3,
  });
  layer.lifecycle.methods.destroy();
  for (const [name, value] of Object.entries(LIVE_LIST_DEFAULTS))
    assert.equal(layer.state[name], value, name);
});

// SPEC 22.8 rule 1: the series of later reads of an incomplete live list.

/** Init with mock timers, past the ground wait, then enable. */
async function startLayer(t, layer) {
  const run = layer.lifecycle.methods.init(layer.viewer);
  await flush();
  t.mock.timers.tick(5000);
  await run;
  layer.lifecycle.methods.enable();
}

/** Lets one later read fall due and its answer land. */
async function nextLaterRead(t) {
  t.mock.timers.tick(LIVE_LIST_RECHECK_MS);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
}

const INCOMPLETE_ONE = {
  sources: VIDEO.slice(0, 1),
  live: { ...LIVE_ALL, complete: false },
};

// SPEC 22.12: the series is 4, 10, 25, 60, 60, 60 s (was 60 s five times).
test('a not-ready list is asked again at most six times in a row, then every 4 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const layer = liveLayer(t, { live: INCOMPLETE_ONE, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.equal(LIVE_LIST_RECHECK_MAX, 6);
  assert.equal(LIVE_LIST_WATCH_MS, 240_000);
  for (let i = 0; i < LIVE_LIST_RECHECK_MAX; i++) await nextLaterRead(t);
  assert.equal(layer.asked.length, 1 + LIVE_LIST_RECHECK_MAX);
  assert.ok(layer.asked.every((liveOnly) => liveOnly === true));
  assert.ok(layer.state._liveRecheckTimer, 'the watch goes on');
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  await nextLaterRead(t); // 65 s: nothing
  await nextLaterRead(t); // 130 s
  await nextLaterRead(t); // 195 s
  assert.equal(layer.asked.length, 1 + LIVE_LIST_RECHECK_MAX, 'not at 60 s');
  await nextLaterRead(t); // 260 s
  assert.equal(layer.asked.length, 2 + LIVE_LIST_RECHECK_MAX, 'at 4 minutes');
  assert.deepEqual(layer.ids(), ['cal-1'], 'the same set: never reloaded');
  assert.equal(layer.calls.disable, 0);
});

test('a complete answer ends the 60 s series: the 4 minute watch follows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let live = INCOMPLETE_ONE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  await nextLaterRead(t);
  assert.deepEqual(layer.asked, [true, true], 'incomplete again: one more');
  assert.ok(layer.state._liveRecheckTimer);
  live = { sources: VIDEO.slice(0, 1), live: LIVE_ALL };
  await nextLaterRead(t);
  assert.equal(layer.state._liveRecheckCount, 0, 'complete: the series ends');
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  for (let i = 0; i < 3; i++) await nextLaterRead(t);
  assert.deepEqual(layer.asked, [true, true, true], 'nothing at 60 s');
});

test('22.12 the not-ready series asks after 4, 10, 25, 60, 60 and 60 s, then every 4 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const layer = liveLayer(t, { live: INCOMPLETE_ONE, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.deepEqual(
    [...LIVE_LIST_RECHECK_STEPS_MS],
    [4000, 10000, 25000, 60000, 60000, 60000],
  );
  assert.equal(liveRecheckStep(6), null);
  let asked = layer.asked.length;
  for (const wait of [...LIVE_LIST_RECHECK_STEPS_MS, LIVE_LIST_WATCH_MS]) {
    t.mock.timers.tick(wait - 1);
    await flush();
    assert.equal(layer.asked.length, asked, `not before ${wait} ms`);
    t.mock.timers.tick(1);
    await flush();
    asked += 1;
    assert.equal(layer.asked.length, asked, `at ${wait} ms`);
  }
});

test('22.12 a ready answer ends the series even when the list is not complete', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = INCOMPLETE_ONE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  live = {
    sources: VIDEO.slice(0, 1),
    live: { ...LIVE_ALL, complete: false, ready: true },
  };
  t.mock.timers.tick(4000);
  await flush();
  assert.equal(layer.asked.length, 2);
  assert.equal(layer.state._liveLastReady, true);
  assert.equal(layer.state._liveRecheckCount, 0);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
});

// SPEC 22.12: a not-ready answer never restarts the opening camera's video.
test('a list that grows while not ready waits under the opening camera; the series keeps its count to the cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 1;
  const layer = liveLayer(t, {
    live: () => ({
      sources: Array.from({ length: n }, (_, i) => ({
        id: `cam-${i}`,
        feedType: 'hls',
      })),
      live: { ...LIVE_ALL, complete: false },
    }),
    all: { sources: ALL },
  });
  await startLayer(t, layer);
  for (let i = 0; i < 7; i++) {
    n += 1;
    await nextLaterRead(t);
  }
  // Six later reads, each grown but not ready: none is loaded under the
  // opening camera; then the series is spent and the 4 minute watch follows.
  assert.equal(layer.asked.length, 1 + LIVE_LIST_RECHECK_MAX);
  assert.equal(layer.ids().length, 1);
  assert.equal(layer.calls.disable, 0);
  assert.equal(layer.state._liveListStale, true);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  assert.equal(layer.state._enabled, true);
});

test('a LIVE ONLY change ends the series; a new live list starts its own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const layer = liveLayer(t, { live: INCOMPLETE_ONE, all: { sources: ALL } });
  await startLayer(t, layer);
  await nextLaterRead(t);
  assert.equal(layer.state._liveRecheckCount, 1);
  layer.lifecycle.setLiveOnly(false);
  assert.equal(layer.state._liveRecheckTimer, 0, 'stopped at the change');
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  for (let i = 0; i < 3; i++) await nextLaterRead(t);
  assert.deepEqual(layer.asked, [true, true, false], 'no live read while off');
  layer.lifecycle.setLiveOnly(true);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1']);
  // A fresh series: its first ask came 4 s after the reload (SPEC 22.12).
  assert.equal(layer.state._liveRecheckCount, 1, 'a fresh series');
  assert.deepEqual(layer.asked, [true, true, false, true, true]);
  assert.ok(layer.state._liveRecheckTimer);
});

test('switching the layer off stops the asks; on again resumes within the cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const layer = liveLayer(t, { live: INCOMPLETE_ONE, all: { sources: ALL } });
  await startLayer(t, layer);
  await nextLaterRead(t);
  assert.equal(layer.asked.length, 2);
  layer.lifecycle.methods.disable();
  assert.equal(layer.state._liveRecheckTimer, 0);
  for (let i = 0; i < 4; i++) await nextLaterRead(t);
  assert.equal(layer.asked.length, 2, 'nothing asked while off');
  layer.lifecycle.methods.enable();
  for (let i = 0; i < 5; i++) await nextLaterRead(t);
  assert.equal(layer.asked.length, 1 + LIVE_LIST_RECHECK_MAX);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
});

test('an answer that lands after disable is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  let reads = 0;
  const layer = liveLayer(t, {
    live: () => {
      reads += 1;
      if (reads === 1) return INCOMPLETE_ONE;
      return new Promise((resolve) => (release = resolve));
    },
    all: { sources: ALL },
  });
  await startLayer(t, layer);
  t.mock.timers.tick(LIVE_LIST_RECHECK_MS);
  await flush();
  assert.ok(layer.state._liveRecheckAbort, 'the later read is in flight');
  layer.lifecycle.methods.disable();
  assert.equal(layer.state._liveRecheckAbort, null);
  release({ sources: VIDEO, live: { ...LIVE_ALL, complete: false } });
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1'], 'not loaded');
  assert.equal(layer.calls.enable, 1);
  assert.equal(layer.state._liveRecheckTimer, 0);
});

test('destroy ends the series', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const layer = liveLayer(t, { live: INCOMPLETE_ONE, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.ok(layer.state._liveRecheckTimer);
  layer.lifecycle.methods.destroy();
  assert.equal(layer.state._liveRecheckTimer, 0);
  for (let i = 0; i < 3; i++) await nextLaterRead(t);
  assert.equal(layer.asked.length, 1);
});

// SPEC 22.8 rule 2: catalogLoading from the read until the records are in
// place, and the listeners are told when it ends (the wall waits on it).

test('catalogLoading holds through the server wait until the records are in place', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const layer = liveLayer(
    t,
    { live: () => gate, all: { sources: ALL } },
    // Health never answers: init does not end, the records are in place.
    { health: () => new Promise(() => {}) },
  );
  void layer.lifecycle.methods.init(layer.viewer);
  await flush();
  assert.equal(layer.state._catalogLoading, true);
  assert.deepEqual(layer.told.at(-1), { loading: true, count: 0 });
  t.mock.timers.tick(45_000); // the server's longest wait
  await flush();
  assert.equal(layer.state._catalogLoading, true, 'still waiting');
  release({ sources: VIDEO, live: LIVE_ALL });
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.state._catalogLoading, false);
  const ended = layer.told.findIndex((note) => note.loading === false);
  assert.ok(ended > 0, 'the listeners were told it ended');
  assert.deepEqual(layer.told[ended], { loading: false, count: 2 });
  assert.ok(
    layer.told.slice(0, ended).every((note) => note.loading === true),
    'loading from the first word until the records',
  );
});

test('every reload holds catalogLoading through its read', async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const layer = liveLayer(t, {
    live: { sources: VIDEO, live: LIVE_ALL },
    all: () => gate,
  });
  await layer.lifecycle.methods.init(layer.viewer);
  layer.lifecycle.methods.enable();
  assert.equal(layer.state._catalogLoading, false);
  const before = layer.told.length;
  layer.lifecycle.setLiveOnly(false);
  await flush();
  assert.equal(layer.state._catalogLoading, true);
  assert.ok(
    layer.told.slice(before).some((note) => note.loading === true),
    'the listeners heard it start',
  );
  release({ sources: ALL });
  for (let i = 0; i < 3; i++) {
    await flush();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1', 'still-1']);
  assert.equal(layer.state._catalogLoading, false);
  assert.ok(
    layer.told
      .slice(before)
      .some((note) => note.loading === false && note.count === 3),
  );
});

test('an older init aborted by a re-init does not end the newer loading', async (t) => {
  let reads = 0;
  let release;
  const layer = liveLayer(t, {
    live: (signal) => {
      reads += 1;
      if (reads === 1)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      return new Promise((resolve) => (release = resolve));
    },
    all: { sources: ALL },
  });
  const first = layer.lifecycle.methods.init(layer.viewer).catch((e) => e);
  await flush();
  const second = layer.lifecycle.methods.init(layer.viewer);
  const firstError = await first;
  assert.equal(firstError?.name, 'AbortError');
  await flush();
  assert.equal(layer.state._catalogLoading, true, 'the newer read owns it');
  release({ sources: VIDEO, live: LIVE_ALL });
  await second;
  assert.equal(layer.state._catalogLoading, false);
});

test('destroy during the read leaves catalogLoading false', async (t) => {
  const layer = liveLayer(t, {
    live: () => new Promise(() => {}),
    all: { sources: ALL },
  });
  void layer.lifecycle.methods.init(layer.viewer);
  await flush();
  assert.equal(layer.state._catalogLoading, true);
  layer.lifecycle.methods.destroy();
  assert.equal(layer.state._catalogLoading, false);
});

test('the layer option and share links default LIVE ONLY to on', () => {
  const empty = decodeLayerStateParams(new URLSearchParams('v=2&l='));
  assert.equal(empty.options.cctv.liveOnly, true);
  assert.equal(SHARE_VIEW_LAYER_OPTION_ABSENT.cctv.liveOnly, true);
  const off = new URLSearchParams();
  encodeLayerStateParams(off, {
    enabledLayerIds: ['cctv'],
    options: { cctv: { liveOnly: false } },
  });
  if (!off.has('v')) off.set('v', '2');
  assert.match(off.toString(), /l\./);
  const back = decodeLayerStateParams(off);
  assert.equal(back.options.cctv.liveOnly, false);
});

// SPEC 22.9 (the list stays true while the app is open): the live list
// watch, what its answer does, and what a reload keeps.

/** Moves the mock clock by `ms` and lets what fell due land. */
async function step(t, ms) {
  t.mock.timers.tick(ms);
  await flush();
}

/** Lets a reload started by an answer finish (past the ground wait). */
async function settle(t) {
  t.mock.timers.tick(5000);
  await flush();
}

/** A page whose visibility the test sets; init listens to it. */
function fakeDocument(t) {
  const listeners = new Set();
  const doc = {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.delete(fn);
    },
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = doc;
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  });
  return {
    set(state) {
      doc.visibilityState = state;
      for (const fn of listeners) fn();
    },
  };
}

const COMPLETE = { sources: VIDEO, live: LIVE_ALL };
const CHANGED = {
  sources: [VIDEO[1], { id: 'cal-2', feedType: 'hls' }],
  live: LIVE_ALL,
};

/** The person picked `id` and its video plays. */
function pickPlaying(layer, id) {
  layer.state._activeCameraId = id;
  layer.state._openingCameraProvisional = false;
  layer.state._autoHopSuspended = false;
  layer.state._recordById.get(id).projection = { liveState: 'playing' };
}

test('the live list is watched every 4 minutes while complete, with no cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const layer = liveLayer(t, { live: COMPLETE, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.deepEqual(layer.asked, [true]);
  await step(t, LIVE_LIST_WATCH_MS - 1000);
  assert.equal(layer.asked.length, 1, 'not before 4 minutes');
  await step(t, 1000);
  assert.equal(layer.asked.length, 2, 'at 4 minutes');
  for (let i = 0; i < 10; i++) await step(t, LIVE_LIST_WATCH_MS);
  assert.equal(layer.asked.length, 12, 'no cap');
  assert.ok(layer.asked.every((liveOnly) => liveOnly === true));
  assert.equal(layer.calls.disable, 0, 'the same set: no reload');
});

test('a hidden page asks nothing; shown again it asks at once when the wait ran out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const page = fakeDocument(t);
  const layer = liveLayer(t, { live: COMPLETE, all: { sources: ALL } });
  await startLayer(t, layer);
  page.set('hidden');
  await step(t, LIVE_LIST_WATCH_MS * 3);
  assert.equal(layer.asked.length, 1, 'nothing while hidden');
  page.set('visible');
  await flush();
  assert.equal(layer.asked.length, 2, 'at once when shown');
  // Shown again before the wait ran out: no ask at once, the next on time.
  page.set('hidden');
  await step(t, 60_000);
  page.set('visible');
  await flush();
  assert.equal(layer.asked.length, 2);
  await step(t, LIVE_LIST_WATCH_MS - 60_000);
  assert.equal(layer.asked.length, 3);
});

test('an answer with the same set of cameras, in another order, does nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  live = { sources: [...VIDEO].reverse(), live: LIVE_ALL };
  await step(t, LIVE_LIST_WATCH_MS);
  await settle(t);
  assert.equal(layer.asked.length, 2);
  assert.equal(layer.calls.disable, 0);
  assert.equal(layer.calls.enable, 1);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
});

test('another set of cameras is loaded in place when no camera is active', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  layer.state._activeCameraId = null; // nothing plays in the viewer
  layer.state._openingCameraProvisional = false;
  live = CHANGED; // as many cameras as before, one other
  await step(t, LIVE_LIST_WATCH_MS);
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
  assert.equal(layer.asked.length, 2, 'the answer itself is loaded');
  assert.equal(layer.calls.disable, 1, 'one reload');
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.ok(layer.state._liveRecheckTimer, 'the watch goes on');
});

test('a changed list waits while a picked camera plays and loads when its video goes down', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  pickPlaying(layer, 'tw-1');
  live = CHANGED;
  await step(t, LIVE_LIST_WATCH_MS);
  assert.equal(layer.asked.length, 2);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1'], 'not loaded under it');
  assert.equal(layer.state._liveListStale, true);
  await step(t, LIVE_LIST_QUIET_LOOK_MS * 3);
  assert.equal(layer.asked.length, 2, 'it plays: no ask, no reload');
  assert.equal(layer.calls.disable, 0);
  layer.state._recordById.get('tw-1').projection.liveState = 'down';
  await step(t, LIVE_LIST_QUIET_LOOK_MS);
  assert.equal(layer.asked.length, 3, 'a fresh answer for the quiet moment');
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
  assert.equal(layer.calls.disable, 1, 'one reload');
  assert.equal(layer.state._activeCameraId, 'tw-1', 'in the new list: kept');
  assert.equal(layer.state._openingCameraProvisional, false);
  assert.equal(layer.state._liveListStale, false);
});

test('a changed list waits while the opening camera plays on a complete list and loads when its video goes down', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.equal(layer.state._activeCameraId, 'cal-1', 'opened on its own');
  assert.equal(layer.state._openingCameraProvisional, true, 'nobody picked');
  assert.equal(layer.state._liveCensus.complete, true);
  const record = layer.state._recordById.get('cal-1');
  record.projection = { liveState: 'playing' };
  live = CHANGED;
  await step(t, LIVE_LIST_WATCH_MS);
  await settle(t);
  assert.equal(layer.asked.length, 2);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1'], 'its video not restarted');
  assert.equal(layer.calls.disable, 0);
  assert.equal(layer.state._liveListStale, true);
  // Connecting, a runtime being made or none yet: a stream is on its way.
  for (const projection of [
    { liveState: 'connecting' },
    { liveState: '' },
    null,
  ]) {
    record.projection = projection;
    await step(t, LIVE_LIST_QUIET_LOOK_MS);
    assert.equal(layer.asked.length, 2, `${JSON.stringify(projection)}: waits`);
  }
  record.projection = { liveState: 'down' };
  await step(t, LIVE_LIST_QUIET_LOOK_MS);
  assert.equal(layer.asked.length, 3, 'the next look asks again');
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
  assert.equal(layer.calls.disable, 1, 'one reload');
  assert.equal(layer.state._activeCameraId, 'tw-1');
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.equal(layer.state._liveListStale, false);
});

test('while the loaded list is incomplete a changed answer loads under the opening camera', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = INCOMPLETE_ONE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.equal(layer.state._liveCensus.complete, false);
  layer.state._recordById.get('cal-1').projection = { liveState: 'playing' };
  // The server has finished checking: a complete answer with more cameras.
  live = COMPLETE;
  await nextLaterRead(t);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1'], 'the cold start completes');
  assert.equal(layer.calls.disable, 1, 'one reload');
  assert.equal(layer.state._activeCameraId, 'cal-1', 'in the new list: kept');
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.equal(layer.state._liveCensus.complete, true);
  // A ready list is loaded now: a not-ready changed answer (the server
  // checking again) waits while the camera plays, and so does the ask that
  // follows it 4 s later (SPEC 22.12: disturbed at most once).
  layer.state._recordById.get('cal-1').projection = { liveState: 'playing' };
  live = { ...CHANGED, live: { ...LIVE_ALL, complete: false } };
  await step(t, LIVE_LIST_WATCH_MS);
  await settle(t);
  assert.equal(layer.asked.length, 4);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1'], 'not restarted');
  assert.equal(layer.calls.disable, 1);
  assert.equal(layer.state._liveListStale, true);
});

test('a changed list is never loaded while the live wall is open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  // Nobody picked and the opening camera's video is down: the wall alone
  // holds it.
  layer.state._recordById.get('cal-1').projection = { liveState: 'down' };
  layer.state._liveWallOpen = true;
  live = CHANGED;
  await step(t, LIVE_LIST_WATCH_MS);
  await step(t, LIVE_LIST_QUIET_LOOK_MS * 4);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.calls.disable, 0);
  assert.equal(layer.asked.length, 2);
  layer.state._liveWallOpen = false;
  await step(t, LIVE_LIST_QUIET_LOOK_MS);
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
  assert.equal(layer.asked.length, 3);
  assert.equal(layer.calls.disable, 1);
});

test('disable, destroy and a LIVE ONLY change stop the watch and the wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const stops = {
    disable: (layer) => layer.lifecycle.methods.disable(),
    destroy: (layer) => layer.lifecycle.methods.destroy(),
    option: (layer) => layer.lifecycle.setLiveOnly(false),
  };
  for (const [name, stop] of Object.entries(stops)) {
    let live = COMPLETE;
    const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
    await startLayer(t, layer);
    pickPlaying(layer, 'tw-1');
    live = CHANGED;
    await step(t, LIVE_LIST_WATCH_MS);
    assert.equal(layer.state._liveListStale, true, name);
    stop(layer);
    assert.equal(layer.state._liveRecheckTimer, 0, name);
    assert.equal(layer.state._liveQuietTimer, 0, name);
    assert.equal(layer.state._liveListStale, false, name);
    layer.state._recordById.get('tw-1')?.projection &&
      (layer.state._recordById.get('tw-1').projection.liveState = 'down');
    await settle(t);
    for (let i = 0; i < 3; i++) await step(t, LIVE_LIST_WATCH_MS);
    assert.equal(
      layer.asked.filter((liveOnly) => liveOnly === true).length,
      2,
      `${name}: no live ask after the stop`,
    );
    layer.lifecycle.methods.destroy();
  }
});

test('a reload opens no camera when the person had cleared it (3a)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.equal(layer.state._activeCameraId, 'cal-1', 'opened on its own');
  // The person clears the camera (selection.deactivateActiveCamera).
  layer.state._activeCameraId = null;
  layer.state._autoHopSuspended = true;
  layer.state._openingCameraProvisional = false;
  live = CHANGED;
  await step(t, LIVE_LIST_WATCH_MS);
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2'], 'quiet: loaded');
  assert.equal(layer.state._activeCameraId, null, 'none opened');
  assert.equal(layer.state._autoHopSuspended, true);
  // The same for a LIVE ONLY change.
  layer.lifecycle.setLiveOnly(false);
  await settle(t);
  assert.equal(layer.ids().length, 3);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._activeCameraId, null, 'none opened');
});

test('a camera picked while a reload loads stays (3b)', async (t) => {
  let gate = null;
  const layer = liveLayer(
    t,
    { live: COMPLETE, all: { sources: ALL } },
    { health: async () => gate },
  );
  await layer.lifecycle.methods.init(layer.viewer);
  layer.lifecycle.methods.enable();
  layer.state._activeCameraId = 'tw-1';
  layer.state._openingCameraProvisional = false;
  let release;
  gate = new Promise((resolve) => (release = resolve));
  layer.lifecycle.setLiveOnly(false);
  await flush();
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1', 'still-1'], 'the new list');
  assert.ok(layer.state._catalogReload, 'still loading (its health read)');
  // The person picks a camera of the new list.
  layer.state._activeCameraId = 'still-1';
  layer.state._openingCameraProvisional = false;
  layer.state._autoHopSuspended = false;
  gate = null;
  release();
  for (let i = 0; i < 3; i++) {
    await flush();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(layer.state._catalogReload, null);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._activeCameraId, 'still-1', 'the pick stays');
  assert.equal(layer.state._openingCameraProvisional, false);
});

// The video of an active camera nobody picked goes down: the live list is
// asked for again 3 s later instead of at the next routine ask (up to 4 min).

/** `id`'s video reaches `liveState` and the layer says so (projection.js). */
function videoGoes(layer, id, liveState) {
  const record = layer.state._recordById.get(id);
  record.projection = { ...record.projection, liveState };
  layer.notify();
}

const WITHOUT_CAL_1 = CHANGED; // the server noted cal-1's dead stream

test('the opening camera whose video goes down asks the live list again 3 s later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  assert.equal(LIVE_LIST_DOWN_ASK_MS, 3000);
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  assert.equal(layer.state._activeCameraId, 'cal-1', 'opened on its own');
  assert.equal(layer.state._openingCameraProvisional, true, 'nobody picked');
  assert.equal(layer.state._liveCensus.complete, true);
  videoGoes(layer, 'cal-1', 'playing');
  await step(t, 60_000);
  assert.equal(layer.asked.length, 1, 'it plays: nothing asked');
  live = WITHOUT_CAL_1;
  videoGoes(layer, 'cal-1', 'down');
  await step(t, LIVE_LIST_DOWN_ASK_MS - 1);
  assert.equal(layer.asked.length, 1, 'not before 3 s');
  await step(t, 1);
  assert.equal(layer.asked.length, 2, 'at 3 s');
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2'], 'the answer is loaded');
  assert.equal(layer.calls.disable, 1, 'one reload');
  assert.equal(layer.state._activeCameraId, 'tw-1', 'another camera opens');
  assert.equal(layer.state._openingCameraProvisional, true);
  assert.equal(layer.state._listeners.size, 1, 'one listener after the reload');
  assert.ok(layer.state._liveRecheckTimer, 'the routine watch goes on');
  // The camera the reload opened fails at once: within 30 s, no loop.
  videoGoes(layer, 'tw-1', 'down');
  await step(t, LIVE_LIST_DOWN_ASK_MS * 3);
  assert.equal(layer.asked.length, 2);
  assert.equal(layer.calls.disable, 1);
});

test('a camera the person picked makes no early ask; the routine ask corrects the list', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  pickPlaying(layer, 'cal-1');
  layer.notify();
  live = WITHOUT_CAL_1;
  videoGoes(layer, 'cal-1', 'down');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  await step(t, LIVE_LIST_DOWN_ASK_GAP_MS);
  assert.equal(layer.asked.length, 1, 'picked: no early ask');
  assert.equal(layer.state._liveDownTimer, 0);
  assert.equal(layer.state._activeCameraId, 'cal-1', 'it keeps its retries');
  await step(t, LIVE_LIST_WATCH_MS - LIVE_LIST_DOWN_ASK_MS - 30_000);
  assert.equal(layer.asked.length, 2, 'the routine ask at 4 minutes');
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2'], 'corrected then');

  // The same drop of a camera nobody picked asks at 3 s.
  let other = COMPLETE;
  const opening = liveLayer(t, { live: () => other, all: { sources: ALL } });
  await startLayer(t, opening);
  videoGoes(opening, 'cal-1', 'playing');
  other = WITHOUT_CAL_1;
  videoGoes(opening, 'cal-1', 'down');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  assert.equal(opening.asked.length, 2, 'not picked: the early ask');
});

test('two drops within 30 s make one early ask', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  assert.equal(LIVE_LIST_DOWN_ASK_GAP_MS, 30_000);
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  videoGoes(layer, 'cal-1', 'playing');
  // The server has not noted it yet: the answer still holds cal-1.
  videoGoes(layer, 'cal-1', 'retrying');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  assert.equal(layer.asked.length, 2, 'the early ask');
  assert.equal(layer.calls.disable, 0, 'the same set: nothing loaded');
  // Its retry plays for a moment and dies again, 10 s after the first drop.
  await step(t, 7000);
  videoGoes(layer, 'cal-1', 'playing');
  videoGoes(layer, 'cal-1', 'down');
  assert.equal(layer.state._liveDownTimer, 0, 'nothing planned');
  await step(t, 20_000);
  assert.equal(layer.asked.length, 2, 'within 30 s: no second early ask');
  // 35 s after the first drop another one asks again.
  videoGoes(layer, 'cal-1', 'playing');
  live = WITHOUT_CAL_1;
  videoGoes(layer, 'cal-1', 'retrying');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  assert.equal(layer.asked.length, 3);
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
});

test('disable, destroy and a LIVE ONLY change before the 3 s leave no ask, timer or listener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const stops = {
    disable: (layer) => layer.lifecycle.methods.disable(),
    destroy: (layer) => layer.lifecycle.methods.destroy(),
    option: (layer) => layer.lifecycle.setLiveOnly(false),
  };
  for (const [name, stop] of Object.entries(stops)) {
    const layer = liveLayer(t, { live: COMPLETE, all: { sources: ALL } });
    await startLayer(t, layer);
    assert.equal(layer.state._listeners.size, 1, `${name}: the watch listens`);
    videoGoes(layer, 'cal-1', 'down');
    assert.ok(layer.state._liveDownTimer, `${name}: the early ask waits`);
    await step(t, LIVE_LIST_DOWN_ASK_MS - 1000);
    stop(layer);
    assert.equal(layer.state._liveDownTimer, 0, `${name}: no timer left`);
    assert.equal(layer.state._liveDownListener, null, name);
    assert.equal(layer.state._listeners.size, 0, `${name}: no listener left`);
    await step(t, LIVE_LIST_DOWN_ASK_MS);
    await settle(t);
    assert.equal(
      layer.asked.filter((liveOnly) => liveOnly === true).length,
      1,
      `${name}: no live ask after the stop`,
    );
    assert.equal(layer.state._listeners.size, 0, `${name}: none came back`);
    layer.lifecycle.methods.destroy();
  }
});

test('a hidden page makes no early ask', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const page = fakeDocument(t);
  let live = COMPLETE;
  const layer = liveLayer(t, { live: () => live, all: { sources: ALL } });
  await startLayer(t, layer);
  videoGoes(layer, 'cal-1', 'playing');
  live = WITHOUT_CAL_1;
  page.set('hidden');
  videoGoes(layer, 'cal-1', 'down');
  assert.equal(layer.state._liveDownTimer, 0, 'hidden: nothing planned');
  await step(t, 30_000);
  assert.equal(layer.asked.length, 1, 'nothing asked while hidden');
  // Visible when it drops, hidden before the 3 s are over: no ask either.
  page.set('visible');
  videoGoes(layer, 'cal-1', 'playing');
  videoGoes(layer, 'cal-1', 'retrying');
  assert.ok(layer.state._liveDownTimer, 'visible: planned');
  page.set('hidden');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  assert.equal(layer.asked.length, 1, 'hidden when it fell due');
  // Visible again, past the 30 s: a drop asks at 3 s.
  await step(t, LIVE_LIST_DOWN_ASK_GAP_MS);
  page.set('visible');
  await flush();
  assert.equal(layer.asked.length, 1, 'the routine wait has not run out');
  videoGoes(layer, 'cal-1', 'playing');
  videoGoes(layer, 'cal-1', 'down');
  await step(t, LIVE_LIST_DOWN_ASK_MS);
  assert.equal(layer.asked.length, 2, 'visible: the early ask');
  await settle(t);
  assert.deepEqual(layer.ids(), ['tw-1', 'cal-2']);
});

// Bug pass 2026-11-30 (page lens): a live list read that fails is answered
// like a not-ready one (SPEC 22.12): asked again on the short series within
// its cap, and the panel says the list is unavailable meanwhile.

/** Init whose live read (and its 2 s retry) fails while `ctl.fail`, then enable. */
async function startAfterFailedRead(t, ctl, answer = COMPLETE) {
  const layer = liveLayer(t, {
    live: () => {
      if (ctl.fail) throw new Error('Camera sources HTTP 502');
      return answer;
    },
    all: { sources: ALL },
  });
  const run = layer.lifecycle.methods.init(layer.viewer);
  for (let i = 0; i < 8; i++) {
    await flush();
    t.mock.timers.tick(2500);
  }
  await run;
  layer.lifecycle.methods.enable();
  return layer;
}

test('a live list that could not be read is asked again after 4, 10, 25 s..., saying it is unavailable meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ctl = { fail: true };
  const layer = await startAfterFailedRead(t, ctl);
  assert.deepEqual(layer.ids(), []);
  assert.deepEqual(layer.asked, [true, true], 'the read and its retry');
  assert.deepEqual(layer.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
  let asked = layer.asked.length;
  for (const wait of LIVE_LIST_RECHECK_STEPS_MS.slice(0, 3)) {
    await step(t, wait - 1);
    assert.equal(layer.asked.length, asked, `not before ${wait} ms`);
    await step(t, 1);
    asked += 1;
    assert.equal(layer.asked.length, asked, `at ${wait} ms`);
    // Never NO LIVE CAMERA ON AIR for a read that failed.
    assert.deepEqual(layer.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
    assert.deepEqual(layer.ids(), []);
  }
  // Switching Cameras off and on keeps the short series (no 4 minute wait).
  layer.lifecycle.methods.disable();
  layer.lifecycle.methods.enable();
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_RECHECK_STEPS_MS[3]);
  // The server answers: the next step loads the cameras in place.
  ctl.fail = false;
  await step(t, LIVE_LIST_RECHECK_STEPS_MS[3]);
  await settle(t);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1']);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._packNotes.length, 0, 'the note is gone');
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
});

test('a live list that cannot be read at all is asked six times on the series, then every 4 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const layer = await startAfterFailedRead(t, { fail: true });
  for (const wait of LIVE_LIST_RECHECK_STEPS_MS) await step(t, wait);
  assert.equal(layer.asked.length, 2 + LIVE_LIST_RECHECK_MAX);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS, 'the cap');
  await step(t, LIVE_LIST_WATCH_MS - 1);
  assert.equal(layer.asked.length, 2 + LIVE_LIST_RECHECK_MAX);
  await step(t, 1);
  assert.equal(layer.asked.length, 3 + LIVE_LIST_RECHECK_MAX);
  assert.deepEqual(layer.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
});

test('an empty live list read after a failed one says NO LIVE CAMERA ON AIR', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ctl = { fail: true };
  const layer = await startAfterFailedRead(t, ctl, {
    sources: [],
    live: { ...LIVE_ALL, on: 0 },
  });
  assert.deepEqual(layer.state._packNotes, [CAMERA_LIST_NOTE_LIVE]);
  ctl.fail = false;
  await step(t, LIVE_LIST_RECHECK_STEPS_MS[0]);
  await settle(t);
  assert.deepEqual(layer.ids(), []);
  assert.equal(layer.state._packNotes[0], NO_LIVE_CAMERA_NOTE);
  assert.equal(layer.state._enabled, true);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
});

test('a later ask that fails keeps the loaded list and asks again on the series', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let fail = false;
  const layer = liveLayer(t, {
    live: () => {
      if (fail) throw new Error('Camera sources HTTP 502');
      return COMPLETE;
    },
    all: { sources: ALL },
  });
  await startLayer(t, layer);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  fail = true;
  await step(t, LIVE_LIST_WATCH_MS);
  assert.equal(layer.asked.length, 2);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1'], 'the loaded list stays');
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_RECHECK_STEPS_MS[0]);
  fail = false;
  await step(t, LIVE_LIST_RECHECK_STEPS_MS[0]);
  assert.equal(layer.asked.length, 3);
  assert.equal(layer.state._liveWatchDelay, LIVE_LIST_WATCH_MS);
  assert.equal(layer.calls.disable, 0, 'the same set: no reload');
});

// Bug pass 2026-11-30 (viewer lens): the reload's own switch-off is not the
// person's, so the panel (cctvPresentation.js folds it on an on-to-off
// change) stays open through a LIVE ONLY reload, also to an empty list.
test('a LIVE ONLY reload never reads as the layer switched off, also to an empty list; the person switching off does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const layer = liveLayer(t, {
    live: { sources: [], live: { ...LIVE_ALL, on: 0 } },
    all: { sources: ALL },
  });
  await startLayer(t, layer);
  const seen = [];
  layer.state._listeners.add(() => seen.push(uiEnabled(layer.state)));
  layer.lifecycle.setLiveOnly(false);
  await flush();
  await settle(t);
  assert.deepEqual(layer.ids(), ['cal-1', 'tw-1', 'still-1']);
  layer.lifecycle.setLiveOnly(true);
  await flush();
  await settle(t);
  assert.deepEqual(layer.ids(), []);
  assert.equal(layer.state._packNotes[0], NO_LIVE_CAMERA_NOTE);
  assert.equal(layer.calls.disable, 2, 'each reload switched off for its load');
  assert.ok(seen.length > 0);
  assert.deepEqual(
    seen.filter((on) => !on),
    [],
    'no notification read the layer as off',
  );
  assert.equal(layer.state._enabled, true);
  layer.lifecycle.methods.disable();
  assert.equal(seen.at(-1), false, 'the person switching it off');
});

test('the person switching off while a LIVE ONLY reload loads reads as off, and the layer stays off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const layer = liveLayer(t, {
    live: { sources: [], live: { ...LIVE_ALL, on: 0 } },
    all: () => new Promise((resolve) => (release = resolve)),
  });
  await startLayer(t, layer);
  const seen = [];
  layer.state._listeners.add(() => seen.push(uiEnabled(layer.state)));
  layer.lifecycle.setLiveOnly(false);
  await flush();
  assert.ok(release, 'the reload is reading');
  assert.deepEqual(
    seen.filter((on) => !on),
    [],
  );
  layer.lifecycle.methods.disable();
  assert.equal(seen.at(-1), false);
  release({ sources: ALL });
  await flush();
  await settle(t);
  assert.equal(layer.state._enabled, false);
  assert.equal(seen.at(-1), false);
});
