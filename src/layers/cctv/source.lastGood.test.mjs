import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvSource } from './index.js';

const camera = {
  id: 'pack/camera ?x',
  name: 'Camera & road',
  city: 'Austin',
  lat: 30.267,
  lon: -97.744,
  headingDeg: 45,
  fovDeg: 60,
  pitchDeg: -12,
};

const BASE = 'https://example.test';

test('picture URLs ask for the last good frame', () => {
  const source = createCctvSource();
  const url = new URL(source.getFrameUrl(camera), BASE);
  assert.equal(url.searchParams.get('lastGood'), '1');
  for (const name of [
    'label',
    'city',
    'lat',
    'lon',
    'heading',
    'fov',
    'pitch',
    'ts',
  ]) {
    assert.ok(url.searchParams.has(name), name);
  }
  const keys = [...url.searchParams.keys()];
  assert.equal(keys.at(-1), 'lastGood', 'lastGood is the last parameter');
  assert.equal(url.searchParams.get('label'), camera.name);
  assert.equal(url.searchParams.get('lat'), '30.267000');
});

test('the tick still follows the cadence', (t) => {
  t.mock.method(Date, 'now', () => 1_800_000_123_456);
  const source = createCctvSource();
  assert.equal(
    new URL(source.getFrameUrl(camera), BASE).searchParams.get('ts'),
    '180000012',
  );
  assert.equal(
    new URL(source.getFrameUrl(camera, 60000), BASE).searchParams.get('ts'),
    '30000002',
  );
});

test('the tool read stays a plain request', async () => {
  let requested = '';
  const source = createCctvSource({
    fetchImpl: async (url) => {
      requested = url;
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'image/jpeg' },
      });
    },
  });
  await source.getFrame(camera);
  assert.ok(requested, 'getFrame made a request');
  assert.equal(new URL(requested, BASE).searchParams.has('lastGood'), false);
});
