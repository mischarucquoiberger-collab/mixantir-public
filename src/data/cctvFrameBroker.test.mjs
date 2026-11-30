import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFrameBroker,
  createFrameFailureLog,
} from '../../server/providers/cctv/frameBroker.js';
import {
  CCTV_FRAME_BACKOFF_BASE_MS,
  CCTV_FRAME_BACKOFF_MAX_MS,
  CCTV_FRAME_FRESH_MS,
  CCTV_FRAME_LIVE_MAX_MS,
  CCTV_FRAME_LOG_INTERVAL_MS,
  CCTV_FRAME_PATIENCE_MS,
  CCTV_FRAME_STALE_MAX_MS,
} from '../../server/providers/cctv/constants.js';

const URL_A = 'https://cams.upstream.invalid/a.jpg';
const URL_B = 'https://cams.upstream.invalid/b.jpg';

/** A fake clock the test moves by hand. */
function fakeClock(start = 1_000_000) {
  const clock = { t: start };
  clock.now = () => clock.t;
  clock.at = (offset) => {
    clock.t = start + offset;
  };
  clock.start = start;
  return clock;
}

/** A wait double: each call is recorded and resolved only by the test. */
function manualWait() {
  const waits = [];
  const wait = (ms) => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    const entry = { ms, resolve, cancelled: false };
    waits.push(entry);
    return {
      promise,
      cancel: () => {
        entry.cancelled = true;
      },
    };
  };
  return { waits, wait };
}

function frame(bytes = [1, 2, 3]) {
  return { ok: true, body: Buffer.from(bytes), contentType: 'image/jpeg' };
}

/** fetchFrame doubles that count calls. */
function goodFetch(bytes) {
  const fn = async (report) => {
    fn.calls += 1;
    report({ ok: true });
    return frame(bytes);
  };
  fn.calls = 0;
  return fn;
}

function failingFetch(outcome = { ok: false, reason: 'http', status: 503 }) {
  const fn = async (report) => {
    fn.calls += 1;
    report(outcome);
    return null;
  };
  fn.calls = 0;
  return fn;
}

function deferredFetch() {
  const fn = (report) => {
    fn.calls += 1;
    return new Promise((resolve) => {
      fn.resolveWith = (result) => {
        report(
          result ? { ok: true } : { ok: false, reason: 'http', status: 500 },
        );
        resolve(result);
      };
    });
  };
  fn.calls = 0;
  return fn;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('the frame constants are the designed numbers', () => {
  assert.equal(CCTV_FRAME_FRESH_MS, 5000);
  assert.equal(CCTV_FRAME_PATIENCE_MS, 2500);
  assert.equal(CCTV_FRAME_LIVE_MAX_MS, 20000);
  assert.equal(CCTV_FRAME_STALE_MAX_MS, 60000);
  assert.equal(CCTV_FRAME_BACKOFF_BASE_MS, 10000);
  assert.equal(CCTV_FRAME_BACKOFF_MAX_MS, 20000);
  assert.equal(CCTV_FRAME_LOG_INTERVAL_MS, 300000);
});

test('a request with no usable URL is a miss and creates no state', async () => {
  const broker = createFrameBroker({ now: fakeClock().now });
  const fetchFrame = goodFetch();
  for (const url of ['', undefined, 'ftp://x']) {
    const result = await broker.request({
      cameraId: 'cam-1',
      url,
      acceptLastGood: true,
      fetchFrame,
    });
    assert.deepEqual(result, { ok: false, reason: 'no-url' });
  }
  assert.equal(fetchFrame.calls, 0);
  assert.equal(broker.stats().cameras, 0);
  assert.equal(broker.peek('cam-1'), null);
});

test('concurrent requests share one upstream fetch', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const fetchFrame = deferredFetch();
  const pending = [true, false, true, false, false].map((acceptLastGood) =>
    broker.request({
      cameraId: 'cam-1',
      url: URL_A,
      acceptLastGood,
      fetchFrame,
    }),
  );
  await flush();
  fetchFrame.resolveWith(frame());
  const results = await Promise.all(pending);
  assert.equal(fetchFrame.calls, 1);
  for (const result of results) {
    assert.equal(result.ok, true);
    assert.equal(result.state, 'live');
    assert.equal(result.cached, false);
    assert.equal(result.ageMs, 0);
  }
});

test('a plain request always asks the upstream', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const good = goodFetch();
  for (let i = 0; i < 3; i += 1) {
    clock.at(i * 100);
    const result = await broker.request({
      cameraId: 'cam-1',
      url: URL_A,
      fetchFrame: good,
    });
    assert.equal(result.state, 'live');
    assert.equal(result.cached, false);
  }
  assert.equal(good.calls, 3);

  // A failing plain request never returns the held frame.
  const bad = failingFetch();
  clock.at(400);
  const failed = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: bad,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'failed');
  assert.equal(bad.calls, 1);

  // Inside the backoff window a plain request still calls, and a success is live.
  clock.at(500);
  const again = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: good,
  });
  assert.equal(good.calls, 4);
  assert.equal(again.state, 'live');
  assert.equal(again.cached, false);

  clock.at(600);
  await broker.request({ cameraId: 'cam-1', url: URL_A, fetchFrame: bad });
  clock.at(700);
  const insideBackoff = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: bad,
  });
  assert.equal(bad.calls, 3);
  assert.equal(insideBackoff.ok, false);
  assert.equal(insideBackoff.reason, 'failed');
});

test('a last-good request reuses a frame younger than 5 s', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const fetchFrame = goodFetch();
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame,
  });
  clock.at(4999);
  const reused = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame,
  });
  assert.equal(fetchFrame.calls, 1);
  assert.equal(reused.ok, true);
  assert.equal(reused.cached, true);
  assert.equal(reused.reason, 'fresh');
  assert.equal(reused.state, 'live');
  assert.equal(reused.ageMs, 4999);
  assert.deepEqual(reused.body, Buffer.from([1, 2, 3]));
  clock.at(5000);
  const refetched = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame,
  });
  assert.equal(fetchFrame.calls, 2);
  assert.equal(refetched.cached, false);
});

test('a healthy slow camera stays live', async () => {
  const clock = fakeClock();
  const { waits, wait } = manualWait();
  const broker = createFrameBroker({ now: clock.now, wait });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch([1]),
  });
  assert.equal(waits.length, 0);

  clock.at(10_000);
  const slow = deferredFetch();
  const pending = broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: slow,
  });
  await flush();
  assert.equal(waits.length, 1);
  assert.equal(waits[0].ms, CCTV_FRAME_PATIENCE_MS);
  waits[0].resolve();
  const held = await pending;
  assert.equal(held.ok, true);
  assert.equal(held.state, 'live');
  assert.equal(held.reason, 'pending');
  assert.equal(held.cached, true);
  assert.equal(held.ageMs, 10_000);
  assert.deepEqual(held.body, Buffer.from([1]));

  clock.at(10_500);
  slow.resolveWith(frame([2]));
  await flush();
  clock.at(12_000);
  const next = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: slow,
  });
  assert.equal(slow.calls, 1);
  assert.equal(next.reason, 'fresh');
  assert.equal(next.state, 'live');
  assert.equal(next.ageMs, 1500);
  assert.deepEqual(next.body, Buffer.from([2]));

  // The same wait on a held frame 20 s old is stale.
  clock.at(0);
  await broker.request({
    cameraId: 'cam-2',
    url: URL_B,
    acceptLastGood: true,
    fetchFrame: goodFetch([3]),
  });
  clock.at(20_000);
  const slowB = deferredFetch();
  const pendingB = broker.request({
    cameraId: 'cam-2',
    url: URL_B,
    acceptLastGood: true,
    fetchFrame: slowB,
  });
  await flush();
  waits.at(-1).resolve();
  const heldB = await pendingB;
  assert.equal(heldB.state, 'stale');
  assert.equal(heldB.reason, 'pending');
  assert.equal(heldB.ageMs, 20_000);
  slowB.resolveWith(frame([4]));
  await flush();
});

test('a fetch that wins the race cancels the patience wait', async () => {
  const clock = fakeClock();
  const { waits, wait } = manualWait();
  const broker = createFrameBroker({ now: clock.now, wait });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch(),
  });
  clock.at(6000);
  const result = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch([9]),
  });
  assert.equal(result.cached, false);
  assert.deepEqual(result.body, Buffer.from([9]));
  assert.equal(waits.length, 1);
  assert.equal(waits[0].cancelled, true);
});

test('a held frame is live only while the last attempt succeeded', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch(),
  });
  clock.at(2000);
  const bad = failingFetch();
  await broker.request({ cameraId: 'cam-1', url: URL_A, fetchFrame: bad });
  clock.at(3000);
  const result = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: bad,
  });
  assert.equal(bad.calls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'stale');
  assert.equal(result.reason, 'fresh');
  assert.equal(result.cached, true);
});

test('a failing camera keeps its last picture for one minute, then misses', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch(),
  });
  const bad = failingFetch();
  const ask = async (offset) => {
    clock.at(offset);
    return broker.request({
      cameraId: 'cam-1',
      url: URL_A,
      acceptLastGood: true,
      fetchFrame: bad,
    });
  };
  const expectHeld = (result, reason, calls) => {
    assert.equal(result.ok, true);
    assert.equal(result.state, 'stale');
    assert.equal(result.reason, reason);
    assert.equal(result.cached, true);
    assert.equal(bad.calls, calls);
  };
  expectHeld(await ask(10_000), 'failed', 1);
  expectHeld(await ask(20_000), 'failed', 2);
  expectHeld(await ask(30_000), 'backoff', 2);
  expectHeld(await ask(40_000), 'failed', 3);
  expectHeld(await ask(50_000), 'backoff', 3);
  const atMinute = await ask(60_000);
  expectHeld(atMinute, 'failed', 4);
  assert.equal(atMinute.ageMs, 60_000);
  assert.deepEqual(await ask(70_000), {
    ok: false,
    reason: 'backoff',
    nextRetryAt: clock.start + 80_000,
  });
  assert.equal(bad.calls, 4);
  const missed = await ask(80_000);
  assert.equal(missed.ok, false);
  assert.equal(missed.reason, 'failed');
  assert.equal(bad.calls, 5);
});

test('failures back off 10 s, then 20 s', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const bad = failingFetch();
  const gaps = [];
  for (let i = 0; i < 5; i += 1) {
    clock.at(i * 1000);
    await broker.request({ cameraId: 'cam-1', url: URL_A, fetchFrame: bad });
    gaps.push(broker.peek('cam-1').nextRetryAt - clock.now());
  }
  assert.deepEqual(gaps, [10_000, 20_000, 20_000, 20_000, 20_000]);
  assert.equal(broker.peek('cam-1').failures, 5);
});

test('a network failure always waits ten seconds only', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const network = failingFetch({ ok: false, reason: 'network' });
  const gaps = [];
  for (let i = 0; i < 3; i += 1) {
    clock.at(i * 1000);
    await broker.request({
      cameraId: 'cam-1',
      url: URL_A,
      fetchFrame: network,
    });
    gaps.push(broker.peek('cam-1').nextRetryAt - clock.now());
  }
  clock.at(4000);
  const throwing = async () => {
    throw new Error('socket hang up');
  };
  const result = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: throwing,
  });
  assert.equal(result.ok, false);
  gaps.push(broker.peek('cam-1').nextRetryAt - clock.now());
  assert.deepEqual(gaps, [10_000, 10_000, 10_000, 10_000]);
  assert.equal(broker.peek('cam-1').failures, 4);
});

test('a success clears the failure count and the retry time', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: failingFetch(),
  });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: failingFetch(),
  });
  assert.equal(broker.peek('cam-1').failures, 2);
  clock.at(1000);
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: goodFetch(),
  });
  const peek = broker.peek('cam-1');
  assert.equal(peek.failures, 0);
  assert.equal(peek.nextRetryAt, 0);
  assert.equal(peek.lastOkAt, clock.now());
  assert.equal(peek.frameAt, clock.now());
});

test('a camera whose address changes starts again without backoff', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  const bad = failingFetch();
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: bad,
  });
  clock.at(10_000);
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: bad,
  });
  assert.equal(broker.peek('cam-1').failures, 2);
  clock.at(11_000);
  const good = goodFetch();
  const result = await broker.request({
    cameraId: 'cam-1',
    url: URL_B,
    acceptLastGood: true,
    fetchFrame: good,
  });
  assert.equal(good.calls, 1);
  assert.equal(result.state, 'live');
  assert.equal(broker.peek('cam-1').failures, 0);

  clock.at(12_000);
  await broker.request({ cameraId: 'cam-1', url: URL_B, fetchFrame: bad });
  clock.at(13_000);
  await broker.request({ cameraId: 'cam-1', url: URL_B, fetchFrame: bad });
  assert.equal(broker.peek('cam-1').failures, 2);
  assert.ok(broker.peek('cam-1').nextRetryAt > clock.start + 20_000);
  clock.at(20_000);
  const again = failingFetch();
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: again,
  });
  // The held frame is 9 s old (past the reuse window) and the backoff was
  // reset by the new address, so the upstream is asked at once.
  assert.equal(again.calls, 1);
  assert.equal(broker.peek('cam-1').failures, 1);
});

test('with no last good frame a last-good request waits for the fetch', async () => {
  const clock = fakeClock();
  const { waits, wait } = manualWait();
  const broker = createFrameBroker({ now: clock.now, wait });
  const slow = deferredFetch();
  const pending = broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: slow,
  });
  await flush();
  clock.at(4000);
  slow.resolveWith(frame());
  const result = await pending;
  assert.equal(waits.length, 0);
  assert.equal(result.state, 'live');
  assert.equal(result.cached, false);
  assert.equal(result.ageMs, 0);
});

test('the frame store is bounded and oversized frames are served but not kept', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, maxEntries: 2 });
  for (const id of ['a', 'b', 'c']) {
    await broker.request({ cameraId: id, url: URL_A, fetchFrame: goodFetch() });
  }
  assert.equal(broker.stats().held, 2);
  assert.equal(broker.peek('a').frameAt, undefined);
  assert.equal(broker.peek('c').frameAt, clock.now());

  const small = createFrameBroker({ now: clock.now, maxEntryBytes: 4 });
  const big = await small.request({
    cameraId: 'big',
    url: URL_A,
    fetchFrame: goodFetch([1, 2, 3, 4, 5]),
  });
  assert.equal(big.ok, true);
  assert.deepEqual(big.body, Buffer.from([1, 2, 3, 4, 5]));
  assert.equal(small.stats().held, 0);
  assert.equal(small.stats().bytes, 0);

  const bytes = createFrameBroker({ now: clock.now, maxBytes: 8 });
  await bytes.request({
    cameraId: 'x',
    url: URL_A,
    fetchFrame: goodFetch([1, 1, 1, 1]),
  });
  await bytes.request({
    cameraId: 'y',
    url: URL_A,
    fetchFrame: goodFetch([2, 2, 2, 2]),
  });
  assert.deepEqual(bytes.stats(), { held: 2, bytes: 8, cameras: 2 });
  await bytes.request({
    cameraId: 'z',
    url: URL_A,
    fetchFrame: goodFetch([3, 3, 3]),
  });
  assert.equal(bytes.stats().held, 2);
  assert.equal(bytes.stats().bytes, 7);
  assert.equal(bytes.peek('x').frameAt, undefined);
  assert.equal(bytes.peek('y').frameAt, clock.now());

  const cams = createFrameBroker({ now: clock.now, maxCameras: 2 });
  for (const id of ['p', 'q', 'r']) {
    await cams.request({ cameraId: id, url: URL_A, fetchFrame: goodFetch() });
  }
  assert.equal(cams.stats().cameras, 2);
  assert.equal(cams.peek('p'), null);
  assert.ok(cams.stats().held <= 2);
});

test('a camera whose fetch is running is not evicted, so no second fetch starts', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now, maxCameras: 2 });
  const slow = deferredFetch();
  const pendingA = broker.request({
    cameraId: 'a',
    url: URL_A,
    fetchFrame: slow,
  });
  await flush();
  await broker.request({ cameraId: 'b', url: URL_A, fetchFrame: goodFetch() });
  await broker.request({ cameraId: 'c', url: URL_A, fetchFrame: goodFetch() });
  assert.notEqual(broker.peek('a'), null);
  assert.equal(broker.peek('b'), null);
  const againA = broker.request({
    cameraId: 'a',
    url: URL_A,
    fetchFrame: slow,
  });
  await flush();
  assert.equal(slow.calls, 1);
  slow.resolveWith(frame([7]));
  const [first, second] = await Promise.all([pendingA, againA]);
  assert.deepEqual(first.body, Buffer.from([7]));
  assert.deepEqual(second.body, Buffer.from([7]));
  assert.equal(broker.peek('a').frameAt, clock.now());
  // Once the fetch is done the map is back at its bound on the next request.
  await broker.request({ cameraId: 'd', url: URL_A, fetchFrame: goodFetch() });
  assert.equal(broker.stats().cameras, 2);
});

test('a held picture is never served older than one minute, also after the patience wait', async () => {
  const clock = fakeClock();
  const { waits, wait } = manualWait();
  const broker = createFrameBroker({ now: clock.now, wait });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch([1]),
  });
  clock.at(59_000);
  const slow = deferredFetch();
  let settled = false;
  const pending = broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: slow,
  });
  pending.then(() => {
    settled = true;
  });
  await flush();
  assert.equal(waits.length, 1);
  // The patience wait ends after the picture has passed its minute.
  clock.at(CCTV_FRAME_STALE_MAX_MS + 1_500);
  waits[0].resolve();
  await flush();
  assert.equal(settled, false);
  slow.resolveWith(null);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'failed');

  // At exactly one minute the held picture is still served.
  const edge = createFrameBroker({ now: clock.now, wait });
  clock.at(0);
  await edge.request({
    cameraId: 'cam-2',
    url: URL_B,
    acceptLastGood: true,
    fetchFrame: goodFetch([2]),
  });
  clock.at(59_000);
  const slowB = deferredFetch();
  const pendingB = edge.request({
    cameraId: 'cam-2',
    url: URL_B,
    acceptLastGood: true,
    fetchFrame: slowB,
  });
  await flush();
  clock.at(CCTV_FRAME_STALE_MAX_MS);
  waits.at(-1).resolve();
  const held = await pendingB;
  assert.equal(held.ok, true);
  assert.equal(held.reason, 'pending');
  assert.equal(held.state, 'stale');
  assert.equal(held.ageMs, CCTV_FRAME_STALE_MAX_MS);
  slowB.resolveWith(frame([3]));
  await flush();
});

test('a fetch that throws is a failure, not a rejection', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: goodFetch(),
  });
  clock.at(6000);
  const throwing = async () => {
    throw new Error('boom');
  };
  const held = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    acceptLastGood: true,
    fetchFrame: throwing,
  });
  assert.equal(held.ok, true);
  assert.equal(held.state, 'stale');
  assert.equal(held.reason, 'failed');
  const plain = await broker.request({
    cameraId: 'cam-2',
    url: URL_A,
    fetchFrame: () => {
      throw new Error('sync boom');
    },
  });
  assert.equal(plain.ok, false);
  assert.equal(plain.reason, 'failed');
  assert.equal(broker.peek('cam-2').failures, 1);
});

test('onAttempt reports each finished attempt, and its own errors are ignored', async () => {
  const clock = fakeClock();
  const attempts = [];
  const broker = createFrameBroker({
    now: clock.now,
    onAttempt: (payload) => {
      attempts.push(payload);
      throw new Error('observer failed');
    },
  });
  const bad = async (report) => {
    clock.t += 7;
    report({ ok: false, reason: 'http', status: 503 });
    return null;
  };
  const result = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: bad,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(attempts, [
    {
      cameraId: 'cam-1',
      ok: false,
      reason: 'http',
      status: 503,
      failures: 1,
      lastOkAt: undefined,
      nextRetryAt: clock.t + 10_000,
      latencyMs: 7,
    },
  ]);
  const good = await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: goodFetch(),
  });
  assert.equal(good.ok, true);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].ok, true);
  assert.equal(attempts[1].failures, 0);
  assert.equal(attempts[1].lastOkAt, clock.t);
  assert.equal(attempts[1].nextRetryAt, 0);
  const silent = async () => null;
  await broker.request({ cameraId: 'cam-1', url: URL_A, fetchFrame: silent });
  assert.equal(attempts[2].reason, 'failed');
  assert.equal(attempts[2].failures, 1);
});

test('peek reports the camera record without changing it', async () => {
  const clock = fakeClock();
  const broker = createFrameBroker({ now: clock.now });
  assert.equal(broker.peek('cam-1'), null);
  await broker.request({
    cameraId: 'cam-1',
    url: URL_A,
    fetchFrame: goodFetch(),
  });
  const peek = broker.peek('cam-1');
  assert.deepEqual(Object.keys(peek).sort(), [
    'failures',
    'frameAt',
    'lastOkAt',
    'latencyMs',
    'nextRetryAt',
  ]);
  assert.deepEqual(broker.stats(), { held: 1, bytes: 3, cameras: 1 });
});

test('a camera is logged on its first failure and then once per five minutes', () => {
  const clock = fakeClock();
  const lines = [];
  const log = createFrameFailureLog({
    now: clock.now,
    log: (line) => lines.push(line),
  });
  const note = () =>
    log.note({
      cameraId: 'cam-1',
      pack: 'tfl',
      reason: 'http',
      status: 503,
      failures: lines.length + 1,
    });
  note();
  assert.deepEqual(lines, [
    '[CCTV] camera frame unavailable: id=cam-1 pack=tfl reason=http-503 failures=1',
  ]);
  clock.at(1000);
  note();
  clock.at(299_999);
  note();
  assert.equal(lines.length, 1);
  clock.at(300_000);
  note();
  assert.equal(lines.length, 2);
  log.note({ cameraId: 'cam-2', pack: 'ohio', reason: 'timeout', failures: 3 });
  assert.equal(
    lines[2],
    '[CCTV] camera frame unavailable: id=cam-2 pack=ohio reason=timeout failures=3',
  );
});

test('ids are cleaned and no line contains a slash-slash', () => {
  const lines = [];
  const log = createFrameFailureLog({
    now: () => 0,
    log: (line) => lines.push(line),
  });
  log.note({
    cameraId: 'a\nb https://x/y?key=1',
    pack: 'p/q r',
    reason: 'exception-Type Error',
    failures: 1,
  });
  log.note({
    cameraId: 'z'.repeat(200),
    pack: 'w'.repeat(100),
    reason: 'r'.repeat(100),
    failures: 1,
  });
  assert.equal(
    lines[0],
    '[CCTV] camera frame unavailable: id=a?b?https:??x?y?key?1 pack=p?q?r reason=exception-Type?Error failures=1',
  );
  assert.ok(lines[1].includes(`id=${'z'.repeat(80)} `));
  assert.ok(lines[1].includes(`pack=${'w'.repeat(40)} `));
  assert.ok(lines[1].includes(`reason=${'r'.repeat(40)} `));
  for (const line of lines) {
    assert.ok(!line.includes('//'), line);
    assert.ok(!line.includes('\n'), line);
  }
});

test('a burst is cut off with one notice', () => {
  const clock = fakeClock();
  const lines = [];
  const log = createFrameFailureLog({
    now: clock.now,
    log: (line) => lines.push(line),
  });
  for (let i = 1; i <= 25; i += 1) {
    clock.at(i * 100);
    log.note({
      cameraId: `cam-${i}`,
      pack: 'tfl',
      reason: 'http',
      status: 503,
      failures: 1,
    });
  }
  assert.equal(lines.length, 21);
  assert.equal(
    lines[19],
    '[CCTV] camera frame unavailable: id=cam-20 pack=tfl reason=http-503 failures=1',
  );
  assert.equal(
    lines[20],
    '[CCTV] more camera frames are unavailable; not listing them for 60 s',
  );
  clock.at(59_000);
  log.note({
    cameraId: 'cam-late',
    pack: 'tfl',
    reason: 'http',
    status: 503,
    failures: 1,
  });
  assert.equal(lines.length, 21);
  clock.at(100 + 60_000);
  log.note({
    cameraId: 'cam-after',
    pack: 'tfl',
    reason: 'http',
    status: 503,
    failures: 1,
  });
  assert.equal(lines.length, 22);
  assert.match(lines[21], /id=cam-after /);
});

test('a broken log sink never throws into the caller', () => {
  const log = createFrameFailureLog({
    now: () => 0,
    log: () => {
      throw new Error('sink failed');
    },
  });
  assert.doesNotThrow(() =>
    log.note({ cameraId: 'cam-1', pack: 'tfl', reason: 'http', failures: 1 }),
  );
});
