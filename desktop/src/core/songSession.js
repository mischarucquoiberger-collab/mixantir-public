// The song after the opening (SPEC 17.2 points 6 to 10): one pure reducer
// for the app's whole run. The opening ends with its picture; a song that
// still plays then is the song session's, in the overlay's hidden page,
// until the page says it is over or a limit of the song's length plus 10 s
// of playing time has passed. When the app's page starts to load again in
// one of its windows after the opening and Opening Sound is on, the session
// starts the song in a hidden song-only page of the overlay (the overlay's
// page may sound without a gesture, the app's page may not), unless one is
// playing: then it simply goes on. Never two songs at once.
//
// `step(state, event)` returns the next state and a list of effects (plain
// data) that src/shell/intro.js carries out. No Electron, no timers, no
// clock: every event carries its time `at` in ms, and every limit is a
// timer the driver arms and fires when an effect asks for it.
//
// What the pages say and are told is the contract of
// src/core/introMessages.js (and src/intro/hosts/overlayRun.js).
//
// Phases:
//   idle      no song
//   starting  a song-only page is loading; its song has not begun
//   playing   a song plays (or is paused: `paused`)
//   stopping  the page was asked to end its song (Stop Music, the app's own
//             sound, Opening Sound off) and fades it out
//   over      the app quits: nothing starts again
//
// Events carry the song's place as `place` (seconds into the song) and its
// length as `length` (seconds); `at` is always the event's time.
//
// Log lines: `song start way=opening|load at=<s>` (at: where in the song it
// is, in seconds) and `song end reason=ended|stopped|own-sound|closed|quit|
// limit|failed ms=<played>` (ms: how long it played in the session, the
// pauses left out). A song-only page that goes before its song began logs
// `song not-started reason=<the same reasons>` instead, so that every
// `song end` has its `song start`.

/** Time limits and fades in ms. */
export const SONG_LIMITS = Object.freeze({
  start: 5_000, // a song-only page that has not begun its song by then failed
  slack: 10_000, // the limit is the song's length plus this much playing time
  length: 90_000, // the song's length when the page did not say it
  stopAnswer: 1_000, // after a stop's fade: the page's song-ended by then
});

export const SONG_FADES = Object.freeze({
  stop: 250, // Stop Music (SPEC 17.2 point 8)
  ownSound: 1_000, // the app's own sound (point 9)
  pause: 300, // a window that cannot be seen (point 10)
  sound: 300, // Opening Sound switched off (as during the opening)
  load: 600, // a song started by a load fades in over this (the page's own)
});

/** Why a song ends (the `song end` line). */
export const SONG_END_REASONS = Object.freeze([
  'ended',
  'stopped',
  'own-sound',
  'closed',
  'quit',
  'limit',
  'failed',
]);

/** Every effect type the reducer emits. */
export const SONG_EFFECTS = Object.freeze([
  'open-page', // { page }: make a hidden song-only page and load it
  'send', // { page, command }: a command for that page (SPEC 17.2 point 6)
  'close-page', // { page }: close that page's web contents (its sound stops)
  'arm', // { name, ms, id }: start timer `name`; fire { type: 'timer', name, id }
  'clear', // { name }: stop timer `name`
  'log', // { text }: one line for desktop.log
]);

/**
 * The state of the app's song before anything happened.
 * @param {{ sound?: boolean, songContinues?: boolean, seen?: boolean,
 *   limits?: Partial<typeof SONG_LIMITS> }} [options]
 *   sound: Opening Sound; songContinues: the continuing rule (init carries
 *   it); seen: whether one of the app's windows can be seen
 */
export function createSongSession({
  sound = true,
  songContinues = true,
  seen = true,
  limits = null,
} = {}) {
  const merged = { ...SONG_LIMITS };
  if (limits && typeof limits === 'object')
    for (const name of Object.keys(SONG_LIMITS)) {
      const value = limits[name];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
        merged[name] = value;
    }
  return {
    phase: 'idle',
    sound: sound !== false,
    songContinues: songContinues !== false,
    seen: seen !== false,
    limits: merged,
    page: 0, // the number of the current song's page (0: none yet)
    way: null, // 'opening' | 'load'
    paused: false,
    lengthMs: null,
    playedMs: 0,
    since: null, // when it last began to play (ms), null while it does not
    stopReason: null, // the shell's own reason for a stop it asked for
    begun: false, // whether the song under way has begun (its `song start`)
    loadWaiting: false, // a load came while the song faded out (stopping)
    timers: {},
    nextTimerId: 1,
  };
}

/** True while a song is heard (Stop Music is enabled then). */
export function isSongSounding(state) {
  return state?.phase === 'playing' && state.paused !== true;
}

/**
 * Whether one of the app's windows can be seen (SPEC 17.2 point 10), from
 * its windows: a window counts once it has been shown. Help > Restart
 * Server's new window exists before it is shown (it shows on its first
 * paint); counted at once it would pause a song that plays on through the
 * restart for that moment. null: no window counts yet, nothing changes.
 * @param {Array<{ visible: boolean, minimized: boolean, shown: boolean }>|null} windows
 * @returns {boolean|null}
 */
export function seenFromWindows(windows) {
  if (!Array.isArray(windows)) return null;
  const counted = windows.filter((win) => win?.shown === true);
  if (counted.length === 0) return null;
  return counted.some((win) => win.visible === true && win.minimized !== true);
}

/** True while a song is under way (it plays, is paused, starts or fades). */
export function hasSong(state) {
  return ['starting', 'playing', 'stopping'].includes(state?.phase);
}

// ---------------------------------------------------------------------------
// Helpers. `ctx` is { s, effects, at }.

function log(ctx, text) {
  ctx.effects.push({ type: 'log', text });
}

function arm(ctx, name, ms) {
  const id = ctx.s.nextTimerId;
  ctx.s.nextTimerId += 1;
  ctx.s.timers[name] = id;
  ctx.effects.push({ type: 'arm', name, ms: Math.max(0, Math.round(ms)), id });
}

function clear(ctx, name) {
  if (ctx.s.timers[name] === undefined) return;
  delete ctx.s.timers[name];
  ctx.effects.push({ type: 'clear', name });
}

function send(ctx, command) {
  ctx.effects.push({ type: 'send', page: ctx.s.page, command });
}

/** The playing time so far is counted up to now. */
function count(ctx) {
  const { s } = ctx;
  if (s.since !== null) {
    s.playedMs += Math.max(0, ctx.at - s.since);
    s.since = null;
  }
}

/** The limit: the song's length plus the slack, of playing time. */
function armLimit(ctx) {
  const { s } = ctx;
  const total = (s.lengthMs ?? s.limits.length) + s.limits.slack;
  arm(ctx, 'limit', Math.max(0, total - s.playedMs));
}

const seconds = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value * 10) / 10
    : 0;

const lengthOf = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value * 1000)
    : null;

/** The song plays: the limit runs, and an unseen app pauses it at once. */
function begin(ctx, way, song) {
  const { s } = ctx;
  s.phase = 'playing';
  s.way = way;
  s.paused = false;
  s.playedMs = 0;
  s.since = ctx.at;
  s.stopReason = null;
  s.lengthMs = lengthOf(song?.length);
  s.begun = true;
  clear(ctx, 'start');
  log(ctx, `song start way=${way} at=${seconds(song?.place)}`);
  armLimit(ctx);
  if (!s.seen) pause(ctx);
}

function pause(ctx) {
  const { s } = ctx;
  if (s.phase !== 'playing' || s.paused) return;
  s.paused = true;
  count(ctx);
  clear(ctx, 'limit');
  send(ctx, { type: 'song-pause', fadeMs: SONG_FADES.pause });
}

function resume(ctx) {
  const { s } = ctx;
  if (s.phase !== 'playing' || !s.paused) return;
  s.paused = false;
  s.since = ctx.at;
  send(ctx, { type: 'song-resume', fadeMs: SONG_FADES.pause });
  armLimit(ctx);
}

/** The song is over: the line, the page closed, nothing waits any more. */
function over(ctx, reason) {
  const { s } = ctx;
  count(ctx);
  for (const name of Object.keys(s.timers)) clear(ctx, name);
  const why = SONG_END_REASONS.includes(reason) ? reason : 'failed';
  if (s.begun) log(ctx, `song end reason=${why} ms=${Math.round(s.playedMs)}`);
  else log(ctx, `song not-started reason=${why}`);
  ctx.effects.push({ type: 'close-page', page: s.page });
  s.begun = false;
  s.phase = s.phase === 'over' ? 'over' : 'idle';
  s.way = null;
  s.paused = false;
  s.since = null;
  s.stopReason = null;
}

/**
 * Ask the page to end its song over `fadeMs` (it keeps its place and says
 * song-ended); a page that does not answer is closed after the fade.
 */
function askStop(ctx, reason, fadeMs) {
  const { s } = ctx;
  if (s.phase === 'starting') {
    // Nothing is heard yet: the page goes at once.
    over(ctx, reason);
    return;
  }
  if (s.phase !== 'playing') return;
  count(ctx);
  clear(ctx, 'limit');
  s.phase = 'stopping';
  s.stopReason = reason;
  send(ctx, { type: 'song-stop', fadeMs });
  arm(ctx, 'stop', fadeMs + s.limits.stopAnswer);
}

/** At once: the window went or the app quits (no fade, nothing to wait for). */
function endNow(ctx, reason) {
  ctx.s.loadWaiting = false;
  if (!hasSong(ctx.s)) return;
  send(ctx, { type: 'song-stop', fadeMs: 0 });
  over(ctx, reason);
}

const forPage = (s, event) => event.page === s.page && hasSong(s);

/** A song-only page for a load of the app's page (SPEC 17.2 point 7). */
function startLoad(ctx) {
  const { s } = ctx;
  s.page += 1;
  s.phase = 'starting';
  s.way = 'load';
  ctx.effects.push({ type: 'open-page', page: s.page });
  arm(ctx, 'start', s.limits.start);
}

/**
 * The reducer.
 * @param {ReturnType<typeof createSongSession>} state
 * @param {{ type: string, at?: number, [key: string]: unknown }} event
 * @returns {{ state: ReturnType<typeof createSongSession>, effects: object[] }}
 */
export function step(state, event) {
  const s = { ...state, timers: { ...state.timers } };
  const effects = [];
  const at =
    typeof event?.at === 'number' && Number.isFinite(event.at) ? event.at : 0;
  const ctx = { s, effects, at };
  switch (event?.type) {
    case 'adopt': {
      // The opening's page plays its song on after its picture (SPEC 17.2
      // point 6): it is this session's now. A song already under way (it
      // cannot be, but never two) wins; the new page is closed.
      if (s.phase === 'over' || hasSong(s)) {
        effects.push({ type: 'close-page', page: event.page });
        break;
      }
      s.page = Number.isInteger(event.page) ? event.page : s.page + 1;
      begin(ctx, 'opening', event.song);
      break;
    }
    case 'load-start':
      // The app's page starts to load again after the opening (SPEC 17.2
      // point 7): a song that plays goes on; else one starts. While a song
      // fades out (Stop Music, a reload right after it) the load is kept
      // and the song starts when the stop is over (below).
      if (!s.sound) break;
      if (s.phase === 'stopping') s.loadWaiting = true;
      if (s.phase !== 'idle') break;
      startLoad(ctx);
      break;
    case 'hello':
      // A song-only page is ready: what it is to play.
      if (!forPage(s, event) || s.phase !== 'starting') break;
      send(ctx, {
        type: 'init',
        mode: 'song',
        sound: s.sound,
        songContinues: s.songContinues,
        phase: 'wait',
      });
      break;
    case 'song-start':
      if (!forPage(s, event) || s.phase !== 'starting') break;
      begin(ctx, 'load', event);
      break;
    case 'song-ended':
      if (!forPage(s, event)) break;
      over(ctx, s.stopReason ?? event.reason);
      break;
    case 'page-gone':
      // The page crashed, failed to load or was closed by somebody else.
      if (!forPage(s, event)) break;
      over(ctx, s.stopReason ?? 'failed');
      break;
    case 'stop-music':
      // App menu → Stop Music: over until the next load (point 8).
      if (s.phase === 'playing') askStop(ctx, 'stopped', SONG_FADES.stop);
      break;
    case 'own-sound':
      // The app's page itself became audible (point 9).
      if (s.phase === 'playing' || s.phase === 'starting')
        askStop(ctx, 'own-sound', SONG_FADES.ownSound);
      break;
    case 'seen': {
      // Whether one of the app's windows can be seen (point 10).
      const on = event.on !== false;
      if (s.seen === on) break;
      s.seen = on;
      if (on) resume(ctx);
      else pause(ctx);
      break;
    }
    case 'sound': {
      const on = event.on !== false;
      if (s.sound === on) break;
      s.sound = on;
      // Opening Sound off ends the song, as during the opening.
      if (!on && (s.phase === 'playing' || s.phase === 'starting'))
        askStop(ctx, 'stopped', SONG_FADES.sound);
      break;
    }
    case 'windows-gone':
      // The app's last window closed (not for a restart): at once.
      endNow(ctx, 'closed');
      break;
    case 'quit':
      endNow(ctx, 'quit');
      s.phase = 'over';
      break;
    case 'timer': {
      const { name, id } = event;
      if (s.timers[name] === undefined || s.timers[name] !== id) break;
      delete s.timers[name];
      if (name === 'start' && s.phase === 'starting') over(ctx, 'failed');
      else if (name === 'limit' && s.phase === 'playing') endNow(ctx, 'limit');
      else if (name === 'stop' && s.phase === 'stopping')
        over(ctx, s.stopReason ?? 'stopped');
      break;
    }
    default:
      break;
  }
  // The stop is over: a load that came during it starts the song now, if
  // Opening Sound is still on.
  if (s.loadWaiting && s.phase !== 'stopping') {
    s.loadWaiting = false;
    if (s.phase === 'idle' && s.sound) startLoad(ctx);
  }
  return { state: s, effects };
}
