import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirmsSource, _resetFirmsKeyStatusForTest } from './source.js';

// The "server has a key" answer is remembered for the whole page; every test
// starts from a page that has not asked yet.
test.beforeEach(() => _resetFirmsKeyStatusForTest());

test('a malformed successful response is never accepted as an empty fire snapshot', async () => {
  for (const payload of [{}, { fires: null }, { fires: {} }]) {
    const source = createFirmsSource({
      fetchImpl: async () => ({ ok: true, json: async () => payload }),
    });
    await assert.rejects(source.getSnapshot(), /Malformed fire snapshot/);
  }
});
test('optional-key guidance is distinct from denial or upstream failure', async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const source = createFirmsSource({
      fetchImpl: async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'no_key' }),
      }),
    });
    if (status === 503)
      assert.deepEqual(await source.getSnapshot(), { keyRequired: true });
    else
      await assert.rejects(
        source.getSnapshot(),
        new RegExp(`FIRMS HTTP ${status}`),
      );
  }
});
test('response-body completion honors cancellation without replacing records', async () => {
  const abort = new AbortController();
  const source = createFirmsSource({
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        abort.abort();
        return { fires: [] };
      },
    }),
  });
  await assert.rejects(source.getSnapshot({ signal: abort.signal }), {
    name: 'AbortError',
  });
});

test('a server that says it has no key is not asked for fires', async () => {
  const urls = [];
  const source = createFirmsSource({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url === '/api/firms/status')
        return { ok: true, status: 200, json: async () => ({ hasKey: false }) };
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.deepEqual(await source.getSnapshot(), { keyRequired: true });
  assert.deepEqual(await source.getSnapshot(), { keyRequired: true });
  assert.deepEqual(urls, ['/api/firms/status', '/api/firms/status']);
});

test('a keyed server is asked for its status once', async () => {
  const urls = [];
  const source = createFirmsSource({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url === '/api/firms/status')
        return { ok: true, status: 200, json: async () => ({ hasKey: true }) };
      return { ok: true, json: async () => ({ fires: [] }) };
    },
  });
  await source.getSnapshot();
  await source.getSnapshot();
  assert.deepEqual(urls, ['/api/firms/status', '/api/firms', '/api/firms']);
});

test('an unreadable status leaves the answer to the feed', async () => {
  for (const status of [
    async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => {
      throw new TypeError('offline');
    },
    async () => ({ ok: true, json: async () => ({}) }),
  ]) {
    const urls = [];
    const source = createFirmsSource({
      fetchImpl: async (url) => {
        urls.push(url);
        if (url === '/api/firms/status') return status();
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: 'no_key' }),
        };
      },
    });
    assert.deepEqual(await source.getSnapshot(), { keyRequired: true });
    assert.deepEqual(urls, ['/api/firms/status', '/api/firms']);
  }
});

test('a fire body that finishes after cancellation is not accepted', async () => {
  const abort = new AbortController();
  const urls = [];
  const source = createFirmsSource({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url === '/api/firms/status')
        return { ok: true, status: 200, json: async () => ({ hasKey: true }) };
      return {
        ok: true,
        json: async () => {
          abort.abort();
          return { fires: [] };
        },
      };
    },
  });
  await assert.rejects(source.getSnapshot({ signal: abort.signal }), {
    name: 'AbortError',
  });
  assert.deepEqual(urls, ['/api/firms/status', '/api/firms']);
});

test('a positive status answer is remembered for the whole page', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url === '/api/firms/status')
      return { ok: true, status: 200, json: async () => ({ hasKey: true }) };
    return { ok: true, json: async () => ({ fires: [] }) };
  };
  // Spot conditions builds a new source for every read.
  await createFirmsSource({ fetchImpl }).getSnapshot();
  await createFirmsSource({ fetchImpl }).getSnapshot();
  await createFirmsSource({ fetchImpl }).getSnapshot();
  assert.deepEqual(urls, [
    '/api/firms/status',
    '/api/firms',
    '/api/firms',
    '/api/firms',
  ]);
});

test('a keyless answer is not remembered across sources', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url === '/api/firms/status')
      return { ok: true, status: 200, json: async () => ({ hasKey: false }) };
    throw new Error(`unexpected ${url}`);
  };
  assert.deepEqual(await createFirmsSource({ fetchImpl }).getSnapshot(), {
    keyRequired: true,
  });
  assert.deepEqual(await createFirmsSource({ fetchImpl }).getSnapshot(), {
    keyRequired: true,
  });
  assert.deepEqual(urls, ['/api/firms/status', '/api/firms/status']);
});

test('the test reset forgets a remembered key', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url === '/api/firms/status')
      return { ok: true, status: 200, json: async () => ({ hasKey: true }) };
    return { ok: true, json: async () => ({ fires: [] }) };
  };
  await createFirmsSource({ fetchImpl }).getSnapshot();
  _resetFirmsKeyStatusForTest();
  await createFirmsSource({ fetchImpl }).getSnapshot();
  assert.deepEqual(urls, [
    '/api/firms/status',
    '/api/firms',
    '/api/firms/status',
    '/api/firms',
  ]);
});
