/**
 * Jarvis's entrance on one clock (SPEC 24.2 and 24.5). T0 is the moment the
 * app is shown; every time below is in milliseconds.
 *
 * - markMs after T0: the music takes its bed, the veil darkens the app over
 *   veilInMs and the orb plays its own entrance (introMs long; it ignites at
 *   popMs).
 * - speakAtMs after the mark: the greeting is spoken, or, without sound, its
 *   words appear one by one and stay silentHoldMs.
 * - afterSpeechMs after the last word: the orb flies to its dock over
 *   settleMs while the veil goes over veilOutMs.
 *
 * The talk's own fold is not timed here: his conversation folds it six
 * seconds after the last word (CLOSE_AFTER_MS in his conversation module).
 */
export const JARVIS_TIMES = Object.freeze({
  markMs: 3000,
  introMs: 5000,
  popMs: 4300,
  speakAtMs: 4900,
  afterSpeechMs: 450,
  settleMs: 900,
  silentHoldMs: 4200,
  veilInMs: 500,
  veilOutMs: 700,
});

/**
 * The veil's darkness, the music's bed (of its full level) and the dip
 * while Jarvis speaks (of the bed).
 */
export const JARVIS_LEVELS = Object.freeze({
  veil: 0.72,
  bed: 0.25,
  duck: 0.5,
});

/** The owner's sentence, spoken and shown in English as he wrote it. */
export const GREETING =
  "Hi, I'm Jarvis, your personal assistant. You can ask me anything.";
