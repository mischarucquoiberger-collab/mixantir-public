// The rules of the Street View stand-in (server/providers/cctv/streetView.js):
// switch, caps from the environment, hold times from Cache-Control, the
// bounded picture memory and the hourly daily-cap note. The route itself is
// tested in cctvStreetViewRoute.test.mjs.
//
// Run with: node --import=./build/registerVue.js --test src/data/cctvStreetView.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStreetViewFallback,
  streetViewBudgets,
  streetViewEnabled,
  streetViewHoldMs,
  streetViewLimits,
} from '../../server/providers/cctv/streetView.js';
import {
  CCTV_STREETVIEW_DAY_BUDGET,
  CCTV_STREETVIEW_DEFAULT_HOLD_MS,
  CCTV_STREETVIEW_LOG_INTERVAL_MS,
  CCTV_STREETVIEW_MAX_BYTES,
  CCTV_STREETVIEW_MAX_HOLD_MS,
  CCTV_STREETVIEW_MAX_PICTURES,
  CCTV_STREETVIEW_MINUTE_BUDGET,
  CCTV_STREETVIEW_PER_DAY,
  CCTV_STREETVIEW_PER_MIN,
  CCTV_STREETVIEW_RETRY_MS,
} from '../../server/providers/cctv/constants.js';

const KEY = 'AIzaFAKE-unit-key-0123456789';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('the Street View numbers are the designed ones', () => {
  assert.equal(CCTV_STREETVIEW_PER_MIN, 6);
  assert.equal(CCTV_STREETVIEW_PER_DAY, 300);
  // 300 a day stays below Google's free 10,000 a month.
  assert.ok(CCTV_STREETVIEW_PER_DAY * 31 < 10_000);
  assert.equal(CCTV_STREETVIEW_DEFAULT_HOLD_MS, 30 * MINUTE);
  assert.equal(CCTV_STREETVIEW_MAX_HOLD_MS, 24 * HOUR);
  assert.equal(CCTV_STREETVIEW_RETRY_MS, 10 * MINUTE);
  assert.equal(CCTV_STREETVIEW_MAX_PICTURES, 64);
  assert.equal(CCTV_STREETVIEW_MAX_BYTES, 16 * 1024 * 1024);
  assert.equal(CCTV_STREETVIEW_LOG_INTERVAL_MS, HOUR);
  assert.equal(CCTV_STREETVIEW_MINUTE_BUDGET, 'streetview-minute');
  assert.equal(CCTV_STREETVIEW_DAY_BUDGET, 'streetview-day');
});

test('CCTV_STREETVIEW_FALLBACK: off, 0 and false switch the stand-in off', () => {
  for (const value of [undefined, '', 'on', '1', 'true', 'TRUE', ' on ', 'yes'])
    assert.equal(
      streetViewEnabled({ CCTV_STREETVIEW_FALLBACK: value }),
      true,
      String(value),
    );
  for (const value of ['off', '0', 'false', ' OFF ', 'False', '0 '])
    assert.equal(
      streetViewEnabled({ CCTV_STREETVIEW_FALLBACK: value }),
      false,
      value,
    );
  assert.equal(streetViewEnabled({}), true);
});

test('the caps come from GEV_STREETVIEW_PER_MIN and GEV_STREETVIEW_PER_DAY', () => {
  const lines = [];
  const log = (line) => lines.push(line);
  assert.deepEqual(streetViewLimits({}, { log }), {
    perMinute: 6,
    perDay: 300,
  });
  assert.deepEqual(
    streetViewLimits(
      { GEV_STREETVIEW_PER_MIN: ' 2 ', GEV_STREETVIEW_PER_DAY: '0' },
      { log },
    ),
    { perMinute: 2, perDay: 0 },
  );
  assert.deepEqual(
    streetViewLimits(
      { GEV_STREETVIEW_PER_MIN: '60', GEV_STREETVIEW_PER_DAY: '10000' },
      { log },
    ),
    { perMinute: 60, perDay: 10000 },
  );
  assert.deepEqual(
    streetViewLimits(
      { GEV_STREETVIEW_PER_MIN: '', GEV_STREETVIEW_PER_DAY: '  ' },
      { log },
    ),
    { perMinute: 6, perDay: 300 },
  );
  assert.deepEqual(lines, []);
  for (const value of ['-1', '2.5', 'x', '1e3', '0x10', '61', 'Infinity']) {
    lines.length = 0;
    assert.deepEqual(
      streetViewLimits(
        { GEV_STREETVIEW_PER_MIN: value, GEV_STREETVIEW_PER_DAY: value },
        { log },
      ),
      { perMinute: 6, perDay: value === '61' ? 61 : 300 },
      value,
    );
    assert.ok(
      lines.includes(
        '[CCTV] GEV_STREETVIEW_PER_MIN is not a whole number from 0 to 60; using 6',
      ),
      value,
    );
    for (const line of lines)
      assert.ok(!line.includes(value) || value === 'x', line);
  }
  lines.length = 0;
  streetViewLimits({ GEV_STREETVIEW_PER_DAY: '10001' }, { log });
  assert.deepEqual(lines, [
    '[CCTV] GEV_STREETVIEW_PER_DAY is not a whole number from 0 to 10000; using 300',
  ]);
});

test('the two budgets are a minute and a day', () => {
  assert.deepEqual(streetViewBudgets({ perMinute: 6, perDay: 300 }), {
    'streetview-minute': { limit: 6, windowMs: MINUTE },
    'streetview-day': { limit: 300, windowMs: 24 * HOUR },
  });
});

test("the hold time follows Google's Cache-Control", () => {
  assert.equal(streetViewHoldMs(null), 30 * MINUTE);
  assert.equal(streetViewHoldMs(''), 30 * MINUTE);
  assert.equal(streetViewHoldMs('public'), 30 * MINUTE);
  assert.equal(streetViewHoldMs('max-age=abc'), 30 * MINUTE);
  assert.equal(streetViewHoldMs('public, max-age=120'), 120_000);
  assert.equal(streetViewHoldMs('Max-Age=86400, private'), 24 * HOUR);
  assert.equal(streetViewHoldMs('max-age="600"'), 600_000);
  assert.equal(streetViewHoldMs('max-age=31536000'), 24 * HOUR);
  assert.equal(streetViewHoldMs('max-age=0'), 0);
  assert.equal(streetViewHoldMs('no-store'), 0);
  assert.equal(streetViewHoldMs('max-age=600, no-store'), 0);
  assert.equal(streetViewHoldMs('NO-CACHE'), 0);
  assert.equal(streetViewHoldMs('no-cache="Set-Cookie", max-age=60'), 0);
});

/** A stand-in with fakes: every budget admits unless `refuse(name)` says so. */
function standIn({
  refuse = () => null,
  answer = () => picture(),
  key = KEY,
  limits = { perMinute: 6, perDay: 300 },
  ...options
} = {}) {
  const clock = { t: 1_800_000_000_000 };
  const lines = [];
  const asked = [];
  const acquired = [];
  const fallback = createStreetViewFallback({
    budgets: {
      async acquire(name) {
        acquired.push(name);
        return refuse(name) ?? { ok: true, waitedMs: 0 };
      },
    },
    limits,
    apiKey: () => key,
    env: {},
    fetchImpl: async (url) => {
      asked.push(String(url));
      return answer(String(url));
    },
    now: () => clock.t,
    log: (line) => lines.push(line),
    ...options,
  });
  return { fallback, clock, lines, asked, acquired };
}

const picture = (bytes = 8, cacheControl = null) =>
  new Response(Buffer.alloc(bytes, 7), {
    headers: {
      'content-type': 'image/jpeg',
      ...(cacheControl ? { 'cache-control': cacheControl } : {}),
    },
  });

const at = (n) => ({ cameraId: `cam-${n}`, lat: 30 + n / 100, lon: -97 });

/** A result in a few words, never its bytes. */
const brief = (result) =>
  result === null || typeof result !== 'object'
    ? String(result)
    : `ok=${result.ok} contentType=${result.contentType} ${result.body?.length ?? 0} bytes`;

/**
 * `result` is "no picture" (null). Compared first and asserted as a
 * boolean: a failing assert.equal on a result that holds a picture makes
 * Node print and diff every byte of it (minutes and tens of GB for 5 MB).
 */
function assertNoPicture(result, label) {
  assert.equal(
    result === null,
    true,
    `${label}: expected null, got ${brief(result)}`,
  );
}

test('at most 64 pictures are held, oldest dropped first', async () => {
  const { fallback, asked } = standIn();
  for (let n = 1; n <= 65; n += 1) {
    const result = await fallback.request(at(n));
    assert.equal(result.ok, true);
  }
  assert.equal(asked.length, 65);
  assert.deepEqual(fallback.stats(), { held: 64, bytes: 64 * 8 });
  // The newest is still held; the oldest was dropped and, asked less than
  // ten minutes ago, is not asked again.
  assert.equal((await fallback.request(at(65))).ok, true);
  assertNoPicture(await fallback.request(at(1)), 'the oldest was dropped');
  assert.equal(asked.length, 65);
});

test('at most 16 MB are held together; a larger picture is served, not kept', async () => {
  const five = 5 * 1024 * 1024;
  const sizes = { 1: five, 2: five, 3: five, 4: five, 5: 17 * 1024 * 1024 };
  const { fallback } = standIn({
    answer: (url) => {
      const n = Math.round(
        (Number(new URL(url).searchParams.get('location').split(',')[0]) - 30) *
          100,
      );
      return picture(sizes[n]);
    },
  });
  for (const n of [1, 2, 3]) await fallback.request(at(n));
  assert.deepEqual(fallback.stats(), { held: 3, bytes: 3 * five });
  await fallback.request(at(4));
  assert.deepEqual(fallback.stats(), { held: 3, bytes: 3 * five });
  assertNoPicture(await fallback.request(at(1)), 'the oldest was dropped');
  assert.equal((await fallback.request(at(2))).ok, true);
  const large = await fallback.request(at(5));
  assert.equal(large.ok, true);
  assert.equal(large.body.length, 17 * 1024 * 1024);
  assert.deepEqual(fallback.stats(), { held: 3, bytes: 3 * five });
});

test('without a key, without a position or switched off nothing is asked or counted', async () => {
  const noKey = standIn({ key: '' });
  assertNoPicture(await noKey.fallback.request(at(1)), 'no key');
  assert.equal(noKey.fallback.active(), false);
  const noPosition = standIn();
  assertNoPicture(
    await noPosition.fallback.request({ cameraId: 'x', lat: NaN, lon: 1 }),
    'no position',
  );
  const off = standIn({ env: { CCTV_STREETVIEW_FALLBACK: 'off' } });
  assertNoPicture(await off.fallback.request(at(1)), 'switched off');
  assert.equal(off.fallback.active(), false);
  for (const run of [noKey, noPosition, off]) {
    assert.deepEqual(run.asked, []);
    assert.deepEqual(run.acquired, []);
  }
  assert.equal(standIn().fallback.active(), true);
});

test('a held picture costs no budget', async () => {
  const run = standIn();
  await run.fallback.request(at(1));
  await run.fallback.request(at(1));
  await run.fallback.request(at(1));
  assert.deepEqual(run.acquired, ['streetview-minute', 'streetview-day']);
  assert.equal(run.asked.length, 1);
});

test('the daily cap is noted at most once an hour, without key or address', async () => {
  const run = standIn({
    refuse: (name) =>
      name === 'streetview-day'
        ? { ok: false, reason: 'budget', retryAfterMs: 1 }
        : null,
  });
  await run.fallback.request(at(1));
  run.clock.t += 2000;
  await run.fallback.request(at(2));
  run.clock.t += HOUR - 2001;
  await run.fallback.request(at(3));
  assert.equal(run.lines.length, 1);
  run.clock.t += 1;
  await run.fallback.request(at(4));
  assert.equal(run.lines.length, 2);
  assert.deepEqual(run.asked, []);
  for (const line of run.lines) {
    assert.match(
      line,
      /^\[CCTV\] Street View stand-in: daily cap of 300 requests reached/,
    );
    assert.ok(!line.includes(KEY));
    assert.ok(!line.includes('://'));
  }
});

test('a refused, busy or broken budget answers as without a key', async () => {
  for (const refusal of [
    { ok: false, reason: 'budget', retryAfterMs: 5000 },
    { ok: false, reason: 'lock', retryAfterMs: 1000 },
  ]) {
    const run = standIn({ refuse: () => refusal });
    assertNoPicture(await run.fallback.request(at(1)), refusal.reason);
    // While the refusal lasts the budgets are not asked again.
    assertNoPicture(
      await run.fallback.request(at(2)),
      `${refusal.reason} again`,
    );
    assert.deepEqual(run.acquired, ['streetview-minute']);
    assert.deepEqual(run.asked, []);
    assert.deepEqual(run.lines, []);
  }
  const broken = standIn({
    refuse: () => {
      throw new RangeError('Unknown rate budget');
    },
  });
  assertNoPicture(await broken.fallback.request(at(1)), 'broken budget');
  assert.deepEqual(broken.asked, []);
});

test('a 2xx answer that is not a picture is neither kept nor a ten-minute wait', async () => {
  let type = 'text/html';
  const run = standIn({
    answer: () => new Response('<html>', { headers: { 'content-type': type } }),
  });
  assertNoPicture(await run.fallback.request(at(1)), 'text/html');
  type = 'image/png';
  const next = await run.fallback.request(at(1));
  assert.equal(next.ok, true);
  assert.equal(next.contentType, 'image/png');
  assert.equal(run.asked.length, 2);
});
