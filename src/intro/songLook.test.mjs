import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BAND_COUNT,
  DEFAULT_SONG_LOOK,
  gateKeyframes,
  igniteTimes,
  kickKeyframes,
  letterBands,
  normalizeSongData,
  normalizeSongLook,
  simplify,
  sparkKeyframes,
  stretchKeyframes,
  sparksOf,
  thumpKeyframes,
  voiceFactor,
  voiceKeyframes,
  voiceLevels,
} from './songLook.js';

const close = (actual, expected, within) =>
  assert.ok(
    Math.abs(actual - expected) <= within,
    `${actual} is not within ${within} of ${expected}`,
  );

const read = (name) =>
  JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));

/** A keyframe list's value at an offset, linear between keyframes. */
function at(keyframes, offset, key) {
  const value = (frame) =>
    key === 'scaleY'
      ? Number(/scale\(1, ([\d.]+)\)/.exec(frame.transform)[1])
      : frame[key];
  for (let i = 1; i < keyframes.length; i += 1) {
    const a = keyframes[i - 1];
    const b = keyframes[i];
    if (offset <= b.offset) {
      const u =
        b.offset === a.offset ? 1 : (offset - a.offset) / (b.offset - a.offset);
      return value(a) + (value(b) - value(a)) * u;
    }
  }
  return value(keyframes[keyframes.length - 1]);
}

test('song.json in the project drives the light: eight bands, a kick, a beat', () => {
  const song = normalizeSongData(read('song.json'));
  assert.ok(song);
  assert.equal(song.bands.length, BAND_COUNT);
  for (const band of song.bands) assert.equal(band.length, song.kick.length);
  assert.ok(song.beat.bpm >= 60 && song.beat.bpm <= 200);
  assert.ok(Math.abs(song.duration * song.fps - song.kick.length) <= 1);
  assert.ok(song.sparks.length > 10);
});

test('song data that cannot drive anything gives null (the plain song)', () => {
  const good = read('song.json');
  for (const raw of [
    null,
    'x',
    {},
    { ...good, bands: good.bands.slice(0, 7) },
    { ...good, kick: good.kick.slice(1) },
    { ...good, fps: 0 },
    { ...good, bands: [...good.bands.slice(0, 7), ['a', 'b']] },
    { ...good, duration: good.duration + 5 },
  ])
    assert.equal(normalizeSongData(raw), null);
  // A beat that makes no sense is dropped; the rest still drives the light.
  const noBeat = normalizeSongData({ ...good, beat: { bpm: 0 } });
  assert.ok(noBeat);
  assert.equal(noBeat.beat, null);
});

test('the strong entry points travel with the data: only entry points of the song, firstStart among them', () => {
  const good = read('song.json');
  const base = { ...good, starts: [0.048, 8.048, 32.05, 40.051] };
  const data = normalizeSongData({
    ...base,
    strongStarts: [40.051, 32.05, 9, 'x', -1],
    firstStart: 32.05,
  });
  // Sorted, and only times that are entry points.
  assert.deepEqual(data.strongStarts, [32.05, 40.051]);
  assert.equal(data.firstStart, 32.05);
  // A firstStart that is not one of them: the first strong one.
  assert.equal(
    normalizeSongData({ ...base, strongStarts: [40.051], firstStart: 0 })
      .firstStart,
    40.051,
  );
  // None (an older song.json, or a song without a strong entry point).
  const none = normalizeSongData({ ...base, strongStarts: undefined });
  assert.deepEqual(none.strongStarts, []);
  assert.equal(none.firstStart, null);
});

test('which letter gets which band: M the lowest, R the highest', () => {
  assert.deepEqual(letterBands(8), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(letterBands(5), [0, 2, 4, 5, 7]);
  assert.deepEqual(letterBands(1), [0]);
  assert.deepEqual(letterBands(0), []);
  const ten = letterBands(10);
  assert.equal(ten[0], 0);
  assert.equal(ten[9], 7);
  for (let i = 1; i < ten.length; i += 1) assert.ok(ten[i] >= ten[i - 1]);
});

test('the light never steps further than the look allows from frame to frame', () => {
  const curve = [0, 255, 0, 255, 255, 0, 0, 0, 128, 0, 255];
  const levels = voiceLevels(curve, { maxRise: 0.34, maxFall: 0.12 });
  for (let i = 1; i < levels.length; i += 1) {
    const step = levels[i] - levels[i - 1];
    assert.ok(step <= 0.34 + 1e-12 && step >= -0.12 - 1e-12, `step ${step}`);
  }
  assert.ok(levels.every((v) => v >= 0 && v <= 1));
  // It follows a slow curve exactly.
  const slow = Array.from({ length: 30 }, (_, i) => i * 4);
  assert.deepEqual(
    voiceLevels(slow, { maxRise: 0.34, maxFall: 0.12 }).map((v) =>
      Math.round(v * 255),
    ),
    slow,
  );
});

test('simplify keeps the line within its tolerance', () => {
  const values = Array.from({ length: 300 }, (_, i) =>
    i < 100
      ? 0.3
      : i < 200
        ? 0.3 + (i - 100) * 0.005
        : Math.sin(i / 7) * 0.4 + 0.5,
  );
  const kept = simplify(values, 0.01);
  assert.equal(kept[0], 0);
  assert.equal(kept[kept.length - 1], values.length - 1);
  assert.ok(kept.length < values.length / 2);
  for (let i = 0; i < values.length; i += 1) {
    const k = kept.findIndex((j) => j >= i);
    if (kept[k] === i) continue;
    const a = kept[k - 1];
    const b = kept[k];
    const line = values[a] + ((values[b] - values[a]) * (i - a)) / (b - a);
    assert.ok(Math.abs(line - values[i]) <= 0.01 + 1e-12, `at ${i}`);
  }
  // At least one point every 60 frames, so a long flat stretch is no problem.
  for (let k = 1; k < kept.length; k += 1)
    assert.ok(kept[k] - kept[k - 1] <= 61);
});

test('curve to keyframes: the song is one iteration, the light between weakest and strongest', () => {
  const song = normalizeSongData(read('song.json'));
  const look = normalizeSongLook({});
  const layer = look.voices.layers[0];
  const levels = voiceLevels(song.bands[0], look.voices);
  const { duration, keyframes } = voiceKeyframes(levels, {
    fps: song.fps,
    duration: song.duration,
    opacity: layer.opacity,
    gamma: layer.gamma,
    tolerance: look.voices.tolerance,
  });
  assert.equal(duration, Math.round(song.duration * 1000));
  assert.equal(keyframes[0].offset, 0);
  assert.equal(keyframes[keyframes.length - 1].offset, 1);
  for (let i = 1; i < keyframes.length; i += 1)
    assert.ok(keyframes[i].offset > keyframes[i - 1].offset);
  for (const frame of keyframes) {
    assert.ok(frame.opacity >= layer.opacity[0] - 1e-9);
    assert.ok(frame.opacity <= layer.opacity[1] + 1e-9);
  }
  // Every frame of the song: the keyframes stay within the tolerance of the
  // level, and no step from one frame to the next is larger than the look
  // allows (scaled to the layer's range).
  const range = layer.opacity[1] - layer.opacity[0];
  let last = null;
  for (let i = 0; i < levels.length; i += 1) {
    const offset = i / (song.duration * song.fps);
    const shown = at(keyframes, offset, 'opacity');
    const want = layer.opacity[0] + range * levels[i] ** layer.gamma;
    assert.ok(
      Math.abs(shown - want) <= range * look.voices.tolerance + 1e-3,
      `frame ${i}`,
    );
    if (last !== null) {
      const step = shown - last;
      assert.ok(
        step <= range * look.voices.maxRise + 2e-3 &&
          step >= -range * look.voices.maxFall - 2e-3,
        `frame ${i}: step ${step}`,
      );
    }
    last = shown;
  }
  // Fewer keyframes than frames (the straight stretches are left out).
  assert.ok(keyframes.length < levels.length);
  // The stretch: 1 at rest, at most 1 + stretch, following the level.
  const stretch = stretchKeyframes(levels, {
    fps: song.fps,
    duration: song.duration,
    stretch: look.voices.stretch,
    tolerance: look.voices.tolerance,
  });
  assert.equal(stretch.duration, duration);
  for (const frame of stretch.keyframes) {
    const sy = at([frame], 0, 'scaleY');
    assert.ok(sy >= 1 && sy <= 1 + look.voices.stretch + 1e-9);
  }
  const loud = levels.indexOf(Math.max(...levels));
  close(
    at(stretch.keyframes, loud / (song.duration * song.fps), 'scaleY'),
    1 + look.voices.stretch * levels[loud],
    look.voices.stretch * look.voices.tolerance + 1e-6,
  );
});

test('a layer with a higher gamma gets light only in the loud moments', () => {
  const levels = [0, 0.25, 0.5, 0.75, 1];
  const hot = voiceKeyframes(levels, {
    fps: 1,
    duration: 4,
    opacity: [0, 1],
    gamma: 2,
  }).keyframes;
  assert.deepEqual(
    hot.map((frame) => frame.opacity),
    [0, 0.0625, 0.25, 0.5625, 1],
  );
});

test('the white-hot layer rises no faster than the look allows after its gamma either (SPEC 12.10 point 8: no step over a quarter of the range)', () => {
  // A letter's level jumps from half to full in one frame (allowed by
  // maxRise 0.5); squared, its opacity would jump by three quarters.
  const levels = [0.5, 1, 1, 1, 0.9, 0.8];
  const hot = voiceKeyframes(levels, {
    fps: 1,
    duration: 5,
    opacity: [0, 1],
    gamma: 2,
    maxRise: 0.5,
  }).keyframes.map((frame) => frame.opacity);
  for (let i = 1; i < hot.length; i += 1)
    assert.ok(hot[i] - hot[i - 1] <= 0.5 + 1e-9, `rise ${hot[i] - hot[i - 1]}`);
  assert.equal(hot[0], 0.25);
  assert.equal(Math.max(...hot), 1, 'it still reaches its top');
  // Falls are the level's own.
  assert.ok(Math.abs(hot[4] - 0.81) < 1e-9);
});

test('the thump swells by the look scale on a full kick and rests at 1', () => {
  const kick = [0, 255, 128, 0];
  const { keyframes, duration } = thumpKeyframes(kick, {
    fps: 1,
    duration: 3,
    scale: 0.01,
  });
  assert.equal(duration, 3000);
  assert.deepEqual(
    keyframes.map((frame) => frame.transform),
    ['scale(1)', 'scale(1.01)', 'scale(1.00502)', 'scale(1)'],
  );
});

test('the swell rises no faster than the look allows (SPEC 12.10 point 8)', () => {
  const kick = [0, 255, 255, 255, 128, 0];
  const swell = thumpKeyframes(kick, {
    fps: 1,
    duration: 5,
    scale: 0.01,
    maxRise: 0.34,
  }).keyframes.map((frame) =>
    Number(/scale\(([\d.]+)\)/.exec(frame.transform)[1]),
  );
  for (let i = 1; i < swell.length; i += 1)
    assert.ok(
      swell[i] - swell[i - 1] <= 0.0034 + 1e-9,
      `rise ${swell[i] - swell[i - 1]}`,
    );
  assert.ok(
    Math.abs(Math.max(...swell) - 1.01) < 1e-9,
    'it still swells fully',
  );
});

test('sparks: left and right in turn; each flashes and runs out; dark between', () => {
  const times = [1, 2, 3, 4];
  assert.deepEqual(sparksOf(times, 'left'), [1, 3]);
  assert.deepEqual(sparksOf(times, 'right'), [2, 4]);
  const frames = sparkKeyframes([1, 3], {
    duration: 10,
    runMs: 400,
    travel: 0.8,
    ratio: 5,
    outward: -1,
    peak: 0.9,
  });
  for (let i = 1; i < frames.length; i += 1)
    assert.ok(frames[i].offset > frames[i - 1].offset);
  assert.equal(frames[0].opacity, 0);
  assert.equal(frames[frames.length - 1].opacity, 0);
  // Out between the sparks, bright just after each.
  assert.equal(at(frames, 0.2, 'opacity'), 0);
  assert.equal(at(frames, 0.25, 'opacity'), 0);
  assert.ok(at(frames, 0.1 + 0.03 / 10, 'opacity') > 0.7);
  assert.ok(at(frames, 0.3 + 0.03 / 10, 'opacity') > 0.7);
  // The left wing's spark runs to the left, as far as 0.8 of the wing (5
  // of its own widths).
  const shifts = frames.map((f) =>
    Number(/translateX\((-?[\d.]+)%\)/.exec(f.transform)[1]),
  );
  assert.ok(Math.min(...shifts) === -400);
  assert.ok(Math.max(...shifts) <= 0);
  // A spark too close to the song's end is left out.
  assert.equal(
    sparkKeyframes([9.9], {
      duration: 10,
      runMs: 400,
      travel: 1,
      ratio: 1,
      outward: 1,
      peak: 1,
    }).length,
    2,
  );
});

test('the progress factor: no letter light at progress 0, full from about 0.4', () => {
  const look = normalizeSongLook({});
  assert.equal(voiceFactor(look, 0), 0);
  assert.equal(voiceFactor(look, 0.05), 0);
  assert.ok(voiceFactor(look, 0.2) > 0 && voiceFactor(look, 0.2) < 1);
  assert.equal(voiceFactor(look, 0.4), 1);
  assert.equal(voiceFactor(look, 1), 1);
  const frames = gateKeyframes(look.voices.progress, [
    { offset: 0, p: 0 },
    { offset: 0.5, p: 0.2 },
    { offset: 1, p: 0.6 },
  ]);
  assert.deepEqual(
    frames.map((f) => [f.offset, f.opacity]),
    [
      [0, 0],
      [0.5, voiceFactor(look, 0.2)],
      [1, 1],
    ],
  );
  // The sparks come only from progress 0.3.
  assert.equal(
    gateKeyframes(look.sparks.progress, [{ offset: 0, p: 0.29 }])[0].opacity,
    0,
  );
});

test('the finale: the letters ignite one after the other, M first', () => {
  const list = igniteTimes(8, { staggerMs: 45, rampMs: 280 });
  assert.equal(list.length, 8);
  assert.equal(list[0].delay, 0);
  assert.equal(list[7].delay, 315);
  for (const entry of list) assert.equal(entry.duration, 280);
});

test('the strength of the pulse, the kick light and what stays out of the swell: defaults and limits (SPEC 12.10 points 6 and 8)', () => {
  const plain = normalizeSongLook({});
  assert.equal(plain.strength, 1);
  // Where the song's light is drawn once before it is needed: the video's
  // black cut (SPEC 13.2 point 13).
  assert.equal(plain.warmAt, 20.4);
  assert.equal(normalizeSongLook({ warmAt: 12 }).warmAt, 12);
  assert.equal(normalizeSongLook({ warmAt: -2 }).warmAt, 0);
  assert.deepEqual(plain.thump.leave, ['bloom']);
  assert.ok(plain.kick.maxRise > 0 && plain.kick.maxRise <= 1);
  assert.ok(Object.keys(plain.kick.layers).length >= 1);
  assert.equal(normalizeSongLook({ strength: 2 }).strength, 1.5);
  assert.equal(normalizeSongLook({ strength: -1 }).strength, 0);
  assert.equal(normalizeSongLook({ strength: 'x' }).strength, 1);
  assert.deepEqual(
    normalizeSongLook({ thump: { leave: ['bloom', 3, 'heat'] } }).thump.leave,
    ['bloom', 'heat'],
  );
  const kick = normalizeSongLook({
    kick: { layers: { ember: 2, heat: -1, gas: 'x' }, maxRise: 0 },
  }).kick;
  assert.deepEqual(kick.layers, { ember: 1, heat: 0 });
  assert.equal(kick.maxRise, 0.05);
  // The table's own song block has them.
  const table = normalizeSongLook(read('look.json').song);
  assert.ok(table.strength > 0 && table.strength <= 1.5);
});

test('the kick light: from nothing to its gain on a kick, never rising faster than the look allows', () => {
  const kick = [0, 0, 255, 255, 200, 120, 60, 0, 0, 0];
  const { keyframes, duration } = kickKeyframes(kick, {
    fps: 10,
    duration: 1,
    gain: 0.6,
    maxRise: 0.5,
  });
  assert.equal(duration, 1000);
  const values = keyframes.map((frame) => frame.opacity);
  assert.equal(values[0], 0);
  assert.ok(Math.abs(Math.max(...values) - 0.6) < 1e-9);
  for (let i = 1; i < values.length; i += 1)
    assert.ok(
      values[i] - values[i - 1] <= 0.5 * 0.6 + 1e-9,
      'half its range a frame at most',
    );
});

test("the look table's song block: every key, the defaults for broken values", () => {
  const raw = read('look.json').song;
  assert.ok(raw, 'look.json has its song block');
  const look = normalizeSongLook(raw);
  assert.ok(look.voices.layers.length >= 1);
  for (const layer of look.voices.layers) {
    assert.ok(layer.opacity[0] <= layer.opacity[1]);
    for (const entry of layer.tiers)
      assert.match(entry.colour, /^#[0-9a-f]{6}$/);
  }
  assert.ok(look.thump.scale > 0 && look.thump.scale <= 0.05);
  // The finale's first part is stretched for the beat by 0.75 to 1.3 (SPEC
  // 12.9 point 1).
  assert.deepEqual(look.beat, { minFactor: 0.75, maxFactor: 1.3 });
  const broken = normalizeSongLook({
    voices: { stretch: 'x', layers: [{ tiers: [{ colour: 'red' }] }] },
    thump: { scale: 9 },
    sparks: { runMs: -1 },
    beat: { minFactor: 0.1, maxFactor: 'x' },
  });
  assert.deepEqual(broken.beat, { minFactor: 0.5, maxFactor: 1.3 });
  assert.deepEqual(
    normalizeSongLook({ beat: { minFactor: 1.2, maxFactor: 0.9 } }).beat,
    { minFactor: 1, maxFactor: 1 },
    'limits that rule a change out',
  );
  assert.equal(broken.voices.stretch, DEFAULT_SONG_LOOK.voices.stretch);
  assert.equal(
    broken.voices.layers[0].tiers[0].colour,
    DEFAULT_SONG_LOOK.voices.layers[0].tiers[0].colour,
  );
  assert.equal(broken.thump.scale, 0.05);
  assert.equal(broken.sparks.runMs, 60);
});

test("a letter's light stretches so little that its cut-out stays on the letter (SPEC 15.1 point 1: no dark band under the feet on a hit)", () => {
  // The light and its cut-out stretch about the letter's middle: at full
  // level the feet's edge moves by stretch * h / 2 frame px (h = 54).
  const { h } = read('look.json').wordmark;
  for (const look of [
    normalizeSongLook(read('look.json').song),
    normalizeSongLook({}),
  ]) {
    assert.equal(look.voices.stretch, 0.04);
    assert.ok((look.voices.stretch * h) / 2 <= 1.1, 'about a frame px at most');
  }
});
