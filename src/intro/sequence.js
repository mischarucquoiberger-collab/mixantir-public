/**
 * The opening's state machine: step(state, event) -> { state, effects }.
 * Pure: no DOM, no timers, no clock. Every event carries `now` (ms); the
 * host carries out the effects (it sets the timers it is asked for and
 * sends their events back).
 *
 * Phases: off -> video -> logo -> loading -> finale -> done. Not every
 * start passes every phase: the short loading page starts in `loading`,
 * the stand-by under the Mac overlay stays in `logo`.
 *
 * Kinds (the host's mode):
 * - full: the web page's whole opening: the loading page with the song
 *   and the white finale; the video first only when asked for (`video`,
 *   the address's ?intro=film: SPEC 17.2 point 5). Without it the splash
 *   starts at the logo as after a skip (at least 2.5 s of light).
 * - loading: the web page's short loading page: no video, no minimum time,
 *   a plain fade; with `song` (the web page, not the Mac app's windows:
 *   SPEC 17.2 point 7) the song starts at once when the browser lets it,
 *   unfiltered, fading in over 0.6 s, and plays on to its end after the
 *   page has gone.
 * - standby: the web page under the Mac app's launch overlay: plate and
 *   lettering only, until the overlay hands over (the host does that part)
 *   or a fallback fades it.
 * - overlay: the Mac app's overlay page: like full, but it waits for the
 *   shell's `play`, tells the shell what happens (`notify` effects), never
 *   ends by itself (only `finale` or `abort` end it: the shell's limits
 *   rule) and never reveals the page itself (the shell removes it once
 *   covered).
 *
 * The video ends with a cross-fade (SPEC 11.1 point 1): the plate fades in
 * over the video from takeoverAt - 0.25 s to takeoverAt + 0.15 s of media
 * time; at its end comes the takeover: the lettering fades in, the gate
 * opens, the song begins (fade-in 1.4 s, under the video's last sound),
 * the once-per-tab mark is written and the overlay reports video-done.
 * The phase `logo` lasts until the light begins (`loading`), 0.3 s after
 * the takeover, while the lettering still fades in (SPEC 13.1 point 4).
 *
 * The song's end (SPEC 17.1 point 3, 17.2 points 6 to 10): a song that
 * sounds when the app is revealed plays on to its own end (song-finish;
 * no loop then). While it plays on: a hidden page pauses it (0.3 s) and it
 * goes on when the page is seen again (on the web, and in the overlay
 * until covered; after that the Mac shell says `song-pause` and
 * `song-resume`); another media element of the page that starts to play
 * (`own-sound`) makes it fade out over 1 s, for good; the shell's
 * `song-stop` ends it over the time it asks for. `done` comes at the later
 * of the picture's end and the song's. The overlay says `released` when
 * its picture is released, with `{ song: true }` when its song plays on,
 * and then `song-ended { reason }` when the song is over; else
 * `released { song: false }` once every sound has stopped. A song that was never
 * heard (refused by the browser and never let play, or missing) has a
 * silent fade: it stops at once and `done` comes with the picture (SPEC
 * 13.1 point 11d). A host says that it reports the song being heard
 * (`start` with `songReports: true`, then `song-heard`); without that word
 * a song that was asked to play counts as heard.
 *
 * The white arrives on the beat (SPEC 12.4, 12.9 point 1), and the finale
 * never waits for it: when the song can be heard and its beat is known, the
 * finale's first part, from its start to full white, is stretched or
 * squeezed as a whole (finaleStretch) so that full white falls on the
 * nearest beat. The hold, the veil-out and the song's fade-out keep their
 * own times. The host gives the song's clock with the events that start the
 * finale (`songMs`: the clock of what is heard, only while the song can be
 * heard).
 */
import { peakTimes } from './progress.js';

export const PHASES = Object.freeze([
  'off',
  'video',
  'logo',
  'loading',
  'finale',
  'done',
]);

export const KINDS = Object.freeze(['full', 'loading', 'standby', 'overlay']);

/** Times of SPEC sections 3 and 11, in milliseconds. */
export const TIMES = Object.freeze({
  firstFrameMs: 2500,
  stallMs: 3000,
  unseenMs: 1500,
  skipFadeMs: 250,
  // A video that stalls or fails while it is seen fades out over this
  // (the plate beneath takes its place), never a hard cut.
  failFadeMs: 400,
  videoMaxMs: 40000,
  // The cross-fade runs from takeoverAt - crossLeadMs to takeoverAt +
  // crossTailMs of media time; the host hears of it crossPrepareMs earlier
  // so that it can schedule the fade by media time.
  crossLeadMs: 250,
  crossTailMs: 150,
  crossPrepareMs: 150,
  letteringMs: 600,
  // The light begins this long after the takeover or the skip, while the
  // lettering still fades in (SPEC 13.1 point 4; at most letteringMs).
  lightMs: 300,
  minTakeoverMs: 4000,
  minSkipMs: 2500,
  maxLoadingMs: 45000,
  expectMs: 2000,
  rampMs: 600,
  shortRampMs: 300,
  songInMs: 1400,
  // The short loading page's song fades in faster (SPEC 17.2 point 7).
  shortSongInMs: 600,
  songPauseMs: 300,
  // Another sound of the page starts: the song gives way (point 9).
  ownSoundMs: 1000,
  songSilenceMs: 300,
  // An Escape this soon after the takeover is the end of the press that
  // skipped (or a late skip), not a wish for silence (SPEC 11.10 point 58).
  escapeQuietMs: 1000,
  songOutBudgetMs: 10000,
  songOutMinMs: 2200,
  songOutMaxMs: 8000,
  plainEndMs: 500,
  failEndMs: 250,
  abortMs: 250,
  coverWaitMs: 20000,
  // The host paints covered within 200 ms (two frames); this is its limit.
  coverShownMs: 300,
  bloomMs: 700,
  veilDelayMs: 400,
  veilInMs: 500,
  holdMs: 120,
  veilOutMs: 1100,
});

/**
 * How far the finale's first part may be stretched or squeezed for the beat
 * (SPEC 12.9 point 1): its times are multiplied by a factor in this range.
 */
export const STRETCH = Object.freeze({ min: 0.75, max: 1.3 });

/** Reasons the video stage ends with (SPEC 10, `video-done`). */
export const VIDEO_REASONS = Object.freeze([
  'ended',
  'skipped',
  'error',
  'stalled',
  'unseen',
]);

const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const ACTIVE = new Set(['logo', 'loading']);
const VIDEO_TIMERS = [
  'first-frame',
  'video-max',
  'stall',
  'unseen',
  'skip-fade',
];

/**
 * The configuration of one start.
 * @param {object} options
 * @param {'full'|'loading'|'standby'|'overlay'} options.kind
 * @param {boolean} [options.video] overlay only: the video plays
 * @param {boolean} [options.sound] overlay only: sound is on
 * @param {'light'|'dark'} [options.tone] overlay only: the finale's tone
 * @param {boolean} [options.reducedMotion]
 * @param {boolean} [options.announce] overlay only: report video-done
 * @param {number} [options.takeoverAt] seconds
 * @param {object} [options.times] overrides of TIMES
 * @param {{ bpm: number, firstAt: number, minFactor?: number, maxFactor?: number }|null} [options.beat]
 *   the song's beat (song.json) and how far the finale may be stretched for
 *   it (look.json song.beat; default STRETCH); not under reduced motion
 * @param {number|null} [options.songMs] the song's length (it loops)
 * @param {boolean} [options.song] loading only: the short page has the song
 *   (the web page; never in the Mac app, whose shell plays it)
 */
export function sequenceConfig({
  kind,
  video,
  sound,
  tone = 'light',
  reducedMotion = false,
  announce = true,
  takeoverAt = 23.8,
  times = {},
  beat = null,
  songMs = null,
  song = false,
} = {}) {
  if (!KINDS.includes(kind)) throw new TypeError(`Unknown kind: ${kind}`);
  const t = { ...TIMES };
  for (const [key, value] of Object.entries(times || {}))
    if (key in TIMES && Number.isFinite(value) && value >= 0) t[key] = value;
  const overlay = kind === 'overlay';
  const shortSong = kind === 'loading' && song === true;
  return Object.freeze({
    kind,
    // The film first: the overlay unless the shell says no; the web page's
    // full opening only when asked for (SPEC 17.2 point 5; the host says).
    video: (kind === 'full' || overlay) && video !== false,
    // Whether this kind has the song at all, and whether sound starts on.
    song: kind === 'full' || overlay || shortSong,
    sound: kind === 'full' || shortSong || (overlay && sound !== false),
    // The overlay always ends covered (the shell removes it): white, or
    // black under reduced motion or when the shell asks for the dark tone.
    // The web page ends white only in the full sequence and only with
    // motion.
    finale: overlay
      ? reducedMotion || tone === 'dark'
        ? 'black'
        : 'white'
      : kind === 'full' && !reducedMotion
        ? 'white'
        : 'plain',
    reducedMotion: Boolean(reducedMotion),
    waitPlay: overlay,
    announce: overlay && announce !== false,
    takeoverAt: Number.isFinite(takeoverAt) ? takeoverAt : 23.8,
    beat:
      !reducedMotion &&
      beat &&
      Number.isFinite(beat.bpm) &&
      beat.bpm > 0 &&
      Number.isFinite(beat.firstAt)
        ? Object.freeze({
            bpm: beat.bpm,
            firstAt: beat.firstAt,
            minFactor: Number.isFinite(beat.minFactor)
              ? clamp(beat.minFactor, 0.5, 1)
              : STRETCH.min,
            maxFactor: Number.isFinite(beat.maxFactor)
              ? clamp(beat.maxFactor, 1, 2)
              : STRETCH.max,
          })
        : null,
    songMs: Number.isFinite(songMs) && songMs > 0 ? songMs : null,
    t: Object.freeze(t),
  });
}

/**
 * The grid point nearest to `at` (ms into the song's loop): points every
 * `step` ms from `first`; the grid starts again at `first` in every loop
 * of length `loop` (Infinity: the song is not known to loop).
 */
function nearestOnGrid(at, first, step, loop) {
  const last =
    loop === Infinity
      ? Infinity
      : first + Math.floor((loop - first) / step - 1e-9) * step;
  const candidates = [];
  if (at < first) {
    candidates.push(first);
    // The last point of the loop before.
    if (last !== Infinity) candidates.push(last - loop);
  } else {
    const k = Math.floor((at - first) / step + 1e-9);
    const below = first + k * step;
    candidates.push(Math.min(below, last));
    const above = below + step;
    // Past the loop's last point comes the next loop's first.
    candidates.push(above > last + 1e-6 ? loop + first : above);
  }
  return candidates.reduce((best, point) =>
    Math.abs(point - at) < Math.abs(best - at) ? point : best,
  );
}

/**
 * How the finale's first part (from its start to full white, `leadMs`) is
 * stretched or squeezed so that full white falls on the NEAREST beat of
 * the song (SPEC 12.9 point 1). Pure; the finale never waits.
 * The part's times are all multiplied by `factor`, which stays inside
 * minFactor..maxFactor: by at most half a beat either way, so on average
 * it costs nothing. Where the nearest beat is too far for those limits (a
 * slow song), the white aims at the nearest half beat, then at the nearest
 * quarter beat; where nothing fits, the part keeps its length.
 * @param {object} o
 * @param {number|null} o.songMs the song's clock now (ms, of what is heard);
 *   not a number when the song cannot be heard
 * @param {{ bpm: number, firstAt: number }|null} o.beat
 * @param {number} o.leadMs from the finale's start to full white
 * @param {number|null} [o.durationMs] the song's length: it loops, and its
 *   beat starts again at firstAt
 * @param {number} [o.minFactor]
 * @param {number} [o.maxFactor]
 * @returns {{ factor: number, changeMs: number, grid: 0|1|2|4 }} factor: of
 *   the part's times (1: as the look table has them); changeMs: the signed
 *   change of its length, whole ms; grid: what full white falls on (1 a
 *   beat, 2 a half beat, 4 a quarter beat, 0 nothing aimed at)
 */
export function finaleStretch({
  songMs,
  beat,
  leadMs,
  durationMs = null,
  minFactor = STRETCH.min,
  maxFactor = STRETCH.max,
}) {
  const none = { factor: 1, changeMs: 0, grid: 0 };
  if (
    !Number.isFinite(songMs) ||
    songMs < 0 ||
    !beat ||
    !(beat.bpm > 0) ||
    !Number.isFinite(beat.firstAt) ||
    !(leadMs > 0)
  )
    return none;
  const low = Number.isFinite(minFactor) ? Math.min(1, minFactor) : 1;
  const high = Number.isFinite(maxFactor) ? Math.max(1, maxFactor) : 1;
  const period = 60000 / beat.bpm;
  const first = Math.max(0, beat.firstAt * 1000);
  const loop =
    Number.isFinite(durationMs) && durationMs > first ? durationMs : Infinity;
  // The song's time at full white as the look table has it, in its loop.
  let white = songMs + leadMs;
  if (loop !== Infinity) white %= loop;
  for (const grid of [1, 2, 4]) {
    const change = nearestOnGrid(white, first, period / grid, loop) - white;
    const factor = (leadMs + change) / leadMs;
    if (factor >= low - 1e-9 && factor <= high + 1e-9)
      return change === 0
        ? { factor: 1, changeMs: 0, grid }
        : { factor, changeMs: Math.round(change), grid };
  }
  return none;
}

/**
 * Whether the video can start now and play to its end without waiting for
 * data (the web host's "first frame": frame 0 is on screen as a picture
 * already). Pure. `buffered`: seconds of media buffered from the start;
 * `elapsedMs`: since the video's request began, so buffered / elapsed is a
 * lower bound of the download rate (media seconds per second). Starts when
 * all of it is there, or when the download at that rate, with a margin,
 * stays ahead of playback to the end, with at least `leadS` buffered.
 */
export function playsThrough({
  buffered,
  elapsedMs,
  duration,
  margin = 1.25,
  leadS = 0.5,
}) {
  const have = Number.isFinite(buffered) ? Math.max(0, buffered) : 0;
  if (!(Number.isFinite(duration) && duration > 0)) return have >= leadS;
  if (have >= duration - 0.05) return true;
  if (!(Number.isFinite(elapsedMs) && elapsedMs > 0) || have < leadS)
    return false;
  const rate = have / (elapsedMs / 1000);
  // Playback reaches time m at m s; the download at (m - have) / rate s.
  const need = duration * Math.max(0, 1 - rate / margin) + leadS;
  return have >= Math.min(duration, need);
}

/** The state before `start`. */
export function initialState(cfg) {
  return Object.freeze({
    phase: 'off',
    cfg,
    now: 0,
    visible: true,
    soundOn: cfg.sound,
    firstFrame: false,
    firstFrameSent: false,
    playAsked: false,
    videoStarted: false,
    videoPlaying: false,
    playingSent: false,
    skipping: false,
    crossStarted: false,
    pauseRetried: false,
    lastTime: -1,
    videoReleased: !cfg.video,
    videoReason: null,
    pendingDone: null,
    song: 'idle',
    songSince: null,
    songAudibleMs: 0,
    songOut: false,
    tailCut: false,
    // The song plays on to its own end (song-finish), not fading out.
    playingOn: false,
    // Why the song plays on paused: a hidden page, the shell's word.
    tailHidden: false,
    tailHeld: false,
    // The overlay said `released`, and whether its song played on then.
    releasedSent: false,
    songEndReason: null,
    songReports: false,
    songHeard: false,
    silenced: false,
    quietUntil: null,
    loadingAt: null,
    lightAt: null,
    minAt: null,
    spanMs: null,
    minSpanMs: null,
    settled: false,
    settledAt: null,
    rampStarted: false,
    shellGone: false,
    covered: false,
    ending: null,
    visualDone: false,
    gateOpened: false,
    played: false,
    stages: Object.freeze([]),
  });
}

/**
 * One step.
 * @returns {{ state: object, effects: object[] }}
 */
export function step(state, event) {
  if (!state || !event || typeof event.type !== 'string')
    return { state, effects: [] };
  if (state.phase === 'done') return { state, effects: [] };
  if (state.phase === 'off' && event.type !== 'start')
    return { state, effects: [] };
  const s = { ...state };
  if (Number.isFinite(event.now)) s.now = Math.max(s.now, event.now);
  const fx = [];
  const run = HANDLERS[event.type];
  if (run) run(s, event, fx);
  s.stages = Object.freeze([...s.stages]);
  return { state: Object.freeze(s), effects: fx };
}

// Effects -------------------------------------------------------------------

const timer = (fx, name, ms) =>
  fx.push({ type: 'timer', name, ms: Math.max(0, Math.round(ms)) });
const clearTimer = (fx, name) => fx.push({ type: 'clear-timer', name });
const notify = (fx, name, detail) =>
  fx.push(detail ? { type: 'notify', name, detail } : { type: 'notify', name });
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const pauseFade = (s, event) =>
  Number.isFinite(event?.fadeMs)
    ? clamp(event.fadeMs, 0, 2000)
    : s.cfg.t.songPauseMs;

function releaseVideo(s, fx, fadeMs = 0) {
  if (s.videoReleased) return;
  s.videoReleased = true;
  fx.push({ type: 'video-release', fadeMs: Math.max(0, Math.round(fadeMs)) });
}

/** The song's audible time so far is counted up to now. */
function countAudible(s) {
  if (s.songSince !== null) {
    s.songAudibleMs += Math.max(0, s.now - s.songSince);
    s.songSince = null;
  }
}

/** The song may be heard from now (it is on and sound is on). */
function hearFrom(s) {
  if (s.song === 'on' && s.soundOn && s.songSince === null) s.songSince = s.now;
}

/**
 * The song is already fading out (the finale's long tail): cut it short
 * over `ms` and let it go then (SPEC 11.9 point 54). Once.
 */
function cutTail(s, fx, ms) {
  if (!s.songOut || s.tailCut) return;
  s.tailCut = true;
  s.playingOn = false;
  s.songEndReason = 'stopped';
  const fadeMs = unheard(s) ? 0 : Math.max(0, Math.round(ms));
  fx.push({ type: 'song-stop', fadeMs, curve: 'linear' });
  timer(fx, 'song-out', fadeMs);
}

/** Whether the song can only fade in silence: never heard in this start. */
const unheard = (s) => s.songReports && !s.songHeard;

/** Fade the song out and let it go once the fade is over. */
function stopSong(s, fx, fadeMs, curve = 'linear') {
  if (s.song === 'on' || s.song === 'paused') {
    countAudible(s);
    // A paused song is silent already, and so is one that was never heard
    // (refused, missing): it stops at once (SPEC 13.1 point 11d).
    const ms =
      s.song === 'paused' || unheard(s) ? 0 : Math.max(0, Math.round(fadeMs));
    fx.push({ type: 'song-stop', fadeMs: ms, curve });
    s.songOut = true;
    s.songEndReason = 'stopped';
    timer(fx, 'song-out', ms);
  }
  s.song = 'off';
}

/**
 * After the app is shown, a song still sounding plays on to its own end
 * (the recording ends in silence by itself: no fade, no loop). The host
 * says `song-ended` then; this limit lets it go if that word never comes.
 */
const SONG_END_SLACK_MS = 2000;
const SONG_END_LIMIT_MS = 90000;

/** Whether the song is heard now: on, sound on, seen, not refused. */
const sounding = (s) =>
  s.song === 'on' && s.soundOn && !s.silenced && s.visible && !unheard(s);

/**
 * The reveal: a sounding song plays on to its end (the sequence ends only
 * then); a song that does not sound stops at once, as before.
 */
function finishSong(s, fx) {
  if (!sounding(s)) {
    stopSong(s, fx, 0);
    return;
  }
  countAudible(s);
  s.song = 'off';
  s.songOut = true;
  s.playingOn = true;
  fx.push({ type: 'song-finish' });
  armSongEnd(s, fx);
}

/** The limit for a song that plays on: its length and a little. */
function armSongEnd(s, fx) {
  timer(
    fx,
    'song-out',
    (s.cfg.songMs ?? SONG_END_LIMIT_MS) + SONG_END_SLACK_MS,
  );
}

/**
 * A song that plays on is held (`why`: 'hidden' or 'shell') or let go on
 * (SPEC 17.2 point 10): it pauses with a 0.3 s fade while anything holds
 * it, and goes on when nothing does; its limit counts again from then.
 */
function holdTail(s, fx, why, on, fadeMs = s.cfg.t.songPauseMs) {
  if (!s.playingOn) return;
  const before = s.tailHidden || s.tailHeld;
  if (why === 'hidden') s.tailHidden = on;
  else s.tailHeld = on;
  const after = s.tailHidden || s.tailHeld;
  if (before === after) return;
  if (after) fx.push({ type: 'song-pause', fadeMs });
  else {
    fx.push({ type: 'song-resume', fadeMs });
    armSongEnd(s, fx);
  }
}

/** The song has played to its end (or was cut short): it may go now. */
function songGone(s, fx, reason = null) {
  if (!s.songOut) return;
  s.songOut = false;
  s.playingOn = false;
  if (reason) s.songEndReason = reason;
  clearTimer(fx, 'song-out');
  if (s.cfg.kind !== 'overlay') fx.push({ type: 'song-release' });
  maybeDone(s, fx);
}

function openGate(s, fx) {
  if (s.gateOpened) return;
  s.gateOpened = true;
  fx.push({ type: 'gate-open' });
}

const leastRamp = (s) =>
  s.cfg.kind === 'loading' ? s.cfg.t.shortRampMs : s.cfg.t.rampMs;

/** When the light begins after the takeover: inside the lettering's fade. */
const lightDelay = (s) => Math.min(s.cfg.t.lightMs, s.cfg.t.letteringMs);

/**
 * The loading page begins: limits, the span of the light (SPEC 11.1 point
 * 10), the song when due. The light itself begins `lightMs` later (while
 * the lettering fades in: SPEC 13.1 point 4).
 */
function beginLoading(s, fx, minMs, lightMs) {
  if (s.loadingAt !== null) return;
  s.loadingAt = s.now;
  s.lightAt = s.now + lightMs;
  s.minAt = s.now + minMs;
  // The minimum from the light's start, and T: the expected time only
  // shapes the rise until the app has settled (SPEC 11.9 point 49).
  s.minSpanMs = Math.max(0, s.minAt - s.lightAt);
  s.spanMs = Math.max(1, s.minSpanMs, s.cfg.t.expectMs);
  fx.push({
    type: 'loading-begin',
    lightMs: Math.round(lightMs),
    spanMs: Math.round(s.spanMs),
    minSpanMs: Math.round(s.minSpanMs),
    rampMs: leastRamp(s),
  });
  // The web host's hard limit; the overlay never ends by itself.
  if (s.cfg.kind !== 'overlay') timer(fx, 'max', s.cfg.t.maxLoadingMs);
  if (s.cfg.kind === 'standby') return;
  if (lightMs > 0 && s.phase === 'logo') timer(fx, 'logo', lightMs);
  else if (ACTIVE.has(s.phase)) s.phase = 'loading';
}

/** The song when due; the end of the light once the app has settled. */
function settle(s, fx) {
  if (!ACTIVE.has(s.phase) || s.ending) return;
  if (
    s.cfg.song &&
    s.loadingAt !== null &&
    s.soundOn &&
    s.visible &&
    !s.silenced
  ) {
    if (s.song === 'idle') {
      s.song = 'on';
      hearFrom(s);
      fx.push({
        type: 'song-start',
        fadeMs:
          s.cfg.kind === 'loading' ? s.cfg.t.shortSongInMs : s.cfg.t.songInMs,
      });
    } else if (s.song === 'paused') {
      s.song = 'on';
      hearFrom(s);
      fx.push({ type: 'song-resume', fadeMs: s.cfg.t.songPauseMs });
    }
  }
  if (s.settled && !s.rampStarted && s.loadingAt !== null) {
    s.rampStarted = true;
    if (s.cfg.kind === 'standby') {
      if (s.shellGone) plainEnd(s, fx, s.cfg.t.plainEndMs, 'plain');
      else timer(fx, 'cover-wait', s.cfg.t.coverWaitMs);
      return;
    }
    const { top } = peakTimes({
      spanMs: s.spanMs,
      minSpanMs: s.minSpanMs,
      settledOffset: s.settledAt - s.lightAt,
      rampMs: leastRamp(s),
    });
    const ms = Math.max(0, Math.round(s.lightAt + top - s.now));
    fx.push({ type: 'progress-final', ms });
    timer(fx, 'peak', ms);
  }
}

/** video-done for the shell (once; not after a reload past the video). */
function announceDone(s, fx, reason) {
  if (s.cfg.announce)
    notify(fx, 'video-done', {
      reason: reason === 'takeover' ? 'ended' : reason,
    });
}

/** The video stage is over: the plate and the lettering stand. */
function takeover(s, fx, reason) {
  for (const name of VIDEO_TIMERS) clearTimer(fx, name);
  s.skipping = false;
  s.videoReason = reason;
  s.phase = 'logo';
  s.quietUntil = s.now + s.cfg.t.escapeQuietMs;
  fx.push({ type: 'takeover', reason });
  openGate(s, fx);
  // Once per tab, whatever the reason the video ended (SPEC 11.4 point 28).
  if (!s.played) {
    s.played = true;
    fx.push({ type: 'mark-played' });
  }
  // After the cross-fade the video plays on unseen until its sound ends.
  // A video that stalled or failed while it was seen fades out.
  if (reason !== 'takeover')
    releaseVideo(
      s,
      fx,
      (reason === 'stalled' || reason === 'error') &&
        s.videoPlaying &&
        s.visible
        ? s.cfg.t.failFadeMs
        : 0,
    );
  if (s.cfg.kind === 'overlay' && !s.playAsked) {
    // Never video-done before play: the shell hears of it then.
    s.pendingDone = reason;
    return;
  }
  announceDone(s, fx, reason);
  beginLoading(
    s,
    fx,
    reason === 'takeover' ? s.cfg.t.minTakeoverMs : s.cfg.t.minSkipMs,
    lightDelay(s),
  );
  settle(s, fx);
}

/** Overlay without video: the shell said play, the loading page starts. */
function beginOverlayLoading(s, fx) {
  if (s.loadingAt !== null) return;
  announceDone(s, fx, 'skipped');
  fx.push({ type: 'takeover', reason: 'skipped' });
  beginLoading(s, fx, s.cfg.t.minSkipMs, lightDelay(s));
  settle(s, fx);
}

/** From the finale's start to full white (black: the veil-in alone). */
const finaleLead = (s) =>
  s.cfg.finale === 'black'
    ? s.cfg.t.veilInMs
    : s.cfg.t.veilDelayMs + s.cfg.t.veilInMs;

/**
 * The finale, at once, with full white on the beat when the song can be
 * heard (SPEC 12.4, 12.9 point 1): its first part is stretched or squeezed
 * by finaleStretch(). `event.songMs` is the clock of what is heard, given
 * by the host only while the song can be heard. Without a heard song, a
 * beat (reduced motion, songEffects off, no song data) or a song that is on:
 * factor 1. The same for a finale the Mac shell forces.
 */
function finaleOnBeat(s, fx, event) {
  if (s.ending) return;
  const heard =
    s.song === 'on' &&
    s.soundOn &&
    !s.silenced &&
    s.visible &&
    Number.isFinite(event?.songMs);
  const beat = s.cfg.beat;
  const { factor, changeMs } = heard
    ? finaleStretch({
        songMs: event.songMs,
        beat,
        leadMs: finaleLead(s),
        durationMs: s.cfg.songMs,
        minFactor: beat?.minFactor,
        maxFactor: beat?.maxFactor,
      })
    : { factor: 1, changeMs: 0 };
  // The host writes the change down for checks (data-mx-beat).
  fx.push({ type: 'beat', factor, changeMs });
  startFinale(s, fx, factor);
}

function startFinale(s, fx, stretch = 1) {
  if (s.ending) return;
  // The shell forced the finale during the video: it still hears that the
  // video is done (never before play).
  if (s.phase === 'video' && s.cfg.kind === 'overlay' && s.playAsked)
    announceDone(s, fx, 'skipped');
  for (const name of VIDEO_TIMERS) clearTimer(fx, name);
  releaseVideo(s, fx);
  openGate(s, fx);
  s.phase = 'finale';
  s.ending = 'finale';
  const { t } = s.cfg;
  fx.push({
    type: 'finale',
    colour: s.cfg.finale === 'black' ? 'black' : 'white',
    // The first part's times are multiplied by this (stage.finale).
    stretch,
  });
  finishSong(s, fx);
  const covered = Math.round(finaleLead(s) * stretch);
  timer(fx, 'finale-covered', covered);
  if (s.cfg.kind !== 'overlay') {
    timer(fx, 'finale-reveal', covered + t.holdMs);
    timer(fx, 'finale-end', covered + t.holdMs + t.veilOutMs);
  }
}

/** A plain fade (short loading page, limits) or the failure fade. */
function plainEnd(s, fx, ms, kind) {
  if (s.ending) return;
  for (const name of VIDEO_TIMERS) clearTimer(fx, name);
  releaseVideo(s, fx);
  openGate(s, fx);
  s.phase = 'finale';
  s.ending = kind;
  fx.push({ type: 'end', kind, ms: Math.round(ms) });
  if (kind === 'plain') finishSong(s, fx);
  else stopSong(s, fx, ms);
  timer(fx, 'end', ms);
}

function fail(s, fx) {
  if (s.ending === 'fail' || s.ending === 'abort') return;
  // A failure during the finale ends it at once too.
  s.ending = null;
  plainEnd(s, fx, s.cfg.t.failEndMs, 'fail');
}

/** The picture is over: removed (web) or covered (overlay). */
function visualEnd(s, fx) {
  if (s.visualDone) return;
  s.visualDone = true;
  if (s.cfg.kind !== 'overlay') fx.push({ type: 'remove' });
  maybeDone(s, fx);
}

/**
 * Done at the later of the picture's end and the song's. The overlay says
 * `released` with the picture when its song plays on (SPEC 17.2 point 6),
 * and `song-ended` when that song is over; otherwise `released` once every
 * sound has stopped, as before.
 */
function maybeDone(s, fx) {
  if (!s.visualDone) return;
  const overlay = s.cfg.kind === 'overlay';
  if (overlay && !s.releasedSent && s.songOut && s.playingOn) {
    s.releasedSent = true;
    notify(fx, 'released', { song: true });
    return;
  }
  if (s.songOut) return;
  if (overlay) {
    fx.push({ type: 'song-release' });
    if (s.releasedSent)
      notify(fx, 'song-ended', { reason: s.songEndReason ?? 'ended' });
    else {
      s.releasedSent = true;
      notify(fx, 'released', { song: false });
    }
  }
  s.phase = 'done';
}

function playVideo(s, fx) {
  if (s.videoStarted || !s.visible || s.videoReleased) return;
  s.videoStarted = true;
  fx.push({ type: 'video-play' });
  timer(fx, 'video-max', s.cfg.t.videoMaxMs);
  timer(fx, 'stall', s.cfg.t.stallMs);
}

/**
 * Escape or a media key during the loading page: the song goes for good;
 * in the finale's tail it is cut short.
 */
function silence(s, fx) {
  if (s.silenced) return;
  s.silenced = true;
  fx.push({ type: 'silence' });
  if (!s.ending) stopSong(s, fx, s.cfg.t.songSilenceMs);
  else cutTail(s, fx, s.cfg.t.songSilenceMs);
}

// Handlers ------------------------------------------------------------------

const HANDLERS = {
  start(s, event, fx) {
    if (s.phase !== 'off') return;
    const { cfg } = s;
    // A page that starts hidden counts as hidden from time 0.
    if (event.visible === false) s.visible = false;
    // The host will say when the song is really heard (song-heard).
    if (event.songReports === true) s.songReports = true;
    if (cfg.video) {
      s.phase = 'video';
      timer(fx, 'first-frame', cfg.t.firstFrameMs);
      if (!s.visible) timer(fx, 'unseen', cfg.t.unseenMs);
      return;
    }
    s.phase = 'logo';
    if (cfg.kind === 'overlay') return; // the loading page starts with play
    if (cfg.kind === 'full') {
      // The splash without the film (SPEC 17.2 point 5): as after a skip,
      // the lettering, then the light and the song.
      takeover(s, fx, 'skipped');
      return;
    }
    fx.push({ type: 'takeover', reason: cfg.kind });
    beginLoading(s, fx, 0, 0);
    settle(s, fx);
  },

  'first-frame'(s, event, fx) {
    if (s.firstFrame) return;
    s.firstFrame = true;
    if (s.cfg.kind === 'overlay' && !s.firstFrameSent) {
      s.firstFrameSent = true;
      notify(fx, 'first-frame');
    }
    if (s.phase !== 'video') return;
    clearTimer(fx, 'first-frame');
    if (s.skipping) return;
    if (!s.cfg.waitPlay || s.playAsked) playVideo(s, fx);
  },

  play(s, event, fx) {
    if (s.playAsked) return;
    s.playAsked = true;
    if (s.cfg.kind !== 'overlay') return;
    if (s.phase === 'video') {
      if (!s.skipping) playVideo(s, fx);
    } else if (s.phase === 'logo') {
      if (s.pendingDone) {
        // The video was over before the window showed: say so now.
        announceDone(s, fx, s.pendingDone);
        s.pendingDone = null;
        beginLoading(s, fx, s.cfg.t.minSkipMs, lightDelay(s));
        settle(s, fx);
      } else beginOverlayLoading(s, fx);
    }
  },

  playing(s, event, fx) {
    if (s.phase !== 'video') return;
    s.videoPlaying = true;
    if (s.cfg.kind === 'overlay' && !s.playingSent) {
      s.playingSent = true;
      notify(fx, 'playing');
    }
  },

  'video-waiting'() {
    // Counted by the host; a stall is time that does not advance.
  },

  'video-time'(s, event, fx) {
    if (s.phase !== 'video' || s.skipping || !Number.isFinite(event.t)) return;
    const { t } = s.cfg;
    // "Stalled": playing, visible, and the time has not advanced for 3 s.
    if (event.t > s.lastTime) {
      s.lastTime = event.t;
      if (s.videoStarted && s.visible) timer(fx, 'stall', t.stallMs);
    }
    // In whole milliseconds of media time, so 23.2 s is 23.2 s.
    const at = Math.round(event.t * 1000);
    const takeoverMs = Math.round(s.cfg.takeoverAt * 1000);
    const crossMs = takeoverMs - t.crossLeadMs;
    if (!s.crossStarted && at >= crossMs - t.crossPrepareMs) {
      s.crossStarted = true;
      fx.push({
        type: 'crossfade',
        from: crossMs / 1000,
        ms: t.crossLeadMs + t.crossTailMs,
      });
    }
    if (at >= takeoverMs + t.crossTailMs) takeover(s, fx, 'takeover');
  },

  /** A pause nobody asked for while the page is seen: one retry, then skip. */
  'video-paused'(s, event, fx) {
    if (s.phase !== 'video' || s.skipping || !s.visible || !s.videoStarted)
      return;
    if (!s.pauseRetried) {
      s.pauseRetried = true;
      fx.push({ type: 'video-resume' });
      timer(fx, 'stall', s.cfg.t.stallMs);
    } else takeover(s, fx, 'stalled');
  },

  'video-ended'(s, event, fx) {
    if (s.phase === 'video')
      takeover(s, fx, s.skipping ? 'skipped' : 'takeover');
    releaseVideo(s, fx);
  },

  'video-failed'(s, event, fx) {
    const reason = event.reason === 'stalled' ? 'stalled' : 'error';
    if (s.phase === 'video') takeover(s, fx, s.skipping ? 'skipped' : reason);
    else releaseVideo(s, fx);
  },

  skip(s, event, fx) {
    // While the lettering fades in (right after the video), and for a
    // second after the takeover, an Escape is a late skip or the end of
    // the press that skipped: nothing to do.
    if (s.phase === 'logo') return;
    if (s.quietUntil !== null && s.now < s.quietUntil && !s.ending) return;
    if (s.phase === 'loading' || s.phase === 'finale') {
      // Escape on the loading page (also a second press) or in the song's
      // tail: silence.
      if (s.cfg.song) silence(s, fx);
      return;
    }
    if (s.phase !== 'video' || s.skipping) return;
    if (!s.videoStarted) {
      takeover(s, fx, 'skipped');
      return;
    }
    s.skipping = true;
    for (const name of ['unseen', 'stall', 'video-max']) clearTimer(fx, name);
    fx.push({ type: 'video-fade', ms: s.cfg.t.skipFadeMs });
    timer(fx, 'skip-fade', s.cfg.t.skipFadeMs);
  },

  /** A media key (pause, stop): the opening is silent from now on. */
  silence(s, event, fx) {
    silence(s, fx);
  },

  hidden(s, event, fx) {
    if (!s.visible) return;
    s.visible = false;
    if (s.phase === 'video' && !s.skipping) {
      clearTimer(fx, 'stall');
      if (s.videoStarted) fx.push({ type: 'video-pause' });
      timer(fx, 'unseen', s.cfg.t.unseenMs);
    }
    // The overlay's visibility rule ends at covered: the song's fade runs on.
    if (s.song === 'on' && !s.covered) {
      countAudible(s);
      s.song = 'paused';
      fx.push({ type: 'song-pause', fadeMs: s.cfg.t.songPauseMs });
    } else if (s.playingOn && !s.covered) {
      // A song that plays on pauses while the page is hidden and goes on
      // when it is seen again (SPEC 17.2 point 10).
      holdTail(s, fx, 'hidden', true);
    } else if (s.songOut && !s.covered) {
      // A hidden page does not go on sounding in a fade-out.
      cutTail(s, fx, s.cfg.t.songPauseMs);
    }
  },

  visible(s, event, fx) {
    if (s.visible) return;
    s.visible = true;
    if (s.tailHidden && !s.covered) holdTail(s, fx, 'hidden', false);
    if (s.phase === 'video' && !s.skipping) {
      clearTimer(fx, 'unseen');
      if (s.videoStarted) {
        fx.push({ type: 'video-resume' });
        timer(fx, 'stall', s.cfg.t.stallMs);
      } else if (s.firstFrame && (!s.cfg.waitPlay || s.playAsked))
        playVideo(s, fx);
    }
    settle(s, fx);
  },

  stage(s, event, fx) {
    const name = String(event.stage);
    if (!STAGE_PATTERN.test(name)) return;
    if (!s.stages.includes(name)) s.stages = [...s.stages, name];
    if (name === 'failed') {
      // The overlay leaves a failed page to the shell (it sends abort).
      if (s.cfg.kind !== 'overlay') fail(s, fx);
      return;
    }
    if (name === 'settled' && !s.settled) {
      s.settled = true;
      s.settledAt = s.now;
      settle(s, fx);
    }
  },

  failed(s, event, fx) {
    HANDLERS.stage(s, { stage: 'failed' }, fx);
  },

  'shell-gone'(s, event, fx) {
    if (s.shellGone) return;
    s.shellGone = true;
    if (s.cfg.kind === 'standby' && s.settled && !s.ending)
      plainEnd(s, fx, s.cfg.t.plainEndMs, 'plain');
  },

  finale(s, event, fx) {
    if (s.ending) return;
    if (s.cfg.finale === 'plain') plainEnd(s, fx, s.cfg.t.plainEndMs, 'plain');
    else finaleOnBeat(s, fx, event);
  },

  sound(s, event, fx) {
    const on = event.on !== false;
    if (s.soundOn === on) return;
    if (!on) countAudible(s);
    s.soundOn = on;
    // Opening Sound switched off while the song plays on under the app: it
    // goes at once, and the sequence ends.
    if (!on) cutTail(s, fx, s.cfg.t.songSilenceMs);
    if (on) hearFrom(s);
    fx.push({ type: 'sound', on });
    if (on) settle(s, fx);
  },

  'sound-unlocked'(s, event, fx) {
    fx.push({ type: 'sound-unlocked' });
  },

  /** The song played to its own end under the app (song-finish). */
  'song-ended'(s, event, fx) {
    if (s.playingOn) songGone(s, fx, 'ended');
    else songGone(s, fx);
  },

  /**
   * The Mac shell ends a song that plays on (SPEC 17.2 point 6: Stop Music,
   * the app's own sound, the window gone): over `fadeMs`, for good.
   */
  'song-stop'(s, event, fx) {
    const ms = Number.isFinite(event.fadeMs)
      ? clamp(event.fadeMs, 0, 2000)
      : s.cfg.t.songSilenceMs;
    if (s.playingOn || s.songOut) cutTail(s, fx, ms);
  },

  /** The Mac shell: the app's windows cannot be seen, or again (point 10). */
  'song-pause'(s, event, fx) {
    holdTail(s, fx, 'shell', true, pauseFade(s, event));
  },
  'song-resume'(s, event, fx) {
    holdTail(s, fx, 'shell', false, pauseFade(s, event));
  },

  /**
   * Another sound of the page starts (a media element of the app): the
   * song gives way over 1 s and is over (SPEC 17.2 point 9).
   */
  'own-sound'(s, event, fx) {
    if (!s.cfg.song || s.silenced) return;
    if (s.song === 'on' || s.song === 'paused') {
      s.silenced = true;
      stopSong(s, fx, s.cfg.t.ownSoundMs);
    } else if (s.songOut) cutTail(s, fx, s.cfg.t.ownSoundMs);
  },

  /** The host heard the song play (not refused, not missing, not muted). */
  'song-heard'(s) {
    s.songHeard = true;
  },

  abort(s, event, fx) {
    if (s.ending === 'abort') return;
    for (const name of VIDEO_TIMERS) clearTimer(fx, name);
    releaseVideo(s, fx);
    s.phase = 'finale';
    s.ending = 'abort';
    fx.push({ type: 'end', kind: 'abort', ms: s.cfg.t.abortMs });
    if (s.song === 'on' || s.song === 'paused')
      stopSong(s, fx, s.cfg.t.abortMs);
    else cutTail(s, fx, s.cfg.t.abortMs);
    s.song = 'off';
    timer(fx, 'end', s.cfg.t.abortMs);
  },

  /** The overlay's covered is on screen and was sent to the shell. */
  'covered-shown'(s, event, fx) {
    if (s.cfg.kind !== 'overlay' || !s.covered || s.ending !== 'finale') return;
    clearTimer(fx, 'covered-shown');
    visualEnd(s, fx);
  },

  /** The Mac shell covers the page (data-mx-handoff): the host takes over. */
  handoff(s, event, fx) {
    releaseVideo(s, fx);
    stopSong(s, fx, s.cfg.t.songSilenceMs);
    cutTail(s, fx, s.cfg.t.songSilenceMs);
    openGate(s, fx);
    fx.push({ type: 'handoff' });
    s.phase = 'done';
  },

  timer(s, event, fx) {
    const { t } = s.cfg;
    switch (event.name) {
      case 'first-frame':
        if (s.phase === 'video' && !s.firstFrame && !s.skipping)
          takeover(s, fx, 'stalled');
        break;
      case 'video-max':
      case 'stall':
        if (s.phase === 'video' && !s.skipping && s.videoStarted)
          takeover(s, fx, 'stalled');
        break;
      case 'unseen':
        if (s.phase === 'video' && !s.visible && !s.skipping)
          takeover(s, fx, 'unseen');
        break;
      case 'skip-fade':
        if (s.phase === 'video' && s.skipping) takeover(s, fx, 'skipped');
        break;
      case 'logo':
        if (s.phase === 'logo' && !s.ending) {
          s.phase = 'loading';
          settle(s, fx);
        }
        break;
      case 'peak':
        if (ACTIVE.has(s.phase) && !s.ending) {
          if (s.cfg.finale === 'plain') plainEnd(s, fx, t.plainEndMs, 'plain');
          else finaleOnBeat(s, fx, event);
        }
        break;
      case 'max':
        if (
          s.cfg.kind !== 'overlay' &&
          (ACTIVE.has(s.phase) || s.phase === 'video') &&
          !s.ending
        )
          plainEnd(s, fx, t.plainEndMs, 'plain');
        break;
      case 'cover-wait':
        if (s.cfg.kind === 'standby' && !s.ending)
          plainEnd(s, fx, t.plainEndMs, 'plain');
        break;
      case 'finale-covered':
        if (s.ending === 'finale') {
          fx.push({
            type: 'covered',
            tone: s.cfg.finale === 'black' ? 'dark' : 'light',
          });
          // The overlay: the shell hears `covered` once it is painted (the
          // host says so with covered-shown); released only after that.
          if (s.cfg.kind === 'overlay') {
            s.covered = true;
            timer(fx, 'covered-shown', t.coverShownMs);
            // Its visibility rule ends here: a song held by a hidden page
            // goes on (the shell holds it from now on).
            if (s.tailHidden) holdTail(s, fx, 'hidden', false);
          }
        }
        break;
      case 'covered-shown':
        HANDLERS['covered-shown'](s, event, fx);
        break;
      case 'finale-reveal':
        if (s.ending === 'finale') fx.push({ type: 'finale-reveal' });
        break;
      case 'finale-end':
        if (s.ending === 'finale') visualEnd(s, fx);
        break;
      case 'end':
        if (s.ending && s.ending !== 'finale') {
          if (s.cfg.kind === 'overlay') s.covered = true;
          visualEnd(s, fx);
        }
        break;
      case 'song-out':
        // The limit of a song that plays on, or the end of a fade-out.
        songGone(s, fx, s.playingOn ? 'failed' : null);
        break;
      default:
        break;
    }
  },
};
