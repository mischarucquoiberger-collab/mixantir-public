// src/layers/cctv/projection.recovery.test.mjs
// C14 (stage 2): live video comes back. After a failure the runtime shows
// stills as before and a timer starts a probe, a new session behind them;
// when the probe plays it becomes the runtime's video again. Retries are
// bounded, parked while the camera is not shown, and wait for a visible page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjection } from './projection.js';
import {
  VIDEO_PROBE_STARTUP_TIMEOUT_MS,
  VIDEO_RECONNECT_MAX_MS,
  VIDEO_STALL_FAIL_MS,
} from './videoPlayback.js';

const START = 1_800_000_000_000;

function installGlobals(t, plays) {
  const hadDocument = Object.prototype.hasOwnProperty.call(
    globalThis,
    'document',
  );
  const beforeDocument = globalThis.document;
  const hadImage = Object.prototype.hasOwnProperty.call(globalThis, 'Image');
  const beforeImage = globalThis.Image;
  const fakeVideo = () => {
    const v = new EventTarget();
    Object.assign(v, {
      videoWidth: 640,
      videoHeight: 360,
      currentTime: 0,
      paused: false,
      ended: false,
      src: '',
      pause() {},
      load() {},
      removeAttribute() {},
      canPlayType: () => '',
      play() {
        plays.push(v);
        return Promise.resolve();
      },
    });
    return v;
  };
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? fakeVideo()
        : { width: 0, height: 0, getContext: () => null },
  };
  globalThis.Image = class {};
  t.after(() => {
    if (hadDocument) globalThis.document = beforeDocument;
    else delete globalThis.document;
    if (hadImage) globalThis.Image = beforeImage;
    else delete globalThis.Image;
  });
}

function setup(
  t,
  { feedType = 'hls', media = true, random = () => 0.5, hasStill = false } = {},
) {
  const plays = [];
  installGlobals(t, plays);
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: START,
  });
  const sessions = [];
  const stills = [];
  const notes = [];
  const attachVideo = (video, url, type, options) => {
    const s = { video, url, feedType: type, options, disposed: false };
    sessions.push(s);
    return {
      dispose() {
        s.disposed = true;
      },
      ready: Promise.resolve(),
    };
  };
  const record = {
    camera: { id: 'cam', name: 'Cam', feedType, ...(hasStill && { hasStill }) },
    projection: null,
    frustumGeometry: { halfW: 1, halfH: 1 },
    frustumPositions: {
      label: { x: 0, y: 0, z: 0 },
      capCenter: { x: 0, y: 0, z: 0 },
    },
  };
  const state = {
    _viewer: {},
    _enabled: true,
    _activeCameraId: 'cam',
    _showProjection: true,
    _records: [record],
    _projectionEntities: [],
    _projectionOverlayOwnerId: null,
    _cctvOverlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
    },
  };
  const parts = {
    model: {
      isBrowserOverlayCamera: () => false,
      normalizeFeedType: (v) => v,
      isVideoFeedType: (v) => v === 'hls' || v === 'mp4',
      planeOrientationFor: () => ({}),
    },
    frames: {
      paintProjectionPlaceholder() {},
      mediaUrlFor: () => '/api/cctv/media/cam?ts=1',
      refreshProjectionImage: (...args) => stills.push(args),
    },
    drawSets: { writePlane() {}, removePlane() {} },
    presentation: { notifyListeners: () => notes.push(1) },
    selection: { getActiveRecord: () => record },
  };
  const services = {
    render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    media: media ? { attachVideo, random } : { random },
  };
  const projection = createProjection({
    state,
    services,
    parts,
    source: {},
  });
  const tick = (ms) => t.mock.timers.tick(ms);
  const wait = (runtime) => runtime.recovery.nextAt - Date.now();
  const fallBack = () => {
    const runtime = projection.ensureProjectionRuntime(record);
    sessions[0].options.onFailure('fatal-error');
    return runtime;
  };
  const leave = () => {
    state._activeCameraId = 'other';
    projection.pauseInactiveProjectionFeeds('other');
  };
  const comeBack = () => {
    state._activeCameraId = 'cam';
    projection.pauseInactiveProjectionFeeds('cam');
  };
  /** Run the six probes of a series to their end, each failing to start. */
  const exhaust = (runtime) => {
    for (let probe = 1; probe <= 6; probe += 1) {
      tick(wait(runtime));
      sessions.at(-1).options.onFailure('startup-timeout');
    }
  };
  return {
    projection,
    record,
    state,
    sessions,
    stills,
    notes,
    plays,
    tick,
    wait,
    fallBack,
    leave,
    comeBack,
    exhaust,
  };
}

test('a failed stream shows stills and plans a retry in 5 s', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.liveState, 'connecting');
  const before = h.notes.length;
  h.sessions[0].options.onFailure('fatal-error');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.video, null);
  assert.equal(runtime.playback, null);
  assert.equal(runtime.fallbackFromVideo, true);
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.wait(runtime), 5000);
  assert.equal(h.stills.length, 1);
  assert.equal(h.stills[0][1], true, 'one forced still refresh');
  assert.ok(h.notes.length > before);
});

test('the reconnect waits take their spread from the injected source', (t) => {
  const low = setup(t, { random: () => 0 });
  const runtime = low.fallBack();
  assert.equal(low.wait(runtime), 4000, '5 s minus 20 %');
  low.tick(4000);
  low.sessions.at(-1).options.onFailure('startup-timeout');
  assert.equal(low.wait(runtime), 8000, '10 s minus 20 %');
});

test('the retry returns to video when it plays', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  assert.equal(h.sessions.length, 2);
  assert.notEqual(h.sessions[1].video, h.sessions[0].video);
  assert.equal(
    h.sessions[1].options.startupTimeoutMs,
    VIDEO_PROBE_STARTUP_TIMEOUT_MS,
  );
  assert.equal(h.sessions[0].options.startupTimeoutMs, undefined);
  assert.equal(h.sessions[1].url, '/api/cctv/media/cam?ts=1');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.recovery.nextAt, null);
  const before = h.notes.length;
  h.sessions[1].options.onState('playing');
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.video, h.sessions[1].video);
  assert.equal(runtime.liveState, 'playing');
  assert.equal(runtime.fallbackFromVideo, false);
  assert.equal(runtime.recovery, null);
  assert.equal(runtime.image, null);
  assert.equal(runtime.planeSource.video, h.sessions[1].video);
  assert.equal(h.notes.length, before + 1);
  assert.equal(h.sessions[1].disposed, false);
});

test('a probe that is still connecting or stalled changes nothing in front', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  const before = h.notes.length;
  h.sessions[1].options.onState('stalled');
  h.sessions[1].options.onState('recovering');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.notes.length, before);
});

test('retries wait 5, 10, 20, 40, 80 and 160 s, then stop', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  const waits = [h.wait(runtime)];
  for (let probe = 1; probe <= 6; probe += 1) {
    h.tick(waits.at(-1));
    assert.equal(h.sessions.length, probe + 1);
    h.sessions.at(-1).options.onFailure('startup-timeout');
    if (runtime.recovery) waits.push(h.wait(runtime));
  }
  assert.deepEqual(waits, [5000, 10000, 20000, 40000, 80000, 160000]);
  assert.equal(runtime.liveState, 'down');
  assert.equal(runtime.recovery, null);
  h.tick(3_600_000);
  h.projection.pauseInactiveProjectionFeeds('cam');
  h.tick(3_600_000);
  assert.equal(h.sessions.length, 7);
  assert.equal(runtime.liveState, 'down');
});

test('the wait starts again from 5 s only after healthy playback', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  h.sessions[1].options.onState('playing');
  h.sessions[1].options.onFailure('stalled');
  assert.equal(runtime.mode, 'image');
  assert.equal(h.wait(runtime), 10000);
  h.tick(10000);
  h.sessions[2].options.onState('playing');
  h.sessions[2].options.onHealthy();
  h.sessions[2].options.onFailure('stalled');
  assert.equal(h.wait(runtime), 5000);
});

test('only one probe runs at a time', (t) => {
  const h = setup(t);
  h.fallBack();
  h.tick(5000);
  h.tick(600_000);
  assert.equal(h.sessions.length, 2);
  assert.equal(h.sessions[1].disposed, false, 'the one probe is open');
});

test('an unsupported stream is not retried', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onFailure('unsupported');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.liveState, 'down');
  assert.equal(runtime.recovery, null);
  h.tick(600_000);
  h.leave();
  h.comeBack();
  h.tick(600_000);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.liveState, 'down');
});

test('a probe that finds the stream unsupported ends the series', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  h.sessions[1].options.onFailure('unsupported');
  assert.equal(runtime.liveState, 'down');
  assert.equal(runtime.recovery, null);
  assert.equal(runtime.videoUnsupported, true);
  h.leave();
  h.comeBack();
  h.tick(600_000);
  assert.equal(h.sessions.length, 2);
});

test('leaving the camera, or switching the layer off, keeps its stills and parks the retries', (t) => {
  const ways = [
    (h) => h.leave(),
    (h) => {
      h.state._enabled = false;
      h.projection.pauseInactiveProjectionFeeds(null);
    },
  ];
  for (const away of ways) {
    const h = setup(t);
    const runtime = h.fallBack();
    h.tick(2000);
    away(h);
    assert.equal(h.record.projection, runtime);
    assert.equal(runtime.disposed, false);
    assert.equal(runtime.recovery, null);
    assert.equal(runtime.mode, 'image');
    h.tick(600_000);
    assert.equal(h.sessions.length, 1);
    t.mock.timers.reset();
  }
});

test('a retry that comes due after the camera was left parks itself', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  // The camera changes without a pass over the feeds yet.
  h.state._activeCameraId = 'other';
  h.tick(5000);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.recovery, null);
  assert.equal(runtime.recoveryParked, true);
  h.state._activeCameraId = 'cam';
  h.state._enabled = false;
  h.projection.pauseInactiveProjectionFeeds(null);
  h.tick(600_000);
  assert.equal(h.sessions.length, 1);
});

test('selecting the camera again shows stills at once and probes behind them', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(2000);
  h.leave();
  h.tick(1000);
  h.comeBack();
  assert.equal(h.projection.ensureProjectionRuntime(h.record), runtime);
  assert.equal(runtime.mode, 'image');
  assert.equal(h.sessions.length, 1);
  assert.equal(h.wait(runtime), 2000, 'the rest of the remembered wait');
  assert.equal(runtime.recoveryAttempt, 1);
  h.projection.pauseInactiveProjectionFeeds('cam');
  assert.equal(h.wait(runtime), 2000);
  h.tick(2000);
  assert.equal(h.sessions.length, 2);
  h.sessions[1].options.onFailure('startup-timeout');
  assert.equal(h.wait(runtime), 10000);
  h.leave();
  h.tick(60_000);
  h.comeBack();
  assert.equal(h.wait(runtime), 0);
  h.tick(0);
  assert.equal(h.sessions.length, 3);
});

test('a probe cut short by leaving counts as a failed try', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  assert.equal(h.sessions.length, 2);
  h.leave();
  assert.equal(h.sessions[1].disposed, true);
  assert.equal(runtime.recoveryAttempt, 2);
  h.comeBack();
  assert.equal(h.wait(runtime), 10000);
  assert.equal(h.sessions.length, 2);
});

test('a tour of cameras cannot start a fresh stream on every visit', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  // Each visit lasts just long enough for the probe to start, then the
  // camera is left: every cut-short probe counts, so the waits grow and
  // stay at the longest one.
  const starts = [];
  for (let visit = 0; visit < 9; visit += 1) {
    h.comeBack();
    h.tick(h.wait(runtime));
    starts.push(Date.now());
    h.leave();
    assert.equal(h.sessions.length, visit + 2);
    assert.equal(h.sessions.at(-1).disposed, true);
  }
  const gaps = starts.slice(1).map((at, i) => at - starts[i]);
  assert.deepEqual(
    gaps,
    [10000, 20000, 40000, 80000, 160000, 160000, 160000, 160000],
  );
  assert.equal(runtime.recoveryAttempt, 6);
});

test('after giving up, a new series needs a new selection and five quiet minutes', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.exhaust(runtime);
  assert.equal(runtime.liveState, 'down');
  h.tick(60_000);
  h.leave();
  h.comeBack();
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.wait(runtime), VIDEO_RECONNECT_MAX_MS - 60_000);
  h.tick(VIDEO_RECONNECT_MAX_MS - 60_000);
  assert.equal(h.sessions.length, 8);
  h.sessions.at(-1).options.onFailure('startup-timeout');
  assert.equal(h.wait(runtime), 5000);
});

test('a hidden page parks the retry, and coming back retries at once with the counter kept', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  globalThis.document.hidden = true;
  h.tick(5000);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.recovery.waitingVisible, true);
  assert.equal(runtime.recovery.nextAt, null);
  assert.equal(runtime.liveState, 'retrying');
  h.tick(600_000);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.recoveryAttempt, 1, 'being hidden is no failure');
  globalThis.document.hidden = false;
  h.projection.handleVisibilityChange();
  h.tick(0);
  assert.equal(h.sessions.length, 2);
  assert.equal(runtime.recoveryAttempt, 1);
  h.sessions[1].options.onFailure('startup-timeout');
  assert.equal(h.wait(runtime), 10000);
});

test('coming back to a page whose retry is still waiting changes nothing', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  const nextAt = runtime.recovery.nextAt;
  h.tick(1000);
  h.projection.handleVisibilityChange();
  h.tick(0);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.recovery.nextAt, nextAt);
  assert.equal(runtime.recoveryAttempt, 1);
});

test('a hidden page or a switched-off layer is left alone by the visibility hook', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  globalThis.document.hidden = true;
  h.tick(5000);
  h.projection.handleVisibilityChange();
  h.tick(0);
  assert.equal(h.sessions.length, 1, 'still hidden');
  globalThis.document.hidden = false;
  h.state._enabled = false;
  h.projection.handleVisibilityChange();
  h.tick(0);
  assert.equal(h.sessions.length, 1, 'layer off');
  assert.equal(runtime.recovery.waitingVisible, true);
});

test('coming back to a playing stream resumes it', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.projection.handleVisibilityChange();
  assert.deepEqual(h.plays, [runtime.video]);
});

test('late callbacks of an ended session are ignored', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  h.sessions[1].options.onState('playing');
  const notes = h.notes.length;
  h.sessions[0].options.onState('playing');
  h.sessions[0].options.onFailure('stalled');
  h.sessions[0].options.onHealthy();
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.liveState, 'playing');
  assert.equal(runtime.video, h.sessions[1].video);
  assert.equal(runtime.recovery, null);
  assert.equal(h.notes.length, notes);
  h.tick(600_000);
  assert.equal(h.sessions.length, 2);
});

test('a probe that was replaced or parked cannot promote itself later', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  h.leave();
  const notes = h.notes.length;
  h.sessions[1].options.onState('playing');
  h.sessions[1].options.onFailure('stalled');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.recovery, null);
  assert.equal(h.notes.length, notes);
});

test('runtimes without media pass untouched', (t) => {
  const h = setup(t);
  const bare = { plane: { show: false } };
  h.record.projection = bare;
  h.projection.pauseInactiveProjectionFeeds(null);
  assert.equal(h.record.projection, bare);
  assert.deepEqual(bare, { plane: { show: false } });
});

test('a playing stream of another camera is destroyed as before', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.leave();
  assert.equal(h.record.projection, null);
  assert.equal(runtime.disposed, true);
  assert.equal(h.sessions[0].disposed, true);
});

test('a stream that plays without trouble is handled exactly as before', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onState('playing');
  h.projection.pauseInactiveProjectionFeeds('cam');
  h.tick(3_600_000);
  assert.equal(h.sessions.length, 1);
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.liveState, 'playing');
  assert.equal(runtime.recovery, null);
  assert.equal(runtime.fallbackFromVideo, false);
  assert.deepEqual(h.plays, [runtime.video], 'the active video is played');
});

test('destroying the runtime ends its retries', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.tick(5000);
  h.projection.destroyProjectionRuntime(runtime);
  assert.equal(h.sessions[1].disposed, true);
  assert.equal(runtime.recovery, null);
  h.tick(600_000);
  assert.equal(h.sessions.length, 2);
});

test('destroying a runtime whose retry is waiting cancels the timer', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  h.projection.destroyProjectionRuntime(runtime);
  h.tick(600_000);
  assert.equal(h.sessions.length, 1);
});

test('a real session that stands still falls back, and its retry plays again', async (t) => {
  // The real attachCctvVideo (mp4: no hls.js, no lease) under the
  // supervisor, driven one second at a time.
  const h = setup(t, { feedType: 'mp4', media: false });
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  t.after(() => h.projection.destroyProjectionRuntime(runtime));
  const first = runtime.video;
  const step = (seconds, video, { moving = false } = {}) => {
    for (let i = 0; i < seconds; i += 1) {
      if (moving && video) video.currentTime += 1;
      h.tick(1000);
    }
  };
  first.dispatchEvent(new Event('canplay'));
  first.dispatchEvent(new Event('playing'));
  step(3, first, { moving: true });
  assert.equal(runtime.liveState, 'playing');
  step(VIDEO_STALL_FAIL_MS / 1000, first);
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.wait(runtime), 5000);
  step(5, null);
  const probe = runtime.recovery.probe;
  assert.ok(probe, 'a probe runs');
  assert.notEqual(probe.video, first);
  assert.equal(probe.video.src, '/api/cctv/media/cam?ts=1');
  probe.video.dispatchEvent(new Event('canplay'));
  probe.video.dispatchEvent(new Event('playing'));
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.video, probe.video);
  assert.equal(runtime.liveState, 'playing');
});

test('a camera the relay marks unavailable waits out Retry-After on stills', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onFailure('unavailable', { retryAfterMs: 1_800_000 });
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.video, null);
  assert.equal(runtime.fallbackFromVideo, true);
  assert.equal(h.stills.length, 1, 'the still keeps refreshing');
  assert.equal(
    runtime.liveState,
    'down',
    'LIVE VIDEO UNAVAILABLE, no countdown',
  );
  assert.equal(runtime.videoUnavailableUntil, START + 1_800_000);
  assert.equal(runtime.recoveryAttempt, 0, 'the relay said so: not a try');
  h.tick(1_800_000 - 1);
  assert.equal(h.sessions.length, 1, 'no video request before that time');
  assert.equal(runtime.liveState, 'down');
  h.tick(1);
  assert.equal(h.sessions.length, 2, 'then one probe');
  h.sessions[1].options.onState('playing');
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.liveState, 'playing');
  assert.equal(runtime.videoUnavailableUntil, 0);
});

test('an unavailable camera left and shown again still waits its time', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onFailure('unavailable', { retryAfterMs: 600_000 });
  h.tick(60_000);
  h.leave();
  h.tick(60_000);
  h.comeBack();
  assert.equal(runtime.liveState, 'down');
  h.tick(480_000 - 1);
  assert.equal(h.sessions.length, 1);
  h.tick(1);
  assert.equal(h.sessions.length, 2);
});

test('a probe the relay turns away waits the new time, not counted', (t) => {
  const h = setup(t);
  const runtime = h.fallBack();
  assert.equal(runtime.recoveryAttempt, 1);
  h.tick(h.wait(runtime));
  assert.equal(h.sessions.length, 2);
  h.sessions[1].options.onFailure('unavailable', { retryAfterMs: 300_000 });
  assert.equal(runtime.liveState, 'down');
  assert.equal(runtime.recoveryAttempt, 1);
  h.tick(300_000 - 1);
  assert.equal(h.sessions.length, 2);
  h.tick(1);
  assert.equal(h.sessions.length, 3);
});

test('a marked camera whose wait is unknown takes the usual backoff', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onFailure('unavailable', { retryAfterMs: null });
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.wait(runtime), 5000);
});

// Breaker must-fix 4: a video camera that lists a still (catalog hasStill,
// Caltrans) shows the still at once and keeps refreshing it while its first
// session connects behind it; the first moving picture takes over.
test('a video camera with a still shows the still while its stream connects', (t) => {
  const h = setup(t, { hasStill: true });
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  assert.equal(h.sessions.length, 1, 'the stream is opened at once');
  assert.equal(h.sessions[0].options.purpose, 'viewer');
  assert.equal(
    h.sessions[0].options.startupTimeoutMs,
    undefined,
    'the first try keeps the normal start deadline',
  );
  assert.equal(runtime.mode, 'image', 'stills are in front');
  assert.ok(runtime.image, 'a still element is ready');
  assert.equal(runtime.video, null);
  assert.equal(runtime.liveState, 'connecting');
  assert.equal(runtime.fallbackFromVideo, false);
  assert.ok(h.stills.length >= 1, 'the still is asked for at once');
  assert.equal(h.stills.at(-1)[1], true);
  // The first moving picture: the session becomes the runtime's video.
  h.sessions[0].options.onState('playing');
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.video, h.sessions[0].video);
  assert.equal(runtime.image, null);
  assert.equal(runtime.liveState, 'playing');
  assert.equal(runtime.recovery, null);
});

test('a still-first camera whose stream is off air keeps its still', (t) => {
  const h = setup(t, { hasStill: true });
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  const image = runtime.image;
  h.sessions[0].options.onFailure('unavailable', { retryAfterMs: 90_000 });
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.image, image, 'the same still stays on show');
  assert.equal(runtime.fallbackFromVideo, true);
  assert.equal(runtime.liveState, 'down');
  assert.equal(h.wait(runtime), 90_000, 'the relay wait is obeyed');
  h.tick(89_999);
  assert.equal(h.sessions.length, 1, 'no video request before it ends');
  h.tick(1);
  assert.equal(h.sessions.length, 2);
});

test('a still-first camera retries a failed first try behind its still', (t) => {
  const h = setup(t, { hasStill: true });
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.sessions[0].options.onFailure('fatal-error');
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.fallbackFromVideo, true);
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(h.wait(runtime), 5000);
});

test('leaving a still-first camera while it connects ends its stream', (t) => {
  const h = setup(t, { hasStill: true });
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  h.leave();
  assert.equal(h.sessions[0].disposed, true);
  assert.equal(runtime.disposed, true);
  assert.equal(h.record.projection, null);
});

test('a video camera without a still starts on its video as before', (t) => {
  const h = setup(t);
  const runtime = h.projection.ensureProjectionRuntime(h.record);
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.video, h.sessions[0].video);
  assert.equal(runtime.image, null);
  assert.equal(h.stills.length, 0);
});
