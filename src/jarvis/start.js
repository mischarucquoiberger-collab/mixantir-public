/**
 * Starts Jarvis on the app's page (SPEC 24.2). Call it once at page start,
 * next to startMusic() in src/main.js:
 *
 * - At once: GET /api/jarvis/status (enabled false: phase "off", nothing is
 *   shown and the old bar stays as it is; an error or no answer: Jarvis stays,
 *   with no voice and no listening, SPEC 26.5.2), and, when a voice can
 *   speak, GET /api/jarvis/greeting (an error answer is no clip).
 * - When the app is shown (the rule of src/layers/cctv/warmList.js
 *   warmAppShown, copied as appShown below): the orb is made, so it loads
 *   while the app settles.
 * - markMs later: the owner's talk is mounted in the dock (mountTalk, SPEC
 *   27.4: his conversation, presenter, listener and gestures; his caption on
 *   the stage), then the entrance (src/jarvis/entrance.js) runs. During it
 *   the body has the class jarvis-mode and his gestures end it on a press or
 *   a key. Mounting the talk throwing, or its root or slot missing, is the
 *   one last resort: the old bar comes back (store.talk 'failed') and one
 *   console warning says so at once. It looks as the phone layout does: the
 *   old bar whole, no dock button, the orb hidden and not driven, never made
 *   anew. The person is told once, in the app's brief notice, when the old
 *   bar is there to see: docked on the desktop layout, at once or when the
 *   dock is reached, or when the window comes back from the phone layout.
 * - Afterwards the orb follows the store: its dock (JarvisDock.vue moves
 *   it), its mood, its talk place and the talk's open (store.expanded), and
 *   hidden while the dock is not shown. Without the talk the speaker
 *   (src/jarvis/speaker.js) answers the chat with the same voice, and with
 *   the orb in the phone layout; with it, his presenter is the one voice of
 *   answers.
 *
 * Guard rails: whatever fails, the entrance ends in "docked" with the veil
 * gone and jarvis-mode off the body: WATCHDOG_MS after the mark it is
 * ended by force, and at once when the page is hidden, when the orb says it
 * lost its drawing context or when anything here throws.
 *
 * The orb: one that is ready late (after a skip, a hidden page or the quiet
 * path gave it READY_WAIT_MS) comes up in its dock when it is ready. One
 * that answers it cannot start, is not ready ORB_GIVE_UP_MS after it was
 * made (time while the page is hidden does not count), or loses its drawing
 * context, is disposed, so it draws nothing unseen; the body then has
 * data-jarvis-orb="lost" and the dock button shows a small core of its own.
 * His core has no way back from a lost context, so an orb that was ready
 * and is lost once docked is made anew: REMAKE_WAITS_MS later a fresh frame
 * is made as the first was, skipped to his live orb (no second entrance, no
 * second greeting) and put where the store says he is; one not ready or
 * lost again within REMAKE_HOLD_MS is tried again at the next wait, and
 * after the last he stays lost. Never for an orb that was never ready (no
 * WebGL2, missing files: that is permanent), nor in the last resort (no orb
 * is shown there), nor in the phone layout (no dock there) or during the
 * entrance: those wait for the dock.
 *
 * The body's data-jarvis is the phase ("waiting" … "docked"), and gone
 * while Jarvis is off. Every factory, the fetch and the clock are given;
 * dispose() ends it all. A second start in the same window (a hot reload)
 * disposes the first.
 */
import { jarvisEnabled } from './enabled.js';
import { createEntrance } from './entrance.js';
import { JARVIS_LEVELS, JARVIS_TIMES } from './timeline.js';
import { mountTalk as mountTheOwnersTalk } from './talk/mount.js';
import { appTalk } from './talk/deps.js';
import { HOST_WORDS } from './talk/words.js';
import { MOBILE_SHELL_MEDIA_QUERY } from '../ui/mobileShell.js';

/** Until the app is shown, it looks this often. */
export const APP_SHOWN_LOOK_MS = 100;
/**
 * The status may answer this long after the mark; then Jarvis goes on
 * without a voice and without listening (QUIET_STATUS).
 */
export const STATUS_GRACE_MS = 2000;
export const STATUS_URL = '/api/jarvis/status';
export const GREETING_URL = '/api/jarvis/greeting';
/** The body class while the entrance plays (SOUND_SCREEN_OWNERS lists it). */
export const ENTRANCE_CLASS = 'jarvis-mode';
/** The entrance is ended by force this long after the mark (it takes ~10 s). */
export const WATCHDOG_MS = 25000;
/** How often the orb is asked whether it still draws. */
export const ORB_HEALTH_MS = 500;
/** After the entrance, an orb not ready within this is hidden until it is. */
export const READY_WAIT_MS = 1000;
/** An orb not ready this long after it was made is disposed (shown time). */
export const ORB_GIVE_UP_MS = 20000;
/** The body's data-jarvis-orb when there is no orb to draw (lost, never ready). */
export const ORB_LOST = 'lost';
/** The talk's open and close move (orbFrame TALK_MS). */
export const TALK_MS = 320;
/**
 * After a lost orb, the waits before each new frame is made: the first
 * after the loss, the next two after a frame that failed. When the last one
 * fails too, he stays lost (three failures in a row).
 */
export const REMAKE_WAITS_MS = Object.freeze([1500, 5000, 15000]);
/**
 * A new frame lost again within this of being ready counts as one more
 * failure in the row; one that drew this long was a success, and a later
 * loss starts the row again. Without it a context that is lost at once
 * every time would be made anew forever.
 */
export const REMAKE_HOLD_MS = 60000;
/** What a status that failed or is late stands for: Jarvis on, nothing more. */
export const QUIET_STATUS = Object.freeze({
  ok: false,
  enabled: true,
  voice: Object.freeze({ engine: 'none', note: 'status unavailable' }),
  listen: Object.freeze({ ready: false, note: 'status unavailable' }),
});
/** The page's read-only look at Jarvis (window.__mixantirJarvis). */
export const DEBUG_NAME = '__mixantirJarvis';
/** Where the window keeps the running start, so a second one ends it. */
const RUNNING = Symbol.for('mixantir.jarvis.start');

const REAL_CLOCK = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
});

/**
 * Whether the app is shown (the rule of src/layers/cctv/warmList.js
 * warmAppShown, which copies src/audio/ambience.js): in the Mac app's
 * launch window (`data-mx-shell="overlay"`) once the shell's opening is
 * gone; otherwise when no opening is over the page and its loading screen
 * is gone.
 */
export function appShown(doc) {
  try {
    const html = doc.documentElement;
    const shell = html?.getAttribute?.('data-mx-shell');
    if (html?.getAttribute?.('data-mx-handoff') === 'go' || shell === 'gone')
      return true;
    if (shell === 'overlay') return false;
    if (doc.getElementById('mx-intro')) return false;
    const loading = doc.getElementById('loading-screen');
    return !loading || loading.classList.contains('hidden');
  } catch {
    return false;
  }
}

function safe(fn) {
  try {
    return fn?.();
  } catch {
    return undefined;
  }
}

/** The voice the status names, as the store holds it. */
const VOICE_KINDS = {
  elevenlabs: 'elevenlabs',
  openai: 'openai',
  none: 'none',
};

/**
 * @param {object} options
 * @param {Window} [options.window]
 * @param {Document} [options.document]
 * @param {object} options.store The jarvis store (src/ui/stores/jarvis.js).
 * @param {Function} options.createOrb createOrbFrame (src/jarvis/orbFrame.js).
 * @param {Function} options.createVoice createVoicePlayer (src/jarvis/voicePlayer.js).
 * @param {Function} [options.getAmbience] getAmbience (src/audio/startMusic.js).
 * @param {Function} [options.fetch]
 * @param {Function|object} [options.settings] The sound settings, or a
 *   function that reads them (`{ jarvis }`: JARVIS VOICE, on when missing).
 * @param {Function} [options.createSpeaker] createSpeaker (src/jarvis/speaker.js):
 *   made after the entrance with the same voice player and orb.
 * @param {object} [options.clock] {now, setTimeout, clearTimeout}.
 * @param {Function} [options.entranceImpl] createEntrance, for tests.
 * @param {Function|null} [options.mountTalk] mountTalk (src/jarvis/talk/
 *   mount.js); null leaves the old bar under the orb.
 * @param {Function} [options.talk] (store) => what the talk needs from the
 *   app: { face, omnibar, controls, voiceView, t, onLocale, mountCaption }
 *   (src/jarvis/talk/deps.js appTalk).
 */
export function startJarvis({
  window: win = globalThis.window,
  document: doc = globalThis.document,
  store,
  createOrb,
  createVoice,
  getAmbience = () => null,
  fetch: fetcher = globalThis.fetch,
  settings = null,
  createSpeaker = null,
  entranceImpl = createEntrance,
  mountTalk = mountTheOwnersTalk,
  talk: talkOf = appTalk,
  clock,
  markMs = JARVIS_TIMES.markMs,
  watchdogMs = WATCHDOG_MS,
} = {}) {
  const timer = clock || REAL_CLOCK;
  const now = () => Number(safe(() => timer.now())) || 0;
  let disposed = false;
  let look = 0;
  let grace = 0;
  let orb = null;
  // orbOk: the orb is shown in its dock and follows the store. orbReady: its
  // ready() answered ok. orbGone: it was disposed (lost or never ready).
  let orbOk = false;
  let orbReady = false;
  let orbGone = false;
  // True once the wait for the orb after the entrance is over: from then a
  // late ready brings the orb up itself.
  let afterEntrance = false;
  let readyWait = 0;
  let giveUp = 0;
  let giveUpWaitsShown = false;
  let voice = null;
  let entrance = null;
  let unsubscribe = null;
  let listening = false;
  let guarding = false;
  let watchdog = 0;
  let health = 0;
  let orbLost = false;
  // The remake after a lost orb: whether any orb was ever ready (one never
  // ready is never made anew), whether the orb now is a remade one and when
  // it became ready, the failures in a row, the timer of the next frame,
  // whether one is owed (it waits for the dock), how many were made, and
  // whether the body carries the lost mark.
  let everReady = false;
  let remade = false;
  let readyAt = 0;
  let remakeFailures = 0;
  let remakeWait = 0;
  let remakeOwed = false;
  let remakes = 0;
  let lostMark = false;
  let noticeShown = false;
  let speaker = null;
  let talk = null;
  let caption = null;
  // The mark has come (the talk is mounted from then on, where it may be).
  let marked = false;
  let mountWait = 0;
  // A greeting would be one too many: the arrival said his sentence, or a
  // talk of this page greeted or had a turn (SPEC 26.5.3).
  let arrivalSaid = false;
  let greetedBefore = false;
  let resolveDone;
  const done = new Promise((resolve) => (resolveDone = resolve));
  // Whether Jarvis is on for this page (the switch and the server's status):
  // the music waits for it (src/audio/startMusic.js).
  let resolveDecided;
  const decided = new Promise((resolve) => (resolveDecided = resolve));
  // Resolves when the entrance is ended by force (the guard rails).
  let resolveForced;
  const forced = new Promise((resolve) => (resolveForced = resolve));

  const handle = {
    /** Resolves with the entrance's outcome, or 'off'. */
    done,
    /** Resolves true once the server agreed, false when Jarvis is off. */
    decided,
    get orb() {
      return orb;
    },
    get voice() {
      return voice;
    },
    get entrance() {
      return entrance;
    },
    get speaker() {
      return speaker;
    },
    get talk() {
      return talk;
    },
    dispose,
  };

  const body = () => doc?.body;
  // The one getter of the orb that draws: the talk's mount, the speaker and
  // the read-outs ask it each time, so after a remake they reach the new
  // frame and while there is none they reach nothing. In the last resort
  // the orb is hidden for good, so the speaker drives nothing there.
  const lastResort = () => store.talk === 'failed';
  const liveOrb = () => (orbOk && !lastResort() ? orb : null);
  // A second start in this window (a hot reload): the first one ends.
  safe(() => {
    const running = win?.[RUNNING];
    if (running && running !== handle) running.dispose();
  });
  if (!store || !jarvisEnabled()) {
    safe(() => store?.setPhase('off'));
    disposed = true;
    resolveDecided(false);
    resolveDone('off');
    return handle;
  }

  const voiceAllowed = () => {
    const read = typeof settings === 'function' ? safe(settings) : settings;
    return read?.jarvis !== false;
  };
  const reducedMotion = () =>
    Boolean(
      safe(
        () => win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
      ),
    );

  /** JSON from `url`; an error answer's own body when it has one. */
  async function getJson(url) {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (response.ok && data && typeof data === 'object') return data;
    if (data && typeof data === 'object' && data.ok === false) return data;
    return { ok: false, code: 'UPSTREAM', note: `HTTP ${response.status}` };
  }

  // The body shows the phase; Jarvis off leaves no trace.
  function markBody(phase) {
    const element = body();
    if (!element) return;
    if (phase === 'off') {
      element.removeAttribute('data-jarvis');
      element.removeAttribute('data-jarvis-orb');
      element.classList.remove(ENTRANCE_CLASS);
    } else element.setAttribute('data-jarvis', phase);
  }

  // Off for this page: everything ends as in dispose(), so a status that
  // answers later starts nothing (no orb, no greeting asked).
  function turnOff() {
    dispose();
  }

  // ── The status and the greeting's clip, at page start ──
  let status;
  let clip = null;
  const statusAsk = (async () => {
    try {
      status = await getJson(STATUS_URL);
    } catch {
      status = null;
    }
    if (disposed) return status;
    // Only the server's own "no" turns Jarvis off; a status that failed
    // leaves him on, with no voice and no listening (SPEC 26.5.2).
    if (status?.enabled === false) {
      turnOff();
      return status;
    }
    if (!status || status.enabled !== true) status = QUIET_STATUS;
    resolveDecided(true);
    safe(() => talk?.statusChanged?.());
    const engine = VOICE_KINDS[status.voice?.engine] || 'none';
    safe(() => store.setVoice(engine, status.voice?.note || ''));
    if (
      engine !== 'none' &&
      voiceAllowed() &&
      !reducedMotion() &&
      store.phase === 'waiting'
    ) {
      clip = getJson(GREETING_URL).catch(() => ({
        ok: false,
        code: 'UPSTREAM',
        note: 'unreachable',
      }));
    }
    return status;
  })();

  safe(() => store.setPhase('waiting'));
  markBody('waiting');
  // The phone shell (SPEC 26.5.14) keeps the old bar whole: the talk is not
  // mounted there. It is decided from the shell's own media query
  // (src/ui/mobileShell.js) at the start, at the mark, and live as the
  // window crosses it (phoneChanged below); the body's class is only the
  // fall-back of a window without matchMedia.
  const phoneMedia =
    safe(() => win?.matchMedia?.(MOBILE_SHELL_MEDIA_QUERY)) || null;
  const phoneShell = () =>
    phoneMedia && typeof phoneMedia.matches === 'boolean'
      ? phoneMedia.matches
      : Boolean(safe(() => body()?.classList.contains('mobile-shell')));
  // What the talk needs from the app, made the first time the desktop
  // layout wants the talk.
  let talkDeps = null;
  const depsOf = () => {
    if (!talkDeps && mountTalk && typeof talkOf === 'function')
      talkDeps = safe(() => talkOf(store)) || null;
    return talkDeps;
  };
  // The bar is gone from the start where the talk will take its place.
  if (!phoneShell() && depsOf()) {
    safe(() => store.setTalk('pending'));
    safe(() => talkDeps.omnibar?.setFieldless?.(true));
  }
  safe(() =>
    Object.defineProperty(win, RUNNING, {
      configurable: true,
      writable: true,
      value: handle,
    }),
  );

  // A read-only look for the probes and the lead (like __mixantirSound).
  safe(() =>
    Object.defineProperty(win, DEBUG_NAME, {
      configurable: true,
      value: Object.freeze({
        state: () => ({
          phase: store.phase,
          mood: store.mood,
          voice: store.voice,
          note: store.note,
          expanded: store.expanded,
          veil: store.veil,
          captionWords: store.captionWords,
          dockRect: store.dockRect ? { ...store.dockRect } : null,
          dockVisible: store.dockVisible,
          entrance: safe(() => entrance?.state?.()) ?? null,
          orbOk,
          orbReady,
          orbGone,
          // True while there is no orb (the body's lost mark), until a new
          // frame stands in the dock.
          orbLost: lostMark,
          orbRemakes: remakes,
          speaking: Boolean(
            safe(() => speaker?.speaking?.() ?? talk?.presenter?.speaking?.()),
          ),
          talk: safe(() => talk?.state?.()) ?? null,
          talkMount: store.talk,
        }),
        orb: () => safe(() => orb?.info?.()) ?? null,
      }),
    }),
  );

  // ── The orb follows the store once docked ──
  let lastVisible = null;
  let lastRect = null;
  let lastMood = null;
  let lastTalkRect = null;
  let lastOpen = false;
  const sameRect = (a, b) =>
    a && b && a.x === b.x && a.y === b.y && a.size === b.size;
  function follow() {
    if (store.caption && store.captionWords > 0) arrivalSaid = true;
    markBody(store.phase);
    tellLastResort();
    if (!orb || !orbOk || store.phase !== 'docked') return;
    // The last resort looks as the phone layout does: the old bar whole and
    // no orb over its field, so the orb is hidden there and, unlike in the
    // phone layout, told nothing more (no dock, no mood, no talk).
    const visible = store.dockVisible && !lastResort();
    if (visible !== lastVisible) {
      lastVisible = visible;
      safe(() => (visible ? orb.show() : orb.hide()));
    }
    if (lastResort()) return;
    const rect = store.dockRect;
    if (visible && rect && !sameRect(rect, lastRect)) {
      const ms = lastRect ? store.dockMs || 0 : 0;
      lastRect = { ...rect };
      safe(() => orb.dock(lastRect, ms))?.catch?.(() => {});
    }
    if (store.mood !== lastMood) {
      lastMood = store.mood;
      safe(() => orb.setMood(store.mood));
    }
    const place = store.talkRect;
    if (visible && place && !sameRect(place, lastTalkRect)) {
      lastTalkRect = { ...place };
      safe(() => orb.setTalkPlace?.(lastTalkRect, lastOpen ? 0 : 0));
    }
    const open = Boolean(store.expanded);
    if (open !== lastOpen) {
      lastOpen = open;
      safe(() => orb.talk?.(open, TALK_MS))?.catch?.(() => {});
    }
  }
  unsubscribe = safe(() =>
    store.$subscribe(() => follow(), { detached: true, flush: 'sync' }),
  );

  // ── Any press or key during the entrance ends it (his gestures do this
  // while the talk is mounted) ──
  const onSkip = () => entrance?.skip();
  function listen(on) {
    if (on && talk) return;
    if (listening === on || !win?.addEventListener) return;
    listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    win[method]('pointerdown', onSkip, true);
    win[method]('keydown', onSkip, true);
  }

  function makeOrb() {
    if (orb || disposed) return;
    orb = safe(() => createOrb?.({ document: doc, window: win })) || null;
    if (!orb) return;
    const made = orb;
    const element = made.element;
    if (element && !element.isConnected)
      safe(() => body()?.appendChild(element));
    armGiveUp(ORB_GIVE_UP_MS);
    // Once it draws, the orb is asked every ORB_HEALTH_MS whether it still
    // does (info().ok false: its drawing context is lost). An orb that
    // answers it cannot start never will: it is disposed.
    Promise.resolve(safe(() => made.ready?.()))
      .catch(() => ({ ok: false, reason: 'error' }))
      .then((ready) => {
        if (disposed || orbGone || orb !== made) return;
        if (!ready?.ok) return dropOrb();
        stopGiveUp();
        if (orbLost) return;
        orbReady = true;
        everReady = true;
        readyAt = now();
        checkOrb();
        if (afterEntrance && !orbOk) bringUp();
      });
  }

  /**
   * The orb is ready after the wait that followed the entrance: it comes up
   * in its dock in its live state, and follows the store from now on.
   */
  function bringUp() {
    if (disposed || !orb || orbGone || orbLost || store.phase !== 'docked')
      return;
    orbOk = true;
    lastVisible = lastRect = lastMood = lastTalkRect = null;
    lastOpen = false;
    safe(() => orb.skip?.());
    safe(() => orb.setLevel?.(null));
    // A remade frame stands where he is at once: at the talk's place when
    // the talk is open (told before its first dock, which then lands there),
    // with no move from the dock as the talk's own open would draw.
    if (remade) {
      const place = store.talkRect;
      if (place) {
        lastTalkRect = { ...place };
        safe(() => orb.setTalkPlace?.(lastTalkRect, 0));
      }
      lastOpen = Boolean(store.expanded);
      if (lastOpen) safe(() => orb.talk?.(true, 0))?.catch?.(() => {});
    }
    if (lostMark) {
      lostMark = false;
      safe(() => body()?.removeAttribute('data-jarvis-orb'));
    }
    follow();
  }

  // ── An orb never ready is given up (the page's hidden time not counted) ──
  function armGiveUp(ms) {
    stopGiveUp();
    giveUp = timer.setTimeout(() => {
      giveUp = 0;
      if (disposed || orbReady || orbGone) return;
      if (!pageHidden()) return dropOrb();
      giveUpWaitsShown = true;
      safe(() => doc?.addEventListener?.('visibilitychange', onShownAgain));
    }, ms);
  }
  function stopGiveUp() {
    if (giveUp) safe(() => timer.clearTimeout(giveUp));
    giveUp = 0;
    if (giveUpWaitsShown)
      safe(() => doc?.removeEventListener?.('visibilitychange', onShownAgain));
    giveUpWaitsShown = false;
  }
  function onShownAgain() {
    if (!pageHidden()) armGiveUp(ORB_GIVE_UP_MS);
  }

  /** No orb for this page: hidden, disposed, the button's own core shown. */
  function dropOrb() {
    if (!orb || orbGone) return;
    // A remade frame that never became ready, or was lost again before it
    // held REMAKE_HOLD_MS, is one more failure in the row.
    const failed = remade && !(orbReady && now() - readyAt >= REMAKE_HOLD_MS);
    orbGone = true;
    orbOk = false;
    orbReady = false;
    stopGiveUp();
    if (health) safe(() => timer.clearTimeout(health));
    health = 0;
    safe(() => orb.setLevel?.(null));
    safe(() => orb.hide?.());
    safe(() => orb.dispose?.());
    safe(() => orb.element?.remove?.());
    lostMark = true;
    safe(() => body()?.setAttribute('data-jarvis-orb', ORB_LOST));
    planRemake(failed);
  }

  // ── A lost orb is made anew (his core cannot restore a lost context) ──
  /** After a drop: the next frame is due, unless the row is spent. */
  function planRemake(failed) {
    // In the last resort no orb is shown, so a lost one stays lost.
    if (disposed || !everReady || lastResort()) return;
    remakeFailures = failed ? remakeFailures + 1 : 0;
    if (remakeFailures >= REMAKE_WAITS_MS.length) {
      remakeOwed = false;
      return;
    }
    remakeOwed = true;
    armRemake();
  }
  function armRemake() {
    if (remakeWait) safe(() => timer.clearTimeout(remakeWait));
    remakeWait = timer.setTimeout(() => {
      remakeWait = 0;
      remakeOrb();
    }, REMAKE_WAITS_MS[remakeFailures]);
  }
  /**
   * Docked, on the desktop, after the entrance, with his talk not in the
   * last resort: where a frame may stand.
   */
  const remakeAllowed = () =>
    !disposed &&
    afterEntrance &&
    store.phase === 'docked' &&
    !guarding &&
    !phoneShell() &&
    !lastResort();
  /**
   * A remake that was owed while it could not stand (the entrance, the
   * phone layout) waits its time again once he is docked on the desktop.
   */
  function resumeRemake() {
    if (remakeOwed && !remakeWait && remakeAllowed()) armRemake();
  }
  /** The new frame, made exactly as the first; makeOrb's ready brings it up. */
  function remakeOrb() {
    if (!remakeOwed || !remakeAllowed()) return;
    remakeOwed = false;
    orb = null;
    orbGone = false;
    orbLost = false;
    orbReady = false;
    orbOk = false;
    remade = true;
    remakes += 1;
    makeOrb();
    // A factory that made nothing is a failure too.
    if (!orb) planRemake(true);
  }

  function checkOrb() {
    health = 0;
    if (disposed || !orb || orbLost) return;
    const info = safe(() => orb.info());
    if (info && info.ok === false) return loseOrb();
    health = timer.setTimeout(checkOrb, ORB_HEALTH_MS);
  }

  /** The orb stopped drawing: it is disposed, the dock button stays. */
  function loseOrb() {
    if (orbLost) return;
    orbLost = true;
    dropOrb();
    forceEnd('orb-lost');
  }

  const pageHidden = () =>
    safe(() => doc?.visibilityState) === 'hidden' ||
    Boolean(safe(() => doc?.hidden));
  const onVisibility = () => {
    if (pageHidden()) forceEnd('hidden');
  };

  /** The guard rails of the entrance: the watchdog and the hidden page. */
  function guard(on) {
    if (guarding === on) return;
    guarding = on;
    if (on) {
      watchdog = timer.setTimeout(() => {
        watchdog = 0;
        forceEnd('watchdog');
      }, watchdogMs);
    } else if (watchdog) {
      safe(() => timer.clearTimeout(watchdog));
      watchdog = 0;
    }
    const method = on ? 'addEventListener' : 'removeEventListener';
    safe(() => doc?.[method]?.('visibilitychange', onVisibility));
  }

  /**
   * Whatever the entrance did, the app is given back: the phase "docked",
   * the veil gone, the words gone, jarvis-mode off the body.
   */
  function giveBack() {
    listen(false);
    guard(false);
    safe(() => body()?.classList.remove(ENTRANCE_CLASS));
    if (disposed || store.phase === 'off') return;
    if (store.phase !== 'docked') {
      safe(() => store.setVeil(false, 0));
      safe(() => store.setCaption('', 0));
      safe(() => store.setMood('idle'));
      safe(() => store.setPhase('docked'));
    } else if (store.veil) safe(() => store.setVeil(false, 0));
  }

  /** Ends a running entrance at once (the guard rails). */
  function forceEnd(reason) {
    if (!guarding) return;
    safe(() => entrance?.skip());
    // A hidden page draws no fade: the veil goes at once.
    if (reason === 'hidden') safe(() => store.setVeil(false, 0));
    giveBack();
    resolveForced(reason);
  }

  async function atMark() {
    if (disposed || store.phase === 'off') return;
    // The status answers before the mark, or within STATUS_GRACE_MS of it.
    let answered = false;
    statusAsk.finally(() => (answered = true));
    await Promise.race([
      statusAsk,
      new Promise((resolve) => {
        grace = timer.setTimeout(resolve, STATUS_GRACE_MS);
      }),
    ]);
    if (grace) safe(() => timer.clearTimeout(grace));
    grace = 0;
    if (disposed) return;
    if (store.phase === 'off') return turnOff();
    if (!answered) status = QUIET_STATUS;
    marked = true;
    // The phone shell at the mark keeps the old bar.
    if (phoneShell()) toPhone();
    mountTheTalk();
    try {
      await enter();
    } catch {
      forceEnd('error');
    }
    giveBack();
    if (disposed) return;
    // An orb not ready within READY_WAIT_MS is hidden for now; when it is
    // ready later, bringUp() shows it (see makeOrb).
    const ready =
      orb && !orbGone
        ? await Promise.race([
            Promise.resolve(safe(() => orb.ready())).catch(() => null),
            new Promise((resolve) => {
              readyWait = timer.setTimeout(() => resolve(null), READY_WAIT_MS);
            }),
          ])
        : null;
    if (readyWait) safe(() => timer.clearTimeout(readyWait));
    readyWait = 0;
    if (disposed) return;
    afterEntrance = true;
    orbOk = Boolean(ready?.ok) && !orbLost && !orbGone;
    if (orb && !orbOk && !orbGone) safe(() => orb.hide());
    // Ready between the race and here: up at once.
    if (!orbOk && orbReady) bringUp();
    follow();
    makeSpeaker();
    // An orb lost during the entrance is made anew now that he is docked.
    resumeRemake();
    resolveDone(safe(() => entrance?.state?.()) || 'skipped');
  }

  /** The entrance itself; the guard rails may end it before it ends. */
  async function enter() {
    makeOrb();
    voice = voice || safe(() => createVoice?.({ window: win })) || null;
    entrance = entranceImpl({
      // An orb already given up plays no part (the quiet path).
      orb: orbGone ? null : orb,
      voice,
      ambience: () => safe(getAmbience),
      store,
      fetchClip: () =>
        clip ||
        Promise.resolve({
          ok: false,
          code: store.voice === 'none' ? 'KEY_NOT_SET' : 'TEXT',
          note: store.note,
        }),
      clock: timer,
      document: doc,
      window: win,
      target: () => store.dockRect,
      voiceAllowed,
    });
    body()?.classList.add(ENTRANCE_CLASS);
    listen(true);
    guard(true);
    // A page hidden at the mark (another tab, a minimised window): no show.
    // Nor for someone already typing (Cmd+K or "/" before the mark), in his
    // talk or in the old bar where it is mounted: it stays open, its focus
    // and its text as they are.
    const inBar = safe(() =>
      doc?.activeElement?.closest?.(
        '#command-dock, #gev-omnibar, #jarvis-talk',
      ),
    );
    if (pageHidden() || orbLost || inBar) entrance.skip();
    await Promise.race([entrance.run(), forced]);
  }

  /**
   * The owner's talk in the dock, and his caption on the stage. Mounting the
   * talk throwing, or its root or slot missing, is the last resort
   * (giveUpTalk).
   */
  function mountTheTalk() {
    if (talk || disposed || !mountTalk || !talkDeps) return;
    if (store.talk !== 'pending') return;
    voice = voice || safe(() => createVoice?.({ window: win })) || null;
    const stageCaption = safe(() =>
      doc.querySelector('#jarvis-stage .jarvis-caption'),
    );
    if (stageCaption && talkDeps.mountCaption && !caption)
      caption =
        safe(() =>
          talkDeps.mountCaption({
            element: stageCaption,
            store: talkDeps.face,
            window: win,
            reducedMotion: reducedMotion(),
            heard: () => {
              const at = safe(() => voice?.state?.()?.at);
              return Number.isFinite(at) ? at : null;
            },
          }),
        ) || null;
    const root = safe(() => doc.getElementById('jarvis-talk'));
    const slot = safe(() => doc.getElementById('jarvis-dock-button'));
    // To the person a talk with nowhere to mount is the same fault as one
    // that threw: the same last resort, said the same way.
    if (!root || !slot) {
      giveUpTalk(
        new Error(
          `#${root ? 'jarvis-dock-button' : 'jarvis-talk'} is not on the page`,
        ),
      );
      return;
    }
    try {
      talk = mountTalk({
        window: win,
        root,
        slot,
        face: talkDeps.face,
        store,
        orb: liveOrb,
        voice,
        fetch: fetcher,
        settings: () =>
          typeof settings === 'function' ? settings() : settings,
        ambience: () => safe(getAmbience),
        duck: JARVIS_LEVELS.duck,
        status: () => status ?? null,
        omnibar: talkDeps.omnibar,
        controls: talkDeps.controls,
        voiceView: talkDeps.voiceView,
        watchVoice: talkDeps.watchVoice,
        t: talkDeps.t,
        onLocale: talkDeps.onLocale,
        entranceRunning: () => safe(() => entrance?.state?.()) === 'running',
        skipEntrance: () => safe(() => entrance?.skip()),
        greetingShown: () => arrivalSaid || greetedBefore,
      });
      safe(() => store.setTalk('mounted'));
    } catch (error) {
      talk = null;
      giveUpTalk(error);
    }
  }

  /**
   * The last resort: the old bar is mounted again, whole, with nothing of
   * Jarvis drawn over it (follow() hides the orb, JarvisDock.vue renders no
   * button), the console says why at once, and a remake that was waiting
   * is dropped.
   */
  function giveUpTalk(error) {
    if (remakeWait) safe(() => timer.clearTimeout(remakeWait));
    remakeWait = 0;
    remakeOwed = false;
    safe(() => talkDeps.omnibar?.detachLine?.());
    safe(() => talkDeps.omnibar?.setFieldless?.(false));
    safe(() => store.setTalk('failed'));
    safe(() =>
      console.warn(
        'Jarvis: his conversation could not be mounted; the old bar is back.',
        error,
      ),
    );
    tellLastResort();
  }

  /**
   * Said once to the person, in the app's brief notice, so the old bar's
   * return is not a mystery; but only where the old bar can be seen. During
   * the entrance it covers the page and the notice would be gone before he
   * docks, and the phone layout has the old bar by design: there it waits
   * for the dock or the desktop layout.
   */
  function tellLastResort() {
    if (noticeShown || disposed || !lastResort()) return;
    if (store.phase !== 'docked' || phoneShell()) return;
    noticeShown = true;
    safe(() =>
      talkDeps?.notice?.(
        talkDeps.t ? talkDeps.t(HOST_WORDS.talkFailed) : HOST_WORDS.talkFailed,
      ),
    );
  }

  // ── The shell, live (SPEC 26.5.14): the window crossing 720 px ──
  /**
   * The phone shell: the talk is unmounted (an answer on its way is
   * stopped, a hold is cancelled, the voice ends) and the old bar is given
   * back; after the entrance the speaker answers the old chat again.
   */
  function toPhone() {
    if (mountWait) safe(() => timer.clearTimeout(mountWait));
    mountWait = 0;
    if (!talkDeps) return;
    if (talk) {
      greetedBefore =
        greetedBefore || Boolean(safe(() => talk.greetingShown?.()));
      safe(() => talk.conversation?.stop?.());
      safe(() => talk.dispose());
      talk = null;
      safe(() => store.setExpanded(false));
      safe(() => store.setMood('idle'));
      // A running entrance is ended by a press or a key again.
      if (guarding) listen(true);
    }
    safe(() => talkDeps.omnibar?.detachLine?.());
    safe(() => talkDeps.omnibar?.setFieldless?.(false));
    if (store.talk !== 'failed') safe(() => store.setTalk('none'));
    if (afterEntrance) makeSpeaker();
  }
  /**
   * The desktop layout: the bar is gone again and, once the mark has come,
   * the talk is mounted as soon as its root is rendered: no second entrance,
   * no second greeting. Before the mark, the mark mounts it.
   */
  function toDesktop() {
    if (talk || store.talk === 'failed') return;
    const deps = depsOf();
    if (!deps) return;
    safe(() => store.setTalk('pending'));
    safe(() => deps.omnibar?.setFieldless?.(true));
    if (marked) mountSoon(0);
  }
  function mountSoon(tries) {
    if (mountWait) safe(() => timer.clearTimeout(mountWait));
    mountWait = timer.setTimeout(() => {
      mountWait = 0;
      if (disposed || talk || store.talk !== 'pending' || phoneShell()) return;
      const rendered = safe(() => doc.getElementById('jarvis-talk'));
      if (!rendered && tries < 20) return mountSoon(tries + 1);
      // His presenter is the one voice of answers: the speaker goes first.
      const before = speaker;
      speaker = null;
      safe(() => before?.dispose?.());
      mountTheTalk();
      if (!talk && afterEntrance) makeSpeaker();
    }, 50);
  }
  function phoneChanged() {
    if (disposed || store.phase === 'off') return;
    if (phoneShell()) toPhone();
    else {
      toDesktop();
      // Back on the desktop, an orb lost meanwhile is made anew, and a last
      // resort not yet said is said now that its old bar can be seen.
      resumeRemake();
      tellLastResort();
    }
  }
  safe(() => phoneMedia?.addEventListener?.('change', phoneChanged));

  /** The speaker answers the chat with the entrance's voice and orb. */
  function makeSpeaker() {
    if (speaker || disposed || typeof createSpeaker !== 'function') return;
    // With the talk mounted his presenter is the one voice of answers.
    if (talk) return;
    speaker =
      safe(() =>
        createSpeaker({
          window: win,
          fetch: fetcher,
          voice,
          // Asked each time: a late orb is driven too, a lost one never
          // (nor one in the last resort), and a remade one in its place.
          orb: liveOrb,
          ambience: () => safe(getAmbience),
          store,
          settings: () =>
            typeof settings === 'function' ? settings() : settings,
          duck: JARVIS_LEVELS.duck,
        }),
      ) || null;
    safe(() => speaker?.attach?.(win));
  }

  // ── Wait for the app to be shown, then the mark ──
  function watch() {
    look = 0;
    if (disposed || store.phase === 'off') return;
    if (!appShown(doc)) {
      look = timer.setTimeout(watch, APP_SHOWN_LOOK_MS);
      return;
    }
    const shownAt = now();
    // The orb loads while the app settles (only once the status agrees).
    statusAsk.then(() => {
      if (!disposed && store.phase !== 'off') makeOrb();
    });
    look = timer.setTimeout(
      () => {
        look = 0;
        atMark();
      },
      Math.max(0, markMs - (now() - shownAt)),
    );
  }
  watch();

  function dispose() {
    // Switched off, nothing was started: disposed is already true.
    if (disposed) return;
    disposed = true;
    if (look) safe(() => timer.clearTimeout(look));
    if (grace) safe(() => timer.clearTimeout(grace));
    if (health) safe(() => timer.clearTimeout(health));
    if (readyWait) safe(() => timer.clearTimeout(readyWait));
    if (mountWait) safe(() => timer.clearTimeout(mountWait));
    if (remakeWait) safe(() => timer.clearTimeout(remakeWait));
    look = grace = health = readyWait = mountWait = remakeWait = 0;
    remakeOwed = false;
    safe(() => phoneMedia?.removeEventListener?.('change', phoneChanged));
    stopGiveUp();
    listen(false);
    guard(false);
    safe(() => body()?.classList.remove(ENTRANCE_CLASS));
    resolveDecided(false);
    safe(() => speaker?.dispose?.());
    safe(() => talk?.dispose?.());
    talk = null;
    safe(() => caption?.dispose?.());
    caption = null;
    if (talkDeps) safe(() => talkDeps.omnibar?.setFieldless?.(false));
    safe(() => store.setTalk('none'));
    safe(() => entrance?.dispose());
    safe(() => unsubscribe?.());
    safe(() => voice?.dispose());
    safe(() => orb?.dispose());
    safe(() => orb?.element?.remove?.());
    safe(() => store.setPhase('off'));
    markBody('off');
    safe(() => delete win[DEBUG_NAME]);
    safe(() => {
      if (win[RUNNING] === handle) delete win[RUNNING];
    });
    resolveDone(safe(() => entrance?.state?.()) || 'off');
  }

  return handle;
}
