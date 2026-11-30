/**
 * Starts the app's music in the app's page (src/main.js): src/audio/ambience.js
 * with the voice session's state from its store (a voice session that is
 * not at rest gives the music cause to wait).
 * startMusic(options): `{ window, jarvis: { on, markMs, bed } }` (SPEC 24.3
 * point 5; without `jarvis`, or with `on` false, the music is as before).
 * A window alone is taken as `{ window }`. getAmbience() gives the music's
 * handle (setBed, setDuck, state: src/audio/ambience.js), or null before
 * the start or when the app runs without its music.
 *
 * `jarvis.decided` (a promise of whether Jarvis is on for this page: the
 * server's status, src/jarvis/start.js) makes the music wait for that word,
 * at most DECIDE_WAIT_MS, so that Jarvis turned off by the server leaves
 * the music exactly as before: true takes the Jarvis rules, false or no
 * word in time the old ones. A press while it waits is passed on (unlock)
 * once it starts. A true that comes after the wait has let the music go
 * under the old rules gives it Jarvis's bed at once (at once while it does
 * not sound yet, else over LATE_BED_MS), so it never sounds above the bed;
 * nothing else of it is started or timed again.
 */
import { applicationPinia } from '../ui/vueRuntime.js';
import { useVoiceStore } from '../ui/stores/voice.js';
import { JARVIS_MUSIC, startAmbience } from './ambience.js';

const RESTING = new Set(['idle', 'error']);
/** The longest the music waits for the server's word on Jarvis. */
export const DECIDE_WAIT_MS = 2500;
/** The bed's ramp for a word that came late while the music sounds. */
export const LATE_BED_MS = 300;
const PRESSES = ['pointerdown', 'keydown'];

let ambience = null;

/** The music's handle, or null. */
export function getAmbience() {
  return ambience;
}

/** `startMusic(window)` as before, or `startMusic({ window, jarvis })`. */
function optionsOf(input) {
  if (input && typeof input === 'object' && 'document' in input)
    return { window: input };
  return input && typeof input === 'object' ? input : {};
}

/**
 * @param {object|Window} [input]
 * @param {Window} [input.window]
 * @param {{ on: boolean, markMs?: number, bed?: number,
 *   decided?: Promise<boolean> }} [input.jarvis]
 * @param {Function} [input.startImpl] for tests
 * @param {number} [input.decideWaitMs] for tests
 */
export function startMusic(input = {}) {
  const {
    window = globalThis,
    jarvis = null,
    startImpl = startAmbience,
    decideWaitMs = DECIDE_WAIT_MS,
  } = optionsOf(input);
  const begin = (rules) => {
    try {
      const store = useVoiceStore(applicationPinia());
      ambience =
        startImpl({
          window,
          jarvis: rules,
          voiceLive: () => {
            const status = store.view?.root?.status;
            return typeof status === 'string' && !RESTING.has(status);
          },
        }) ?? null;
      return ambience;
    } catch {
      // The app runs without its music.
      ambience = null;
      return null;
    }
  };
  const decided = jarvis?.on === true ? jarvis.decided : undefined;
  if (typeof decided?.then !== 'function') return begin(jarvis);

  // Wait for the server's word on Jarvis.
  const { decided: _word, ...rules } = jarvis;
  let pressed = false;
  let started = false;
  // The music the old rules started (no word yet, or false): a late true
  // gives it the bed.
  let oldRules = null;
  let timer = null;
  const onPress = () => (pressed = true);
  const listen = (on) => {
    for (const name of PRESSES) {
      try {
        if (on)
          window.addEventListener?.(name, onPress, {
            capture: true,
            passive: true,
          });
        else window.removeEventListener?.(name, onPress, { capture: true });
      } catch {
        // No events here.
      }
    }
  };
  const go = (on) => {
    if (started) {
      if (on && oldRules) {
        const music = oldRules;
        oldRules = null;
        try {
          music.setBed?.(
            Number.isFinite(rules.bed) ? rules.bed : JARVIS_MUSIC.bed,
            music.sounded ? LATE_BED_MS : 0,
          );
        } catch {
          // Its business.
        }
      }
      return;
    }
    started = true;
    try {
      window.clearTimeout?.(timer);
    } catch {
      // No timers here.
    }
    listen(false);
    const music = begin(on ? rules : null);
    if (!on) oldRules = music;
    if (pressed) {
      try {
        music?.unlock?.();
      } catch {
        // Its business.
      }
    }
  };
  listen(true);
  try {
    timer = window.setTimeout?.(() => go(false), decideWaitMs) ?? null;
  } catch {
    timer = null;
  }
  Promise.resolve(decided).then(
    (on) => go(on === true),
    () => go(false),
  );
  return null;
}
