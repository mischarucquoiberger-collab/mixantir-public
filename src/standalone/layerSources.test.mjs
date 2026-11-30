import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLayerSources } from './layerSources.js';

test('traffic and installations own separate local OpenFreeMap lifetimes', () => {
  const mapTiles = [];
  const mapTileOptions = [];
  const sources = createStandaloneLayerSources(
    {},
    {
      createMapTiles(options) {
        mapTileOptions.push(options);
        const source = {
          clears: 0,
          clear() {
            this.clears++;
          },
          getMetadata: async () => ({
            template:
              'https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf',
          }),
          fetchBounds: async () => ({ tiles: [], loadedTiles: [] }),
        };
        mapTiles.push(source);
        return source;
      },
    },
  );

  assert.equal(mapTiles.length, 2);
  assert.notEqual(mapTiles[0], mapTiles[1]);
  const decoded = { roads: ['road'], military: ['site'] };
  assert.deepEqual(mapTileOptions[0].selectDecoded(decoded), {
    roads: ['road'],
  });
  assert.deepEqual(mapTileOptions[1].selectDecoded(decoded), {
    military: ['site'],
  });
  sources.traffic.resetFlowTileCache();
  assert.deepEqual(
    mapTiles.map((source) => source.clears),
    [1, 0],
    'traffic reset cannot clear installation work',
  );
  sources.installations.destroy();
  assert.deepEqual(
    mapTiles.map((source) => source.clears),
    [1, 1],
    'installation destroy cannot clear traffic work',
  );
});

test("the app's vessel source asks the server for its key status first", async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return Response.json({ hasKey: false, status: 'missing-key' });
  });
  await assert.rejects(createStandaloneLayerSources().vessels.getSnapshot(), {
    code: 'key-required',
  });
  assert.deepEqual(urls, ['http://localhost/api/vessels/status']);
});
