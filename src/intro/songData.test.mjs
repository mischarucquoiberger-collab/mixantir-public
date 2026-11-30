import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BANDS,
  FPS,
  SAMPLE_RATE,
  SETTINGS,
  analyse,
  bandPowers,
  barStarts,
  fft,
  findBeat,
  follow,
  frameCount,
  lowEnvelope,
  lowOnsets,
  normaliseBand,
  sparkTimes,
} from '../../scripts/make-intro-song-data.mjs';
import { TIMES } from './sequence.js';
import {
  fastStartLit,
  halvesApart,
  normalizeSongData,
  normalizeSongLook,
} from './songLook.js';
import { kicksOnBeats, songEntry, songPlaceAfter } from './songSound.js';

const close = (actual, expected, within, what) =>
  assert.ok(
    Math.abs(actual - expected) <= within,
    `${what}: ${actual} is not within ${within} of ${expected}`,
  );

/** A deterministic noise source (the same every run). */
function noise(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  };
}

test('the FFT gives the known spectrum of a short signal', () => {
  const re = Float64Array.from([1, 2, 3, 4]);
  const im = new Float64Array(4);
  fft(re, im);
  [10, -2, -2, -2].forEach((v, k) => close(re[k], v, 1e-12, `re ${k}`));
  [0, 2, 0, -2].forEach((v, k) => close(im[k], v, 1e-12, `im ${k}`));
  assert.throws(() => fft(new Float64Array(6), new Float64Array(6)));
});

test('a sine lands in its own bin, and its energy is kept (Parseval)', () => {
  const n = 1024;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) re[i] = Math.sin((2 * Math.PI * 37 * i) / n);
  let timeEnergy = 0;
  for (const v of re) timeEnergy += v * v;
  fft(re, im);
  const power = Array.from(re, (r, k) => r * r + im[k] * im[k]);
  const loudest = power.indexOf(Math.max(...power.slice(0, n / 2)));
  assert.equal(loudest, 37);
  close(power[n - 37], power[37], 1e-6, 'the mirror bin');
  const freqEnergy = power.reduce((a, b) => a + b, 0) / n;
  close(freqEnergy, timeEnergy, 1e-6, 'energy');
});

test('each band hears its own frequencies', () => {
  const seconds = 1;
  const tones = [45, 90, 180, 360, 700, 1600, 4000, 9000];
  tones.forEach((hz, band) => {
    const samples = new Float32Array(SAMPLE_RATE * seconds);
    for (let i = 0; i < samples.length; i += 1)
      samples[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE);
    const powers = bandPowers(samples, {
      size: band < SETTINGS.lowBands ? SETTINGS.lowWindow : SETTINGS.window,
    });
    const middle = Math.floor(powers[0].length / 2);
    const levels = powers.map((db) => db[middle]);
    assert.equal(
      levels.indexOf(Math.max(...levels)),
      band,
      `${hz} Hz belongs to ${BANDS[band].join('-')} Hz`,
    );
    // A half-scale sine reads about -6 dB in its band.
    close(levels[band], -6, 4, `${hz} Hz level`);
  });
});

test('the fall reaches a tenth in the release time; the attack is at once', () => {
  const values = new Array(40).fill(0);
  values[5] = 1;
  const out = follow(values, { fps: 30, releaseS: 0.2 });
  assert.equal(out[5], 1);
  close(out[5 + 6], 0.1, 1e-9, 'after 0.2 s');
  assert.ok(out[6] < 1 && out[6] > 0.6);
});

test('a quiet stretch reaches full scale like a loud one; silence stays at 0', () => {
  // dB per frame: 10 s quiet (-30 dB) with a hit every second, 10 s loud
  // (-10 dB) with the same hits, then 5 s of a noise floor 70 dB under the
  // song, with hits of its own.
  const random = noise(7);
  const db = [];
  for (let s = 0; s < 25; s += 1)
    for (let f = 0; f < FPS; f += 1) {
      const base = s < 10 ? -30 : s < 20 ? -10 : -80;
      const hit = f === 0 ? 9 : 0;
      db.push(base + hit + random() * 1.5);
    }
  const level = normaliseBand(Float64Array.from(db));
  const hitsQuiet = [];
  const hitsLoud = [];
  for (let s = 1; s < 9; s += 1) hitsQuiet.push(level[s * FPS]);
  for (let s = 11; s < 19; s += 1) hitsLoud.push(level[s * FPS]);
  for (const v of [...hitsQuiet, ...hitsLoud])
    assert.ok(v > 0.9, `a hit reaches full scale (${v})`);
  // Between hits the level rests low, in both stretches alike.
  const rest = (s) => level[s * FPS + 15];
  for (const s of [3, 13]) assert.ok(rest(s) > 0.1 && rest(s) < 0.55);
  // The silent stretch is not blown up from its noise.
  for (let i = 21 * FPS; i < 25 * FPS; i += 1) assert.equal(level[i], 0);
});

test('the beat of clicks at 120 per minute is found, with its first beat', () => {
  const seconds = 24;
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  const random = noise(3);
  for (let i = 0; i < samples.length; i += 1) samples[i] = 0.01 * random();
  // A low thump (60 Hz, 80 ms, fading) on every beat from 0.25 s.
  for (let t = 0.25; t < seconds - 0.2; t += 0.5) {
    const at = Math.round(t * SAMPLE_RATE);
    for (let k = 0; k < 0.08 * SAMPLE_RATE; k += 1)
      samples[at + k] +=
        0.8 *
        Math.exp(-k / (0.025 * SAMPLE_RATE)) *
        Math.sin((2 * Math.PI * 60 * k) / SAMPLE_RATE);
  }
  const onsets = lowOnsets(lowEnvelope(samples), { rate: 200 });
  const beat = findBeat(onsets, { rate: 200, duration: seconds });
  close(beat.bpm, 120, 0.3, 'bpm');
  close(beat.firstAt, 0.25, 0.015, 'first beat');
});

test('sparks: the strongest third of the clear rises of the top band, never two within one beat', () => {
  const frames = 10 * FPS;
  const db = new Float64Array(frames).fill(-30);
  // A rise every 9 frames (0.3 s), each a little stronger than the last:
  // 33 onsets; the strongest third are the last 11, 0.3 s apart, so one
  // beat of 0.5 s keeps every other one of them.
  const onsets = [];
  for (let i = 3, k = 0; i < frames - 3; i += 9, k += 1) {
    db[i] = -22 + k * 0.2;
    onsets.push(i / FPS);
  }
  const level = new Float64Array(frames).fill(1);
  const times = sparkTimes(db, level, {
    riseDb: 6,
    gapS: 0.25,
    share: 1 / 3,
    beatS: 0.5,
  });
  const third = onsets.slice(-Math.ceil(onsets.length / 3));
  assert.ok(times.length >= 5 && times.length <= third.length, `${times}`);
  for (const t of times)
    assert.ok(
      third.some((u) => Math.abs(u - t) < 1e-6),
      `${t} is among the strongest third`,
    );
  for (let i = 1; i < times.length; i += 1)
    assert.ok(times[i] - times[i - 1] >= 0.5 - 1e-6, 'one beat apart');
  // Without a beat: still the strongest third, at least gapS apart.
  const loose = sparkTimes(db, level, { riseDb: 6, gapS: 0.25, share: 1 / 3 });
  assert.equal(loose.length, third.length);
  // A band that is not there (level 0) throws none.
  assert.deepEqual(
    sparkTimes(db, new Float64Array(frames), { riseDb: 6, gapS: 0.25 }),
    [],
  );
});

/** Direction changes per second where both steps are larger than 0.06 of full scale. */
function trembling(curve, from, to) {
  let changes = 0;
  for (let i = from + 1; i < to - 1; i += 1) {
    const a = (curve[i] - curve[i - 1]) / 255;
    const b = (curve[i + 1] - curve[i]) / 255;
    if (
      Math.abs(a) > 0.06 &&
      Math.abs(b) > 0.06 &&
      Math.sign(a) !== Math.sign(b)
    )
      changes += 1;
  }
  return changes / ((to - from) / FPS);
}

test('a steady low note gives a steady light: the bands below 1 kHz do not tremble (SPEC 12.10 point 3)', () => {
  // A held low note (harmonics of f0 up to 2 kHz): its own period beats
  // against 30 values a second in a short window.
  for (const f0 of [35, 41]) {
    const seconds = 10;
    const samples = new Float32Array(SAMPLE_RATE * seconds);
    const random = noise(5);
    for (let k = 1; k * f0 < 2000; k += 1) {
      const phase = random() * 6.28;
      for (let i = 0; i < samples.length; i += 1)
        samples[i] +=
          (0.25 / k) *
          Math.sin((2 * Math.PI * k * f0 * i) / SAMPLE_RATE + phase);
    }
    for (let i = 0; i < samples.length; i += 1) samples[i] += 0.002 * random();
    const { data } = analyse(samples);
    for (let band = 0; band < 5; band += 1)
      assert.ok(
        trembling(data.bands[band], FPS, 9 * FPS) < 1,
        `${f0} Hz: band ${BANDS[band].join('-')} Hz changes direction ${trembling(data.bands[band], FPS, 9 * FPS)} times a second`,
      );
  }
});

test('entry points lie on bar starts, every fourth bar, never in the last 12 s', () => {
  const beat = { bpm: 120, firstAt: 0.3, beatsPerBar: 4, firstBarAt: 0.3 };
  const duration = 80;
  // The loudness jumps at 32.3 s (a phrase line): the phrase starts follow it.
  const loudness = new Float64Array(duration * FPS);
  for (let i = 0; i < loudness.length; i += 1)
    loudness[i] = i / FPS >= 32.3 ? -10 : -30;
  const starts = barStarts(beat, loudness, {
    duration,
    barsPerStart: 4,
    endGuardS: 12,
  });
  assert.ok(starts.length >= 6);
  for (const t of starts) {
    const bars = (t - 0.3) / 2;
    close(bars, Math.round(bars), 1e-6, `${t} is a bar start`);
    assert.equal(Math.round(bars) % 4, 0, `${t} is every fourth bar`);
    assert.ok(t <= duration - 12);
  }
  assert.ok(starts.includes(32.3));
});

test('the strong entry points and the first start: where the song has a beat (SPEC 12.10 point 1)', () => {
  // 48 s: a held chord for 24 s, then the chord with a kick on every beat.
  const seconds = 48;
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  const random = noise(13);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / SAMPLE_RATE;
    samples[i] =
      0.15 * Math.sin(2 * Math.PI * 220 * t) +
      0.1 * Math.sin(2 * Math.PI * 330 * t) +
      0.003 * random();
  }
  for (let t = 24.1; t < seconds - 0.2; t += 0.5) {
    const at = Math.round(t * SAMPLE_RATE);
    for (let k = 0; k < 0.1 * SAMPLE_RATE; k += 1)
      samples[at + k] +=
        0.8 *
        Math.exp(-k / (0.03 * SAMPLE_RATE)) *
        Math.sin((2 * Math.PI * 55 * k) / SAMPLE_RATE);
  }
  const { data, report } = analyse(samples);
  assert.ok(data.starts.length >= 3, `${data.starts}`);
  assert.ok(data.strongStarts.length >= 1, `${data.strongStarts}`);
  for (const t of data.strongStarts) {
    assert.ok(data.starts.includes(t), `${t} is an entry point`);
    assert.ok(t >= 24 - 0.1, `${t} lies where the kicks are`);
  }
  for (const t of data.starts.filter((u) => u < 16))
    assert.ok(!data.strongStarts.includes(t), `${t} is in the quiet part`);
  assert.equal(data.firstStart, data.strongStarts[0]);
  assert.deepEqual(report.strongStarts, data.strongStarts);
});

test('a song without any beat to enter: no strong entry point, the first start at the top', () => {
  const seconds = 30;
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  for (let i = 0; i < samples.length; i += 1)
    samples[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE);
  const { data } = analyse(samples);
  assert.deepEqual(data.strongStarts, []);
  assert.equal(data.firstStart, null);
});

test('the whole analysis: the shape of song.json on a made-up song', () => {
  const seconds = 12;
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  const random = noise(11);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const beat = (t - 0.1) % 0.5;
    samples[i] =
      0.2 * Math.sin(2 * Math.PI * 220 * t) +
      (beat >= 0 && beat < 0.08
        ? 0.7 * Math.exp(-beat / 0.025) * Math.sin(2 * Math.PI * 55 * beat)
        : 0) +
      (beat >= 0.25 && beat < 0.29 ? 0.3 * random() : 0);
  }
  const { data, report } = analyse(samples);
  const frames = frameCount(samples.length);
  assert.equal(data.fps, 30);
  assert.equal(data.bands.length, 8);
  for (const band of data.bands) {
    assert.equal(band.length, frames);
    assert.ok(band.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));
  }
  assert.equal(data.kick.length, frames);
  close(data.beat.bpm, 120, 0.5, 'bpm');
  assert.equal(data.beat.beatsPerBar, 4);
  assert.equal(report.bands.length, 8);
  // The kick moves with the beat.
  assert.ok(Math.max(...data.kick) > 200);
});

test('the song.json in the project is whole', () => {
  const song = JSON.parse(
    readFileSync(new URL('./data/song.json', import.meta.url), 'utf8'),
  );
  const frames = Math.ceil(song.duration * song.fps);
  assert.equal(song.fps, 30);
  assert.ok(Math.abs(song.bands[0].length - frames) <= 1);
  assert.equal(song.bands.length, 8);
  for (const band of song.bands) assert.equal(band.length, song.kick.length);
  assert.ok(song.beat.bpm >= 60 && song.beat.bpm <= 200);
  assert.deepEqual(song.bandsHz, BANDS);
  const bar = (60 / song.beat.bpm) * song.beat.beatsPerBar;
  const beats =
    (song.beat.firstBarAt - song.beat.firstAt) / (60 / song.beat.bpm);
  assert.ok(
    Math.abs(beats - Math.round(beats)) < 0.01,
    'the bar starts on a beat',
  );
  for (const t of song.starts) {
    const bars = (t - song.beat.firstBarAt) / bar;
    assert.ok(Math.abs(bars - Math.round(bars)) * bar < 0.01, `${t}`);
    assert.ok(t <= song.duration - 12);
  }
  for (const t of song.sparks)
    assert.ok(song.sparks.filter((u) => u >= t && u < t + 1).length <= 4);
});

// SPEC 12.10 point 2: the check that would have caught the beatless first
// start. For the entry a first start uses, and for every entry point of the
// walk from start to start, the stretch in which a fast start has the
// letters lit holds at least two kicks on the beat and a moment where the
// left and the right half of the name differ by more than 0.3.

const LOOK_TABLE = JSON.parse(
  readFileSync(new URL('./data/look.json', import.meta.url), 'utf8'),
);
const FAST = {
  lightMs: Math.min(TIMES.lightMs, TIMES.letteringMs),
  minMs: TIMES.minTakeoverMs,
  expectMs: TIMES.expectMs,
  rampMs: TIMES.rampMs,
};

test("a fast start's lit stretch: the letters fully lit from early in the loading page to the finale", () => {
  const look = normalizeSongLook(LOOK_TABLE.song);
  const lit = fastStartLit(look, FAST);
  assert.ok(lit.fromS > 0.3 && lit.fromS < 3, `from ${lit.fromS}`);
  close(lit.toS, TIMES.minTakeoverMs / 1000, 0.05, 'the finale');
  assert.ok(lit.toS - lit.fromS >= 1.5, 'at least a second and a half');
});

test('the halves of the name: left (M I X A) against right (N T I R), as the letters show them', () => {
  const frames = 60;
  const flat = (v) => new Array(frames).fill(v);
  const data = {
    fps: FPS,
    duration: 2,
    bands: [
      flat(255),
      flat(255),
      flat(255),
      flat(255),
      flat(0),
      flat(0),
      flat(0),
      flat(0),
    ],
  };
  const look = normalizeSongLook({});
  close(halvesApart(data, look, 0.5, 1.5), 1, 1e-9, 'all against nothing');
  const even = { ...data, bands: data.bands.map(() => flat(128)) };
  close(halvesApart(even, look, 0.5, 1.5), 0, 1e-9, 'all alike');
});

test('every entry a start can take holds kicks on the beat and a name that plays left against right', () => {
  const data = normalizeSongData(
    JSON.parse(
      readFileSync(new URL('./data/song.json', import.meta.url), 'utf8'),
    ),
  );
  const look = normalizeSongLook(LOOK_TABLE.song);
  const lit = fastStartLit(look, FAST);
  // The walk of a fast start: heard until the finale, then the fade-out.
  const heardS = lit.toS;
  const fadeMs = Math.min(8000, Math.max(2200, 10000 - heardS * 1000));
  const entries = new Set();
  let place = null;
  for (let i = 0; i < 12; i += 1) {
    const at = songEntry({
      place,
      starts: data.starts,
      strong: data.strongStarts,
      first: data.firstStart,
      duration: data.duration,
      nearEndS: 12,
    });
    entries.add(at);
    place = songPlaceAfter({
      atS: at + heardS,
      fadeMs,
      duration: data.duration,
    });
  }
  const first = songEntry({
    place: null,
    starts: data.starts,
    strong: data.strongStarts,
    first: data.firstStart,
    duration: data.duration,
  });
  assert.ok(entries.has(first));
  for (const at of entries) {
    const from = at + lit.fromS;
    const to = at + lit.toS;
    const { kicks } = kicksOnBeats(data, from, to);
    const apart = halvesApart(data, look, from, to);
    assert.ok(
      kicks >= 2 && apart > 0.3,
      `entry ${at} s (lit ${from.toFixed(2)} to ${to.toFixed(2)} s): ${kicks} kicks on the beat, halves at most ${apart.toFixed(2)} apart`,
    );
  }
});
