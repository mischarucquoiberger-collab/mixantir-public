// The Street View stand-in of /api/cctv/frame/:id protects the owner from a
// Google bill: an off switch, one request per camera and position per hold
// time (and at most one in ten minutes without a held picture), and two
// persistent caps (6 a minute, 300 a day by default). Whenever Google is not
// asked, the route answers exactly as it does without a Google key.
//
// Run with: node --import=./build/registerVue.js --test src/data/cctvStreetViewRoute.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cctvProxy } from '../../server/providers/cctv.js';
import { buildSyntheticCctvSvg } from '../../server/providers/cctv/media.js';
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

const START = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GOOGLE_KEY = 'AIzaFAKE-test-key-0123456789';
const STREET_VIEW = 'maps.googleapis.com/maps/api/streetview';
const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x42, 0xff, 0xd9]);

const camera = (n, over = {}) => ({
  id: `still-${n}`,
  name: `Street ${n}`,
  city: 'Austin',
  provider: 'Fixture DOT',
  lat: Number((30.27 + n / 1000).toFixed(3)),
  lon: -97.74,
  feedType: 'image',
  url: `https://cams.upstream.invalid/${n}.jpg`,
  ...over,
});

/** Variables each test touched, with their value before the test. */
const touched = new WeakMap();

/**
 * Set (or, for `undefined`, delete) environment variables for one test; the
 * values from before the test come back after it, however often it calls.
 */
function withEnv(t, env) {
  if (!touched.has(t)) {
    const before = new Map();
    touched.set(t, before);
    t.after(() => {
      for (const [name, previous] of before) {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
      }
    });
  }
  const before = touched.get(t);
  for (const [name, value] of Object.entries(env)) {
    if (!before.has(name)) before.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** No camera keys, no Google keys, no Street View settings, a fixture catalog. */
function baseEnv(t, cameras, env = {}) {
  withEnv(t, {
    WSDOT_API_KEY: undefined,
    OHGO_API_KEY: undefined,
    ONTARIO_511_API_KEY: undefined,
    TFL_APP_KEY: undefined,
    OTTAWA_CAMERA_CERTIFICATE: undefined,
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_STREETVIEW_FALLBACK: undefined,
    GEV_STREETVIEW_PER_MIN: undefined,
    GEV_STREETVIEW_PER_DAY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: JSON.stringify(cameras),
    CCTV_FORCE_AUSTIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
    ...env,
  });
}

/** A fake clock behind Date.now and new Date(). */
function fakeClock(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  return {
    at: (offset) => t.mock.timers.setTime(START + offset),
    now: () => Date.now(),
  };
}

/** Capture console.log and console.warn lines. */
function capture(t) {
  const lines = [];
  const keep = (...args) => lines.push(args.map(String).join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'warn', keep);
  return lines;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-streetview-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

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
 * Fake fetch: camera pictures always fail (503); Street View answers from
 * `google()`, which returns a Response, null for HTTP 503, or throws.
 * Nothing reaches the network.
 */
function fakeFetch(t, google) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    requests.push(href);
    if (href.includes(STREET_VIEW)) {
      const answer = await google(href);
      if (answer) return answer;
    }
    return new Response('down', { status: 503 });
  });
  return {
    requests,
    google: () => requests.filter((href) => href.includes(STREET_VIEW)),
  };
}

/** Mount one real provider instance (a "server start"). */
function mount(t, options = {}) {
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
  const call = async (url, headers) => {
    const { res, done } = recordingResponse();
    const req = { url, method: 'GET' };
    if (headers) req.headers = headers;
    await handler(req, res);
    await done;
    return res;
  };
  const frame = (cam, query = '') =>
    call(`/frame/${cam.id}?lastGood=1${query}`);
  const health = async (id) =>
    JSON.parse((await call('/health')).body).cameras.find(
      (row) => row.id === id,
    );
  const status = async () => JSON.parse((await call('/status')).body);
  return { call, frame, health, status };
}

/** A Street View picture with the given Cache-Control (none for null). */
const picture = (cacheControl = null, body = PICTURE) =>
  new Response(body, {
    headers: {
      'content-type': 'image/jpeg',
      ...(cacheControl === null ? {} : { 'cache-control': cacheControl }),
    },
  });

/** The answer the route gives today for `cam` without a Google key. */
function todaysCard(cam) {
  return {
    headers: {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'no-store',
      'X-CCTV-Source': 'synthetic',
      'X-CCTV-Frame-State': 'offline',
    },
    body: buildSyntheticCctvSvg({
      cameraId: cam.id,
      label: cam.name,
      city: cam.city,
      status: 'UPSTREAM UNAVAILABLE',
      now: new Date(),
    }),
  };
}

/**
 * A body in a few words, never its bytes: a failing assertion that is handed
 * a Buffer makes Node print and diff every byte (tens of GB for a few MB), so
 * picture bodies are compared first and only the boolean is asserted.
 */
const brief = (body) =>
  typeof body === 'string'
    ? `text of ${body.length} characters`
    : body instanceof Uint8Array
      ? `${body.length} bytes`
      : String(body);

function assertTodaysCard(res, cam, label) {
  const card = todaysCard(cam);
  assert.equal(res.status, 200, label);
  assert.deepEqual(res.headers, card.headers, label);
  // Two short texts are diffed as text; anything else is not handed over.
  if (typeof res.body === 'string') assert.equal(res.body, card.body, label);
  else assert.fail(`${label}: expected the card, got ${brief(res.body)}`);
}

const STREET_VIEW_HEADERS = {
  'Content-Type': 'image/jpeg',
  'Cache-Control': 'no-store',
  'X-CCTV-Source': 'streetview',
  'X-CCTV-Frame-State': 'offline',
};

function assertStreetView(res, label) {
  assert.equal(res.status, 200, label);
  assert.deepEqual(res.headers, STREET_VIEW_HEADERS, label);
  const same = res.body instanceof Uint8Array && PICTURE.equals(res.body);
  assert.equal(
    same,
    true,
    `${label}: expected the picture, got ${brief(res.body)}`,
  );
}

function assertNoSecrets(lines) {
  for (const line of lines) {
    assert.ok(!line.includes(GOOGLE_KEY), line);
    assert.ok(!line.includes('://'), line);
    assert.ok(!line.includes('googleapis'), line);
  }
}

test('without a Google key the route answers as today and uses no budget', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam]);
  const net = fakeFetch(t, () => picture());
  const cacheDir = tempDir(t);
  const app = mount(t, { cacheDir });
  const res = await app.frame(cam);
  assertTodaysCard(res, cam, 'no key');
  assert.equal(net.google().length, 0);
  const row = await app.health(cam.id);
  assert.equal(row.status, 'degraded');
  assert.equal(row.sourceKind, 'synthetic');
  assert.equal(row.message, 'Upstream unavailable');
  assert.deepEqual(
    fs.readdirSync(cacheDir).filter((name) => name.includes('streetview')),
    [],
  );
  const names = (await app.status()).budgets.map((budget) => budget.name);
  assert.equal(names.includes('streetview-minute'), false);
  assert.equal(names.includes('streetview-day'), false);
});

test('CCTV_STREETVIEW_FALLBACK off, 0 or false never asks Google', async (t) => {
  const lines = capture(t);
  fakeClock(t);
  const cam = camera(1);
  const net = fakeFetch(t, () => picture());
  for (const value of ['off', '0', 'false', ' OFF ', 'False']) {
    baseEnv(t, [cam], {
      GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY,
      CCTV_STREETVIEW_FALLBACK: value,
    });
    const app = mount(t, { cacheDir: tempDir(t) });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.frame(cam);
      assertTodaysCard(res, cam, `switch ${value}`);
    }
    const row = await app.health(cam.id);
    assert.equal(row.sourceKind, 'synthetic', value);
    assert.equal(row.message, 'Upstream unavailable', value);
    const names = (await app.status()).budgets.map((budget) => budget.name);
    assert.equal(names.includes('streetview-day'), false, value);
  }
  assert.equal(net.google().length, 0);
  assertNoSecrets(lines);
});

test('unset, on, 1 or true ask Google as today', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  const net = fakeFetch(t, () => picture());
  for (const value of [undefined, 'on', '1', 'true', ' TRUE ']) {
    baseEnv(t, [cam], {
      GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY,
      CCTV_STREETVIEW_FALLBACK: value,
    });
    const before = net.google().length;
    const app = mount(t, { cacheDir: tempDir(t) });
    assertStreetView(await app.frame(cam), String(value));
    assert.equal(net.google().length, before + 1, String(value));
    const row = await app.health(cam.id);
    assert.equal(row.sourceKind, 'streetview');
    assert.equal(row.label, 'Google Street View');
    assert.equal(row.message, 'Fallback Street View frame');
  }
  // The request Google gets is today's request.
  const asked = new URL(net.google()[0]);
  assert.deepEqual(
    [...asked.searchParams.keys()],
    [
      'size',
      'location',
      'heading',
      'fov',
      'pitch',
      'source',
      'return_error_code',
      'key',
    ],
  );
  assert.equal(asked.searchParams.get('location'), '30.271,-97.74');
  assert.equal(asked.searchParams.get('key'), GOOGLE_KEY);
});

test('a second refresh inside the hold time asks nothing and gets the same bytes', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, () => picture('public, max-age=120'));
  const app = mount(t, { cacheDir: tempDir(t) });
  const first = await app.frame(cam);
  assertStreetView(first, 'first');
  for (const offset of [10_000, 20_000, 60_000, 119_999]) {
    clock.at(offset);
    const again = await app.frame(cam);
    assertStreetView(again, `at ${offset}`);
    // As strict as deepEqual (same type, same bytes), without the byte diff.
    const sameBytes =
      Object.getPrototypeOf(again.body) === Object.getPrototypeOf(first.body) &&
      Buffer.from(again.body).equals(Buffer.from(first.body));
    assert.equal(sameBytes, true, `at ${offset}: the same bytes`);
    assert.equal((await app.health(cam.id)).sourceKind, 'streetview');
  }
  // Plain requests (a tool's read) are served from the same picture.
  assertStreetView(await app.call(`/frame/${cam.id}`), 'plain');
  assert.equal(net.google().length, 1);
  // Past the hold time: no picture, and the last request is younger than ten
  // minutes, so the answer is today's card without a key.
  clock.at(120_000);
  assertTodaysCard(await app.frame(cam), cam, 'after the hold time');
  clock.at(10 * MINUTE - 1);
  assertTodaysCard(await app.frame(cam), cam, 'inside ten minutes');
  assert.equal(net.google().length, 1);
  clock.at(10 * MINUTE);
  assertStreetView(await app.frame(cam), 'ten minutes later');
  assert.equal(net.google().length, 2);
  assertNoSecrets(lines);
});

test('without a max-age a picture is held for 30 minutes, at most 24 hours with one', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  const cams = [camera(1), camera(2)];
  baseEnv(t, cams, { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, (href) =>
    href.includes('location=30.271%2C')
      ? picture()
      : picture('max-age=31536000'),
  );
  const app = mount(t, { cacheDir: tempDir(t) });
  assertStreetView(await app.frame(cams[0]), 'no max-age');
  assertStreetView(await app.frame(cams[1]), 'a year');
  assert.equal(net.google().length, 2);
  clock.at(30 * MINUTE - 1);
  assertStreetView(await app.frame(cams[0]), 'inside 30 minutes');
  clock.at(30 * MINUTE);
  assertStreetView(await app.frame(cams[0]), 'asked again after 30 minutes');
  assert.equal(net.google().length, 3);
  clock.at(24 * HOUR - 1);
  assertStreetView(await app.frame(cams[1]), 'inside 24 hours');
  assert.equal(net.google().length, 3);
  clock.at(24 * HOUR);
  assertStreetView(await app.frame(cams[1]), 'asked again after 24 hours');
  assert.equal(net.google().length, 4);
});

test('no-store or no-cache keeps nothing and asks only once in ten minutes', async (t) => {
  capture(t);
  const clock = fakeClock(t);
  for (const cacheControl of ['no-store', 'private, no-cache', 'max-age=0']) {
    clock.at(0);
    const cam = camera(1);
    baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
    const net = fakeFetch(t, () => picture(cacheControl));
    const app = mount(t, { cacheDir: tempDir(t) });
    assertStreetView(await app.frame(cam), cacheControl);
    for (const offset of [10_000, 20_000, 5 * MINUTE, 10 * MINUTE - 1]) {
      clock.at(offset);
      assertTodaysCard(await app.frame(cam), cam, `${cacheControl} ${offset}`);
    }
    assert.equal(net.google().length, 1, cacheControl);
    clock.at(10 * MINUTE);
    assertStreetView(await app.frame(cam), `${cacheControl} later`);
    assert.equal(net.google().length, 2, cacheControl);
  }
});

test('"no picture here" and errors wait ten minutes', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const answers = {
    'no picture here': () => new Response('', { status: 404 }),
    forbidden: () => new Response('denied', { status: 403 }),
    'server error': () => null,
    'no answer': () => {
      throw new TypeError('fetch failed');
    },
  };
  for (const [label, answer] of Object.entries(answers)) {
    clock.at(0);
    const cam = camera(1);
    baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
    const net = fakeFetch(t, answer);
    const app = mount(t, { cacheDir: tempDir(t) });
    assertTodaysCard(await app.frame(cam), cam, label);
    assert.equal(net.google().length, 1, label);
    for (const offset of [10_000, 9 * MINUTE]) {
      clock.at(offset);
      assertTodaysCard(await app.frame(cam), cam, `${label} ${offset}`);
    }
    assert.equal(net.google().length, 1, label);
    clock.at(10 * MINUTE);
    assertTodaysCard(await app.frame(cam), cam, `${label} later`);
    assert.equal(net.google().length, 2, label);
  }
  assertNoSecrets(lines);
});

test('the memory is kept by camera and by the position asked for', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  const twin = camera(2, { lat: cam.lat, lon: cam.lon });
  baseEnv(t, [cam, twin], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, () => picture());
  const app = mount(t, { cacheDir: tempDir(t) });
  assertStreetView(await app.frame(cam), 'camera');
  assertStreetView(await app.frame(cam), 'same camera, same position');
  assert.equal(net.google().length, 1);
  assertStreetView(await app.frame(twin), 'other camera, same position');
  assert.equal(net.google().length, 2);
  assertStreetView(await app.frame(cam, '&heading=90'), 'other heading');
  assert.equal(net.google().length, 3);
  assertStreetView(await app.frame(cam, '&lat=30.5'), 'other position');
  assert.equal(net.google().length, 4);
  assertStreetView(await app.frame(cam), 'the first position again');
  assert.equal(net.google().length, 4);
});

test('requests for one camera at the same moment ask Google once', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const net = fakeFetch(t, () => gate.then(() => picture()));
  const app = mount(t, { cacheDir: tempDir(t) });
  const pending = [
    app.frame(cam),
    app.frame(cam),
    app.call(`/frame/${cam.id}`),
  ];
  for (let i = 0; i < 200 && net.google().length === 0; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 20; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
  release();
  for (const res of await Promise.all(pending)) assertStreetView(res, 'joined');
  assert.equal(net.google().length, 1);
});

test('at most six Street View requests per minute', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  const cams = Array.from({ length: 8 }, (_, i) => camera(i + 1));
  baseEnv(t, cams, { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, () => picture('no-store'));
  const app = mount(t, { cacheDir: tempDir(t) });
  for (const [i, cam] of cams.entries()) {
    clock.at(i * 1000);
    const res = await app.frame(cam);
    if (i < 6) assertStreetView(res, cam.id);
    else assertTodaysCard(res, cam, `${cam.id} over the minute cap`);
  }
  assert.equal(net.google().length, 6);
  const minute = (await app.status()).budgets.find(
    (budget) => budget.name === 'streetview-minute',
  );
  assert.deepEqual(minute, {
    name: 'streetview-minute',
    limit: 6,
    windowMs: MINUTE,
    used: 6,
  });
  // A refused camera was not asked, so it may ask once the window moves on.
  clock.at(MINUTE);
  assertStreetView(await app.frame(cams[6]), 'after the window');
  assert.equal(net.google().length, 7);
  assert.equal(
    lines.some((line) => line.includes('daily cap')),
    false,
    'the minute cap writes no line',
  );
});

test('GEV_STREETVIEW_PER_MIN and GEV_STREETVIEW_PER_DAY change the caps; 0 never asks', async (t) => {
  capture(t);
  fakeClock(t);
  const cams = Array.from({ length: 4 }, (_, i) => camera(i + 1));
  const net = fakeFetch(t, () => picture('no-store'));
  const run = async (env) => {
    baseEnv(t, cams, { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY, ...env });
    const before = net.google().length;
    const app = mount(t, { cacheDir: tempDir(t) });
    for (const cam of cams) await app.frame(cam);
    const budgets = (await app.status()).budgets.filter((budget) =>
      budget.name.startsWith('streetview-'),
    );
    return { asked: net.google().length - before, budgets };
  };
  assert.equal((await run({ GEV_STREETVIEW_PER_MIN: '2' })).asked, 2);
  assert.equal((await run({ GEV_STREETVIEW_PER_DAY: '3' })).asked, 3);
  const minuteOff = await run({ GEV_STREETVIEW_PER_MIN: '0' });
  assert.equal(minuteOff.asked, 0);
  assert.deepEqual(
    minuteOff.budgets.map((budget) => [budget.name, budget.limit, budget.used]),
    [
      ['streetview-minute', 0, 0],
      ['streetview-day', 300, 0],
    ],
  );
  assert.equal((await run({ GEV_STREETVIEW_PER_DAY: '0' })).asked, 0);
});

test('absurd cap values are refused with one information line and the defaults kept', async (t) => {
  const lines = capture(t);
  fakeClock(t);
  const cams = Array.from({ length: 8 }, (_, i) => camera(i + 1));
  const net = fakeFetch(t, () => picture('no-store'));
  for (const value of ['-1', '2.5', 'lots', '1e3', '61', '99999999999']) {
    lines.length = 0;
    baseEnv(t, cams, {
      GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY,
      GEV_STREETVIEW_PER_MIN: value,
    });
    const before = net.google().length;
    const app = mount(t, { cacheDir: tempDir(t) });
    for (const cam of cams) await app.frame(cam);
    assert.equal(net.google().length - before, 6, value);
    const notes = lines.filter((line) =>
      line.includes('GEV_STREETVIEW_PER_MIN'),
    );
    assert.deepEqual(notes, [
      '[CCTV] GEV_STREETVIEW_PER_MIN is not a whole number from 0 to 60; using 6',
    ]);
  }
  lines.length = 0;
  baseEnv(t, cams, {
    GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY,
    GEV_STREETVIEW_PER_DAY: '10001',
  });
  const app = mount(t, { cacheDir: tempDir(t) });
  const day = (await app.status()).budgets.find(
    (budget) => budget.name === 'streetview-day',
  );
  assert.equal(day.limit, 300);
  assert.deepEqual(
    lines.filter((line) => line.includes('GEV_STREETVIEW')),
    [
      '[CCTV] GEV_STREETVIEW_PER_DAY is not a whole number from 0 to 10000; using 300',
    ],
  );
});

test('the daily cap holds across a restart and is noted once an hour at most', async (t) => {
  const lines = capture(t);
  const clock = fakeClock(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const cams = Array.from({ length: 8 }, (_, i) => camera(i + 1));
  baseEnv(t, cams, {
    GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY,
    GEV_STREETVIEW_PER_DAY: '3',
  });
  const net = fakeFetch(t, () => picture('no-store'));
  const cacheDir = tempDir(t);
  const first = mount(t, { cacheDir });
  for (const [i, cam] of cams.slice(0, 5).entries()) {
    clock.at(i * MINUTE);
    const res = await first.frame(cam);
    if (i < 3) assertStreetView(res, cam.id);
    else assertTodaysCard(res, cam, `${cam.id} over the daily cap`);
  }
  assert.equal(net.google().length, 3);
  const notes = () => lines.filter((line) => line.includes('daily cap'));
  assert.deepEqual(notes(), [
    '[CCTV] Street View stand-in: daily cap of 3 requests reached; cameras without a picture show their placeholder card until the oldest of those requests is 24 h old (GEV_STREETVIEW_PER_DAY sets the cap)',
  ]);
  assert.ok(fs.existsSync(path.join(cacheDir, 'budget-streetview-day.json')));
  const day = (await first.status()).budgets.find(
    (budget) => budget.name === 'streetview-day',
  );
  assert.deepEqual(day, {
    name: 'streetview-day',
    limit: 3,
    windowMs: 24 * HOUR,
    used: 3,
  });

  // A restart (a new server on the same cache folder) keeps the count.
  _resetRateBudgetMemoryForTest();
  const second = mount(t, { cacheDir });
  clock.at(2 * HOUR);
  assertTodaysCard(await second.frame(cams[5]), cams[5], 'after the restart');
  clock.at(2 * HOUR + 30 * MINUTE);
  assertTodaysCard(await second.frame(cams[6]), cams[6], 'half an hour later');
  assert.equal(net.google().length, 3);
  assert.equal(notes().length, 2, 'one line per server and hour at most');

  // Once the first request is 24 hours old, one slot is free again.
  clock.at(24 * HOUR);
  assertStreetView(await second.frame(cams[7]), 'a day later');
  assert.equal(net.google().length, 4);
  assertNoSecrets(lines);
});

test('the two budgets are listed in /status while a Google key is set', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam], { GOOGLE_MAPS_API_KEY: GOOGLE_KEY });
  fakeFetch(t, () => picture());
  const app = mount(t, { cacheDir: tempDir(t) });
  await app.frame(cam);
  const budgets = (await app.status()).budgets.filter((budget) =>
    budget.name.startsWith('streetview-'),
  );
  assert.deepEqual(budgets, [
    { name: 'streetview-minute', limit: 6, windowMs: MINUTE, used: 1 },
    { name: 'streetview-day', limit: 300, windowMs: 24 * HOUR, used: 1 },
  ]);
});

test('a forwarded request still never reaches Street View', async (t) => {
  capture(t);
  fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, () => picture());
  const app = mount(t, { cacheDir: tempDir(t) });
  assertStreetView(await app.frame(cam), 'direct');
  const forwarded = await app.call(`/frame/${cam.id}?lastGood=1`, {
    'x-forwarded-for': '203.0.113.9',
  });
  assertTodaysCard(forwarded, cam, 'forwarded, even with a held picture');
  assert.equal(net.google().length, 1);
});

test('a request marked standIn=0 (the LIVE wall) never reaches Street View', async (t) => {
  const lines = capture(t);
  fakeClock(t);
  const cam = camera(1);
  baseEnv(t, [cam], { GOOGLE_MAPS_SERVER_API_KEY: GOOGLE_KEY });
  const net = fakeFetch(t, () => picture());
  const app = mount(t, { cacheDir: tempDir(t) });
  const used = async () =>
    (await app.status()).budgets
      .filter((budget) => budget.name.startsWith('streetview-'))
      .map((budget) => [budget.name, budget.used]);
  // A camera without a picture, asked the way the wall asks: the answer and
  // the health row are the ones without a Google key, and nothing is spent.
  assertTodaysCard(await app.frame(cam, '&standIn=0'), cam, 'marked');
  assertTodaysCard(
    await app.call(`/frame/${cam.id}?standIn=0`),
    cam,
    'marked, plain request',
  );
  assert.equal(net.google().length, 0);
  assert.deepEqual(await used(), [
    ['streetview-minute', 0],
    ['streetview-day', 0],
  ]);
  const row = await app.health(cam.id);
  assert.equal(row.sourceKind, 'synthetic');
  assert.equal(row.message, 'Upstream unavailable');
  // An unmarked request behaves as before: Google is asked.
  assertStreetView(await app.frame(cam), 'unmarked');
  assert.equal(net.google().length, 1);
  assert.equal((await app.health(cam.id)).sourceKind, 'streetview');
  // Only the value 0 marks a request.
  for (const value of ['1', '', 'false', 'no'])
    assertStreetView(
      await app.frame(cam, `&standIn=${value}`),
      `standIn=${value}`,
    );
  assert.equal(net.google().length, 1, 'the held picture served them');
  // A held Street View picture is not handed to a marked request either.
  assertTodaysCard(
    await app.frame(cam, '&standIn=0'),
    cam,
    'marked, with a held picture',
  );
  assert.equal(net.google().length, 1);
  assertNoSecrets(lines);
});
