// What the launch overlay and the app page may tell the shell, checked
// before the shell acts on it (SPEC 6 and 10). Pure functions: no Electron,
// no file access. The overlay page talks on `gev-desktop:intro-event`, the
// app page's preload on `gev-desktop:boot`; every value from them is data
// from a renderer and is validated here.
//
// THE SONG AFTER THE PICTURE (SPEC 17.2 point 6). The same text stands at
// the top of src/intro/hosts/overlayRun.js; both sides hold to it.
//
// The opening ends with its picture; the song is a thing of its own. A page
// that plays only the song is the overlay page loaded with `?only=song`: it
// makes no picture and asks for nothing of the film.
//
// Page -> shell:
//   released { song, at?, length? }
//       The picture is released: covered and taken away, or the end's own
//       fade is over. `song` true: the song plays on in this page to its own
//       end, from `at` seconds into the song, which is `length` seconds
//       long; the page stays alive and says `song-ended` when it is over.
//       `song` false (or no detail, as before): every sound of the page has
//       stopped, and it may be closed.
//   song-start { at, length }
//       A song-only page: the song plays now, from `at` seconds. Once.
//   song-ended { reason }
//       The song is over and every sound of the page has stopped. `reason`:
//       'ended' (its own end), 'stopped' (a song-stop, Opening Sound off, a
//       media key), 'failed' (it could not play). Once; the shell closes the
//       page then.
//
// Shell -> page, to a page that only plays the song (a song-only page, and
// the overlay page after `released { song: true }`):
//   { type: 'init', mode: 'song', sound, songContinues, phase: 'wait' }
//       A song-only page, in answer to its `hello`: play the song from the
//       kept place by the continuing rule (SPEC 12.6, 12.10 point 1),
//       unfiltered, fading in over 0.6 s, to its end, without looping.
//   { type: 'song-stop', fadeMs }
//       End the song: fade it out over `fadeMs` (0 to 2000; 0 at once), keep
//       its place for the next start, then `song-ended { reason: 'stopped' }`.
//       Stop Music 250, the app's own sound 1000, Opening Sound off 300, the
//       window gone or the app quitting 0 (the page is closed right after).
//   { type: 'song-pause', fadeMs } and { type: 'song-resume', fadeMs }
//       The app's windows cannot be seen any more, or again (300).
//   { type: 'sound', on }
//       Opening Sound changed: off ends the song as a song-stop over 0.3 s.
// Before `released` nothing of this is sent, and a page never hears it from
// another window's load: the shell's song session (src/core/songSession.js)
// decides when, and logs `song start way=opening|load at=<s>` and
// `song end reason=ended|stopped|own-sound|closed|quit|limit|failed
// ms=<played>` (`song not-started reason=<the same>` for a song-only page
// that goes before its song began).

/** The overlay page's events (page -> shell), SPEC 10. */
export const OVERLAY_EVENTS = Object.freeze([
  'hello',
  'first-frame',
  'playing',
  'video-done',
  'covered',
  'released',
  'error',
  'song-audio',
  'song-start',
  'song-ended',
]);

/** Why a page's song is over (`song-ended`, SPEC 17.2 point 6). */
export const SONG_ENDED_REASONS = Object.freeze(['ended', 'stopped', 'failed']);

/** The longest song a page may report (seconds). */
export const MAX_SONG_SECONDS = 3600;

/** Which way the overlay's song is heard (`song-audio`, SPEC 12.5). */
export const SONG_AUDIO_WAYS = Object.freeze(['webaudio', 'element']);

/**
 * The longest audio output latency the overlay's song light is shifted by
 * (`song-audio` `latencyMs`, SPEC 12.9 point 2); the page counts anything
 * above it as 0.
 */
export const SONG_LATENCY_LIMIT_MS = 300;

/** Why the song plays from the plain element (`song-audio` `why`). */
export const SONG_AUDIO_WHY = Object.freeze([
  'silent',
  'asked',
  'unsupported',
  'failed',
]);

/** Why the video part ended, as the overlay reports it. */
export const VIDEO_DONE_REASONS = Object.freeze([
  'ended',
  'skipped',
  'error',
  'stalled',
  'unseen',
]);

/**
 * The overlay's ways to start (the `init` command's `mode`): the film, the
 * loading page, or only the song (a song-only page, SPEC 17.2 point 7).
 */
export const INTRO_MODES = Object.freeze(['video', 'loading', 'song']);

/** The values of `data-mx-shell` the app preload may set. */
export const SHELL_VALUES = Object.freeze(['overlay', 'page', 'off']);

/**
 * What the shell may ask the app page to show (`gev-desktop:reveal`):
 * `cover` (white) or `cover-dark` (black, SPEC 11 point 11) for
 * data-mx-handoff, then `go`; `gone` sets data-mx-shell.
 */
export const REVEAL_VALUES = Object.freeze([
  'cover',
  'cover-dark',
  'go',
  'gone',
]);

/** The tones the overlay's `covered` may carry (SPEC 11 point 11). */
export const COVER_TONES = Object.freeze(['light', 'dark']);

/** Page stage names (SPEC 5.4). */
export const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** At most this many stage messages are taken from one page load. */
export const MAX_STAGES_PER_LOAD = 64;

/** The largest count a video-done number may carry. */
export const MAX_COUNT = 1_000_000;

/** The overlay's error text is cut to this length before it is logged. */
export const MAX_ERROR_TEXT = 120;

const SHELL_FLAG = '--mx-shell=';

/**
 * A whole number from 0 to MAX_COUNT. Anything that is not a finite number
 * gives 0; fractions are cut; values out of range are clamped.
 * @param {unknown} value
 * @returns {number}
 */
export function toCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const whole = Math.floor(value);
  if (whole < 0) return 0;
  return whole > MAX_COUNT ? MAX_COUNT : whole;
}

/**
 * One line of printable text for desktop.log, at most `max` characters:
 * control characters (an escape sequence, a bell, line breaks) become
 * spaces, runs of white space one space. The overlay's error text and its
 * console lines go through it (SPEC 13.3 point 21).
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function oneLine(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanText(value) {
  return oneLine(value, MAX_ERROR_TEXT);
}

/**
 * A place or a length of the song in seconds (0 to MAX_SONG_SECONDS, three
 * decimals), or null when it is not one.
 * @param {unknown} value
 * @returns {number|null}
 */
export function toSongSeconds(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_SONG_SECONDS) return null;
  return Math.round(value * 1000) / 1000;
}

/** `at` and `length` of a page's song message, as reducer fields. */
function songPlace(data) {
  const out = {};
  const place = toSongSeconds(data.at);
  const length = toSongSeconds(data.length);
  if (place !== null) out.place = place;
  if (length !== null && length > 0) out.length = length;
  return out;
}

/**
 * The desktop.log line for the overlay page's own error text (SPEC 15
 * point 13): the text as a quoted string (JSON), so that it can never read
 * as the words of another line; a check that reads lines from their start
 * (`intro end reason=` …) is not fooled by it. The text is made one short
 * printable line first, as every overlay text is.
 * @param {unknown} message
 * @returns {string}
 */
export function overlayErrorLine(message) {
  return `intro overlay-error ${JSON.stringify(cleanText(message))}`;
}

/**
 * Turns one overlay message into a reducer event, or null when it is not one
 * of OVERLAY_EVENTS. The overlay's `error` becomes the event `overlay-error`
 * so that it cannot be mistaken for a shell fact.
 * @param {unknown} name
 * @param {unknown} detail
 * The song's place and length (`at`, `length` in the page's words) become
 * `place` and `length`: in the shell's events `at` is the event's time.
 * @returns {null | { type: string, reason?: string, dropped?: number, total?: number,
 *   waits?: number, gap?: number, tone?: string, message?: string, way?: string,
 *   heardMs?: number, latencyMs?: number, why?: string, song?: boolean,
 *   place?: number, length?: number }}
 */
export function parseOverlayEvent(name, detail) {
  if (typeof name !== 'string' || !OVERLAY_EVENTS.includes(name)) return null;
  const data =
    detail !== null && typeof detail === 'object' && !Array.isArray(detail)
      ? detail
      : {};
  if (name === 'video-done') {
    const event = {
      type: 'video-done',
      // A reason the shell does not know is logged as 'error'.
      reason: VIDEO_DONE_REASONS.includes(data.reason) ? data.reason : 'error',
      dropped: toCount(data.dropped),
      total: toCount(data.total),
      waits: toCount(data.waits),
    };
    // The longest gap between presented frames in the first second, in ms,
    // when the overlay measures it (SPEC 11 point 22).
    if (typeof data.gap === 'number' && Number.isFinite(data.gap))
      event.gap = toCount(data.gap);
    return event;
  }
  if (name === 'covered') {
    // White unless the overlay says it went to black (SPEC 11 point 11).
    return { type: 'covered', tone: data.tone === 'dark' ? 'dark' : 'light' };
  }
  if (name === 'error') {
    return { type: 'overlay-error', message: cleanText(data.message) };
  }
  if (name === 'released') {
    // Whether the song plays on in the page (SPEC 17.2 point 6): only a
    // true `song` says so; without a detail it is the old word (all
    // sound has stopped).
    if (data.song !== true) return { type: 'released', song: false };
    return { type: 'released', song: true, ...songPlace(data) };
  }
  if (name === 'song-start') return { type: 'song-start', ...songPlace(data) };
  if (name === 'song-ended') {
    return {
      type: 'song-ended',
      reason: SONG_ENDED_REASONS.includes(data.reason) ? data.reason : 'failed',
    };
  }
  if (name === 'song-audio') {
    // Which way the song is heard: only a known way is a message; how soon
    // the analyser heard it (whole ms) or why the plain element plays.
    if (typeof data.way !== 'string' || !SONG_AUDIO_WAYS.includes(data.way))
      return null;
    const event = { type: 'song-audio', way: data.way };
    if (typeof data.heardMs === 'number' && Number.isFinite(data.heardMs))
      event.heardMs = toCount(data.heardMs);
    // Through Web Audio: the output's latency the song's light is shifted
    // by, whole ms within the page's own limit (the plain element has none).
    if (
      data.way === 'webaudio' &&
      typeof data.latencyMs === 'number' &&
      data.latencyMs >= 0 &&
      data.latencyMs <= SONG_LATENCY_LIMIT_MS
    )
      event.latencyMs = Math.round(data.latencyMs);
    if (typeof data.why === 'string' && SONG_AUDIO_WHY.includes(data.why))
      event.why = data.why;
    return event;
  }
  return { type: name };
}

/**
 * True for a page stage name (SPEC 5.4).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isStageName(value) {
  return typeof value === 'string' && STAGE_PATTERN.test(value);
}

/** @param {unknown} value @returns {boolean} */
export function isIntroMode(value) {
  return typeof value === 'string' && INTRO_MODES.includes(value);
}

/** @param {unknown} value @returns {boolean} */
export function isShellValue(value) {
  return typeof value === 'string' && SHELL_VALUES.includes(value);
}

/** @param {unknown} value @returns {boolean} */
export function isRevealValue(value) {
  return typeof value === 'string' && REVEAL_VALUES.includes(value);
}

/**
 * The `additionalArguments` entry that tells a window's app preload what to
 * write into `data-mx-shell`.
 * @param {'overlay'|'page'|'off'} value
 * @returns {string}
 */
export function shellArgument(value) {
  if (!isShellValue(value)) throw new Error(`not a shell value: ${value}`);
  return `${SHELL_FLAG}${value}`;
}

/**
 * The `data-mx-shell` value a renderer's argv asks for: the last
 * `--mx-shell=` entry when it is one of SHELL_VALUES, else 'off'. The app
 * preload (CommonJS, sandboxed) carries a copy of this rule; the tests hold
 * both to the same table.
 * @param {unknown} argv
 * @returns {'overlay'|'page'|'off'}
 */
export function parseShellArgument(argv) {
  if (!Array.isArray(argv)) return 'off';
  let value = 'off';
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(SHELL_FLAG)) continue;
    const candidate = arg.slice(SHELL_FLAG.length);
    value = isShellValue(candidate) ? candidate : 'off';
  }
  return value;
}

/**
 * True for the overlay page the app ships (`file:…/src/ui/intro.html`).
 * Query and hash are allowed; the path must end exactly there.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isIntroPageUrl(url) {
  try {
    const parsed = new URL(String(url ?? ''));
    return (
      parsed.protocol === 'file:' &&
      parsed.pathname.endsWith('/src/ui/intro.html')
    );
  } catch {
    return false;
  }
}

/**
 * True when an IPC event came from the main frame of `contents` (the same
 * rule as `fromMainFrame` in src/shell/windows.js, kept here so that the
 * overlay code can be tested without Electron).
 * @param {{ senderFrame?: { processId: number, routingId: number } | null }} event
 * @param {{ mainFrame?: { processId: number, routingId: number } | null }} contents
 * @returns {boolean}
 */
export function isMainFrameSender(event, contents) {
  try {
    const frame = event?.senderFrame;
    const main = contents?.mainFrame;
    if (!frame || !main) return false;
    return (
      frame === main ||
      (frame.processId === main.processId && frame.routingId === main.routingId)
    );
  } catch {
    return false;
  }
}

/**
 * True when `frameUrl` is on `origin` (the app page's own origin).
 * @param {unknown} frameUrl
 * @param {string|null} origin
 * @returns {boolean}
 */
export function isOnOrigin(frameUrl, origin) {
  if (typeof origin !== 'string' || origin === '' || origin === 'null')
    return false;
  try {
    return new URL(String(frameUrl ?? '')).origin === origin;
  } catch {
    return false;
  }
}

/**
 * The origin of an address, or null.
 * @param {unknown} url
 * @returns {string|null}
 */
export function originOf(url) {
  try {
    const origin = new URL(String(url ?? '')).origin;
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Sorts the app page's stage messages into page loads, so that a message
 * from a page that is being replaced is never taken for the new page's.
 *
 * The shell calls `navigationStarted()` when the window's main frame starts
 * a navigation to another document, `navigationCommitted()` when that
 * navigation is committed (the new document exists), and
 * `navigationAborted()` when it ends without a commit (a cancelled load or a
 * download: the old document stays). Each message carries a token the app
 * preload makes once per document. Between start and commit no message is
 * taken (only the old document can send then); after the commit the first
 * token seen belongs to the new load, tokens of older documents are refused,
 * and at most `limit` messages count per load.
 * @param {{ limit?: number }} [options]
 */
export function createStageGate({ limit = MAX_STAGES_PER_LOAD } = {}) {
  let load = 0;
  let accepting = false;
  let pending = false;
  let current = null;
  let count = 0;
  const stale = new Set();
  const retire = (token) => {
    stale.add(token);
    // A long session of reloads keeps only the latest tokens.
    if (stale.size > 256) stale.delete(stale.values().next().value);
  };

  return {
    /** The number of the current page load (0 before the first commit). */
    load: () => load,
    navigationStarted() {
      pending = true;
      accepting = false;
    },
    navigationCommitted() {
      pending = false;
      if (current !== null) retire(current);
      current = null;
      load += 1;
      count = 0;
      accepting = true;
    },
    navigationAborted() {
      if (!pending) return;
      pending = false;
      // Back to the document that never went away (none before the first load).
      accepting = load > 0;
    },
    /**
     * @param {unknown} stage
     * @param {unknown} token
     * @returns {{ ok: true, load: number, stage: string } | { ok: false, why: string }}
     */
    accept(stage, token) {
      if (!accepting) return { ok: false, why: 'between-loads' };
      if (typeof token !== 'string' || token === '' || token.length > 64)
        return { ok: false, why: 'no-token' };
      if (stale.has(token)) return { ok: false, why: 'stale' };
      if (current === null) current = token;
      else if (token !== current) return { ok: false, why: 'other-document' };
      if (!isStageName(stage)) return { ok: false, why: 'not-a-stage' };
      if (count >= limit) return { ok: false, why: 'too-many' };
      count += 1;
      return { ok: true, load, stage };
    },
  };
}
