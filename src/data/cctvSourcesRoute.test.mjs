// /api/cctv/sources serializes the camera array once per catalog (and per
// Québec-video flag) and adds the pack status rows and catalog facts;
// /api/cctv/status reports the same rows, the request budgets and frame
// counters without the camera rows.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cctvProxy } from '../../server/providers/cctv.js';
import { CCTV_SOURCE_CACHE_MS } from '../../server/providers/cctv/constants.js';
import { normalizeSourceItem } from '../../server/providers/cctv/normalize.js';
import { packFingerprint } from '../../server/providers/cctv/packStatus.js';
import {
  createSourcesView,
  projectCctvSource,
} from '../../server/providers/cctv/sourcesView.js';

/**
 * The provider closes of this file, each run once. A temp folder is removed
 * only after them: a close ends the provider's file work in that folder (the
 * census's last save and its lock, the saved camera lists' writes).
 */
const closes = new Set();
const closeOnce = (close) => {
  let closing = null;
  const once = () => (closing ??= Promise.resolve(close()));
  closes.add(once);
  return once;
};
const closeAll = () => Promise.all([...closes].map((close) => close()));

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
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
    CCTV_QUEBEC_VIDEO_ENABLED: undefined,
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

const camera = (id, over = {}) => ({
  id,
  name: `Camera ${id}`,
  city: 'Austin',
  lat: 30.27,
  lon: -97.74,
  feedType: 'image',
  url: `https://cams.upstream.invalid/${id}.jpg`,
  ...over,
});

/** A response that records status, headers and the raw body. */
function recordingResponse() {
  let finished;
  const done = new Promise((resolve) => {
    finished = resolve;
  });
  const res = {
    status: 0,
    headers: null,
    body: undefined,
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers;
    },
    end(body) {
      res.body = body;
      finished();
    },
  };
  return { res, done };
}

/**
 * Mount the real provider. Every upstream request fails here: these routes
 * never need one, and nothing may reach the network.
 */
function mount(t, options = {}) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  let handler = null;
  let onClose = null;
  cctvProxy(options).configureServer({
    httpServer: {
      on(event, fn) {
        if (event === 'close') onClose = fn;
      },
    },
    middlewares: {
      use(_route, fn) {
        handler = fn;
      },
    },
  });
  t.after(closeOnce(() => onClose?.()));
  assert.ok(handler);
  const call = async (url, headers) => {
    const { res, done } = recordingResponse();
    const req = { url, method: 'GET' };
    if (headers) req.headers = headers;
    await handler(req, res);
    await done;
    return res;
  };
  const json = async (url, headers) =>
    JSON.parse((await call(url, headers)).body);
  return { call, json };
}

test('the projection is unchanged', () => {
  const source = {
    id: 'cam-1',
    pack: 'env',
    name: 'Camera one',
    city: 'Austin',
    cityId: 'austin',
    provider: 'City of Austin',
    lat: 30.27,
    lon: -97.74,
    frameRefreshMs: 60000,
    headingDeg: 90,
    headingConfidence: '',
    pitchDeg: -20,
    fovDeg: 50,
    rangeM: 200,
    mountHeightM: 9,
    groundElevationM: 150,
    feedType: 'jpg',
    sourceKind: '',
    sourceUrl: 'https://example.test/viewer',
    accuracyM: 5,
    positionSource: 'survey',
    poseSource: 'curated',
    model: 'M1',
    manufacturer: 'Acme',
    license: 'Open',
    credit: 'Partner',
    code: 'C1',
    groundHeights: { samples: [1] },
    url: 'https://cams.upstream.invalid/1.jpg',
    snapshotUrl: 'https://cams.upstream.invalid/1s.jpg',
  };
  assert.deepEqual(projectCctvSource(source, false), {
    id: 'cam-1',
    pack: 'env',
    name: 'Camera one',
    city: 'Austin',
    cityId: 'austin',
    provider: 'City of Austin',
    lat: 30.27,
    lon: -97.74,
    frameRefreshMs: 60000,
    headingDeg: 90,
    headingConfidence: '',
    pitchDeg: -20,
    fovDeg: 50,
    rangeM: 200,
    mountHeightM: 9,
    groundElevationM: 150,
    feedType: 'image',
    hasStill: true,
    sourceKind: 'configured',
    sourceUrl: 'https://example.test/viewer',
    browserMediaUrl: '',
    accuracyM: 5,
    positionSource: 'survey',
    poseSource: 'curated',
    model: 'M1',
    manufacturer: 'Acme',
    license: 'Open',
    credit: 'Partner',
    code: 'C1',
    groundHeights: { samples: [1] },
  });
  const bare = projectCctvSource({ id: 'x' }, false);
  assert.equal(Object.keys(bare).length, 30);
  assert.equal(bare.sourceKind, 'fallback');
  assert.equal(bare.hasStill, false);
  // A stream camera that lists a still says so; the still's URL stays home.
  const stream = projectCctvSource(
    {
      id: 'v',
      feedType: 'hls',
      url: 'https://cams.upstream.invalid/v.m3u8',
      snapshotUrl: 'https://cams.upstream.invalid/v.jpg',
    },
    false,
  );
  assert.equal(stream.feedType, 'hls');
  assert.equal(stream.hasStill, true);
  assert.equal(JSON.stringify(stream).includes('upstream.invalid'), false);
  assert.equal(
    projectCctvSource({ id: 'w', feedType: 'hls', snapshotUrl: '' }, false)
      .hasStill,
    false,
  );
  assert.equal(bare.groundHeights, null);
});

test('the body keeps its fields and adds packs and catalog', async (t) => {
  withEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify([camera('a'), camera('b')]),
  });
  const app = mount(t);
  const body = await app.json('/sources');
  assert.deepEqual(Object.keys(body), [
    'trimmedPacks',
    'sources',
    'packs',
    'catalog',
  ]);
  assert.equal(body.sources.length, 2);
  for (const source of body.sources) {
    assert.equal('url' in source, false);
    assert.equal('snapshotUrl' in source, false);
  }
  // Exactly the projection of the catalog's rows, after a JSON round trip.
  assert.deepEqual(
    body.sources,
    JSON.parse(
      JSON.stringify(
        [camera('a'), camera('b')].map((item) =>
          projectCctvSource(
            { ...normalizeSourceItem(item), pack: 'env' },
            false,
          ),
        ),
      ),
    ),
  );
  assert.equal(body.catalog.count, 2);
  assert.match(body.catalog.version, /^[0-9a-f]{16}$/);
  assert.equal(body.catalog.refreshing, false);
  assert.equal(body.catalog.liveSources, false);
  assert.equal(body.catalog.ttlMs, CCTV_SOURCE_CACHE_MS);
  assert.equal(body.catalog.cap, 7350);
  assert.ok(body.catalog.generatedAt > 0);
});

test('the camera array is serialized once per catalog', () => {
  let arrayCalls = 0;
  const view = createSourcesView({
    stringify: (value) => {
      if (Array.isArray(value) && value.some((item) => item?.id))
        arrayCalls += 1;
      return JSON.stringify(value);
    },
  });
  const sources = [camera('a'), camera('b')];
  const parts = {
    sources,
    quebecVideo: false,
    trimmedPacks: [],
    packs: [],
    catalog: { count: 2 },
  };
  const first = view.body(parts);
  view.body(parts);
  view.body(parts);
  assert.equal(arrayCalls, 1);
  assert.deepEqual(
    JSON.parse(first).sources,
    JSON.parse(
      JSON.stringify(sources.map((source) => projectCctvSource(source, false))),
    ),
  );
  assert.match(view.version(sources, false), /^[0-9a-f]{16}$/);
  assert.equal(arrayCalls, 1, 'the version reuses the serialization');
});

test('the response headers are today’s', async (t) => {
  withEnv(t, { CCTV_SOURCES_JSON: JSON.stringify([camera('a')]) });
  const app = mount(t);
  for (const headers of [
    {},
    { 'accept-encoding': 'gzip', 'if-none-match': '*' },
  ]) {
    const res = await app.call('/sources', headers);
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    assert.equal(typeof res.body, 'string');
  }
});

/** A fake pack for the `livePacks` seam. */
function fakePack(name, load, meta = {}) {
  const pack = {
    name,
    title: `Pack ${name}`,
    envToken: name.toUpperCase(),
    enabled: () => true,
    calls: 0,
    ...meta,
  };
  pack.load = async (options) => {
    pack.calls += 1;
    return load(pack.calls, options);
  };
  return pack;
}

const packRows = (name, count, over = {}) =>
  Array.from({ length: count }, (_, i) =>
    camera(`${name}-${i}`, { url: '', ...over }),
  );

test('the Québec video flag has its own cached body', async (t) => {
  withEnv(t, { CCTV_PREFER_AUSTIN: undefined });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-route-qc-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const app = mount(t, {
    sourceRoot: root,
    livePacks: [
      fakePack('quebec', () => [
        camera('qc-511-3735', {
          url: '',
          lat: 45.5,
          lon: -73.5,
          sourceKind: 'quebec-511-browser',
        }),
      ]),
    ],
  });
  const off = await app.json('/sources');
  assert.equal(off.sources[0].browserMediaUrl, '');
  process.env.CCTV_QUEBEC_VIDEO_ENABLED = '1';
  const on = await app.json('/sources');
  assert.match(
    on.sources[0].browserMediaUrl,
    /camera\.ashx\?id=3735&format=mp4$/,
  );
  assert.notEqual(on.catalog.version, off.catalog.version);
  delete process.env.CCTV_QUEBEC_VIDEO_ENABLED;
  const again = await app.json('/sources');
  assert.equal(again.catalog.version, off.catalog.version);
});

test('the catalog version changes only when a camera changes', async (t) => {
  withEnv(t, { CCTV_SOURCES_JSON: JSON.stringify([camera('a')]) });
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const app = mount(t);
  const first = (await app.json('/sources')).catalog;

  // A TTL refresh with the same environment: a new list, the same cameras.
  now += CCTV_SOURCE_CACHE_MS + 1;
  await app.call('/sources');
  await sleep(20);
  const same = (await app.json('/sources')).catalog;
  assert.ok(same.generatedAt > first.generatedAt, 'the list was rebuilt');
  assert.equal(same.version, first.version);

  process.env.CCTV_SOURCES_JSON = JSON.stringify([
    camera('a', { name: 'Renamed' }),
  ]);
  now += CCTV_SOURCE_CACHE_MS + 1;
  await app.call('/sources');
  await sleep(20);
  const renamed = await app.json('/sources');
  assert.equal(renamed.sources[0].name, 'Renamed');
  assert.notEqual(renamed.catalog.version, first.version);
});

test('catalog describes the list in the same response', async (t) => {
  withEnv(t, {
    CCTV_MAX_SOURCES: '8',
    CCTV_SOURCES_JSON: JSON.stringify(
      Array.from({ length: 9 }, (_, i) => camera(`c${i}`)),
    ),
  });
  const app = mount(t);
  const body = await app.json('/sources');
  assert.equal(body.sources.length, 8);
  assert.equal(body.catalog.count, 8);
  assert.equal(body.catalog.cap, 8);
  const env = body.trimmedPacks.find((row) => row.pack === 'env');
  assert.equal(env.available, 9);
  assert.equal(env.served, 8);
  assert.equal(body.packs.length, 38);
  for (const row of body.packs) {
    assert.equal(row.state, 'disabled');
    assert.equal(row.message, 'Off: a local camera file is in use');
  }
});

test('/status reports packs, catalog, budgets and frames without camera rows', async (t) => {
  withEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify([camera('a'), camera('b')]),
  });
  const app = mount(t);
  const sources = await app.json('/sources');
  const res = await app.call('/status');
  assert.equal(res.status, 200);
  assert.deepEqual(res.headers, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  assert.equal(typeof res.body, 'string');
  assert.ok(res.body.length < 20000);
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body), [
    'packs',
    'catalog',
    'budgets',
    'frames',
    'video',
    'onAir',
  ]);
  assert.equal('sources' in body, false);
  assert.deepEqual(body.catalog, sources.catalog);
  assert.equal(body.catalog.refreshing, false);
  assert.deepEqual(body.packs, sources.packs);
  assert.deepEqual(body.budgets.map((budget) => budget.name).sort(), [
    'az-511',
    'drivenc',
    'ga-511',
    'idaho-511',
    'la-511',
    'nevada-511',
    'odot-tripcheck',
    'ohgo',
    'ontario-511',
    'tfl',
    'tfl-anonymous',
    'udot',
    'wsdot-traveler',
  ]);
  for (const budget of body.budgets) assert.equal(budget.used, 0);
  assert.deepEqual(Object.keys(body.frames).sort(), [
    'bytes',
    'cameras',
    'held',
    'lastGoodRequests',
    'plainRequests',
  ]);
});

test('/status shows a pack that is still loading, then the new catalog', async (t) => {
  withEnv(t, { CCTV_PREFER_AUSTIN: undefined });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-route-late-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const root = path.join(base, 'root');
  const cacheDir = path.join(base, 'cache');
  fs.mkdirSync(root);
  fs.mkdirSync(cacheDir);
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const alpha = fakePack('alpha', () => packRows('alpha', 2));
  const beta = fakePack('beta', () => pending);
  fs.writeFileSync(
    path.join(cacheDir, 'list-beta.json'),
    JSON.stringify({
      v: 1,
      pack: 'beta',
      fingerprint: packFingerprint(beta),
      fetchedAt: null,
      failedAt: Date.now(),
      failReason: 'timeout',
      slowFails: 2,
      sources: null,
    }),
  );
  const app = mount(t, {
    sourceRoot: root,
    cacheDir,
    livePacks: [alpha, beta],
    bootstrapPatienceMs: 30,
  });
  const first = await within(app.json('/status'), 300);
  assert.notEqual(first, 'waited');
  assert.equal(first.catalog.refreshing, true);
  assert.equal(first.packs.find((row) => row.pack === 'beta').state, 'loading');
  const before = await app.json('/sources');
  assert.equal(
    before.sources.some((source) => source.pack === 'beta'),
    false,
  );

  release(packRows('beta', 2));
  let latest;
  for (let i = 0; i < 60; i += 1) {
    latest = await app.json('/status');
    if (!latest.catalog.refreshing) break;
    await sleep(10);
  }
  assert.equal(latest.catalog.refreshing, false);
  assert.equal(latest.packs.find((row) => row.pack === 'beta').state, 'ok');
  assert.notEqual(latest.catalog.version, first.catalog.version);
  const after = await app.json('/sources');
  assert.equal(
    after.sources.filter((source) => source.pack === 'beta').length,
    2,
  );
  assert.equal(beta.calls, 1);
});

test('every route answers a request object with no headers', async (t) => {
  withEnv(t, { CCTV_SOURCES_JSON: JSON.stringify([camera('a')]) });
  const app = mount(t);
  for (const route of ['/sources', '/status', '/health']) {
    const res = await app.call(route);
    assert.equal(res.status, 200, route);
    assert.doesNotThrow(() => JSON.parse(res.body), route);
  }
});

test('cross-site requests to /status are refused', async (t) => {
  withEnv(t, { CCTV_SOURCES_JSON: JSON.stringify([camera('a')]) });
  let handler;
  t.mock.method(console, 'log', () => {});
  cctvProxy().configureServer({
    middlewares: {
      use(_route, fn) {
        handler = fn;
      },
    },
  });
  // The same-site gate answers through statusCode and setHeader, as on a
  // Node ServerResponse.
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) {
      res.headers[name] = value;
    },
    writeHead(status) {
      res.statusCode = status;
    },
    end(body) {
      res.body = body;
    },
  };
  await handler(
    {
      url: '/status',
      method: 'GET',
      headers: { 'sec-fetch-site': 'cross-site' },
    },
    res,
  );
  assert.equal(res.statusCode, 403);
});
