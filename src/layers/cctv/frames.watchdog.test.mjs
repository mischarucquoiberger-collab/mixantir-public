// src/layers/cctv/frames.watchdog.test.mjs
// C5: the monitor plane's still request has a 20 s deadline, and its
// placeholder says what it is waiting for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrames } from './frames.js';

const T0 = 1_800_000_000_000;

function harness({ healthById = new Map() } = {}) {
  const counts = { safeNumber: 0 };
  function safeNumber(value, fallback = NaN) {
    counts.safeNumber += 1;
    if (value == null || typeof value === 'boolean') return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  const frames = createFrames({
    state: { _healthById: healthById, _activeCameraId: 'cam' },
    services: {},
    parts: { model: { safeNumber }, projection: { setPlaneSource() {} } },
    source: {
      getFrameUrl: () => '/api/cctv/frame/cam?ts=1&lastGood=1',
      getMediaUrl: () => '',
    },
  });
  return { frames, counts };
}

function fakeCtx() {
  const texts = [];
  return {
    texts,
    fillStyle: null,
    strokeStyle: null,
    lineWidth: 0,
    font: '',
    clearRect() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    strokeRect() {},
    fillText(text) {
      texts.push(text);
    },
  };
}

function useClock(t, start = T0) {
  const clock = { now: start };
  t.mock.method(Date, 'now', () => clock.now);
  return clock;
}

function withDocument(t, value) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const before = globalThis.document;
  globalThis.document = value;
  t.after(() => {
    if (had) globalThis.document = before;
    else delete globalThis.document;
  });
}

test('a still that never settles is asked again after 20 s', (t) => {
  const clock = useClock(t);
  const { frames } = harness();
  const runtime = {
    mode: 'image',
    image: {},
    imageLoading: true,
    imageRequestedAt: T0,
    lastImageRefreshAt: T0,
  };
  const record = { camera: { id: 'cam' }, projection: runtime };
  clock.now = T0 + 19_999;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined);
  clock.now = T0 + 20_000;
  frames.refreshProjectionImage(record);
  assert.ok(String(runtime.image.src).startsWith('/api/cctv/frame/cam?'));
  assert.ok(String(runtime.image.src).includes('&projTs='));
  assert.equal(runtime.imageLoading, true);
  assert.equal(runtime.imageRequestedAt, T0 + 20_000);
  assert.equal(runtime.imageFailed, true);
});

test('a pending still with no start time is left alone', (t) => {
  const clock = useClock(t);
  const { frames, counts } = harness();
  const runtime = {
    mode: 'image',
    image: {},
    imageLoading: true,
    lastImageRefreshAt: T0,
  };
  const record = { camera: { id: 'cam' }, projection: runtime };
  clock.now = T0 + 10 ** 9;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined);
  assert.equal(runtime.imageLoading, true);
  assert.equal(counts.safeNumber, 0);
});

test("a provider's minimum still applies after the deadline", (t) => {
  const clock = useClock(t);
  const { frames } = harness();
  const runtime = {
    mode: 'image',
    image: {},
    imageLoading: true,
    imageRequestedAt: T0,
    lastImageRefreshAt: T0,
  };
  const record = {
    camera: { id: 'cam', frameRefreshMs: 60000 },
    projection: runtime,
  };
  clock.now = T0 + 20_000;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.imageLoading, false);
  assert.equal(runtime.image.src, undefined);
  clock.now = T0 + 60_000;
  frames.refreshProjectionImage(record);
  assert.ok(String(runtime.image.src).startsWith('/api/cctv/frame/cam?'));
});

test('a hidden page asks nothing', (t) => {
  const clock = useClock(t);
  withDocument(t, { hidden: true });
  const { frames } = harness();
  const runtime = {
    mode: 'image',
    image: {},
    imageLoading: true,
    imageRequestedAt: T0,
    lastImageRefreshAt: T0,
  };
  const record = { camera: { id: 'cam' }, projection: runtime };
  clock.now = T0 + 20_000;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined);
  frames.refreshProjectionImage(record, true);
  assert.ok(String(runtime.image.src).startsWith('/api/cctv/frame/cam?'));
});

function placeholderRuntime(ctx, overrides) {
  return {
    mode: 'image',
    ctx,
    image: {},
    imageReady: false,
    imageLoading: false,
    imageFailed: false,
    lastImageRefreshAt: T0,
    drawnImageStamp: -1,
    lastPlaceholderPaintAt: 0,
    ...overrides,
  };
}

test('the placeholder says CONNECTING while the first still loads', (t) => {
  const clock = useClock(t);
  const { frames } = harness();
  const ctx = fakeCtx();
  const runtime = placeholderRuntime(ctx, {
    imageLoading: true,
    imageRequestedAt: T0,
  });
  clock.now = T0 + 1000;
  frames.drawProjectionFrame({ camera: { id: 'cam' }, projection: runtime });
  assert.equal(ctx.texts.at(-1), 'CONNECTING');
});

test('it says the frame is unavailable when the first still got no answer', (t) => {
  const clock = useClock(t);
  const { frames } = harness();
  const ctx = fakeCtx();
  const runtime = placeholderRuntime(ctx, {
    imageLoading: false,
    imageFailed: true,
  });
  clock.now = T0 + 1000;
  frames.drawProjectionFrame({ camera: { id: 'cam' }, projection: runtime });
  assert.equal(ctx.texts.at(-1), 'FRAME · UNAVAILABLE · RETRY PENDING');
});

test('with neither, it prints what it printed before', (t) => {
  const clock = useClock(t);
  clock.now = T0 + 1000;
  {
    const { frames } = harness({
      healthById: new Map([['cam', { message: 'Upstream unavailable' }]]),
    });
    const ctx = fakeCtx();
    const runtime = placeholderRuntime(ctx, {});
    frames.drawProjectionFrame({ camera: { id: 'cam' }, projection: runtime });
    assert.equal(ctx.texts.at(-1), 'UPSTREAM UNAVAILABLE');
  }
  {
    const { frames } = harness();
    const ctx = fakeCtx();
    const runtime = placeholderRuntime(ctx, {});
    frames.drawProjectionFrame({
      camera: { id: 'cam', feedType: 'image' },
      projection: runtime,
    });
    assert.equal(ctx.texts.at(-1), 'IMAGE');
  }
});

test('a video runtime waiting for its stream says CONNECTING', (t) => {
  const clock = useClock(t);
  clock.now = T0 + 1000;
  const { frames } = harness();
  const ctx = fakeCtx();
  const runtime = placeholderRuntime(ctx, {
    mode: 'video',
    video: { readyState: 0, videoWidth: 0, videoHeight: 0 },
  });
  frames.drawProjectionFrame({
    camera: { id: 'cam', feedType: 'hls' },
    projection: runtime,
  });
  assert.equal(ctx.texts.at(-1), 'CONNECTING');
});

// Design task 5: the active camera's early request (record.frameEarly, made
// by the presentation when its next picture is due) refreshes the plane too,
// once, never sooner than 2 s after the last request, never for idle cameras
// and never under a provider's own minimum.
test('the plane asks again at the early request, once', (t) => {
  const clock = useClock(t);
  const { frames } = harness();
  const runtime = {
    mode: 'image',
    image: {},
    imageLoading: false,
    lastImageRefreshAt: T0,
  };
  const record = { camera: { id: 'cam' }, projection: runtime };
  clock.now = T0 + 5500;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined, 'no early request yet');
  record.frameEarly = { key: 1, at: T0 + 5500 };
  frames.refreshProjectionImage(record);
  assert.ok(String(runtime.image.src).startsWith('/api/cctv/frame/cam?'));
  assert.equal(runtime.lastImageRefreshAt, T0 + 5500);
  runtime.image = {};
  runtime.imageLoading = false;
  clock.now = T0 + 9000;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined, 'once');
  // Too soon after the last request.
  runtime.lastImageRefreshAt = T0 + 9000;
  record.frameEarly = { key: 2, at: T0 + 10_000 };
  clock.now = T0 + 10_500;
  frames.refreshProjectionImage(record);
  assert.equal(runtime.image.src, undefined, '2 s gap');
  // An idle camera keeps its interval.
  const idle = {
    camera: { id: 'other' },
    projection: { mode: 'image', image: {}, lastImageRefreshAt: T0 },
    frameEarly: { key: 1, at: T0 + 5500 },
  };
  clock.now = T0 + 6000;
  frames.refreshProjectionImage(idle);
  assert.equal(idle.projection.image.src, undefined, 'idle');
  // A provider minimum still holds.
  const floored = {
    camera: { id: 'cam', frameRefreshMs: 60_000 },
    projection: { mode: 'image', image: {}, lastImageRefreshAt: T0 },
    frameEarly: { key: 1, at: T0 + 5500 },
  };
  frames.refreshProjectionImage(floored);
  assert.equal(floored.projection.image.src, undefined, 'floored');
});
