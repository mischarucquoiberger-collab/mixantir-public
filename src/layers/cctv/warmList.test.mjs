// SPEC 22.12: the live camera list asked in the background before the first
// click (warmList.js), and the layer's first read taking that answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createWarmList,
  warmAppShown,
  WARM_LIST_AFTER_SHOWN_MS,
  WARM_LIST_SHOWN_LOOK_MS,
} from './warmList.js';
import {
  createCatalog,
  usablePrefetch,
  PREFETCH_MAX_AGE_MS,
} from './catalog.js';

async function flush() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

const NOT_READY = {
  sources: [{ id: 'de-1', feedType: 'hls' }],
  live: { enabled: true, complete: false, ready: false },
};
const READY = {
  sources: [
    { id: 'de-1', feedType: 'hls' },
    { id: 'cal-1', feedType: 'hls' },
  ],
  live: { enabled: true, complete: true, ready: true },
};

/** A page the test shows, hides and opens up. */
function fakePage({ shown = true } = {}) {
  const listeners = new Set();
  const loading = {
    classList: { contains: (name) => name === 'hidden' && page.shown },
  };
  const page = {
    shown,
    visibilityState: 'visible',
    documentElement: { getAttribute: () => null },
    getElementById: (id) => (id === 'loading-screen' ? loading : null),
    addEventListener: (type, fn) =>
      type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    listeners,
    setVisible(visible) {
      page.visibilityState = visible ? 'visible' : 'hidden';
      for (const fn of [...listeners]) fn();
    },
  };
  return page;
}

/** A source whose answers the test hands out; each ask is recorded. */
function fakeSource(answers) {
  const asks = [];
  return {
    asks,
    async getCatalog({ signal, liveOnly }) {
      const entry = { liveOnly, signal };
      asks.push(entry);
      const next = answers.shift();
      if (typeof next === 'function') return next(signal);
      return next;
    },
  };
}

function warm(t, { answers = [], shown = true, state = {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const layerState = { _liveOnly: true, _enabled: false, ...state };
  const source = fakeSource(answers);
  const page = fakePage({ shown });
  const part = createWarmList({ state: layerState, source });
  t.after(() => part.dispose());
  part.start({ document: page });
  return { state: layerState, source, page, part };
}

async function tick(t, ms) {
  t.mock.timers.tick(ms);
  await flush();
}

test('the app shown: the opening and the loading screen, and the Mac app overlay', () => {
  const page = fakePage({ shown: false });
  assert.equal(warmAppShown(page), false);
  page.shown = true;
  assert.equal(warmAppShown(page), true);
  const attrs = { 'data-mx-shell': 'overlay' };
  page.documentElement = { getAttribute: (name) => attrs[name] ?? null };
  assert.equal(warmAppShown(page), false, 'under the shell overlay');
  attrs['data-mx-handoff'] = 'go';
  assert.equal(warmAppShown(page), true);
  assert.equal(warmAppShown(null), false);
});

test('nothing is asked before the app is shown; then once, 2.5 s later', async (t) => {
  const h = warm(t, { answers: [READY], shown: false });
  await tick(t, 10_000);
  assert.equal(h.source.asks.length, 0, 'not shown: nothing');
  h.page.shown = true;
  await tick(t, WARM_LIST_SHOWN_LOOK_MS);
  await tick(t, WARM_LIST_AFTER_SHOWN_MS - 1);
  assert.equal(h.source.asks.length, 0);
  await tick(t, 1);
  assert.equal(h.source.asks.length, 1);
  assert.equal(h.source.asks[0].liveOnly, true, 'the live list only');
  assert.deepEqual(h.state._prefetchedCatalog.data, READY);
  assert.equal(typeof h.state._prefetchedCatalog.at, 'number');
  assert.equal(h.part.stats().phase, 'done', 'ready: it stops');
  await tick(t, 600_000);
  assert.equal(h.source.asks.length, 1);
});

test('while the census is not ready it asks again on the series, keeping the newest answer', async (t) => {
  const h = warm(t, { answers: [NOT_READY, NOT_READY, READY] });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 1);
  assert.deepEqual(h.state._prefetchedCatalog.data, NOT_READY);
  await tick(t, 3_999);
  assert.equal(h.source.asks.length, 1);
  await tick(t, 1);
  assert.equal(h.source.asks.length, 2, '4 s later');
  await tick(t, 10_000);
  assert.equal(h.source.asks.length, 3, '10 s later');
  assert.deepEqual(h.state._prefetchedCatalog.data, READY);
  await tick(t, 300_000);
  assert.equal(h.source.asks.length, 3, 'ready: no more');
});

test('a census that never gets ready is asked at most six more times', async (t) => {
  const h = warm(t, { answers: Array(20).fill(NOT_READY) });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  for (let i = 0; i < 10; i++) await tick(t, 60_000);
  assert.equal(h.source.asks.length, 7);
  assert.equal(h.part.stats().phase, 'done');
});

test('nothing with LIVE ONLY off; switched on again it asks 2.5 s later', async (t) => {
  const h = warm(t, { answers: [READY], state: { _liveOnly: false } });
  await tick(t, 60_000);
  assert.equal(h.source.asks.length, 0);
  h.state._liveOnly = true;
  h.part.liveOnlyChanged(true);
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 1);
});

test('LIVE ONLY switched off while the ask is in flight gives it up; on again asks afresh', async (t) => {
  let release;
  const h = warm(t, {
    answers: [() => new Promise((resolve) => (release = resolve)), READY],
  });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 1);
  assert.ok(h.state._prefetchInFlight, 'the layer can wait for it');
  h.state._liveOnly = false;
  h.part.liveOnlyChanged(false);
  assert.equal(h.source.asks[0].signal.aborted, true, 'given up');
  assert.equal(h.state._prefetchInFlight, null);
  release(NOT_READY);
  await flush();
  assert.equal(h.state._prefetchedCatalog, undefined, 'not kept');
  await tick(t, 60_000);
  assert.equal(h.source.asks.length, 1, 'nothing while off');
  h.state._liveOnly = true;
  h.part.liveOnlyChanged(true);
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 2);
  assert.deepEqual(h.state._prefetchedCatalog.data, READY);
});

test('a page hidden during the ask gives it up and goes on when shown', async (t) => {
  let release;
  const h = warm(t, {
    answers: [() => new Promise((resolve) => (release = resolve)), READY],
  });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  h.page.setVisible(false);
  assert.equal(h.source.asks[0].signal.aborted, true);
  release(NOT_READY);
  await tick(t, 120_000);
  assert.equal(h.source.asks.length, 1, 'a hidden page asks nothing');
  h.page.setVisible(true);
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 2);
  assert.equal(h.part.stats().phase, 'done');
});

test('Cameras on: it stops, and the first read waits for the ask in flight instead of asking again', async (t) => {
  let release;
  const h = warm(t, {
    answers: [() => new Promise((resolve) => (release = resolve))],
  });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  assert.equal(h.source.asks.length, 1);
  // The layer's init starts (CCTV ON) while the warm ask is in flight.
  h.state._initInFlight = 1;
  h.state._sourceAbort = new AbortController();
  h.state._packNotes = Object.freeze([]);
  const catalog = createCatalog({
    state: h.state,
    services: { locations: { CITY_POIS: {} } },
    parts: {},
    source: h.source,
  });
  const read = catalog.loadCameraSources();
  await flush();
  release(READY);
  const sources = await read;
  assert.deepEqual(
    sources.map((s) => s.id),
    ['de-1', 'cal-1'],
  );
  assert.equal(h.source.asks.length, 1, 'one request, not two');
  assert.equal(h.state._liveCensus.ready, true);
  assert.equal(h.part.stats().phase, 'done');
  assert.ok(!h.state._prefetchedCatalog, 'nothing left behind');
});

test('a warm ask that failed is asked again by the first read', async (t) => {
  let fail;
  const h = warm(t, {
    answers: [() => new Promise((_, reject) => (fail = reject)), READY],
  });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  h.state._initInFlight = 1;
  h.state._sourceAbort = new AbortController();
  h.state._packNotes = Object.freeze([]);
  const catalog = createCatalog({
    state: h.state,
    services: { locations: { CITY_POIS: {} } },
    parts: {},
    source: h.source,
  });
  const read = catalog.loadCameraSources();
  await flush();
  fail(new Error('offline'));
  const sources = await read;
  assert.equal(sources.length, 2);
  assert.equal(h.source.asks.length, 2);
});

test('a kept answer is used only while fresh and made with the same choice', () => {
  const at = 1_000_000;
  const kept = { liveOnly: true, data: READY, at };
  assert.equal(usablePrefetch(kept, true, at + PREFETCH_MAX_AGE_MS), kept);
  assert.equal(usablePrefetch(kept, true, at + PREFETCH_MAX_AGE_MS + 1), null);
  assert.equal(usablePrefetch(kept, false, at), null, 'another choice');
  // One without a time was made just now by the layer's own watch.
  assert.ok(usablePrefetch({ liveOnly: true, data: READY }, true, at));
  assert.equal(usablePrefetch({ liveOnly: true, data: null }, true, at), null);
});

test('the first read skips a kept answer older than 60 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const source = fakeSource([READY]);
  const state = {
    _liveOnly: true,
    _sourceAbort: new AbortController(),
    _packNotes: Object.freeze([]),
    _prefetchedCatalog: {
      liveOnly: true,
      data: NOT_READY,
      at: Date.now() - PREFETCH_MAX_AGE_MS - 1,
    },
  };
  const catalog = createCatalog({
    state,
    services: { locations: { CITY_POIS: {} } },
    parts: {},
    source,
  });
  const sources = await catalog.loadCameraSources();
  assert.equal(sources.length, 2, 'asked afresh');
  assert.equal(source.asks.length, 1);
});

test('dispose ends the timers and an ask in flight', async (t) => {
  const h = warm(t, { answers: [() => new Promise(() => {})] });
  await tick(t, WARM_LIST_AFTER_SHOWN_MS);
  h.part.dispose();
  assert.equal(h.source.asks[0].signal.aborted, true);
  assert.equal(h.state._prefetchInFlight, null);
  assert.equal(h.page.listeners.size, 0);
  await tick(t, 600_000);
  assert.equal(h.source.asks.length, 1);
});

test('a layer already started at the app start is never warmed', async (t) => {
  const h = warm(t, { answers: [READY], state: { _enabled: true } });
  await tick(t, 60_000);
  assert.equal(h.source.asks.length, 0);
  assert.equal(h.part.stats().phase, 'done');
});
