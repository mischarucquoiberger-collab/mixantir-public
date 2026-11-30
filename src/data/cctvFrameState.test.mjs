// /api/cctv/frame/:id says what it served: X-CCTV-Frame-State (live, stale,
// offline) and X-CCTV-Frame-Age-Ms, the same in /api/cctv/health. Last-good
// requests (lastGood=1, or an image element) may get a held picture for at
// most a minute; plain requests behave exactly as before. Every frame request
// the same-site gate admits gets a picture.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { cctvProxy } from '../../server/providers/cctv.js';
import * as cctvConstants from '../../server/providers/cctv/constants.js';
import {
  CCTV_FRAME_FETCH_TIMEOUT_MS,
  CCTV_OTTAWA_FLOOR_MARGIN_MS,
  CCTV_THROTTLED_STALE_REFRESHES,
  DEFAULT_WORLD_CCTV_SOURCE_FILE,
  OTTAWA_FRAME_REFRESH_MS,
} from '../../server/providers/cctv/constants.js';
import { _resetRateBudgetMemoryForTest } from '../../server/providers/cctv/rateBudget.js';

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

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const JPEG_2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x20, 0xff, 0xd9]);
const START = 1_800_000_000_000;

const STILL = {
  id: 'still-a',
  name: 'Main St',
  city: 'Austin',
  provider: 'Fixture DOT',
  lat: 30.27,
  lon: -97.74,
  feedType: 'image',
  url: 'https://cams.upstream.invalid/a.jpg',
};
const STILL_B = {
  ...STILL,
  id: 'still-b',
  name: 'Second St',
  url: 'https://cams.upstream.invalid/b.jpg',
};
const VIDEO = {
  id: 'video-a',
  name: 'Video fixture',
  lat: 30.27,
  lon: -97.74,
  feedType: 'video',
  url: 'https://cams.upstream.invalid/live.mp4',
};
const BROKEN_URL = {
  ...STILL,
  id: 'broken-url',
  url: 'http://[',
};

const oregonRow = (overrides = {}) => ({
  id: 'world-or-764',
  name: '3rd St at Harwood MP18.35',
  provider: 'TripCheck (ODOT)',
  lat: 44.3029,
  lon: -120.8549,
  sourceKind: 'tripcheck-odot',
  url: 'https://www.tripcheck.com/roadcams/cams/Harwood_pid3527.jpg',
  snapshotUrl: 'https://www.tripcheck.com/roadcams/cams/Harwood_pid3527.jpg',
  ...overrides,
});

const OTTAWA_LIST = 'https://traffic.ottawa.ca/map/service/camera';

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

/** The key variables and Google keys removed; a fixture catalog or live packs. */
function baseEnv(t, env = {}) {
  withEnv(t, {
    WSDOT_API_KEY: undefined,
    OHGO_API_KEY: undefined,
    ONTARIO_511_API_KEY: undefined,
    TFL_APP_KEY: undefined,
    OTTAWA_CAMERA_CERTIFICATE: undefined,
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
    ...env,
  });
}

/** A fake clock behind Date.now. */
function fakeClock(t) {
  const clock = { t: START };
  clock.at = (offset) => {
    clock.t = START + offset;
  };
  t.mock.method(Date, 'now', () => clock.t);
  return clock;
}

/** Capture console.log and console.warn lines. */
function capture(t) {
  const lines = [];
  const keep = (...args) => lines.push(args.map(String).join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'warn', keep);
  return lines;
}

/** A temporary source root holding the given World catalog. */
function sourceRoot(t, world = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-frame-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const worldFile = path.join(root, DEFAULT_WORLD_CCTV_SOURCE_FILE);
  fs.mkdirSync(path.dirname(worldFile), { recursive: true });
  fs.writeFileSync(worldFile, JSON.stringify(world));
  return root;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-frame-cache-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Collects status, headers and the body, the way the routes use a response. */
function recordingResponse({ throwOnFirstWriteHead = false } = {}) {
  let finished;
  const done = new Promise((resolve) => {
    finished = resolve;
  });
  let writes = 0;
  const res = {
    status: 0,
    headers: null,
    body: undefined,
    statusCode: 0,
    writeHead(status, headers) {
      writes += 1;
      if (throwOnFirstWriteHead && writes === 1) throw new Error('socket gone');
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
 * Mount the real provider. `respond(url)` answers upstream requests; null
 * means HTTP 503. Nothing reaches the network.
 */
function mount(t, { respond = () => null, options = {} } = {}) {
  const requests = [];
  if (!t.__fetchMocked) {
    t.__fetchMocked = true;
    t.__respond = [];
    t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
      const href = String(url);
      t.__requests.push(href);
      for (const handler of t.__respond) {
        const answer = await handler(href, init);
        if (answer) return answer;
      }
      return new Response('down', { status: 503 });
    });
    t.__requests = requests;
  }
  t.__respond.unshift(respond);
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
  const call = async (url, { headers, throwOnFirstWriteHead } = {}) => {
    const { res, done } = recordingResponse({ throwOnFirstWriteHead });
    const req = { url, method: 'GET' };
    if (headers) req.headers = headers;
    await handler(req, res);
    await done;
    return res;
  };
  const health = async (id) =>
    JSON.parse((await call('/health')).body).cameras.find(
      (row) => row.id === id,
    );
  const status = async () => JSON.parse((await call('/status')).body);
  const hits = (needle) =>
    t.__requests.filter((url) => url.includes(needle)).length;
  return { call, health, status, hits, handler: () => handler };
}

const jpeg = (body = JPEG) =>
  new Response(body, { headers: { 'content-type': 'image/jpeg' } });

/** A fixture-catalog mount whose STILL cameras answer from `answer()`. */
function stillMount(
  t,
  answer,
  { sources = [STILL, STILL_B], options = {} } = {},
) {
  baseEnv(t, { CCTV_SOURCES_JSON: JSON.stringify(sources) });
  return mount(t, {
    respond: (url) =>
      url.startsWith('https://cams.upstream.invalid/') ? answer(url) : null,
    options,
  });
}

test('the T13 constants are the designed numbers', () => {
  assert.equal(CCTV_THROTTLED_STALE_REFRESHES, 3);
  assert.equal(CCTV_OTTAWA_FLOOR_MARGIN_MS, 1500);
});

test('a fresh frame is live with age 0', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const app = stillMount(t, () => jpeg());
  const res = await app.call(`/frame/${STILL.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(res.headers['X-CCTV-Frame-Age-Ms'], '0');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const row = await app.health(STILL.id);
  assert.equal(row.status, 'ok');
  assert.equal(row.state, 'live');
  assert.equal(row.frameAgeMs, 0);
  assert.equal(row.failures, 0);
  assert.equal(row.lastOkAt, clock.t);
  assert.equal(row.message, 'Upstream snapshot active');
});

test('plain requests behave exactly as before', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  let up = true;
  const app = stillMount(t, () => (up ? jpeg() : null));
  await app.call(`/frame/${STILL.id}`);
  clock.at(1000);
  const second = await app.call(`/frame/${STILL.id}`);
  assert.equal(second.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 2);
  up = false;
  clock.at(1500);
  const failed = await app.call(`/frame/${STILL.id}`);
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 3);
  assert.equal(failed.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(failed.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(Object.hasOwn(failed.headers, 'X-CCTV-Frame-Age-Ms'), false);
  const { frames } = await app.status();
  assert.equal(frames.plainRequests, 3);
  assert.equal(frames.lastGoodRequests, 0);
});

test('lastGood=1 reuses a frame for five seconds', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const app = stillMount(t, () => jpeg());
  await app.call(`/frame/${STILL.id}?lastGood=1`);
  clock.at(4000);
  const reused = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 1);
  assert.equal(reused.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(reused.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(reused.headers['X-CCTV-Frame-Age-Ms'], '4000');
  assert.equal((await app.health(STILL.id)).message, 'Cached snapshot active');
  clock.at(5000);
  await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 2);
  const { frames } = await app.status();
  assert.equal(frames.lastGoodRequests, 3);
  assert.equal(frames.plainRequests, 0);
  assert.equal(frames.cameras, 1);
  assert.equal(frames.held, 1);
  assert.equal(frames.bytes, JPEG.length);
});

test('an image request opts in and lastGood=0 opts out', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const app = stillMount(t, () => jpeg());
  const headers = { 'sec-fetch-dest': 'image' };
  await app.call(`/frame/${STILL.id}`, { headers });
  clock.at(1000);
  const reused = await app.call(`/frame/${STILL.id}`, { headers });
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 1);
  assert.equal(reused.headers['X-CCTV-Frame-Age-Ms'], '1000');
  clock.at(2000);
  const plain = await app.call(`/frame/${STILL.id}?lastGood=0`, { headers });
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 2);
  assert.equal(plain.headers['X-CCTV-Frame-Age-Ms'], '0');
  const { frames } = await app.status();
  assert.equal(frames.lastGoodRequests, 2);
  assert.equal(frames.plainRequests, 1);
});

test('a failing camera keeps its last picture, marked stale, then shows the card', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  let up = true;
  const app = stillMount(t, () => (up ? jpeg() : null));
  const first = await app.call(`/frame/${STILL.id}?lastGood=1`);
  up = false;
  clock.at(10_000);
  const held = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(held.status, 200);
  assert.deepEqual(held.body, first.body);
  assert.equal(held.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(held.headers['X-CCTV-Frame-State'], 'stale');
  assert.equal(held.headers['X-CCTV-Frame-Age-Ms'], '10000');
  const answer = JSON.parse((await app.call('/health')).body);
  assert.equal(answer.now, clock.t);
  const row = answer.cameras.find((entry) => entry.id === STILL.id);
  assert.equal(row.status, 'degraded');
  assert.equal(row.state, 'stale');
  assert.equal(row.staleReason, 'failed');
  assert.equal(row.message, 'Serving last snapshot; refresh failed');
  assert.equal(row.failures, 1);
  assert.equal(row.nextRetryAt, clock.t + 10_000);
  assert.equal(row.frameAgeMs, 10_000);

  clock.at(12_000);
  const again = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 2);
  assert.equal(again.headers['X-CCTV-Frame-State'], 'stale');

  clock.at(70_000);
  const gone = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 3);
  assert.equal(gone.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(gone.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(gone.body, /CAMERA OFFLINE/);
});

test('a camera with no good picture is offline', async (t) => {
  capture(t);
  fakeClock(t);
  const app = stillMount(t, () => null);
  const res = await app.call(`/frame/${STILL.id}`);
  assert.equal(res.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(res.headers['Content-Type'], 'image/svg+xml');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(res.body, /CAMERA OFFLINE/);
  const row = await app.health(STILL.id);
  assert.equal(row.state, 'offline');
  assert.equal(row.message, 'Upstream unavailable');
  assert.equal(Object.hasOwn(row, 'frameAgeMs'), false);
  assert.equal(Object.hasOwn(row, 'staleReason'), false);
});

test('the Street View fallback is offline, also during a backoff', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  baseEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify([STILL]),
    GOOGLE_MAPS_SERVER_API_KEY: 'test-google-key',
  });
  const app = mount(t, {
    respond: (url) =>
      url.includes('maps.googleapis.com/maps/api/streetview')
        ? jpeg(JPEG_2)
        : null,
  });
  const first = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(first.headers['X-CCTV-Source'], 'streetview');
  assert.equal(first.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(Object.hasOwn(first.headers, 'X-CCTV-Frame-Age-Ms'), false);
  clock.at(2000);
  const inBackoff = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(inBackoff.headers['X-CCTV-Source'], 'streetview');
  assert.equal(inBackoff.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(app.hits('cams.upstream.invalid/a.jpg'), 1);
  assert.equal((await app.health(STILL.id)).state, 'offline');
});

test('World frames report live, stale and offline', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const second = oregonRow({
    id: 'world-or-999',
    url: 'https://www.tripcheck.com/roadcams/cams/Other_pid9.jpg',
    snapshotUrl: 'https://www.tripcheck.com/roadcams/cams/Other_pid9.jpg',
  });
  const root = sourceRoot(t, [oregonRow(), second]);
  baseEnv(t, { CCTV_PREFER_AUSTIN: undefined });
  let up = true;
  const app = mount(t, {
    respond: (url) => (url === oregonRow().url && up ? jpeg() : null),
    options: { sourceRoot: root },
  });
  const frame = `/frame/${oregonRow().id}`;
  const first = await app.call(frame);
  assert.equal(first.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(first.headers['X-CCTV-Frame-Age-Ms'], '0');
  clock.at(60_000);
  const reused = await app.call(frame);
  assert.equal(reused.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(reused.headers['X-CCTV-Frame-Age-Ms'], '60000');
  assert.equal(app.hits(oregonRow().url), 1);

  up = false;
  clock.at(300_001);
  const stale = await app.call(frame);
  assert.equal(stale.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(stale.headers['X-CCTV-Frame-State'], 'stale');
  assert.equal(stale.headers['X-CCTV-Frame-Age-Ms'], '300001');
  const staleRow = await app.health(oregonRow().id);
  assert.equal(staleRow.message, 'Serving last snapshot; refresh failed');
  assert.equal(staleRow.staleReason, 'failed');

  clock.at(900_001);
  const gone = await app.call(frame);
  assert.equal(gone.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(gone.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(gone.body, /CAMERA OFFLINE/);
  assert.equal(
    (await app.health(oregonRow().id)).message,
    'Upstream unavailable',
  );

  // A second camera whose first fetch fails: inside the cooldown the card
  // says offline, and the upstream is not asked again.
  const failed = await app.call(`/frame/${second.id}`);
  assert.equal(failed.headers['X-CCTV-Frame-State'], 'offline');
  clock.at(900_002);
  const cooldown = await app.call(`/frame/${second.id}`);
  assert.equal(cooldown.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(cooldown.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(cooldown.body, /CAMERA OFFLINE/);
  assert.equal(app.hits(second.url), 1);
});

test('a World stale window that ends in a cooldown reads offline in health', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const root = sourceRoot(t, [oregonRow()]);
  baseEnv(t, { CCTV_PREFER_AUSTIN: undefined });
  let up = true;
  const app = mount(t, {
    respond: (url) => (url === oregonRow().url && up ? jpeg() : null),
    options: { sourceRoot: root },
  });
  const frame = `/frame/${oregonRow().id}`;
  await app.call(frame);
  up = false;
  clock.at(899_000);
  const stale = await app.call(frame);
  assert.equal(stale.headers['X-CCTV-Frame-State'], 'stale');
  assert.equal((await app.health(oregonRow().id)).state, 'stale');
  assert.equal(app.hits(oregonRow().url), 2);

  // Still inside the failure cooldown, but the held picture is too old.
  clock.at(900_001);
  const gone = await app.call(frame);
  assert.equal(app.hits(oregonRow().url), 2);
  assert.equal(gone.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(gone.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(gone.body, /CAMERA OFFLINE/);
  const row = await app.health(oregonRow().id);
  assert.equal(row.status, 'degraded');
  assert.equal(row.state, 'offline');
  assert.equal(row.sourceKind, 'synthetic');
  assert.equal(row.label, 'TripCheck (ODOT)');
  assert.equal(row.message, 'Upstream unavailable');
  assert.equal(Object.hasOwn(row, 'frameAgeMs'), false);
  assert.equal(Object.hasOwn(row, 'staleReason'), false);
});

test('a first failed attempt writes a complete health row at once', async (t) => {
  capture(t);
  fakeClock(t);
  baseEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify([STILL]),
    GOOGLE_MAPS_SERVER_API_KEY: 'test-google-key',
  });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const app = mount(t, {
    respond: (url) =>
      url.includes('maps.googleapis.com/maps/api/streetview')
        ? held.then(() => jpeg(JPEG_2))
        : null,
  });
  const pending = app.call(`/frame/${STILL.id}`);
  for (let i = 0; i < 200 && app.hits('maps.googleapis.com') === 0; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.hits('maps.googleapis.com'), 1);
  const row = await app.health(STILL.id);
  assert.equal(row.status, 'degraded');
  assert.equal(row.sourceKind, 'synthetic');
  assert.equal(row.label, 'Fixture DOT');
  assert.equal(row.message, 'Upstream unavailable');
  assert.equal(row.state, 'offline');
  assert.equal(row.failures, 1);
  release();
  const res = await pending;
  assert.equal(res.headers['X-CCTV-Source'], 'streetview');
  assert.equal((await app.health(STILL.id)).sourceKind, 'streetview');
});

test("a video camera's health row carries a state", async (t) => {
  capture(t);
  fakeClock(t);
  let up = true;
  const app = stillMount(t, () => null, { sources: [STILL, VIDEO] });
  t.__respond.unshift((url) =>
    url === VIDEO.url && up
      ? new Response('video-bytes', {
          headers: { 'content-type': 'video/mp4' },
        })
      : null,
  );
  const chunks = [];
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  res.writeHead = (status, headers) => {
    res.status = status;
    res.headers = headers;
  };
  const finished = new Promise((resolve) => res.on('finish', resolve));
  await app.handler()(
    { url: `/media/${VIDEO.id}`, method: 'GET', headers: {} },
    res,
  );
  await finished;
  assert.equal(res.status, 200);
  let row = await app.health(VIDEO.id);
  assert.equal(row.status, 'ok');
  assert.equal(row.state, 'live');
  assert.equal(Object.hasOwn(row, 'frameAgeMs'), false);

  up = false;
  const failed = await app.call(`/media/${VIDEO.id}`);
  assert.equal(failed.status, 503);
  row = await app.health(VIDEO.id);
  assert.equal(row.state, 'offline');
  assert.equal(Object.hasOwn(row, 'frameAgeMs'), false);

  const frame = await app.call(`/frame/${VIDEO.id}`);
  assert.equal(frame.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(frame.body, /LIVE VIDEO CAMERA/);
});

/** A mount with live packs on (World and Ottawa files), Ottawa signed with CERT123. */
function ottawaMount(t, { respondFrame, options = {} } = {}) {
  baseEnv(t, {
    OTTAWA_CAMERA_CERTIFICATE: 'CERT123',
    CCTV_PREFER_AUSTIN: undefined,
  });
  return mount(t, {
    respond: (url) => {
      if (url === OTTAWA_LIST)
        return Response.json({
          cameras: [
            {
              camera_number: 16,
              name: 'Bank & Hunt Club',
              latitude: 45.35,
              longitude: -75.65,
              cameraOwner: 'CITY',
            },
          ],
        });
      if (url.startsWith('https://traffic.ottawa.ca/opendata/camera'))
        return respondFrame(url);
      return null;
    },
    options,
  });
}

test('frame failures are logged once per camera, without URLs or keys', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const root = sourceRoot(t);
  const app = ottawaMount(t, {
    respondFrame: () => new Response('down', { status: 503 }),
    options: { sourceRoot: root },
  });
  const sources = JSON.parse((await app.call('/sources')).body).sources;
  assert.ok(sources.find((source) => source.id === 'ottawa-16'));
  lines.length = 0;
  await app.call('/frame/ottawa-16');
  clock.at(61_000);
  await app.call('/frame/ottawa-16');
  assert.equal(app.hits('/opendata/camera'), 2);
  const frameLines = lines.filter((line) =>
    line.startsWith('[CCTV] camera frame unavailable: id=ottawa-16 '),
  );
  assert.equal(frameLines.length, 1);
  assert.match(frameLines[0], /reason=http-503 failures=1$/);
  for (const line of lines) {
    assert.ok(!line.includes('CERT123'), line);
    assert.ok(!line.includes('traffic.ottawa.ca'), line);
    assert.ok(!line.includes('://'), line);
  }
});

test('Ottawa keeps its floor across a restart', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  const root = sourceRoot(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const a = ottawaMount(t, {
    respondFrame: () => jpeg(),
    options: { sourceRoot: root, cacheDir },
  });
  const first = await a.call('/frame/ottawa-16');
  assert.equal(first.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(a.hits('/opendata/camera'), 1);
  assert.ok(fs.existsSync(path.join(cacheDir, 'floor-ottawa-frames.json')));

  _resetRateBudgetMemoryForTest();
  const b = ottawaMount(t, {
    respondFrame: () => jpeg(),
    options: { sourceRoot: root, cacheDir },
  });
  clock.at(30_000);
  const waiting = await b.call('/frame/ottawa-16');
  assert.equal(b.hits('/opendata/camera'), 1);
  assert.equal(waiting.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(waiting.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(waiting.body, /WAITING FOR NEXT PICTURE/);
  clock.at(61_499);
  await b.call('/frame/ottawa-16');
  assert.equal(b.hits('/opendata/camera'), 1);
  clock.at(61_500);
  const next = await b.call('/frame/ottawa-16');
  assert.equal(b.hits('/opendata/camera'), 2);
  assert.equal(next.headers['X-CCTV-Source'], 'upstream-image');
});

test('inside the margin a held Ottawa frame stays live', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  const root = sourceRoot(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const app = ottawaMount(t, {
    respondFrame: () => jpeg(),
    options: { sourceRoot: root, cacheDir },
  });
  await app.call('/frame/ottawa-16');
  clock.at(60_500);
  const held = await app.call('/frame/ottawa-16');
  assert.equal(app.hits('/opendata/camera'), 1);
  assert.equal(held.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(held.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(held.headers['X-CCTV-Frame-Age-Ms'], '60500');
  assert.equal(
    (await app.health('ottawa-16')).message,
    'Cached snapshot active',
  );
  // Every request inside the margin, not only the first, gets it as live.
  clock.at(60_800);
  const again = await app.call('/frame/ottawa-16');
  assert.equal(app.hits('/opendata/camera'), 1);
  assert.equal(again.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(again.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(again.headers['X-CCTV-Frame-Age-Ms'], '60800');
  const row = await app.health('ottawa-16');
  assert.equal(row.status, 'ok');
  assert.equal(row.state, 'live');
  assert.equal(row.message, 'Cached snapshot active');
  clock.at(61_500);
  await app.call('/frame/ottawa-16');
  assert.equal(app.hits('/opendata/camera'), 2);
});

test('without a cache directory Ottawa behaves as today', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const root = sourceRoot(t);
  const repoFloor = path.join(
    REPO_ROOT,
    '.gev-cache',
    'cctv',
    'floor-ottawa-frames.json',
  );
  const before = fs.existsSync(repoFloor)
    ? fs.statSync(repoFloor).mtimeMs
    : null;
  const app = ottawaMount(t, {
    respondFrame: () => jpeg(),
    options: { sourceRoot: root },
  });
  await app.call('/frame/ottawa-16');
  clock.at(60_000);
  await app.call('/frame/ottawa-16');
  assert.equal(app.hits('/opendata/camera'), 2);
  const after = fs.existsSync(repoFloor)
    ? fs.statSync(repoFloor).mtimeMs
    : null;
  assert.equal(after, before);
  assert.deepEqual(fs.readdirSync(root), ['config']);
});

/**
 * A mount whose Ottawa list holds the camera numbers `numbers`, signed with
 * CERT123; `respondFrame(url, init)` answers the picture requests.
 */
function ottawaCamerasMount(t, { numbers = [16], respondFrame, options = {} }) {
  baseEnv(t, {
    OTTAWA_CAMERA_CERTIFICATE: 'CERT123',
    CCTV_PREFER_AUSTIN: undefined,
  });
  return mount(t, {
    respond: (url, init) => {
      if (url === OTTAWA_LIST)
        return Response.json({
          cameras: numbers.map((number, index) => ({
            camera_number: number,
            name: `Fixture camera ${number}`,
            latitude: 45.35 + index * 0.01,
            longitude: -75.65,
            cameraOwner: 'CITY',
          })),
        });
      if (url.startsWith('https://traffic.ottawa.ca/opendata/camera'))
        return respondFrame(url, init);
      return null;
    },
    options,
  });
}

/** The saved Ottawa floor of `id` in `cacheDir`, as an offset from START. */
function savedOttawaFloor(cacheDir, id) {
  const file = JSON.parse(
    fs.readFileSync(path.join(cacheDir, 'floor-ottawa-frames.json'), 'utf8'),
  );
  return file.next[id] - START;
}

/** What a picture answer says: status, source, state and age. */
const answerOf = (res) => [
  res.status,
  res.headers['X-CCTV-Source'],
  res.headers['X-CCTV-Frame-State'],
  res.headers['X-CCTV-Frame-Age-Ms'],
];

/** A card's text without the time printed on it. */
const cardText = (body) =>
  String(body).replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}Z/g, '<time>');

test('the saved Ottawa floor ends 60.5 s after a request settled', () => {
  assert.equal(cctvConstants.CCTV_OTTAWA_SETTLE_MARGIN_MS, 500);
  assert.equal(OTTAWA_FRAME_REFRESH_MS, 60_000);
  assert.equal(CCTV_FRAME_FETCH_TIMEOUT_MS, 8000);
});

test('after a slow Ottawa request a second process waits 60.5 s from its end', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  const options = { sourceRoot: sourceRoot(t), cacheDir };
  t.after(() => _resetRateBudgetMemoryForTest());
  const asked = [];
  const taking = (ms) => async () => {
    asked.push(clock.t - START);
    clock.t += ms;
    return jpeg();
  };
  const a = ottawaCamerasMount(t, { respondFrame: taking(3000), options });
  const first = await a.call('/frame/ottawa-16');
  assert.equal(first.headers['X-CCTV-Source'], 'upstream-image');
  assert.deepEqual(asked, [0]);
  const floorAfterA = savedOttawaFloor(cacheDir, 'ottawa-16');

  // A second process on the same folder knows only the saved floor.
  _resetRateBudgetMemoryForTest();
  const b = ottawaCamerasMount(t, { respondFrame: taking(300), options });
  clock.at(61_500);
  const waiting = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0], 'no request 61.5 s after the stamp');
  assert.equal(waiting.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(waiting.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(waiting.body, /WAITING FOR NEXT PICTURE/);
  clock.at(63_499);
  const still = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0]);
  assert.deepEqual(answerOf(still), answerOf(waiting));
  assert.equal(cardText(still.body), cardText(waiting.body));
  clock.at(63_500);
  const next = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 63_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
  // Stamped at 0 for 61.5 s, moved to 60.5 s after the request ended at 3 s.
  assert.equal(floorAfterA, 63_500);
});

test('after an Ottawa request that timed out a second process waits 60.5 s from its end', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  const options = { sourceRoot: sourceRoot(t), cacheDir };
  t.after(() => _resetRateBudgetMemoryForTest());
  const asked = [];
  const a = ottawaCamerasMount(t, {
    // Never answers: the picture timeout aborts it, 8 s on the fake clock.
    respondFrame: (_url, init) => {
      asked.push(clock.t - START);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => {
            clock.t += CCTV_FRAME_FETCH_TIMEOUT_MS;
            reject(init.signal.reason);
          },
          { once: true },
        );
      });
    },
    options,
  });
  await a.call('/sources');
  // The picture timeout's own timer, fired at once in real time.
  const realSetTimeout = globalThis.setTimeout;
  const timers = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) =>
    realSetTimeout(fn, ms === CCTV_FRAME_FETCH_TIMEOUT_MS ? 1 : ms, ...args),
  );
  const first = await a.call('/frame/ottawa-16');
  timers.mock.restore();
  assert.deepEqual(asked, [0]);
  assert.equal(first.headers['X-CCTV-Frame-State'], 'offline');
  assert.ok(
    lines.some((line) =>
      /^\[CCTV\] camera frame unavailable: id=ottawa-16 .*reason=timeout failures=1$/.test(
        line,
      ),
    ),
    lines.join('\n'),
  );
  const floorAfterA = savedOttawaFloor(cacheDir, 'ottawa-16');

  _resetRateBudgetMemoryForTest();
  const b = ottawaCamerasMount(t, {
    respondFrame: async () => {
      asked.push(clock.t - START);
      return jpeg();
    },
    options,
  });
  for (const at of [61_500, 65_000, 68_499]) {
    clock.at(at);
    const waiting = await b.call('/frame/ottawa-16');
    assert.deepEqual(asked, [0], `no request at ${at} ms`);
    assert.equal(waiting.headers['X-CCTV-Frame-State'], 'offline');
    assert.match(waiting.body, /WAITING FOR NEXT PICTURE/);
  }
  clock.at(68_500);
  const next = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 68_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
  assert.equal(floorAfterA, 68_500);
});

test('after a fast Ottawa request the saved floor does not move', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  const options = { sourceRoot: sourceRoot(t), cacheDir };
  t.after(() => _resetRateBudgetMemoryForTest());
  const asked = [];
  const taking = (ms) => async () => {
    asked.push(clock.t - START);
    clock.t += ms;
    return jpeg();
  };
  const a = ottawaCamerasMount(t, { respondFrame: taking(300), options });
  await a.call('/frame/ottawa-16');
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 61_500);

  _resetRateBudgetMemoryForTest();
  const b = ottawaCamerasMount(t, { respondFrame: taking(300), options });
  clock.at(61_499);
  const waiting = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0]);
  assert.match(waiting.body, /WAITING FOR NEXT PICTURE/);
  clock.at(61_500);
  const next = await b.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 61_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
});

test('a picture too large to hold: one process asks again 60.5 s after a slow request ended', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  // One byte over the 2 MB a held picture may have: served, never held, so
  // this process knows only the saved floor, as a second process does.
  const large = Buffer.concat([
    JPEG.subarray(0, 6),
    Buffer.alloc(2 * 1024 * 1024 + 1 - JPEG.length),
    JPEG.subarray(6),
  ]);
  const asked = [];
  let takesMs = 3000;
  const app = ottawaCamerasMount(t, {
    respondFrame: async () => {
      asked.push(clock.t - START);
      clock.t += takesMs;
      return jpeg(large);
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  const first = await app.call('/frame/ottawa-16');
  assert.deepEqual(answerOf(first), [200, 'upstream-image', 'live', '0']);
  assert.equal(first.body.length, large.length);
  clock.at(30_000);
  const waiting = await app.call('/frame/ottawa-16');
  assert.match(waiting.body, /WAITING FOR NEXT PICTURE/);
  // Before this change the request went out at 61.5 s; now the same card
  // answers until 63.5 s.
  for (const at of [61_500, 63_499]) {
    clock.at(at);
    const still = await app.call('/frame/ottawa-16');
    assert.deepEqual(asked, [0], `no request at ${at} ms`);
    assert.deepEqual(answerOf(still), answerOf(waiting));
    assert.equal(cardText(still.body), cardText(waiting.body));
  }
  // Stamped at 0 for 61.5 s, moved to 60.5 s after the request ended at 3 s.
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 63_500);
  // After a fast request the stamp is the later floor, exactly as before.
  takesMs = 300;
  clock.at(63_500);
  const next = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 63_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 125_000);
  clock.at(124_999);
  const again = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 63_500]);
  assert.deepEqual(answerOf(again), answerOf(waiting));
  clock.at(125_000);
  await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 63_500, 125_000]);
});

test('a failed Ottawa refresh in one process: the next try 60.5 s after its end', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const asked = [];
  const app = ottawaCamerasMount(t, {
    respondFrame: async () => {
      asked.push(clock.t - START);
      if (asked.length === 2) {
        clock.t += 3000;
        return new Response('down', { status: 503 });
      }
      clock.t += 200;
      return jpeg();
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  await app.call('/sources');
  lines.length = 0;
  await app.call('/frame/ottawa-16');
  // The picture of 0 arrived at 0.2 s; this refresh fails at 64.7 s.
  clock.at(61_700);
  const failed = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 61_700]);
  assert.deepEqual(answerOf(failed), [200, 'upstream-image', 'stale', '64500']);
  const failedRow = await app.health('ottawa-16');
  assert.equal(failedRow.message, 'Serving last snapshot; refresh failed');
  assert.equal(failedRow.failures, 1);
  // In memory the next try is allowed 60 s after the end (124.7 s); the
  // saved floor holds it until 60.5 s after (125.2 s). Every try before
  // that gets the held picture, as any try inside the floor does.
  for (const [at, age] of [
    [124_699, '124499'],
    [124_700, '124500'],
    [125_199, '124999'],
  ]) {
    clock.at(at);
    const held = await app.call('/frame/ottawa-16');
    assert.deepEqual(asked, [0, 61_700], `no request at ${at} ms`);
    assert.deepEqual(
      answerOf(held),
      [200, 'upstream-image', 'stale', age],
      `answer at ${at} ms`,
    );
    const row = await app.health('ottawa-16');
    assert.equal(row.state, 'stale');
    assert.equal(row.staleReason, 'failed');
    assert.equal(row.message, failedRow.message);
    assert.equal(row.failures, 1);
  }
  clock.at(125_200);
  const next = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 61_700, 125_200]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
  assert.equal((await app.health('ottawa-16')).failures, 0);
  const frameLines = lines.filter((line) =>
    line.startsWith('[CCTV] camera frame unavailable: id=ottawa-16 '),
  );
  assert.equal(frameLines.length, 1);
  assert.match(frameLines[0], /reason=http-503 failures=1$/);
});

test('a failed first Ottawa request: tries inside the saved floor get the same card', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const asked = [];
  const app = ottawaCamerasMount(t, {
    respondFrame: async () => {
      asked.push(clock.t - START);
      if (asked.length === 1) {
        clock.t += 3000;
        throw new TypeError('fetch failed');
      }
      return jpeg();
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  await app.call('/sources');
  const failed = await app.call('/frame/ottawa-16');
  assert.deepEqual(answerOf(failed), [200, 'synthetic', 'offline', undefined]);
  // Ended at 3 s: in memory the next try is allowed at 63 s, the saved
  // floor holds it until 63.5 s.
  clock.at(62_999);
  const before = await app.call('/frame/ottawa-16');
  assert.match(before.body, /CAMERA OFFLINE/);
  for (const at of [63_000, 63_499]) {
    clock.at(at);
    const refused = await app.call('/frame/ottawa-16');
    assert.deepEqual(asked, [0], `no request at ${at} ms`);
    assert.deepEqual(answerOf(refused), answerOf(before));
    assert.equal(cardText(refused.body), cardText(before.body));
    assert.equal((await app.health('ottawa-16')).failures, 1);
  }
  clock.at(63_500);
  const next = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 63_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
});

test('a busy lock when an Ottawa request ends never holds up its answer', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  let holder = null;
  t.after(() => holder?.close());
  const app = ottawaCamerasMount(t, {
    respondFrame: async () => {
      // Another connection takes the lock while the request is under way.
      holder = new DatabaseSync(path.join(cacheDir, 'rate-state.lock.sqlite'));
      holder.exec('BEGIN IMMEDIATE');
      clock.t += 3000;
      return jpeg();
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  const first = await app.call('/frame/ottawa-16');
  // Answered while the lock is held, so before the floor could move.
  assert.deepEqual(answerOf(first), [200, 'upstream-image', 'live', '0']);
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 61_500);
  // Released inside the 500 ms lock wait: the floor still moves.
  holder.exec('COMMIT');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 63_500);
});

test('a lock busy past its wait moves no floor and fails no answer', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  let holder = null;
  t.after(() => holder?.close());
  const asked = [];
  const app = ottawaCamerasMount(t, {
    respondFrame: async () => {
      asked.push(clock.t - START);
      if (asked.length === 1) {
        holder = new DatabaseSync(
          path.join(cacheDir, 'rate-state.lock.sqlite'),
        );
        holder.exec('BEGIN IMMEDIATE');
      }
      clock.t += 3000;
      return jpeg();
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  const first = await app.call('/frame/ottawa-16');
  assert.deepEqual(answerOf(first), [200, 'upstream-image', 'live', '0']);
  // Four times the 500 ms lock wait, so a loaded machine still gives up first.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  holder.exec('COMMIT');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(savedOttawaFloor(cacheDir, 'ottawa-16'), 61_500);
  // The process itself goes on as always: 61.5 s after the picture arrived.
  clock.at(64_499);
  const held = await app.call('/frame/ottawa-16');
  assert.deepEqual(answerOf(held), [200, 'upstream-image', 'live', '61499']);
  clock.at(64_500);
  const next = await app.call('/frame/ottawa-16');
  assert.deepEqual(asked, [0, 64_500]);
  assert.deepEqual(answerOf(next), [200, 'upstream-image', 'live', '0']);
});

/** A small seeded generator (mulberry32): the same numbers on every run. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Two simulated hours of picture requests for the Ottawa cameras `numbers`
 * in the page's rhythm (src/layers/cctv/frames.js and presentation.js ask an
 * Ottawa camera at most once per 60 s, from two clocks): the panel on
 * wall-clock minute buckets, each camera at its own point of the 10 s
 * refresh tick; the picture plane 60 s, plus up to a second of tick, after
 * its own last request; a third clock 61.5 to 69 s after its last request;
 * and twelve bursts per camera of two to five requests within 2 s.
 * `[atMs, number]`, sorted by time.
 */
function ottawaPageRhythm(random, numbers, spanMs = 2 * 60 * 60 * 1000) {
  const between = (low, high) => low + Math.floor(random() * (high - low + 1));
  const requests = [];
  for (const number of numbers) {
    const tick = between(0, 9_999);
    for (let at = tick; at < spanMs; at += 60_000)
      requests.push([at + between(0, 40), number]);
    for (
      let at = between(0, 59_999);
      at < spanMs;
      at += 60_000 + between(0, 1000)
    )
      requests.push([at, number]);
    for (
      let at = between(0, 69_000);
      at < spanMs;
      at += between(61_500, 69_000)
    )
      requests.push([at, number]);
    for (let burst = 0; burst < 12; burst += 1) {
      let at = between(0, spanMs - 2000);
      for (let left = between(2, 5); left > 0; left -= 1) {
        requests.push([at, number]);
        at += between(0, 500);
      }
    }
  }
  return requests.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

/** Upstream answer time of the next Ottawa request: 0.05 to 3.5 s. */
const takesMs = (random) => 50 + Math.floor(random() * 3451);

/**
 * Drive one provider with a cache folder through `ottawaPageRhythm`, one
 * request after the other: a request due while an earlier one is still
 * fetching is asked when that one has answered. Every upstream request
 * succeeds after `takesMs` on the fake clock.
 */
async function driveOttawaRhythm(t, { seed, numbers }) {
  const clock = fakeClock(t);
  const cacheDir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const takes = seededRandom(seed + 1);
  const upstream = [];
  const app = ottawaCamerasMount(t, {
    numbers,
    respondFrame: async (url) => {
      const number = Number(new URL(url).searchParams.get('c'));
      upstream.push([clock.t - START, number]);
      clock.t += takesMs(takes);
      return jpeg();
    },
    options: { sourceRoot: sourceRoot(t), cacheDir },
  });
  const answers = [];
  for (const [at, number] of ottawaPageRhythm(seededRandom(seed), numbers)) {
    clock.t = Math.max(clock.t, START + at);
    const askedAt = clock.t - START;
    const res = await app.call(`/frame/ottawa-${number}`);
    answers.push([askedAt, number, ...answerOf(res)]);
  }
  return { answers, upstream };
}

/**
 * The same rhythm by the rule one process has always followed when every
 * request succeeds: a held picture younger than the refresh period plus
 * CCTV_OTTAWA_FLOOR_MARGIN_MS is served live with its age; any other
 * request asks Ottawa and serves the new picture with age 0.
 * `sinceHeld` lists, for each request after a camera's first, how long
 * after its previous picture arrived it was asked.
 */
function ottawaRhythmByRule({ seed, numbers }) {
  const takes = seededRandom(seed + 1);
  const heldAt = new Map();
  const answers = [];
  const upstream = [];
  const sinceHeld = [];
  let clockMs = 0;
  for (const [at, number] of ottawaPageRhythm(seededRandom(seed), numbers)) {
    clockMs = Math.max(clockMs, at);
    const held = heldAt.get(number);
    const ageMs = held === undefined ? Infinity : clockMs - held;
    if (ageMs < OTTAWA_FRAME_REFRESH_MS + CCTV_OTTAWA_FLOOR_MARGIN_MS) {
      answers.push([
        clockMs,
        number,
        200,
        'upstream-image',
        'live',
        String(ageMs),
      ]);
      continue;
    }
    if (held !== undefined) sinceHeld.push(ageMs);
    upstream.push([clockMs, number]);
    answers.push([clockMs, number, 200, 'upstream-image', 'live', '0']);
    clockMs += takesMs(takes);
    heldAt.set(number, clockMs);
  }
  return { answers, upstream, sinceHeld };
}

test('one process answers a long Ottawa page rhythm exactly as before', async (t) => {
  capture(t);
  const scenario = { seed: 20_261_123, numbers: [16, 17, 18] };
  const actual = await driveOttawaRhythm(t, scenario);
  const rule = ottawaRhythmByRule(scenario);
  const digest = createHash('sha256')
    .update(JSON.stringify(actual))
    .digest('hex');
  // The rhythm reaches the edge a later saved floor would move: many
  // requests come 61.5 to 68.5 s after the camera's picture arrived, some
  // within the first second of that.
  const before68 = rule.sinceHeld.filter((ms) => ms < 68_500).length;
  const before62 = rule.sinceHeld.filter((ms) => ms < 62_500).length;
  t.diagnostic(
    `requests=${actual.answers.length} upstream=${actual.upstream.length} asked61.5to68.5=${before68} asked61.5to62.5=${before62} sha256=${digest}`,
  );
  assert.ok(actual.answers.length >= 400);
  assert.ok(before68 >= 100);
  assert.ok(before62 >= 20);
  const firstDifferent = rule.answers.findIndex(
    (row, index) =>
      JSON.stringify(row) !== JSON.stringify(actual.answers[index]),
  );
  assert.equal(
    firstDifferent,
    -1,
    `answer #${firstDifferent}: by the rule ${JSON.stringify(rule.answers[firstDifferent])}, served ${JSON.stringify(actual.answers[firstDifferent])}`,
  );
  assert.equal(actual.answers.length, rule.answers.length);
  assert.deepEqual(actual.upstream, rule.upstream);
});

test('a frame request always gets a picture', async (t) => {
  const lines = capture(t);
  fakeClock(t);
  const app = stillMount(t, () => jpeg(), { sources: [STILL, BROKEN_URL] });
  const expectCard = (res, label) => {
    assert.equal(res.status, 200, label);
    assert.equal(res.headers['Content-Type'], 'image/svg+xml', label);
    assert.equal(res.headers['Cache-Control'], 'no-store', label);
    assert.equal(res.headers['X-CCTV-Source'], 'synthetic', label);
    assert.equal(res.headers['X-CCTV-Frame-State'], 'offline', label);
    assert.match(String(res.body), /^<svg /, label);
  };
  const undecodable = await app.call('/frame/%E0%A4%A');
  expectCard(undecodable, 'undecodable id');
  assert.ok(
    lines.some((line) =>
      line.startsWith(
        '[CCTV] camera frame unavailable: id=camera pack=unknown reason=exception-URIError',
      ),
    ),
  );
  expectCard(await app.call('/frame/..'), 'dot-segment id');
  expectCard(await app.call('/frame/%2e%2e'), 'encoded dot-segment id');
  expectCard(await app.call(`/frame/${BROKEN_URL.id}`), 'broken URL, plain');
  expectCard(
    await app.call(`/frame/${BROKEN_URL.id}?lastGood=1`),
    'broken URL, last-good',
  );
  const thrown = await app.call(`/frame/${STILL.id}`, {
    throwOnFirstWriteHead: true,
  });
  expectCard(thrown, 'writeHead threw');
  assert.match(thrown.body, /still-a/);
  const sources = await app.call('/sources', { throwOnFirstWriteHead: true });
  assert.equal(sources.status, 500);
});

test('unknown camera ids create no frame state', async (t) => {
  capture(t);
  fakeClock(t);
  const app = stillMount(t, () => jpeg());
  for (let i = 0; i < 3; i += 1) {
    const res = await app.call('/frame/nope?lastGood=1');
    assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  }
  const { frames } = await app.status();
  assert.equal(frames.cameras, 0);
  assert.equal(frames.held, 0);
  assert.equal(app.hits('cams.upstream.invalid'), 0);
});

test('health rows keep their six fields first', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  let up = true;
  const app = stillMount(t, () => (up ? jpeg() : null));
  await app.call(`/frame/${STILL.id}?lastGood=1`);
  up = false;
  await app.call(`/frame/${STILL_B.id}`);
  const answer = JSON.parse((await app.call('/health')).body);
  assert.deepEqual(Object.keys(answer), ['now', 'cameras']);
  for (const row of answer.cameras) {
    assert.deepEqual(Object.keys(row).slice(0, 6), [
      'id',
      'status',
      'sourceKind',
      'label',
      'message',
      'updatedAt',
    ]);
    assert.equal(Object.hasOwn(row, 'staleReason'), false);
    assert.equal(Object.hasOwn(row, 'frameAt'), false);
  }
  const live = answer.cameras.find((row) => row.id === STILL.id);
  assert.equal(live.state, 'live');
  const offline = answer.cameras.find((row) => row.id === STILL_B.id);
  assert.equal(offline.state, 'offline');
  assert.equal(Object.hasOwn(offline, 'frameAgeMs'), false);
  clock.at(30_000);
  const later = await app.health(STILL_B.id);
  assert.equal(
    Object.hasOwn(later, 'nextRetryAt'),
    false,
    'a past retry time is not sent',
  );
});

test("a slow camera's held picture says pending", async (t) => {
  capture(t);
  const clock = fakeClock(t);
  let delayMs = 0;
  const app = stillMount(
    t,
    () =>
      delayMs
        ? new Promise((resolve) =>
            setTimeout(() => resolve(jpeg(JPEG_2)), delayMs),
          )
        : jpeg(),
    { options: { framePatienceMs: 20 } },
  );
  await app.call(`/frame/${STILL.id}?lastGood=1`);
  clock.at(25_000);
  delayMs = 100;
  const held = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(held.headers['X-CCTV-Frame-State'], 'stale');
  assert.equal(held.headers['X-CCTV-Frame-Age-Ms'], '25000');
  assert.deepEqual(held.body, JPEG);
  const row = await app.health(STILL.id);
  assert.equal(row.staleReason, 'pending');
  assert.equal(row.message, 'Serving last snapshot; refresh pending');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const next = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.deepEqual(next.body, JPEG_2);
  assert.equal(next.headers['X-CCTV-Frame-State'], 'live');
});
