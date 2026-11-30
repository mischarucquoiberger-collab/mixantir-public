// The presenter: JARVIS's voice and the timing of his words.
// present(text) speaks an answer by the best path there is and tells, through
// onProgress(chars), how much of the ORIGINAL text may be shown so far:
// - server: Mixantir's speaker (1:1 speaker.js) asks /api/jarvis/speak for the
//   first sentence and the rest, the one voice player plays them, and each
//   word is shown as the player hears it start;
// - browser: the browser's own voice, one utterance per sentence, words from
//   its boundary events or at a reading pace;
// - silent: about 3 words a second, the orb speaking with one pulse a word.
// Progress moves by the typesetter's pieces (a word; in a run written without
// spaces, its words as the browser's word segmenter finds them: typeset.piecesOf),
// so it always lands where the page can show it. Timings that are not one per
// word (one a character, one a sentence) are shared out over the pieces by their
// letters: a piece shows when its first letter is said.
// A path that fails or is late in the middle hands the words not yet heard to
// the next path; nothing is spoken twice. Nothing here touches the interface.

import { createVoicePlayer } from "../mixantir/src/jarvis/voicePlayer.js";
import { createSpeaker, limitSpeech, speakableText, splitFirstSentence } from "../mixantir/src/jarvis/speaker.js";
import { SETTINGS_EVENT as SOUND_SETTINGS_EVENT, readSoundSettings } from "../mixantir/src/audio/soundSettings.js";
import { createBrowserVoice } from "../js/voice.js";
import * as typeset from "../js/typeset.js";

/** Silent path: words a second. */
export const SILENT_WPS = 3;
/** Silent path: characters a second, for runs written without spaces. */
export const SILENT_CPS = 9;
/** What is longer than what was spoken appears after the voice at this many words a second. */
export const TAIL_WPS = 6;
/** Browser voice without boundary events: words a second while an utterance sounds. */
export const READING_WPS = 2.8;
/** Characters a second for runs without spaces when the voice gives no duration of its own. */
export const READING_CPS = 9;
/** The voice fades this long on stop(). */
export const STOP_FADE_MS = 150;
/** The first clip must start to sound within this long of present(), or the next path speaks. */
export const FIRST_CLIP_MS = 7000;
/** A later clip that is not there when the one before ends is waited for this long at most. */
export const NEXT_CLIP_MS = 4000;
/** The one voice switch is the app's (soundSettings.js): its change is told by this window event. */
export const SETTINGS_EVENT = SOUND_SETTINGS_EVENT;
/** Window events on which he falls silent at once. */
export const HALT_EVENTS = Object.freeze(["mixantir:jarvis-hold-start", "mixantir:voice-start"]);
const SPEAK_PATH = "/api/jarvis/speak";
// Store voices for which the server's voice is tried first ('unknown': the status has not answered yet;
// a server without a key answers KEY_NOT_SET and the words go on by the next path).
const SERVER_VOICES = new Set(["elevenlabs", "openai", "unknown", undefined, null, ""]);
const SENTENCE_END = /(?:[.!?…]+["'”’)\]]*|[。！？]+)$/u;
const MAX_ALIGN_CELLS = 3_000_000;
// Scripts written without spaces between words (Chinese, Japanese, Korean, Thai) and their punctuation.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}　-〿＀-￯]/u;

const safe = (fn) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

function graphemes(token) {
  const Segmenter = globalThis.Intl?.Segmenter;
  if (typeof Segmenter === "function") return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(token)].map((g) => g.segment);
  return Array.from(token);
}

/**
 * The pieces a token (a run of non-white space) is shown in: the typesetter's own `piecesOf`
 * (public/js/typeset.js) when it exports one, else the same rule here: a token with a script
 * written without spaces is cut into its characters, any other token is one piece.
 * @param {string} token
 * @returns {string[]}
 */
export function piecesOfToken(token) {
  const shared = typeset.piecesOf;
  if (typeof shared === "function") {
    const pieces = safe(() => shared(token));
    if (Array.isArray(pieces) && pieces.length && pieces.join("") === token) return pieces;
  }
  return UNSPACED.test(token) ? graphemes(token) : [token];
}

/** A piece's weight in time: its letters and digits (at least one). */
export function lettersOf(text) {
  return Math.max(1, (String(text ?? "").match(/[\p{L}\p{N}]/gu) ?? []).length);
}

/**
 * The words of `text` as character spans: maximal runs of non-white space.
 * @param {string} text
 * @returns {{ start: number, end: number }[]}
 */
export function wordSpans(text) {
  const spans = [];
  for (const match of String(text ?? "").matchAll(/\S+/gu)) spans.push({ start: match.index, end: match.index + match[0].length });
  return spans;
}

/**
 * The pieces of `text` as character spans, in order: each word's pieces (piecesOfToken).
 * `split` is true for a piece cut out of a longer token (a word of a run without spaces), `word` is the index of its token.
 * @param {string} text
 * @returns {{ start: number, end: number, split: boolean, word: number }[]}
 */
export function pieceSpans(text) {
  const source = String(text ?? "");
  const spans = [];
  wordSpans(source).forEach((word, index) => {
    const pieces = piecesOfToken(source.slice(word.start, word.end));
    let at = word.start;
    for (const piece of pieces) {
      spans.push({ start: at, end: at + piece.length, split: pieces.length > 1, word: index });
      at += piece.length;
    }
  });
  return spans;
}

/** A word as compared between spoken and written: letters and digits, lower case, no link target or address. */
function keyOf(word) {
  return word
    .replace(/\]\(.*$/u, "")
    .replace(/(?:https?:\/\/|www\.)\S*/giu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The longest common run of equal keys, as [spokenIndex, writtenIndex] pairs in order. */
function align(spokenKeys, writtenKeys) {
  const m = spokenKeys.length;
  const n = Math.min(writtenKeys.length, Math.floor(MAX_ALIGN_CELLS / (m + 1)));
  const width = n + 1;
  const table = new Uint16Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const at = i * width + j;
      table[at] =
        spokenKeys[i] && spokenKeys[i] === writtenKeys[j]
          ? table[at + width + 1] + 1
          : Math.max(table[at + width], table[at + 1]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (spokenKeys[i] && spokenKeys[i] === writtenKeys[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** The end in `written` (character offset) of each span of `said`; see mapSpokenWords. */
function mapSpans(said, written, spokenText, writtenText) {
  const m = said.length;
  const n = written.length;
  if (!m) return [];
  if (!n) return new Array(m).fill(0);
  if (m === n) return written.map((span) => span.end);
  const pairs = align(
    said.map((s) => keyOf(spokenText.slice(s.start, s.end))),
    written.map((s) => keyOf(writtenText.slice(s.start, s.end))),
  );
  const index = new Array(m);
  if (!pairs.length) {
    for (let i = 0; i < m; i++) index[i] = Math.round(((i + 1) * n) / m) - 1;
  } else {
    for (const [i, j] of pairs) index[i] = j;
    const [lastI, lastJ] = pairs[pairs.length - 1];
    // Past the last shared word: on at the pace of the words matched so far.
    const rate = (lastJ + 1) / (lastI + 1);
    const tailEnd = Math.min(n, Math.round(lastJ + (m - lastI) * rate));
    let prev = [-1, -1];
    let next = 0;
    for (let i = 0; i < m; i++) {
      if (index[i] !== undefined) {
        prev = [i, index[i]];
        continue;
      }
      while (next < pairs.length && pairs[next][0] < i) next++;
      const [q, b] = next < pairs.length ? pairs[next] : [m, tailEnd];
      const [p, a] = prev;
      const at = a + ((i - p) * (b - a)) / (q - p);
      // Strictly before the next shared word (or the tail's end), never before the last one.
      index[i] = Math.min(Math.max(Math.floor(at), a, 0), Math.max(b - 1, a, 0));
    }
  }
  const ends = new Array(m);
  let floor = 0;
  for (let i = 0; i < m; i++) {
    const j = Math.min(n - 1, Math.max(0, index[i]));
    floor = Math.max(floor, written[j].end);
    ends[i] = floor;
  }
  return ends;
}

/**
 * Where each spoken word ends in the original text: `ends[k]` is the character offset up to which
 * the original may be shown once spoken word k is heard. Equal word counts map one to one; otherwise
 * the words both sides share are matched in order (markdown marks, link targets and addresses aside)
 * and the words between them in proportion. The offsets never go backwards, always fall at the end
 * of a word of the original, and never pass its end.
 * @param {string} spoken the words as spoken (speakable, perhaps cut)
 * @param {string} text the original text
 * @returns {number[]}
 */
export function mapSpokenWords(spoken, text) {
  return mapSpans(wordSpans(spoken), wordSpans(text), String(spoken ?? ""), String(text ?? ""));
}

/**
 * mapSpokenWords by pieces (pieceSpans) on both sides: for a text with spaces and no script written
 * without them it is mapSpokenWords; a run without spaces maps character by character. Every offset
 * falls at the end of a piece of the original.
 * @param {string} spoken
 * @param {string} text
 * @returns {number[]}
 */
export function mapSpokenPieces(spoken, text) {
  return mapSpans(pieceSpans(spoken), pieceSpans(text), String(spoken ?? ""), String(text ?? ""));
}

/** The clip's timings as the player orders them (by start), in seconds. */
function timingsOf(clip) {
  const given = Array.isArray(clip?.words)
    ? clip.words.filter((w) => w && Number.isFinite(w.s) && Number.isFinite(w.e ?? w.s))
    : [];
  if (!given.length) return [];
  // The player reads timings that only fit milliseconds as milliseconds; no clip is this long in seconds.
  const scale = Math.max(...given.map((w) => w.e ?? w.s)) > 200 ? 1 / 1000 : 1;
  return given
    .map((w) => ({ w: String(w.w ?? ""), s: w.s * scale, e: (w.e ?? w.s) * scale }))
    .sort((a, b) => a.s - b.s);
}

/**
 * The presenter.
 * @param {object} options
 * @param {Window} options.window the page's window (Web Audio, speechSynthesis, events, timers)
 * @param {typeof fetch} options.fetch
 * @param {object} options.orb the orb (setMood, setLevel, pulse)
 * @param {object} options.store the shell's store (voice, note, setMood, setVoice)
 * @param {() => { jarvis: boolean }} [options.settings] the voice switch, read again for every answer (default: readSoundSettings(window))
 * @param {string} [options.apiBase] prefix of every route address (default "")
 * @param {{ now: Function, setTimeout: Function, clearTimeout: Function }} [options.clock]
 * @param {object} [options.voice] a voice player to use instead of making one (a host that owns one; tests)
 * @param {string} [options.settingsEvent] SETTINGS_EVENT
 * @param {object|(() => object)|null} [options.ambience] the music's handle with setDuck (or a function
 *   answering it), handed to the speaker: it dips once for an answer and comes back in every outcome
 * @param {number} [options.duck] the dip's level, handed to the speaker (its own default when not given)
 * @param {boolean} [options.browserVoice] false: no browser voice at all (a host whose one voice is the
 *   server's): every path after the server's is the silent pace, and speechSynthesis is never read
 * @returns {{
 *   voice: object,
 *   canSound(): Promise<boolean>,
 *   present(text: string, options?: { onProgress?: (chars: number) => void }):
 *     Promise<{ spoken: boolean, via: "server" | "browser" | "silent", reason: string }>,
 *   stop(): void,
 *   speaking(): boolean,
 *   dispose(): void,
 * }}
 * `via` is the path that showed the last words; `reason` is "done", "stopped", "replaced", "disposed",
 * "empty", "switch-off", "locked", "unsupported", "unspeakable", "first-clip-late" (no sound within
 * FIRST_CLIP_MS), "next-clip-late" (a later clip not there NEXT_CLIP_MS after the one before ended), or
 * the code of the failure that made the words go on by the next path. `speaking()` is true while an
 * answer is being presented.
 */
export function createPresenter({
  window: win = globalThis.window,
  fetch: fetchImpl = win?.fetch ? (...args) => win.fetch(...args) : undefined,
  orb,
  store,
  settings,
  apiBase = "",
  clock,
  voice: givenVoice,
  settingsEvent = SETTINGS_EVENT,
  browserVoice = true,
  ambience = null,
  duck,
} = {}) {
  const time = clock ?? {
    now: () => win?.performance?.now?.() ?? Date.now(),
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  };
  const voice = givenVoice ?? createVoicePlayer({ window: win });
  // Without the browser voice nothing of it is made: speechSynthesis is never read.
  const browser =
    browserVoice === false
      ? { supported: () => false, speak: async () => ({ ok: false, reason: "unsupported" }), cancel() {} }
      : createBrowserVoice({ window: win, clock: time });
  let active = null;
  let disposed = false;
  let seq = 0;

  let lastMood = null;
  const mood = (name) => {
    if (name === lastMood) return;
    lastMood = name;
    safe(() => store?.setMood?.(name));
    safe(() => orb?.setMood?.(name));
  };
  const level = (value) => safe(() => orb?.setLevel?.(value));
  const pulse = (strength) => safe(() => orb?.pulse?.(strength));
  const readSwitch = typeof settings === "function" ? settings : () => readSoundSettings(win);
  const switchOn = () => {
    const value = safe(readSwitch);
    return value?.jarvis !== false;
  };

  // The speaker's moods pass, except 'idle': the presenter ends every answer itself, so a
  // fall-back in the middle never flickers the orb to rest.
  // The speaker calls the store and the orb in turn; mood() tells both at the first call.
  const gated = (target) =>
    target
      ? new Proxy(target, {
          get(t, key) {
            if (key === "setMood") return (name) => { if (name !== "idle") mood(name); };
            const value = Reflect.get(t, key, t);
            return typeof value === "function" ? value.bind(t) : value;
          },
        })
      : target;
  const speakerStore = gated(store);
  const speakerOrb = gated(orb);

  // Which piece of the answer a clip is: by the text asked, or the text the server answered with.
  const speakFetch = async (url, options) => {
    const run = active;
    let asked = null;
    try { asked = JSON.parse(options?.body ?? "null")?.text ?? null; } catch { asked = null; }
    const response = await fetchImpl(url, options);
    if (!run || typeof asked !== "string" || typeof response?.json !== "function") return response;
    const piece = run.pieces.indexOf(asked);
    if (piece < 0) return response;
    run.pieceOf.set(asked, piece);
    const json = response.json.bind(response);
    return new Proxy(response, {
      get(t, key) {
        if (key === "json")
          return async () => {
            const data = await json();
            if (typeof data?.text === "string") run.pieceOf.set(data.text, piece);
            return data;
          };
        const value = Reflect.get(t, key, t);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });
  };

  // The player as the speaker sees it: the same, every hook passed on, with its words heard here too.
  const speakerVoice = {
    canSound: (...args) => voice.canSound(...args),
    stop: (...args) => voice.stop(...args),
    speaking: () => voice.speaking?.(),
    state: () => voice.state?.(),
    play(clip, hooks = {}) {
      const run = active;
      const mine = () => run && active === run && !run.done && !run.silenced && run.path === "server";
      if (run) {
        run.plays++;
        run.pending++;
        safe(() => time.clearTimeout(run.nextTimer));
      }
      const order = run ? run.plays - 1 : 0;
      const answer = voice.play(clip, {
        ...hooks,
        onStart(...args) {
          if (run) run.sounding = true;
          safe(() => hooks.onStart?.(...args));
        },
        onLevel(...args) {
          if (run && args[0] > 0) run.sounding = true;
          safe(() => hooks.onLevel?.(...args));
        },
        onWord(index) {
          safe(() => hooks.onWord?.(index));
          if (mine()) {
            run.sounding = true;
            heardClipWord(run, clip, order, index);
          }
        },
      });
      if (run)
        Promise.resolve(answer).then(
          () => clipEnded(run),
          () => clipEnded(run),
        );
      return answer;
    },
  };

  const speaker = createSpeaker({
    window: win,
    fetch: speakFetch,
    voice: speakerVoice,
    orb: () => speakerOrb,
    ambience,
    ...(duck === undefined ? {} : { duck }),
    store: speakerStore,
    settings: () => ({ jarvis: switchOn() }),
    endpoint: apiBase + SPEAK_PATH,
    clock: time,
  });

  /** The spoken pieces a clip's timing entry `index` covers: [from, to). */
  function entryRange(run, clip, piece, index) {
    const clipRange = run.clipPieces[piece];
    if (!clipRange) return null;
    const [start, end] = clipRange;
    const count = end - start;
    if (count <= 0) return null;
    const timings = timingsOf(clip);
    const words = run.clipWords[piece];
    if (!timings.length || timings.length === words.length) {
      // One entry a word (or the player's own estimate, a word each).
      const word = words[Math.min(index, words.length - 1)];
      return word ? [word[0], word[1], timings[index] ?? null] : null;
    }
    // Entries that are not the words (one a character, one a sentence): shared out by their letters
    // (by their count when they have none). Entry i covers a share of the clip's letters; the pieces
    // whose first letter falls in that share are said under it.
    const sizes = timings.map((t) => (t.w.match(/[\p{L}\p{N}]/gu) ?? []).length);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const upTo = (k) =>
      total > 0 ? sizes.slice(0, k).reduce((sum, size) => sum + size, 0) / total : k / timings.length;
    const weights = [];
    for (let k = start; k < end; k++) weights.push(pieceLetters(run, k));
    const letters = weights.reduce((sum, w) => sum + w, 0);
    const startsBefore = (share) => {
      // How many of the clip's pieces start before `share` of its letters.
      const limit = share * letters - 1e-9;
      let at = 0;
      let n = 0;
      for (const w of weights) {
        if (at >= limit) break;
        n += 1;
        at += w;
      }
      return n;
    };
    const i = Math.min(index, timings.length - 1);
    const from = start + startsBefore(upTo(i));
    const to = i === timings.length - 1 ? end : start + startsBefore(upTo(i + 1));
    return [from, Math.max(from, to), timings[i]];
  }

  /** Spoken piece k's letters (its weight in time). */
  function pieceLetters(run, k) {
    const p = run.spokenPieces[k];
    return p ? lettersOf(run.spoken.slice(p.start, p.end)) : 1;
  }

  function heardClipWord(run, clip, order, index) {
    const piece = run.pieceOf.get(clip?.text) ?? (run.pieces.indexOf(clip?.text) >= 0 ? run.pieces.indexOf(clip.text) : order);
    const range = entryRange(run, clip, piece, index);
    run.spokenAny = true;
    if (!range) return;
    const [from, to, timing] = range;
    const ms = timing ? Math.max(0, (timing.e - timing.s) * 1000) : null;
    claim(run, from, to, ms);
  }

  function reveal(run, chars) {
    if (run.done) return;
    const to = Math.min(run.text.length, chars);
    if (to <= run.shown) return;
    run.shown = to;
    run.reported = true;
    safe(() => run.onProgress?.(to));
  }

  function revealSpoken(run, k) {
    if (k < 0 || k >= run.ends.length) return;
    run.heard = Math.max(run.heard, k + 1);
    reveal(run, run.ends[k]);
  }

  const later = (run, fn, ms) => {
    const id = time.setTimeout(() => {
      run.timers.delete(id);
      if (!run.done) fn();
    }, ms);
    run.timers.add(id);
    return id;
  };

  /** Shows at once what the spoken piece spread under way still holds back. */
  function flush(run) {
    const spread = run.spread;
    if (!spread) return;
    run.spread = null;
    for (const id of spread.ids) {
      safe(() => time.clearTimeout(id));
      run.timers.delete(id);
    }
    revealSpoken(run, spread.to - 1);
  }

  /**
   * Spoken pieces [from, to) are being said now: the first is shown at once, the rest over `ms` by
   * their letters (null: at the reading pace of characters), each as its first letter is said.
   * Whatever an earlier spread held back is shown first.
   */
  function claim(run, from, to, ms) {
    flush(run);
    if (to <= from) return;
    run.claimed = Math.max(run.claimed, to);
    revealSpoken(run, from);
    const count = to - from;
    if (count === 1) return;
    const weights = [];
    for (let k = from; k < to; k++) weights.push(pieceLetters(run, k));
    const letters = weights.reduce((sum, w) => sum + w, 0);
    const msPerLetter = ms === null || !(ms > 0) ? 1000 / READING_CPS : ms / letters;
    const spread = { to, ids: [] };
    run.spread = spread;
    let before = 0;
    for (let q = 1; q < count; q++) {
      const k = from + q;
      before += weights[q - 1];
      spread.ids.push(
        later(run, () => {
          revealSpoken(run, k);
          if (k === to - 1 && run.spread === spread) run.spread = null;
        }, msPerLetter * before),
      );
    }
  }

  function finish(run, reason, { quiet = false } = {}) {
    if (run.done) return;
    if (quiet) {
      if (run.path === "server") safe(() => speaker.stop());
      if (run.path === "browser") safe(() => browser.cancel());
    }
    for (const id of run.timers) safe(() => time.clearTimeout(id));
    run.timers.clear();
    run.spread = null;
    if (run.shown < run.text.length || !run.reported) {
      run.shown = run.text.length;
      run.reported = true;
      safe(() => run.onProgress?.(run.text.length));
    }
    run.done = true;
    if (active === run) active = null;
    level(null);
    mood("idle");
    run.resolve({ spoken: run.spokenAny, via: run.via, reason });
  }

  /**
   * The original pieces not shown yet, the orb pulsing at each word: a whole word every `wordMs`,
   * a piece of a run without spaces `charMs` for each of its letters; then the end.
   */
  function paceRest(run, wordMs, charMs, reason) {
    flush(run);
    const spans = run.spans.filter((span) => span.end > run.shown);
    let i = 0;
    const step = () => {
      if (i >= spans.length) return finish(run, reason);
      const span = spans[i];
      reveal(run, span.end);
      if (!span.split || i === 0 || spans[i - 1].word !== span.word || i % 3 === 0) pulse(0.55 + 0.3 * Math.random());
      i++;
      if (i >= spans.length) return finish(run, reason);
      later(run, step, spans[i].split ? charMs * lettersOf(run.text.slice(spans[i].start, spans[i].end)) : wordMs);
    };
    step();
  }

  function silent(run, reason) {
    run.path = "silent";
    run.via = "silent";
    level(null);
    mood("speaking");
    paceRest(run, 1000 / SILENT_WPS, 1000 / SILENT_CPS, reason);
  }

  /** After the voice: what was not spoken, at the tail's pace. */
  function tail(run, reason) {
    flush(run);
    if (run.shown >= run.text.length) return finish(run, reason);
    level(null);
    mood("speaking");
    paceRest(run, 1000 / TAIL_WPS, 1000 / (TAIL_WPS * (SILENT_CPS / SILENT_WPS)), reason);
  }

  /** The words not heard yet go on by the next path: the browser's voice, else silently. */
  function handOn(run, from, code) {
    flush(run);
    if (switchOn() && browser.supported() && !["switch-off", "voice-off", "voice-locked"].includes(code))
      return browserFrom(run, from, code);
    return silent(run, code);
  }

  /** The server's voice is given up (late): its requests dropped, a late clip never played. */
  function leaveServer(run, code) {
    if (run.done || active !== run || run.path !== "server" || run.silenced) return;
    run.path = "handing-on";
    safe(() => time.clearTimeout(run.nextTimer));
    safe(() => speaker.stop());
    handOn(run, run.claimed, code);
  }

  /** A clip has ended: a later clip that is not playing NEXT_CLIP_MS from now is given up. */
  function clipEnded(run) {
    run.pending = Math.max(0, run.pending - 1);
    if (run.done || active !== run || run.path !== "server") return;
    if (run.pending > 0 || run.plays >= run.pieces.length) return;
    safe(() => time.clearTimeout(run.nextTimer));
    run.nextTimer = later(run, () => {
      if (run.pending === 0 && run.plays < run.pieces.length) leaveServer(run, run.sounding ? "next-clip-late" : "first-clip-late");
    }, NEXT_CLIP_MS);
  }

  /** The browser's voice from spoken piece `from` on, one utterance per sentence. */
  async function browserFrom(run, from, reason) {
    run.path = "browser";
    run.via = "browser";
    level(null);
    if (!run.spokenAny) mood("thinking");
    const tokens = run.spokenPieces;
    const spoken = run.spoken;
    const isEnd = (k) => SENTENCE_END.test(spoken.slice(tokens[k].start, tokens[k].end));
    const tokenMs = (k) =>
      tokens[k].split ? (1000 / READING_CPS) * lettersOf(spoken.slice(tokens[k].start, tokens[k].end)) : 1000 / READING_WPS;
    let at = from;
    while (at < tokens.length) {
      let end = at;
      while (end < tokens.length - 1 && !isEnd(end)) end++;
      const base = at;
      const origin = tokens[base].start;
      const text = spoken.slice(origin, tokens[end].end);
      let boundaries = 0;
      let paced = base;
      let over = false;
      const pace = () => {
        // The pace never shows the last piece: that waits for the utterance's end.
        if (over || boundaries || paced + 1 >= end) return;
        paced++;
        revealSpoken(run, paced);
        if (!tokens[paced].split || tokens[paced].word !== tokens[paced - 1].word) pulse(0.55 + 0.3 * Math.random());
        later(run, pace, tokenMs(paced + 1 <= end ? paced + 1 : paced));
      };
      const result = await browser.speak(text, {
        onStart() {
          if (run.done || run.silenced) return;
          run.spokenAny = true;
          mood("speaking");
          run.claimed = Math.max(run.claimed, base + 1);
          revealSpoken(run, base);
          pulse(0.7);
          later(run, pace, tokenMs(Math.min(base + 1, end)));
        },
        onBoundary(charIndex, charLength) {
          if (run.done || run.silenced) return;
          boundaries++;
          let k = base;
          while (k + 1 <= end && tokens[k + 1].start - origin <= charIndex) k++;
          // The pieces this boundary's word holds: by its length when the engine tells it, else its word.
          let last = k;
          if (Number.isFinite(charLength) && charLength > 0)
            while (last + 1 <= end && tokens[last + 1].start - origin < charIndex + charLength) last++;
          else while (last + 1 <= end && tokens[last + 1].word === tokens[k].word) last++;
          // The utterance's last piece waits for its end, unless this boundary is that piece.
          claim(run, k, k === end ? end + 1 : Math.min(last + 1, end), null);
          pulse(0.6 + 0.4 * Math.random());
        },
      });
      over = true;
      if (run.done || run.silenced || active !== run) return;
      if (!result.ok) {
        // This voice cannot go on: the words not heard yet go on silently.
        return silent(run, reason ?? `browser-${result.reason}`);
      }
      flush(run);
      run.claimed = Math.max(run.claimed, end + 1);
      revealSpoken(run, end);
      at = end + 1;
    }
    tail(run, reason ?? "done");
  }

  async function serverPath(run) {
    run.path = "server";
    run.via = "server";
    mood("thinking");
    // No sound within FIRST_CLIP_MS of present(): the next path speaks, the clip is never played.
    later(run, () => {
      if (!run.sounding && run.pending === 0) leaveServer(run, "first-clip-late");
    }, FIRST_CLIP_MS);
    const can = await Promise.resolve(safe(() => voice.canSound())).catch(() => false);
    if (run.done || active !== run || run.silenced || run.path !== "server") return;
    if (!can) return silent(run, "locked");
    if (!switchOn()) return silent(run, "switch-off");
    const result = await speaker.say(run.text).catch(() => ({ spoken: false, reason: "speaker" }));
    if (run.done || active !== run || run.silenced || run.path !== "server") return;
    safe(() => time.clearTimeout(run.nextTimer));
    flush(run);
    if (run.claimed >= run.spokenPieces.length) return tail(run, "done");
    const code = result?.reason && result.reason !== "done" ? result.reason : "not-played";
    run.path = "handing-on";
    handOn(run, run.claimed, code);
  }

  function present(text, { onProgress } = {}) {
    if (active) finish(active, "replaced", { quiet: true });
    const original = typeof text === "string" ? text : String(text ?? "");
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    const spoken = limitSpeech(speakableText(original));
    const pieces = splitFirstSentence(spoken).filter(Boolean);
    const spokenPieces = pieceSpans(spoken);
    // Each clip's spoken pieces [start, end) and its words' pieces, by where its text starts in `spoken`.
    const clipStarts = [];
    let from = 0;
    for (const piece of pieces) {
      const at = spoken.indexOf(piece, from);
      clipStarts.push(at < 0 ? from : at);
      from = (at < 0 ? from : at) + piece.length;
    }
    const clipPieces = clipStarts.map((start, k) => {
      const stop = k + 1 < clipStarts.length ? clipStarts[k + 1] : spoken.length + 1;
      let a = spokenPieces.findIndex((p) => p.start >= start);
      if (a < 0) a = spokenPieces.length;
      let b = spokenPieces.findIndex((p) => p.start >= stop);
      if (b < 0) b = spokenPieces.length;
      return [a, b];
    });
    const clipWords = clipPieces.map(([a, b]) => {
      const words = [];
      for (let k = a; k < b; k++) {
        const last = words.at(-1);
        if (last && spokenPieces[last[0]].word === spokenPieces[k].word) last[1] = k + 1;
        else words.push([k, k + 1]);
      }
      return words;
    });
    const run = {
      id: ++seq,
      text: original,
      spans: pieceSpans(original),
      spoken,
      spokenPieces,
      ends: mapSpokenPieces(spoken, original),
      pieces,
      clipPieces,
      clipWords,
      pieceOf: new Map(),
      plays: 0,
      pending: 0,
      sounding: false,
      nextTimer: null,
      spread: null,
      shown: 0,
      heard: 0,
      claimed: 0,
      reported: false,
      spokenAny: false,
      silenced: false,
      done: false,
      path: "silent",
      via: "silent",
      timers: new Set(),
      onProgress,
      resolve,
    };
    active = run;
    lastMood = null;
    if (disposed) {
      finish(run, "disposed");
      return promise;
    }
    if (!original.trim()) {
      finish(run, "empty");
      return promise;
    }
    const kind = safe(() => store?.voice);
    if (!switchOn() || kind === "off") silent(run, "switch-off");
    else if (kind === "locked") silent(run, "locked");
    else if (!run.spokenPieces.length) silent(run, "unspeakable");
    else if (SERVER_VOICES.has(kind)) void serverPath(run);
    else if (browser.supported()) void browserFrom(run, 0, null);
    else silent(run, browserVoice === false ? "voice-none" : "unsupported");
    return promise;
  }

  function stop() {
    if (active) finish(active, "stopped", { quiet: true });
  }

  // The speaker is never attached here (no speaker.attach()), so this is the one place that
  // halts on the switch: it is handled once, and `silenced` makes a second event a no-op.
  // The switch off while he speaks: the voice stops, the words go on at the silent pace.
  const onSettings = (event) => {
    const run = active;
    if (!run || run.done || run.silenced) return;
    if (event?.detail?.jarvis !== false && switchOn()) return;
    if (run.path !== "server" && run.path !== "browser") return;
    run.silenced = true;
    if (run.path === "server") safe(() => speaker.stop());
    else safe(() => browser.cancel());
    silent(run, "switch-off");
  };
  // The person is about to speak (or the live conversation starts): silence at once.
  const onHalt = () => {
    stop();
    if (safe(() => voice.speaking?.())) safe(() => voice.stop(STOP_FADE_MS));
    safe(() => browser.cancel());
  };
  safe(() => win?.addEventListener?.(settingsEvent, onSettings));
  for (const name of HALT_EVENTS) safe(() => win?.addEventListener?.(name, onHalt));

  return {
    voice,
    canSound: () => Promise.resolve(safe(() => voice.canSound())).then((ok) => ok === true, () => false),
    present,
    stop,
    speaking: () => Boolean(active && !active.done),
    dispose() {
      if (disposed) return;
      stop();
      disposed = true;
      safe(() => win?.removeEventListener?.(settingsEvent, onSettings));
      for (const name of HALT_EVENTS) safe(() => win?.removeEventListener?.(name, onHalt));
      safe(() => speaker.dispose());
      safe(() => browser.cancel());
      if (!givenVoice) safe(() => voice.dispose());
    },
  };
}
