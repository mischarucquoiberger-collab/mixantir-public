/**
 * What is heard of the song (SPEC 12.5 to 12.7). Pure: no DOM, no timers,
 * no storage.
 *
 * - The sound opens with the light: a low-pass filter whose corner rises
 *   with the shown progress, from `fromHz` at progress 0 to fully open at
 *   `openAt`, exponential in between (the look table's `song.opens`).
 *   "Fully open" is the Nyquist frequency: there the filter passes the song
 *   unchanged.
 * - The song goes on from start to start: the place it got to is kept
 *   (SONG_PLACE_KEY, with the length of its song), and the next opening
 *   enters it at the bar start just before that place (song.json's
 *   `starts`). The song is entered only where it has a beat (SPEC 12.10
 *   point 1): when song.json names strong entry points (`strongStarts`,
 *   where at least 60 % of the beats in the next 8 s carry a kick), the
 *   first start, every start without a usable place and every start near
 *   the song's end enter at `firstStart`, and the walk goes over the strong
 *   ones only. Without strong entry points: near its end, and at the very
 *   first start, at the top.
 * - Which way the song is heard: through Web Audio once an analyser on it
 *   hears sound, or the plain element when it hears nothing for 500 ms.
 * - The light follows what is heard (SPEC 12.9 point 2): through Web Audio
 *   a sound is heard some milliseconds after the song's clock passed it
 *   (the output's latency: a few tens of milliseconds on the Mac's own
 *   speakers, 150 ms and more on wireless headphones). It comes from the
 *   context's output timestamp, the same reading the filter is timed by.
 */

/** Where the place of the song is kept (localStorage). */
export const SONG_PLACE_KEY = 'gev:intro-song-at:v1';

/** How long an analyser may hear nothing of a playing song (ms). */
export const SONG_SILENT_LIMIT_MS = 500;

/** The longest output latency that counts (ms); a larger one counts as 0. */
export const LATENCY_LIMIT_MS = 300;

/**
 * The output's latency (ms): how long after the graph makes a sound it is
 * heard, from the context's output timestamp (`stamp`, read at page time
 * `now` with the graph at `contextTime` seconds). Null while the context
 * gives no timestamp yet: it gives zeros until sound flows (measured in
 * Chrome: 0.1 to 0.35 s after the start).
 */
export function outputLag({ stamp, contextTime, now }) {
  if (
    !stamp ||
    !(stamp.contextTime > 0) ||
    !(stamp.performanceTime > 0) ||
    !Number.isFinite(stamp.contextTime) ||
    !Number.isFinite(stamp.performanceTime) ||
    !Number.isFinite(contextTime) ||
    !Number.isFinite(now)
  )
    return null;
  return stamp.performanceTime - now + (contextTime - stamp.contextTime) * 1000;
}

/**
 * The latency the light is shifted by (whole ms): a value that is missing,
 * not a number, negative or above LATENCY_LIMIT_MS counts as 0.
 */
export function usableLatency(ms, limit = LATENCY_LIMIT_MS) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 0;
  if (ms < 0 || ms > limit) return 0;
  return Math.round(ms);
}

const finite = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The look of the filter (look.json `song.opens`). */
export const DEFAULT_SONG_OPENS = Object.freeze({
  // The corner at progress 0: the song as if behind a wall.
  fromHz: 420,
  // From this progress on the filter is fully open.
  openAt: 0.9,
  // A gentle resonance at the corner (the lowpass's Q, in dB).
  resonance: 3,
  // How fast it opens fully when the finale or an early end comes first.
  openMs: 400,
});

/** The look of the continuing song (look.json `song.continues`). */
export const DEFAULT_SONG_CONTINUES = Object.freeze({
  // A place this close to the song's end begins again from the top.
  nearEndS: 12,
});

/** The look table's `song.opens`, every missing or broken key from the defaults. */
export function normalizeSongOpens(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_SONG_OPENS;
  return {
    fromHz: clamp(finite(source.fromHz, d.fromHz), 20, 22050),
    openAt: clamp(finite(source.openAt, d.openAt), 0.05, 1),
    resonance: clamp(finite(source.resonance, d.resonance), -10, 20),
    openMs: clamp(finite(source.openMs, d.openMs), 0, 5000),
  };
}

/** The look table's `song.continues`, with the defaults. */
export function normalizeSongContinues(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    nearEndS: clamp(
      finite(source.nearEndS, DEFAULT_SONG_CONTINUES.nearEndS),
      0,
      120,
    ),
  };
}

/**
 * The filter's corner (Hz) at progress p: `fromHz` at 0, rising by the
 * same ratio for the same step of progress, fully open (the Nyquist
 * frequency) from `openAt`.
 * @param {{ fromHz: number, openAt: number }} opens normalizeSongOpens(...)
 * @param {number} p
 * @param {number} nyquist half the audio's sample rate
 */
export function cornerAt(opens, p, nyquist) {
  const top = Math.max(1, finite(nyquist, 24000));
  const from = Math.min(top, opens.fromHz);
  const share = clamp(finite(p, 0) / opens.openAt, 0, 1);
  if (share >= 1) return top;
  return from * (top / from) ** share;
}

/**
 * The corner along a stretch of the shown progress, at the light's own
 * times: the samples of the light's progress animation ({ offset, p }, as
 * progress.js progressSamples gives them), which runs from `startMs` (page
 * ms) for `durationMs`.
 * @returns {{ atMs: number, hz: number }[]} in page ms, in order
 */
export function cornerPoints(opens, samples, { startMs, durationMs, nyquist }) {
  if (!Array.isArray(samples)) return [];
  const points = [];
  for (const sample of samples) {
    if (
      !sample ||
      !Number.isFinite(sample.offset) ||
      !Number.isFinite(sample.p)
    )
      continue;
    const atMs = startMs + clamp(sample.offset, 0, 1) * durationMs;
    if (points.length && atMs < points[points.length - 1].atMs) continue;
    points.push({ atMs, hz: cornerAt(opens, sample.p, nyquist) });
  }
  return points;
}

// The song's beat and its kick (SPEC 12.10 points 1 and 2) -----------------

/** A beat carries a kick when the kick curve rises by more than this share of full scale. */
export const KICK_RISE = 0.3;
/** An entry point is strong when this share of the beats after it carry a kick, */
export const STRONG_SHARE = 0.6;
/** over this many seconds. */
export const STRONG_SPAN_S = 8;

/**
 * The beats from `fromS` (inclusive) to `toS` (exclusive), in seconds, from
 * song.json's beat ({ bpm, firstAt }); none without a usable beat.
 */
export function beatTimes(beat, fromS, toS) {
  const bpm = finite(beat?.bpm, 0);
  const firstAt = finite(beat?.firstAt, Number.NaN);
  if (!(bpm > 0) || !Number.isFinite(firstAt)) return [];
  if (!Number.isFinite(fromS) || !Number.isFinite(toS) || toS <= fromS)
    return [];
  const period = 60 / bpm;
  const out = [];
  for (
    let k = Math.ceil((fromS - firstAt) / period - 1e-9);
    firstAt + k * period < toS - 1e-9;
    k += 1
  )
    out.push(firstAt + k * period);
  return out;
}

/**
 * Whether the beat at `at` seconds carries a kick: the kick curve (0..255 at
 * `fps` values per second) rises by more than KICK_RISE of full scale from
 * one frame to the next at a frame within one frame of the beat (the kick's
 * own onset comes a little before the beat grid).
 */
export function kickOnBeat(kick, fps, at) {
  if (!Array.isArray(kick) || !(fps > 0) || !Number.isFinite(at)) return false;
  const i = Math.round(at * fps);
  for (let j = i - 1; j <= i + 1; j += 1) {
    if (j < 1 || j >= kick.length) continue;
    if ((kick[j] - kick[j - 1]) / 255 > KICK_RISE + 1e-9) return true;
  }
  return false;
}

/** The beats from `fromS` to `toS` and how many of them carry a kick. */
export function kicksOnBeats({ kick, fps, beat }, fromS, toS) {
  const beats = beatTimes(beat, fromS, toS);
  return {
    beats: beats.length,
    kicks: beats.filter((t) => kickOnBeat(kick, fps, t)).length,
  };
}

/**
 * The strong entry points (SPEC 12.10 point 1): those of `starts` where at
 * least `share` of the beats in the next `spanS` seconds carry a kick.
 */
export function strongEntries(
  { kick, fps, beat, starts },
  { spanS = STRONG_SPAN_S, share = STRONG_SHARE } = {},
) {
  if (!Array.isArray(starts)) return [];
  return starts.filter((start) => {
    if (!Number.isFinite(start)) return false;
    const { beats, kicks } = kicksOnBeats(
      { kick, fps, beat },
      start,
      start + spanS,
    );
    return beats > 0 && kicks >= share * beats - 1e-9;
  });
}

/**
 * Where the next opening enters the song (seconds): the bar start just
 * before the place it got to last time (`starts`, from song.json).
 * With strong entry points (`strong`, song.json's strongStarts; SPEC 12.10
 * point 1) only those count: the strong one just before the place, and
 * `first` (song.json's firstStart, or the first strong one) when there is
 * no usable place (the very first start), when the place lies within
 * `nearEndS` of the end or before every strong one. Without them: the top
 * (0) when there is no place yet, when the place lies within `nearEndS` of
 * the end, before the first bar start, or when anything is not usable.
 */
export function songEntry({
  place,
  starts,
  strong = null,
  first = null,
  duration,
  nearEndS = 12,
}) {
  const usable =
    Number.isFinite(place) &&
    place >= 0 &&
    Number.isFinite(duration) &&
    duration > 0 &&
    place < duration - Math.max(0, finite(nearEndS, 12));
  const strongList = (Array.isArray(strong) ? strong : [])
    .filter(
      (t) =>
        typeof t === 'number' &&
        Number.isFinite(t) &&
        t >= 0 &&
        (!(duration > 0) || t < duration),
    )
    .sort((a, b) => a - b);
  if (strongList.length) {
    const firstStrong = strongList.includes(first) ? first : strongList[0];
    if (!usable) return firstStrong;
    let entry = null;
    for (const start of strongList) if (start <= place + 1e-9) entry = start;
    return entry ?? firstStrong;
  }
  if (!usable || !Array.isArray(starts)) return 0;
  let entry = 0;
  for (const start of starts)
    if (Number.isFinite(start) && start <= place + 1e-9 && start > entry)
      entry = start;
  return entry;
}

/**
 * The place to keep when the song's fade-out begins: where the song will be
 * when the fade has ended (it loops), in seconds. Null when not known.
 * (The place where the app took over the sound: the next opening enters at
 * the bar start before it, so every start goes on with a later phrase.)
 */
export function songPlaceAfter({ atS, fadeMs, duration }) {
  if (!Number.isFinite(atS) || !(Number.isFinite(duration) && duration > 0))
    return null;
  const at = atS + Math.max(0, finite(fadeMs, 0)) / 1000;
  return ((at % duration) + duration) % duration;
}

const round3 = (value) => Math.round(value * 1000) / 1000;

/** The text kept under SONG_PLACE_KEY: the place and the length of its song. */
export function serializeSongPlace(atS, duration) {
  if (!Number.isFinite(atS) || !(Number.isFinite(duration) && duration > 0))
    return null;
  return JSON.stringify({ at: round3(atS), of: round3(duration) });
}

/**
 * The kept place (seconds), or null: nothing kept, not readable, or the
 * place of another song (its length differs by more than a second).
 */
export function parseSongPlace(text, duration) {
  if (typeof text !== 'string' || !text) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const at = raw.at;
  const of = raw.of;
  if (typeof at !== 'number' || typeof of !== 'number') return null;
  if (!Number.isFinite(at) || !Number.isFinite(of) || at < 0 || at >= of)
    return null;
  if (!Number.isFinite(duration) || Math.abs(of - duration) > 1) return null;
  return at;
}

/**
 * Which way the song is heard (SPEC 12.5): 'webaudio' once an analyser on
 * the song heard sound; 'element' when it heard nothing while the song
 * played for `limitMs`; null while it is still open.
 */
export function songWay({ heard, silentMs, limitMs = SONG_SILENT_LIMIT_MS }) {
  if (heard) return 'webaudio';
  if (Number.isFinite(silentMs) && silentMs >= limitMs) return 'element';
  return null;
}

/**
 * Where the song begins in this start, and whether its place is kept
 * (SPEC 12.6, 12.10 point 1): from the place kept last time, at the (strong)
 * bar start just before it; with strong entry points at firstStart when
 * nothing is kept or storage is refused, else at the top; the top too when
 * the data is missing (and nothing is kept then).
 * @returns {{ entry: { at: number, duration: number }|null, keepPlace: number|null }}
 */
export function songContinuing({ data, look, stored, continues }) {
  if (!continues || !data) return { entry: null, keepPlace: null };
  const place = parseSongPlace(stored, data.duration);
  const at = songEntry({
    place,
    starts: data.starts,
    strong: data.strongStarts,
    first: data.firstStart,
    duration: data.duration,
    nearEndS: normalizeSongContinues(look?.continues).nearEndS,
  });
  return {
    entry: { at, duration: data.duration },
    keepPlace: data.duration,
  };
}
