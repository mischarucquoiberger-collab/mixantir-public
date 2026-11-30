import { defineStore } from 'pinia';
import { msg } from '../../i18n/index.js';
import { JARVIS_TIMES } from '../../jarvis/timeline.js';

/**
 * Jarvis as the page shows him (SPEC 24.5 and 27.4). The entrance (src/jarvis/
 * entrance.js) writes the phase, the mood, the caption and the veil; the
 * dock (JarvisDock.vue) writes where its button is in the dock and where
 * the talk's orb goes, and whether this layout has the dock; the owner's
 * conversation (mounted by src/jarvis/talk/mount.js through the store's face)
 * writes `expanded`. The stage (JarvisStage.vue) and the dock render from
 * here, and the page's start (src/jarvis/start.js) moves the orb from here.
 *
 * - phase: 'off' (Jarvis is not on this page) | 'waiting' (before the mark)
 *   | 'intro' | 'greeting' | 'settling' | 'docked'.
 * - expanded: the talk is open (only while docked): his one flag for
 *   "summoned".
 * - mood: what the orb shows: 'idle' | 'listening' | 'thinking' | 'speaking'.
 * - voice: what speaks: 'unknown' | 'elevenlabs' | 'openai' | 'none' (no
 *   key) | 'locked' (no sound allowed yet) | 'off' (JARVIS VOICE off).
 * - talk: the owner's talk in place of the bar: 'none' (not on this page:
 *   the phone shell, Jarvis off) | 'pending' (on its way: the bar is gone
 *   already) | 'mounted' | 'failed' (mounting it threw: the old bar).
 */

/** The new words of SPEC 24.6, as the catalogs hold them. */
export const JARVIS_WORDS = Object.freeze({
  voiceOn: msg('JARVIS VOICE ON'),
  voiceOff: msg('JARVIS VOICE OFF'),
  ask: msg('Ask Jarvis'),
  keyNotSet: msg('VOICE KEY NOT SET'),
});

const PHASES = ['off', 'waiting', 'intro', 'greeting', 'settling', 'docked'];
const MOODS = ['idle', 'listening', 'thinking', 'speaking'];
const VOICES = ['unknown', 'elevenlabs', 'openai', 'none', 'locked', 'off'];
const TALKS = ['none', 'pending', 'mounted', 'failed'];

const validRect = (rect) =>
  rect && [rect.x, rect.y, rect.size].every(Number.isFinite) && rect.size > 0
    ? { x: rect.x, y: rect.y, size: rect.size }
    : null;
const sameRect = (a, b) =>
  a &&
  b &&
  Math.abs(a.x - b.x) < 0.5 &&
  Math.abs(a.y - b.y) < 0.5 &&
  a.size === b.size;

/**
 * Where the orb sits in the dock: the centre and width of `element`'s box,
 * or null when it has none.
 * @returns {{x: number, y: number, size: number} | null}
 */
export function dockTargetOf(element) {
  const box = element?.getBoundingClientRect?.();
  if (!box || !(box.width > 0) || !(box.height > 0)) return null;
  return {
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
    size: Math.round(Math.min(box.width, box.height)),
  };
}

/** The bottom centre of the window, for a page without the dock. */
export function fallbackDockTarget(win = globalThis.window) {
  const width = Number(win?.innerWidth) || 1280;
  const height = Number(win?.innerHeight) || 800;
  return { x: width / 2, y: Math.max(40, height - 104), size: 80 };
}

export const useJarvisStore = defineStore('jarvis', {
  state: () => ({
    phase: 'off',
    expanded: false,
    mood: 'idle',
    caption: '',
    captionWords: 0,
    voice: 'unknown',
    note: '',
    // The stage's veil: shown or not, and over how long it fades.
    veil: false,
    veilMs: JARVIS_TIMES.veilInMs,
    // The dock button's box as the orb takes it ({x, y, size}), or null,
    // and how long the orb takes to move there from where it was.
    dockRect: null,
    dockMs: 0,
    // Where the orb goes while the talk is open ({x, y, size}), or null.
    talkRect: null,
    // Whether this layout has the dock (the desktop dock layout).
    barPresent: false,
    // The owner's talk in place of the bar (see above).
    talk: 'none',
  }),
  getters: {
    /** Jarvis is on this page (from page start until the server says no). */
    on: (state) => state.phase !== 'off',
    /**
     * The dock button is shown: the entrance is over and this layout has
     * the dock. While false, the orb is hidden.
     */
    dockVisible: (state) => state.phase === 'docked' && state.barPresent,
    /** The old bar is not mounted: Jarvis is on and his talk takes its place. */
    barGone: (state) =>
      state.phase !== 'off' && ['pending', 'mounted'].includes(state.talk),
  },
  actions: {
    setPhase(phase) {
      if (!PHASES.includes(phase) || this.phase === phase) return;
      this.phase = phase;
      // A key typed during the entrance opens the talk as the entrance
      // ends: only a page without Jarvis, or one before his mark, closes it.
      if (phase === 'off' || phase === 'waiting') this.expanded = false;
    },
    /** The talk open or closed (his conversation's setExpanded). */
    setExpanded(on) {
      const next = Boolean(on) && this.phase !== 'off';
      if (this.expanded !== next) this.expanded = next;
    },
    setMood(mood) {
      if (!MOODS.includes(mood) || this.mood === mood) return;
      this.mood = mood;
    },
    setCaption(text, words) {
      const caption = typeof text === 'string' ? text : '';
      const count = caption ? caption.split(/\s+/).length : 0;
      const shown = Number.isFinite(words) ? Math.floor(words) : count;
      const captionWords = Math.max(0, Math.min(count, shown));
      if (caption === this.caption && captionWords === this.captionWords)
        return;
      this.$patch({ caption, captionWords });
    },
    setVoice(kind, note = '') {
      if (!VOICES.includes(kind)) return;
      const text = typeof note === 'string' ? note : '';
      if (this.voice === kind && this.note === text) return;
      this.$patch({ voice: kind, note: text });
    },
    setVeil(on, ms = JARVIS_TIMES.veilInMs) {
      this.$patch({ veilMs: Math.max(0, Number(ms) || 0), veil: Boolean(on) });
    },
    setDockRect(rect, ms = 0) {
      const next = validRect(rect);
      const last = this.dockRect;
      if (next && last && sameRect(next, last)) return;
      if (!next && !last) return;
      this.dockMs = Math.max(0, Number(ms) || 0);
      this.dockRect = next;
    },
    setTalkRect(rect) {
      const next = validRect(rect);
      const last = this.talkRect;
      if (next && last && sameRect(next, last)) return;
      if (!next && !last) return;
      this.talkRect = next;
    },
    setBarPresent(present) {
      this.barPresent = Boolean(present);
    },
    setTalk(talk) {
      if (TALKS.includes(talk)) this.talk = talk;
    },
  },
});
