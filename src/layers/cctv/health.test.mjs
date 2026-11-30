import test from 'node:test';
import assert from 'node:assert/strict';
import { createHealth, parseHealthRow } from './health.js';

function safeNumber(value, fallback = NaN) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function makeState(overrides = {}) {
  return {
    _lastHealthSyncAt: 0,
    _healthById: new Map(),
    _sourceAbort: null,
    _enabled: true,
    _activeCameraId: 'a',
    _healthFollowUpTimer: 0,
    ...overrides,
  };
}

function makeHealth(state, getHealth) {
  return createHealth({
    state,
    services: {},
    parts: { model: { safeNumber } },
    source: { getHealth },
  });
}

test("a row keeps today's five fields", () => {
  assert.deepEqual(
    parseHealthRow(
      {
        id: 'a',
        status: 'OK',
        sourceKind: 'Snapshot',
        label: 'L',
        message: 'M',
        updatedAt: 5,
      },
      1000,
    ),
    {
      status: 'ok',
      sourceKind: 'snapshot',
      label: 'L',
      message: 'M',
      updatedAt: 5,
      state: '',
      staleReason: '',
      frameAt: null,
      lastOkAt: null,
      retryAt: null,
      failures: 0,
      latencyMs: null,
      still: {
        kind: 'snapshot',
        state: '',
        staleReason: '',
        frameAt: null,
        lastOkAt: null,
        retryAt: null,
        failures: 0,
        pictureAt: null,
        pictureAgeSource: '',
        periodMs: null,
        nextDueAt: null,
        seenAt: 1000,
      },
    },
  );
  const video = parseHealthRow({ id: 'a', feedType: 'HLS' }, 1000);
  assert.equal(video.sourceKind, 'hls');
  assert.equal(video.status, 'unknown');
  assert.equal(video.updatedAt, 1000);
  assert.equal(video.still, null);
});

test('a frame age becomes a time on this clock', () => {
  const row = parseHealthRow(
    {
      sourceKind: 'snapshot',
      state: 'stale',
      staleReason: 'failed',
      frameAgeMs: 43400,
    },
    1_000_000,
  );
  assert.equal(row.state, 'stale');
  assert.equal(row.staleReason, 'failed');
  assert.equal(row.frameAt, 956600);
  assert.equal(
    parseHealthRow({ state: 'live', staleReason: 'pending' }, 1).staleReason,
    '',
  );
  assert.equal(
    parseHealthRow({ state: 'stale', staleReason: 'other' }, 1).staleReason,
    '',
  );
});

test('server times move to this clock when the server tells its time', () => {
  const row = parseHealthRow(
    { nextRetryAt: 5_020_000, lastOkAt: 4_870_000 },
    1_000_000,
    5_000_000,
  );
  assert.equal(row.retryAt, 1_020_000);
  assert.equal(row.lastOkAt, 870_000);
  assert.equal(
    parseHealthRow({ nextRetryAt: 1_020_000 }, 1_000_000).retryAt,
    1_020_000,
  );
  assert.equal(
    parseHealthRow({ lastOkAt: 5_000_500 }, 1_000_000, 5_000_000).lastOkAt,
    1_000_000,
  );
});

test('odd values are dropped', () => {
  const row = parseHealthRow(
    {
      state: 'weird',
      frameAgeMs: -5,
      failures: 'x',
      nextRetryAt: 'soon',
      latencyMs: -1,
      lastOkAt: 0,
    },
    1000,
  );
  assert.equal(row.state, '');
  assert.equal(row.frameAt, null);
  assert.equal(row.failures, 0);
  assert.equal(row.retryAt, null);
  assert.equal(row.latencyMs, null);
  assert.equal(row.lastOkAt, null);
  for (const nextRetryAt of [999_999, 1_000_000, 1_600_001]) {
    assert.equal(
      parseHealthRow({ nextRetryAt }, 1_000_000).retryAt,
      null,
      String(nextRetryAt),
    );
  }
  assert.equal(
    parseHealthRow({ nextRetryAt: 1_600_000 }, 1_000_000).retryAt,
    1_600_000,
  );
  assert.equal(parseHealthRow({ failures: 2.5 }, 1).failures, 0);
});

test('a stream row keeps what the last still row said', () => {
  const first = parseHealthRow(
    {
      sourceKind: 'snapshot',
      status: 'ok',
      state: 'live',
      frameAgeMs: 2000,
      failures: 0,
    },
    1_000_000,
    1_000_000,
  );
  const second = parseHealthRow(
    {
      sourceKind: 'fallback',
      status: 'degraded',
      state: 'offline',
      message: 'Live HLS unavailable',
    },
    1_004_000,
    1_004_000,
    first,
  );
  assert.equal(second.sourceKind, 'fallback');
  assert.equal(second.state, 'offline');
  assert.equal(second.frameAt, null);
  assert.deepEqual(second.still, {
    kind: 'snapshot',
    state: 'live',
    staleReason: '',
    frameAt: 998000,
    lastOkAt: null,
    retryAt: null,
    failures: 0,
    pictureAt: null,
    pictureAgeSource: '',
    periodMs: null,
    nextDueAt: null,
    seenAt: 1000000,
  });
  const third = parseHealthRow(
    { sourceKind: 'synthetic', status: 'degraded', state: 'offline' },
    1_010_000,
    1_010_000,
    second,
  );
  assert.equal(third.still.kind, 'synthetic');
  assert.equal(third.still.seenAt, 1010000);
  assert.equal(
    parseHealthRow({ sourceKind: 'live', status: 'ok', state: 'live' }, 5)
      .still,
    null,
  );
});

test('a read fills the map with the new fields', async () => {
  const state = makeState();
  let answer = {
    cameras: [
      {
        id: 'a',
        status: 'degraded',
        sourceKind: 'snapshot',
        state: 'stale',
        staleReason: 'failed',
        frameAgeMs: 1000,
        failures: 2,
      },
    ],
    now: 7,
  };
  const { syncHealthState } = makeHealth(state, async () => answer);
  await syncHealthState(true);
  const entry = state._healthById.get('a');
  assert.equal(entry.state, 'stale');
  assert.equal(entry.staleReason, 'failed');
  assert.equal(entry.failures, 2);
  assert.ok(Number.isFinite(entry.frameAt));
  assert.equal(entry.still.kind, 'snapshot');
  answer = {
    cameras: [
      {
        id: 'a',
        status: 'degraded',
        sourceKind: 'fallback',
        state: 'offline',
      },
    ],
    now: 8,
  };
  await syncHealthState(true);
  const next = state._healthById.get('a');
  assert.equal(next.sourceKind, 'fallback');
  assert.equal(next.still.state, 'stale');
});

test('a health request that never answers is given up after 8 s and the old map stays', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = makeState();
  const before = state._healthById;
  const { syncHealthState } = makeHealth(
    state,
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  let settled = false;
  const running = syncHealthState(true).then(() => {
    settled = true;
  });
  t.mock.timers.tick(7999);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  // Bounded flush: setImmediate is not mocked here, so a late deadline fails
  // the test instead of leaving `running` pending and the file hanging.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, true);
  assert.equal(state._healthById, before);
  await running;
});

test("the layer's own signal still cancels", async () => {
  const state = makeState({ _sourceAbort: new AbortController() });
  let received = null;
  const { syncHealthState } = makeHealth(
    state,
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        received = signal;
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const running = syncHealthState(true);
  assert.ok(received);
  assert.equal(received.aborted, false);
  state._sourceAbort.abort();
  assert.equal(received.aborted, true);
  await running;
});

test('a settled picture of the active camera asks once more, quietly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = makeState();
  let calls = 0;
  const { noteFrameSettled } = makeHealth(state, async () => {
    calls += 1;
    return { cameras: [] };
  });
  noteFrameSettled('a');
  noteFrameSettled('a');
  noteFrameSettled('a');
  t.mock.timers.tick(399);
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  await Promise.resolve();
  assert.equal(state._healthFollowUpTimer, 0);
});

test("the follow-up read leaves the tick's gate alone", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = makeState({ _lastHealthSyncAt: 12345 });
  let calls = 0;
  const { noteFrameSettled } = makeHealth(state, async () => {
    calls += 1;
    return { cameras: [{ id: 'a', status: 'ok' }] };
  });
  noteFrameSettled('a');
  t.mock.timers.tick(400);
  assert.equal(calls, 1);
  await new Promise((resolve) => setImmediate(resolve));
  // The read landed, and the next tick's own read is not pushed back.
  assert.equal(state._healthById.has('a'), true);
  assert.equal(state._lastHealthSyncAt, 12345);
});

test('other cameras and a disabled layer ask nothing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const getHealth = async () => {
    calls += 1;
    return { cameras: [] };
  };
  const state = makeState();
  const health = makeHealth(state, getHealth);
  health.noteFrameSettled('b');
  const off = makeState({ _enabled: false });
  makeHealth(off, getHealth).noteFrameSettled('a');
  t.mock.timers.tick(1000);
  assert.equal(calls, 0);
  // A follow-up that was waiting when the layer went off asks nothing.
  health.noteFrameSettled('a');
  state._enabled = false;
  t.mock.timers.tick(1000);
  assert.equal(calls, 0);
});
