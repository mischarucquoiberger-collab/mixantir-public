/**
 * The song seen in the light (SPEC section 12): the song's data
 * (data/song.json, made by scripts/make-intro-song-data.mjs) and the look
 * table's `song` block turned into keyframes the stage plays on the
 * compositor. Pure: no DOM, no timers.
 *
 * - voices: each letter of the name has a light of its own behind the sharp
 *   white letter that follows one band of the song (M the lowest, R the
 *   highest); its strength and a slight stretch up and down follow the
 *   band, and it comes in with the loading (the progress factor).
 * - thump: the box that holds the light layers swells a little on every
 *   kick and settles (the light that hugs the letters, `leave`, stays out
 *   of it: SPEC 12.10 point 6).
 * - kick: the glow plainly pulses on the beat: a copy of a light layer's
 *   picture inside it that flares up with the kick and falls with it
 *   (SPEC 12.10 point 8).
 * - sparks: on the clearest onsets of the top band a short glint runs out
 *   along one wing of the streak, left and right in turn.
 * - strength: one number for all of the pulse (the letters' lights, the
 *   kick light, the swell, the sparks): 1 as the table draws it, 0 none of
 *   it, up to 1.5 (SPEC 12.10 point 8).
 * Times in the keyframes are the song's own: one iteration is the song.
 */
import { curveAt } from './look.js';
import {
  arriveStage,
  peakAt,
  progressAt,
  stagePlan,
  startProgress,
} from './progress.js';

const finite = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round = (value, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};
const COLOUR = /^#[0-9a-f]{6}$/i;

/** The number of bands song.json carries (one per letter of the name). */
export const BAND_COUNT = 8;

/** A curve of whole numbers 0..255, or null. */
function byteCurve(raw, length) {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  if (length !== undefined && raw.length !== length) return null;
  const out = new Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    const value = raw[i];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    out[i] = clamp(Math.round(value), 0, 255);
  }
  return out;
}

const times = (raw, duration) =>
  (Array.isArray(raw) ? raw : [])
    .filter(
      (t) =>
        typeof t === 'number' && Number.isFinite(t) && t >= 0 && t < duration,
    )
    .sort((a, b) => a - b);

/**
 * song.json as the stage uses it, or null when it cannot drive anything
 * (no bands of one length, no kick of that length): the plain song then.
 * The beat is null when it is not usable (the finale keeps its own
 * length). `strongStarts` are the entry points where the song has a beat
 * (SPEC 12.10 point 1; empty when it names none) and `firstStart` the one
 * the first start enters at (null without strong ones).
 */
export function normalizeSongData(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fps = finite(raw.fps, 0);
  if (!(fps > 0 && fps <= 240)) return null;
  const bands = Array.isArray(raw.bands) ? raw.bands : [];
  if (bands.length !== BAND_COUNT) return null;
  const length = Array.isArray(bands[0]) ? bands[0].length : 0;
  const curves = bands.map((band) => byteCurve(band, length));
  if (length < 2 || curves.some((curve) => !curve)) return null;
  const kick = byteCurve(raw.kick, length);
  if (!kick) return null;
  const duration = finite(raw.duration, length / fps);
  if (!(duration > 0) || Math.abs(duration - length / fps) > 1) return null;
  const rawBeat = raw.beat && typeof raw.beat === 'object' ? raw.beat : {};
  const bpm = finite(rawBeat.bpm, 0);
  const firstAt = finite(rawBeat.firstAt, -1);
  const beat =
    bpm >= 40 && bpm <= 240 && firstAt >= 0 && firstAt < duration
      ? {
          bpm,
          firstAt,
          beatsPerBar: clamp(Math.round(finite(rawBeat.beatsPerBar, 4)), 1, 12),
        }
      : null;
  const starts = times(raw.starts, duration);
  // The strong entry points (SPEC 12.10 point 1): entry points only.
  const strongStarts = times(raw.strongStarts, duration).filter((t) =>
    starts.some((start) => Math.abs(start - t) < 0.002),
  );
  const firstStart = strongStarts.includes(raw.firstStart)
    ? raw.firstStart
    : (strongStarts[0] ?? null);
  return {
    fps,
    duration,
    bands: curves,
    kick,
    beat,
    sparks: times(raw.sparks, duration),
    starts,
    strongStarts,
    firstStart,
  };
}

const points = (raw, fallback) => {
  if (!Array.isArray(raw)) return fallback;
  const list = raw
    .filter(
      (point) =>
        Array.isArray(point) &&
        point.length >= 2 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]),
    )
    .map(([p, value]) => [clamp(p, 0, 1), clamp(value, 0, 1)])
    .sort((a, b) => a[0] - b[0]);
  return list.length ? list : fallback;
};

const pair = (raw, fallback, low, high) =>
  Array.isArray(raw) &&
  raw.length === 2 &&
  raw.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? [clamp(raw[0], low, high), clamp(raw[1], low, high)]
    : fallback.slice();

/** The defaults of the look table's `song` block (look.json, its notes). */
export const DEFAULT_SONG_LOOK = Object.freeze({
  voices: Object.freeze({
    layers: Object.freeze([
      Object.freeze({
        tiers: Object.freeze([
          Object.freeze({ blur: 8, colour: '#e88a34', alpha: 0.45 }),
          Object.freeze({ blur: 20, colour: '#d93d12', alpha: 0.8 }),
        ]),
        opacity: Object.freeze([0.1, 0.7]),
        gamma: 1,
        hollow: Object.freeze({ amount: 0.9, blur: 2.5 }),
      }),
      Object.freeze({
        tiers: Object.freeze([
          Object.freeze({ blur: 4, colour: '#ffd7a8', alpha: 0.35 }),
          Object.freeze({ blur: 9, colour: '#e88a34', alpha: 0.45 }),
        ]),
        opacity: Object.freeze([0, 0.55]),
        gamma: 2,
        hollow: Object.freeze({ amount: 0.9, blur: 2.5 }),
      }),
    ]),
    stretch: 0.04,
    progress: Object.freeze([
      Object.freeze([0, 0]),
      Object.freeze([0.08, 0]),
      Object.freeze([0.4, 1]),
      Object.freeze([1, 1]),
    ]),
    maxRise: 0.5,
    maxFall: 0.12,
    tolerance: 0.01,
    finale: Object.freeze({ staggerMs: 45, rampMs: 280, level: 1 }),
  }),
  thump: Object.freeze({
    scale: 0.01,
    origin: null,
    // Drawn in the letters' own shape: it must not slide against them.
    leave: Object.freeze(['bloom']),
  }),
  // The glow pulses on the beat: each named light layer's picture once more
  // inside it, at this opacity on a full kick (times the layer's own
  // opacity and the progress factor `progress`).
  kick: Object.freeze({
    layers: Object.freeze({ ember: 0.36 }),
    progress: Object.freeze([
      Object.freeze([0, 0]),
      Object.freeze([0.03, 0]),
      Object.freeze([0.25, 1]),
      Object.freeze([0.5, 1]),
      Object.freeze([1, 0.35]),
    ]),
    maxRise: 0.25,
  }),
  // All of the pulse at once: 1 as drawn, 0 none, at most 1.5.
  strength: 1,
  // The video's black cut (seconds): the song's light is drawn once there,
  // unseen, before it is needed (SPEC 13.2 point 13).
  warmAt: 20.4,
  sparks: Object.freeze({
    progress: Object.freeze([
      Object.freeze([0, 0]),
      Object.freeze([0.3, 0]),
      Object.freeze([0.36, 1]),
      Object.freeze([1, 1]),
    ]),
    runMs: 420,
    travel: 0.8,
    length: 150,
    height: 12,
    peak: 0.95,
    colour: '#fff2e2',
    glow: '#e88a34',
  }),
  // How far the finale's first part may be stretched or squeezed so that
  // full white falls on the beat (SPEC 12.9 point 1).
  beat: Object.freeze({ minFactor: 0.75, maxFactor: 1.3 }),
});

function tier(raw, fallback) {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  return {
    blur: clamp(finite(raw.blur, fallback.blur), 0, 60),
    colour: COLOUR.test(raw.colour)
      ? raw.colour.toLowerCase()
      : fallback.colour,
    alpha: clamp(finite(raw.alpha, fallback.alpha), 0, 1),
  };
}

function voiceLayer(raw, fallback) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const tiers = (Array.isArray(source.tiers) ? source.tiers : fallback.tiers)
    .slice(0, 4)
    .map((entry, i) => tier(entry, fallback.tiers[i] ?? fallback.tiers[0]));
  const hollow =
    source.hollow && typeof source.hollow === 'object' ? source.hollow : {};
  const base = fallback.hollow ?? { amount: 0, blur: 2 };
  return {
    tiers: tiers.length ? tiers : fallback.tiers.map((entry) => ({ ...entry })),
    opacity: pair(source.opacity, fallback.opacity, 0, 1),
    gamma: clamp(finite(source.gamma, fallback.gamma), 0.2, 5),
    hollow: {
      amount: clamp(finite(hollow.amount, base.amount), 0, 2),
      blur: clamp(finite(hollow.blur, base.blur), 0, 20),
    },
  };
}

/** The look table's `song` block, every missing key from the defaults. */
export function normalizeSongLook(raw) {
  const song = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_SONG_LOOK;
  const v = song.voices && typeof song.voices === 'object' ? song.voices : {};
  const rawLayers = Array.isArray(v.layers) ? v.layers : d.voices.layers;
  const voices = {
    layers: rawLayers
      .slice(0, 3)
      .map((layer, i) =>
        voiceLayer(layer, d.voices.layers[i] ?? d.voices.layers[0]),
      ),
    stretch: clamp(finite(v.stretch, d.voices.stretch), 0, 1),
    progress: points(v.progress, d.voices.progress),
    maxRise: clamp(finite(v.maxRise, d.voices.maxRise), 0.01, 1),
    maxFall: clamp(finite(v.maxFall, d.voices.maxFall), 0.01, 1),
    tolerance: clamp(finite(v.tolerance, d.voices.tolerance), 0, 0.05),
    finale: {
      staggerMs: clamp(
        finite(v.finale?.staggerMs, d.voices.finale.staggerMs),
        0,
        200,
      ),
      rampMs: clamp(finite(v.finale?.rampMs, d.voices.finale.rampMs), 1, 2000),
      level: clamp(finite(v.finale?.level, d.voices.finale.level), 0, 1),
    },
  };
  const t = song.thump && typeof song.thump === 'object' ? song.thump : {};
  const thump = {
    scale: clamp(finite(t.scale, d.thump.scale), 0, 0.05),
    origin:
      Array.isArray(t.origin) &&
      t.origin.length === 2 &&
      t.origin.every((n) => Number.isFinite(n))
        ? t.origin.slice()
        : null,
    leave: Array.isArray(t.leave)
      ? t.leave.filter((id) => typeof id === 'string')
      : d.thump.leave.slice(),
  };
  const k = song.kick && typeof song.kick === 'object' ? song.kick : {};
  const givenKick =
    k.layers && typeof k.layers === 'object' && !Array.isArray(k.layers)
      ? k.layers
      : d.kick.layers;
  const kickLayers = {};
  for (const [id, gain] of Object.entries(givenKick))
    if (typeof gain === 'number' && Number.isFinite(gain))
      kickLayers[id] = clamp(gain, 0, 1);
  const kick = {
    layers: kickLayers,
    progress: points(k.progress, d.kick.progress),
    maxRise: clamp(finite(k.maxRise, d.kick.maxRise), 0.05, 1),
  };
  const s = song.sparks && typeof song.sparks === 'object' ? song.sparks : {};
  const sparks = {
    progress: points(s.progress, d.sparks.progress),
    runMs: clamp(finite(s.runMs, d.sparks.runMs), 60, 2000),
    travel: clamp(finite(s.travel, d.sparks.travel), 0.1, 1),
    length: clamp(finite(s.length, d.sparks.length), 4, 600),
    height: clamp(finite(s.height, d.sparks.height), 2, 80),
    peak: clamp(finite(s.peak, d.sparks.peak), 0, 1),
    colour: COLOUR.test(s.colour) ? s.colour.toLowerCase() : d.sparks.colour,
    glow: COLOUR.test(s.glow) ? s.glow.toLowerCase() : d.sparks.glow,
  };
  const b = song.beat && typeof song.beat === 'object' ? song.beat : {};
  const beat = {
    minFactor: clamp(finite(b.minFactor, d.beat.minFactor), 0.5, 1),
    maxFactor: clamp(finite(b.maxFactor, d.beat.maxFactor), 1, 2),
  };
  return {
    voices,
    thump,
    kick,
    sparks,
    beat,
    strength: clamp(finite(song.strength, d.strength), 0, 1.5),
    warmAt: clamp(finite(song.warmAt, d.warmAt), 0, 120),
  };
}

/**
 * The song's data and look for one start, or null for the plain song (no
 * data that can drive the light, or the effects switched off).
 * @param {object} rawData song.json
 * @param {object} rawLook the look table's `song` block
 * @param {{ effects?: boolean }} [options]
 */
export function songSetup(rawData, rawLook, { effects = true } = {}) {
  if (!effects) return null;
  const data = normalizeSongData(rawData);
  return data ? { data, look: normalizeSongLook(rawLook) } : null;
}

/**
 * Which band each letter follows: with eight letters and eight bands, the
 * first letter the lowest band and the last the highest; with another
 * number of letters, the bands spread evenly from left to right.
 */
export function letterBands(letters, bands = BAND_COUNT) {
  const count = Math.max(0, Math.floor(letters));
  if (count === 0 || bands < 1) return [];
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, i) =>
    Math.round((i * (bands - 1)) / (count - 1)),
  );
}

/**
 * A band's curve (0..255 per frame) as the light may follow it: 0..1, never
 * rising by more than `maxRise` or falling by more than `maxFall` from one
 * frame to the next (no flicker; the song's own fall is about 0.2 s).
 */
export function voiceLevels(curve, { maxRise, maxFall }) {
  const out = new Array(curve.length);
  let last = 0;
  for (let i = 0; i < curve.length; i += 1) {
    const want = clamp(curve[i] / 255, 0, 1);
    last =
      want > last
        ? Math.min(want, last + maxRise)
        : Math.max(want, last - maxFall);
    out[i] = last;
  }
  return out;
}

/**
 * Fewer points for the same line: a point is left out when the straight
 * line between its neighbours that are kept passes within `tolerance` of
 * it (greedy, from the start; at least one point every `longest`). Returns
 * the indices kept (first and last always).
 */
export function simplify(values, tolerance, longest = 60) {
  const n = values.length;
  if (n <= 2 || !(tolerance > 0)) return values.map((_, i) => i);
  const kept = [0];
  let anchor = 0;
  for (let end = 2; end < n; end += 1) {
    if (end - anchor > longest) {
      anchor = end - 1;
      kept.push(anchor);
      continue;
    }
    // Can the line anchor..end stand for every point between them?
    const a = values[anchor];
    const b = values[end];
    let fits = true;
    for (let i = anchor + 1; i < end; i += 1) {
      const line = a + ((b - a) * (i - anchor)) / (end - anchor);
      if (Math.abs(values[i] - line) > tolerance) {
        fits = false;
        break;
      }
    }
    if (!fits) {
      anchor = end - 1;
      kept.push(anchor);
    }
  }
  kept.push(n - 1);
  return kept;
}

/**
 * Keyframes of one light layer of one letter over the whole song: opacity
 * from the layer's weakest to its strongest by the level, raised to
 * `gamma` (above 1 only the loud moments get much of it), rising by at
 * most `maxRise` of its range from one frame to the next after the gamma
 * too (a square would otherwise turn an allowed rise of the level into a
 * jump of the light). One iteration is the song (`duration` seconds); a
 * keyframe per frame where the line bends.
 * @param {number[]} levels 0..1 per frame (voiceLevels)
 */
export function voiceKeyframes(
  levels,
  { fps, duration, opacity, gamma = 1, tolerance = 0, maxRise = null },
) {
  const [low, high] = opacity;
  const values = levels.map((level) => clamp(level, 0, 1) ** gamma);
  if (maxRise > 0)
    for (let i = 1; i < values.length; i += 1)
      values[i] = Math.min(values[i], values[i - 1] + maxRise);
  const kept = simplify(values, tolerance);
  const span = duration * fps;
  const keyframes = kept.map((i) => ({
    offset: round(Math.min(1, i / span), 6),
    opacity: round(low + (high - low) * values[i]),
  }));
  if (keyframes[keyframes.length - 1].offset < 1)
    keyframes.push({ ...keyframes[keyframes.length - 1], offset: 1 });
  return { duration: Math.round(duration * 1000), keyframes };
}

/**
 * Keyframes of a letter's stretch over the whole song: upwards and
 * downwards by `stretch` at full level (scale(1, 1 + stretch * level)).
 */
export function stretchKeyframes(
  levels,
  { fps, duration, stretch, tolerance = 0 },
) {
  const values = levels.map((level) => clamp(level, 0, 1));
  const kept = simplify(values, tolerance);
  const span = duration * fps;
  const keyframes = kept.map((i) => ({
    offset: round(Math.min(1, i / span), 6),
    transform: `scale(1, ${round(1 + stretch * values[i])})`,
  }));
  if (keyframes[keyframes.length - 1].offset < 1)
    keyframes.push({ ...keyframes[keyframes.length - 1], offset: 1 });
  return { duration: Math.round(duration * 1000), keyframes };
}

/**
 * The swell of the light box on the kick: scale 1 + `scale` * kick (the
 * kick's own fast attack and fall of about 0.3 s make the swell and the
 * settling; with `maxRise` the attack takes at least 1 / maxRise frames, so
 * no display frame moves it by more than a quarter). One iteration is the
 * song.
 */
export function thumpKeyframes(
  kick,
  { fps, duration, scale, tolerance = 0, maxRise = null },
) {
  const values =
    maxRise > 0
      ? voiceLevels(kick, { maxRise, maxFall: 1 })
      : kick.map((v) => clamp(v / 255, 0, 1));
  const kept = simplify(values, tolerance);
  const span = duration * fps;
  const keyframes = kept.map((i) => ({
    offset: round(Math.min(1, i / span), 6),
    transform: `scale(${round(1 + scale * values[i], 5)})`,
  }));
  if (keyframes[keyframes.length - 1].offset < 1)
    keyframes.push({ ...keyframes[keyframes.length - 1], offset: 1 });
  return { duration: Math.round(duration * 1000), keyframes };
}

/**
 * The kick light over the whole song: opacity from 0 to `gain` with the
 * kick (0..255 per frame), never rising by more than `maxRise` of its range
 * from one frame to the next (so a display frame at 60 per second moves it
 * by at most a quarter), falling with the kick's own fall.
 */
export function kickKeyframes(
  kick,
  { fps, duration, gain, maxRise = 0.5, tolerance = 0 },
) {
  const levels = voiceLevels(kick, { maxRise, maxFall: 1 });
  return voiceKeyframes(levels, {
    fps,
    duration,
    opacity: [0, clamp(gain, 0, 1)],
    gamma: 1,
    tolerance,
  });
}

/** The sparks of one wing: every other spark, the first one on the left. */
export function sparksOf(sparks, side) {
  return sparks.filter((_, i) => i % 2 === (side === 'right' ? 1 : 0));
}

/**
 * Keyframes of one wing's spark over the whole song: at each spark time it
 * flashes up at the end of the wing next to the name and runs out along it
 * (`travel` of the wing's length, slowing down) while it fades; between
 * sparks it is out (opacity 0). `outward` is -1 for the left wing (it runs
 * to the left) and 1 for the right. Positions are shares of the wing's box
 * width (the element sits at the inner end; translateX in %, of its own
 * width, so the caller gives the wing-to-spark width ratio).
 * @param {number[]} times spark times of this wing (seconds)
 * @param {object} o
 * @param {number} o.duration the song's length (seconds)
 * @param {number} o.runMs how long one spark runs
 * @param {number} o.travel share of the wing it runs along
 * @param {number} o.ratio wing width / spark width
 * @param {-1|1} o.outward
 * @param {number} o.peak opacity at its brightest
 */
export function sparkKeyframes(
  times,
  { duration, runMs, travel, ratio, outward, peak },
) {
  const total = duration * 1000;
  const at = (ms) => round(clamp(ms / total, 0, 1), 7);
  // From the inner end (the spark's own box sits there) outwards, in % of
  // the spark's own width.
  const shift = (share) =>
    `translateX(${round(outward * share * travel * ratio * 100, 3)}%)`;
  const keyframes = [{ offset: 0, opacity: 0, transform: shift(0) }];
  // The shape of one run: [share of the run, share of the way, brightness].
  const RUN = [
    [0, 0, 0],
    [0.06, 0.05, 1],
    [0.3, 0.42, 0.85],
    [0.6, 0.75, 0.45],
    [1, 1, 0],
  ];
  let free = 0;
  for (const t of times) {
    const start = t * 1000;
    // A spark that would run past the song's end, or into the last one, is left out.
    if (start < free || start + runMs > total) continue;
    for (const [when, way, light] of RUN)
      keyframes.push({
        offset: at(start + when * runMs),
        opacity: round(peak * light),
        transform: shift(way),
      });
    free = start + runMs + 1;
  }
  keyframes.push({ offset: 1, opacity: 0, transform: shift(0) });
  // Equal offsets (a spark at 0): keep the later one.
  return keyframes.filter(
    (frame, i) =>
      i + 1 >= keyframes.length || keyframes[i + 1].offset > frame.offset,
  );
}

/**
 * Keyframes of a progress factor (an opacity curve over loading progress)
 * along the samples of a stretch of progress ({ offset, p }).
 */
export function gateKeyframes(curve, samples) {
  const frames = [];
  for (const { offset, p } of samples) {
    const frame = {
      offset: round(clamp(offset, 0, 1), 6),
      opacity: round(clamp(curveAt(curve, p), 0, 1)),
    };
    if (frames.length && frames[frames.length - 1].offset === frame.offset)
      frames.pop();
    frames.push(frame);
  }
  if (frames.length === 1) frames.push({ ...frames[0], offset: 1 });
  frames[0].offset = 0;
  frames[frames.length - 1].offset = 1;
  return frames;
}

/** The progress factor of the letters' lights at progress p (0..1). */
export const voiceFactor = (songLook, p) =>
  clamp(curveAt(songLook.voices.progress, p), 0, 1);

/**
 * The finale: every letter's light rises from where it is to the look's
 * finale level, one letter after the other from M to R (a last chord that
 * runs up the name), each over `rampMs`.
 * @returns {{ delay: number, duration: number }[]} per letter
 */
export function igniteTimes(letters, { staggerMs, rampMs }) {
  return Array.from({ length: letters }, (_, i) => ({
    delay: Math.round(i * staggerMs),
    duration: Math.max(1, Math.round(rampMs)),
  }));
}

/**
 * How far apart the two halves of the name are at most from `fromS` to
 * `toS` (song seconds): the left half's letters (M I X A) against the right
 * half's (N T I R), each half the mean of its letters' levels as the
 * letters show them (voiceLevels), 0..1. SPEC 12.10 point 2: a name that
 * plays the song shows a moment above 0.3.
 */
export function halvesApart(data, songLook, fromS, toS, letters = 8) {
  if (!data?.bands?.length || !(data.fps > 0)) return 0;
  const bands = letterBands(letters, data.bands.length);
  const shown = bands.map((band) =>
    voiceLevels(data.bands[band], songLook.voices),
  );
  const half = Math.floor(letters / 2);
  const mean = (list, i) =>
    list.reduce((sum, levels) => sum + (levels[i] ?? 0), 0) / list.length;
  const left = shown.slice(0, half);
  const right = shown.slice(half);
  let most = 0;
  const end = Math.min(shown[0].length, Math.ceil(toS * data.fps));
  for (let i = Math.max(0, Math.floor(fromS * data.fps)); i < end; i += 1)
    most = Math.max(most, Math.abs(mean(left, i) - mean(right, i)));
  return most;
}

/**
 * The stretch of a fast start in which the letters' lights are (nearly)
 * fully there, in seconds after the takeover (where the song begins): from
 * the moment their progress factor reaches `factor` to the finale's start.
 * A fast start: every stage and `settled` arrive `settledMs` after the
 * takeover; the light begins `lightMs` after it, the loading page lasts
 * `minMs` from the takeover (sequence.js TIMES).
 */
export function fastStartLit(
  songLook,
  { lightMs, minMs, expectMs, rampMs, settledMs = 1900, factor = 0.9 },
) {
  const minSpanMs = Math.max(0, minMs - lightMs);
  let model = startProgress(stagePlan('full'), lightMs, {
    spanMs: Math.max(1, minSpanMs, expectMs),
    minSpanMs,
    rampMs,
  });
  const at = Math.max(lightMs, settledMs);
  for (const stage of model.plan.order) model = arriveStage(model, stage, at);
  model = arriveStage(model, 'settled', at);
  const end = peakAt(model);
  let from = end;
  for (let t = lightMs; t <= end; t += 10)
    if (voiceFactor(songLook, progressAt(model, t)) >= factor) {
      from = t;
      break;
    }
  return { fromS: from / 1000, toS: end / 1000 };
}
