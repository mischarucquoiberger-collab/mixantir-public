/**
 * The store's face (SPEC 27.4.1): the owner's store shape (JARVIS/public/
 * shell/store.js) over the app's Pinia store "jarvis", so his conversation,
 * caption and presenter read and write the one store the app renders from.
 *
 * - The fields read live: phase, expanded, mood, caption, captionWords,
 *   voice, note, veil, veilMs.
 * - The setters pass through to the store's own actions.
 * - subscribe(fn) calls fn(face, change) once for each group that changed,
 *   with his change names: 'phase', 'expanded', 'mood', 'caption' (the
 *   caption or its word count), 'voice' (the voice or its note), 'veil'
 *   (the veil or its time). It answers the off function.
 */

/** His change names and the store fields each one covers. */
export const FACE_CHANGES = Object.freeze({
  phase: ['phase'],
  expanded: ['expanded'],
  mood: ['mood'],
  caption: ['caption', 'captionWords'],
  voice: ['voice', 'note'],
  veil: ['veil', 'veilMs'],
});
const FIELDS = Object.values(FACE_CHANGES).flat();
const SETTERS = [
  'setPhase',
  'setExpanded',
  'setMood',
  'setCaption',
  'setVoice',
  'setVeil',
];

/**
 * @param {object} store The Pinia store "jarvis" (src/ui/stores/jarvis.js).
 */
export function createStoreFace(store) {
  const face = {};
  for (const key of FIELDS)
    Object.defineProperty(face, key, {
      enumerable: true,
      get: () => store[key],
    });
  for (const name of SETTERS) face[name] = (...args) => store[name](...args);
  const read = () => Object.fromEntries(FIELDS.map((key) => [key, store[key]]));
  face.snapshot = read;
  face.subscribe = (fn) => {
    if (typeof fn !== 'function') return () => {};
    let last = read();
    let off = false;
    const stop = store.$subscribe(
      () => {
        if (off) return;
        const now = read();
        const changed = Object.entries(FACE_CHANGES)
          .filter(([, keys]) => keys.some((key) => now[key] !== last[key]))
          .map(([name]) => name);
        last = now;
        for (const name of changed) {
          try {
            fn(face, name);
          } catch (error) {
            // A subscriber's fault must not stop the others or the store.
            queueMicrotask(() => {
              throw error;
            });
          }
        }
      },
      { detached: true, flush: 'sync' },
    );
    return () => {
      if (off) return;
      off = true;
      stop();
    };
  };
  return face;
}
