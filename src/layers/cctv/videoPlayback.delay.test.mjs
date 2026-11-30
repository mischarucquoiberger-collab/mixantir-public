// src/layers/cctv/videoPlayback.delay.test.mjs
// The delay behind live follows the stream's own usual segment length in
// seconds (not count x the relay's served target duration, which never goes
// down), grows a little after each freeze, and hls.js's smooth catch-up is
// on (in hls.js 1.7.3 it runs only with lowLatencyMode true).
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCctvVideo, liveDelayFor } from './videoPlayback.js';

test('the delay is 2 x the median segment + 1 s, within 6 to 30 s', () => {
  assert.deepEqual(liveDelayFor([6, 6, 6, 28]), { syncS: 13, maxS: 25 });
  assert.deepEqual(liveDelayFor([2, 2, 2, 2]), { syncS: 6, maxS: 12 });
  assert.deepEqual(liveDelayFor([20, 20, 20]), { syncS: 30, maxS: 70 });
  assert.deepEqual(liveDelayFor([4, 6]), { syncS: 11, maxS: 21 });
  assert.equal(liveDelayFor([]), null);
  assert.equal(liveDelayFor([Number.NaN, 0, -1]), null);
});

test('each freeze adds 1 s, at most one median segment', () => {
  assert.deepEqual(liveDelayFor([6, 6, 6], 3), { syncS: 16, maxS: 28 });
  assert.deepEqual(liveDelayFor([6, 6, 6], 10), { syncS: 19, maxS: 31 });
  assert.deepEqual(liveDelayFor([2, 2, 2], 5), { syncS: 7, maxS: 13 });
});

/** A session on a fake hls.js that hears LEVEL_UPDATED. */
function rig(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let ahead = 5;
  const video = new EventTarget();
  Object.assign(video, {
    currentTime: 0,
    paused: false,
    ended: false,
    readyState: 4,
    playbackRate: 1,
    pause() {},
    load() {},
    removeAttribute() {},
    play: () => Promise.resolve(),
    canPlayType: () => '',
  });
  Object.defineProperty(video, 'buffered', {
    get: () => ({ length: 1, end: () => video.currentTime + ahead }),
  });
  let instance = null;
  const log = [];
  class Hls {
    static isSupported() {
      return true;
    }
    static Events = { ERROR: 'hlsError', LEVEL_UPDATED: 'hlsLevelUpdated' };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError' };
    static ErrorDetails = { BUFFER_STALLED_ERROR: 'bufferStalledError' };
    constructor(config) {
      instance = this;
      this.config = { ...config };
      this.handlers = {};
    }
    on(event, handler) {
      this.handlers[event] = handler;
    }
    emit(event, data) {
      this.handlers[event]?.(event, data);
    }
    attachMedia() {}
    loadSource(url) {
      log.push(url);
    }
    startLoad() {}
    destroy() {}
  }
  const failures = [];
  const playback = attachCctvVideo(video, '/api/cctv/media/cam', 'hls', {
    loadHls: async () => ({ default: Hls }),
    onFailure: (reason) => failures.push(reason),
    fetchImpl: () => Promise.resolve(),
    now: () => 0,
    isHidden: () => false,
  });
  t.after(() => playback.dispose());
  return {
    playback,
    video,
    failures,
    log,
    hls: () => instance,
    setAhead: (s) => {
      ahead = s;
    },
    tick: (ms) => t.mock.timers.tick(ms),
  };
}

const level = (durations) => ({
  details: {
    live: true,
    fragments: durations.map((duration) => ({ duration })),
  },
});

test('hls.js catches up smoothly and its own stall increase is off', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  const config = r.hls().config;
  assert.notEqual(config.lowLatencyMode, false, 'library default: true');
  assert.equal(config.maxLiveSyncPlaybackRate, 1.25);
  assert.equal(config.liveSyncOnStallIncrease, 0);
});

test('each playlist sets the delay in seconds from its segments', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  const hls = r.hls();
  hls.emit('hlsLevelUpdated', level([6, 6, 6, 28]));
  assert.equal(hls.config.liveSyncDuration, 13);
  assert.equal(hls.config.liveMaxLatencyDuration, 25);
  hls.emit('hlsLevelUpdated', level([2, 2, 2]));
  assert.equal(hls.config.liveSyncDuration, 6);
  assert.equal(hls.config.liveMaxLatencyDuration, 12);
  // A playlist without usable durations keeps the last delay.
  hls.emit('hlsLevelUpdated', level([]));
  assert.equal(hls.config.liveSyncDuration, 6);
});

test('a freeze adds 1 s to the delay and is not a failure', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  const hls = r.hls();
  hls.emit('hlsLevelUpdated', level([6, 6, 6]));
  const stall = { fatal: false, details: 'bufferStalledError' };
  hls.emit('hlsError', stall);
  assert.equal(hls.config.liveSyncDuration, 14);
  hls.emit('hlsError', stall);
  hls.emit('hlsLevelUpdated', level([6, 6, 6]));
  assert.equal(hls.config.liveSyncDuration, 15, 'kept on the next playlist');
  assert.deepEqual(r.failures, []);
  assert.equal(r.log.length, 1, 'no reload');
});

test('while the low-buffer rule slows, hls.js leaves the rate alone', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.video.dispatchEvent(new Event('canplay'));
  const config = r.hls().config;
  r.setAhead(0.5);
  r.tick(1000);
  assert.equal(r.video.playbackRate, 0.95);
  assert.equal(config.maxLiveSyncPlaybackRate, 1, 'catch-up paused');
  r.setAhead(4);
  r.tick(1000);
  assert.equal(r.video.playbackRate, 1);
  assert.equal(config.maxLiveSyncPlaybackRate, 1.25, 'catch-up back');
});
