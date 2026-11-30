// After a break, the saved camera list of a pack whose picture addresses may
// rotate (Estonia's Tarktee and Florida keep a saved list for at most 30
// minutes) is still served at once when it is under 24 hours old, so the
// first switch-on does not wait for its download. Until the new list is in,
// the picture route answers those cameras with its waiting card and asks
// nobody: no upstream picture, no held picture, no Street View, no health
// row, no log line. A failed download takes them out of the list as before.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cctvProxy } from '../../server/providers/cctv.js';
import { CCTV_LIST_VOLATILE_STALE_MAX_MS } from '../../server/providers/cctv/constants.js';
import { buildSyntheticCctvSvg } from '../../server/providers/cctv/media.js';
import { packFingerprint } from '../../server/providers/cctv/packStatus.js';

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

/** The thirteen camera key variables, removed so no real key can reach a test. */
const KEY_NAMES = [
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'ONTARIO_511_API_KEY',
  'TFL_APP_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
];
const GOOGLE_KEY = 'test-google-server-key-0123456789';
const STREET_VIEW = 'maps.googleapis.com';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const START = 1_800_000_000_000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const VOLATILE = { maxAge: CCTV_LIST_VOLATILE_STALE_MAX_MS };

/** A picture address of the saved list, one of the fresh list. */
const OLD_URL = 'https://cams.ee.invalid/images/11/11_202611221506.jpg';
const NEW_URL = 'https://cams.ee.invalid/images/11/11_202611230701.jpg';
const OLD_VIDEO = 'https://cams.ee.invalid/live/12/playlist.m3u8';
const CONTROL_URL = 'https://cams.ctl.invalid/still.jpg';
const CONTROL_DOWN = 'https://cams.ctl.invalid/down.jpg';

const still = (id, url) => ({
  id,
  name: 'Papiniidu',
  city: 'Papiniidu',
  provider: 'Transpordiamet (Tarktee)',
  lat: 58.378426,
  lon: 24.555445,
  headingDeg: 22.5,
  pitchDeg: -18,
  fovDeg: 44,
  feedType: 'image',
  url,
  snapshotUrl: url,
  sourceKind: 'tarktee-datex',
});
const video = (id, url) => ({
  ...still(id, ''),
  feedType: 'hls',
  url,
  snapshotUrl: '',
});

/** The page's own picture address for `id` (src/layers/cctv/source.js). */
const frameUrl = (id, extra = '') =>
  `/frame/${id}?label=Papiniidu&city=Papiniidu&lat=58.378426&lon=24.555445&heading=23&fov=44&pitch=-18&ts=1${extra}`;
const waitingCard = (id) =>
  buildSyntheticCctvSvg({
    cameraId: id,
    label: 'Papiniidu',
    city: 'Papiniidu',
    status: 'WAITING FOR NEXT FRAME',
  });

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** A fake pack for the `livePacks` seam; `load(call)` answers each call. */
function fakePack(name, load, meta = {}) {
  const pack = {
    name,
    title: `Pack ${name}`,
    envToken: name.toUpperCase().replace(/-/g, '_'),
    enabled: () => true,
    calls: 0,
    ...meta,
  };
  pack.load = async () => {
    pack.calls += 1;
    return load(pack.calls);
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

/** Write the saved list of `pack` as an earlier server would have. */
function writeSaved(dir, pack, rows, fetchedAt) {
  fs.writeFileSync(
    path.join(dir, `list-${pack.name}.json`),
    JSON.stringify({
      v: 1,
      pack: pack.name,
      fingerprint: packFingerprint(pack),
      fetchedAt,
      failedAt: null,
      failReason: null,
      slowFails: 0,
      available: rows.length,
      region: null,
      reservedCount: null,
      via: null,
      warning: null,
      refreshMs: null,
      sources: rows,
    }),
  );
}

/** Collects status, headers and the body, the way the routes use a response. */
function recordingResponse() {
  let finished;
  const done = new Promise((resolve) => {
    finished = resolve;
  });
  const res = {
    status: 0,
    statusCode: 0,
    headers: null,
    body: undefined,
    writeHead(status, headers) {
      res.status = status;
      res.statusCode = status;
      res.headers = headers;
    },
    setHeader(name, value) {
      res.headers = { ...(res.headers || {}), [name]: value };
    },
    end(body) {
      res.body = body;
      finished();
    },
  };
  return { res, done };
}

/**
 * Mount the real provider on fake packs with a cache directory. Upstream
 * answers: the fresh and the control picture addresses a JPEG, Google a
 * JPEG (so a Street View request would show), everything else 503. Every
 * request is recorded; nothing reaches the network.
 */
function mount(t, { livePacks, saved, env = {}, options = {} }) {
  withEnv(t, {
    ...Object.fromEntries(KEY_NAMES.map((name) => [name, undefined])),
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_STREETVIEW_FALLBACK: undefined,
    GEV_STREETVIEW_PER_MIN: undefined,
    GEV_STREETVIEW_PER_DAY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: '1',
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    ...env,
  });
  const lines = [];
  const keep = (...args) => lines.push(args.map(String).join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'warn', keep);
  const clock = { t: START };
  t.mock.method(Date, 'now', () => clock.t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    requests.push(href);
    if (href === NEW_URL || href === CONTROL_URL || href.includes(STREET_VIEW))
      return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
    return new Response('down', { status: 503 });
  });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-held-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const root = path.join(base, 'root');
  const cacheDir = path.join(base, 'cache');
  fs.mkdirSync(root);
  fs.mkdirSync(cacheDir);
  for (const [pack, rows, ageMs] of saved)
    writeSaved(cacheDir, pack, rows, START - ageMs);
  let handler = null;
  let onClose = null;
  cctvProxy({
    sourceRoot: root,
    cacheDir,
    livePacks,
    ...options,
  }).configureServer({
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
  const call = async (url, headers) => {
    const { res, done } = recordingResponse();
    const req = { url, method: 'GET' };
    if (headers) req.headers = headers;
    await handler(req, res);
    await done;
    return res;
  };
  const json = async (url) => JSON.parse((await call(url)).body);
  const row = async (name) =>
    (await json('/status')).packs.find((pack) => pack.pack === name);
  const healthOf = async (id) =>
    (await json('/health')).cameras.find((entry) => entry.id === id);
  const hits = (needle) =>
    requests.filter((url) => url.includes(needle)).length;
  return { call, json, row, healthOf, hits, requests, lines, clock, cacheDir };
}

/** Poll `check` up to 100 times, 10 ms apart. */
async function until(check) {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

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

const idsOf = (body) => body.sources.map((source) => source.id).sort();

const isWaitingCard = (res, id) =>
  res.status === 200 &&
  res.headers['Content-Type'] === 'image/svg+xml' &&
  res.headers['Cache-Control'] === 'no-store' &&
  res.headers['X-CCTV-Source'] === 'synthetic' &&
  res.headers['X-CCTV-Frame-State'] === 'offline' &&
  res.headers['X-CCTV-Frame-Age-Ms'] === undefined &&
  res.body === waitingCard(id);

test('a held camera gets the waiting card on every path, and nothing is asked upstream or of Google', async (t) => {
  const pending = deferred();
  const ee = fakePack('ee', () => pending.promise, VOLATILE);
  const ctl = fakePack('ctl', () => [still('ctl-1', CONTROL_URL)]);
  const app = mount(t, {
    livePacks: [ee, ctl],
    saved: [
      [ee, [still('ee-1', OLD_URL), video('ee-v', OLD_VIDEO)], 5 * HOUR],
      [
        ctl,
        [still('ctl-1', CONTROL_URL), still('ctl-2', CONTROL_DOWN)],
        5 * HOUR,
      ],
    ],
    env: { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY },
  });

  const first = await within(app.json('/sources'), 300);
  assert.notEqual(first, 'waited', 'the first list does not wait');
  assert.deepEqual(idsOf(first), ['ctl-1', 'ctl-2', 'ee-1', 'ee-v']);
  const listed = first.packs.find((pack) => pack.pack === 'ee');
  assert.equal(listed.state, 'stale');
  assert.equal(listed.message, 'Showing the saved list; refreshing');
  assert.equal(listed.source, 'saved');
  assert.equal(listed.count, 2);
  assert.equal(listed.lastRefreshAt, START - 5 * HOUR);

  // The panel and the cards (plain and lastGood=1), an image element, and
  // the wall (lastGood=1&standIn=0): the same waiting card, asked of nobody.
  for (const [url, headers] of [
    [frameUrl('ee-1')],
    [frameUrl('ee-1', '&lastGood=1')],
    [frameUrl('ee-1', '&lastGood=1&standIn=0')],
    [frameUrl('ee-1'), { 'sec-fetch-dest': 'image' }],
    ['/frame/ee-1'],
    [frameUrl('ee-v', '&lastGood=1')],
  ]) {
    const res = await app.call(url, headers);
    const id = url.startsWith('/frame/ee-v') ? 'ee-v' : 'ee-1';
    assert.equal(isWaitingCard(res, id), true, url);
    assert.ok(res.body.includes('WAITING FOR NEXT PICTURE'), url);
  }
  // Live video of a held camera: refused like a stream that failed, with no
  // stream started. A still camera has no live media, as before.
  const lease = '0123abcd-0123-4abc-8def-0123456789ab';
  const media = await app.call(`/media/ee-v?lease=${lease}`);
  assert.equal(media.status, 503);
  assert.deepEqual(JSON.parse(media.body), {
    error: 'Live stream unavailable',
  });
  assert.equal((await app.call('/media/ee-1')).status, 404);

  assert.equal(app.hits('cams.ee.invalid'), 0, 'no saved picture address');
  assert.equal(app.hits(STREET_VIEW), 0, 'no Street View');
  assert.equal(await app.healthOf('ee-1'), undefined, 'no health row');
  assert.equal(await app.healthOf('ee-v'), undefined);
  const stats = (await app.json('/status')).frames;
  assert.equal(stats.cameras, 0, 'the frame broker never saw the camera');
  assert.equal(stats.held, 0);
  assert.equal(
    app.lines.some((line) => line.includes('camera frame')),
    false,
    'no failure line',
  );
  assert.equal((await app.row('ee')).state, 'stale');

  // The control cameras of an ordinary pack, served from its 5-hour-old
  // saved list, are fetched from their saved addresses as before, and
  // Google is asked for the one that fails: the test sees both requests.
  const control = await app.call(frameUrl('ctl-1', '&lastGood=1'));
  assert.equal(control.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(app.hits(CONTROL_URL), 1);
  await app.call(frameUrl('ctl-2'));
  assert.equal(app.hits(CONTROL_DOWN), 1);
  const google = app.hits(STREET_VIEW);
  assert.ok(google >= 1, 'the Google key is live in this test');

  // The fresh list is in: the next request asks the fresh address.
  pending.resolve([still('ee-1', NEW_URL)]);
  assert.ok(await until(async () => (await app.row('ee')).state === 'ok'));
  assert.deepEqual(idsOf(await app.json('/sources')), ['ctl-1', 'ee-1']);
  const live = await app.call(frameUrl('ee-1', '&lastGood=1'));
  assert.equal(live.status, 200);
  assert.equal(live.headers['Content-Type'], 'image/jpeg');
  assert.equal(live.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(app.hits(NEW_URL), 1);
  assert.equal(app.hits(OLD_URL), 0);
  assert.equal(app.hits(OLD_VIDEO), 0);
  assert.equal(app.hits(STREET_VIEW), google, 'Google only for the control');
  assert.equal(ee.calls, 1, 'one download');
  assert.equal((await app.healthOf('ee-1')).state, 'live');
});

test('a held camera whose download fails leaves the list and gets the unknown-camera card', async (t) => {
  // Tarktee's loader answers a timed-out download with no cameras.
  const ee = fakePack('ee', () => [], VOLATILE);
  const ctl = fakePack('ctl', () => [still('ctl-1', CONTROL_URL)]);
  const app = mount(t, {
    livePacks: [ee, ctl],
    saved: [
      [ee, [still('ee-1', OLD_URL)], 5 * HOUR],
      [ctl, [still('ctl-1', CONTROL_URL)], 5 * HOUR],
    ],
  });
  const first = await within(app.json('/sources'), 300);
  assert.notEqual(first, 'waited');
  assert.deepEqual(idsOf(first), ['ctl-1', 'ee-1']);
  assert.ok(await until(async () => (await app.row('ee')).state === 'empty'));
  const row = await app.row('ee');
  assert.equal(row.message, 'The provider returned no cameras');
  assert.equal(row.count, 0);
  assert.equal(row.lastRefreshAt, null);
  assert.deepEqual(idsOf(await app.json('/sources')), ['ctl-1']);

  const res = await app.call(frameUrl('ee-1', '&lastGood=1'));
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Type'], 'image/svg+xml');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(
    res.body,
    buildSyntheticCctvSvg({
      cameraId: 'ee-1',
      label: 'Papiniidu',
      city: 'Papiniidu',
      status: 'NO UPSTREAM CONFIGURED',
    }),
  );
  assert.ok(res.body.includes('NO PICTURE AVAILABLE'));
  assert.equal(app.hits('cams.ee.invalid'), 0);
  assert.equal(await app.healthOf('ee-1'), undefined);
  assert.equal(
    app.lines.some((line) => line.includes('camera frame')),
    false,
  );
  const saved = JSON.parse(
    fs.readFileSync(path.join(app.cacheDir, 'list-ee.json'), 'utf8'),
  );
  assert.equal(saved.fetchedAt, START - 5 * HOUR);
  assert.equal(saved.failReason, 'empty');
  assert.equal(ee.calls, 1);
});

test('pictures of a list inside its maximum age, of an ordinary pack and with patience 0 are asked as before', async (t) => {
  for (const one of [
    { label: 'short-lived, 20 minutes old', meta: VOLATILE, age: 20 * MINUTE },
    { label: 'ordinary, 5 hours old', meta: {}, age: 5 * HOUR },
    {
      label: 'short-lived, 5 hours old, patience 0',
      meta: VOLATILE,
      age: 5 * HOUR,
      options: { bootstrapPatienceMs: 0 },
      waits: true,
    },
  ]) {
    await t.test(one.label, async (st) => {
      const pending = deferred();
      const ee = fakePack('ee', () => pending.promise, one.meta);
      const app = mount(st, {
        livePacks: [ee],
        saved: [[ee, [still('ee-1', NEW_URL)], one.age]],
        options: one.options,
      });
      const started = app.json('/sources');
      const early = await within(started, 150);
      if (one.waits) {
        assert.equal(early, 'waited', 'the start waits for the download');
        pending.resolve([still('ee-1', NEW_URL)]);
        await started;
      } else assert.notEqual(early, 'waited');
      const res = await app.call(frameUrl('ee-1', '&lastGood=1'));
      assert.equal(res.headers['X-CCTV-Frame-State'], 'live');
      assert.equal(app.hits(NEW_URL), 1);
      pending.resolve([still('ee-1', NEW_URL)]);
    });
  }
});
