// The camera catalog keeps each pack's last good list (memory, and on disk
// with a cache directory), reuses it while it is fresh, serves it when a
// refresh fails, starts without a pack that was slow and empty twice in a
// row, retries a pack its request budget refused, and builds one status row
// per pack for the camera list it describes.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import {
  CCTV_KEYED_LIST_REFRESH_MS,
  CCTV_LIST_VOLATILE_STALE_MAX_MS,
  CCTV_SOURCE_CACHE_MS,
} from '../../server/providers/cctv/constants.js';
import {
  packFailure,
  packFingerprint,
} from '../../server/providers/cctv/packStatus.js';

const TTL = CCTV_SOURCE_CACHE_MS;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const T0 = 1_000_000;

/** The five key variables, removed so no real key can reach a test. */
const NO_KEYS = {
  WSDOT_API_KEY: undefined,
  OHGO_API_KEY: undefined,
  ONTARIO_511_API_KEY: undefined,
  TFL_APP_KEY: undefined,
  OTTAWA_CAMERA_CERTIFICATE: undefined,
};

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  const all = {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    ...NO_KEYS,
    ...env,
  };
  for (const [name, value] of Object.entries(all)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolve with the promise's value, or 'waited' after `ms`. */
async function within(promise, ms) {
  let timer;
  const result = await Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve('waited'), ms);
    }),
  ]);
  clearTimeout(timer);
  return result;
}

/** Poll `check` up to 60 times, 10 ms apart. */
async function until(check, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

/** A clock, quiet console lines, temp directories and a catalog factory. */
function setup(t, env = {}) {
  withEnv(t, env);
  // No test here may reach the network: fake packs never fetch, and a real
  // loader that did would fail here instead of calling a provider.
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  const clock = { t: T0 };
  t.mock.method(Date, 'now', () => clock.t);
  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-resilience-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  const dir = path.join(base, 'cache');
  const make = (livePacks, options = {}) => {
    const catalog = createCctvCatalog({
      sourceRoot: root,
      cacheDir: dir,
      livePacks,
      ...options,
    });
    t.after(() => catalog.dispose());
    return catalog;
  };
  return { clock, logs, warns, root, dir, make };
}

const makeRows = (name, count, over = {}) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${name}-${i}`,
    name: `${name} camera ${i}`,
    lat: 40 + i * 0.001,
    lon: -80,
    feedType: 'image',
    url: '',
    ...over,
  }));

/** Rows with non-enumerable loader metadata, as the real loaders return them. */
function withMeta(rows, meta) {
  for (const [name, value] of Object.entries(meta))
    Object.defineProperty(rows, name, { value, enumerable: false });
  return rows;
}

/**
 * A fake pack. `load(call, options)` answers (default: `rows` rows); the
 * pack counts its calls and records the options each call received.
 */
function fakePack(name, { rows = 0, load, ...meta } = {}) {
  const pack = {
    name,
    title: `Pack ${name}`,
    envToken: name.toUpperCase().replace(/-/g, '_'),
    flag: null,
    optIn: false,
    keyEnv: null,
    keyRequired: false,
    enabled: () => true,
    calls: 0,
    options: [],
    ...meta,
  };
  pack.load = async (options) => {
    pack.calls += 1;
    pack.options.push(options);
    return load ? load(pack.calls, options) : makeRows(name, rows);
  };
  return pack;
}

/** A load the test settles later. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const count = (sources, name) =>
  sources.filter((source) => source.pack === name).length;
const status = (catalog, name, sources) =>
  catalog.packStatus(sources).find((row) => row.pack === name);

/** Write a saved record for `pack` the way an earlier catalog would have. */
function writeSaved(dir, pack, record) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `list-${pack.name}.json`),
    JSON.stringify({
      v: 1,
      pack: pack.name,
      fingerprint: packFingerprint(pack),
      fetchedAt: null,
      failedAt: null,
      failReason: null,
      slowFails: 0,
      available: null,
      region: null,
      reservedCount: null,
      via: null,
      warning: null,
      refreshMs: null,
      sources: null,
      ...record,
    }),
  );
}

const readSaved = (dir, name) =>
  JSON.parse(fs.readFileSync(path.join(dir, `list-${name}.json`), 'utf8'));

test('the catalog is inert until the first request', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', { rows: 3 });
  s.make([alpha]);
  await sleep(20);
  assert.equal(alpha.calls, 0);
  assert.equal(fs.existsSync(s.dir), false);
});

test('a restart serves the saved list at once and makes no upstream call while it is fresh', async (t) => {
  const s = setup(t);
  const a = s.make([fakePack('alpha', { rows: 3 })]);
  const first = await a();
  assert.equal(first.length, 3);
  assert.ok(fs.existsSync(path.join(s.dir, 'list-alpha.json')));

  const alphaB = fakePack('alpha', { load: () => new Promise(() => {}) });
  const b = s.make([alphaB]);
  const served = await within(b(), 200);
  assert.notEqual(served, 'waited');
  assert.deepEqual(served, first);
  assert.equal(alphaB.calls, 0);
  assert.equal(status(b, 'alpha').state, 'ok');
  assert.equal(status(b, 'alpha').source, 'saved');
  assert.equal(status(b, 'alpha').count, 3);
  assert.equal(b.catalogInfo().refreshing, false);
});

test('an unchanged list that was checked again is still fresh for the next start', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', { rows: 3 });
  const a = s.make([alpha]);
  await a();
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => alpha.calls === 2));
  await sleep(20);

  s.clock.t = T0 + 16 * MINUTE;
  const alphaB = fakePack('alpha', { rows: 3 });
  const b = s.make([alphaB]);
  assert.equal((await b()).length, 3);
  await sleep(30);
  assert.equal(alphaB.calls, 0);
});

test('a saved list older than its refresh time is served at once and refreshed in the background', async (t) => {
  const s = setup(t);
  await s.make([fakePack('alpha', { rows: 3 })])();
  s.clock.t += 16 * MINUTE;
  const alphaB = fakePack('alpha', { rows: 4 });
  const b = s.make([alphaB]);
  const first = await b();
  assert.equal(first.length, 3);
  assert.equal(status(b, 'alpha').state, 'stale');
  assert.equal(
    status(b, 'alpha').message,
    'Showing the saved list; refreshing',
  );
  assert.equal(b.catalogInfo().refreshing, true);
  assert.ok(await until(async () => (await b()).length === 4));
  assert.equal(alphaB.calls, 1);
  assert.ok(
    await until(
      () =>
        status(b, 'alpha').state === 'ok' &&
        b.catalogInfo().refreshing === false,
    ),
  );
  assert.equal(status(b, 'alpha').source, 'live');
});

test('a keyed list is reused for six hours', async (t) => {
  const s = setup(t);
  const keyed = { refreshMs: CCTV_KEYED_LIST_REFRESH_MS };
  await s.make([fakePack('alpha', { rows: 3, ...keyed })])();

  s.clock.t = T0 + 5 * HOUR + 59 * MINUTE;
  const alphaB = fakePack('alpha', { rows: 3, ...keyed });
  const b = s.make([alphaB]);
  assert.equal((await b()).length, 3);
  await sleep(30);
  assert.equal(alphaB.calls, 0);
  assert.equal(status(b, 'alpha').state, 'ok');

  s.clock.t = T0 + 6 * HOUR + 1;
  const alphaC = fakePack('alpha', { rows: 3, ...keyed });
  const c = s.make([alphaC]);
  assert.equal((await c()).length, 3);
  assert.equal(status(c, 'alpha').state, 'stale');
  assert.ok(await until(() => alphaC.calls === 1));
});

test('a loader can ask for an earlier refresh', async (t) => {
  const s = setup(t);
  const keyed = { refreshMs: CCTV_KEYED_LIST_REFRESH_MS };
  const early = () =>
    withMeta(makeRows('alpha', 3), { refreshMs: 900000, warning: 'http-503' });
  await s.make([fakePack('alpha', { load: early, ...keyed })])();

  s.clock.t = T0 + 14 * MINUTE;
  const alphaB = fakePack('alpha', { load: early, ...keyed });
  const b = s.make([alphaB]);
  assert.equal((await b()).length, 3);
  await sleep(30);
  assert.equal(alphaB.calls, 0);
  assert.equal(status(b, 'alpha').state, 'ok');
  assert.equal(status(b, 'alpha').lastError, 'http-503');

  s.clock.t = T0 + 16 * MINUTE;
  const alphaC = fakePack('alpha', { load: early, ...keyed });
  const c = s.make([alphaC]);
  assert.equal((await c()).length, 3);
  assert.equal(status(c, 'alpha').state, 'stale');
  assert.ok(await until(() => alphaC.calls === 1));
});

test('a saved list past its maximum age is not used (a short-lived one only for its places, its pictures held)', async (t) => {
  const s = setup(t);
  const later = () => sleep(30).then(() => makeRows('alpha', 4));
  await s.make([fakePack('alpha', { rows: 3 })])();
  s.clock.t = T0 + 25 * HOUR;
  const alphaB = fakePack('alpha', { load: later });
  const served = await s.make([alphaB])();
  assert.equal(served.length, 4, 'the start waited for the loader');
  assert.equal(alphaB.calls, 1);

  // Rule changed on 23 November 2026 (cold start): a short-lived list past
  // its maximum age but under 24 hours keeps its places in the first list at
  // once, with its pictures held, and the one download that follows
  // replaces its cameras. Before, the start waited for that download.
  const volatile = { maxAge: CCTV_LIST_VOLATILE_STALE_MAX_MS };
  s.clock.t = T0;
  await s.make([fakePack('beta', { rows: 3, ...volatile })])();
  s.clock.t = T0 + 31 * MINUTE;
  const betaB = fakePack('beta', {
    load: () => sleep(30).then(() => makeRows('beta', 4)),
    ...volatile,
  });
  const catalogB = s.make([betaB]);
  const servedB = await catalogB();
  assert.equal(servedB.length, 3, 'the saved rows, at once');
  assert.equal(catalogB.picturesHeld(servedB).has('beta'), true);
  assert.ok(await until(async () => (await catalogB()).length === 4));
  assert.equal(catalogB.picturesHeld(await catalogB()).has('beta'), false);
  assert.equal(betaB.calls, 1);
});

const VOLATILE = { maxAge: CCTV_LIST_VOLATILE_STALE_MAX_MS };
const OLD_URL = 'https://cams.example.test/old.jpg';
const NEW_URL = 'https://cams.example.test/new.jpg';
const idsOf = (sources, name) =>
  sources.filter((source) => source.pack === name).map((source) => source.id);

test('after a break a short-lived saved list is served at once with its pictures held, and downloaded once', async (t) => {
  const s = setup(t);
  const savedBeta = makeRows('beta', 3, { url: OLD_URL });
  writeSaved(s.dir, fakePack('beta'), { fetchedAt: T0, sources: savedBeta });
  writeSaved(s.dir, fakePack('alpha'), {
    fetchedAt: T0,
    sources: makeRows('alpha', 2),
  });
  s.clock.t = T0 + 5 * HOUR;
  const pending = deferred();
  const alphaB = fakePack('alpha', { rows: 2 });
  const betaB = fakePack('beta', { load: () => pending.promise, ...VOLATILE });
  const b = s.make([alphaB, betaB]);

  const first = await within(b(), 200);
  assert.notEqual(first, 'waited', 'the first list does not wait');
  assert.deepEqual(idsOf(first, 'beta'), ['beta-0', 'beta-1', 'beta-2']);
  assert.equal(
    first.find((source) => source.id === 'beta-0').url,
    OLD_URL,
    'the row itself is the saved one; only the picture route holds it',
  );
  assert.deepEqual([...b.picturesHeld(first)], ['beta']);
  const row = status(b, 'beta', first);
  assert.equal(row.state, 'stale');
  assert.equal(row.message, 'Showing the saved list; refreshing');
  assert.equal(row.source, 'saved');
  assert.equal(row.count, 3);
  assert.equal(row.lastRefreshAt, T0);
  assert.equal(b.catalogInfo(first).refreshing, true);

  // The follow-up downloads it once; requests meanwhile get the same list.
  assert.ok(await until(() => betaB.calls === 1));
  for (let i = 0; i < 20; i += 1) assert.equal((await b()) === first, true);
  assert.equal(betaB.calls, 1);
  assert.equal(betaB.options[0].previous, null, 'asked as before, no summary');
  assert.equal(status(b, 'beta').state, 'stale');

  pending.resolve(makeRows('beta', 4, { url: NEW_URL }));
  assert.ok(await until(async () => count(await b(), 'beta') === 4));
  const fresh = await b();
  assert.equal(b.picturesHeld(fresh).size, 0);
  assert.deepEqual([...b.picturesHeld(first)], ['beta'], 'kept per list');
  assert.ok(
    await until(
      () =>
        status(b, 'beta').state === 'ok' &&
        b.catalogInfo().refreshing === false,
    ),
  );
  assert.equal(status(b, 'beta').source, 'live');
  assert.equal(betaB.calls, 1);
  assert.equal(alphaB.calls, 1);
  assert.equal(b.picturesHeld([]).size, 0);
});

test('a held list keeps its places in the cap; its refresh changes nothing for the other packs', async (t) => {
  const s = setup(t, { CCTV_MAX_SOURCES: '8' });
  for (const name of ['alpha', 'gamma'])
    writeSaved(s.dir, fakePack(name), {
      fetchedAt: T0,
      sources: makeRows(name, 10),
    });
  writeSaved(s.dir, fakePack('beta'), {
    fetchedAt: T0,
    sources: makeRows('beta', 2),
  });
  s.clock.t = T0 + 5 * HOUR;
  const pending = deferred();
  const b = s.make([
    fakePack('alpha', { rows: 10 }),
    fakePack('beta', { load: () => pending.promise, ...VOLATILE }),
    fakePack('gamma', { rows: 10 }),
  ]);
  const first = await within(b(), 200);
  assert.notEqual(first, 'waited');
  assert.equal(count(first, 'alpha'), 3);
  assert.equal(count(first, 'beta'), 2, 'its places are in the first list');
  assert.equal(count(first, 'gamma'), 3);
  const seen = new Set([first]);
  await sleep(20);
  seen.add(await b());
  pending.resolve(makeRows('beta', 2));
  assert.ok(
    await until(async () => {
      const list = await b();
      seen.add(list);
      return list !== first;
    }),
  );
  const fresh = await b();
  assert.equal(seen.size, 2, 'one swap: the first list, then the fresh one');
  for (const name of ['alpha', 'beta', 'gamma'])
    assert.deepEqual(idsOf(fresh, name), idsOf(first, name), name);
  assert.equal(b.picturesHeld(fresh).size, 0);
});

test('every list on the way has the held cameras, marked exactly while they are the saved ones', async (t) => {
  // The first attempt of this change lost the late pack in an assembly that
  // took its rows before its download ended (reviews, RACE-A and RACE-B).
  const s = setup(t);
  writeSaved(s.dir, fakePack('alpha'), {
    fetchedAt: T0,
    sources: makeRows('alpha', 2),
  });
  writeSaved(s.dir, fakePack('beta'), {
    fetchedAt: T0,
    sources: makeRows('beta', 3, { url: OLD_URL }),
  });
  s.clock.t = T0 + 5 * HOUR;
  const alphaLoad = deferred();
  const betaLoad = deferred();
  const gammaLoad = deferred();
  const b = s.make([
    fakePack('alpha', { load: () => alphaLoad.promise }),
    fakePack('beta', { load: () => betaLoad.promise, ...VOLATILE }),
    fakePack('gamma', { load: () => gammaLoad.promise }),
  ]);
  const lists = [];
  const look = async () => {
    const list = await b();
    if (!lists.includes(list)) lists.push(list);
    return list;
  };
  // The first list waits for gamma (no saved list), as before.
  const started = look();
  assert.equal(await within(started, 60), 'waited');
  gammaLoad.resolve(makeRows('gamma', 2));
  assert.notEqual(await within(started, 200), 'waited');
  // The follow-up refreshes alpha and downloads beta; beta ends first.
  await sleep(20);
  await look();
  betaLoad.resolve(makeRows('beta', 3, { url: NEW_URL }));
  for (let i = 0; i < 5; i += 1) {
    await sleep(10);
    await look();
  }
  alphaLoad.resolve(makeRows('alpha', 2));
  assert.ok(
    await until(async () => (await look()).find((x) => x.url === NEW_URL)),
  );
  assert.equal(lists.length, 2);
  for (const list of lists) {
    const beta = list.filter((source) => source.pack === 'beta');
    assert.equal(beta.length, 3);
    const saved = beta.every((source) => source.url === OLD_URL);
    assert.equal(b.picturesHeld(list).has('beta'), saved);
    const row = status(b, 'beta', list);
    assert.equal(row.state, saved ? 'stale' : 'ok');
    assert.equal(row.count, 3);
  }
  assert.equal(b.picturesHeld(lists[0]).has('beta'), true);
});

test('two requests at once share the held list; a start minutes later and the regular refresh behave as before', async (t) => {
  const s = setup(t);
  writeSaved(s.dir, fakePack('beta'), {
    fetchedAt: T0,
    sources: makeRows('beta', 3),
  });
  s.clock.t = T0 + 5 * HOUR;
  const pending = deferred();
  const betaB = fakePack('beta', {
    load: (call) => (call === 1 ? pending.promise : makeRows('beta', 4)),
    ...VOLATILE,
  });
  const b = s.make([betaB]);
  const both = await within(Promise.all([b(), b()]), 200);
  assert.notEqual(both, 'waited');
  const [x, y] = both;
  assert.equal(x === y, true);
  assert.equal(b.picturesHeld(x).has('beta'), true);
  assert.ok(await until(() => betaB.calls === 1));
  pending.resolve(makeRows('beta', 4));
  assert.ok(await until(() => b.catalogInfo().refreshing === false));
  assert.equal(count(await b(), 'beta'), 4);
  assert.equal(readSaved(s.dir, 'beta').fetchedAt, T0 + 5 * HOUR);

  // A second start three minutes later: the list just saved is fresh.
  s.clock.t += 3 * MINUTE;
  const betaC = fakePack('beta', { rows: 4, ...VOLATILE });
  const c = s.make([betaC]);
  const again = await c();
  assert.equal(count(again, 'beta'), 4);
  assert.equal(c.picturesHeld(again).size, 0);
  assert.equal(status(c, 'beta').state, 'ok');
  await sleep(30);
  assert.equal(betaC.calls, 0);

  // The regular refresh 15 minutes after the last assembly: one download.
  s.clock.t = T0 + 5 * HOUR + TTL + 1;
  await b();
  assert.ok(await until(() => betaB.calls === 2));
  assert.ok(await until(() => b.catalogInfo().refreshing === false));
  assert.equal(b.picturesHeld(await b()).size, 0);
});

test('the held start applies only to a short-lived list between its maximum age and 24 hours, with patience on', async (t) => {
  const cases = [
    { label: 'no saved list', saved: null, meta: VOLATILE, waits: true },
    {
      label: 'short-lived, 24 hours and 1 ms old',
      saved: 24 * HOUR + 1,
      meta: VOLATILE,
      waits: true,
    },
    {
      label: 'short-lived, 5 hours old, patience 0',
      saved: 5 * HOUR,
      meta: VOLATILE,
      options: { bootstrapPatienceMs: 0 },
      waits: true,
    },
    {
      label: 'short-lived, a failure record without rows',
      saved: 5 * HOUR,
      rows: null,
      meta: VOLATILE,
      waits: true,
    },
    {
      label: 'short-lived, 20 minutes old (inside its maximum age)',
      saved: 20 * MINUTE,
      meta: VOLATILE,
      waits: false,
      calls: 1,
    },
    {
      label: 'short-lived, 10 minutes old (fresh)',
      saved: 10 * MINUTE,
      meta: VOLATILE,
      waits: false,
      calls: 0,
    },
    {
      label: 'an ordinary pack, 5 hours old',
      saved: 5 * HOUR,
      meta: {},
      waits: false,
      calls: 1,
    },
  ];
  for (const one of cases) {
    await t.test(one.label, async (st) => {
      const s = setup(st);
      if (one.saved !== null)
        writeSaved(s.dir, fakePack('beta'), {
          fetchedAt: T0,
          sources: one.rows === null ? null : makeRows('beta', 3),
          ...(one.rows === null ? { failedAt: T0, failReason: 'timeout' } : {}),
        });
      s.clock.t = T0 + (one.saved ?? 0);
      const pending = deferred();
      const betaB = fakePack('beta', {
        load: () => pending.promise,
        ...one.meta,
      });
      const b = s.make([betaB], one.options);
      const started = b();
      const early = await within(started, 100);
      if (one.waits) {
        assert.equal(early, 'waited');
        pending.resolve(makeRows('beta', 4));
        const served = await started;
        assert.equal(count(served, 'beta'), 4);
        assert.equal(b.picturesHeld(served).size, 0);
        assert.equal(betaB.calls, 1);
        return;
      }
      assert.notEqual(early, 'waited');
      assert.equal(count(early, 'beta'), 3);
      assert.equal(b.picturesHeld(early).size, 0);
      await sleep(30);
      assert.equal(betaB.calls, one.calls);
      pending.resolve(makeRows('beta', 4));
    });
  }
});

test('when the download after a held start fails, the old rows go as before and the next refresh tries again', async (t) => {
  const failures = [
    { label: 'no cameras (a timed-out Tarktee download)', fail: () => [] },
    { label: 'a load error', fail: () => packFailure('timeout') },
    {
      label: 'a throwing loader',
      fail: () => {
        throw new Error('boom');
      },
    },
  ];
  for (const one of failures) {
    await t.test(one.label, async (st) => {
      // The same start with patience 0 runs the code path of before this
      // change: the end state must be the same.
      const runs = {};
      for (const patience of [undefined, 0]) {
        await st.test(`patience ${patience ?? 'default'}`, (pt) =>
          failedRefresh(pt, one, patience, runs),
        );
      }
      assert.deepEqual(runs.undefined, runs['0']);
      assert.ok(['empty', 'error'].includes(runs.undefined.row.state));
    });
  }
});

/** One held start (or, with patience 0, the start of before) whose download fails. */
async function failedRefresh(t, one, patience, runs) {
  const s = setup(t);
  const savedRows = makeRows('beta', 3, { url: OLD_URL });
  writeSaved(s.dir, fakePack('beta'), { fetchedAt: T0, sources: savedRows });
  writeSaved(s.dir, fakePack('alpha'), {
    fetchedAt: T0,
    sources: makeRows('alpha', 2),
  });
  s.clock.t = T0 + 5 * HOUR;
  const betaB = fakePack('beta', {
    load: (call) => (call === 1 ? one.fail() : makeRows('beta', 4)),
    ...VOLATILE,
  });
  const b = s.make(
    [fakePack('alpha', { rows: 2 }), betaB],
    patience === undefined ? {} : { bootstrapPatienceMs: patience },
  );
  const first = await b();
  if (patience === undefined) {
    assert.equal(count(first, 'beta'), 3);
    assert.equal(b.picturesHeld(first).has('beta'), true);
  }
  assert.ok(
    await until(
      () =>
        betaB.calls === 1 &&
        b.catalogInfo().refreshing === false &&
        status(b, 'beta').state !== 'stale',
    ),
  );
  const after = await b();
  assert.equal(count(after, 'beta'), 0, 'nothing of the old list');
  assert.equal(count(after, 'alpha'), 2);
  assert.equal(b.picturesHeld(after).size, 0);
  const saved = readSaved(s.dir, 'beta');
  assert.equal(saved.fetchedAt, T0, 'the file keeps its real age');
  assert.deepEqual(saved.sources, savedRows);
  runs[String(patience)] = { row: status(b, 'beta'), saved };

  // The next regular refresh tries again, as before.
  s.clock.t += TTL + 1;
  await b();
  assert.ok(await until(async () => count(await b(), 'beta') === 4));
  assert.equal(betaB.calls, 2);
  assert.equal(b.picturesHeld(await b()).size, 0);
}

test('the saved file is not written while the pictures are held', async (t) => {
  const s = setup(t);
  writeSaved(s.dir, fakePack('beta'), {
    fetchedAt: T0,
    sources: makeRows('beta', 3, { url: OLD_URL }),
  });
  const file = path.join(s.dir, 'list-beta.json');
  const before = fs.readFileSync(file, 'utf8');
  const mtime = fs.statSync(file).mtimeMs;
  s.clock.t = T0 + 5 * HOUR;
  const pending = deferred();
  const betaB = fakePack('beta', { load: () => pending.promise, ...VOLATILE });
  const b = s.make([betaB]);
  assert.notEqual(await within(b(), 200), 'waited');
  assert.ok(await until(() => betaB.calls === 1));
  await sleep(30);
  assert.equal(fs.readFileSync(file, 'utf8') === before, true);
  assert.equal(fs.statSync(file).mtimeMs, mtime);
  pending.resolve(makeRows('beta', 4, { url: NEW_URL }));
  assert.ok(await until(() => readSaved(s.dir, 'beta').sources?.length === 4));
  assert.equal(readSaved(s.dir, 'beta').fetchedAt, T0 + 5 * HOUR);
});

test('a held start that is disposed before its follow-up downloads nothing', async (t) => {
  const s = setup(t);
  writeSaved(s.dir, fakePack('beta'), {
    fetchedAt: T0,
    sources: makeRows('beta', 3),
  });
  s.clock.t = T0 + 5 * HOUR;
  const betaB = fakePack('beta', { rows: 4, ...VOLATILE });
  const b = s.make([betaB]);
  const first = await b();
  b.dispose();
  await sleep(50);
  assert.equal(betaB.calls, 0);
  assert.equal(b.picturesHeld(first).has('beta'), true);
});

test('a pack whose refresh fails keeps its last good list and says so', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', {
    load: (call) =>
      call === 1 ? makeRows('alpha', 3) : packFailure('http-503'),
  });
  const a = s.make([alpha]);
  await a();
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => status(a, 'alpha')?.state === 'stale'));
  assert.equal(count(await a(), 'alpha'), 3);
  const row = status(a, 'alpha');
  assert.equal(row.lastError, 'http-503');
  assert.equal(row.count, 3);
  assert.equal(
    row.message,
    'Showing the saved list; the last refresh failed (HTTP 503)',
  );
  assert.equal(alpha.options[1].previous.count, 3);
});

test('an empty answer after a non-empty one counts as a failed refresh', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', {
    load: (call) => (call === 1 ? makeRows('alpha', 3) : []),
  });
  const a = s.make([alpha]);
  await a();
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => status(a, 'alpha')?.state === 'stale'));
  assert.equal(count(await a(), 'alpha'), 3);
  assert.equal(status(a, 'alpha').lastError, 'empty');
});

test('a switched-off pack, a missing key and a changed setting never bring a saved list back', async (t) => {
  const s = setup(t, { OHGO_API_KEY: 'test-key', CCTV_GAMMA_MAX_SOURCES: '8' });
  const keyed = { keyEnv: 'OHGO_API_KEY', keyRequired: true };
  await s.make([
    fakePack('alpha', { rows: 3 }),
    fakePack('kappa', { rows: 3, ...keyed }),
    fakePack('gamma', { rows: 3 }),
  ])();

  // (a) the pack is switched off now.
  const off = s.make([fakePack('alpha', { rows: 3, enabled: () => false })]);
  assert.equal(count(await off(), 'alpha'), 0);
  assert.equal(status(off, 'alpha').state, 'disabled');

  // (b) its required key is no longer set: the loader still runs once (it
  // logs the note) and nothing comes back.
  delete process.env.OHGO_API_KEY;
  const kappaB = fakePack('kappa', { rows: 3, ...keyed });
  const missing = s.make([kappaB]);
  assert.equal(count(await missing(), 'kappa'), 0);
  assert.equal(status(missing, 'kappa').state, 'key-missing');
  assert.equal(kappaB.calls, 1);

  // (c) one of its settings changed: the start waits for the loader.
  process.env.CCTV_GAMMA_MAX_SOURCES = '9';
  const gammaB = fakePack('gamma', {
    load: () => sleep(30).then(() => makeRows('gamma', 4)),
  });
  assert.equal(count(await s.make([gammaB])(), 'gamma'), 4);
  assert.equal(gammaB.calls, 1);
});

test('a follow-up never reruns a pack that just failed', async (t) => {
  const s = setup(t);
  await s.make([fakePack('alpha', { rows: 3 })])();
  s.clock.t += 16 * MINUTE;
  const alphaB = fakePack('alpha', { rows: 4 });
  const betaB = fakePack('beta', { load: () => packFailure('http-503') });
  const b = s.make([alphaB, betaB]);
  await b();
  assert.ok(await until(async () => count(await b(), 'alpha') === 4));
  await sleep(30);
  assert.equal(alphaB.calls, 1);
  assert.equal(betaB.calls, 1);
  assert.equal(status(b, 'beta').state, 'error');
});

test('with an empty catalog a follow-up still reruns only the pack that asked, and a request still refreshes all', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', { load: () => packFailure('http-503') });
  const beta = fakePack('beta', {
    load: () => packFailure('rate-limited', { retryAfterMs: 0 }),
  });
  const c = s.make([alpha, beta]);
  assert.equal((await c()).length, 0);
  // Nobody asks the catalog: only the follow-up timer runs. The clock moves
  // on while the test polls, so each follow-up comes due whenever it was set.
  const tick = (check) => () => {
    s.clock.t += 20;
    return check();
  };
  for (let i = 0; i < 3; i += 1) {
    assert.ok(
      await until(tick(() => beta.calls === i + 2)),
      `follow-up ${i + 1} ran`,
    );
  }
  assert.ok(await until(() => c.catalogInfo().refreshing === false));
  await sleep(30);
  assert.equal(alpha.calls, 1, 'the pack that just failed was left alone');
  assert.equal(beta.calls, 4, 'the first call and three follow-ups');
  // An empty catalog is never cached: a request refreshes every pack (A8).
  await c();
  assert.equal(alpha.calls, 2);
});

test('a pack that was slow and empty twice in a row holds up the next start only for the patience time', async (t) => {
  const s = setup(t);
  const slowFail = () => {
    s.clock.t += 9000;
    return packFailure('timeout');
  };
  const a = s.make([
    fakePack('alpha', { rows: 3 }),
    fakePack('beta', { load: slowFail }),
  ]);
  await a();
  assert.equal(readSaved(s.dir, 'beta').slowFails, 1);
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => readSaved(s.dir, 'beta').slowFails === 2));
  await sleep(20);

  const pending = deferred();
  const betaB = fakePack('beta', { load: () => pending.promise });
  const b = s.make([fakePack('alpha', { rows: 3 }), betaB], {
    bootstrapPatienceMs: 30,
  });
  const served = await within(b(), 300);
  assert.notEqual(served, 'waited');
  assert.equal(count(served, 'alpha'), 3);
  assert.equal(count(served, 'beta'), 0);
  assert.equal(status(b, 'beta').state, 'loading');
  assert.equal(status(b, 'beta').message, 'Loading');
  assert.equal(b.catalogInfo().refreshing, true);
  assert.ok(
    s.logs.includes(
      '[CCTV] beta is slow to answer; starting without it and adding its cameras when it loads',
    ),
  );

  pending.resolve(makeRows('beta', 2));
  assert.ok(await until(async () => count(await b(), 'beta') === 2));
  assert.equal(betaB.calls, 1, 'the follow-up used the result');
  assert.ok(
    await until(
      () =>
        status(b, 'beta').state === 'ok' &&
        b.catalogInfo().refreshing === false,
    ),
  );
});

test('one slow failure, or fast failures, never shorten the wait', async (t) => {
  const s = setup(t);
  const beta = fakePack('beta');
  writeSaved(s.dir, beta, {
    failedAt: T0,
    failReason: 'timeout',
    slowFails: 1,
  });
  const pending = deferred();
  const betaB = fakePack('beta', { load: () => pending.promise });
  const b = s.make([betaB], { bootstrapPatienceMs: 30 });
  const started = b();
  assert.equal(await within(started, 120), 'waited');
  pending.resolve(makeRows('beta', 2));
  assert.equal(count(await started, 'beta'), 2);

  // A failure that took no time after a slow one resets the streak.
  const delta = fakePack('delta', {
    load: (call) => {
      if (call === 1) s.clock.t += 9000;
      return packFailure('timeout');
    },
  });
  const c = s.make([delta]);
  await c();
  assert.equal(readSaved(s.dir, 'delta').slowFails, 1);
  await c();
  assert.equal(delta.calls, 2);
  assert.equal(readSaved(s.dir, 'delta').slowFails, 0);
});

test('a start after a start without network waits for every pack', async (t) => {
  const s = setup(t);
  await s.make([
    fakePack('alpha', { load: () => packFailure('network') }),
    fakePack('beta', { load: () => packFailure('network') }),
  ])();
  const later = (name) => () => sleep(40).then(() => makeRows(name, 2));
  const b = s.make(
    [
      fakePack('alpha', { load: later('alpha') }),
      fakePack('beta', { load: later('beta') }),
    ],
    { bootstrapPatienceMs: 10 },
  );
  const served = await b();
  assert.equal(count(served, 'alpha'), 2);
  assert.equal(count(served, 'beta'), 2);
});

test('a slow pack that then fails is reported with its reason', async (t) => {
  const s = setup(t);
  const beta = fakePack('beta');
  writeSaved(s.dir, beta, { failedAt: T0, failReason: 'empty', slowFails: 2 });
  const pending = deferred();
  const betaB = fakePack('beta', { load: () => pending.promise });
  const b = s.make([fakePack('alpha', { rows: 1 }), betaB], {
    bootstrapPatienceMs: 30,
  });
  await b();
  assert.equal(status(b, 'beta').state, 'loading');
  await sleep(40);
  pending.resolve(packFailure('http-500'));
  assert.ok(
    await until(async () => {
      await b();
      return status(b, 'beta').state === 'error';
    }),
  );
  assert.equal(status(b, 'beta').lastError, 'http-500');
  assert.equal(betaB.calls, 1);
  assert.ok(await until(() => b.catalogInfo().refreshing === false));
});

test('the short wait can be switched off', async (t) => {
  const s = setup(t);
  const beta = fakePack('beta');
  writeSaved(s.dir, beta, { failedAt: T0, failReason: 'empty', slowFails: 2 });
  const pending = deferred();
  const b = s.make([fakePack('beta', { load: () => pending.promise })], {
    bootstrapPatienceMs: 0,
  });
  const started = b();
  assert.equal(await within(started, 120), 'waited');
  pending.resolve(makeRows('beta', 1));
  assert.equal((await started).length, 1);
});

test('an untouched loader that returns nothing is remembered too', async (t) => {
  const s = setup(t);
  const a = s.make([fakePack('alpha', { rows: 1 }), fakePack('gamma')]);
  await a();
  const saved = readSaved(s.dir, 'gamma');
  assert.equal(saved.failReason, 'empty');
  assert.equal(saved.sources, null);
  assert.equal(status(a, 'gamma').state, 'empty');
  assert.equal(status(a, 'gamma').message, 'The provider returned no cameras');
});

test('a rate-limited pack is retried when its budget frees, without refetching the others', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', { rows: 3 });
  const beta = fakePack('beta', {
    load: (call) =>
      call === 1
        ? packFailure('rate-limited', { retryAfterMs: 4000 })
        : makeRows('beta', 2),
  });
  const c = s.make([alpha, beta]);
  const first = await c();
  assert.equal(count(first, 'beta'), 0);
  assert.equal(status(c, 'beta').state, 'loading');
  assert.equal(status(c, 'beta').message, 'Waiting for the request budget');
  assert.equal(c.catalogInfo().refreshing, true);
  s.clock.t += 4300;
  await c();
  assert.ok(await until(async () => count(await c(), 'beta') === 2));
  assert.equal(alpha.calls, 1);
  assert.equal(beta.calls, 2);
});

test('a rate-limited pack is retried by its own timer even when the timer fires early', async (t) => {
  // Node timers can fire a millisecond before Date.now() reaches their due
  // time. The clock here stands still while the real timer runs, which makes
  // that early fire certain: the timer must arm itself again, not give up.
  const s = setup(t);
  const beta = fakePack('beta', {
    load: (call) =>
      call === 1
        ? packFailure('rate-limited', { retryAfterMs: 0 })
        : makeRows('beta', 2),
  });
  const c = s.make([fakePack('alpha', { rows: 1 }), beta]);
  await c();
  assert.equal(beta.calls, 1);
  await sleep(400); // the 250 ms follow-up timer fires; the clock says early
  assert.equal(beta.calls, 1, 'not due yet by the clock');
  s.clock.t += 300; // now it is due; nobody asks the catalog again
  assert.ok(
    await until(() => beta.calls === 2),
    'the follow-up ran on its own',
  );
  assert.ok(await until(() => c.catalogInfo().refreshing === false));
  assert.equal(count(await c(), 'beta'), 2);
});

test('a pack that stays rate-limited stops asking after three tries', async (t) => {
  const s = setup(t);
  const beta = fakePack('beta', {
    load: () => packFailure('rate-limited', { retryAfterMs: 1000 }),
  });
  const c = s.make([fakePack('alpha', { rows: 1 }), beta]);
  await c();
  for (let i = 0; i < 6; i += 1) {
    s.clock.t += 1300;
    await c();
    await sleep(20);
  }
  assert.equal(beta.calls, 4, 'the first call and three follow-ups');
  assert.equal(status(c, 'beta').state, 'error');
  assert.equal(status(c, 'beta').message, 'No cameras: request budget in use');
  assert.ok(await until(() => c.catalogInfo().refreshing === false));
});

test('after dispose nothing runs', async (t) => {
  const s = setup(t);
  await s.make([fakePack('alpha', { rows: 3 })])();
  s.clock.t += 16 * MINUTE;
  const alphaB = fakePack('alpha', { rows: 4 });
  const b = s.make([alphaB]);
  await b();
  b.dispose();
  await sleep(50);
  assert.equal(alphaB.calls, 0);
});

test('file and env catalogs never touch the cache directory', async (t) => {
  const s = setup(t, {
    CCTV_PREFER_AUSTIN: '0',
    CCTV_SOURCES_JSON: JSON.stringify([
      { id: 'env-1', name: 'Env camera', lat: 30, lon: -97, url: '' },
    ]),
  });
  const catalog = createCctvCatalog({ sourceRoot: s.root, cacheDir: s.dir });
  t.after(() => catalog.dispose());
  const sources = await catalog();
  assert.deepEqual(
    sources.map((source) => source.id),
    ['env-1'],
  );
  assert.ok(!fs.existsSync(s.dir) || fs.readdirSync(s.dir).length === 0);
  const rows = catalog.packStatus();
  assert.equal(rows.length, 38);
  for (const row of rows) {
    assert.equal(row.state, 'disabled');
    assert.equal(row.message, 'Off: a local camera file is in use');
  }
  assert.equal(catalog.catalogInfo().liveSources, false);
});

test('keyed packs enlarge the default cap by exactly what they serve', async (t) => {
  const s = setup(t);
  const keyless = () =>
    Array.from({ length: 40 }, (_, i) => fakePack(`k${i}`, { rows: 250 }));
  const idsOf = (sources) =>
    sources.filter((source) => source.pack !== 'keyed').map((s) => s.id);

  const base = createCctvCatalog({ sourceRoot: s.root, livePacks: keyless() });
  const baseSources = await base();
  assert.equal(baseSources.length, 7350);

  const withKeyed = createCctvCatalog({
    sourceRoot: s.root,
    livePacks: [...keyless(), fakePack('keyed', { rows: 500, reserve: 'all' })],
  });
  const keyedSources = await withKeyed();
  assert.equal(keyedSources.length, 7850);
  assert.equal(count(keyedSources, 'keyed'), 500);
  assert.deepEqual(idsOf(keyedSources), idsOf(baseSources));
  assert.equal(withKeyed.catalogInfo().cap, 7850);

  process.env.CCTV_MAX_SOURCES = '100';
  const capped = createCctvCatalog({
    sourceRoot: s.root,
    livePacks: [...keyless(), fakePack('keyed', { rows: 500, reserve: 'all' })],
  });
  assert.equal((await capped()).length, 100);
  delete process.env.CCTV_MAX_SOURCES;

  const loader = createCctvCatalog({
    sourceRoot: s.root,
    livePacks: [
      ...keyless(),
      fakePack('keyed', {
        reserve: 'loader',
        load: () => withMeta(makeRows('keyed', 300), { reservedCount: 50 }),
      }),
    ],
  });
  assert.equal((await loader()).length, 7400);
  assert.equal(loader.catalogInfo().cap, 7400);
});

test('status rows belong to the list they were built with', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', {
    load: (call) => makeRows('alpha', call === 1 ? 3 : 5),
  });
  const a = s.make([alpha]);
  const old = await a();
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(async () => (await a()).length === 5));
  const fresh = await a();
  assert.equal(status(a, 'alpha', old).count, 3);
  assert.equal(status(a, 'alpha', fresh).count, 5);
  assert.deepEqual(a.packStatus([]), []);
  assert.equal(a.catalogInfo([]).generatedAt, 0);
  assert.equal(a.catalogInfo([]).liveSources, false);
});

test('flags are read the way the catalog reads them', async (t) => {
  const s = setup(t, {
    CCTV_OFFPACK_ENABLED: ' 0',
    CCTV_OPTPACK_ENABLED: ' 1 ',
    CCTV_SHYPACK_ENABLED: undefined,
  });
  const envEnabled = (name) => String(process.env[name] || '1').trim() !== '0';
  const envOptIn = (name) => String(process.env[name] || '').trim() === '1';
  const a = s.make([
    fakePack('offpack', {
      rows: 1,
      flag: 'CCTV_OFFPACK_ENABLED',
      enabled: () => envEnabled('CCTV_OFFPACK_ENABLED'),
    }),
    fakePack('optpack', {
      rows: 1,
      flag: 'CCTV_OPTPACK_ENABLED',
      optIn: true,
      enabled: () => envOptIn('CCTV_OPTPACK_ENABLED'),
    }),
    fakePack('shypack', {
      rows: 1,
      flag: 'CCTV_SHYPACK_ENABLED',
      optIn: true,
      enabled: () => envOptIn('CCTV_SHYPACK_ENABLED'),
    }),
  ]);
  await a();
  assert.equal(status(a, 'offpack').state, 'disabled');
  assert.equal(
    status(a, 'offpack').message,
    'Turned off (CCTV_OFFPACK_ENABLED=0)',
  );
  assert.equal(status(a, 'optpack').state, 'ok');
  assert.equal(status(a, 'shypack').state, 'opt-in');
  assert.equal(
    status(a, 'shypack').message,
    'Off by default: set CCTV_SHYPACK_ENABLED=1 to turn on',
  );
});

test('loaders receive the budgets and a summary of the previous list', async (t) => {
  const s = setup(t);
  const alpha = fakePack('alpha', { rows: 3 });
  const a = s.make([alpha]);
  await a();
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => alpha.calls === 2));
  assert.equal(alpha.options[0].previous, null);
  assert.equal(typeof alpha.options[0].budgets.acquire, 'function');
  assert.equal(alpha.options[0].budgets, a.budgets);
  assert.equal(alpha.options[0].sourceRoot, s.root);
  const { previous } = alpha.options[1];
  assert.equal(previous.count, 3);
  assert.equal(previous.via, null);
  assert.ok(previous.ageMs > 900000);
});

test('a fallback list with a warning stays ok and keeps the reason', async (t) => {
  const s = setup(t, { WSDOT_API_KEY: 'test-code' });
  const a = s.make([
    fakePack('alpha', {
      keyEnv: 'WSDOT_API_KEY',
      load: () => withMeta(makeRows('alpha', 2), { warning: 'http-400' }),
    }),
  ]);
  await a();
  const row = status(a, 'alpha');
  assert.equal(row.state, 'ok');
  assert.equal(row.lastError, 'http-400');
  assert.equal(row.keyRejected, true);
  assert.equal(
    row.message,
    'The provider rejected the key: check WSDOT_API_KEY (showing the public list)',
  );
});

test('the cap line is information, and a follow-up does not repeat it', async (t) => {
  const s = setup(t, { CCTV_MAX_SOURCES: '8' });
  const beta = fakePack('beta', {
    load: () => packFailure('rate-limited', { retryAfterMs: 0 }),
  });
  const a = s.make([fakePack('alpha', { rows: 10 }), beta]);
  const capLines = () => s.logs.filter((line) => line.includes('exceeds cap'));
  assert.equal((await a()).length, 8);
  assert.equal(capLines().length, 1);
  s.clock.t += 300;
  await a();
  assert.ok(await until(() => beta.calls >= 2));
  await sleep(20);
  assert.equal(capLines().length, 1, 'the follow-up printed nothing new');
  assert.equal(
    s.warns.some((line) => line.includes('exceeds cap')),
    false,
  );

  // A regular refresh still prints it.
  s.clock.t += TTL + 1;
  await a();
  assert.ok(await until(() => capLines().length === 2));
});

test('no key value is written to the cache directory', async (t) => {
  const secrets = Object.fromEntries(
    Object.keys(NO_KEYS).map((name) => [name, `SECRET-KEY-${name}`]),
  );
  const s = setup(t, secrets);
  const a = s.make([
    fakePack('clean', { rows: 2 }),
    fakePack('dirty', {
      load: () =>
        makeRows('dirty', 1, {
          url: 'https://cams.example.test/a.jpg?k=SECRET-KEY-OHGO_API_KEY',
        }),
    }),
  ]);
  assert.equal((await a()).length, 3);
  await sleep(20);
  const files = fs.readdirSync(s.dir);
  assert.ok(files.includes('list-clean.json'));
  assert.equal(files.includes('list-dirty.json'), false);
  for (const file of files) {
    const body = fs.readFileSync(path.join(s.dir, file), 'latin1');
    for (const value of Object.values(secrets))
      assert.equal(body.includes(value), false, `${file} holds a key`);
  }
});

test('pack status lists every pack in table order', async (t) => {
  const flags = {};
  for (const name of Object.keys(process.env))
    if (/^CCTV_[A-Z0-9_]+_(ENABLED|MAX_SOURCES)$/.test(name))
      flags[name] = undefined;
  const s = setup(t, {
    ...flags,
    CCTV_FORCE_AUSTIN: '1',
    CCTV_QUEBEC_ENABLED: '0',
    CCTV_WORLD_CAMERAS_ENABLED: '0',
  });
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('unavailable', { status: 503 }),
  );
  const catalog = createCctvCatalog({ sourceRoot: s.root });
  t.after(() => catalog.dispose());
  await catalog();
  const rows = catalog.packStatus();
  assert.deepEqual(
    rows.map((row) => row.pack),
    [
      'austin',
      'caltrans',
      'tfl',
      'ontario',
      'fintraffic',
      'drivebc',
      'ottawa',
      'txdot',
      'tallinn',
      'tarktee',
      'warendorf',
      'nsw',
      'calgary',
      'catalonia',
      'iceland',
      'hk',
      'deldot',
      'kingcounty',
      'wsdot',
      'vegvesen',
      'nyc',
      'toronto',
      'lithuania',
      'florida',
      'taiwan',
      'houston',
      'quebec',
      'world-cameras',
      'a22',
      'ohio',
      'north-carolina',
      'idaho',
      'georgia',
      'utah',
      'arizona',
      'nevada',
      'louisiana',
      'oregon',
    ],
  );
  const byName = new Map(rows.map((row) => [row.pack, row]));
  for (const name of ['ontario', 'ottawa', 'ohio'])
    assert.equal(byName.get(name).state, 'key-missing', name);
  assert.equal(
    byName.get('ohio').message,
    'Key not set: add OHGO_API_KEY to .env',
  );
  for (const name of ['nyc', 'lithuania', 'florida', 'houston'])
    assert.equal(byName.get(name).state, 'opt-in', name);
  assert.equal(byName.get('quebec').state, 'disabled');
  const tfl = byName.get('tfl');
  assert.equal(tfl.state, 'error');
  assert.equal(tfl.lastError, 'http-503');
  assert.equal(tfl.keySet, false);
  assert.equal(tfl.keyEnv, 'TFL_APP_KEY');
  assert.equal(byName.get('wsdot').keyEnv, 'WSDOT_API_KEY');
  assert.equal(byName.get('austin').keyEnv, null);
});
