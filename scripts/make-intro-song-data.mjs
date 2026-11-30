#!/usr/bin/env node
/**
 * The song's data for the opening's light (docs/INTRO.md, "The song drives
 * the light"): src/intro/data/song.json, made from the loading page's song.
 *
 *   node scripts/make-intro-song-data.mjs [song file]
 *
 * The song file defaults to public/intro/media/loading.mp3 (not in git; the
 * data made from it is). ffmpeg decodes it (it is looked for on the PATH,
 * then in /opt/homebrew/bin and /usr/local/bin, or set FFMPEG); there is no
 * npm dependency: the spectrum comes from a small FFT of its own.
 *
 * What it writes, at 30 values per second of the song:
 * - kick: the loudness of the low band (below 150 Hz), 0 to 255: a fast
 *   attack, a fall to a tenth in about 0.3 s, normalised in a rolling window
 *   so that the quiet opening of the song still reaches full scale (the
 *   same idea as envelope.json, which stays as the fallback);
 * - bands: eight curves, 0 to 255, for 30-60, 60-120, 120-250, 250-500,
 *   500-1000, 1000-2500, 2500-6000 and 6000-16000 Hz. Each band is measured
 *   against its own rolling median: where the band sits at its usual level
 *   the curve rests at about a third, what stands out above that rises to
 *   full scale, and a band that is silent for a stretch (far below its own
 *   loudest) stays at 0 there instead of being blown up from noise. Each
 *   has a fast attack and falls to a tenth in about 0.2 s. The five bands
 *   below 1 kHz are measured over 93 ms and their level is the median of
 *   three frames, so a held low note gives a steady light (its own period
 *   would otherwise beat against 30 values a second: SPEC 12.10 point 3);
 * - beat: { bpm, firstAt, beatsPerBar, firstBarAt } from the low band's
 *   onsets: firstAt is the first beat at or after the song's start and
 *   firstBarAt the first bar start (seconds; the bar starts on the beat
 *   where the song's onsets are strongest);
 * - sparks: the times of the clearest onsets in the top band: the
 *   strongest third of them, never two within one beat (a rare pleasure,
 *   not a pattern: SPEC 12.10 point 5);
 * - starts: the bar starts where the song can be entered (every fourth bar,
 *   the phrase lines found from the song's own changes), never in the last
 *   12 seconds;
 * - strongStarts and firstStart: the entry points where the song has a
 *   beat (at least 60 % of the beats in the next 8 s carry a clear rise of
 *   the kick curve, more than 0.3 of full scale within a frame), and the
 *   first of them, where the first start ever enters the song (SPEC 12.10
 *   point 1; src/intro/songSound.js). None in a song without a beat to
 *   enter: firstStart is null and the song begins at its top as before.
 * It prints what it found: the tempo, the share of time each band is above
 * half scale (in the first 20 s and in the whole song), how far the kick's
 * peaks lie from the beat grid, the sparks, the entry points and which of
 * them it chose as strong.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { kicksOnBeats, strongEntries } from '../src/intro/songSound.js';

export const SAMPLE_RATE = 44100;
export const FPS = 30;
/** The eight bands (Hz), lowest first: one for each letter of the name. */
export const BANDS = Object.freeze([
  [30, 60],
  [60, 120],
  [120, 250],
  [250, 500],
  [500, 1000],
  [1000, 2500],
  [2500, 6000],
  [6000, 16000],
]);
/**
 * How the curves are made (see normaliseBand and follow). Tuned on the
 * owner's song so that every band has something to do, also in its quiet
 * first fifteen seconds: printed by the script as the share above half
 * scale.
 */
export const SETTINGS = Object.freeze({
  // FFT sizes: the five bands below 1 kHz are measured over 4096 samples
  // (93 ms: the finer frequency steps, and a held low note's own period no
  // longer beats against 30 values a second), the others over 2048.
  lowWindow: 4096,
  window: 2048,
  lowBands: 5,
  // The level of the bands below 1 kHz is the median of three frames before
  // the attack and the fall (a steady tone gives a steady light; a kick
  // keeps its attack). Not the top bands: their short hits would be lost.
  medianBands: 5,
  // A band's level against its own rolling median (seconds either side).
  medianS: 3,
  // Where the usual level rests (0..1), and how many dB above the median
  // reach full scale from there.
  rest: 0.33,
  spanDb: 8,
  // Silent: this far below the band's loudest (its 99th percentile).
  silentDb: 50,
  // Fully present from this many dB above silent.
  presenceDb: 12,
  // Falls to a tenth in this time (seconds) when nothing new comes.
  bandRelease: 0.2,
  kickRelease: 0.3,
  // Clear onsets in the top band: rise in dB within three frames, and the
  // shortest gap between two onsets; of those only the strongest share
  // throws a spark, and never two within one beat.
  sparkRiseDb: 6,
  sparkGapS: 0.25,
  sparkShare: 1 / 3,
  // Bar starts are not offered for entering in the last seconds.
  startsEndGuardS: 12,
  barsPerStart: 4,
  beatsPerBar: 4,
});

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round = (value, digits) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

// ── Spectrum ─────────────────────────────────────────────────────────────

const twiddles = new Map();
function tables(n) {
  let table = twiddles.get(n);
  if (!table) {
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k += 1) {
      cos[k] = Math.cos((2 * Math.PI * k) / n);
      sin[k] = -Math.sin((2 * Math.PI * k) / n);
    }
    table = { cos, sin };
    twiddles.set(n, table);
  }
  return table;
}

/**
 * In-place complex FFT (radix 2): re and im hold the signal and receive
 * its spectrum. The length must be a power of two.
 */
export function fft(re, im) {
  const n = re.length;
  if (n !== im.length || n < 2 || (n & (n - 1)) !== 0)
    throw new RangeError('fft: the length must be a power of two');
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  const { cos, sin } = tables(n);
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stride = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const a = start + k;
        const b = a + half;
        const wr = cos[k * stride];
        const wi = sin[k * stride];
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

const hann = (n) => {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i += 1)
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
};

/** Number of values for a song of `samples` samples. */
export const frameCount = (samples, sampleRate = SAMPLE_RATE, fps = FPS) =>
  Math.ceil((samples / sampleRate) * fps);

/**
 * The power in each band (dB) for windows of `size` samples centred on the
 * frame times i / fps. Returns one Float64Array per band.
 */
export function bandPowers(
  samples,
  { sampleRate = SAMPLE_RATE, fps = FPS, size, bands = BANDS },
) {
  const frames = frameCount(samples.length, sampleRate, fps);
  const window = hann(size);
  let gain = 0;
  for (const w of window) gain += w;
  const binHz = sampleRate / size;
  const ranges = bands.map(([low, high]) => {
    const from = Math.max(1, Math.ceil(low / binHz));
    const to = Math.max(
      from,
      Math.min(size / 2 - 1, Math.ceil(high / binHz) - 1),
    );
    return [from, to];
  });
  const out = bands.map(() => new Float64Array(frames));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < frames; i += 1) {
    const centre = Math.round((i * sampleRate) / fps);
    const begin = centre - size / 2;
    for (let k = 0; k < size; k += 1) {
      const at = begin + k;
      re[k] = at >= 0 && at < samples.length ? samples[at] * window[k] : 0;
      im[k] = 0;
    }
    fft(re, im);
    ranges.forEach(([from, to], b) => {
      let sum = 0;
      for (let k = from; k <= to; k += 1) sum += re[k] * re[k] + im[k] * im[k];
      // The band's power, scaled so a full-scale sine inside it reads about
      // 0 dB (a Hann window spreads a sine over 1.5 bins' worth of power).
      const power = (4 * sum) / (gain * gain * 1.5);
      out[b][i] = 10 * Math.log10(power + 1e-20);
    });
  }
  return out;
}

// ── Curves ───────────────────────────────────────────────────────────────

/** The q-quantile (0..1) of a list of numbers. */
export function percentile(values, q) {
  const sorted = Float64Array.from(values).sort();
  if (!sorted.length) return 0;
  const at = clamp(q, 0, 1) * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

/** The q-quantile of the values within `half` frames either side of each. */
export function rollingPercentile(values, half, q) {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1)
    out[i] = percentile(
      values.subarray(
        Math.max(0, i - half),
        Math.min(values.length, i + half + 1),
      ),
      q,
    );
  return out;
}

/** Mean of the values within `half` frames either side of each. */
export function rollingMean(values, half) {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    let sum = 0;
    let count = 0;
    for (
      let j = Math.max(0, i - half);
      j <= Math.min(values.length - 1, i + half);
      j += 1
    ) {
      sum += values[j];
      count += 1;
    }
    out[i] = sum / count;
  }
  return out;
}

/**
 * A fast attack and a slow fall: each value is at least the last one
 * fallen for one frame, where the fall reaches a tenth in `releaseS`.
 */
export function follow(values, { fps = FPS, releaseS }) {
  const fall = Math.exp(Math.log(0.1) / Math.max(1e-6, releaseS * fps));
  const out = new Float64Array(values.length);
  let last = 0;
  for (let i = 0; i < values.length; i += 1) {
    last = Math.max(values[i], last * fall);
    out[i] = last;
  }
  return out;
}

/**
 * One band's level, 0..1, from its power in dB: against its own rolling
 * median (the usual level rests at `rest`, `spanDb` above it is full
 * scale), and weighed by how present the band is (0 when the median lies
 * `silentDb` below the band's loudest, 1 from `presenceDb` above that); a
 * value below the silent line is 0.
 */
export function normaliseBand(db, settings = SETTINGS, fps = FPS) {
  const loudest = percentile(db, 0.99);
  const silent = loudest - settings.silentDb;
  const median = rollingPercentile(db, Math.round(settings.medianS * fps), 0.5);
  const out = new Float64Array(db.length);
  for (let i = 0; i < db.length; i += 1) {
    if (db[i] <= silent) continue;
    const presence = clamp((median[i] - silent) / settings.presenceDb, 0, 1);
    out[i] =
      clamp(settings.rest + (db[i] - median[i]) / settings.spanDb, 0, 1) *
      presence;
  }
  return out;
}

/** Each value the median of itself and its two neighbours (the ends kept). */
export function median3(values) {
  const out = Float64Array.from(values);
  for (let i = 1; i < values.length - 1; i += 1) {
    const a = values[i - 1];
    const b = values[i];
    const c = values[i + 1];
    out[i] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  return out;
}

/** 0..1 values as whole numbers 0..255. */
export const bytes = (values) =>
  Array.from(values, (v) => Math.round(clamp(v, 0, 1) * 255));

// ── The low band in time (kick, beat) ────────────────────────────────────

/** A biquad low-pass (RBJ), run forwards and then backwards (no delay). */
function lowPass(samples, sampleRate, hz, q) {
  const w = (2 * Math.PI * hz) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0;
  const b1 = (1 - cos) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const run = (input, backwards) => {
    const out = new Float64Array(input.length);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let n = 0; n < input.length; n += 1) {
      const i = backwards ? input.length - 1 - n : n;
      const x = input[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      out[i] = y;
    }
    return out;
  };
  return run(run(samples, false), true);
}

/**
 * The low band's amplitude envelope (below 150 Hz, a fourth-order
 * Butterworth low-pass without delay; attack 8 ms, release 160 ms).
 */
export function lowEnvelope(samples, sampleRate = SAMPLE_RATE) {
  let low = lowPass(samples, sampleRate, 150, 0.5412);
  low = lowPass(low, sampleRate, 150, 1.3066);
  const attack = Math.exp(-1 / (0.008 * sampleRate));
  const release = Math.exp(-1 / (0.16 * sampleRate));
  const env = new Float64Array(low.length);
  let e = 0;
  for (let i = 0; i < low.length; i += 1) {
    const v = Math.abs(low[i]);
    e = v > e ? attack * e + (1 - attack) * v : release * e + (1 - release) * v;
    env[i] = e;
  }
  return env;
}

/** The highest value of the envelope within each frame (no beat falls between two). */
export function framePeaks(
  env,
  { sampleRate = SAMPLE_RATE, fps = FPS, frames },
) {
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const from = Math.floor((i * sampleRate) / fps);
    const to = Math.min(env.length, Math.floor(((i + 1) * sampleRate) / fps));
    let peak = 0;
    for (let j = from; j < to; j += 1) if (env[j] > peak) peak = env[j];
    out[i] = peak;
  }
  return out;
}

/**
 * The kick curve, 0..1: the low envelope normalised between a rolling 5th
 * and 95th percentile (6 s either side, smoothed over 1 s, the gain at most
 * 2.5 times the global one), three quarters local and one quarter global,
 * then a fall to a tenth in `releaseS` (as envelope.json, whose release
 * floor sinks over about 0.3 s).
 */
export function kickCurve(
  peaks,
  { fps = FPS, releaseS = SETTINGS.kickRelease } = {},
) {
  const lo = percentile(peaks, 0.05);
  const hi = percentile(peaks, 0.98);
  const half = Math.round(6 * fps);
  const lowEdge = rollingMean(
    rollingPercentile(peaks, half, 0.05),
    Math.round(fps / 2),
  );
  const highEdge = rollingMean(
    rollingPercentile(peaks, half, 0.95),
    Math.round(fps / 2),
  );
  const mixed = new Float64Array(peaks.length);
  for (let i = 0; i < peaks.length; i += 1) {
    const range = Math.max(highEdge[i] - lowEdge[i], (hi - lo) / 2.5, 1e-9);
    const local = clamp((peaks[i] - lowEdge[i]) / range, 0, 1);
    const global = clamp((peaks[i] - lo) / Math.max(1e-9, hi - lo), 0, 1);
    mixed[i] = clamp(0.75 * local + 0.25 * global, 0, 1);
  }
  return follow(mixed, { fps, releaseS });
}

/** The low band's onset strength at `rate` values per second (its rises). */
export function lowOnsets(env, { sampleRate = SAMPLE_RATE, rate = 200 }) {
  const count = Math.floor((env.length / sampleRate) * rate);
  const out = new Float64Array(count);
  let last = 0;
  for (let i = 0; i < count; i += 1) {
    const value =
      env[Math.min(env.length - 1, Math.round((i * sampleRate) / rate))];
    out[i] = Math.max(0, value - last);
    last = value;
  }
  // A light smoothing (about 15 ms) so the grid search sees a bump, not a needle.
  const kernel = [0.25, 0.5, 1, 0.5, 0.25];
  const smooth = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    let sum = 0;
    for (let k = -2; k <= 2; k += 1) {
      const j = i + k;
      if (j >= 0 && j < count) sum += out[j] * kernel[k + 2];
    }
    smooth[i] = sum / 2.5;
  }
  return smooth;
}

const valueAt = (curve, rate, t) => {
  const x = t * rate;
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= curve.length) return 0;
  return curve[i] + (curve[i + 1] - curve[i]) * (x - i);
};

/**
 * The tempo and the first beat: the autocorrelation of the onsets picks
 * the tempo between 60 and 200 beats per minute, then a search over a
 * narrow range of tempi and every phase finds the grid that gathers the
 * most onset strength over the whole song.
 */
export function findBeat(onsets, { rate = 200, duration }) {
  const mean = onsets.reduce((a, b) => a + b, 0) / Math.max(1, onsets.length);
  let best = { lag: 0, score: -Infinity };
  for (
    let lag = Math.floor((rate * 60) / 200);
    lag <= Math.ceil((rate * 60) / 60);
    lag += 1
  ) {
    let sum = 0;
    for (let i = lag; i < onsets.length; i += 1)
      sum += (onsets[i] - mean) * (onsets[i - lag] - mean);
    if (sum > best.score) best = { lag, score: sum };
  }
  const rough = (60 * rate) / Math.max(1, best.lag);
  let grid = { bpm: rough, phase: 0, score: -Infinity };
  for (let bpm = rough * 0.985; bpm <= rough * 1.015; bpm += 0.01) {
    const period = 60 / bpm;
    for (let phase = 0; phase < period; phase += 0.0025) {
      let score = 0;
      for (let t = phase; t < duration; t += period)
        score += valueAt(onsets, rate, t);
      if (score > grid.score) grid = { bpm, phase, score };
    }
  }
  return { bpm: grid.bpm, firstAt: grid.phase };
}

/** Local maxima of a curve that stand out by `prominence` (indices). */
export function peaksOf(curve, { prominence, gap }) {
  const out = [];
  for (let i = 1; i < curve.length - 1; i += 1) {
    if (!(curve[i] > curve[i - 1] && curve[i] >= curve[i + 1])) continue;
    let left = curve[i];
    for (let j = i - 1; j >= Math.max(0, i - gap * 4); j -= 1)
      left = Math.min(left, curve[j]);
    if (curve[i] - left < prominence) continue;
    if (out.length && i - out[out.length - 1] < gap) {
      if (curve[i] > curve[out[out.length - 1]]) out[out.length - 1] = i;
      continue;
    }
    out.push(i);
  }
  return out;
}

/**
 * The sparks: clear onsets of the top band (frames whose power rose by
 * `riseDb` within three frames while the band is present; no two onsets
 * closer than `gapS`, the stronger kept), and of those only the strongest
 * `share` (by their rise), never two within `beatS` seconds (one beat; the
 * stronger kept). Times in seconds.
 */
export function sparkTimes(
  db,
  level,
  { fps = FPS, riseDb, gapS, share = 1, beatS = 0 },
) {
  const candidates = [];
  for (let i = 3; i < db.length - 1; i += 1) {
    const before = Math.min(db[i - 1], db[i - 2], db[i - 3]);
    const rise = db[i] - before;
    if (rise < riseDb || level[i] < 0.5) continue;
    if (db[i + 1] - before > rise) continue; // still rising: the next frame
    candidates.push([i, rise]);
  }
  candidates.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const onsets = [];
  const gap = Math.round(gapS * fps);
  for (const candidate of candidates)
    if (onsets.every(([j]) => Math.abs(candidate[0] - j) >= gap))
      onsets.push(candidate);
  // The strongest share of the onsets (they are sorted strongest first).
  const strongest = onsets.slice(
    0,
    Math.ceil(clamp(share, 0, 1) * onsets.length),
  );
  const chosen = [];
  const beat = Math.max(0, beatS) * fps;
  for (const [i] of strongest)
    if (chosen.every((j) => Math.abs(i - j) >= beat - 1e-9)) chosen.push(i);
  return chosen.sort((a, b) => a - b).map((i) => round(i / fps, 3));
}

/** The first bar start at or after 0 s, given which beat of the bar comes first. */
export function firstBarAt(beat, downbeat = 0) {
  const period = 60 / beat.bpm;
  const bar = period * beat.beatsPerBar;
  let first = beat.firstAt + downbeat * period;
  while (first - bar >= -1e-9) first -= bar;
  return Math.max(0, first);
}

/**
 * The bar starts where the song can be entered: every `barsPerStart`-th
 * bar, at the phrase lines where the song changes most (the loudness after
 * against before), never in the last `endGuardS` seconds.
 * @param {{ bpm: number, firstBarAt: number, beatsPerBar: number }} beat
 * @param {Float64Array} loudness per frame (any scale, e.g. dB)
 */
export function barStarts(
  beat,
  loudness,
  { fps = FPS, duration, barsPerStart, endGuardS },
) {
  const bar = (60 / beat.bpm) * beat.beatsPerBar;
  const bars = [];
  for (let t = beat.firstBarAt; t <= duration - endGuardS + 1e-9; t += bar)
    bars.push(t);
  const change = (t) => {
    const at = Math.round(t * fps);
    const span = Math.round(2 * fps);
    let after = 0;
    let before = 0;
    let a = 0;
    let b = 0;
    for (let j = at; j < Math.min(loudness.length, at + span); j += 1) {
      after += loudness[j];
      a += 1;
    }
    for (let j = Math.max(0, at - span); j < at; j += 1) {
      before += loudness[j];
      b += 1;
    }
    return a && b ? Math.max(0, after / a - before / b) : 0;
  };
  let phrase = 0;
  let strongest = -1;
  for (let q = 0; q < barsPerStart; q += 1) {
    let sum = 0;
    for (let k = q; k < bars.length; k += barsPerStart) sum += change(bars[k]);
    if (sum > strongest) {
      strongest = sum;
      phrase = q;
    }
  }
  return bars
    .filter((_, k) => k % barsPerStart === phrase)
    .map((t) => round(t, 3));
}

/**
 * Which beat of the bar is its first: the one where the song's overall
 * onsets (all bands' rises) are strongest on average.
 */
export function downbeatOf(beat, flux, { fps = FPS, duration }) {
  const period = 60 / beat.bpm;
  const sums = new Array(beat.beatsPerBar).fill(0);
  let k = 0;
  for (let t = beat.firstAt; t < duration; t += period, k += 1)
    sums[k % beat.beatsPerBar] += valueAt(flux, fps, t);
  return sums.indexOf(Math.max(...sums));
}

/**
 * Everything from the decoded song (mono samples at `sampleRate`).
 * Returns { data, report }: the song.json object and what was found.
 */
export function analyse(
  samples,
  { sampleRate = SAMPLE_RATE, settings = SETTINGS } = {},
) {
  const fps = FPS;
  const duration = samples.length / sampleRate;
  const frames = frameCount(samples.length, sampleRate, fps);
  const low = bandPowers(samples, {
    sampleRate,
    fps,
    size: settings.lowWindow,
    bands: BANDS.slice(0, settings.lowBands),
  });
  const high = bandPowers(samples, {
    sampleRate,
    fps,
    size: settings.window,
    bands: BANDS.slice(settings.lowBands),
  });
  const powers = [...low, ...high];
  const levels = powers.map((db, b) => {
    const level = normaliseBand(db, settings, fps);
    return follow(b < (settings.medianBands ?? 0) ? median3(level) : level, {
      fps,
      releaseS: settings.bandRelease,
    });
  });

  const env = lowEnvelope(samples, sampleRate);
  const kick = kickCurve(framePeaks(env, { sampleRate, fps, frames }), {
    fps,
    releaseS: settings.kickRelease,
  });
  const rate = 200;
  const onsets = lowOnsets(env, { sampleRate, rate });
  const found = findBeat(onsets, { rate, duration });
  const beat = {
    bpm: round(found.bpm, 3),
    firstAt: round(found.firstAt, 3),
    beatsPerBar: settings.beatsPerBar,
  };
  // The overall onsets and loudness (mean over the bands, in dB).
  const loudness = new Float64Array(frames);
  const flux = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    let rise = 0;
    for (const db of powers) {
      sum += db[i];
      if (i > 0) rise += Math.max(0, db[i] - db[i - 1]);
    }
    loudness[i] = sum / powers.length;
    flux[i] = rise;
  }
  const downbeat = downbeatOf(beat, flux, { fps, duration });
  const exact = { ...found, beatsPerBar: settings.beatsPerBar };
  const barAt = firstBarAt(exact, downbeat);
  beat.firstBarAt = round(barAt, 3);
  const starts = barStarts({ ...exact, firstBarAt: barAt }, loudness, {
    fps,
    duration,
    barsPerStart: settings.barsPerStart,
    endGuardS: settings.startsEndGuardS,
  });
  const top = powers[powers.length - 1];
  const sparks = sparkTimes(top, normaliseBand(top, settings, fps), {
    fps,
    riseDb: settings.sparkRiseDb,
    gapS: settings.sparkGapS,
    share: settings.sparkShare,
    beatS: 60 / found.bpm,
  });
  // Where the song has a beat to enter (SPEC 12.10 point 1): judged on the
  // kick curve as song.json carries it (whole numbers), as the page reads it.
  const kickBytes = bytes(kick);
  const strongStarts = strongEntries({ kick: kickBytes, fps, beat, starts });
  const firstStart = strongStarts[0] ?? null;
  const entries = starts.map((t) => {
    const { beats, kicks } = kicksOnBeats(
      { kick: kickBytes, fps, beat },
      t,
      t + 8,
    );
    return { at: t, beats, kicks, strong: strongStarts.includes(t) };
  });

  // What was found, for the person who runs it.
  const share = (curve, until) => {
    const end = Math.min(curve.length, Math.round(until * fps));
    let above = 0;
    for (let i = 0; i < end; i += 1) if (curve[i] > 0.5) above += 1;
    return round(above / Math.max(1, end), 3);
  };
  const kickPeaks = peaksOf(Array.from(onsets), {
    prominence: percentile(onsets, 0.98) * 0.5,
    gap: Math.round(0.25 * rate),
  }).map((i) => i / rate);
  const period = 60 / found.bpm;
  // How far the kick's peaks lie from the beat grid (ms): the mean over all
  // of them (off-beat accents included), and over those on a beat (within
  // 60 ms), with their share.
  const offGrid = (list) => {
    if (!list.length) return null;
    const distances = list.map((t) => {
      const x = (t - found.firstAt) / period;
      return Math.abs(x - Math.round(x)) * period * 1000;
    });
    const on = distances.filter((d) => d <= 60);
    const mean = (values) =>
      values.length
        ? round(values.reduce((a, b) => a + b, 0) / values.length, 1)
        : null;
    return {
      peaks: list.length,
      mean: mean(distances),
      onBeat: round(on.length / list.length, 2),
      meanOnBeat: mean(on),
    };
  };
  const report = {
    duration: round(duration, 3),
    frames,
    beat,
    downbeat,
    bands: BANDS.map(([lowHz, highHz], b) => ({
      band: `${lowHz}-${highHz} Hz`,
      aboveHalfFirst20s: share(levels[b], 20),
      aboveHalf: share(levels[b], duration),
    })),
    kick: {
      aboveHalfFirst20s: share(kick, 20),
      aboveHalf: share(kick, duration),
    },
    kickPeaks: kickPeaks.length,
    offGridMs: {
      first20s: offGrid(kickPeaks.filter((t) => t < 20)),
      after20s: offGrid(kickPeaks.filter((t) => t >= 20)),
      all: offGrid(kickPeaks),
    },
    sparks: sparks.length,
    sparksPerSecondMax: (() => {
      let most = 0;
      for (const t of sparks)
        most = Math.max(most, sparks.filter((u) => u >= t && u < t + 1).length);
      return most;
    })(),
    starts,
    entries,
    strongStarts,
    firstStart,
  };
  const data = {
    fps,
    duration: round(duration, 3),
    bandsHz: BANDS.map((band) => band.slice()),
    beat,
    starts,
    strongStarts,
    firstStart,
    sparks,
    kick: kickBytes,
    bands: levels.map(bytes),
  };
  return { data, report };
}

// ── The command ──────────────────────────────────────────────────────────

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SONG = path.join(ROOT, 'public/intro/media/loading.mp3');
export const OUTPUT = path.join(ROOT, 'src/intro/data/song.json');

/** The ffmpeg to use: FFMPEG, the PATH, then the usual Homebrew places. */
export function findFfmpeg(env = process.env) {
  const tries = [
    env.FFMPEG,
    'ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ].filter(Boolean);
  for (const candidate of tries) {
    const probe = spawnSync(candidate, ['-version'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

/** The song as mono samples at SAMPLE_RATE (Float32Array). */
export function decode(file, ffmpeg) {
  const result = spawnSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-f',
      'f32le',
      '-',
    ],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  if (result.status !== 0)
    throw new Error(
      `ffmpeg could not decode ${file}: ${String(result.stderr || '').trim()}`,
    );
  const buffer = result.stdout;
  return new Float32Array(
    buffer.buffer,
    buffer.byteOffset,
    Math.floor(buffer.byteLength / 4),
  );
}

/** The JSON as the project's formatter writes it (one key per line, numbers filled). */
async function formatted(data) {
  const text = `${JSON.stringify(data)}\n`;
  try {
    const prettier = await import('prettier');
    return await prettier.format(text, { parser: 'json' });
  } catch {
    return `${JSON.stringify(data, null, 1)}\n`;
  }
}

async function main(argv) {
  // --report <file>: also write what was found as JSON.
  const at = argv.indexOf('--report');
  const reportFile = at >= 0 ? argv[at + 1] : null;
  const rest = at >= 0 ? argv.filter((_, i) => i !== at && i !== at + 1) : argv;
  const file = path.resolve(rest[0] || DEFAULT_SONG);
  if (!existsSync(file)) {
    console.error(
      `No song at ${file}. The song is not in git: put it there (see docs/INTRO.md) or name the file.`,
    );
    return 1;
  }
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) {
    console.error(
      'ffmpeg was not found (looked on the PATH, in /opt/homebrew/bin and /usr/local/bin). Install it (brew install ffmpeg) or set FFMPEG to its path.',
    );
    return 1;
  }
  const samples = decode(file, ffmpeg);
  if (samples.length < SAMPLE_RATE * 2) {
    console.error(`${file}: less than two seconds of sound.`);
    return 1;
  }
  const started = Date.now();
  const { data, report } = analyse(samples);
  data.source = { file: path.basename(file), bytes: statSync(file).size };
  writeFileSync(OUTPUT, await formatted(data));
  console.log(
    `Wrote ${path.relative(ROOT, OUTPUT)} in ${Date.now() - started} ms.`,
  );
  console.log(
    `Tempo ${report.beat.bpm} BPM, first beat at ${report.beat.firstAt} s, ${report.beat.beatsPerBar} beats per bar (the bar starts on beat ${report.downbeat + 1}).`,
  );
  console.log('Share of time above half scale (first 20 s, whole song):');
  for (const band of report.bands)
    console.log(
      `  ${band.band.padEnd(14)} ${band.aboveHalfFirst20s.toFixed(3)}  ${band.aboveHalf.toFixed(3)}`,
    );
  console.log(
    `  kick           ${report.kick.aboveHalfFirst20s.toFixed(3)}  ${report.kick.aboveHalf.toFixed(3)}`,
  );
  for (const [label, part] of [
    ['first 20 s', report.offGridMs.first20s],
    ['after 20 s', report.offGridMs.after20s],
  ])
    if (part)
      console.log(
        `Kick peaks, ${label}: ${part.peaks}; mean distance to the beat grid ${part.mean} ms; ${Math.round(part.onBeat * 100)} % on a beat (within 60 ms), those ${part.meanOnBeat} ms off.`,
      );
  console.log(
    `Sparks: ${report.sparks} (at most ${report.sparksPerSecondMax} in any second).`,
  );
  console.log(
    `Entry points (every ${SETTINGS.barsPerStart} bars): ${report.starts.join(', ')}`,
  );
  console.log(
    'Beats with a kick in the 8 s after each entry point (strong from 60 %):',
  );
  for (const entry of report.entries)
    console.log(
      `  ${String(entry.at).padEnd(8)} ${entry.kicks} of ${entry.beats}${entry.strong ? '  strong' : ''}`,
    );
  console.log(
    report.firstStart === null
      ? 'No strong entry point: the first start begins at the top, and every entry point is used.'
      : `The first start enters the song at ${report.firstStart} s; the starts after it go over the strong entry points ${report.strongStarts.join(', ')}.`,
  );
  if (reportFile)
    writeFileSync(reportFile, `${JSON.stringify(report, null, 1)}\n`);
  return 0;
}

const invoked = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;
if (import.meta.url === invoked) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
