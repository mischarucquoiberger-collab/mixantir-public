/**
 * Jarvis's entrance (SPEC 24.2) as one small state machine. `run()` is
 * called at the mark (markMs after the app is shown):
 *
 * 1. phase "intro": the greeting's clip is asked for at once, the orb is
 *    staged (full window, held at its first frame) and waited for.
 * 2. The veil darkens the app and the orb plays its entrance.
 * 3. speakAtMs later, phase "greeting": with sound, the clip plays (the orb
 *    follows its loudness, the caption its words, the music dips); without
 *    sound, without a clip or with JARVIS VOICE off, the words appear one by
 *    one over silentHoldMs while the orb pulses on its own. JARVIS VOICE
 *    turned off while the clip plays: the voice fades, the music comes back,
 *    the words go on appearing and the greeting ends when the clip would have.
 * 4. afterSpeechMs later, phase "settling": the orb flies to the dock over
 *    settleMs and the veil goes; then phase "docked".
 *
 * `skip()` ends it at any moment in "docked": the voice fades in 150 ms and
 * the orb is in its dock at once. The quiet path (reduced motion, a dialog
 * or a surface owning the screen at the mark, the orb not ready) shows no
 * veil and plays no voice: the orb goes straight to its dock. Whenever the
 * entrance does not play to its end, the orb is told to skip its own, so
 * it is in its live state in the dock (never held at its first, black
 * frame). Nothing here throws: a dependency that fails or throws ends the
 * entrance in "docked".
 *
 * Every dependency is given: `orb` (src/jarvis/orbFrame.js), `voice`
 * (src/jarvis/voicePlayer.js), `ambience` (src/audio/ambience.js, or null),
 * `store` (src/ui/stores/jarvis.js), `fetchClip()` (the greeting's clip, or
 * `{ ok: false }`), `target()` (the dock's `{x, y, size}`), `voiceAllowed()`
 * (the JARVIS VOICE switch), and `clock` ({now, setTimeout, clearTimeout}):
 * with a clock given, no real timer is used.
 */
import { SETTINGS_EVENT } from '../audio/soundSettings.js';
import { EXCLUSIVE_SURFACE_CLASSES } from '../exclusiveSurfaces.js';
import { GREETING, JARVIS_LEVELS, JARVIS_TIMES } from './timeline.js';

/** Body classes under which the entrance is quiet: their surface owns the screen. */
export const QUIET_SURFACE_CLASSES = Object.freeze([
  ...EXCLUSIVE_SURFACE_CLASSES,
  'mobile-shell',
  'stories-mode',
]);
/** Elements that own the screen while shown: first run and key set-up. */
export const QUIET_SURFACE_IDS = Object.freeze([
  'first-run-launcher',
  'key-setup',
]);

/** Without word timings, the words appear over this share of silentHoldMs. */
export const SILENT_REVEAL_SHARE = 0.8;
/** The voice fades this long when the entrance is skipped. */
export const SKIP_FADE_MS = 150;
/** The music dips and comes back over these. */
export const DUCK_IN_MS = 250;
export const DUCK_OUT_MS = 600;
/** The music goes to its bed over this at the mark. */
export const BED_FADE_MS = 1000;
/** The flight to the dock is given up this long after settleMs. */
export const DOCK_GRACE_MS = 600;
/** The clip is waited for at most this long after speakAtMs. */
export const CLIP_GRACE_MS = 1500;

const REAL_CLOCK = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
});

/**
 * Why the entrance must be quiet at the mark, or null: reduced motion, an
 * open dialog, or a surface that owns the screen.
 */
export function quietReason({ document: doc, window: win } = {}) {
  try {
    if (win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
      return 'reduced-motion';
  } catch {
    // No media queries: motion is allowed.
  }
  try {
    if (doc?.querySelector?.('dialog[open], [aria-modal="true"]:not([hidden])'))
      return 'dialog';
    const classes = doc?.body?.classList;
    if (QUIET_SURFACE_CLASSES.some((name) => classes?.contains?.(name)))
      return 'owned';
    for (const id of QUIET_SURFACE_IDS) {
      const element = doc?.getElementById?.(id);
      if (element && !element.hidden && !element.closest?.('[hidden]'))
        return 'owned';
    }
  } catch {
    // An unreadable page: the entrance plays.
  }
  return null;
}

/** The bottom centre of the window: where the dock is when none is given. */
function bottomCentre(win) {
  const width = Number(win?.innerWidth) || 1280;
  const height = Number(win?.innerHeight) || 800;
  return { x: width / 2, y: Math.max(40, height - 104), size: 80 };
}

const validRect = (rect) =>
  rect != null &&
  [rect.x, rect.y, rect.size].every(Number.isFinite) &&
  rect.size > 0;

/** Calls fn, or answers undefined when it is missing or throws. */
function safe(fn) {
  try {
    return fn?.();
  } catch {
    return undefined;
  }
}
/** A promise that never rejects: a rejection answers undefined. */
const settle = (value) =>
  Promise.resolve(value).then(
    (result) => result,
    () => undefined,
  );

export function createEntrance({
  orb,
  voice,
  ambience = null,
  store,
  fetchClip,
  clock,
  document: doc = globalThis.document,
  window: win = globalThis.window,
  target,
  voiceAllowed = () => true,
  times = JARVIS_TIMES,
} = {}) {
  const timer = clock || REAL_CLOCK;
  const now = () => Number(safe(() => timer.now())) || 0;
  // The ambience may come up after the entrance is built.
  const music = () =>
    typeof ambience === 'function' ? safe(ambience) : ambience;

  let started = false;
  let skipAsked = false;
  let over = false;
  let disposed = false;
  let outcome = null;
  let running = null;
  let ducked = false;
  let finishSignal;
  const finished = new Promise((resolve) => (finishSignal = resolve));
  const waits = new Set();

  /** Waits ms on the clock; true when it ran out, false when the entrance ended first. */
  function wait(ms) {
    return new Promise((resolve) => {
      if (over) return resolve(false);
      const entry = { id: 0, resolve };
      entry.id = timer.setTimeout(
        () => {
          waits.delete(entry);
          resolve(!over);
        },
        Math.max(0, Number(ms) || 0),
      );
      waits.add(entry);
    });
  }
  /** The value of `promise`, or undefined once the entrance has ended. */
  const until = (promise) =>
    Promise.race([settle(promise), finished.then(() => undefined)]);

  const stopWaits = () => {
    for (const entry of waits) {
      safe(() => timer.clearTimeout(entry.id));
      entry.resolve(false);
    }
    waits.clear();
  };

  /** Where the orb docks now. */
  function dockTarget() {
    const rect = safe(target);
    return validRect(rect) ? rect : bottomCentre(win);
  }

  function unduck(ms) {
    if (!ducked) return;
    ducked = false;
    safe(() => music()?.setDuck?.(1, ms));
  }

  /** Ends in "docked" with `result`. */
  function end(result, veilMs) {
    if (over) return outcome;
    over = true;
    outcome = result;
    stopWaits();
    safe(() => store?.setVeil?.(false, veilMs));
    safe(() => store?.setCaption?.('', 0));
    safe(() => store?.setMood?.('idle'));
    safe(() => store?.setPhase?.('docked'));
    finishSignal(result);
    return result;
  }

  /** The quiet path: no veil, no voice, the orb live and straight in its dock. */
  function quiet() {
    safe(() => orb?.skip?.());
    safe(() => orb?.setMood?.('idle'));
    settle(safe(() => orb?.dock?.(dockTarget(), 0)));
    return end('quiet', 0);
  }

  /**
   * The greeting's words one by one over `revealMs`, while `going()` holds,
   * from word `from` (1 is the first).
   */
  async function reveal(text, revealMs, going = () => true, from = 1) {
    const count = text.split(/\s+/).length;
    const step = revealMs / Math.max(1, count - from + 1);
    for (let shown = from; shown <= count; shown += 1) {
      if (over || !going()) return;
      safe(() => store?.setCaption?.(text, shown));
      if (shown < count && !(await wait(step))) return;
    }
  }

  /**
   * The greeting with sound; false when the clip did not play. JARVIS VOICE
   * turned off while it plays ends the voice only: the words go on to the
   * clip's end.
   */
  async function speak(clip) {
    if (!safe(voiceAllowed)) return false;
    const text =
      typeof clip.text === 'string' && clip.text ? clip.text : GREETING;
    const timed = Array.isArray(clip.words) && clip.words.length > 0;
    safe(() => store?.setPhase?.('greeting'));
    safe(() => store?.setMood?.('speaking'));
    safe(() => orb?.setMood?.('speaking'));
    safe(() => store?.setCaption?.(text, 0));
    ducked = true;
    safe(() => music()?.setDuck?.(JARVIS_LEVELS.duck, DUCK_IN_MS));
    let sounding = true;
    let cut = false;
    let shown = 0;
    if (!timed)
      reveal(text, times.silentHoldMs * SILENT_REVEAL_SHARE, () => sounding);
    const onSettings = (event) => {
      if (cut || over) return;
      if (event?.detail?.jarvis !== false && safe(voiceAllowed)) return;
      cut = true;
      safe(() => voice?.stop?.(SKIP_FADE_MS));
      safe(() => orb?.setLevel?.(null));
      unduck(DUCK_OUT_MS);
    };
    safe(() => win?.addEventListener?.(SETTINGS_EVENT, onSettings));
    const begun = now();
    const result = await until(
      safe(() =>
        voice?.play?.(clip, {
          onLevel: (level, bands) => {
            if (!over && !cut) safe(() => orb?.setLevel?.(level, bands));
          },
          onWord: (index) => {
            if (over || cut || !Number.isFinite(index)) return;
            shown = index + 1;
            safe(() => store?.setCaption?.(text, shown));
          },
          onEnd: () => {},
        }),
      ),
    );
    safe(() => win?.removeEventListener?.(SETTINGS_EVENT, onSettings));
    if (cut && !over && result?.played) {
      // The rest of the words, silently, to where the clip would have ended.
      const lastEnd = Number(clip.words?.at(-1)?.e) * 1000;
      const length =
        Number(result.durationMs) > 0
          ? Number(result.durationMs)
          : timed && lastEnd > 0
            ? lastEnd
            : times.silentHoldMs;
      const left = Math.max(0, begun + length - now());
      if (timed)
        reveal(text, left * SILENT_REVEAL_SHARE, () => true, shown + 1);
      await wait(left);
    }
    sounding = false;
    safe(() => orb?.setLevel?.(null));
    unduck(DUCK_OUT_MS);
    if (over) return true;
    if (!result?.played) return false;
    safe(() => store?.setCaption?.(text, Infinity));
    return true;
  }

  /** The greeting without sound: the words appear and stay silentHoldMs. */
  async function silent(text) {
    safe(() => store?.setPhase?.('greeting'));
    safe(() => store?.setMood?.('speaking'));
    safe(() => orb?.setMood?.('speaking'));
    const revealMs = times.silentHoldMs * SILENT_REVEAL_SHARE;
    const begun = now();
    await reveal(text, revealMs);
    if (over) return;
    const left = times.silentHoldMs - Math.max(0, now() - begun);
    await wait(left);
  }

  /** The clip, if it is a usable one; notes why not in the store. */
  function usableClip(clip) {
    if (
      clip &&
      clip.ok !== false &&
      typeof clip.audio === 'string' &&
      clip.audio
    )
      return clip;
    if (clip?.code === 'KEY_NOT_SET')
      safe(() => store?.setVoice?.('none', clip.note || ''));
    return null;
  }

  async function body() {
    safe(() => music()?.setBed?.(JARVIS_LEVELS.bed, BED_FADE_MS));
    if (skipAsked || quietReason({ document: doc, window: win })) {
      if (skipAsked) {
        safe(() => orb?.skip?.());
        settle(safe(() => orb?.dock?.(dockTarget(), 0)));
        return end('skipped', 0);
      }
      return quiet();
    }
    safe(() => store?.setPhase?.('intro'));
    let clip;
    let clipDone = false;
    const clipAsk = settle(safe(fetchClip)).then((value) => {
      clip = value;
      clipDone = true;
      return value;
    });
    safe(() => orb?.stage?.());
    const ready = await until(safe(() => orb?.ready?.()));
    if (over) return outcome;
    if (!ready?.ok) return quiet();

    safe(() => store?.setVeil?.(true, times.veilInMs));
    safe(() => orb?.play?.());
    if (!(await wait(times.speakAtMs))) return outcome;
    if (!clipDone) {
      await until(Promise.race([clipAsk, wait(CLIP_GRACE_MS)]));
      if (over) return outcome;
    }

    let spoke = false;
    const allowed = Boolean(safe(voiceAllowed));
    if (!allowed) safe(() => store?.setVoice?.('off', ''));
    const usable = allowed ? usableClip(clip) : null;
    if (usable) {
      const sound = await until(safe(() => voice?.canSound?.()));
      if (over) return outcome;
      if (sound === true) spoke = await speak(usable);
      else safe(() => store?.setVoice?.('locked', ''));
      if (over) return outcome;
    }
    if (!spoke) {
      const text =
        typeof clip?.text === 'string' && clip.text ? clip.text : GREETING;
      await silent(text);
      if (over) return outcome;
    }
    safe(() => store?.setMood?.('idle'));
    safe(() => orb?.setMood?.('idle'));
    if (!(await wait(times.afterSpeechMs))) return outcome;

    safe(() => store?.setPhase?.('settling'));
    safe(() => store?.setVeil?.(false, times.veilOutMs));
    await until(
      Promise.race([
        safe(() => orb?.dock?.(dockTarget(), times.settleMs)),
        wait(times.settleMs + DOCK_GRACE_MS),
      ]),
    );
    if (over) return outcome;
    return end('done', times.veilOutMs);
  }

  return {
    /** Plays the entrance once: 'done', 'skipped' or 'quiet'. Never rejects. */
    run() {
      if (running) return running;
      if (disposed) return Promise.resolve(outcome || 'skipped');
      started = true;
      running = body().then(
        (result) => result || outcome || end('done', 0),
        () => outcome || end('done', 0),
      );
      return running;
    },
    /** Ends the entrance at once: the voice fades, the orb is in its dock. */
    skip() {
      if (over) return;
      if (!started) {
        skipAsked = true;
        return;
      }
      safe(() => voice?.stop?.(SKIP_FADE_MS));
      unduck(SKIP_FADE_MS);
      safe(() => orb?.setLevel?.(null));
      safe(() => orb?.skip?.());
      safe(() => orb?.setMood?.('idle'));
      settle(safe(() => orb?.dock?.(dockTarget(), 0)));
      end('skipped', SKIP_FADE_MS);
    },
    /** Stops every timer; an entrance still running ends in "docked". */
    dispose() {
      if (disposed) return;
      disposed = true;
      if (started && !over) {
        safe(() => voice?.stop?.(0));
        unduck(0);
        safe(() => orb?.setLevel?.(null));
        end('skipped', 0);
      }
      over = true;
      stopWaits();
    },
    /** Where the entrance is: 'new', 'running' or its outcome. */
    state() {
      return outcome || (started ? 'running' : 'new');
    },
  };
}
