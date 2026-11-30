// Contract C3 at the route: /api/cctv/frame/:id says how old the picture
// itself is (X-CCTV-Picture-Age-Ms, X-CCTV-Picture-Age-Source), the
// camera's rhythm (X-CCTV-Period-Ms) and when the next picture is due
// (X-CCTV-Next-Due-Ms), both only once the camera itself taught the period;
// /api/cctv/health gives pictureAgeMs, pictureAgeSource and periodMs. The
// existing frame headers stay as they are.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cctvProxy } from '../../server/providers/cctv.js';
import { readPictureHeaders } from '../layers/cctv/source.js';
import { presentCctvFeed } from '../ui/cctvFrames.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const JPEG_2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x20, 0xff, 0xd9]);
const START = Date.UTC(2026, 10, 29, 8, 7, 33);

const CALTRANS = {
  id: 'caltrans-d4-spencer',
  name: 'Spencer Avenue',
  city: 'Sausalito',
  provider: 'Caltrans',
  lat: 37.85,
  lon: -122.49,
  feedType: 'image',
  sourceKind: 'caltrans-open-data',
  url: 'https://cams.upstream.invalid/spencer.jpg',
};
const PLAIN = {
  ...CALTRANS,
  id: 'plain-still',
  sourceKind: 'configured',
  url: 'https://cams.upstream.invalid/plain.jpg',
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

function fakeClock(t) {
  const clock = { t: START };
  clock.at = (offset) => {
    clock.t = START + offset;
  };
  t.mock.method(Date, 'now', () => clock.t);
  return clock;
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

/** Mount the real provider on a fixture catalog; `answer(url, init)` is the operator. */
function mount(t, answer) {
  withEnv(t, {
    WSDOT_API_KEY: undefined,
    OHGO_API_KEY: undefined,
    ONTARIO_511_API_KEY: undefined,
    TFL_APP_KEY: undefined,
    OTTAWA_CAMERA_CERTIFICATE: undefined,
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: JSON.stringify([CALTRANS, PLAIN]),
    CCTV_FORCE_AUSTIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const href = String(url);
    if (!href.startsWith('https://cams.upstream.invalid/'))
      return new Response('down', { status: 503 });
    requests.push({ href, headers: init.headers || {} });
    return answer(href, init);
  });
  let handler = null;
  let onClose = null;
  cctvProxy({}).configureServer({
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
  t.after(() => onClose?.());
  const call = async (url) => {
    const { res, done } = recordingResponse();
    await handler({ url, method: 'GET' }, res);
    await done;
    return res;
  };
  const health = async (id) =>
    JSON.parse((await call('/health')).body).cameras.find(
      (row) => row.id === id,
    );
  return { call, health, requests };
}

const httpDate = (ms) => new Date(ms).toUTCString();

test('a Caltrans still says its picture is 326 s old and no period it has not learned', async (t) => {
  const clock = fakeClock(t);
  const app = mount(t, (_url, init) => {
    if (init.headers?.['If-None-Match'] === '"6b0bdbff-5378"')
      return new Response(null, {
        status: 304,
        headers: { date: httpDate(clock.t) },
      });
    return new Response(JPEG, {
      headers: {
        'content-type': 'image/jpeg',
        'last-modified': httpDate(START - 326_000),
        etag: '"6b0bdbff-5378"',
        date: httpDate(clock.t),
      },
    });
  });
  const res = await app.call(`/frame/${CALTRANS.id}?lastGood=1`);
  assert.equal(res.status, 200);
  // The existing headers, exactly as before.
  assert.equal(res.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(res.headers['X-CCTV-Frame-Age-Ms'], '0');
  // Contract C3.
  assert.equal(res.headers['X-CCTV-Picture-Age-Ms'], '326000');
  assert.equal(res.headers['X-CCTV-Picture-Age-Source'], 'last-modified');
  // One picture teaches no period: none is stated (the lead's rule).
  for (const name of ['X-CCTV-Period-Ms', 'X-CCTV-Next-Due-Ms'])
    assert.equal(Object.hasOwn(res.headers, name), false, name);
  const row = await app.health(CALTRANS.id);
  assert.equal(row.frameAgeMs, 0);
  assert.equal(row.pictureAgeMs, 326_000);
  assert.equal(row.pictureAgeSource, 'last-modified');
  assert.equal(Object.hasOwn(row, 'periodMs'), false);

  // 5 s later (never sooner, as this morning) the overdue picture is asked
  // about conditionally: a 304.
  clock.at(5000);
  const again = await app.call(`/frame/${CALTRANS.id}?lastGood=1`);
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].headers['If-None-Match'], '"6b0bdbff-5378"');
  assert.equal(
    app.requests[1].headers['If-Modified-Since'],
    httpDate(START - 326_000),
  );
  assert.equal(again.headers['X-CCTV-Frame-State'], 'live');
  assert.deepEqual(again.body, JPEG);
  assert.equal(again.headers['X-CCTV-Picture-Age-Ms'], '331000');
  assert.equal((await app.health(CALTRANS.id)).failures, 0);
});

/** The page's words for a frame answer (source.js, then the panel). */
function pageWords(res, now) {
  const picture = readPictureHeaders(new Headers(res.headers), now);
  return presentCctvFeed(
    {
      id: CALTRANS.id,
      sourceKind: 'snapshot',
      sourceStatus: 'ok',
      feedType: 'image',
      frameState: 'live',
      frameAt: now,
      ...picture,
    },
    true,
    {
      loading: false,
      error: false,
      hasFrame: true,
      slow: false,
      loadedAt: now,
      shownAt: now,
    },
    now,
  );
}

test('a Caltrans still that renews 122 s apart says every 2 min once learned, never a table figure', async (t) => {
  // ca-d7-x1100, measured 2026-11-29: a new picture about 122 s after the
  // previous one, while Caltrans lists 5 minutes. Before anything is learned
  // the answer states no period and the page says the age alone; once two
  // operator-dated pictures were seen without a pause it says 2 min.
  const clock = fakeClock(t);
  let picture = { body: JPEG, at: START - 20_000 };
  const app = mount(
    t,
    () =>
      new Response(picture.body, {
        headers: {
          'content-type': 'image/jpeg',
          'last-modified': httpDate(picture.at),
          date: httpDate(clock.t),
        },
      }),
  );
  const first = await app.call(`/frame/${CALTRANS.id}?lastGood=1`);
  for (const name of ['X-CCTV-Period-Ms', 'X-CCTV-Next-Due-Ms'])
    assert.equal(Object.hasOwn(first.headers, name), false, name);
  assert.equal(Object.hasOwn(await app.health(CALTRANS.id), 'periodMs'), false);
  const before = pageWords(first, START);
  assert.equal(before.label, 'SNAPSHOT · 20 s ago');
  assert.equal(before.note, '');
  // Asked every 10 s (no pause); the operator renews 122 s after the first.
  let last = first;
  for (let s = 10; s <= 110; s += 10) {
    clock.at(s * 1000);
    if (s === 110) picture = { body: JPEG_2, at: START + 102_000 };
    last = await app.call(`/frame/${CALTRANS.id}?lastGood=1`);
    if (s < 110)
      assert.equal(
        Object.hasOwn(last.headers, 'X-CCTV-Period-Ms'),
        false,
        `at ${s} s`,
      );
  }
  // Nothing learned before: the operator was asked every time.
  assert.equal(app.requests.length, 12);
  assert.deepEqual(last.body, JPEG_2);
  assert.equal(last.headers['X-CCTV-Period-Ms'], '122000');
  assert.equal(
    last.headers['X-CCTV-Next-Due-Ms'],
    String(102_000 + 122_000 - 110_000),
  );
  assert.equal((await app.health(CALTRANS.id)).periodMs, 122_000);
  const after = pageWords(last, START + 110_000);
  assert.equal(after.label, 'SNAPSHOT · 8 s ago');
  assert.equal(after.note, 'NEW PICTURE EVERY 2 MIN');
  // A plain request still asks, as today.
  await app.call(`/frame/${CALTRANS.id}`);
  assert.equal(app.requests.length, 13);
});

test('a still with no age to tell says unknown and leaves the numbers out', async (t) => {
  fakeClock(t);
  const app = mount(
    t,
    () => new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
  );
  const res = await app.call(`/frame/${PLAIN.id}`);
  assert.equal(res.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(res.headers['X-CCTV-Picture-Age-Source'], 'unknown');
  for (const name of [
    'X-CCTV-Picture-Age-Ms',
    'X-CCTV-Period-Ms',
    'X-CCTV-Next-Due-Ms',
  ])
    assert.equal(Object.hasOwn(res.headers, name), false, name);
  const row = await app.health(PLAIN.id);
  assert.equal(row.pictureAgeSource, 'unknown');
  assert.equal(Object.hasOwn(row, 'pictureAgeMs'), false);
  assert.equal(Object.hasOwn(row, 'periodMs'), false);
});

test('a changed picture without Last-Modified is aged from the fetch that saw it', async (t) => {
  const clock = fakeClock(t);
  let body = JPEG;
  const app = mount(
    t,
    () => new Response(body, { headers: { 'content-type': 'image/jpeg' } }),
  );
  await app.call(`/frame/${PLAIN.id}`);
  body = JPEG_2;
  clock.at(10_000);
  await app.call(`/frame/${PLAIN.id}`);
  clock.at(14_000);
  const res = await app.call(`/frame/${PLAIN.id}`);
  assert.equal(res.headers['X-CCTV-Picture-Age-Source'], 'hash');
  assert.equal(res.headers['X-CCTV-Picture-Age-Ms'], '4000');
  assert.equal((await app.health(PLAIN.id)).pictureAgeMs, 4000);
});

test('without Last-Modified: look, pause, look again: the age is unknown', async (t) => {
  const clock = fakeClock(t);
  let body = JPEG;
  const app = mount(
    t,
    () => new Response(body, { headers: { 'content-type': 'image/jpeg' } }),
  );
  await app.call(`/frame/${PLAIN.id}?lastGood=1`);
  clock.at(10_000);
  await app.call(`/frame/${PLAIN.id}?lastGood=1`);
  // Ten minutes away; the picture changed at some time in between.
  body = JPEG_2;
  clock.at(610_000);
  const back = await app.call(`/frame/${PLAIN.id}?lastGood=1`);
  assert.deepEqual(back.body, JPEG_2);
  assert.equal(back.headers['X-CCTV-Picture-Age-Source'], 'unknown');
  for (const name of [
    'X-CCTV-Picture-Age-Ms',
    'X-CCTV-Period-Ms',
    'X-CCTV-Next-Due-Ms',
  ])
    assert.equal(Object.hasOwn(back.headers, name), false, name);
  const row = await app.health(PLAIN.id);
  assert.equal(row.pictureAgeSource, 'unknown');
  assert.equal(Object.hasOwn(row, 'pictureAgeMs'), false);
});

test('an answer that is no picture clears the picture facts from health', async (t) => {
  const clock = fakeClock(t);
  let up = true;
  const app = mount(t, () =>
    up
      ? new Response(JPEG, {
          headers: {
            'content-type': 'image/jpeg',
            'last-modified': httpDate(START - 1000),
            date: httpDate(clock.t),
          },
        })
      : new Response('down', { status: 503 }),
  );
  await app.call(`/frame/${PLAIN.id}`);
  assert.equal((await app.health(PLAIN.id)).pictureAgeSource, 'last-modified');
  up = false;
  clock.at(1000);
  const res = await app.call(`/frame/${PLAIN.id}`);
  assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(Object.hasOwn(res.headers, 'X-CCTV-Picture-Age-Source'), false);
  const row = await app.health(PLAIN.id);
  assert.equal(Object.hasOwn(row, 'pictureAgeMs'), false);
  assert.equal(Object.hasOwn(row, 'pictureAgeSource'), false);
});
