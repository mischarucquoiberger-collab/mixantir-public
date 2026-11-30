// src/ui/cctvFrameWatchdog.test.mjs
// C7: the panel's picture request is marked slow after 3 s and given up after
// 20 s; the 1 Hz ticker re-words the badge and note from the layer's feed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CctvControls } from './cctvControls.js';
import { EMPTY_CCTV_FRAME } from './cctvFrames.js';

const NOW = 1_800_000_000_000;

function element() {
  const classes = new Set();
  return {
    dataset: {},
    src: '',
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    },
    classList: {
      add(...values) {
        values.forEach((value) => classes.add(value));
      },
      remove(...values) {
        values.forEach((value) => classes.delete(value));
      },
      contains(value) {
        return classes.has(value);
      },
      toggle(value, enabled) {
        if (enabled) classes.add(value);
        else classes.delete(value);
      },
    },
  };
}

function fixture(t, { clock = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const time = { now: NOW };
  if (clock) t.mock.method(Date, 'now', () => time.now);
  const prior = globalThis.Image;
  const requests = [];
  globalThis.Image = class {
    constructor() {
      requests.push(this);
    }
    removeAttribute(name) {
      this.removed = name;
    }
  };
  t.after(() => {
    globalThis.Image = prior;
  });
  const controls = new CctvControls({
    elements: { _cctvFrame: element(), _cctvFrameWrap: element() },
    cctv: {},
    actions: { isEnabled: () => true },
  });
  t.after(() => controls.destroy());
  return { controls, requests, time };
}

test('a picture still loading after 3 s is marked slow', (t) => {
  const { controls } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  t.mock.timers.tick(2999);
  assert.equal(controls._frame.slow, false);
  t.mock.timers.tick(1);
  assert.equal(controls._frame.slow, true);
  assert.equal(controls._frame.loading, true);
});

test('a picture that never settles is given up after 20 s, and the next one loads', (t) => {
  const { controls, requests } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  t.mock.timers.tick(20_000);
  assert.equal(controls._frame.loading, false);
  assert.equal(controls._frame.error, true);
  assert.equal(controls._frame.slow, false);
  assert.equal(requests[0].onload, null);
  assert.equal(requests[0].removed, 'src');
  controls._queueCctvFrame('b.jpg', 'a', false);
  assert.equal(requests.length, 2);
  requests[1].onload();
  assert.equal(controls._frame.src, 'b.jpg');
  assert.equal(controls._frame.error, false);
});

test('a load after the deadline cannot land', (t) => {
  const { controls, requests } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  const late = requests[0].onload;
  t.mock.timers.tick(20_000);
  late();
  assert.equal(controls._frame.hasFrame, false);
  assert.equal(controls._frame.error, true);
});

test('settling in time leaves no timer', (t) => {
  const { controls, requests } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  t.mock.timers.tick(1000);
  requests[0].onload();
  t.mock.timers.tick(60_000);
  assert.equal(controls._frame.error, false);
  assert.equal(controls._frame.slow, false);
  assert.equal(controls._frame.hasFrame, true);
});

test('a newer request takes over the timers and does not cancel the older request', (t) => {
  const { controls, requests } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  t.mock.timers.tick(2000);
  controls._queueCctvFrame('b.jpg', 'a', false);
  assert.equal(requests[0].removed, undefined);
  t.mock.timers.tick(1000);
  assert.equal(controls._frame.slow, false);
  t.mock.timers.tick(2000);
  assert.equal(controls._frame.slow, true);
});

test('a stale settle does not disarm the current request', (t) => {
  const { controls } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  const token = controls._cctvFrameRequestToken;
  controls._queueCctvFrame('b.jpg', 'a', false);
  controls._settleCctvFrame(token, 'a.jpg', true);
  assert.equal(controls._frame.loading, true);
  t.mock.timers.tick(20_000);
  assert.equal(controls._frame.error, true);
  assert.equal(controls._frame.loading, false);
});

test('clearing and destroying leave no timer', (t) => {
  const { controls } = fixture(t);
  controls._queueCctvFrame('a.jpg', 'a', true);
  controls._clearCctvFrame();
  t.mock.timers.tick(60_000);
  for (const [key, value] of Object.entries(EMPTY_CCTV_FRAME)) {
    assert.equal(controls._frame[key], value, key);
  }
  controls._queueCctvFrame('a.jpg', 'a', true);
  controls.destroy();
  assert.doesNotThrow(() => t.mock.timers.tick(60_000));
  assert.equal(controls._frame.error, false);
});

test('the layer hears of every settled picture', (t) => {
  const { controls, requests } = fixture(t);
  const seen = [];
  controls.cctv = { noteFrameSettled: (id) => seen.push(id) };
  controls._queueCctvFrame('a.jpg', 'a', true);
  requests[0].onload();
  controls._queueCctvFrame('a2.jpg', 'a', false);
  requests[1].onerror();
  assert.deepEqual(seen, ['a', 'a']);
});

test('the first picture and the newest picture each keep their time', (t) => {
  const { controls, requests, time } = fixture(t, { clock: true });
  controls._queueCctvFrame('a.jpg', 'a', true);
  requests[0].onload();
  assert.equal(controls._frame.loadedAt, NOW);
  assert.equal(controls._frame.shownAt, NOW);
  time.now = NOW + 10_000;
  controls._queueCctvFrame('a2.jpg', 'a', false);
  requests[1].onload();
  assert.equal(controls._frame.loadedAt, NOW + 10_000);
  assert.equal(controls._frame.shownAt, NOW);
  controls._queueCctvFrame('b.jpg', 'b', true);
  assert.equal(controls._frame.loadedAt, 0);
  assert.equal(controls._frame.shownAt, 0);
});

function liveFeedSetup(controls, time, frameAt) {
  controls.cctv = {
    getActiveFeed: () => ({
      id: 'a',
      sourceKind: 'snapshot',
      sourceStatus: 'ok',
      frameState: 'live',
      frameAt,
      // Contract C3: the picture's own age (here as old as the fetch).
      pictureAt: frameAt,
      pictureAgeSource: 'last-modified',
    }),
  };
  controls._frame = {
    ...EMPTY_CCTV_FRAME,
    cameraId: 'a',
    hasFrame: true,
    loadedAt: time.now,
    shownAt: time.now - 60_000,
  };
}

test('the freshest feed wins', (t) => {
  const { controls, time } = fixture(t, { clock: true });
  liveFeedSetup(controls, time, time.now - 1000);
  const shown = { id: 'a', sourceKind: 'x', sourceStatus: 'unknown' };
  controls._syncCctvSourceBadge(shown, true);
  assert.equal(controls.store.sourceBadge.label, 'SNAPSHOT · 1 s ago');
  assert.equal(controls.store.sourceBadge.tone, '');
  assert.equal(controls.store.sourceBadge.state, 'ready');
  assert.equal(controls.store.feed.note, '');
  controls.cctv = {
    getActiveFeed: () => ({
      id: 'other',
      sourceKind: 'snapshot',
      frameState: 'live',
    }),
  };
  controls._syncCctvSourceBadge(shown, true);
  assert.equal(controls.store.sourceBadge.label, 'X · UNKNOWN');
});

test("a tick re-words the picture's age from the layer feed", (t) => {
  const { controls, time } = fixture(t, { clock: true });
  liveFeedSetup(controls, time, NOW - 4000);
  controls._cctvState = {
    enabled: true,
    activeCameraId: 'a',
    activeCamera: { id: 'a', sourceKind: 'snapshot', sourceStatus: 'ok' },
  };
  controls._syncCctvFeedTicker(true);
  assert.ok(controls._cctvFeedTicker);
  time.now = NOW + 1000;
  t.mock.timers.tick(1000);
  assert.equal(controls.store.sourceBadge.label, 'SNAPSHOT · 5 s ago');
  assert.equal(controls.store.feed.label, 'SNAPSHOT · 5 s ago');
  time.now = NOW + 3000;
  t.mock.timers.tick(1000);
  assert.equal(controls.store.sourceBadge.label, 'SNAPSHOT · 7 s ago');
  // Published only when a word changes: the same second publishes nothing.
  const badge = controls.store.sourceBadge;
  t.mock.timers.tick(1000);
  assert.equal(controls.store.sourceBadge, badge);
});

test('a tick with no layer feed for the shown camera publishes nothing', (t) => {
  const { controls } = fixture(t);
  const cases = [
    {},
    { getActiveFeed: () => null },
    { getActiveFeed: () => ({ id: 'other' }) },
  ];
  for (const cctv of cases) {
    controls.cctv = cctv;
    controls._cctvState = {
      enabled: true,
      activeCameraId: 'a',
      activeCamera: { id: 'a', sourceKind: 'snapshot', sourceStatus: 'ok' },
    };
    // Publish a badge by hand, the way scripts/qa-status-badges.mjs does.
    const real = controls._frame;
    controls._frame = { ...real, loading: true };
    controls._syncCctvSourceBadge(controls._cctvState.activeCamera, true);
    controls._frame = real;
    assert.equal(controls.store.sourceBadge.state, 'loading');
    controls._syncCctvFeedTicker(true);
    t.mock.timers.tick(3000);
    assert.equal(controls.store.sourceBadge.state, 'loading');
    controls._syncCctvFeedTicker(false);
  }
});

test('the ticker stops', (t) => {
  const { controls } = fixture(t);
  let calls = 0;
  controls.cctv = {
    getActiveFeed: () => {
      calls += 1;
      return null;
    },
  };
  controls._cctvState = {
    enabled: true,
    activeCameraId: 'a',
    activeCamera: { id: 'a' },
  };
  controls._syncCctvFeedTicker(true);
  controls._syncCctvFeedTicker(false);
  assert.equal(controls._cctvFeedTicker, null);
  controls._syncCctvFeedTicker(true);
  controls.destroy();
  assert.equal(controls._cctvFeedTicker, null);
  calls = 0;
  t.mock.timers.tick(5000);
  assert.equal(calls, 0);
});

// Final round, point C (scripts/qa-cctv-states.mjs check 7 failed once): the
// panel starts each refresh from a layer notification, so a request's 20 s
// deadline and the notification 20 s later fall in the same moment. The hung
// request must be given up at its deadline, with the older picture kept, and
// the refresh that comes right after must load: the given-up state may then
// be on screen for only milliseconds, but it is published.
test('a hung picture is given up at its deadline even when the next refresh comes the same moment', (t) => {
  const { controls, requests, time } = fixture(t, { clock: true });
  controls.actions = { isEnabled: () => true, setPanelCollapsed() {} };
  const published = [];
  const setFrame = controls.store.setFrame;
  controls.store.setFrame = (frame) => {
    published.push(frame);
    setFrame(frame);
  };
  const camera = { id: 'a', sourceKind: 'snapshot', sourceStatus: 'ok' };
  const render = (ts) =>
    controls._renderCctvState({
      enabled: true,
      count: 1,
      cameraIndex: [camera],
      activeCameraId: 'a',
      activeCamera: { ...camera, frameUrl: `a.jpg?ts=${ts}` },
    });
  const wait = (ms) => {
    time.now += ms;
    t.mock.timers.tick(ms);
  };

  render(1);
  requests[0].onload();
  assert.equal(controls._frame.src, 'a.jpg?ts=1');
  wait(10_000);
  render(2);
  assert.equal(requests.length, 2);
  const late = requests[1].onload;
  // The notification 10 s later waits for the pending picture.
  wait(10_000);
  render(3);
  assert.equal(requests.length, 2);
  wait(9_999);
  assert.equal(controls._frame.loading, true);
  assert.equal(controls._frame.error, false);
  published.length = 0;
  wait(1);
  // Given up at exactly 20 s: the older picture stays.
  assert.deepEqual(
    published.map(({ loading, error, hasFrame, src }) => ({
      loading,
      error,
      hasFrame,
      src,
    })),
    [{ loading: false, error: true, hasFrame: true, src: 'a.jpg?ts=1' }],
  );
  assert.equal(requests[1].onload, null);
  assert.equal(requests[1].removed, 'src');
  // The next notification in the same moment starts the next picture.
  render(4);
  assert.equal(requests.length, 3);
  assert.equal(controls._frame.currentSrc, 'a.jpg?ts=4');
  assert.equal(controls._frame.src, 'a.jpg?ts=1');
  // The abandoned answer arriving late cannot replace anything.
  late();
  assert.equal(controls._frame.src, 'a.jpg?ts=1');
  assert.equal(controls._frame.loading, true);
  requests[2].onload();
  assert.equal(controls._frame.src, 'a.jpg?ts=4');
  assert.equal(controls._frame.error, false);
  assert.equal(controls._frame.loading, false);
});

// Design task 5: when the layer says the active still's next picture is due
// (its early frame URL), the 1 Hz tick asks for it then, once, and never for
// another camera, over a request still on its way, or for live video.
test('a tick asks for the early frame once the next picture is due', (t) => {
  const { controls, requests, time } = fixture(t, { clock: true });
  let early = '';
  const layer = (fields = {}) => ({
    getActiveFeed: () => ({
      id: 'a',
      sourceKind: 'snapshot',
      sourceStatus: 'ok',
      frameState: 'live',
      earlyFrameUrl: early,
      ...fields,
    }),
  });
  controls.cctv = layer();
  controls._cctvState = {
    enabled: true,
    activeCameraId: 'a',
    activeCamera: { id: 'a', sourceKind: 'snapshot', frameUrl: 'a.jpg?ts=1' },
  };
  controls._queueCctvFrame('a.jpg?ts=1', 'a', true);
  requests[0].onload();
  assert.equal(controls._frame.currentSrc, 'a.jpg?ts=1');
  controls._syncCctvFeedTicker(true);
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 1, 'nothing due yet');
  early = 'a.jpg?ts=0p5';
  time.now = NOW + 2000;
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 2);
  assert.equal(controls._frame.currentSrc, 'a.jpg?ts=0p5');
  // The same early URL again asks nothing more, loading or loaded.
  t.mock.timers.tick(1000);
  requests[1].onload();
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 2);
  // Never for another camera's feed or for video.
  early = 'a.jpg?ts=0p9';
  controls.cctv = layer({ id: 'b' });
  t.mock.timers.tick(1000);
  controls.cctv = layer();
  controls._cctvState.activeCamera = { id: 'a', isVideo: true };
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 2);
});
