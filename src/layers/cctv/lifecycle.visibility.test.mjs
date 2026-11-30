// src/layers/cctv/lifecycle.visibility.test.mjs
// C14 (stage 2): the layer keeps exactly one visibilitychange listener (P6);
// it tells the cards and then the monitor (the live-video supervisor).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import * as picking from '../../data/pickRegistry.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

/** A part whose members are `own`'s, and any other a function that does
 *  nothing. */
const inert = (own = {}) =>
  new Proxy(own, {
    get: (target, name) => (name in target ? target[name] : () => {}),
  });

/** A fake document that keeps the visibilitychange handlers in a Set. */
function installDocument(t) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const before = globalThis.document;
  const handlers = new Set();
  globalThis.document = {
    hidden: false,
    addEventListener(type, handler) {
      if (type === 'visibilitychange') handlers.add(handler);
    },
    removeEventListener(type, handler) {
      if (type === 'visibilitychange') handlers.delete(handler);
    },
  };
  t.after(() => {
    if (had) globalThis.document = before;
    else delete globalThis.document;
  });
  return handlers;
}

async function initLifecycle(t, { cards, projection }) {
  const handlers = installDocument(t);
  const viewer = {};
  bindRenderer(viewer, { camera: fakeCameraPort().port });
  viewer.scene = { canvas: {}, pick: () => null };
  const fake = fakeInputUnderLabel(viewer, { beneath: () => null });
  t.after(() => fake.destroy());
  const state = { _listeners: new Set() };
  const lifecycle = createLifecycle({
    state,
    services: {
      activation: {},
      picking,
      focus: {},
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts: {
      calibration: { loadCalibrationStore: () => new Map() },
      catalog: {
        loadCameraSources: async () => [],
        buildCatalogFromSources: () => [],
        seedCatalog: () => [],
      },
      ground: {
        resolveGroundPriors: async () => [],
        currentSurfaceRegime: () => null,
      },
      rendering: inert({ refreshHorizonCulling: () => false }),
      health: { syncHealthState: async () => {} },
      geometryQueue: inert(),
      geometry: inert(),
      drawSets: inert(),
      cards,
      projection,
      presentation: inert(),
      navigation: inert(),
      hover: inert(),
      selection: {
        bindCctvWorldClickGesture: (input, onClick) => input.onClick(onClick),
        extractPickedCameraId: () => null,
        cctvEmptyClickDeselects: () => false,
        deactivateActiveCamera: () => {},
      },
    },
  });
  // Init's bounded wait for ground heights never runs out here.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await lifecycle.methods.init(viewer);
  t.after(() => state._clickSubscription?.());
  return { lifecycle, handlers, viewer };
}

test('the one listener tells the cards and then the monitor', async (t) => {
  const calls = [];
  const { handlers } = await initLifecycle(t, {
    cards: inert({ handleVisibilityChange: () => calls.push('cards') }),
    projection: inert({
      handleVisibilityChange: () => calls.push('projection'),
    }),
  });
  assert.equal(handlers.size, 1);
  const [handler] = handlers;
  handler();
  assert.deepEqual(calls, ['cards', 'projection']);
});

test('a part without the method does not break it', async (t) => {
  const { handlers } = await initLifecycle(t, {
    cards: { teardownAmbientCards() {} },
    projection: { clearProjectionOverlay() {} },
  });
  assert.equal(handlers.size, 1);
  const [handler] = handlers;
  assert.doesNotThrow(() => handler());
});

test('destroy removes it', async (t) => {
  const { lifecycle, handlers } = await initLifecycle(t, {
    cards: inert(),
    projection: inert(),
  });
  assert.equal(handlers.size, 1);
  lifecycle.methods.destroy();
  assert.equal(handlers.size, 0);
});

test('a second init keeps one listener', async (t) => {
  const { lifecycle, handlers, viewer } = await initLifecycle(t, {
    cards: inert(),
    projection: inert(),
  });
  await lifecycle.methods.init(viewer);
  assert.equal(handlers.size, 1);
  lifecycle.methods.destroy();
  assert.equal(handlers.size, 0);
});
