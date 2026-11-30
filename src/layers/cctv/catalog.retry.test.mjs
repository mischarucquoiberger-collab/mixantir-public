import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalog, CAMERA_LIST_NOTE } from './catalog.js';
import { CATALOG_RETRY_DELAY_MS } from './policy.js';

// Variable names only: no key value appears anywhere in these fixtures.
const ottawa = Object.freeze({
  pack: 'ottawa',
  title: 'Ottawa',
  state: 'key-missing',
  keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
  keyRequired: true,
  keySet: false,
  keyRejected: false,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Records how a promise settled without awaiting it. setImmediate is not
// mocked, so `await flush()` is bounded: a regression in the retry count, the
// delay or the abort handling leaves `settled` false and the test fails
// instead of hanging the run (the runner sets no test timeout).
function track(promise) {
  const out = { settled: false, value: undefined, error: undefined };
  promise.then(
    (value) => {
      out.settled = true;
      out.value = value;
    },
    (error) => {
      out.settled = true;
      out.error = error;
    },
  );
  return out;
}

function setup(t, answers) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = {
    _sourceAbort: new AbortController(),
    _packNotes: Object.freeze([]),
  };
  let calls = 0;
  const source = {
    async getCatalog() {
      const next = answers[calls];
      calls += 1;
      if (typeof next === 'function') return next(state);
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
  return { state, part, calls: () => calls };
}

test('the retry waits two seconds and the note is the list-unavailable kind', () => {
  assert.equal(CATALOG_RETRY_DELAY_MS, 2000);
  assert.deepEqual(CAMERA_LIST_NOTE, {
    pack: 'camera-list',
    title: '',
    kind: 'list-unavailable',
    keyEnv: '',
  });
  assert.equal(Object.isFrozen(CAMERA_LIST_NOTE), true);
});

test('a good first read does not wait', async (t) => {
  const h = setup(t, [{ sources: [{ id: 'x' }], packs: [ottawa] }]);
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, [{ id: 'x' }]);
  assert.equal(h.calls(), 1);
  assert.equal(h.state._packNotes.length, 1);
  assert.equal(h.state._packNotes[0].kind, 'key-missing');
});

test('a failed read is asked for once more after 2 s', async (t) => {
  const h = setup(t, [
    new Error('Camera source HTTP 502'),
    { sources: [{ id: 'x' }], packs: [] },
  ]);
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(h.calls(), 1);
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(h.calls(), 1);
  assert.equal(run.settled, false);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, [{ id: 'x' }]);
  assert.equal(h.calls(), 2);
  assert.deepEqual(h.state._packNotes, []);
});

test('two failures show the sample cameras and say so', async (t) => {
  const h = setup(t, [new Error('one'), new Error('two')]);
  const run = track(h.part.loadCameraSources());
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, []);
  assert.equal(h.calls(), 2);
  assert.deepEqual(h.state._packNotes, [
    { pack: 'camera-list', title: '', kind: 'list-unavailable', keyEnv: '' },
  ]);
  assert.equal(Object.isFrozen(h.state._packNotes), true);
});

test('a cancelled layer does not wait', async (t) => {
  const h = setup(t, [new Error('one'), { sources: [] }]);
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, false);
  h.state._sourceAbort.abort();
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error?.name, 'AbortError');
  assert.equal(h.calls(), 1);
});

test('an abort is not retried', async (t) => {
  const h = setup(t, [new DOMException('stopped', 'AbortError')]);
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error?.name, 'AbortError');
  assert.equal(h.calls(), 1);
});

test('an answer without a camera list is empty, not a failure', async (t) => {
  const h = setup(t, [{ packs: [ottawa] }]);
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, []);
  assert.equal(h.calls(), 1);
  assert.equal(h.state._packNotes.length, 1);
  assert.equal(h.state._packNotes[0].kind, 'key-missing');
});

test('an answer that arrives after a cancel is thrown away', async (t) => {
  let answer;
  const late = new Promise((resolve) => {
    answer = resolve;
  });
  const h = setup(t, [() => late]);
  const before = h.state._packNotes;
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, false);
  h.state._sourceAbort.abort();
  answer({ sources: [{ id: 'x' }], packs: [ottawa] });
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error?.name, 'AbortError');
  assert.equal(run.value, undefined);
  assert.equal(h.state._packNotes, before);
  assert.deepEqual(h.state._packNotes, []);
  assert.equal(Object.isFrozen(h.state._packNotes), true);
  assert.equal(h.calls(), 1);
});

test('a layer cancelled during a failing read does not ask again', async (t) => {
  const h = setup(t, [
    (state) => {
      state._sourceAbort.abort();
      throw new Error('x');
    },
    { sources: [{ id: 'x' }], packs: [] },
  ]);
  const before = h.state._packNotes;
  const run = track(h.part.loadCameraSources());
  await flush();
  assert.equal(run.settled, true);
  assert.equal(run.error?.name, 'AbortError');
  assert.equal(h.calls(), 1);
  assert.equal(h.state._packNotes, before);
});
