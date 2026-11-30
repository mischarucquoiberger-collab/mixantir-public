// The strict still rhythm (rhythm.js, frameBroker.js) against the breaker's
// cases: a fake operator, a fake clock, the real broker, and beside it a
// model of this morning's rule (ask whenever the held picture was fetched 5 s
// ago or more). In every case the broker never serves an older picture than
// this morning's rule would, and never asks the operator more often.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameBroker } from '../../server/providers/cctv/frameBroker.js';
import { CCTV_FRAME_FRESH_MS } from '../../server/providers/cctv/constants.js';

const T0 = Date.UTC(2026, 10, 29, 8, 0, 0);
const httpDate = (ms) => new Date(ms).toUTCString();
const wait = () => ({ promise: new Promise(() => {}), cancel() {} });
const jpeg = (n) => {
  const b = Buffer.alloc(16);
  b[0] = 0xff;
  b[1] = 0xd8;
  b.writeUInt32BE(n >>> 0, 8);
  b[14] = 0xff;
  b[15] = 0xd9;
  return b;
};
const pictureNumber = (body) => body.readUInt32BE(8);

/**
 * A periodic operator: picture k from T0 + k * periodMs, Last-Modified and
 * ETag on request, honouring conditional requests.
 */
function periodic(periodMs, { lastModified = true } = {}) {
  const newest = (t) => Math.floor((t - T0) / periodMs);
  return {
    newest,
    answer(t, conditional) {
      const k = newest(t);
      const lm = lastModified ? httpDate(T0 + k * periodMs) : undefined;
      const tag = lastModified ? `"p${k}"` : undefined;
      if (conditional && tag && conditional.etag === tag)
        return { ok: true, notModified: true, date: httpDate(t) };
      return {
        ok: true,
        body: jpeg(k),
        contentType: 'image/jpeg',
        date: httpDate(t),
        ...(lm ? { lastModified: lm, etag: tag } : {}),
      };
    },
  };
}

/** A camera that makes a new picture for every request. */
function perRequest({ lastModified = false } = {}) {
  let n = 0;
  return {
    newest: () => n,
    answer(t) {
      n += 1;
      return {
        ok: true,
        body: jpeg(n),
        contentType: 'image/jpeg',
        date: httpDate(t),
        ...(lastModified ? { lastModified: httpDate(t) } : {}),
      };
    },
  };
}

/** The broker and this morning's rule side by side on one camera. */
function harness() {
  const clock = { t: T0 };
  const broker = createFrameBroker({ now: () => clock.t, wait });
  const run = { ours: 0, morning: 0, rows: [] };
  const morning = { fetchedAt: undefined, n: undefined };
  return {
    clock,
    run,
    async look(op, offset) {
      clock.t = T0 + offset;
      // This morning: ask when nothing is held or it was fetched 5 s ago or more.
      if (
        morning.fetchedAt === undefined ||
        clock.t - morning.fetchedAt >= CCTV_FRAME_FRESH_MS
      ) {
        run.morning += 1;
        morning.n = pictureNumber(opMorning(op, clock.t).body);
        morning.fetchedAt = clock.t;
      }
      const r = await broker.request({
        cameraId: 'cam',
        url: 'https://cams.upstream.invalid/cam.jpg',
        acceptLastGood: true,
        fetchFrame: async (report, conditional) => {
          run.ours += 1;
          report({ ok: true });
          return op.answer(clock.t, conditional);
        },
      });
      run.rows.push({
        t: offset,
        n: pictureNumber(r.body),
        morning: morning.n,
        reason: r.reason,
        periodMs: r.periodMs,
      });
      return r;
    },
  };
}

// This morning's broker sent no conditional request: a fresh 200 each time.
// A per-request camera is a counter, so the model reads the newest without
// asking it again (the broker's own asks drive the counter).
function opMorning(op, t) {
  if (op.morningAnswer) return op.morningAnswer(t);
  return op.answer(t, null);
}

async function watch(h, op, from, to, everyMs) {
  for (let t = from; t <= to; t += everyMs) await h.look(op, t);
}

function assertNeverBehindNorMore(h, label) {
  for (const row of h.run.rows)
    assert.ok(
      row.n >= row.morning,
      `${label}: at ${row.t / 1000} s picture #${row.n}, this morning #${row.morning}`,
    );
  assert.ok(
    h.run.ours <= h.run.morning,
    `${label}: upstream ${h.run.ours} against ${h.run.morning} this morning`,
  );
}

test('one look, back after an hour, then a request every 10 s: never behind, fewer requests', async () => {
  const h = harness();
  const op = periodic(300_000);
  await watch(h, op, 20_000, 50_000, 10_000);
  await watch(h, op, 3_620_000, 3_600_000 + 7_200_000, 10_000);
  assertNeverBehindNorMore(h, 'absence');
  // The rhythm was learned in the strict way and spares the operator.
  assert.ok(h.run.ours * 3 < h.run.morning, `${h.run.ours} / ${h.run.morning}`);
  const last = h.run.rows.at(-1);
  assert.equal(last.periodMs, 300_000);
});

test('two short looks 4 min apart on a 30 s camera teach nothing', async () => {
  const h = harness();
  const op = periodic(30_000);
  await h.look(op, 5_000);
  const second = await h.look(op, 245_000);
  // A 240 s gap with a pause in between is no period.
  assert.equal(second.periodMs, undefined);
  await watch(h, op, 500_000, 500_000 + 3_600_000, 10_000);
  assertNeverBehindNorMore(h, 'two short looks');
  assert.equal(h.run.rows.at(-1).periodMs, 30_000);
});

test('the idle refresh (60 s) then active requests on a 20 s camera', async () => {
  const h = harness();
  const op = periodic(20_000);
  await watch(h, op, 0, 600_000, 60_000);
  // Sixty seconds between answers is a pause: nothing learned.
  assert.equal(h.run.rows.at(-1).periodMs, undefined);
  await watch(h, op, 610_000, 610_000 + 1_800_000, 10_000);
  assertNeverBehindNorMore(h, 'idle then active');
  assert.equal(h.run.rows.at(-1).periodMs, 20_000);
});

test('a camera that changes every 5 s, one request per second: the plain way', async () => {
  const h = harness();
  const op = periodic(5_000);
  await watch(h, op, 0, 600_000, 1000);
  assertNeverBehindNorMore(h, 'changing every 5 s');
  // Under the 10 s floor nothing is withheld: as many asks as this morning.
  assert.equal(h.run.ours, h.run.morning);
  assert.ok(h.run.rows.every((row) => row.reason !== 'not-due'));
});

test('a camera that makes a picture per request, with or without Last-Modified', async () => {
  for (const lastModified of [false, true]) {
    const h = harness();
    const op = perRequest({ lastModified });
    op.morningAnswer = () => ({ body: jpeg(op.newest()) });
    await watch(h, op, 0, 3_600_000, 10_000);
    // Every page request gets a new picture, as this morning.
    assert.equal(h.run.ours, h.run.rows.length, `lastModified ${lastModified}`);
    assert.ok(h.run.rows.every((row) => row.reason !== 'not-due'));
  }
});

test('an operator that speeds up is caught by the half-period ask and learned again', async () => {
  const h = harness();
  let periodMs = 60_000;
  let base = 0;
  let k0 = 0;
  const op = {
    newest: (t) => k0 + Math.floor((t - T0 - base) / periodMs),
    answer(t, conditional) {
      const k = op.newest(t);
      const at = T0 + base + (k - k0) * periodMs;
      const tag = `"p${k}"`;
      if (conditional?.etag === tag)
        return { ok: true, notModified: true, date: httpDate(t) };
      return {
        ok: true,
        body: jpeg(k),
        contentType: 'image/jpeg',
        date: httpDate(t),
        lastModified: httpDate(at),
        etag: tag,
      };
    },
  };
  await watch(h, op, 1000, 600_000, 10_000);
  assert.equal(h.run.rows.at(-1).periodMs, 60_000);
  // The operator now renews every 20 s.
  k0 = op.newest(T0 + 600_000) + 1;
  base = 600_000;
  periodMs = 20_000;
  await watch(h, op, 601_000, 1_800_000, 10_000);
  // Within four cycles of the old period a half-period ask finds the
  // faster pictures; from then on the camera is never behind again.
  const late = h.run.rows.filter((row) => row.t > 601_000 + 5 * 60_000);
  for (const row of late)
    assert.ok(
      row.n >= row.morning,
      `at ${row.t / 1000} s #${row.n} < #${row.morning}`,
    );
  assert.ok(h.run.ours <= h.run.morning);
  assert.equal(h.run.rows.at(-1).periodMs, 20_000);
});

test('every fourth cycle the broker asks at half the period', async () => {
  const h = harness();
  const op = periodic(120_000);
  await watch(h, op, 1000, 3_600_000, 10_000);
  const halfAsks = [];
  // Count the page requests answered from upstream between a quarter and
  // three quarters of a cycle: the half-period probes.
  // (Requests answered with the held picture are 'not-due'.)
  let previous = null;
  for (const row of h.run.rows) {
    const phase = (row.t % 120_000) / 120_000;
    if (
      row.reason === undefined &&
      phase > 0.25 &&
      phase < 0.75 &&
      previous?.reason === 'not-due'
    )
      halfAsks.push(row.t);
    previous = row;
  }
  assert.ok(halfAsks.length >= 4, `probes ${halfAsks.length}`);
  assert.ok(halfAsks.length <= 30 / 4 + 1, `probes ${halfAsks.length}`);
  assertNeverBehindNorMore(h, 'probes');
});

test('a page request after an absence longer than one period always asks', async () => {
  const h = harness();
  const op = periodic(60_000);
  await watch(h, op, 1000, 300_000, 10_000);
  assert.equal(h.run.rows.at(-1).periodMs, 60_000);
  const before = h.run.ours;
  // Back 70 s after the last request, 5 s after the picture of 360 s was
  // published, which the operator would date as due at 420 s.
  await h.look(op, 371_000);
  assert.equal(h.run.ours, before + 1);
});

test('between two upstream requests never less than 5 s, also after the due time', async () => {
  const clock = { t: T0 };
  const broker = createFrameBroker({ now: () => clock.t, wait });
  const asks = [];
  const op = periodic(60_000);
  let frozen = null;
  for (let s = 0; s <= 1200; s += 1) {
    clock.t = T0 + s * 1000;
    if (s === 600) frozen = clock.t;
    await broker.request({
      cameraId: 'cam',
      url: 'https://cams.upstream.invalid/cam.jpg',
      acceptLastGood: true,
      fetchFrame: async (report, conditional) => {
        asks.push(clock.t);
        report({ ok: true });
        return op.answer(frozen ?? clock.t, conditional);
      },
    });
  }
  for (let i = 1; i < asks.length; i++)
    assert.ok(
      asks[i] - asks[i - 1] >= CCTV_FRAME_FRESH_MS,
      `gap ${asks[i] - asks[i - 1]}`,
    );
});

test('a still without Last-Modified after a pause: age unknown, nothing learned', async () => {
  const clock = { t: T0 };
  const broker = createFrameBroker({ now: () => clock.t, wait });
  const op = periodic(600_000, { lastModified: false });
  const ask = (offset) => {
    clock.t = T0 + offset;
    return broker.request({
      cameraId: 'cam',
      url: 'https://cams.upstream.invalid/cam.jpg',
      acceptLastGood: true,
      fetchFrame: async (report) => {
        report({ ok: true });
        return op.answer(clock.t, null);
      },
    });
  };
  await ask(0);
  await ask(10_000);
  // Back 590 s after picture #6 came out: its age is not known.
  const back = await ask(3_600_000 + 590_000);
  assert.equal(pictureNumber(back.body), 6);
  assert.equal(back.pictureAgeSource, 'unknown');
  assert.equal(back.pictureAgeMs, undefined);
  assert.equal(back.periodMs, undefined);
  // Watched without a pause, the next new picture is dated by first sight.
  const next = await ask(4_200_000);
  assert.equal(pictureNumber(next.body), 7);
  assert.equal(next.pictureAgeSource, 'hash');
  assert.equal(next.pictureAgeMs, 0);
});

test('a clock set back: the age is unknown and the broker asks', async () => {
  const clock = { t: T0 };
  const broker = createFrameBroker({ now: () => clock.t, wait });
  const op = periodic(60_000);
  let calls = 0;
  const ask = (offset, real = offset) => {
    clock.t = T0 + offset;
    return broker.request({
      cameraId: 'cam',
      url: 'https://cams.upstream.invalid/cam.jpg',
      acceptLastGood: true,
      fetchFrame: async (report, conditional) => {
        calls += 1;
        report({ ok: true });
        // The operator keeps real time.
        const r = op.answer(T0 + real, conditional);
        return r;
      },
    });
  };
  for (let s = 0; s <= 300; s += 10) await ask(s * 1000);
  const before = calls;
  // Our clock goes back one hour; the operator's does not.
  const r = await ask(310_000 - 3_600_000, 310_000);
  assert.equal(calls, before + 1);
  assert.equal(r.pictureAgeMs, undefined);
  assert.equal(r.pictureAgeSource, 'unknown');
});

test('a Last-Modified the broker rejected is never sent as If-Modified-Since; every tenth ask is unconditional', async () => {
  // Constant Last-Modified two days old, a body that changes every 30 s, an
  // operator that honours If-Modified-Since.
  const clock = { t: T0 };
  const broker = createFrameBroker({ now: () => clock.t, wait });
  const lm = httpDate(T0 - 2 * 86_400_000);
  const sent = [];
  let last = null;
  for (let s = 0; s <= 600; s += 10) {
    clock.t = T0 + s * 1000;
    last = await broker.request({
      cameraId: 'cam',
      url: 'https://cams.upstream.invalid/cam.jpg',
      acceptLastGood: true,
      fetchFrame: async (report, conditional) => {
        sent.push(conditional);
        report({ ok: true });
        if (conditional?.lastModified === lm)
          return { ok: true, notModified: true, date: httpDate(clock.t) };
        return {
          ok: true,
          body: jpeg(Math.floor(s / 30)),
          contentType: 'image/jpeg',
          date: httpDate(clock.t),
          lastModified: lm,
        };
      },
    });
  }
  assert.ok(sent.every((c) => c?.lastModified !== lm));
  assert.equal(pictureNumber(last.body), 20);

  // An operator with good validators: the 10th and 20th asks go without.
  const clock2 = { t: T0 };
  const broker2 = createFrameBroker({ now: () => clock2.t, wait });
  const op = periodic(3_600_000);
  const conds = [];
  for (let s = 0; s < 200; s += 10) {
    clock2.t = T0 + s * 1000;
    await broker2.request({
      cameraId: 'cam',
      url: 'https://cams.upstream.invalid/cam.jpg',
      fetchFrame: async (report, conditional) => {
        conds.push(conditional);
        report({ ok: true });
        return op.answer(clock2.t, conditional);
      },
    });
  }
  assert.equal(conds.length, 20);
  assert.equal(conds[9], null);
  assert.equal(conds[19], null);
  assert.notEqual(conds[8], null);
  assert.notEqual(conds[10], null);
});
