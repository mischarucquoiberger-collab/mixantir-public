// The launch overlay's decisions (SPEC 6): one pure reducer for one overlay
// on the launch window. `step(state, event)` returns the next state and a
// list of effects (plain data) that src/shell/intro.js carries out. No
// Electron, no timers, no clock: every event carries its time `at` in ms, on
// the same clock as the state's `t0`, and every limit is a timer the driver
// arms and fires when an effect asks for it.
//
// Phases:
//   attach   the overlay page is loading; the window is shown at opacity 0
//   shown    the first frame is on screen (or the show limit passed); the
//            overlay was told to play
//   video    the overlay reported that the video plays
//   logo     the loading page: waiting for the server, then for the page
//   finale   the page has settled (or a limit asked for the finale); waiting
//            for the overlay to report `covered`
//   handoff  cover -> veil -> remove the overlay -> go -> released (the
//            picture is released; a song that plays on goes with the
//            overlay's contents to the song session: SPEC 17.2 point 6), or the
//            abort path (page failed), or Help → Restart Server (the overlay
//            fades out, its window goes, its contents is closed on
//            `released`)
//   broken   the overlay page failed before the app page was loaded: the
//            overlay is gone and today's launcher shows the start; the page
//            is loaded when the server is ready
//   done     the end: the overlay is removed and its contents are closed
//
// Rules: the page is loaded only when the server is ready AND the video part
// is over; nothing is sent to the overlay before its first `hello`; a later
// `hello` (the overlay page was reloaded) gets the current phase and never a
// second `play`; `play` waits for the first frame, the first `hello` and
// every hold (SPEC 11 points 15 and 16: the project folder's macOS question
// has been answered, a saved full screen has been entered); any event that
// makes no sense in a phase is ignored; every run ends in `done` with the
// overlay removed and its contents closed, and either the page revealed or
// today's launcher shown. A page load that starts after the overlay is gone
// is told `gone` at its first stage (SPEC 11 point 36). The window is never
// shown before the overlay's first `hello` (SPEC 13.3 point 20c): a script
// that never speaks gives the launcher, not an empty window.

/** Time limits in ms (SPEC 6 and 11 point 38; `hello` is the shell's own guard). */
export const INTRO_LIMITS = Object.freeze({
  show: 1200, // window shown without a first frame
  hello: 1500, // overlay page loaded but its script never spoke
  cold: 5000, // the show limit passed and the overlay page has not even
  //            loaded (its renderer may be starting cold): hello's limit then
  screen: 1500, // a saved full screen that never reports it has been entered
  video: 40_000, // from `play` to video-done
  page: 60_000, // from the page load to the page's `settled`
  finale: 8_000, // from `settled` (or a forced finale) to `covered`
  veil: 1_000, // from `cover` to the page's veil
  // From the removal to `released`: the overlay says it when its picture is
  // released (SPEC 17.2 point 6), a song that plays on is the song
  // session's (src/core/songSession.js), so SPEC 11.4 point 38's 10 s.
  release: 10_000,
  abort: 500, // from `abort` (the page failed) to `released`
  overall: 200_000, // from the start, whatever happens
});

/** What `play` may wait for besides the first frame (SPEC 11 points 15, 16). */
export const INTRO_HOLDS = Object.freeze(['folder', 'screen']);

export const INTRO_PHASES = Object.freeze([
  'attach',
  'shown',
  'video',
  'logo',
  'finale',
  'handoff',
  'broken',
  'done',
]);

/** Every effect type the reducer emits. */
export const INTRO_EFFECTS = Object.freeze([
  'arm', // { name, ms, id }: start timer `name`; fire { type: 'timer', name, id }
  'clear', // { name }: stop timer `name`
  'send', // { command }: a command for the overlay page (SPEC 10)
  'show-window', // { focus }: opacity 1; focus the window when `focus`
  'load-page', // { url }: load the app page now
  'page-attr', // { value }: 'cover' | 'cover-dark' | 'go' | 'gone' for the app page
  'remove-overlay', // take the overlay view out of the window
  'focus-page', // give the app page the keyboard focus
  'close-overlay', // close the overlay's web contents (sound stops)
  'hand-song', // { song: { place, length } }: the overlay's contents plays its
  //              song on; the song session takes it (it is not closed here)
  'restore-background', // the window's normal background colour again
  'fallback-launcher', // { reason, hideWindow }: today's launcher takes over;
  //                     hideWindow: the window was never visible, keep it hidden
  'close-launcher', // the page is alive in the shown window: the launcher
  //                  that stood in for the start (fallback-launcher) goes
  'set-muted', // { muted }: mute or unmute the overlay's web contents
  'log', // { text }: one line for desktop.log
  'ended', // { reason, revealed, launcher }: the overlay is over
]);

const LOADING = new Set(['logo', 'finale']);
const MAX_REPLAY = 128;
// Lines about the song's way from one overlay (it says it once per load).
const MAX_SONG_LINES = 8;

function limitsFrom(input) {
  const limits = { ...INTRO_LIMITS };
  if (input && typeof input === 'object') {
    for (const name of Object.keys(INTRO_LIMITS)) {
      const value = input[name];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
        limits[name] = value;
    }
  }
  return limits;
}

/**
 * The state of one launch overlay before its `start` event.
 * @param {{ mode?: 'video'|'loading', sound?: boolean, finale?: 'light'|'dark',
 *   songEffects?: boolean, songContinues?: boolean,
 *   e2e?: boolean, t0?: number, holds?: string[],
 *   limits?: Partial<typeof INTRO_LIMITS> }} [options]
 *   t0: the time `ms=` in the log lines counts from (the process start);
 *   finale: the tone `init` asks for (intro-settings.json finaleLight);
 *   songEffects, songContinues: the song's switches `init` carries
 *   (intro-settings.json; anything but false is on);
 *   holds: what `play` waits for besides the first frame (INTRO_HOLDS)
 */
export function createIntroState({
  mode = 'video',
  sound = true,
  finale = 'light',
  songEffects = true,
  songContinues = true,
  e2e = false,
  t0 = 0,
  holds = [],
  limits = null,
} = {}) {
  return {
    phase: 'attach',
    started: false,
    mode: mode === 'loading' ? 'loading' : 'video',
    sound: sound !== false,
    finale: finale === 'dark' ? 'dark' : 'light',
    songEffects: songEffects !== false,
    songContinues: songContinues !== false,
    songLines: 0, // `intro song` lines written
    e2e: e2e === true,
    t0: typeof t0 === 'number' && Number.isFinite(t0) ? t0 : 0,
    limits: limitsFrom(limits),
    waiting: Array.isArray(holds)
      ? INTRO_HOLDS.filter((name) => holds.includes(name))
      : [],
    helloCount: 0,
    overlayLoaded: false, // the overlay page's did-finish-load came
    helloCold: false, // the hello limit running is the cold one
    shown: false,
    showDue: false, // the show limit passed before the first hello
    frameEarly: false, // a first frame came before the first hello
    playSent: false,
    playing: false,
    skipSent: false,
    earlyEscape: false,
    videoDone: null,
    serverUrl: null,
    pageRequested: false,
    pageLoad: 0,
    pageAlive: false,
    firstStageLogged: false, // `intro page-first` was written
    settled: false,
    covered: false,
    coveredTone: null, // 'light' | 'dark' from the overlay's `covered`
    released: false,
    // `released` said that the song plays on (SPEC 17.2 point 6), with its
    // place and length in seconds (null when not said).
    songOn: false,
    songPlace: null,
    songLength: null,
    standIn: false, // today's launcher stands in for the start (fallback)
    finaleSent: false,
    handoff: null, // null | 'cover' | 'removed' | 'abort'
    coverAt: null, // when `cover` was sent (ms since t0)
    veilWait: null, // ms from `cover` to the removal
    removed: false,
    closed: false,
    windowClosed: false,
    revealed: false,
    launcher: false,
    backgroundRestored: false,
    pageAttr: null, // the attribute the page should carry now
    attrLoad: -1, // the page load it was last sent to
    attrLive: false, // it was sent while that load had spoken
    endReason: null,
    restarting: false, // Help → Restart Server: the window goes next
    restartFade: false, // the overlay was told to fade out for it
    stagesSent: [],
    outbox: [],
    timers: {},
    nextTimerId: 1,
  };
}

/**
 * True while Escape means something to the opening (SPEC 11 point 5): from
 * the moment the window is shown until the handoff begins. Before `play` it
 * is remembered and sent right after `play`; during the video it skips it;
 * during the loading page it is passed on as `skip` too (the overlay then
 * silences the song). The driver uses it to decide whether to swallow the
 * key.
 * @param {ReturnType<typeof createIntroState>} state
 * @returns {boolean}
 */
export function acceptsEscape(state) {
  return Boolean(
    state?.started &&
    ['shown', 'video', 'logo', 'finale'].includes(state.phase) &&
    state.handoff === null &&
    !state.removed,
  );
}

/**
 * True while the video plays and can still be skipped: what enables the
 * menu's Skip Opening (SPEC 11 point 18).
 * @param {ReturnType<typeof createIntroState>} state
 * @returns {boolean}
 */
export function canSkipVideo(state) {
  return Boolean(
    state?.started &&
    state.mode === 'video' &&
    (state.phase === 'shown' || state.phase === 'video') &&
    state.playSent &&
    !state.skipSent &&
    !state.videoDone &&
    !state.removed,
  );
}

/** True while the overlay view still covers the window. */
export function holdsWindow(state) {
  return Boolean(state?.started && !state.removed);
}

/** True while the app page has not been asked to load. */
export function isPageHeld(state) {
  return Boolean(state?.started && !state.pageRequested);
}

/** True once the overlay is over. */
export function isIntroOver(state) {
  return state?.phase === 'done';
}

/**
 * Whether main.js closes the launcher when the overlay ends (the `ended`
 * effect). Never when the launcher stands in for the start or shows a
 * failure (`launcher`), never outside a running start, and never when the
 * end is the window going away or a restart: Help → Restart Server shows
 * the launcher first and then closes the window, and that launcher must
 * stay (else no window is left and the app quits).
 * @param {{ reason?: string, launcher?: boolean }} ended
 * @param {string} phase main.js's start phase ('starting', 'running', 'failed')
 * @returns {boolean}
 */
export function endClosesLauncher(ended, phase) {
  return (
    phase === 'running' &&
    ended?.launcher !== true &&
    ended?.reason !== 'window-closed' &&
    ended?.reason !== 'restart'
  );
}

// ---------------------------------------------------------------------------
// Helpers. `ctx` is { s, effects, at } for the step in progress; `s` is the
// step's own copy of the state and may be changed.

function ms(ctx) {
  return Math.max(0, Math.round(ctx.at - ctx.s.t0));
}

function log(ctx, text) {
  ctx.effects.push({ type: 'log', text });
}

function arm(ctx, name, ms = ctx.s.limits[name]) {
  const id = ctx.s.nextTimerId;
  ctx.s.nextTimerId += 1;
  ctx.s.timers[name] = id;
  ctx.effects.push({ type: 'arm', name, ms, id });
}

/** The hello limit: 1.5 s from the overlay page's load, longer before it. */
function armHello(ctx) {
  const { s } = ctx;
  s.helloCold = !s.overlayLoaded;
  arm(ctx, 'hello', s.overlayLoaded ? s.limits.hello : s.limits.cold);
}

function clear(ctx, name) {
  if (ctx.s.timers[name] === undefined) return;
  delete ctx.s.timers[name];
  ctx.effects.push({ type: 'clear', name });
}

function clearAll(ctx, keep = []) {
  for (const name of Object.keys(ctx.s.timers)) {
    if (!keep.includes(name)) clear(ctx, name);
  }
}

function send(ctx, command) {
  const { s } = ctx;
  if (s.removed || s.closed) return;
  if (command.type === 'stage') {
    s.stagesSent.push(command.stage);
    if (s.stagesSent.length > MAX_REPLAY) s.stagesSent.shift();
  }
  if (s.helloCount === 0) s.outbox.push(command);
  else ctx.effects.push({ type: 'send', command });
}

function initPhase(s) {
  if (s.phase === 'attach') return 'wait';
  if (s.phase === 'shown' || s.phase === 'video')
    return s.playSent ? 'play' : 'wait';
  if (s.phase === 'logo') return 'logo';
  return 'finale';
}

/**
 * `play` once the window is shown, the overlay has said hello and nothing
 * holds it any more. The video limit counts from here (SPEC 11 point 38).
 * An Escape that came before is sent right after it.
 */
function maybePlay(ctx) {
  const { s } = ctx;
  if (!s.shown || s.playSent || s.helloCount === 0 || s.waiting.length > 0)
    return;
  if (s.phase !== 'shown') return;
  s.playSent = true;
  send(ctx, { type: 'play' });
  arm(ctx, 'video');
  if (s.earlyEscape && !s.skipSent) {
    s.skipSent = true;
    send(ctx, { type: 'skip' });
  }
}

function releaseHold(ctx, name, how) {
  const { s } = ctx;
  if (!s.waiting.includes(name)) return;
  s.waiting = s.waiting.filter((held) => held !== name);
  if (name === 'screen') clear(ctx, 'screen');
  log(ctx, `intro wait-end name=${name} ms=${ms(ctx)}${how ? ` ${how}` : ''}`);
  maybePlay(ctx);
}

function emitAttr(ctx) {
  const { s } = ctx;
  ctx.effects.push({ type: 'page-attr', value: s.pageAttr });
  s.attrLoad = s.pageLoad;
  s.attrLive = s.pageAlive;
}

function setPageAttr(ctx, value) {
  ctx.s.pageAttr = value;
  if (ctx.s.pageRequested) emitAttr(ctx);
}

function restoreBackground(ctx) {
  if (ctx.s.backgroundRestored) return;
  ctx.s.backgroundRestored = true;
  ctx.effects.push({ type: 'restore-background' });
}

const COVERS = new Set(['cover', 'cover-dark']);

function reveal(ctx) {
  const { s } = ctx;
  ctx.effects.push({ type: 'focus-page' });
  // A page that already shows the white (or black) of `cover` is told `go`,
  // which always fades it; otherwise `gone` (the overlay ended early).
  setPageAttr(ctx, COVERS.has(s.pageAttr) ? 'go' : 'gone');
  s.revealed = true;
}

function end(ctx, reason) {
  const { s } = ctx;
  clearAll(ctx);
  s.endReason = reason;
  s.phase = 'done';
  // The veil's measured wait goes with the end (SPEC 11 point 38).
  const veil = s.veilWait === null ? '' : ` veil=${s.veilWait}`;
  log(ctx, `intro end reason=${reason} ms=${ms(ctx)}${veil}`);
  ctx.effects.push({
    type: 'ended',
    reason,
    revealed: s.revealed,
    launcher: s.launcher,
  });
}

/** The overlay is ending early and the server is ready: load the page now. */
function loadNow(ctx) {
  const { s } = ctx;
  s.pageRequested = true;
  ctx.effects.push({ type: 'load-page', url: s.serverUrl });
  log(ctx, `intro page-load ms=${ms(ctx)} late=1`);
  ctx.effects.push({ type: 'focus-page' });
  setPageAttr(ctx, 'gone');
  s.revealed = true;
}

/**
 * Ends at once: limits and failures. A page that is loaded is revealed; a
 * server that is ready gets its page loaded now; with neither (or for a
 * failure of the start itself) today's launcher takes over.
 */
function finish(ctx, reason, { launcher = false } = {}) {
  const { s, effects } = ctx;
  // After Restart Server the window goes and a new one comes: a failure of
  // the old start within the fade (the server, the page's load) is not a
  // failure of the opening. The fade goes on and its `released` or the
  // abort limit ends it with `restart` (SPEC 15 point 12); a broken overlay
  // has ended already.
  if (s.restarting) return;
  clearAll(ctx);
  if (!s.removed) {
    effects.push({ type: 'remove-overlay' });
    s.removed = true;
  }
  if (!launcher && !s.pageRequested && s.serverUrl) loadNow(ctx);
  const toLauncher = launcher || !s.pageRequested;
  if (!toLauncher && !s.revealed) reveal(ctx);
  restoreBackground(ctx);
  if (!s.closed) {
    effects.push({ type: 'close-overlay' });
    s.closed = true;
  }
  if (toLauncher && !s.launcher) {
    s.launcher = true;
    effects.push({
      type: 'fallback-launcher',
      reason,
      hideWindow: !s.shown,
    });
  }
  // A limit hands the start to the launcher until the page is alive; a
  // failure of the start keeps it (its error screen).
  s.standIn = toLauncher && !launcher;
  end(ctx, reason);
}

function show(ctx, reason) {
  const { s } = ctx;
  clear(ctx, 'show');
  s.phase = 'shown';
  s.shown = true;
  ctx.effects.push({ type: 'show-window', focus: !s.e2e });
  const waits = s.waiting.length > 0 ? ` wait=${s.waiting.join(',')}` : '';
  log(ctx, `intro shown ms=${ms(ctx)} reason=${reason}${waits}`);
  maybePlay(ctx);
  if (s.helloCount === 0 && s.timers.hello === undefined) armHello(ctx);
  // A video-done that came before the window was shown counts now.
  if (s.videoDone) goLogo(ctx);
}

function maybeLoadPage(ctx) {
  const { s } = ctx;
  if (!s.serverUrl || s.pageRequested) return;
  s.pageRequested = true;
  ctx.effects.push({ type: 'load-page', url: s.serverUrl });
  log(ctx, `intro page-load ms=${ms(ctx)}`);
  send(ctx, { type: 'stage', stage: 'page' });
  arm(ctx, 'page');
}

function goLogo(ctx) {
  const { s } = ctx;
  clear(ctx, 'video');
  s.phase = 'logo';
  const d = s.videoDone;
  // `gap`: the longest wait between presented frames in the video's first
  // second, when the overlay measures it (SPEC 11 point 22).
  const gap = Number.isInteger(d.gap) ? ` gap=${d.gap}` : '';
  log(
    ctx,
    `intro video-done reason=${d.reason} dropped=${d.dropped} total=${d.total} waits=${d.waits}${gap} ms=${ms(ctx)}`,
  );
  maybeLoadPage(ctx);
}

/** The server became ready after the overlay ended: load the page now. */
function lateLoad(ctx) {
  loadNow(ctx);
  if (ctx.s.phase === 'broken') end(ctx, ctx.s.endReason ?? 'overlay-failed');
}

function startHandoff(ctx, forced) {
  const { s } = ctx;
  clear(ctx, 'page');
  clear(ctx, 'finale');
  s.phase = 'handoff';
  s.handoff = 'cover';
  s.coverAt = ms(ctx);
  if (forced && s.endReason === null) s.endReason = forced;
  // The tone travels with the handoff (SPEC 11 point 11): the overlay's
  // `covered` says it; a forced handoff uses the tone `init` asked for.
  const tone = s.coveredTone ?? s.finale;
  setPageAttr(ctx, tone === 'dark' ? 'cover-dark' : 'cover');
  arm(ctx, 'veil');
  log(ctx, `intro handoff ms=${ms(ctx)}${forced ? ` forced=${forced}` : ''}`);
}

function finishCover(ctx, how) {
  const { s, effects } = ctx;
  clear(ctx, 'veil');
  effects.push({ type: 'remove-overlay' });
  s.removed = true;
  s.veilWait = Math.max(0, ms(ctx) - (s.coverAt ?? ms(ctx)));
  effects.push({ type: 'focus-page' });
  setPageAttr(ctx, 'go');
  restoreBackground(ctx);
  s.revealed = true;
  s.handoff = 'removed';
  log(ctx, `intro removed ms=${ms(ctx)} veil=${how} wait=${s.veilWait}`);
  if (s.released) finishRelease(ctx);
  else arm(ctx, 'release');
}

function finishRelease(ctx) {
  const { s, effects } = ctx;
  clear(ctx, 'release');
  clear(ctx, 'abort');
  if (!s.removed) {
    // The abort path: the overlay faded to black and stopped its sound.
    effects.push({ type: 'remove-overlay' });
    s.removed = true;
    reveal(ctx);
    restoreBackground(ctx);
  }
  if (!s.closed) {
    // A song that plays on after the picture (only on the normal path, not
    // after an abort): the song session takes the contents.
    if (s.songOn && s.handoff === 'removed')
      effects.push({
        type: 'hand-song',
        song: { place: s.songPlace, length: s.songLength },
      });
    else effects.push({ type: 'close-overlay' });
    s.closed = true;
  }
  end(ctx, s.endReason ?? 'ready');
}

/**
 * The page failed under the overlay (SPEC 11 point 34): the overlay fades to
 * black and stops its sound; on `released`, or after the abort limit, the
 * view goes, the page is told `gone` and its error is seen at once.
 */
function abort(ctx, reason) {
  const { s } = ctx;
  clear(ctx, 'page');
  clear(ctx, 'finale');
  s.phase = 'handoff';
  s.handoff = 'abort';
  if (s.endReason === null) s.endReason = reason;
  send(ctx, { type: 'abort' });
  log(ctx, `intro abort reason=${reason} ms=${ms(ctx)}`);
  if (s.released) finishRelease(ctx);
  else arm(ctx, 'abort');
}

/**
 * Help → Restart Server during the opening (SPEC 13.3 point 20b): main.js
 * closes the window right after. The overlay is told `abort` (its picture
 * and its song fade out in its own 0.25 s, then it says `released`), so
 * that the song is not cut; its contents outlives the window until then, or
 * until the abort limit. An overlay that has not said hello plays nothing:
 * the window's end ends it at once. The end says `restart`.
 */
function restart(ctx) {
  const { s, effects } = ctx;
  if (s.phase === 'done' || s.windowClosed || s.restarting) return;
  s.restarting = true;
  s.endReason = 'restart';
  log(ctx, `intro restart ms=${ms(ctx)} phase=${s.phase}`);
  // A broken overlay is gone already (removed and closed; the launcher
  // shows the start): nothing to fade, so the end comes at once, not with
  // the window's close or the overall limit (SPEC 15 point 12).
  if (s.phase === 'broken') {
    end(ctx, 'restart');
    return;
  }
  const fading = s.handoff === 'abort';
  clearAll(ctx);
  s.phase = 'handoff';
  s.handoff = 'restart';
  if (!s.closed && s.helloCount > 0) {
    // Also into the song's tail after the removal: the tail is cut short in
    // the same fade, not left to run for seconds without a window.
    if (!fading) effects.push({ type: 'send', command: { type: 'abort' } });
    s.restartFade = true;
  }
  // Whatever comes or does not: the abort limit ends it.
  arm(ctx, 'abort');
}

/** The overlay's fade for a restart is over (or its limit): close it. */
function finishRestart(ctx) {
  const { s, effects } = ctx;
  clear(ctx, 'abort');
  if (!s.removed) {
    effects.push({ type: 'remove-overlay' });
    s.removed = true;
  }
  if (!s.windowClosed) restoreBackground(ctx);
  if (!s.closed) {
    effects.push({ type: 'close-overlay' });
    s.closed = true;
  }
  end(ctx, 'restart');
}

function overlayFailed(ctx, reason) {
  const { s, effects } = ctx;
  if (s.phase === 'done' || s.phase === 'broken') return;
  if (s.handoff === 'restart') {
    finishRestart(ctx);
    return;
  }
  if (s.removed) {
    // Gone while its song faded out: nothing left but to close it.
    finishRelease(ctx);
    return;
  }
  clearAll(ctx, ['overall']);
  effects.push({ type: 'remove-overlay' });
  s.removed = true;
  if (s.pageRequested) reveal(ctx);
  else if (s.serverUrl) loadNow(ctx);
  restoreBackground(ctx);
  effects.push({ type: 'close-overlay' });
  s.closed = true;
  log(ctx, `intro broken reason=${reason} ms=${ms(ctx)}`);
  if (s.endReason === null) s.endReason = 'overlay-failed';
  if (s.pageRequested) {
    end(ctx, 'overlay-failed');
    return;
  }
  s.phase = 'broken';
  s.launcher = true;
  s.standIn = true;
  effects.push({
    type: 'fallback-launcher',
    reason: 'overlay-failed',
    hideWindow: !s.shown,
  });
}

/**
 * The overlay ended before the window was ever shown (it waited hidden while
 * the launcher showed the start): show it now that its page is alive.
 */
function showLate(ctx, reason) {
  const { s } = ctx;
  if (s.shown || s.windowClosed || !s.pageRequested) return;
  if (s.phase !== 'done' && s.phase !== 'broken') return;
  s.shown = true;
  ctx.effects.push({ type: 'show-window', focus: !s.e2e });
  log(ctx, `intro shown ms=${ms(ctx)} reason=${reason}`);
}

/**
 * The page is alive in the shown window: the launcher that stood in for the
 * start since an overlay failure or a limit goes (else it would stay above
 * the running app, still counting its seconds).
 */
function standInDone(ctx) {
  const { s } = ctx;
  if (!s.standIn || !s.shown || s.windowClosed || !s.pageRequested) return;
  s.standIn = false;
  ctx.effects.push({ type: 'close-launcher' });
  log(ctx, `intro launcher-closed ms=${ms(ctx)}`);
}

function newLoad(ctx, load) {
  const { s } = ctx;
  s.pageLoad = load;
  s.pageAlive = true;
  showLate(ctx, 'page');
  standInDone(ctx);
  if (s.removed && s.attrLive && s.attrLoad !== load) {
    // A new document in a window whose overlay is gone (a reload after the
    // handoff, for one): it must not wait for one (SPEC 11 point 36).
    s.pageAttr = 'gone';
    emitAttr(ctx);
  } else if (
    s.pageAttr !== null &&
    s.attrLoad !== load &&
    (s.phase !== 'done' || !s.attrLive)
  )
    // Until the handoff is finished every new document gets the window's
    // last value again.
    emitAttr(ctx);
  if (LOADING.has(s.phase) && s.covered && s.handoff === null)
    startHandoff(ctx, null);
}

// ---------------------------------------------------------------------------
// Events.

function onTimer(ctx, name, id) {
  const { s } = ctx;
  if (s.timers[name] === undefined || s.timers[name] !== id) return; // stale
  delete s.timers[name];
  switch (name) {
    case 'show':
      if (s.phase !== 'attach') break;
      if (s.helloCount === 0) {
        // No script has spoken: the window stays at opacity 0 until the
        // first hello, or until the overlay counts as broken (SPEC 13.3
        // point 20c). The hello limit runs (the cold one before its load).
        s.showDue = true;
        log(ctx, `intro show-held reason=no-hello ms=${ms(ctx)}`);
        if (s.timers.hello === undefined) armHello(ctx);
        break;
      }
      show(ctx, 'show-limit');
      break;
    case 'hello':
      if (s.helloCount === 0) overlayFailed(ctx, 'no-hello');
      break;
    case 'video':
      if (s.phase !== 'shown' && s.phase !== 'video') break;
      if (!s.skipSent) {
        s.skipSent = true;
        send(ctx, { type: 'skip' });
      }
      s.videoDone = { reason: 'limit', dropped: 0, total: 0, waits: 0 };
      goLogo(ctx);
      break;
    case 'page':
      if (!LOADING.has(s.phase)) break;
      if (s.covered) {
        startHandoff(ctx, 'page-limit');
        break;
      }
      if (!s.finaleSent) {
        s.finaleSent = true;
        send(ctx, { type: 'finale' });
        log(ctx, `intro finale-forced reason=page-limit ms=${ms(ctx)}`);
      }
      s.phase = 'finale';
      if (s.timers.finale === undefined) arm(ctx, 'finale');
      break;
    case 'finale':
      if (!LOADING.has(s.phase)) break;
      if (!s.finaleSent) {
        s.finaleSent = true;
        send(ctx, { type: 'finale' });
      }
      startHandoff(ctx, 'finale-limit');
      break;
    case 'screen':
      releaseHold(ctx, 'screen', 'limit=1');
      break;
    case 'veil':
      if (s.phase === 'handoff' && s.handoff === 'cover')
        finishCover(ctx, 'limit');
      break;
    case 'release':
      if (s.phase === 'handoff' && s.handoff === 'removed') finishRelease(ctx);
      break;
    case 'abort':
      if (s.phase === 'handoff' && s.handoff === 'abort') finishRelease(ctx);
      else if (s.phase === 'handoff' && s.handoff === 'restart')
        finishRestart(ctx);
      break;
    case 'overall':
      if (s.phase === 'done') break;
      if (s.phase === 'broken') {
        end(ctx, s.endReason ?? 'overlay-failed');
        break;
      }
      // `play` was still waiting (the macOS folder question, most likely):
      // the log says why the opening was dropped (DELTAS, 04:51).
      if (!s.playSent && s.waiting.length > 0)
        log(
          ctx,
          `intro dropped reason=total-limit wait=${s.waiting.join(',')} ms=${ms(ctx)}`,
        );
      finish(ctx, 'total-limit');
      break;
    default:
      break;
  }
}

function onPageStage(ctx, stage, load, probe) {
  const { s } = ctx;
  if (typeof stage !== 'string' || !Number.isInteger(load) || load < 1) return;
  if (!s.pageRequested || load < s.pageLoad) return;
  // The page's first word after its load was asked for: how long the page
  // took to start is in the log of every launch.
  if (!s.firstStageLogged) {
    s.firstStageLogged = true;
    log(ctx, `intro page-first stage=${stage} ms=${ms(ctx)}`);
  }
  if (load > s.pageLoad) newLoad(ctx, load);
  if (s.phase === 'done' || s.phase === 'broken') return;
  // A page that does not speak the protocol, seen ready by the app preload
  // (its #loading-screen got the class hidden): it counts as settled.
  if (probe) log(ctx, `intro page-probe stage=${stage} ms=${ms(ctx)}`);
  if (stage === 'veil') {
    if (s.phase === 'handoff' && s.handoff === 'cover')
      finishCover(ctx, 'page');
    return;
  }
  if (!LOADING.has(s.phase)) return;
  if (stage === 'failed') {
    abort(ctx, 'page-failed');
    return;
  }
  send(ctx, { type: 'stage', stage });
  if (stage === 'settled' && !s.settled) {
    s.settled = true;
    log(ctx, `intro settled ms=${ms(ctx)}`);
    clear(ctx, 'page');
    s.phase = 'finale';
    if (s.timers.finale === undefined) arm(ctx, 'finale');
  }
}

/**
 * The reducer.
 * @param {ReturnType<typeof createIntroState>} state
 * @param {{ type: string, at?: number, [key: string]: unknown }} event
 * @returns {{ state: ReturnType<typeof createIntroState>, effects: Array<object> }}
 */
export function step(state, event) {
  const s = {
    ...state,
    timers: { ...state.timers },
    stagesSent: [...state.stagesSent],
    outbox: [...state.outbox],
  };
  const effects = [];
  const at =
    typeof event?.at === 'number' && Number.isFinite(event.at)
      ? event.at
      : s.t0;
  const ctx = { s, effects, at };
  const type = event?.type;

  if (!s.started) {
    if (type === 'start') {
      s.started = true;
      const finale = s.finale === 'dark' ? ' finale=dark' : '';
      const waits = s.waiting.length > 0 ? ` wait=${s.waiting.join(',')}` : '';
      const song = `${s.songEffects ? '' : ' song-effects=off'}${s.songContinues ? '' : ' song-continues=off'}`;
      log(
        ctx,
        `intro start mode=${s.mode} sound=${s.sound ? 'on' : 'off'}${finale}${song}${s.e2e ? ' e2e=1' : ''}${waits} ms=${ms(ctx)}`,
      );
      effects.push({ type: 'set-muted', muted: !s.sound || s.e2e });
      arm(ctx, 'show');
      arm(ctx, 'overall');
      if (s.waiting.includes('screen')) arm(ctx, 'screen');
    }
    return { state: s, effects };
  }

  switch (type) {
    case 'timer':
      onTimer(ctx, event.name, event.id);
      break;

    // -- the overlay page (already validated by parseOverlayEvent)
    case 'hello':
      if (
        s.phase === 'done' ||
        s.phase === 'broken' ||
        s.removed ||
        s.restarting
      )
        break;
      s.helloCount += 1;
      clear(ctx, 'hello');
      // The first hello of an overlay load always gets `wait` (SPEC 11
      // point 37); only a later one means the overlay page was reloaded.
      effects.push({
        type: 'send',
        command: {
          type: 'init',
          mode: s.mode,
          sound: s.sound,
          phase: s.helloCount === 1 ? 'wait' : initPhase(s),
          finale: s.finale,
          songEffects: s.songEffects,
          songContinues: s.songContinues,
        },
      });
      if (s.helloCount === 1) {
        for (const command of s.outbox) effects.push({ type: 'send', command });
        s.outbox = [];
      } else {
        // A reloaded overlay: the progress it had, never the video again.
        for (const stage of s.stagesSent)
          effects.push({ type: 'send', command: { type: 'stage', stage } });
      }
      // The window waited for this hello (SPEC 13.3 point 20c).
      if (s.phase === 'attach' && (s.frameEarly || s.showDue))
        show(ctx, s.frameEarly ? 'first-frame' : 'show-limit');
      maybePlay(ctx);
      break;
    case 'first-frame':
      if (s.phase !== 'attach') break;
      // Before the first hello it waits for it (SPEC 13.3 point 20c).
      if (s.helloCount === 0) s.frameEarly = true;
      else show(ctx, 'first-frame');
      break;
    case 'playing':
      // Only after `play` (SPEC 13.3 point 21): a `playing` before it would
      // move the phase on, and maybePlay would never send `play`.
      if (s.phase === 'shown' && s.playSent) {
        s.phase = 'video';
        s.playing = true;
        log(ctx, `intro playing ms=${ms(ctx)}`);
      }
      break;
    case 'video-done': {
      if (s.videoDone) break;
      const done = {
        reason: typeof event.reason === 'string' ? event.reason : 'error',
        dropped: Number.isInteger(event.dropped) ? event.dropped : 0,
        total: Number.isInteger(event.total) ? event.total : 0,
        waits: Number.isInteger(event.waits) ? event.waits : 0,
        gap: Number.isInteger(event.gap) ? event.gap : null,
      };
      if (s.phase === 'attach') {
        s.videoDone = done; // counted when the window is shown
        break;
      }
      if (s.phase !== 'shown' && s.phase !== 'video') break;
      s.videoDone = done;
      goLogo(ctx);
      break;
    }
    case 'covered':
      if (!LOADING.has(s.phase) || s.handoff !== null || s.covered) break;
      s.covered = true;
      s.coveredTone = event.tone === 'dark' ? 'dark' : 'light';
      if (s.pageAlive) startHandoff(ctx, null);
      // The page limit already passed for a page that never spoke: no wait.
      else if (s.finaleSent && s.pageRequested) startHandoff(ctx, 'page-limit');
      break;
    case 'released':
      if (!s.released) {
        s.songOn = event.song === true;
        s.songPlace =
          typeof event.place === 'number' && Number.isFinite(event.place)
            ? event.place
            : null;
        s.songLength =
          typeof event.length === 'number' && Number.isFinite(event.length)
            ? event.length
            : null;
      }
      if (s.phase === 'handoff' && s.handoff === 'restart') {
        if (s.restartFade) finishRestart(ctx);
      } else if (
        s.phase === 'handoff' &&
        (s.handoff === 'removed' || s.handoff === 'abort')
      )
        finishRelease(ctx);
      else if (s.covered && !s.removed) s.released = true; // early: kept
      break;
    case 'overlay-error':
      overlayFailed(ctx, 'error');
      break;
    case 'song-audio': {
      // Which way the overlay's song is heard (SPEC 12.5): one line, from
      // an overlay that is still open, at most a few per run.
      if (s.closed || s.songLines >= MAX_SONG_LINES) break;
      if (event.way !== 'webaudio' && event.way !== 'element') break;
      s.songLines += 1;
      const heard = Number.isInteger(event.heardMs)
        ? ` heard=${event.heardMs}`
        : '';
      // The output's latency the song's light is shifted by (SPEC 12.9
      // point 2), through Web Audio only.
      const latency =
        event.way === 'webaudio' && Number.isInteger(event.latencyMs)
          ? ` latency=${event.latencyMs}`
          : '';
      const why = typeof event.why === 'string' ? ` why=${event.why}` : '';
      log(
        ctx,
        `intro song audio=${event.way}${heard}${latency}${why} ms=${ms(ctx)}`,
      );
      break;
    }

    // -- shell facts
    case 'overlay-loaded':
      s.overlayLoaded = true;
      // From the load on, its script has the SPEC's 1.5 s to speak (a
      // running cold limit is replaced).
      if (
        s.helloCount === 0 &&
        (s.timers.hello === undefined || s.helloCold) &&
        !s.removed &&
        s.phase !== 'done' &&
        s.phase !== 'broken'
      )
        armHello(ctx);
      break;
    case 'overlay-failed':
      overlayFailed(
        ctx,
        typeof event.reason === 'string' ? event.reason : 'failed',
      );
      break;
    case 'server-ready': {
      const url = event.url;
      if (typeof url !== 'string' || url === '' || s.serverUrl) break;
      s.serverUrl = url;
      if (s.phase === 'done' || s.phase === 'broken') {
        if (!s.pageRequested && !s.windowClosed && !s.restarting) lateLoad(ctx);
        break;
      }
      send(ctx, { type: 'stage', stage: 'server' });
      // A server that answers has had its folder opened.
      releaseHold(ctx, 'folder', 'by=server');
      if (s.phase === 'logo') maybeLoadPage(ctx);
      break;
    }
    case 'hold-released':
      if (s.phase === 'done' || s.phase === 'broken') break;
      if (typeof event.name === 'string') releaseHold(ctx, event.name, null);
      break;
    case 'server-failed':
      // The failure screen owns the launcher from now on.
      s.standIn = false;
      if (s.phase !== 'done') finish(ctx, 'server-failed', { launcher: true });
      break;
    case 'page-load-failed':
      s.standIn = false;
      if (s.phase !== 'done')
        finish(ctx, 'page-load-failed', { launcher: true });
      break;
    case 'window-closed':
      s.windowClosed = true;
      s.standIn = false;
      if (s.phase === 'done') break;
      if (s.handoff === 'restart' && s.restartFade && !s.closed) {
        // The window took the view with it; its contents fades its song
        // out and is closed on `released` or by the abort limit (SPEC 13.3
        // point 20b). Throttling goes off with the removal.
        if (!s.removed) {
          effects.push({ type: 'remove-overlay' });
          s.removed = true;
        }
        break;
      }
      clearAll(ctx);
      s.removed = true; // the window took the view with it
      if (!s.closed) {
        s.closed = true;
        effects.push({ type: 'close-overlay' });
      }
      end(ctx, s.restarting ? 'restart' : 'window-closed');
      break;
    case 'restart':
      restart(ctx);
      break;
    case 'escape':
      if (!acceptsEscape(s)) break;
      if (!s.playSent) {
        // Before `play`: remembered, sent right after it.
        if (s.earlyEscape) break;
        s.earlyEscape = true;
        log(ctx, `intro skip ms=${ms(ctx)} early=1`);
        break;
      }
      if (!s.videoDone) {
        if (s.skipSent) break; // twice is the same as once
        s.skipSent = true;
        send(ctx, { type: 'skip' });
        log(ctx, `intro skip ms=${ms(ctx)}`);
        break;
      }
      // During the loading page: the overlay silences the song.
      send(ctx, { type: 'skip' });
      log(ctx, `intro escape ms=${ms(ctx)} phase=${s.phase}`);
      break;
    case 'page-stage':
      onPageStage(ctx, event.stage, event.load, event.probe === true);
      break;
    case 'page-loaded':
      // The page finished loading (a page that never reports stages).
      showLate(ctx, 'page-loaded');
      standInDone(ctx);
      break;
    case 'page-crashed':
      if (!s.pageRequested || !LOADING.has(s.phase)) break;
      s.pageAlive = false;
      s.settled = false;
      clear(ctx, 'finale');
      if (!s.finaleSent) s.phase = 'logo';
      arm(ctx, 'page');
      break;
    case 'sound': {
      const on = event.on;
      if (typeof on !== 'boolean' || on === s.sound) break;
      s.sound = on;
      if (!s.closed) effects.push({ type: 'set-muted', muted: !on || s.e2e });
      send(ctx, { type: 'sound', on });
      break;
    }
    default:
      break;
  }
  return { state: s, effects };
}
