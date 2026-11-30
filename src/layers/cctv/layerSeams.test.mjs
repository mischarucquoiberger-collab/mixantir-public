// src/layers/cctv/layerSeams.test.mjs
// C6: the real layer object offers the two calls the camera panel uses, so a
// unit test that injects them by hand cannot hide their absence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvSource, createCctvLayer } from './index.js';

function buildLayer() {
  const noop = () => {};
  const services = {
    overlays: {
      clearOverlaySource: noop,
      hitTestWorldOverlay: noop,
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
    },
    sprites: {},
    activation: {},
    locations: {},
    picking: { unregisterPickOwner: noop },
    terrain: {},
    ground: {},
    mesh: {},
    focus: {},
    render: { releaseContinuousRender: noop },
  };
  const counter = { calls: 0 };
  const source = {
    ...createCctvSource(),
    getHealth: async () => {
      counter.calls += 1;
      return { cameras: [] };
    },
  };
  return { layer: createCctvLayer({ services, source }), counter };
}

test('the layer offers the two calls the panel uses', () => {
  const { layer } = buildLayer();
  assert.equal(typeof layer.noteFrameSettled, 'function');
  assert.equal(typeof layer.getActiveFeed, 'function');
  assert.equal(layer.getActiveFeed(), null);
});

test('a settled picture asks nothing of a layer that is off', async () => {
  const { layer, counter } = buildLayer();
  assert.doesNotThrow(() => layer.noteFrameSettled('x'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(counter.calls, 0);
});

test('the layer offers the LIVE wall calls, and a layer that is off samples nothing', async () => {
  const { layer, counter } = buildLayer();
  assert.equal(typeof layer.worldSample, 'function');
  assert.equal(typeof layer.openWallSession, 'function');
  assert.deepEqual(layer.worldSample(), { tiles: [], bench: [] });
  const changes = [];
  const session = layer.openWallSession({
    tiles: [{ id: 'x', name: 'X', city: 'Y', operator: 'Z', daylight: true }],
    onChange: (change) => changes.push(change),
  });
  assert.equal(typeof session.close, 'function');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(changes, [{ closed: true, tiles: [] }]);
  assert.equal(counter.calls, 0);
  session.close();
});

test('the layer names the camera a picked part of its drawing belongs to', () => {
  const { layer } = buildLayer();
  assert.equal(typeof layer.pickedItemId, 'function');
  assert.equal(layer.pickedItemId('cctv-x-ray-br'), null, 'no cameras yet');
});
