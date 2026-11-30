import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselSource } from './standalone.js';

const answering = (status, payload) => async () => ({
  ok: status < 400,
  status,
  headers: { get: () => null },
  json: async () => payload,
});

test('a vessels server with no AISStream key refuses as key-required, a down feed as unavailable', async () => {
  const keyless = createVesselSource({
    fetchImpl: answering(503, { status: 'missing-key' }),
  });
  await assert.rejects(keyless.getSnapshot(), {
    code: 'key-required',
    message: 'AISSTREAM_API_KEY not set',
  });
  const down = createVesselSource({
    fetchImpl: answering(503, { status: 'error' }),
  });
  await assert.rejects(down.getSnapshot(), {
    code: 'unavailable',
    message: 'feed down',
  });
});

/** A fetch that records each URL and answers by the first matching prefix. */
function recording(answers) {
  const urls = [];
  return {
    urls,
    fetchImpl: async (url) => {
      urls.push(url);
      for (const [match, answer] of answers)
        if (url.startsWith(match)) return answer();
      throw new Error(`unexpected ${url}`);
    },
  };
}

test('a vessel source told the server has no key asks for no rows', async () => {
  const { urls, fetchImpl } = recording([
    [
      'http://example.test/api/vessels/status',
      answering(200, { hasKey: false, status: 'missing-key' }),
    ],
  ]);
  const source = createVesselSource({
    origin: () => 'http://example.test',
    keyStatusUrl: '/api/vessels/status',
    fetchImpl,
  });
  await assert.rejects(source.getSnapshot(), {
    name: 'LiveSourceError',
    code: 'key-required',
    message: 'AISSTREAM_API_KEY not set',
  });
  assert.deepEqual(urls, ['http://example.test/api/vessels/status']);
});

test('a keyed vessels server is asked for its key status once', async () => {
  const { urls, fetchImpl } = recording([
    [
      'http://example.test/api/vessels/status',
      answering(200, { hasKey: true }),
    ],
    [
      'http://example.test/api/vessels?',
      answering(200, { rows: [], source: 'AISStream', status: 'live' }),
    ],
  ]);
  const source = createVesselSource({
    origin: () => 'http://example.test',
    keyStatusUrl: '/api/vessels/status',
    fetchImpl,
  });
  await source.getSnapshot({ maxRows: 500 });
  await source.getSnapshot({ maxRows: 500 });
  assert.deepEqual(urls, [
    'http://example.test/api/vessels/status',
    'http://example.test/api/vessels?maxRows=500',
    'http://example.test/api/vessels?maxRows=500',
  ]);
});

test('an unreadable key status leaves the answer to the rows route', async () => {
  const { urls, fetchImpl } = recording([
    ['http://example.test/api/vessels/status', answering(404, {})],
    [
      'http://example.test/api/vessels?',
      answering(503, { status: 'missing-key' }),
    ],
  ]);
  const source = createVesselSource({
    origin: () => 'http://example.test',
    keyStatusUrl: '/api/vessels/status',
    fetchImpl,
  });
  await assert.rejects(source.getSnapshot(), { code: 'key-required' });
  assert.equal(urls.length, 2);
});

test('without a key status address nothing extra is asked', async () => {
  const { urls, fetchImpl } = recording([
    [
      'http://example.test/api/vessels?',
      answering(200, { rows: [], source: 'AISStream', status: 'live' }),
    ],
  ]);
  const source = createVesselSource({
    origin: () => 'http://example.test',
    fetchImpl,
  });
  await source.getSnapshot();
  assert.deepEqual(urls, ['http://example.test/api/vessels?maxRows=12000']);
});

test('without a key status address two loads started together have both asked before either answers', async () => {
  const urls = [];
  const pending = [];
  const source = createVesselSource({
    origin: () => 'http://example.test',
    fetchImpl: (url) => {
      urls.push(url);
      return new Promise((resolve) => pending.push(resolve));
    },
  });
  const first = source.getSnapshot();
  const second = source.getSnapshot();
  assert.equal(urls.length, 2);
  const live = answering(200, {
    rows: [],
    source: 'AISStream',
    status: 'live',
  });
  for (const resolve of pending) resolve(await live());
  await Promise.all([first, second]);
});
