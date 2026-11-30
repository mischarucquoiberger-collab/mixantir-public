// A still's own age (contract C3) and conditional requests, below the
// route: the upstream fetch keeps Last-Modified, ETag and the operator's
// Date header (media.js), TxDOT's timestampFormatted is read as US Central
// time, and the frame broker (frameBroker.js) turns them into the picture's
// time, its source, the camera's period and when the next picture is due.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchCctvImageFromUpstream,
  fetchTxdotSnapshot,
  fetchWithinHost,
  parseUsCentralTimestamp,
} from '../../server/providers/cctv/media.js';
import { createFrameBroker } from '../../server/providers/cctv/frameBroker.js';
import { CCTV_FRAME_FRESH_MS } from '../../server/providers/cctv/constants.js';

const URL_A = 'https://cams.upstream.invalid/a.jpg';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const JPEG_2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x20, 0xff, 0xd9]);
const T0 = Date.UTC(2026, 10, 29, 8, 7, 33);

const httpDate = (ms) => new Date(ms).toUTCString();

// ---------------------------------------------------------------- media.js

test('a 200 keeps Last-Modified, ETag and the operator Date header', async () => {
  const outcomes = [];
  const image = await fetchCctvImageFromUpstream(URL_A, {
    fetchImpl: async () =>
      new Response(JPEG, {
        headers: {
          'content-type': 'image/jpeg',
          'last-modified': 'Sun, 29 Nov 2026 08:02:07 GMT',
          etag: '"6b0bdbff-5378"',
          date: 'Sun, 29 Nov 2026 08:07:33 GMT',
        },
      }),
    onOutcome: (o) => outcomes.push(o),
  });
  assert.equal(image.ok, true);
  assert.deepEqual(image.body, JPEG);
  assert.equal(image.lastModified, 'Sun, 29 Nov 2026 08:02:07 GMT');
  assert.equal(image.etag, '"6b0bdbff-5378"');
  assert.equal(image.date, 'Sun, 29 Nov 2026 08:07:33 GMT');
  assert.deepEqual(outcomes, [{ ok: true }]);
});

test('a conditional fetch sends If-None-Match and If-Modified-Since; a 304 is unchanged, not a failure', async () => {
  const seen = [];
  const outcomes = [];
  const image = await fetchCctvImageFromUpstream(URL_A, {
    fetchImpl: async (_url, init) => {
      seen.push(init.headers);
      return new Response(null, {
        status: 304,
        headers: { date: 'Sun, 29 Nov 2026 08:08:00 GMT', etag: '"e1"' },
      });
    },
    conditional: {
      etag: '"e1"',
      lastModified: 'Sun, 29 Nov 2026 08:02:07 GMT',
    },
    onOutcome: (o) => outcomes.push(o),
  });
  assert.equal(seen[0]['If-None-Match'], '"e1"');
  assert.equal(seen[0]['If-Modified-Since'], 'Sun, 29 Nov 2026 08:02:07 GMT');
  assert.ok(seen[0]['User-Agent']);
  assert.equal(image.ok, true);
  assert.equal(image.notModified, true);
  assert.equal(image.body, undefined);
  assert.equal(image.date, 'Sun, 29 Nov 2026 08:08:00 GMT');
  assert.deepEqual(outcomes, [{ ok: true }]);
});

test('a conditional fetch with only one validator sends only that header', async () => {
  const seen = [];
  await fetchCctvImageFromUpstream(URL_A, {
    fetchImpl: async (_url, init) => {
      seen.push(init.headers);
      return new Response(null, { status: 304 });
    },
    conditional: { lastModified: 'Sun, 29 Nov 2026 08:02:07 GMT' },
  });
  assert.equal(Object.hasOwn(seen[0], 'If-None-Match'), false);
  assert.equal(seen[0]['If-Modified-Since'], 'Sun, 29 Nov 2026 08:02:07 GMT');
});

test('a 304 to a request that was not conditional is an http failure', async () => {
  const outcomes = [];
  const image = await fetchCctvImageFromUpstream(URL_A, {
    fetchImpl: async (_url, init) => {
      assert.equal(Object.hasOwn(init.headers, 'If-None-Match'), false);
      assert.equal(Object.hasOwn(init.headers, 'If-Modified-Since'), false);
      return new Response(null, { status: 304 });
    },
    onOutcome: (o) => outcomes.push(o),
  });
  assert.equal(image, null);
  assert.deepEqual(outcomes, [{ ok: false, reason: 'http', status: 304 }]);
});

test('fetchWithinHost returns a 304 (a 3xx without Location) as the final answer', async () => {
  let calls = 0;
  const res = await fetchWithinHost(URL_A, {}, async () => {
    calls += 1;
    return new Response(null, { status: 304 });
  });
  assert.equal(calls, 1);
  assert.equal(res.status, 304);
});

test('fetchWithinHost still refuses any other 3xx without Location', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const res = await fetchWithinHost(
      URL_A,
      {},
      async () => new Response(null, { status }),
    );
    assert.equal(res, null, `status ${status}`);
  }
});

test('TxDOT timestampFormatted is US Central time with minute precision', () => {
  // Winter, CST (UTC-6): the lead's sample at 08:07:23 UTC.
  assert.equal(
    parseUsCentralTimestamp('11/29/2026 2:06 AM'),
    Date.UTC(2026, 10, 29, 8, 6),
  );
  // Summer, CDT (UTC-5).
  assert.equal(
    parseUsCentralTimestamp('7/1/2026 2:06 PM'),
    Date.UTC(2026, 6, 1, 19, 6),
  );
  assert.equal(
    parseUsCentralTimestamp('7/1/2026 12:00 AM'),
    Date.UTC(2026, 6, 1, 5, 0),
  );
  assert.equal(
    parseUsCentralTimestamp('7/1/2026 12:30 PM'),
    Date.UTC(2026, 6, 1, 17, 30),
  );
  for (const bad of [
    '',
    'yesterday',
    '13/40/2026 2:06 AM',
    '7/1/2026 13:06 PM',
    null,
    42,
  ]) {
    assert.equal(parseUsCentralTimestamp(bad), undefined, String(bad));
  }
});

test('a TxDOT snapshot carries its feed time and the operator Date header', async () => {
  const snippet = JPEG.toString('base64');
  const image = await fetchTxdotSnapshot(
    'https://its.txdot.gov/its/DistrictIts/GetCctvSnapshotByIcdId?icdId=1',
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            icd_Id: '1',
            snippet,
            timestampFormatted: '11/29/2026 2:06 AM',
          }),
          {
            headers: {
              'content-type': 'application/json',
              date: 'Sun, 29 Nov 2026 08:07:23 GMT',
            },
          },
        ),
    },
  );
  assert.equal(image.ok, true);
  assert.equal(image.feedAt, Date.UTC(2026, 10, 29, 8, 6));
  assert.equal(image.date, 'Sun, 29 Nov 2026 08:07:23 GMT');
});

// --------------------------------------------------------- frameBroker.js

function fakeClock(start = T0) {
  const clock = { t: start };
  clock.now = () => clock.t;
  clock.at = (offset) => {
    clock.t = start + offset;
  };
  return clock;
}

/**
 * An operator double. `picture` is what it serves now; it answers 304 when
 * the request carries the held validators. Every call is recorded.
 */
function operator(
  clock,
  { lastModified = true, etag = true, notModified = true } = {},
) {
  const op = {
    calls: [],
    picture: { body: JPEG, at: T0 - 326_000, tag: '"p1"' },
  };
  op.fetchFrame = async (report, conditional) => {
    op.calls.push({ at: clock.t, conditional: conditional ?? null });
    const p = op.picture;
    const lm = lastModified ? httpDate(p.at) : undefined;
    const tag = etag ? p.tag : undefined;
    if (
      notModified &&
      conditional &&
      ((conditional.etag && conditional.etag === tag) ||
        (!conditional.etag && conditional.lastModified === lm))
    ) {
      report({ ok: true });
      return { ok: true, notModified: true, date: httpDate(clock.t) };
    }
    report({ ok: true });
    return {
      ok: true,
      body: Buffer.from(p.body),
      contentType: 'image/jpeg',
      date: httpDate(clock.t),
      ...(lm ? { lastModified: lm } : {}),
      ...(tag ? { etag: tag } : {}),
    };
  };
  return op;
}

const wait = () => ({ promise: new Promise(() => {}), cancel() {} });

test('Last-Modified 326 s before the operator Date gives a picture 326 s old', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  const broker = createFrameBroker({ now: clock.now, wait });
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(r.ok, true);
  assert.equal(r.state, 'live'); // the frame state rules are unchanged
  assert.equal(r.ageMs, 0); // X-CCTV-Frame-Age-Ms keeps its meaning
  assert.equal(r.pictureAgeSource, 'last-modified');
  assert.equal(r.pictureAgeMs, 326_000);
  assert.equal(r.pictureAt, T0 - 326_000);
  // One picture: no period, no due time.
  assert.equal(r.periodMs, undefined);
  assert.equal(r.nextDueMs, undefined);
});

test('the picture time does not depend on the operator clock', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, wait });
  // The operator's clock runs 2 h fast: Date and Last-Modified both carry it.
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: async (report) => {
      report({ ok: true });
      return {
        ok: true,
        body: JPEG,
        contentType: 'image/jpeg',
        date: httpDate(T0 + 7_200_000),
        lastModified: httpDate(T0 + 7_200_000 - 40_000),
      };
    },
  });
  assert.equal(r.pictureAgeMs, 40_000);
  assert.equal(r.pictureAgeSource, 'last-modified');
});

test('a Last-Modified more than a day old, or one without a Date header, is not the picture time', async () => {
  for (const extra of [
    { date: httpDate(T0), lastModified: httpDate(T0 - 86_400_001) },
    { lastModified: httpDate(T0 - 1000) },
    { date: 'garbage', lastModified: httpDate(T0 - 1000) },
  ]) {
    const clock = fakeClock();
    const broker = createFrameBroker({ now: clock.now, wait });
    const r = await broker.request({
      cameraId: 'c',
      url: URL_A,
      fetchFrame: async (report) => {
        report({ ok: true });
        return { ok: true, body: JPEG, contentType: 'image/jpeg', ...extra };
      },
    });
    assert.equal(r.pictureAgeSource, 'unknown');
    assert.equal(r.pictureAgeMs, undefined);
    assert.equal(r.pictureAt, undefined);
  }
});

test('a Last-Modified after the Date header is a picture 0 s old', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, wait });
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: async (report) => {
      report({ ok: true });
      return {
        ok: true,
        body: JPEG,
        contentType: 'image/jpeg',
        date: httpDate(T0),
        lastModified: httpDate(T0 + 3000),
      };
    },
  });
  assert.equal(r.pictureAgeMs, 0);
});

test('a feed time is measured against the operator Date header (source feed)', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, wait });
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: async (report) => {
      report({ ok: true });
      return {
        ok: true,
        body: JPEG,
        contentType: 'image/jpeg',
        date: httpDate(T0 + 5000),
        feedAt: T0 + 5000 - 83_000,
      };
    },
  });
  assert.equal(r.pictureAgeSource, 'feed');
  assert.equal(r.pictureAgeMs, 83_000);
});

test('without Last-Modified the age is unknown at first sight, then counts from the fetch that saw a new hash', async () => {
  const clock = fakeClock();
  const op = operator(clock, { lastModified: false, etag: false });
  const broker = createFrameBroker({ now: clock.now, wait });
  const first = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(first.pictureAgeSource, 'unknown');
  clock.at(10_000);
  const same = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(same.pictureAgeSource, 'unknown');
  op.picture = { body: JPEG_2, at: 0, tag: '"p2"' };
  clock.at(20_000);
  const changed = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(changed.pictureAgeSource, 'hash');
  assert.equal(changed.pictureAt, T0 + 20_000);
  assert.equal(changed.pictureAgeMs, 0);
  clock.at(30_000);
  const later = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(later.pictureAgeSource, 'hash');
  assert.equal(later.pictureAgeMs, 10_000);
  // No conditional request without validators.
  assert.ok(op.calls.every((c) => c.conditional === null));
});

test('the next request is conditional while the picture is held; a 304 keeps it and is no failure', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  const attempts = [];
  const broker = createFrameBroker({
    now: clock.now,
    wait,
    onAttempt: (a) => attempts.push(a),
  });
  await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(op.calls[0].conditional, null);
  clock.at(1000);
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.deepEqual(op.calls[1].conditional, {
    etag: '"p1"',
    lastModified: httpDate(T0 - 326_000),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body, JPEG);
  assert.equal(r.state, 'live');
  assert.equal(r.ageMs, 0);
  assert.equal(r.pictureAgeMs, 327_000);
  assert.equal(r.pictureAgeSource, 'last-modified');
  assert.equal(broker.peek('c').failures, 0);
  assert.equal(attempts.at(-1).ok, true);
  assert.equal(attempts.at(-1).failures, 0);
});

test('a 200 with the same picture counts as unchanged and keeps its time', async () => {
  const clock = fakeClock();
  const op = operator(clock, { notModified: false });
  const broker = createFrameBroker({ now: clock.now, wait });
  await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  clock.at(10_000);
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(r.pictureAt, T0 - 326_000);
  assert.equal(broker.picture('c').pictureAt, T0 - 326_000);
});

test('no conditional request when the picture is not held', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  // A frame larger than the per-entry cap is served, not kept.
  const broker = createFrameBroker({ now: clock.now, wait, maxEntryBytes: 2 });
  await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  clock.at(1000);
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  assert.equal(op.calls[1].conditional, null);
  assert.deepEqual(r.body, JPEG);
});

test('an unasked 304 is a failure, never an empty picture', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, wait });
  const r = await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: async (report) => {
      report({ ok: true });
      return { ok: true, notModified: true };
    },
  });
  assert.equal(r.ok, false);
  assert.equal(broker.peek('c').failures, 1);
});

test('a Caltrans still is asked in the plain way until its period is learned, then not before its due time', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  op.picture = { body: JPEG, at: T0 - 10_000, tag: '"p1"' };
  const broker = createFrameBroker({ now: clock.now, wait });
  const ask = (lastGood = true) =>
    broker.request({
      cameraId: 'c',
      url: URL_A,
      acceptLastGood: lastGood,
      fetchFrame: op.fetchFrame,
    });
  const first = await ask();
  // Nothing learned yet: no period and no due time are stated.
  assert.equal(first.periodMs, undefined);
  assert.equal(first.nextDueMs, undefined);
  // Every 10 s: the operator is asked (conditionally), as this morning.
  for (let s = 10; s <= 290; s += 10) {
    clock.at(s * 1000);
    if (s === 290) op.picture = { body: JPEG_2, at: T0 + 290_000, tag: '"p2"' };
    const r = await ask();
    assert.notEqual(r.reason, 'not-due', `at ${s} s`);
  }
  assert.equal(op.calls.length, 30);
  assert.notEqual(op.calls[1].conditional, null);
  // Two operator-dated pictures seen without a pause: 300 s learned.
  const learned = await (async () => {
    clock.at(295_000);
    return ask();
  })();
  assert.equal(learned.periodMs, 300_000);
  // From now on the held picture until 2 s before the next is due.
  for (let s = 300; s < 588; s += 10) {
    clock.at(s * 1000);
    const r = await ask();
    assert.ok(r.reason === 'not-due' || r.cached === false, `at ${s} s`);
  }
  assert.ok(op.calls.length <= 32, `calls ${op.calls.length}`);
  // A plain request still asks, as today.
  const before = op.calls.length;
  clock.at(560_000);
  await ask(false);
  assert.equal(op.calls.length, before + 1);
  // Due: the broker asks.
  clock.at(588_000);
  await ask();
  assert.equal(op.calls.length, before + 2);
});

test('a camera without a period keeps the plain five-second reuse', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  const broker = createFrameBroker({ now: clock.now, wait });
  const ask = () =>
    broker.request({
      cameraId: 'c',
      url: URL_A,
      acceptLastGood: true,
      fetchFrame: op.fetchFrame,
    });
  await ask();
  clock.at(CCTV_FRAME_FRESH_MS - 1);
  await ask();
  assert.equal(op.calls.length, 1);
  clock.at(CCTV_FRAME_FRESH_MS);
  await ask();
  assert.equal(op.calls.length, 2);
});

test('after a failure the held picture is not passed off as not-due', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  op.picture = { body: JPEG, at: T0 - 1000, tag: '"p1"' };
  const broker = createFrameBroker({ now: clock.now, wait });
  const ask = (fetchFrame = op.fetchFrame, acceptLastGood = true) =>
    broker.request({
      cameraId: 'c',
      url: URL_A,
      acceptLastGood,
      fetchFrame,
    });
  await ask();
  clock.at(5000);
  await ask(async (report) => {
    report({ ok: false, reason: 'http', status: 503 });
    return null;
  }, false);
  clock.at(6000);
  const r = await ask();
  assert.equal(r.state, 'stale');
  assert.notEqual(r.reason, 'not-due');
});

test('a new URL for a camera forgets its picture and rhythm', async () => {
  const clock = fakeClock();
  const op = operator(clock);
  const broker = createFrameBroker({ now: clock.now, wait });
  await broker.request({
    cameraId: 'c',
    url: URL_A,
    fetchFrame: op.fetchFrame,
  });
  clock.at(1000);
  const r = await broker.request({
    cameraId: 'c',
    url: 'https://cams.upstream.invalid/other.jpg',
    fetchFrame: op.fetchFrame,
  });
  assert.equal(op.calls.length, 2);
  assert.equal(op.calls[1].conditional, null);
  assert.equal(r.periodMs, undefined);
});

test('picture and rhythm records stay bounded by the broker', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({
    now: clock.now,
    wait,
    maxCameras: 16,
    maxEntries: 8,
  });
  let n = 0;
  for (let i = 0; i < 200; i++) {
    clock.at(i * 1000);
    await broker.request({
      cameraId: `cam-${i % 40}`,
      url: URL_A,
      fetchFrame: async (report) => {
        n += 1;
        report({ ok: true });
        return {
          ok: true,
          body: Buffer.from([0xff, 0xd8, n & 0xff, (n >> 8) & 0xff]),
          contentType: 'image/jpeg',
          date: httpDate(clock.t),
          lastModified: httpDate(clock.t - 1000),
          etag: `"${n}"`,
        };
      },
    });
  }
  const s = broker.stats();
  assert.ok(s.cameras <= 16, `cameras ${s.cameras}`);
  assert.ok(s.held <= 8, `held ${s.held}`);
  // Each camera's history is at most 8 times.
  for (let i = 0; i < 40; i++) {
    const p = broker.picture(`cam-${i}`);
    if (p) assert.ok(p.rhythmTimes <= 8);
  }
});
