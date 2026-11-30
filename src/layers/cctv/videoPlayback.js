/**
 * A v4 UUID for the client lease. `crypto.randomUUID` only exists in secure
 * contexts, so a page opened over plain HTTP from another machine (the
 * HOST=0.0.0.0 LAN opt-in) has none; `getRandomValues` exists in every context
 * and yields the same shape the server's lease check accepts.
 */
export function createLeaseId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl.randomUUID === 'function') {
    return cryptoImpl.randomUUID();
  }
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((group) => group.join(''))
    .join('-');
}

/** A first attempt's start deadline (today's value, now named). */
export const VIDEO_STARTUP_TIMEOUT_MS = 30000;
/** A retry runs behind stills, so it may wait longer (every retry starts the
 *  stream from zero on the server). */
export const VIDEO_PROBE_STARTUP_TIMEOUT_MS = 60000;
/** How often a start deadline that came due on a hidden page looks again. */
export const VIDEO_STARTUP_HIDDEN_RECHECK_MS = 2000;
export const VIDEO_WATCHDOG_TICK_MS = 1000;
/** A watchdog tick this late (throttled timers, a sleeping laptop) judges
 *  nothing: the stall clock starts again. */
export const VIDEO_TICK_GAP_LIMIT_MS = 5000;
/** A playback clock that stands still this long changes only the badge.
 *  Healthy streams measured 0 to 1 s (C12), and up to 5 s in C15 (Delaware:
 *  a cold one-segment start, and the agency late with its next segment);
 *  C15's rule sets the longest healthy standstill plus 2 s. */
export const VIDEO_STALL_NOTICE_MS = 7000;
/** Then the stream is nudged once and the picture says so. A cold Delaware
 *  start on one segment can stand still about 17 to 21 s, and longer when
 *  the agency is slower: its first 6.2 s segment plays at 0.8x (ends near
 *  7.9 s), the next one was listed up to 25.4 s after the start, and hls.js
 *  notices a new segment up to about 3.5 s late (an offline replay with the
 *  listing at 28 s stood still 22.8 s). The badge reads RECONNECTING from the
 *  notice threshold on; this nudge is harmless (same requests as without it).
 *  C15 measures one cold start; if 'recovering' shows on it, this becomes
 *  30000. */
export const VIDEO_STALL_RECOVER_MS = 20000;
/** Then stills take over. A Delaware stream came back by itself after 43 s
 *  (C12). */
export const VIDEO_STALL_FAIL_MS = 60000;
/** Moving pictures for this long forgive earlier fatal errors. */
export const VIDEO_HEALTHY_RESET_MS = 30000;
/** Today's value: the third fatal hls.js error ends the session. */
export const VIDEO_FATAL_RETRY_LIMIT = 2;
/** Today's value for the first retry; later ones double, up to the cap. */
export const VIDEO_FATAL_RETRY_BASE_MS = 2000;
export const VIDEO_FATAL_RETRY_MAX_MS = 8000;
/** Between sessions (projection.js): about 5, 10, 20, 40, 80 and 160 s. */
export const VIDEO_RECONNECT_BASE_MS = 5000;
/** Cap of a wait, and the quiet time after giving up. */
export const VIDEO_RECONNECT_MAX_MS = 300000;
export const VIDEO_RECONNECT_MAX_PROBES = 6;
export const VIDEO_BACKOFF_JITTER = 0.2;
/** The one rate rule left (live edge): with less than this much media ahead
 *  playback slows to VIDEO_LOW_BUFFER_RATE; every other rate is hls.js's. */
export const VIDEO_LOW_BUFFER_S = 1;
export const VIDEO_LOW_BUFFER_RATE = 0.95;
/** A delay behind real time is told again only when it moved this much. */
export const VIDEO_LATENCY_STEP_MS = 1000;
/** hls.js's smooth catch-up rate (low-latency mode, hls.js 1.7.3). */
export const VIDEO_CATCH_UP_RATE = 1.25;
export const VIDEO_DELAY_MIN_S = 6;
export const VIDEO_DELAY_MAX_S = 30;

/**
 * The delay behind the newest segment hls.js aims for, in seconds, from the
 * durations of the segments a playlist lists (the relay's served target
 * duration never goes down, so one long segment must not set it): 2 x their
 * median + 1 s, plus 1 s for each freeze this session saw (at most one median
 * segment), within 6 to 30 s. hls.js seeks back to it when playback falls
 * `maxS` behind (2 median segments, at least 6 s, past it). Null when no
 * duration is usable.
 */
export function liveDelayFor(durations, stalls = 0) {
  const usable = (Array.isArray(durations) ? durations : [])
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b);
  if (!usable.length) return null;
  const mid = usable.length >> 1;
  const median =
    usable.length % 2 ? usable[mid] : (usable[mid - 1] + usable[mid]) / 2;
  const extra = Math.min(Math.max(0, stalls), median);
  const syncS = Math.min(
    VIDEO_DELAY_MAX_S,
    Math.max(VIDEO_DELAY_MIN_S, 2 * median + 1 + extra),
  );
  return { syncS, maxS: syncS + Math.max(2 * median, 6) };
}
/** The longest Retry-After the page takes from the relay (contract C2). */
const VIDEO_UNAVAILABLE_MAX_WAIT_MS = 60 * 60 * 1000;

/**
 * Contract C2: the relay's answer for a camera it marked unavailable (503
 * with `X-CCTV-Video: unavailable`), read from hls.js's error data (its XHR
 * loader hands the request over as `networkDetails`). The wait comes from
 * Retry-After (seconds), else from the JSON body's `retryAfterS`.
 * @returns {null|{retryAfterMs: number|null}} null when it is not that answer.
 */
export function relayUnavailable(data) {
  return relayMarked(data, 'unavailable');
}

/**
 * Lane S of section 22: the relay's capacity refusal (503 with
 * `X-CCTV-Video: busy`, the session pool or the operator's share is full),
 * read as `relayUnavailable` reads its answer.
 * @returns {null|{retryAfterMs: number|null}} null when it is not that answer.
 */
export function relayBusy(data) {
  return relayMarked(data, 'busy');
}

/** A 503 of the relay carrying `X-CCTV-Video: <marker>`, with its wait. */
function relayMarked(data, wanted) {
  if (data?.response?.code !== 503) return null;
  const details = data.networkDetails;
  const header = (name) => {
    try {
      return details?.getResponseHeader?.(name) ?? null;
    } catch {
      return null;
    }
  };
  const marker = header('X-CCTV-Video');
  if (
    String(marker || '')
      .trim()
      .toLowerCase() !== wanted
  )
    return null;
  let seconds = Number(String(header('Retry-After') ?? '').trim() || NaN);
  if (!(Number.isFinite(seconds) && seconds >= 0)) {
    try {
      seconds = Number(JSON.parse(details?.responseText || '')?.retryAfterS);
    } catch {
      seconds = NaN;
    }
  }
  const retryAfterMs =
    Number.isFinite(seconds) && seconds >= 0
      ? Math.min(VIDEO_UNAVAILABLE_MAX_WAIT_MS, Math.round(seconds * 1000))
      : null;
  return { retryAfterMs };
}

/**
 * `base * 2^(attempt - 1)`, spread by ±jitter, at most `maxMs`, at least
 * 250 ms.
 * @param {number} attempt - 1 for the first wait.
 * @param {{baseMs: number, maxMs: number, jitter?: number, random?: Function}} options
 * @returns {number} Milliseconds.
 */
export function videoBackoffMs(
  attempt,
  { baseMs, maxMs, jitter = VIDEO_BACKOFF_JITTER, random = Math.random } = {},
) {
  const step = Math.max(1, Math.floor(attempt));
  const plain = baseMs * 2 ** Math.min(step - 1, 30);
  const factor = 1 - jitter + 2 * jitter * random();
  return Math.min(maxMs, Math.max(250, Math.round(plain * factor)));
}

/**
 * One decoder per active camera; both surfaces consume this video element.
 * `onFailure(reason)` ends the session (called at most once): 'unsupported',
 * 'decoder', 'startup-timeout', 'media-error', 'fatal-error' or 'stalled'.
 * `onState` reports 'playing', 'stalled' or 'recovering' when the state
 * changes (a session starts as 'connecting' without a call); `onHealthy`
 * after VIDEO_HEALTHY_RESET_MS of moving pictures. Stalls are judged by the
 * playback clock (`currentTime`) only, never by the `waiting` event.
 * 'unavailable' (contract C2) comes with `{retryAfterMs}` as a second
 * argument: the relay said not to ask before then (null when it gave no
 * readable time). `onLatency(ms)` (contract C1) tells how far behind real
 * time the picture plays, from hls.js's `playingDate`, while it plays.
 * `purpose` ('viewer' for the big viewer) is added to an HLS address.
 * `reportBusy` (an opt-in of the live wall, section 22.5): a relay that
 * answers busy (`relayBusy`) ends the session with 'busy' and
 * `{retryAfterMs}`; without it a busy answer is handled as before.
 */
export function attachCctvVideo(
  video,
  url,
  feedType,
  {
    loadHls = () => import('hls.js'),
    onFailure = () => {},
    onState = () => {},
    onHealthy = () => {},
    onLatency = () => {},
    purpose = '',
    reportBusy = false,
    fetchImpl = globalThis.fetch,
    cryptoImpl = globalThis.crypto,
    random = Math.random,
    now = () => Date.now(),
    isHidden = () =>
      typeof document !== 'undefined' && document.hidden === true,
    startupTimeoutMs = VIDEO_STARTUP_TIMEOUT_MS,
  } = {},
) {
  // Preserve replay for existing finite video feeds; live HLS must not loop.
  video.loop = feedType !== 'hls';
  let disposed = false;
  let hls = null;
  const leaseId = feedType === 'hls' ? createLeaseId(cryptoImpl) : null;
  const mediaUrl =
    feedType === 'hls'
      ? `${url}${url.includes('?') ? '&' : '?'}lease=${leaseId}` +
        (purpose ? `&purpose=${encodeURIComponent(purpose)}` : '')
      : url;
  let timer = null;
  let startup = null;
  let governor = null;
  let watchdog = null;
  let fatals = 0;
  // Start phase: `started` after the first canplay; `wasHidden` when the
  // start deadline came due on a hidden page.
  let started = false;
  let wasHidden = false;
  // The last state reported through onState; a state is reported only when
  // it changes.
  let reported = '';
  let everPlayed = false;
  // Stall clock: when the playback clock last moved, and the time it moved
  // from. `noticed`/`nudged` hold for one standstill; `nudgeMoved` makes the
  // next tick take the clock a nudge moved as the new reference.
  let lastTickAt = now();
  let lastProgressAt = 0;
  let reference = NaN;
  let noticed = false;
  let nudged = false;
  let nudgeMoved = false;
  // The current stretch of moving pictures, and whether it was reported.
  let healthySince = null;
  let healthyReported = false;
  // The delay behind real time last told through onLatency (NaN: none yet in
  // this stretch of moving pictures), and whether this session slowed the
  // rate itself (the low-buffer rule).
  let toldLatency = NaN;
  let slowed = false;
  // The segment durations of the last playlist read, and the freezes hls.js
  // reported in this session (liveDelayFor).
  let segmentDurations = [];
  let freezes = 0;
  const report = (state) => {
    if (disposed || reported === state) return;
    reported = state;
    if (state === 'playing') everPlayed = true;
    else toldLatency = NaN;
    try {
      onState(state);
    } catch {
      // A listener's error must not end the session.
    }
  };
  // The element's word alone: when the clock still stands still, the next
  // tick reports the standstill again (`noticed` starts over).
  const playing = () => {
    noticed = false;
    report('playing');
  };
  const resume = () => {
    try {
      video.play?.()?.catch?.(() => {});
    } catch {
      // A refused play is retried by the next standstill tick.
    }
  };
  const release = () => {
    if (feedType === 'hls') {
      void fetchImpl?.(mediaUrl, { method: 'DELETE', keepalive: true }).catch(
        () => {},
      );
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(startup);
    clearInterval(governor);
    clearInterval(watchdog);
    hls?.destroy();
    hls = null;
    video.removeEventListener('canplay', play);
    video.removeEventListener('error', onError);
    video.removeEventListener('playing', playing);
    video.pause();
    video.removeAttribute('src');
    video.load();
    release();
  };
  const fail = (reason, detail) => {
    if (disposed) return;
    dispose();
    if (detail === undefined) onFailure(reason);
    else onFailure(reason, detail);
  };
  // Contract C1: hls.playingDate is the program time of the picture shown
  // (the relay writes EXT-X-PROGRAM-DATE-TIME); an older relay has none.
  const tellLatency = (t) => {
    if (reported !== 'playing') return;
    const date = hls?.playingDate;
    if (!(date instanceof Date)) return;
    const at = date.getTime();
    if (!Number.isFinite(at)) return;
    const behind = Math.max(0, t - at);
    if (Math.abs(behind - toldLatency) < VIDEO_LATENCY_STEP_MS) return;
    toldLatency = behind;
    try {
      onLatency(behind);
    } catch {
      // A listener's error must not end the session.
    }
  };
  // A named wrapper: `fail` itself would receive the event as its reason.
  const onError = () => fail('media-error');
  const restartStallClock = (t) => {
    lastProgressAt = t;
    reference = video.currentTime;
  };
  const play = () => {
    if (disposed) return;
    clearTimeout(startup);
    if (!started) {
      started = true;
      restartStallClock(now());
    }
    video.play().catch(() => {});
  };
  const onStartDeadline = () => {
    if (disposed || started) return;
    if (isHidden()) {
      wasHidden = true;
      startup = setTimeout(onStartDeadline, VIDEO_STARTUP_HIDDEN_RECHECK_MS);
      startup.unref?.();
      return;
    }
    if (wasHidden) {
      wasHidden = false;
      startup = setTimeout(onStartDeadline, startupTimeoutMs);
      startup.unref?.();
      return;
    }
    fail('startup-timeout');
  };
  const nudge = () => {
    try {
      if (hls) {
        hls.startLoad();
        const live = hls.liveSyncPosition;
        if (Number.isFinite(live) && live > video.currentTime + 1)
          video.currentTime = live;
      } else {
        video.src = mediaUrl;
        video.load?.();
      }
    } catch {
      // A nudge that throws changes nothing; the fail threshold still holds.
    }
    nudged = true;
    nudgeMoved = true;
  };
  const watch = () => {
    if (disposed) return;
    const t = now();
    const gap = t - lastTickAt;
    lastTickAt = t;
    // Before the first canplay the start deadline owns the session.
    if (!started) return;
    if (isHidden() || gap > VIDEO_TICK_GAP_LIMIT_MS) {
      restartStallClock(t);
      healthySince = null;
      return;
    }
    const time = video.currentTime;
    if (nudgeMoved) {
      nudgeMoved = false;
      reference = time;
    } else if (
      Number.isFinite(time) &&
      time !== reference &&
      // An element that cannot play (a fatal-error reload empties it and its
      // clock jumps to 0) has not made progress.
      !(video.readyState < 3)
    ) {
      reference = time;
      lastProgressAt = t;
      noticed = false;
      nudged = false;
      report('playing');
      tellLatency(t);
      if (healthySince === null) {
        healthySince = t;
        healthyReported = false;
      }
      if (!healthyReported && t - healthySince >= VIDEO_HEALTHY_RESET_MS) {
        healthyReported = true;
        fatals = 0;
        try {
          onHealthy();
        } catch {
          // A listener's error must not end the session.
        }
      }
      return;
    }
    healthySince = null;
    const idle = t - lastProgressAt;
    if (video.paused && !video.ended) resume();
    if (idle >= VIDEO_STALL_FAIL_MS) {
      fail('stalled');
      return;
    }
    if (idle >= VIDEO_STALL_NOTICE_MS && everPlayed && !noticed) {
      noticed = true;
      // Noticed again after a `playing` event without a moving clock: a
      // standstill that was already nudged still reads as recovering.
      report(nudged ? 'recovering' : 'stalled');
    }
    if (idle >= VIDEO_STALL_RECOVER_MS && !nudged) {
      nudge();
      if (everPlayed) report('recovering');
    }
  };
  video.addEventListener('canplay', play);
  video.addEventListener('error', onError);
  video.addEventListener('playing', playing);
  startup = setTimeout(onStartDeadline, startupTimeoutMs);
  startup.unref?.();
  watchdog = setInterval(watch, VIDEO_WATCHDOG_TICK_MS);
  watchdog.unref?.();
  const ready = (async () => {
    if (feedType !== 'hls') {
      video.src = mediaUrl;
      return;
    }
    try {
      const { default: Hls } = await loadHls();
      if (disposed) return;
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl'))
          video.src = mediaUrl;
        else fail('unsupported');
        return;
      }
      // Live edge (design task 1): start 2 target durations behind the
      // relay's newest segment, seek back to that point when playback falls
      // 4 behind (into media already buffered: liveSyncMode, hls.js 1.7),
      // and hold at most 10 s ahead and 10 s behind. Low-latency mode stays
      // at hls.js's default (on): in 1.7.3 only that mode plays up to
      // maxLiveSyncPlaybackRate to catch up, and for the relay's playlists
      // (no parts, no server control) it changes nothing else. Once a
      // playlist is read, the delay is set in seconds (liveDelayFor);
      // hls.js's own stall increase is off, this session adds its own.
      hls = new Hls({
        enableWorker: true,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 4,
        maxLiveSyncPlaybackRate: VIDEO_CATCH_UP_RATE,
        liveSyncOnStallIncrease: 0,
        liveSyncMode: 'buffered',
        backBufferLength: 10,
        maxBufferLength: 10,
        maxMaxBufferLength: 20,
        maxBufferSize: 16 * 1024 * 1024,
      });
      // hls.js reads both live from its config (latency controller, live
      // sync of the stream controller); the public targetLatency setter
      // would also do, but only for the target, not the seek-back limit.
      const applyDelay = () => {
        const delay = liveDelayFor(segmentDurations, freezes);
        if (!delay || !hls) return;
        hls.config.liveSyncDuration = delay.syncS;
        hls.config.liveMaxLatencyDuration = delay.maxS;
      };
      hls.on(Hls.Events.LEVEL_UPDATED, (_event, data) => {
        if (disposed) return;
        const fragments = data?.details?.fragments;
        if (!Array.isArray(fragments)) return;
        const durations = fragments.map((fragment) => fragment?.duration);
        if (!liveDelayFor(durations)) return;
        segmentDurations = durations;
        applyDelay();
      });
      const stalledDetail =
        Hls.ErrorDetails?.BUFFER_STALLED_ERROR ?? 'bufferStalledError';
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (disposed) return;
        // C2: the relay marked this camera's video unavailable; end quietly
        // (hls.js's own retries and this session's are both cut short).
        const unavailable = relayUnavailable(data);
        if (unavailable) {
          fail('unavailable', unavailable);
          return;
        }
        const busy = reportBusy ? relayBusy(data) : null;
        if (busy) {
          fail('busy', busy);
          return;
        }
        // A freeze (the buffer ran dry): hold 1 s more from now on.
        if (data?.details === stalledDetail) {
          freezes += 1;
          applyDelay();
        }
        if (!data?.fatal) return;
        fatals += 1;
        healthySince = null;
        if (fatals > VIDEO_FATAL_RETRY_LIMIT) {
          fail('fatal-error');
          return;
        }
        // A standstill that already reads as recovering keeps its text.
        if (everPlayed && reported !== 'recovering') report('stalled');
        clearTimeout(timer);
        timer = setTimeout(
          () => {
            if (disposed) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR)
              hls.recoverMediaError();
            else hls.loadSource(mediaUrl);
          },
          videoBackoffMs(fatals, {
            baseMs: VIDEO_FATAL_RETRY_BASE_MS,
            maxMs: VIDEO_FATAL_RETRY_MAX_MS,
            random,
          }),
        );
        timer.unref?.();
      });
      governor = setInterval(() => {
        if (disposed || !video.buffered?.length) return;
        const ahead =
          video.buffered.end(video.buffered.length - 1) - video.currentTime;
        // Some agency encoders publish less media time than wall time (C12,
        // C15). One gentle rule only: just before the buffer runs dry, play
        // at 0.95x; it never slows more and never touches a rate it did not
        // set, so it adds no delay and leaves hls.js's catch-up alone. While
        // it slows, hls.js's catch-up pauses (a rate limit of 1 makes its
        // latency controller leave the rate as it is).
        if (ahead < VIDEO_LOW_BUFFER_S) {
          if (hls) hls.config.maxLiveSyncPlaybackRate = 1;
          if (video.playbackRate !== VIDEO_LOW_BUFFER_RATE) {
            video.playbackRate = VIDEO_LOW_BUFFER_RATE;
            slowed = true;
          }
        } else {
          if (hls) hls.config.maxLiveSyncPlaybackRate = VIDEO_CATCH_UP_RATE;
          if (slowed) {
            slowed = false;
            if (video.playbackRate === VIDEO_LOW_BUFFER_RATE)
              video.playbackRate = 1;
          }
        }
      }, 1000);
      hls.attachMedia(video);
      hls.loadSource(mediaUrl);
    } catch {
      fail('decoder');
    }
  })();
  return { dispose, ready };
}
