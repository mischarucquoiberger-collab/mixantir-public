// /api/cctv/health has rows only for cameras of the catalog: a picture or
// media request for any other id still gets its answer, but writes no row,
// so no caller can fill the table with made-up ids. A camera that had a row
// and then left the catalog keeps its row up to date.
//
// Run with: node --import=./build/registerVue.js --test src/data/cctvHealthIds.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cctvProxy } from '../../server/providers/cctv.js';
import { CCTV_SOURCE_CACHE_MS } from '../../server/providers/cctv/constants.js';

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
const VIDEO = {
  id: 'video-a',
  name: 'Video fixture',
  lat: 30.27,
  lon: -97.74,
  feedType: 'video',
  url: 'https://cams.upstream.invalid/live.mp4',
};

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

/** Every upstream request fails (503) unless `answer` gives a Response for it. */
function mount(t, env = {}, answer = () => null) {
  withEnv(t, {
    WSDOT_API_KEY: undefined,
    OHGO_API_KEY: undefined,
    ONTARIO_511_API_KEY: undefined,
    TFL_APP_KEY: undefined,
    OTTAWA_CAMERA_CERTIFICATE: undefined,
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: JSON.stringify([STILL, VIDEO]),
    CCTV_FORCE_AUSTIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
    ...env,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(String(url));
    return answer(String(url)) ?? new Response('down', { status: 503 });
  });
  let handler = null;
  cctvProxy().configureServer({
    middlewares: {
      use(_route, fn) {
        handler = fn;
      },
    },
  });
  const call = async (url) => {
    let finished;
    const done = new Promise((resolve) => {
      finished = resolve;
    });
    const res = {
      writeHead(status, headers) {
        res.status = status;
        res.headers = headers;
      },
      end(body) {
        res.body = body;
        finished();
      },
      on() {},
      once() {},
    };
    await handler({ url, method: 'GET', headers: {}, on() {} }, res);
    await done;
    return res;
  };
  const rows = async () => JSON.parse((await call('/health')).body).cameras;
  const listed = async () =>
    JSON.parse((await call('/sources')).body).sources.map((row) => row.id);
  return { call, rows, listed, requests };
}

test('a picture request for an unknown id gets its card and writes no health row', async (t) => {
  const app = mount(t);
  const long = 'x'.repeat(16_000);
  for (const id of [
    'nope',
    long,
    'still-a-not',
    encodeURIComponent('ünknown'),
  ]) {
    const res = await app.call(`/frame/${id}?lastGood=1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers['X-CCTV-Source'], 'synthetic');
    assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  }
  // Query values for the card text and position never make an id known.
  await app.call('/frame/made-up?lat=30.2&lon=-97.7&label=Fake');
  assert.deepEqual(await app.rows(), []);
});

test('a media request for an unknown id writes no health row', async (t) => {
  const app = mount(t);
  const res = await app.call('/media/made-up-video');
  assert.equal(res.status, 404);
  assert.deepEqual(await app.rows(), []);
});

test('the catalog cameras still get their rows', async (t) => {
  const app = mount(t);
  await app.call(`/frame/${STILL.id}`);
  await app.call(`/frame/nope`);
  const rows = await app.rows();
  assert.deepEqual(
    rows.map((row) => row.id),
    [STILL.id],
  );
  assert.equal(rows[0].status, 'degraded');
  assert.equal(rows[0].message, 'Upstream unavailable');
});

test('a camera that leaves the catalog keeps its row, and the row turns offline', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const OTHER = {
    ...STILL,
    id: 'still-b',
    name: 'Second St',
    url: 'https://cams.upstream.invalid/b.jpg',
  };
  const app = mount(
    t,
    { CCTV_SOURCES_JSON: JSON.stringify([STILL, OTHER]) },
    (url) =>
      url.startsWith('https://cams.upstream.invalid/')
        ? new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), {
            headers: { 'content-type': 'image/jpeg' },
          })
        : null,
  );
  const live = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(live.headers['X-CCTV-Frame-State'], 'live');
  const before = (await app.rows()).find((row) => row.id === STILL.id);
  assert.equal(before.state, 'live');
  assert.equal(before.status, 'ok');

  // The operator drops the camera; the next catalog refresh no longer lists it.
  process.env.CCTV_SOURCES_JSON = JSON.stringify([OTHER]);
  now += CCTV_SOURCE_CACHE_MS + 1;
  for (let i = 0; i < 200 && (await app.listed()).includes(STILL.id); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(await app.listed(), [OTHER.id]);

  // The page still lists it and asks for its picture: the card, and the row says so.
  const gone = await app.call(`/frame/${STILL.id}?lastGood=1`);
  assert.equal(gone.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(gone.headers['X-CCTV-Frame-State'], 'offline');
  const after = (await app.rows()).find((row) => row.id === STILL.id);
  assert.equal(after.state, 'offline');
  assert.equal(after.status, 'degraded');
  assert.equal(after.sourceKind, 'synthetic');
  assert.equal(after.message, 'No source configured');
  assert.equal(after.frameAgeMs, undefined);

  // An id that was never in the catalog still gets no row.
  await app.call('/frame/never-listed?lastGood=1');
  assert.deepEqual((await app.rows()).map((row) => row.id).sort(), [STILL.id]);
});
