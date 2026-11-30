import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { createGround } from './ground.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

// Switching Cameras on must show the camera count within 2 s (state packs
// spec, L9), also when ground heights are not saved yet and the terrain
// service takes 5 to 12 s a chunk. Init waits for the heights at most this
// long, which leaves room to build the records within the 2 s.
const COUNT_BUDGET_MS = 1500;

/** A part whose members are `own`'s, and any other a function that does
 *  nothing. */
const inert = (own = {}) =>
  new Proxy(own, {
    get: (target, name) => (name in target ? target[name] : () => {}),
  });

/** Lets every pending promise step run (setImmediate is not mocked). */
async function flush() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** A layer whose ground heights answer only when the test says so. */
function layerWithHangingHeights(t) {
  const viewer = {};
  bindRenderer(viewer, { camera: fakeCameraPort().port });
  viewer.scene = { canvas: {}, pick: () => null };
  const input = fakeInput(viewer);
  t.after(() => input.destroy());

  const catalog = [
    { id: 'cam-a', lat: 40, lon: -83, mountHeightM: 6, groundElevationM: 10 },
    { id: 'cam-b', lat: 41, lon: -82, mountHeightM: 8, groundElevationM: 20 },
  ];
  let answerHeights = null;
  const heightRequests = [];
  const moved = [];
  const published = [];
  const state = {};
  const services = {
    activation: {},
    picking: inert(),
    focus: {},
    render: inert(),
    ground: { resolveGroundFloorCells: async () => {} },
    terrain: {
      resolveEllipsoidalGround: (coords) => {
        heightRequests.push(coords);
        return new Promise((resolve) => {
          answerHeights = resolve;
        });
      },
    },
  };
  const parts = {
    calibration: { loadCalibrationStore: () => new Map() },
    catalog: {
      loadCameraSources: async () => [{ id: 'list' }],
      buildCatalogFromSources: () => catalog,
      seedCatalog: () => [],
    },
    model: inert(),
    rendering: inert({
      refreshHorizonCulling: () => false,
      moveCameraIcon: (record) => moved.push(record.camera.id),
    }),
    health: { syncHealthState: async () => {} },
    presentation: {
      notifyListeners: () => published.push(state._count),
    },
    geometryQueue: inert(),
    geometry: inert(),
    cards: inert(),
    projection: inert(),
    navigation: inert(),
    hover: inert(),
    selection: inert({ bindCctvWorldClickGesture: () => () => {} }),
  };
  parts.ground = createGround({ state, services, parts });
  const lifecycle = createLifecycle({ state, services, parts });
  t.after(() => {
    state._clickSubscription?.();
    lifecycle.detachViewListeners();
  });
  return {
    viewer,
    state,
    lifecycle,
    heightRequests,
    moved,
    published,
    answer: (priors) => answerHeights(priors),
  };
}

test(
  'the camera count shows within the budget while ground heights never answer',
  { timeout: 20_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const layer = layerWithHangingHeights(t);
    let initDone = false;
    const run = layer.lifecycle.methods.init(layer.viewer).then(() => {
      initDone = true;
    });
    await flush();
    assert.equal(layer.heightRequests.length, 1, 'one batch for the catalog');
    assert.equal(initDone, false, 'init is waiting for the heights');

    t.mock.timers.tick(COUNT_BUDGET_MS);
    await flush();
    assert.equal(initDone, true, 'init finished without the heights');
    assert.equal(layer.state._count, 2);
    assert.ok(layer.published.includes(2), 'the count went to the panel');
    // Until the heights come, each icon stands on the catalog's ground.
    const [a, b] = layer.state._records;
    assert.equal(a.groundPrior, null);
    assert.equal(a.camera.absoluteHeightM, 16);
    assert.equal(b.camera.absoluteHeightM, 28);
    await run;
  },
);

test(
  'ground heights that come after the count are still applied',
  { timeout: 20_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const layer = layerWithHangingHeights(t);
    let initDone = false;
    const run = layer.lifecycle.methods.init(layer.viewer).then(() => {
      initDone = true;
    });
    await flush();
    t.mock.timers.tick(COUNT_BUDGET_MS);
    await flush();
    assert.equal(initDone, true, 'init finished without the heights');
    await run;
    assert.equal(layer.state._count, 2);
    const before = layer.published.length;

    // The terrain service answers 10 s later.
    t.mock.timers.tick(10_000);
    layer.answer([
      { ellipsoid: 230, source: 'reearth' },
      { ellipsoid: 250, source: 'reearth' },
    ]);
    await flush();
    const [a, b] = layer.state._records;
    assert.deepEqual(a.groundPrior, { ellipsoid: 230, source: 'reearth' });
    assert.equal(a.camera.absoluteHeightM, 236);
    assert.equal(b.camera.absoluteHeightM, 258);
    assert.deepEqual(layer.moved, ['cam-a', 'cam-b'], 'both icons moved');
    assert.ok(layer.published.length > before, 'the panel was told');
  },
);
