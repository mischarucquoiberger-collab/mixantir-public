// src/layers/cctv/videoPlayback.resilience.test.mjs
// C13 (stage 2): a video session that heals itself. Backoff with jitter
// between fatal-error retries, a counter that moving pictures forgive, a
// stall watchdog that judges the playback clock only, and a start deadline
// that waits for a visible page. Every stall time is written from the
// exported constants, so tuning one constant changes no test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachCctvVideo,
  videoBackoffMs,
  VIDEO_STARTUP_TIMEOUT_MS,
  VIDEO_PROBE_STARTUP_TIMEOUT_MS,
  VIDEO_STARTUP_HIDDEN_RECHECK_MS,
  VIDEO_STALL_NOTICE_MS,
  VIDEO_STALL_RECOVER_MS,
  VIDEO_STALL_FAIL_MS,
  VIDEO_HEALTHY_RESET_MS,
  VIDEO_FATAL_RETRY_BASE_MS,
} from './videoPlayback.js';

const NOTICE_S = VIDEO_STALL_NOTICE_MS / 1000;
const RECOVER_S = VIDEO_STALL_RECOVER_MS / 1000;
const FAIL_S = VIDEO_STALL_FAIL_MS / 1000;
const HEALTHY_S = VIDEO_HEALTHY_RESET_MS / 1000;
const START_S = VIDEO_STARTUP_TIMEOUT_MS / 1000;
const RECHECK_S = VIDEO_STARTUP_HIDDEN_RECHECK_MS / 1000;

/**
 * A session on a video double and a fake hls.js, with an injected clock.
 * `step(seconds)` moves the clock and the mocked timers one second at a
 * time, so each watchdog tick sees its own time (F9).
 */
function rig(
  t,
  { feedType = 'hls', supported = true, loadHls, startupTimeoutMs } = {},
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // The intervals the session leaves open (the mocked timers keep theirs
  // private). The wrappers are put back by `restoreIntervals`, and only when
  // they are still installed.
  const openIntervals = new Set();
  const mockedSetInterval = globalThis.setInterval;
  const mockedClearInterval = globalThis.clearInterval;
  const countingSetInterval = (...args) => {
    const id = mockedSetInterval(...args);
    openIntervals.add(id);
    return id;
  };
  const countingClearInterval = (id) => {
    openIntervals.delete(id);
    return mockedClearInterval(id);
  };
  globalThis.setInterval = countingSetInterval;
  globalThis.clearInterval = countingClearInterval;
  const restoreIntervals = () => {
    if (globalThis.setInterval === countingSetInterval)
      globalThis.setInterval = mockedSetInterval;
    if (globalThis.clearInterval === countingClearInterval)
      globalThis.clearInterval = mockedClearInterval;
  };
  let clock = 1_800_000_000_000;
  let hidden = false;
  const calls = { play: 0, load: 0, srcSets: 0, imports: 0, fetches: [] };
  const video = new EventTarget();
  Object.assign(video, {
    currentTime: 0,
    paused: false,
    ended: false,
    buffered: { length: 0 },
    pause() {},
    load() {
      calls.load += 1;
    },
    removeAttribute() {},
    play() {
      calls.play += 1;
      return Promise.resolve();
    },
    canPlayType: () => '',
  });
  let src = '';
  Object.defineProperty(video, 'src', {
    get: () => src,
    set: (value) => {
      src = value;
      calls.srcSets += 1;
    },
  });
  const hlsLog = [];
  let instance = null;
  class Hls {
    static isSupported() {
      return supported;
    }
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = {
      MEDIA_ERROR: 'mediaError',
      NETWORK_ERROR: 'networkError',
    };
    constructor() {
      instance = this;
      this.liveSyncPosition = NaN;
    }
    on(event, handler) {
      if (event === Hls.Events.ERROR) this.handler = handler;
    }
    attachMedia() {
      hlsLog.push('attachMedia');
    }
    loadSource() {
      hlsLog.push('loadSource');
    }
    startLoad() {
      hlsLog.push('startLoad');
    }
    recoverMediaError() {
      hlsLog.push('recoverMediaError');
    }
    destroy() {
      hlsLog.push('destroy');
    }
    fatal(type) {
      this.handler?.('hlsError', { fatal: true, type });
    }
  }
  const states = [];
  const failures = [];
  let healthy = 0;
  const playback = attachCctvVideo(
    video,
    '/api/cctv/media/cam?ts=1',
    feedType,
    {
      loadHls:
        loadHls ??
        (async () => {
          calls.imports += 1;
          return { default: Hls };
        }),
      onFailure: (reason) => failures.push(reason),
      onState: (state) => states.push(state),
      onHealthy: () => {
        healthy += 1;
      },
      fetchImpl: (url, init) => {
        calls.fetches.push({ url, init });
        return Promise.resolve();
      },
      random: () => 0.5,
      now: () => clock,
      isHidden: () => hidden,
      ...(startupTimeoutMs ? { startupTimeoutMs } : {}),
    },
  );
  t.after(() => {
    playback.dispose();
    restoreIntervals();
  });
  const step = (seconds, { moving = false } = {}) => {
    for (let i = 0; i < seconds; i += 1) {
      if (moving) video.currentTime += 1;
      clock += 1000;
      t.mock.timers.tick(1000);
    }
  };
  const advance = (ms) => {
    clock += ms;
    t.mock.timers.tick(ms);
  };
  return {
    playback,
    video,
    calls,
    states,
    failures,
    step,
    advance,
    count: (name) => hlsLog.filter((entry) => entry === name).length,
    hls: () => instance,
    healthy: () => healthy,
    hide: (value) => {
      hidden = value;
    },
    jump: (ms) => {
      clock += ms;
    },
    tick: (ms) => t.mock.timers.tick(ms),
    event: (type) => video.dispatchEvent(new Event(type)),
    deletes: () =>
      calls.fetches.filter((call) => call.init?.method === 'DELETE').length,
    openIntervals: () => openIntervals.size,
    restoreIntervals,
  };
}

/** The stream starts: ready, canplay, playing, then 3 s of moving pictures. */
async function begin(r) {
  await r.playback.ready;
  r.event('canplay');
  r.event('playing');
  r.step(3, { moving: true });
}

test('the backoff doubles, is capped and stays inside its band', () => {
  const at = (attempt, random) =>
    videoBackoffMs(attempt, {
      baseMs: 5000,
      maxMs: 300000,
      random: () => random,
    });
  assert.deepEqual(
    [1, 2, 3, 6, 7, 8].map((n) => at(n, 0.5)),
    [5000, 10000, 20000, 160000, 300000, 300000],
  );
  assert.equal(at(1, 0), 4000);
  assert.equal(at(1, 1), 6000);
  assert.equal(at(7, 0), 256000);
  assert.equal(
    videoBackoffMs(1, { baseMs: 100, maxMs: 1000, random: () => 0 }),
    250,
  );
});

test('a fatal error is retried after 2 s, then 4 s, and the third ends the session', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().fatal('networkError');
  r.tick(VIDEO_FATAL_RETRY_BASE_MS - 1);
  assert.equal(r.count('loadSource'), 1);
  r.tick(1);
  assert.equal(r.count('loadSource'), 2);
  r.hls().fatal('mediaError');
  r.tick(2 * VIDEO_FATAL_RETRY_BASE_MS - 1);
  assert.equal(r.count('recoverMediaError'), 0, 'the second retry waits 4 s');
  r.tick(1);
  assert.equal(r.count('recoverMediaError'), 1);
  r.hls().fatal('networkError');
  assert.deepEqual(r.failures, ['fatal-error']);
  assert.equal(r.count('destroy'), 1);
  assert.equal(r.deletes(), 1);
});

test('thirty seconds of moving pictures forgive earlier errors', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hls().fatal('networkError');
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  r.hls().fatal('networkError');
  r.tick(2 * VIDEO_FATAL_RETRY_BASE_MS);
  r.event('canplay');
  r.event('playing');
  r.step(HEALTHY_S + 1, { moving: true });
  assert.equal(r.healthy(), 1);
  r.step(40, { moving: true });
  assert.equal(r.healthy(), 1);
  r.hls().fatal('networkError');
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  r.hls().fatal('networkError');
  r.tick(2 * VIDEO_FATAL_RETRY_BASE_MS);
  assert.deepEqual(r.failures, []);
  r.hls().fatal('networkError');
  assert.deepEqual(r.failures, ['fatal-error']);
});

test('a picture that stops is noticed, nudged once, then given up', async (t) => {
  const r = rig(t);
  await begin(r);
  r.step(NOTICE_S - 1);
  assert.deepEqual(r.states, ['playing']);
  r.step(1);
  assert.deepEqual(r.states, ['playing', 'stalled']);
  r.step(RECOVER_S - NOTICE_S - 1);
  assert.equal(r.count('startLoad'), 0);
  r.hls().liveSyncPosition = r.video.currentTime + 5;
  const target = r.hls().liveSyncPosition;
  r.step(1);
  assert.equal(r.count('startLoad'), 1);
  assert.equal(r.video.currentTime, target);
  assert.deepEqual(r.states, ['playing', 'stalled', 'recovering']);
  r.step(FAIL_S - RECOVER_S - 1);
  assert.deepEqual(r.failures, []);
  assert.equal(r.count('startLoad'), 1);
  r.step(1);
  assert.deepEqual(r.failures, ['stalled']);
  assert.equal(r.deletes(), 1, 'the lease is released');
});

test('a picture that moves again is playing again, and can stall again', async (t) => {
  const r = rig(t);
  await begin(r);
  r.step(NOTICE_S + 1);
  r.step(2, { moving: true });
  assert.equal(r.states.at(-1), 'playing');
  r.step(NOTICE_S);
  assert.deepEqual(r.states, ['playing', 'stalled', 'playing', 'stalled']);
});

test('a fatal error after playing reads as stalled until pictures move', async (t) => {
  const r = rig(t);
  await begin(r);
  r.hls().fatal('networkError');
  assert.deepEqual(r.states, ['playing', 'stalled']);
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  r.step(2, { moving: true });
  assert.equal(r.states.at(-1), 'playing');
});

test('a hidden page is never judged', async (t) => {
  const r = rig(t);
  await begin(r);
  r.hide(true);
  r.step(2 * FAIL_S);
  assert.deepEqual(r.states, ['playing']);
  assert.deepEqual(r.failures, []);
  assert.equal(r.count('startLoad'), 0);
  r.hide(false);
  r.step(NOTICE_S - 1);
  assert.deepEqual(r.states, ['playing']);
  r.step(1);
  assert.deepEqual(r.states, ['playing', 'stalled']);
});

test('a late tick is not counted as a stall', async (t) => {
  const r = rig(t);
  await begin(r);
  r.jump(VIDEO_STALL_FAIL_MS);
  r.tick(1000);
  assert.deepEqual(r.states, ['playing']);
  assert.deepEqual(r.failures, []);
  r.step(NOTICE_S - 1);
  assert.deepEqual(r.states, ['playing']);
  r.step(1);
  assert.deepEqual(r.states, ['playing', 'stalled']);
});

test('the start deadline waits for a visible page', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.hide(true);
  // The deadline fires at 30 s, sees a hidden page, and looks again every
  // 2 s; the last look while hidden is one recheck before this point.
  r.step(START_S + 5 * RECHECK_S - 1);
  assert.deepEqual(r.failures, []);
  r.hide(false);
  // This look sees a visible page and starts one fresh full deadline.
  r.step(1);
  r.step(START_S - 1);
  r.advance(999);
  assert.deepEqual(r.failures, []);
  r.advance(1);
  assert.deepEqual(r.failures, ['startup-timeout']);
});

test('a visible page fails at exactly 30 s, and a probe at 60 s', async (t) => {
  const a = rig(t);
  await a.playback.ready;
  a.advance(VIDEO_STARTUP_TIMEOUT_MS - 1);
  assert.deepEqual(a.failures, []);
  a.advance(1);
  assert.deepEqual(a.failures, ['startup-timeout']);
  t.mock.timers.reset();
  const b = rig(t, { startupTimeoutMs: VIDEO_PROBE_STARTUP_TIMEOUT_MS });
  await b.playback.ready;
  b.advance(VIDEO_PROBE_STARTUP_TIMEOUT_MS - 1);
  assert.deepEqual(b.failures, []);
  b.advance(1);
  assert.deepEqual(b.failures, ['startup-timeout']);
});

test('canplay ends the start phase, and a stream that then never plays is given up as stalled', async (t) => {
  const r = rig(t);
  await r.playback.ready;
  r.step(5);
  r.event('canplay');
  r.step(FAIL_S - 1);
  assert.deepEqual(r.failures, []);
  r.step(1);
  assert.deepEqual(r.failures, ['stalled']);
  assert.deepEqual(r.states, [], 'nothing had played');
});

test('reasons', async (t) => {
  const a = rig(t);
  await a.playback.ready;
  a.event('error');
  assert.deepEqual(a.failures, ['media-error']);
  t.mock.timers.reset();
  const b = rig(t, { supported: false });
  await b.playback.ready;
  assert.deepEqual(b.failures, ['unsupported']);
  t.mock.timers.reset();
  let imports = 0;
  const c = rig(t, {
    loadHls: async () => {
      imports += 1;
      throw new Error('no decoder');
    },
  });
  await c.playback.ready;
  assert.deepEqual(c.failures, ['decoder']);
  assert.equal(imports, 1);
});

test('mp4 gets the watchdog too', async (t) => {
  const r = rig(t, { feedType: 'mp4' });
  await begin(r);
  r.step(RECOVER_S);
  assert.equal(r.calls.srcSets, 2, 'the source is set once more');
  assert.equal(r.calls.load, 1);
  assert.deepEqual(r.states, ['playing', 'stalled', 'recovering']);
  r.step(FAIL_S - RECOVER_S - 1);
  assert.deepEqual(r.failures, []);
  r.step(1);
  assert.deepEqual(r.failures, ['stalled']);
  assert.equal(r.calls.imports, 0, 'no hls.js import happened');
});

test('a reload that moves the clock back is not taken for progress', async (t) => {
  const r = rig(t, { feedType: 'mp4' });
  await begin(r);
  r.step(RECOVER_S);
  // The reload of the nudge rewinds the element.
  r.video.currentTime = 0;
  r.step(FAIL_S - RECOVER_S - 1);
  assert.deepEqual(r.failures, []);
  r.step(1);
  assert.deepEqual(r.failures, ['stalled']);
});

test('the empty element of a fatal-error reload is not taken for progress', async (t) => {
  // hls.js reloads the source after a fatal error: the element is emptied
  // and its clock jumps to 0 while nothing plays (readyState 0).
  const r = rig(t);
  await begin(r);
  r.video.readyState = 4;
  r.step(NOTICE_S + 1);
  assert.deepEqual(r.states, ['playing', 'stalled']);
  r.hls().fatal('networkError');
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  assert.equal(r.count('loadSource'), 2, 'the session reloaded');
  r.video.currentTime = 0;
  r.video.readyState = 0;
  // Frozen until the original standstill reaches the fail threshold.
  r.step(FAIL_S - NOTICE_S - 2);
  assert.ok(!r.states.slice(2).includes('playing'), r.states.join(','));
  assert.deepEqual(r.failures, []);
  r.step(1);
  assert.deepEqual(r.failures, ['stalled']);
  assert.deepEqual(r.states, ['playing', 'stalled', 'recovering']);
});

test('a probe whose reload empties the element is not reported as playing', async (t) => {
  // A retry session behind stills reached canplay at a non-zero position
  // but never played; its reload must not promote it.
  const r = rig(t);
  await r.playback.ready;
  r.video.currentTime = 7;
  r.video.readyState = 4;
  r.event('canplay');
  r.step(2);
  r.hls().fatal('networkError');
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  r.video.currentTime = 0;
  r.video.readyState = 0;
  r.step(5);
  assert.deepEqual(r.states, [], 'nothing played');
  // Once the element can play and its clock moves, it is playing.
  r.video.readyState = 4;
  r.step(1, { moving: true });
  assert.deepEqual(r.states, ['playing']);
});

test('a fatal error during a long standstill keeps the reconnecting text', async (t) => {
  const r = rig(t);
  await begin(r);
  r.step(RECOVER_S);
  assert.deepEqual(r.states, ['playing', 'stalled', 'recovering']);
  r.hls().fatal('networkError');
  assert.deepEqual(r.states, ['playing', 'stalled', 'recovering']);
  r.tick(VIDEO_FATAL_RETRY_BASE_MS);
  r.step(1);
  assert.equal(r.states.at(-1), 'recovering');
});

test('a playing event while the clock stands still does not hide the standstill', async (t) => {
  const r = rig(t);
  await begin(r);
  r.step(NOTICE_S);
  assert.deepEqual(r.states, ['playing', 'stalled']);
  r.event('playing');
  assert.equal(r.states.at(-1), 'playing');
  r.step(1);
  assert.deepEqual(r.states, ['playing', 'stalled', 'playing', 'stalled']);
  r.step(RECOVER_S - NOTICE_S - 1);
  assert.equal(r.states.at(-1), 'recovering');
  r.event('playing');
  r.step(1);
  assert.equal(r.states.at(-1), 'recovering', 'the overlay comes back');
  assert.equal(r.count('startLoad'), 1, 'still one nudge');
  assert.deepEqual(r.failures, []);
});

test('dispose silences everything', async (t) => {
  const r = rig(t);
  await begin(r);
  const before = [r.states.length, r.failures.length, r.healthy()];
  assert.equal(r.openIntervals(), 2, 'the watchdog and the buffer governor');
  r.playback.dispose();
  assert.equal(r.openIntervals(), 0, 'dispose clears every interval');
  r.step(2 * FAIL_S);
  r.hls().fatal('networkError');
  r.event('playing');
  r.event('error');
  assert.deepEqual([r.states.length, r.failures.length, r.healthy()], before);
  assert.equal(r.deletes(), 1);
});

test('a healthy stream is left alone: no extra request, no nudge, one state', async (t) => {
  const r = rig(t);
  await begin(r);
  // Five minutes of moving pictures with short standstills of the clock
  // (at most one second, as measured on real streams).
  for (let minute = 0; minute < 5; minute += 1) {
    r.step(58, { moving: true });
    r.step(1);
    r.step(1, { moving: true });
  }
  // A standstill just under the notice threshold changes nothing either.
  r.step(NOTICE_S - 1);
  r.step(2, { moving: true });
  assert.deepEqual(r.states, ['playing']);
  assert.deepEqual(r.failures, []);
  assert.equal(r.count('loadSource'), 1);
  assert.equal(r.count('startLoad'), 0);
  assert.equal(r.count('recoverMediaError'), 0);
  assert.equal(r.calls.play, 1, 'only canplay asked to play');
  assert.equal(r.calls.srcSets, 0, 'hls.js owns the element');
  assert.equal(r.calls.fetches.length, 0, 'no request of its own');
  r.playback.dispose();
  assert.equal(r.deletes(), 1);
});

test('a paused element that stands still is asked to play again', async (t) => {
  const r = rig(t);
  await begin(r);
  r.video.paused = true;
  r.step(1);
  assert.equal(r.calls.play, 2);
  r.video.ended = true;
  r.step(1);
  assert.equal(r.calls.play, 2, 'an ended element is left alone');
});
