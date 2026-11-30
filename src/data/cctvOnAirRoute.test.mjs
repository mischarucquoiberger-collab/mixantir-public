// The routes of the on-air census (SPEC 22.3): GET /api/cctv/onair,
// GET /api/cctv/sources?live=1 (only the cameras live now, waiting for the
// census, cached per catalog and live set), the relay's busy answer, and the
// MJPEG relay's on-air report and health row. The census probe is injected;
// nothing reaches the network.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cctvProxy } from '../../server/providers/cctv.js';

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

const CAMS = [
  {
    id: 'v-on',
    name: 'Video on',
    lat: 1,
    lon: 1,
    feedType: 'hls',
    url: 'https://a.invalid/on/playlist.m3u8',
  },
  {
    id: 'v-off',
    name: 'Video off',
    lat: 1,
    lon: 1,
    feedType: 'hls',
    url: 'https://a.invalid/off/playlist.m3u8',
  },
  {
    id: 'still',
    name: 'Still',
    lat: 1,
    lon: 1,
    feedType: 'image',
    url: 'https://a.invalid/s.jpg',
  },
  {
    id: 'mj',
    name: 'MJPEG',
    lat: 1,
    lon: 1,
    feedType: 'mjpeg',
    url: 'https://a.invalid/m.mjpg',
  },
];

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
 * The provider with CAMS; the 'env' pack is probed here (it stands in for
 * Caltrans). The census's launch gap is 0 here: these tests are about the
 * routes on a real clock; the pace itself (2 in flight, 1.5 s apart) is
 * proven on a fake clock in server/providers/cctv/onAir.test.mjs.
 */
function mount(
  t,
  {
    probe,
    waitMs = 2000,
    env = {},
    onAir = {},
    livePacks = [],
    limits = {},
  } = {},
) {
  withEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify(CAMS),
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_FORCE_AUSTIN: '0',
    CCTV_ONAIR_CENSUS: undefined,
    ...env,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  const probes = [];
  let handler = null;
  let onClose = null;
  cctvProxy({
    livePacks,
    ...(livePacks.length ? { bootstrapPatienceMs: 0 } : {}),
    onAir: {
      waitMs,
      limits: { activePacks: ['env'], launchGapMs: 0, ...limits },
      ...onAir,
      probe: async (url) => {
        probes.push(url);
        return probe ? probe(url) : url.includes('/on/') ? 'on' : 'off';
      },
    },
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
  const call = async (url) => {
    const { res, done } = recordingResponse();
    await handler({ url, method: 'GET' }, res);
    await done;
    return res;
  };
  return { call, probes };
}

test('/sources?live=1 serves only the cameras live now, with `live` and the served catalog facts', async (t) => {
  const app = mount(t);
  const full = JSON.parse((await app.call('/sources')).body);
  assert.equal(app.probes.length, 0, '/sources alone asks nobody');
  assert.equal('live' in full, false);
  const res = await app.call('/sources?live=1');
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body), [
    'trimmedPacks',
    'sources',
    'packs',
    'catalog',
    'live',
  ]);
  assert.deepEqual(
    body.sources.map((s) => s.id),
    ['v-on', 'mj'],
  );
  assert.deepEqual(body.live, {
    enabled: true,
    complete: true,
    ready: true,
    total: 3,
    on: 2,
    off: 1,
    unknown: 0,
    paused: [],
  });
  assert.equal(body.catalog.count, 2);
  assert.notEqual(body.catalog.version, full.catalog.version);
  assert.deepEqual(body.sources[0], full.sources[0], 'the same projection');
  // A second call answers from the census at once, the same bytes.
  const probes = app.probes.length;
  const again = await app.call('/sources?live=1');
  assert.equal(again.body, res.body);
  assert.equal(app.probes.length, probes, 'no new probe');
  // And /sources without live=1 is unchanged by all this.
  assert.equal((await app.call('/sources')).body, JSON.stringify(full));
});

test('/sources?live=1 waits for unknown probed cameras at most waitMs and leaves them out', async (t) => {
  const app = mount(t, {
    waitMs: 150,
    probe: (url) => (url.includes('/on/') ? 'on' : new Promise(() => {})),
  });
  const started = Date.now();
  const body = JSON.parse((await app.call('/sources?live=1')).body);
  assert.ok(Date.now() - started >= 140, 'it waited');
  assert.equal(body.live.complete, false);
  // SPEC 22.12: the first pass still runs, so the page asks again soon.
  assert.equal(body.live.ready, false);
  assert.equal(body.live.unknown, 1);
  assert.deepEqual(
    body.sources.map((s) => s.id),
    ['v-on', 'mj'],
  );
});

test('/sources?live=1 does not wait for a camera whose prior is off (a verdict over 24 h old)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-route-'));
  t.after(async () => {
    await closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const old = Date.now() - 25 * 60 * 60 * 1000;
  fs.writeFileSync(
    path.join(dir, 'on-air.json'),
    JSON.stringify({
      v: 1,
      savedAt: old,
      cameras: {
        'v-on': { state: 'on', at: old, due: old, offs: 0 },
        'v-off': { state: 'off', at: old, due: old, offs: 1 },
      },
    }),
  );
  const app = mount(t, {
    waitMs: 5000,
    onAir: { dir },
    probe: (url) => (url.includes('/on/') ? 'on' : new Promise(() => {})),
  });
  const started = Date.now();
  const body = JSON.parse((await app.call('/sources?live=1')).body);
  assert.ok(Date.now() - started < 2000, 'answered without the prior off');
  assert.deepEqual(
    body.sources.map((s) => s.id),
    ['v-on', 'mj'],
  );
  // Not complete (the prior off has no verdict) but ready (SPEC 22.12).
  assert.deepEqual(body.live, {
    enabled: true,
    complete: false,
    ready: true,
    total: 3,
    on: 2,
    off: 0,
    unknown: 1,
    paused: [],
  });
  assert.equal(app.probes.length, 2, 'the prior off is asked too, last');
});

test('/onair reports the census; CCTV_ONAIR_CENSUS=0 counts every video camera live', async (t) => {
  const app = mount(t);
  const first = await app.call('/onair');
  assert.equal(first.headers['Cache-Control'], 'no-store');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const snap = JSON.parse((await app.call('/onair')).body);
  assert.deepEqual(Object.keys(snap), [
    'now',
    'enabled',
    'complete',
    'counts',
    'cameras',
    'paused',
  ]);
  assert.deepEqual(snap.paused, []);
  assert.deepEqual(snap.cameras, { 'v-on': 'on', 'v-off': 'off', mj: 'on' });
  assert.deepEqual(snap.counts, { total: 3, on: 2, off: 1, unknown: 0 });
});

test('CCTV_ONAIR_CENSUS=0: every video camera is live, nothing is probed', async (t) => {
  const app = mount(t, { env: { CCTV_ONAIR_CENSUS: '0' } });
  const body = JSON.parse((await app.call('/sources?live=1')).body);
  assert.deepEqual(
    body.sources.map((s) => s.id),
    ['v-on', 'v-off', 'mj'],
  );
  assert.equal(body.live.enabled, false);
  assert.equal(app.probes.length, 0);
});

test('SPEC 22.13: /status tells the breaker and budget of each probed pack; /onair and the live summary name a paused pack', async (t) => {
  const app = mount(t, {
    probe: (url) => (url.includes('/on/') ? 'on' : 'off'),
  });
  await app.call('/sources?live=1');
  const status = JSON.parse((await app.call('/status')).body);
  assert.deepEqual(status.onAir.packs, {
    env: {
      paused: false,
      pausedUntil: null,
      pauseMs: 0,
      hostFailures: 0,
      requestsLastHour: 2,
    },
  });
  // Every existing field stays.
  for (const key of ['probes', 'requests', 'inFlight', 'waiting', 'priors'])
    assert.ok(key in status.onAir, key);
  // A host that stops answering: two failures in a row (the limit here)
  // pause the pack.
  const down = mount(t, {
    limits: { breakerFailures: 2 },
    probe: () => ({ verdict: null, failure: true }),
  });
  await down.call('/sources?live=1');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const snap = JSON.parse((await down.call('/onair')).body);
  assert.deepEqual(snap.paused, ['env']);
  const live = JSON.parse((await down.call('/sources?live=1')).body).live;
  assert.deepEqual(live.paused, ['env']);
  assert.equal(live.ready, true, 'paused cameras do not hold the list');
  const pack = JSON.parse((await down.call('/status')).body).onAir.packs.env;
  assert.equal(pack.paused, true);
  assert.equal(pack.hostFailures, 2);
  assert.equal(pack.pauseMs, 20 * 60 * 1000);
  assert.ok(pack.pausedUntil > Date.now() + 19 * 60 * 1000);
  assert.equal(pack.requestsLastHour, 2);
  assert.equal(down.probes.length, 2, 'nothing more while paused');
});

test('review finding 2: a catalog that changes during the wait: the live rows, the catalog facts and the counts agree', async (t) => {
  const { CCTV_SOURCE_CACHE_MS: TTL } =
    await import('../../server/providers/cctv/constants.js');
  const cam = (i) => ({
    id: `alpha-${i}`,
    name: `cam ${i}`,
    lat: 37 + i * 0.01,
    lon: -122,
    feedType: 'hls',
    url: `https://a.invalid/cam${i}/playlist.m3u8`,
  });
  let loads = 0;
  const alpha = {
    name: 'alpha',
    title: 'Pack alpha',
    envToken: 'ALPHA',
    flag: null,
    optIn: false,
    keyEnv: null,
    keyRequired: false,
    enabled: () => true,
    load: async () => {
      loads += 1;
      return loads === 1 ? [cam(0)] : [cam(0), cam(1), cam(2)];
    },
  };
  const realNow = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, 'now', () => realNow() + offset);
  const held = [];
  const app = mount(t, {
    env: { CCTV_SOURCES_JSON: undefined },
    livePacks: [alpha],
    waitMs: 4000,
    limits: { activePacks: ['alpha'] },
    probe: (url) => new Promise((resolve) => held.push({ url, resolve })),
  });
  const first = JSON.parse((await app.call('/sources')).body);
  assert.equal(first.sources.length, 1);
  offset += TTL + 1000; // the catalog's refresh is due
  const live = app.call('/sources?live=1'); // waits for alpha-0
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Another request during the wait gets (and hands the census) the new list.
  const other = JSON.parse((await app.call('/sources')).body);
  assert.equal(other.sources.length, 3);
  for (let i = 0; i < 5 && held.length; i++) {
    for (const probe of held.splice(0)) probe.resolve('on');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const body = JSON.parse((await live).body);
  assert.equal(body.live.total, 3);
  assert.equal(body.catalog.count, body.sources.length);
  assert.equal(body.sources.length, body.live.on, 'rows and counts agree');
  assert.deepEqual(
    body.sources.map((s) => s.id),
    ['alpha-0', 'alpha-1', 'alpha-2'],
  );
});

// ---- the relay: busy answer, MJPEG report and health row (real HTTP) ----

const PORT = 5754;
const SEG = Buffer.alloc(188, 0x47);

async function serve(t, cams, fetchImpl) {
  withEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify(cams),
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_FORCE_AUSTIN: '0',
    CCTV_ONAIR_CENSUS: undefined,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const native = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  let handler = null;
  let onClose = null;
  cctvProxy({
    livePacks: [],
    onAir: { probe: async () => null },
  }).configureServer({
    httpServer: {
      on(event, fn) {
        if (event === 'close') onClose = fn;
      },
    },
    middlewares: { use: (_r, fn) => (handler = fn) },
  });
  const server = http.createServer((req, res) => {
    req.url = req.url.replace(/^\/api\/cctv/, '');
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const open = [];
  t.after(async () => {
    for (const req of open) req.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await onClose?.();
    globalThis.fetch = native;
  });
  const get = (path) =>
    new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${PORT}/api/cctv${path}`,
        { agent: false },
        (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve({ res, body }));
          res.on('error', () => {});
          if (res.headers['content-type']?.startsWith('multipart'))
            resolve({ res, body: '' });
        },
      );
      req.on('error', reject);
      open.push(req);
    });
  return { get };
}

test('a relay capacity refusal answers 503 with X-CCTV-Video: busy and Retry-After: 5', async (t) => {
  const cams = [1, 2, 3].map((n) => ({
    id: `h-${n}`,
    name: `H ${n}`,
    lat: 1,
    lon: 1,
    feedType: 'hls',
    url: `https://one.invalid/${n}/chunklist.m3u8`,
  }));
  const app = await serve(t, cams, async (url) => {
    const href = String(url);
    if (href.endsWith('.ts')) return new Response(SEG, { status: 200 });
    return new Response(
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,\na.ts\n#EXTINF:2,\nb.ts\n',
      { status: 200 },
    );
  });
  const lease = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  const a = await app.get(`/media/h-1?lease=${lease(1)}`);
  const b = await app.get(`/media/h-2?lease=${lease(2)}`);
  assert.equal(a.res.statusCode, 200);
  assert.equal(b.res.statusCode, 200);
  const c = await app.get(`/media/h-3?lease=${lease(3)}`);
  assert.equal(c.res.statusCode, 503, 'two per operator');
  assert.equal(c.res.headers['x-cctv-video'], 'busy');
  assert.equal(c.res.headers['retry-after'], '5');
  // The census learned from the relay: the two sessions read on.
  const snap = JSON.parse((await app.get('/onair')).body);
  assert.equal(snap.cameras['h-1'], 'on');
  assert.equal(snap.cameras['h-2'], 'on');
});

test('a playing MJPEG relay reads on and its health row says Live stream connected, also after a still request', async (t) => {
  const cams = [
    {
      id: 'tw-1',
      name: 'TW 1',
      lat: 25,
      lon: 121,
      feedType: 'mjpeg',
      url: 'https://cams.upstream.invalid/1.mjpg',
      snapshotUrl: 'https://cams.upstream.invalid/1.jpg',
    },
    {
      id: 'tw-2',
      name: 'TW 2',
      lat: 25,
      lon: 121,
      feedType: 'mjpeg',
      url: 'https://cams.upstream.invalid/2.mjpg',
    },
  ];
  const app = await serve(t, cams, async (url) => {
    const href = String(url);
    if (href.endsWith('2.mjpg')) return new Response('', { status: 404 });
    if (href.endsWith('.jpg'))
      return new Response(
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]),
        { status: 200, headers: { 'content-type': 'image/jpeg' } },
      );
    const body = new ReadableStream({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.enqueue(
          new TextEncoder().encode(
            '--frame\r\nContent-Type: image/jpeg\r\n\r\nJPEGDATA\r\n',
          ),
        );
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'multipart/x-mixed-replace; boundary=frame' },
    });
  });
  const relay = await app.get('/media/tw-1?purpose=viewer');
  assert.equal(relay.res.statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const row = () =>
    app
      .get('/health')
      .then((r) => JSON.parse(r.body).cameras.find((c) => c.id === 'tw-1'));
  let health = await row();
  assert.equal(health.message, 'Live stream connected');
  assert.equal(health.sourceKind, 'live');
  await app.get('/frame/tw-1');
  health = await row();
  assert.equal(
    health.message,
    'Live stream connected',
    'a still does not overwrite it',
  );
  // The failed one reads off.
  const failed = await app.get('/media/tw-2?purpose=viewer');
  assert.equal(failed.res.statusCode, 404);
  const snap = JSON.parse((await app.get('/onair')).body);
  assert.equal(snap.cameras['tw-1'], 'on');
  assert.equal(snap.cameras['tw-2'], 'off');
});

// ---- SPEC 22.14: the real census and the real relay together, wired as
// server/providers/cctv.js wires them (the census's breaker is the relay's
// gate). Real HTTP on a free port and a real clock: the relay polls every
// 2 s and stops a camera after three failed polls, so six failing requests
// are two cameras of one host, three polls each. ----

const livePack = (name, cams) => ({
  name,
  title: `Pack ${name}`,
  envToken: name.toUpperCase(),
  flag: null,
  optIn: false,
  keyEnv: null,
  keyRequired: false,
  enabled: () => true,
  load: async () => cams,
});

const hlsCams = (pack, host, count) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${pack}-${i + 1}`,
    name: `${pack} ${i + 1}`,
    lat: 37 + i * 0.01,
    lon: -122,
    feedType: 'hls',
    url: `https://${host}/cam${i + 1}/playlist.m3u8`,
  }));

const jointLease = (n) =>
  `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hostDown = () => {
  throw new TypeError('fetch failed');
};

/** Poll `check` every 20 ms for at most `ms`. */
async function soon(check, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return true;
    await pause(20);
  }
  return check();
}

/**
 * The provider with `packs` (live packs; the census probes only caltrans,
 * its default) behind a real HTTP server. Every request the relay sends
 * upstream is answered by `answer(n, url, signal)`, n counting from 1; the
 * census's own probe is injected and only counted.
 */
async function serveJoint(t, { packs, answer }) {
  withEnv(t, {
    CCTV_SOURCES_JSON: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_FORCE_AUSTIN: '0',
    CCTV_ONAIR_CENSUS: undefined,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const href = String(url);
    requests.push(href);
    return answer(requests.length, href, init.signal);
  });
  const probes = [];
  let handler = null;
  let onClose = null;
  cctvProxy({
    livePacks: packs,
    bootstrapPatienceMs: 0,
    onAir: {
      probe: async (url) => {
        probes.push(url);
        return 'on';
      },
    },
  }).configureServer({
    httpServer: {
      on(event, fn) {
        if (event === 'close') onClose = fn;
      },
    },
    middlewares: { use: (_r, fn) => (handler = fn) },
  });
  const server = http.createServer((req, res) => {
    req.url = req.url.replace(/^\/api\/cctv/, '');
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const open = [];
  t.after(async () => {
    for (const req of open) req.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await onClose?.();
  });
  const get = (path) =>
    new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${port}/api/cctv${path}`,
        { agent: false },
        (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve({ res, body }));
          res.on('error', () => {});
        },
      );
      req.on('error', reject);
      open.push(req);
    });
  const json = async (path) => JSON.parse((await get(path)).body);
  return { get, json, requests, probes };
}

test('SPEC 22.14 joint: six failing relay requests for Caltrans cameras pause the pack; any Caltrans camera is then refused without a request, /status and the live list say so', async (t) => {
  const app = await serveJoint(t, {
    packs: [livePack('caltrans', hlsCams('caltrans', 'video.ca.invalid', 3))],
    answer: hostDown,
  });
  const [one, two] = await Promise.all([
    app.get(`/media/caltrans-1?lease=${jointLease(1)}`),
    app.get(`/media/caltrans-2?lease=${jointLease(2)}`),
  ]);
  assert.equal(one.res.statusCode, 503);
  assert.equal(two.res.statusCode, 503);
  assert.equal(app.requests.length, 6, 'three polls of each camera');
  let pack = (await app.json('/status')).onAir.packs.caltrans;
  assert.equal(pack.paused, true);
  assert.equal(pack.hostFailures, 6);
  assert.ok(pack.pausedUntil > Date.now() + 19 * 60 * 1000);
  // A camera never asked before is refused at once: no request to the host.
  const refused = await app.get(`/media/caltrans-3?lease=${jointLease(3)}`);
  assert.equal(refused.res.statusCode, 503);
  assert.equal(refused.res.headers['x-cctv-video'], 'unavailable');
  assert.ok(Number(refused.res.headers['retry-after']) > 0, 'a Retry-After');
  assert.equal(app.requests.length, 6, 'nothing sent to the paused host');
  // The live list leaves the pack's cameras out and names the pack.
  const live = await app.json('/sources?live=1');
  assert.deepEqual(live.live.paused, ['caltrans']);
  assert.deepEqual(
    live.sources.filter((s) => s.id.startsWith('caltrans-')),
    [],
  );
  pack = (await app.json('/status')).onAir.packs.caltrans;
  assert.equal(pack.paused, true);
  assert.equal(app.probes.length, 0, 'the census asks the paused host nothing');
  assert.equal(app.requests.length, 6);
});

test('SPEC 22.14 joint: relay failures of a pack the census does not probe (DelDOT) pause nothing and are not refused', async (t) => {
  const app = await serveJoint(t, {
    packs: [livePack('deldot', hlsCams('deldot', 'video.de.invalid', 3))],
    answer: hostDown,
  });
  await Promise.all([
    app.get(`/media/deldot-1?lease=${jointLease(1)}`),
    app.get(`/media/deldot-2?lease=${jointLease(2)}`),
  ]);
  assert.equal(app.requests.length, 6);
  const status = await app.json('/status');
  assert.equal('deldot' in status.onAir.packs, false, 'no breaker for it');
  // A third camera of the same host is asked, not refused.
  const third = app.get(`/media/deldot-3?lease=${jointLease(3)}`);
  third.catch(() => {});
  assert.ok(await soon(() => app.requests.length === 7), 'it is asked');
  assert.ok(app.requests[6].includes('/cam3/'));
  const live = await app.json('/sources?live=1');
  assert.deepEqual(live.live.paused, []);
  assert.ok(live.sources.some((s) => s.id === 'deldot-3'));
  assert.equal(app.probes.length, 0, 'the census probes only Caltrans');
});

test('SPEC 22.14 joint: a relay answer that is no failure ends the count: 5 failures, one answer, 5 failures pause nothing; the sixth failure in a row does', async (t) => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  const app = await serveJoint(t, {
    packs: [livePack('caltrans', hlsCams('caltrans', 'video.ca.invalid', 5))],
    answer: async (n, _url, signal) => {
      // The sixth: the host answers (that playlist is not there), after
      // the fifth has failed.
      if (n === 6) {
        await pause(150);
        return new Response('', { status: 404 });
      }
      // The twelfth waits until the test has looked, then fails.
      if (n === 12)
        await Promise.race([
          held,
          new Promise((resolve) =>
            signal?.addEventListener('abort', resolve, { once: true }),
          ),
        ]);
      return hostDown();
    },
  });
  await Promise.all([
    app.get(`/media/caltrans-1?lease=${jointLease(1)}`),
    app.get(`/media/caltrans-2?lease=${jointLease(2)}`),
  ]);
  assert.equal(app.requests.length, 6);
  let pack = (await app.json('/status')).onAir.packs.caltrans;
  assert.equal(pack.paused, false);
  assert.equal(pack.hostFailures, 0, 'the answer ended the count');
  const later = Promise.all([
    app.get(`/media/caltrans-3?lease=${jointLease(3)}`),
    app.get(`/media/caltrans-4?lease=${jointLease(4)}`),
  ]);
  assert.ok(await soon(() => app.requests.length === 12));
  await pause(50); // the eleventh's failure lands
  pack = (await app.json('/status')).onAir.packs.caltrans;
  assert.equal(pack.paused, false, 'five failures after the answer');
  assert.equal(pack.hostFailures, 5);
  release(); // the twelfth fails: six in a row
  await later;
  pack = (await app.json('/status')).onAir.packs.caltrans;
  assert.equal(pack.paused, true);
  assert.equal(pack.hostFailures, 6);
  const refused = await app.get(`/media/caltrans-5?lease=${jointLease(5)}`);
  assert.equal(refused.res.headers['x-cctv-video'], 'unavailable');
  assert.equal(app.requests.length, 12);
});

test('the dev server waits for the census at close: closeBundle resolves after its last save and the lock is gone; the server close shares it; a build that never served touches nothing', async (t) => {
  withEnv(t, {
    CCTV_SOURCES_JSON: JSON.stringify(CAMS),
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_FORCE_AUSTIN: '0',
    CCTV_ONAIR_CENSUS: undefined,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  const memory = () => {
    const files = new Map();
    const calls = [];
    const missing = () =>
      Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return {
      files,
      calls,
      readFile: async (file) => {
        calls.push(['readFile', file]);
        if (!files.has(file)) throw missing();
        return files.get(file);
      },
      writeFile: async (file, data, options) => {
        calls.push(['writeFile', file]);
        if (options?.flag === 'wx' && files.has(file))
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        files.set(file, String(data));
      },
      rename: async (from, to) => {
        calls.push(['rename', to]);
        files.set(to, files.get(from));
        files.delete(from);
      },
      mkdir: async () => {},
      rm: async (file) => {
        calls.push(['rm', file]);
        files.delete(file);
      },
    };
  };
  const options = (fs) => ({
    onAir: {
      dir: '/cache',
      fs,
      pidAlive: () => true,
      waitMs: 2000,
      limits: { activePacks: ['env'], launchGapMs: 0 },
      probe: async (url) => (url.includes('/on/') ? 'on' : 'off'),
    },
  });
  const mem = memory();
  const plugin = cctvProxy(options(mem));
  let onClose = null;
  let handler = null;
  plugin.configureServer({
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
  const { res, done } = recordingResponse();
  await handler({ url: '/sources?live=1', method: 'GET' }, res);
  await done;
  const lockFile = '/cache/on-air.lock';
  const saved = '/cache/on-air.json';
  assert.equal(mem.files.has(lockFile), true, 'held while demanded');
  assert.equal(mem.files.has(saved), false, 'nothing saved yet');
  // Vite's dev close (also on SIGTERM, before its process.exit) awaits each
  // plugin's closeBundle.
  const closing = plugin.closeBundle();
  assert.ok(closing instanceof Promise);
  await closing;
  assert.equal(mem.files.has(lockFile), false, 'the lock is gone');
  assert.equal(mem.files.has(saved), true, 'the last save is written');
  assert.equal(JSON.parse(mem.files.get(saved)).cameras['v-on'].state, 'on');
  // The server's own close event (and Vite's second environment) after it
  // is the same shutdown: nothing more is written.
  const after = mem.calls.length;
  await Promise.all([onClose(), plugin.closeBundle()]);
  assert.equal(mem.calls.length, after);
  // A build (no dev server): closeBundle starts no shutdown, writes nothing.
  const built = memory();
  const buildPlugin = cctvProxy(options(built));
  await buildPlugin.closeBundle();
  assert.deepEqual(
    built.calls.filter(([name]) => name !== 'readFile'),
    [],
  );
});
