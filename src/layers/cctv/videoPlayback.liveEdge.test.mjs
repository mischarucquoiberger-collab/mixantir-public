// src/layers/cctv/videoPlayback.liveEdge.test.mjs
// Live edge: hls.js is set to play near the newest segment, the rate rule
// never adds delay, the page learns how far behind real time it plays
// (contract C1), and a camera the relay marks unavailable ends quietly
// (contract C2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCctvVideo, VIDEO_FATAL_RETRY_BASE_MS } from './videoPlayback.js';

const START = 1_800_000_000_000;

/** A session on a video double and a fake hls.js, with an injected clock. */
function rig(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let clock = START;
  const video = new EventTarget();
  let ahead = 0;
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
    get: () =>
      ahead === null
        ? { length: 0 }
        : { length: 1, end: () => video.currentTime + ahead },
  });
  const log = [];
  let instance = null;
  class Hls {
    static isSupported() {
      return true;
    }
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = {
      MEDIA_ERROR: 'mediaError',
      NETWORK_ERROR: 'networkError',
    };
    constructor(config) {
      instance = this;
      this.config = config;
      this.liveSyncPosition = NaN;
      this.playingDate = null;
    }
    on(event, handler) {
      if (event === Hls.Events.ERROR) this.handler = handler;
    }
    attachMedia() {}
    loadSource(url) {
      log.push(['loadSource', url]);
    }
    startLoad() {}
    recoverMediaError() {}
    destroy() {
      log.push(['destroy']);
    }
    error(data) {
      this.handler?.('hlsError', data);
    }
  }
  const failures = [];
  const latencies = [];
  const fetches = [];
  const playback = attachCctvVideo(video, '/api/cctv/media/cam?ts=1', 'hls', {
    loadHls: async () => ({ default: Hls }),
    onFailure: (reason, detail) => failures.push([reason, detail]),
    onLatency: (ms) => latencies.push(ms),
    fetchImpl: (url, init) => {
      fetches.push({ url, init });
      return Promise.resolve();
    },
    random: () => 0.5,
    now: () => clock,
    isHidden: () => false,
    ...options,
  });
  t.after(() => playback.dispose());
  const step = (seconds, { moving = true } = {}) => {
    for (let i = 0; i < seconds; i += 1) {
      if (moving) video.currentTime += 1;
      clock += 1000;
      t.mock.timers.tick(1000);
    }
  };
  return {
    playback,
    video,
    failures,
    latencies,
    fetches,
    log,
    step,
    hls: () => instance,
    setAhead: (seconds) => {
      ahead = seconds;
    },
    now: () => clock,
    tick: (ms) => t.mock.timers.tick(ms),
    loads: () => log.filter(([name]) => name === 'loadSource').length,
  };
}

async function begin(r) {
  await r.playback.ready;
  r.video.dispatchEvent(new Event('canplay'));
  r.video.dispatchEvent(new Event('playing'));
}

/** What the relay's 503 for a marked camera looks like to hls.js's loader. */
function unavailableError({ fatal = true, retryAfter = '1800', body } = {}) {
  const headers = {
    'x-cctv-video': 'unavailable',
    ...(retryAfter === null ? {} : { 'retry-after': retryAfter }),
  };
  return {
    fatal,
    type: 'networkError',
    details: 'manifestLoadError',
    response: { code: 503, text: 'Service Unavailable' },
    networkDetails: {
      getResponseHeader: (name) => headers[String(name).toLowerCase()] ?? null,
      responseText: body ?? '',
    },
  };
}

test('hls.js is set to play near the live edge', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  const config = r.hls().config;
  // hls.js 1.7.3 changes the rate only in low-latency mode (its default).
  assert.notEqual(config.lowLatencyMode, false);
  assert.equal(config.liveSyncDurationCount, 2);
  assert.equal(config.liveMaxLatencyDurationCount, 4);
  assert.equal(config.maxLiveSyncPlaybackRate, 1.25);
  assert.equal(config.liveSyncMode, 'buffered');
  assert.equal(config.backBufferLength, 10);
  assert.equal(config.maxBufferLength, 10);
  assert.equal(config.maxMaxBufferLength, 20);
  assert.equal(config.enableWorker, true);
  assert.equal(config.maxBufferSize, 16 * 1024 * 1024);
});

test('the rate rule never slows below 0.95x and only near an empty buffer', async (t) => {
  const r = rig(t);
  await begin(r);
  const seen = [];
  for (const ahead of [0, 0.4, 0.99, 2, 5, 8, 11, 15, 30, 0.5, 3]) {
    r.setAhead(ahead);
    r.step(1);
    seen.push([ahead, r.video.playbackRate]);
  }
  for (const [ahead, rate] of seen) {
    assert.ok(rate >= 0.95, `rate ${rate} at ${ahead} s ahead`);
    if (ahead < 1) assert.equal(rate, 0.95, `${ahead} s ahead`);
    else assert.equal(rate, 1, `${ahead} s ahead`);
  }
});

test('a rate hls.js chose is never touched while 1 s or more is ahead', async (t) => {
  const r = rig(t);
  await begin(r);
  for (const ahead of [1, 4, 9, 20]) {
    r.setAhead(ahead);
    r.video.playbackRate = 1.2;
    r.step(1);
    assert.equal(r.video.playbackRate, 1.2, `${ahead} s ahead`);
  }
  // Its own slow-down is undone only while it is still the rate it set.
  r.setAhead(0.5);
  r.step(1);
  assert.equal(r.video.playbackRate, 0.95);
  r.video.playbackRate = 1.1;
  r.setAhead(4);
  r.step(1);
  assert.equal(r.video.playbackRate, 1.1);
});

test('the delay behind real time comes from hls.playingDate', async (t) => {
  const r = rig(t);
  await begin(r);
  r.setAhead(5);
  r.step(1);
  assert.deepEqual(r.latencies, [], 'nothing while playingDate is unknown');
  r.hls().playingDate = new Date(r.now() + 1000 - 12_000);
  r.step(1);
  assert.deepEqual(r.latencies, [12_000]);
  // The picture moves with the clock: the delay is the same, not reported.
  r.hls().playingDate = new Date(r.now() + 1000 - 12_400);
  r.step(1);
  assert.deepEqual(r.latencies, [12_000], 'a change under 1 s is not told');
  r.hls().playingDate = new Date(r.now() + 1000 - 13_000);
  r.step(1);
  assert.deepEqual(r.latencies, [12_000, 13_000]);
  r.hls().playingDate = new Date(r.now() + 1000 - 4_000);
  r.step(1);
  assert.deepEqual(r.latencies, [12_000, 13_000, 4_000]);
});

test('a playingDate ahead of this clock reads 0, an invalid one nothing', async (t) => {
  const r = rig(t);
  await begin(r);
  r.hls().playingDate = new Date(Number.NaN);
  r.step(1);
  r.hls().playingDate = 'not a date';
  r.step(1);
  assert.deepEqual(r.latencies, []);
  r.hls().playingDate = new Date(r.now() + 60_000);
  r.step(1);
  assert.deepEqual(r.latencies, [0]);
});

test('a session without onLatency plays as before', async (t) => {
  const r = rig(t, { onLatency: undefined });
  await begin(r);
  r.hls().playingDate = new Date(r.now() - 9000);
  assert.doesNotThrow(() => r.step(3));
  assert.deepEqual(r.failures, []);
});

test('the big viewer marks its media request with purpose=viewer', async (t) => {
  const r = rig(t, { purpose: 'viewer' });
  await r.playback.ready;
  const url = new URL(r.log[0][1], 'http://127.0.0.1/');
  assert.equal(url.searchParams.get('purpose'), 'viewer');
  assert.match(url.searchParams.get('lease'), /^[0-9a-f-]{36}$/);
  assert.equal(url.searchParams.get('ts'), '1');
  r.playback.dispose();
  assert.equal(r.fetches[0].url, r.log[0][1], 'the release names the same');
});

test('a session without a purpose keeps its address', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  assert.match(
    r.log[0][1],
    /^\/api\/cctv\/media\/cam\?ts=1&lease=[0-9a-f-]{36}$/,
  );
});

test('a camera the relay marks unavailable ends at once, with its wait', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().error(unavailableError());
  assert.deepEqual(r.failures, [['unavailable', { retryAfterMs: 1_800_000 }]]);
  assert.equal(r.log.filter(([n]) => n === 'destroy').length, 1);
  r.tick(10 * VIDEO_FATAL_RETRY_BASE_MS);
  assert.equal(r.loads(), 1, 'no retry of its own');
});

test('the marker is heard on hls.js first, non-fatal report too', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().error(unavailableError({ fatal: false, retryAfter: '600' }));
  assert.deepEqual(r.failures, [['unavailable', { retryAfterMs: 600_000 }]]);
});

test('without Retry-After the wait comes from the JSON body', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().error(
    unavailableError({
      retryAfter: null,
      body: '{"error":"Live stream unavailable","retryAfterS":42}',
    }),
  );
  assert.deepEqual(r.failures, [['unavailable', { retryAfterMs: 42_000 }]]);
});

test('an unreadable wait still ends quietly, with no wait', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().error(unavailableError({ retryAfter: 'soon', body: 'x' }));
  assert.deepEqual(r.failures, [['unavailable', { retryAfterMs: null }]]);
});

test('a 503 without the marker is retried as before', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  const plain = unavailableError();
  plain.networkDetails = { getResponseHeader: () => null };
  r.hls().error(plain);
  assert.deepEqual(r.failures, []);
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  assert.equal(r.loads(), 2);
});

test('the delay is told only while the picture moves', async (t) => {
  const r = rig(t);
  await begin(r);
  r.setAhead(5);
  r.hls().playingDate = new Date(r.now() + 1000 - 10_000);
  r.step(1);
  assert.deepEqual(r.latencies, [10_000]);
  // The clock stands still past the notice threshold: 'stalled'.
  r.step(8, { moving: false });
  const during = r.latencies.length;
  r.step(3, { moving: false });
  assert.equal(r.latencies.length, during, 'nothing while it stands still');
  assert.ok(during <= 8);
  // It moves again at the same delay as before: told again at once.
  r.hls().playingDate = new Date(r.now() + 1000 - 10_000);
  r.step(1);
  assert.equal(r.latencies.at(-1), 10_000);
});
