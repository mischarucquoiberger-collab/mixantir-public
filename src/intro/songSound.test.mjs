// What is heard of the song (SPEC 12.5 and 12.6): the corner of the filter
// that opens with the loading, and the place the song goes on from at the
// next start. Pure functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SONG_CONTINUES,
  DEFAULT_SONG_OPENS,
  KICK_RISE,
  LATENCY_LIMIT_MS,
  SONG_PLACE_KEY,
  beatTimes,
  cornerAt,
  cornerPoints,
  kickOnBeat,
  kicksOnBeats,
  normalizeSongContinues,
  normalizeSongOpens,
  outputLag,
  parseSongPlace,
  serializeSongPlace,
  songContinuing,
  songEntry,
  songPlaceAfter,
  songWay,
  strongEntries,
  usableLatency,
} from './songSound.js';

const NYQUIST = 24000;
const near = (a, b, tolerance, message) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);

test('the key of the place in storage', () => {
  assert.equal(SONG_PLACE_KEY, 'gev:intro-song-at:v1');
});

test('the look of the filter: defaults, and broken values fall back', () => {
  assert.deepEqual(normalizeSongOpens(undefined), { ...DEFAULT_SONG_OPENS });
  assert.deepEqual(normalizeSongOpens({}), { ...DEFAULT_SONG_OPENS });
  assert.equal(DEFAULT_SONG_OPENS.fromHz, 420);
  assert.equal(DEFAULT_SONG_OPENS.openAt, 0.9);
  assert.ok(Object.isFrozen(DEFAULT_SONG_OPENS));
  const odd = normalizeSongOpens({
    fromHz: -5,
    openAt: 7,
    resonance: 'x',
    openMs: 1e9,
  });
  assert.equal(odd.fromHz, 20, 'the lowest corner is 20 Hz');
  assert.equal(odd.openAt, 1);
  assert.equal(odd.resonance, DEFAULT_SONG_OPENS.resonance);
  assert.equal(odd.openMs, 5000);
  const own = normalizeSongOpens({
    fromHz: 300,
    openAt: 0.8,
    resonance: 4,
    openMs: 250,
  });
  assert.deepEqual(own, {
    fromHz: 300,
    openAt: 0.8,
    resonance: 4,
    openMs: 250,
  });
  assert.equal(normalizeSongOpens({ openAt: 0 }).openAt, 0.05);
});

test('the corner: 420 Hz at progress 0, exponential, fully open from 0.9', () => {
  const opens = normalizeSongOpens({});
  assert.equal(cornerAt(opens, 0, NYQUIST), 420);
  assert.equal(cornerAt(opens, -1, NYQUIST), 420);
  assert.equal(cornerAt(opens, 0.9, NYQUIST), NYQUIST);
  assert.equal(cornerAt(opens, 1, NYQUIST), NYQUIST);
  assert.equal(cornerAt(opens, Number.NaN, NYQUIST), 420);
  // Exponential: halfway to 0.9 is the geometric middle.
  near(
    cornerAt(opens, 0.45, NYQUIST),
    Math.sqrt(420 * NYQUIST),
    0.001,
    'geometric middle',
  );
  // It only rises, and by the same ratio for the same step.
  let last = 0;
  for (let p = 0; p <= 1.0001; p += 0.05) {
    const hz = cornerAt(opens, p, NYQUIST);
    assert.ok(hz >= last, `rises at ${p}`);
    last = hz;
  }
  const ratio = (a, b) =>
    cornerAt(opens, b, NYQUIST) / cornerAt(opens, a, NYQUIST);
  near(ratio(0.1, 0.3), ratio(0.5, 0.7), 1e-9, 'same ratio per step');
  // A corner above the Nyquist frequency is the Nyquist frequency.
  assert.equal(
    cornerAt(normalizeSongOpens({ fromHz: 30000 }), 0.2, 16000),
    16000,
  );
});

test("the corner follows the light's own stretch: page times from its samples", () => {
  const opens = normalizeSongOpens({});
  const samples = [
    { offset: 0, p: 0 },
    { offset: 0.5, p: 0.45 },
    { offset: 1, p: 1 },
  ];
  const points = cornerPoints(opens, samples, {
    startMs: 1000,
    durationMs: 2000,
    nyquist: NYQUIST,
  });
  assert.deepEqual(
    points.map((point) => point.atMs),
    [1000, 2000, 3000],
  );
  assert.equal(points[0].hz, 420);
  near(points[1].hz, Math.sqrt(420 * NYQUIST), 0.001, 'middle');
  assert.equal(points[2].hz, NYQUIST);
  // Broken samples are left out; none at all gives none.
  assert.deepEqual(
    cornerPoints(opens, [{ offset: 'x', p: 1 }, null], {
      startMs: 0,
      durationMs: 1,
      nyquist: NYQUIST,
    }),
    [],
  );
  assert.deepEqual(
    cornerPoints(opens, null, { startMs: 0, durationMs: 1, nyquist: NYQUIST }),
    [],
  );
});

test('the continuing song: its look, with defaults', () => {
  assert.deepEqual(normalizeSongContinues(null), { ...DEFAULT_SONG_CONTINUES });
  assert.equal(DEFAULT_SONG_CONTINUES.nearEndS, 12);
  assert.equal(normalizeSongContinues({ nearEndS: 5 }).nearEndS, 5);
  assert.equal(normalizeSongContinues({ nearEndS: -1 }).nearEndS, 0);
  assert.equal(normalizeSongContinues({ nearEndS: 'x' }).nearEndS, 12);
});

const STARTS = [
  0.048, 8.048, 16.049, 24.05, 32.05, 40.051, 48.052, 56.052, 64.053,
];
const DURATION = 81.608;

test('the entry: the bar start just before the place; the top first, near the end and when unsure', () => {
  const entry = (place) =>
    songEntry({ place, starts: STARTS, duration: DURATION, nearEndS: 12 });
  // The very first start, or nothing usable: the top.
  assert.equal(entry(null), 0);
  assert.equal(entry(undefined), 0);
  assert.equal(entry(Number.NaN), 0);
  assert.equal(entry(-3), 0);
  assert.equal(entry(DURATION + 1), 0);
  // The bar start just before it.
  assert.equal(entry(10.2), 8.048);
  assert.equal(entry(8.048), 8.048);
  assert.equal(entry(8.047), 0.048);
  assert.equal(entry(33), 32.05);
  assert.equal(entry(69), 64.053);
  // Before the first bar start: the top.
  assert.equal(entry(0.03), 0);
  // Near the end (the last 12 s): from the top again.
  assert.equal(entry(DURATION - 12), 0);
  assert.equal(entry(80), 0);
  // Without entry points: the top.
  assert.equal(songEntry({ place: 33, starts: [], duration: DURATION }), 0);
  assert.equal(songEntry({ place: 33, starts: null, duration: DURATION }), 0);
  // Without a usable length: the top.
  assert.equal(songEntry({ place: 33, starts: STARTS, duration: 0 }), 0);
});

test('the place: where the song will be when its fade-out has ended (it loops)', () => {
  assert.equal(
    songPlaceAfter({ atS: 10, fadeMs: 4000, duration: DURATION }),
    14,
  );
  near(
    songPlaceAfter({ atS: 80, fadeMs: 5000, duration: DURATION }),
    80 + 5 - DURATION,
    1e-9,
    'past the end it is in the next loop',
  );
  assert.equal(songPlaceAfter({ atS: 10, fadeMs: -5, duration: DURATION }), 10);
  assert.equal(
    songPlaceAfter({ atS: Number.NaN, fadeMs: 0, duration: DURATION }),
    null,
  );
  assert.equal(songPlaceAfter({ atS: 3, fadeMs: 0, duration: 0 }), null);
});

test('over a few starts the whole song is heard: every start enters a later phrase', () => {
  // A short loading page: heard 5 s, then the fade-out of 10 s - 5 s.
  let place = null;
  const entries = [];
  for (let i = 0; i < 12; i += 1) {
    const at = songEntry({
      place,
      starts: STARTS,
      duration: DURATION,
      nearEndS: 12,
    });
    entries.push(at);
    const heardMs = 5000;
    const fadeMs = Math.min(8000, Math.max(2200, 10000 - heardMs));
    place = songPlaceAfter({
      atS: at + heardMs / 1000,
      fadeMs,
      duration: DURATION,
    });
  }
  assert.deepEqual(
    entries.slice(0, 10),
    [0, 8.048, 16.049, 24.05, 32.05, 40.051, 48.052, 56.052, 64.053, 0],
  );
});

test('the place in storage: written with the length of its song, read back only for that song', () => {
  const text = serializeSongPlace(33.333333, DURATION);
  assert.equal(text, '{"at":33.333,"of":81.608}');
  assert.equal(parseSongPlace(text, DURATION), 33.333);
  // Another song (its length differs by more than a second): not this one's place.
  assert.equal(parseSongPlace(text, 60), null);
  assert.equal(parseSongPlace(text, DURATION + 0.5), 33.333);
  for (const junk of [
    null,
    '',
    'x',
    '[]',
    '12',
    '{"at":"3","of":81.6}',
    '{"at":-1,"of":81.6}',
    '{"at":90,"of":81.6}',
    '{"of":81.6}',
    '{"at":3}',
  ])
    assert.equal(parseSongPlace(junk, DURATION), null, String(junk));
  assert.equal(serializeSongPlace(Number.NaN, DURATION), null);
  assert.equal(serializeSongPlace(3, 0), null);
});

test('which way the song is heard: Web Audio once its analyser hears it, the plain element after 500 ms of nothing', () => {
  assert.equal(songWay({ heard: true, silentMs: 0 }), 'webaudio');
  assert.equal(songWay({ heard: true, silentMs: 900 }), 'webaudio');
  assert.equal(songWay({ heard: false, silentMs: 499 }), null);
  assert.equal(songWay({ heard: false, silentMs: 500 }), 'element');
  assert.equal(
    songWay({ heard: false, silentMs: 200, limitMs: 100 }),
    'element',
  );
  assert.equal(songWay({ heard: false, silentMs: Number.NaN }), null);
});

test('one start of the continuing song: where it enters, and whether its place is kept', () => {
  const data = { duration: DURATION, starts: STARTS };
  const kept = serializeSongPlace(35.2, DURATION);
  assert.deepEqual(
    songContinuing({ data, look: {}, stored: kept, continues: true }),
    { entry: { at: 32.05, duration: DURATION }, keepPlace: DURATION },
  );
  // The very first start, storage refused (nothing read) or junk: the top.
  for (const stored of [null, 'junk', serializeSongPlace(35.2, 30)])
    assert.deepEqual(
      songContinuing({ data, look: {}, stored, continues: true }).entry,
      { at: 0, duration: DURATION },
    );
  // Switched off (songContinues false, ?song=plain), or no song data: the
  // top, and no place is kept.
  assert.deepEqual(
    songContinuing({ data, look: {}, stored: kept, continues: false }),
    { entry: null, keepPlace: null },
  );
  assert.deepEqual(
    songContinuing({ data: null, look: {}, stored: kept, continues: true }),
    { entry: null, keepPlace: null },
  );
  // The look's own nearness to the end.
  const late = serializeSongPlace(60, DURATION);
  assert.equal(
    songContinuing({
      data,
      look: { continues: { nearEndS: 25 } },
      stored: late,
      continues: true,
    }).entry.at,
    0,
  );
  assert.equal(
    songContinuing({ data, look: {}, stored: late, continues: true }).entry.at,
    56.052,
  );
});

// SPEC 12.9 point 2: the light follows what is heard. The output's latency
// comes from the context's output timestamp (the same reading the filter's
// timing uses), and only a sensible value counts.

test('outputLag: from the output timestamp, how long after it is made a sound is heard', () => {
  // The sample being heard now (page 1000 ms) left the graph at 49.97 s;
  // the graph is at 50 s: 30 ms.
  near(
    outputLag({
      stamp: { contextTime: 49.97, performanceTime: 1000 },
      contextTime: 50,
      now: 1000,
    }),
    30,
    1e-9,
    'lag',
  );
  // The stamp was taken 4 ms before now: that much less is still to come.
  near(
    outputLag({
      stamp: { contextTime: 49.97, performanceTime: 996 },
      contextTime: 50,
      now: 1000,
    }),
    26,
    1e-9,
    'older stamp',
  );
  // No timestamp yet (the context gives zeros until sound flows): null.
  for (const stamp of [
    null,
    undefined,
    {},
    { contextTime: 0, performanceTime: 0 },
    { contextTime: 0, performanceTime: 2168.9 },
    { contextTime: 0.2, performanceTime: 0 },
    { contextTime: NaN, performanceTime: 1000 },
  ])
    assert.equal(
      outputLag({ stamp, contextTime: 50, now: 1000 }),
      null,
      JSON.stringify(stamp),
    );
  assert.equal(
    outputLag({
      stamp: { contextTime: 49.97, performanceTime: 1000 },
      contextTime: NaN,
      now: 1000,
    }),
    null,
  );
});

test('usableLatency: whole milliseconds from 0 to 300; missing, not a number, negative or above 300 ms counts as 0', () => {
  assert.equal(LATENCY_LIMIT_MS, 300);
  assert.equal(usableLatency(29.6), 30);
  assert.equal(usableLatency(0), 0);
  assert.equal(usableLatency(150), 150);
  assert.equal(usableLatency(300), 300);
  for (const value of [
    null,
    undefined,
    NaN,
    Infinity,
    -0.4,
    -12,
    300.5,
    450,
    '40',
  ])
    assert.equal(usableLatency(value), 0, String(value));
});

// SPEC 12.10 point 1: the song is entered only where it has a beat. A beat
// carries a kick when the kick curve (song.json kick, 0..255) rises by more
// than 0.3 of full scale from one frame to the next at a frame within one
// frame of the beat; an entry point is strong when at least 60 % of the
// beats in the next 8 s carry one.

const FPS = 30;
const BEAT = { bpm: 120, firstAt: 0.05, beatsPerBar: 4 };
/** A kick curve with a hit (a rise to 255, then a fall) on every beat from `from` s. */
function kickCurve(seconds, from, { every = 1, skip = () => false } = {}) {
  const kick = new Array(seconds * FPS).fill(10);
  let k = 0;
  for (let t = BEAT.firstAt; t < seconds; t += 60 / BEAT.bpm, k += 1) {
    if (t < from || k % every || skip(k)) continue;
    const i = Math.round(t * FPS);
    for (let j = 0; j < 8 && i + j < kick.length; j += 1)
      kick[i + j] = Math.max(kick[i + j], Math.round(255 * 0.75 ** j));
  }
  return kick;
}

test('the beats between two times, from the beat data', () => {
  const beats = beatTimes(BEAT, 1, 3);
  assert.deepEqual(
    beats.map((t) => Math.round(t * 1000)),
    [1050, 1550, 2050, 2550],
  );
  assert.deepEqual(beatTimes(null, 0, 10), []);
  assert.deepEqual(beatTimes({ bpm: 0, firstAt: 0 }, 0, 10), []);
});

test('a beat carries a kick when the kick curve rises by more than 0.3 within a frame of it', () => {
  assert.equal(KICK_RISE, 0.3);
  const kick = kickCurve(4, 0);
  for (const t of beatTimes(BEAT, 0, 3.5))
    assert.equal(kickOnBeat(kick, FPS, t), true);
  // Half way between two beats: nothing rises there.
  assert.equal(kickOnBeat(kick, FPS, 0.3), false);
  // A rise of up to 0.3 of full scale is not more than 0.3 (76 of 255).
  const flat = new Array(60).fill(0);
  flat[30] = 76;
  assert.equal(kickOnBeat(flat, FPS, 1), false);
  flat[30] = 77;
  assert.equal(kickOnBeat(flat, FPS, 1), true);
  // A frame before or after the beat's own frame still counts; two do not.
  const early = new Array(60).fill(0);
  early[29] = 255;
  assert.equal(kickOnBeat(early, FPS, 1), true);
  const late = new Array(60).fill(0);
  late[32] = 255;
  assert.equal(kickOnBeat(late, FPS, 1), false);
  assert.equal(kickOnBeat(null, FPS, 1), false);
  assert.deepEqual(kicksOnBeats({ kick, fps: FPS, beat: BEAT }, 0, 2), {
    beats: 4,
    kicks: 4,
  });
});

test('strong entry points: at least 60 % of the beats in the next 8 s carry a kick', () => {
  // A quiet first 32 s (no kick), then a kick on every beat.
  const kick = kickCurve(80, 32);
  const starts = [0.05, 8.05, 16.05, 24.05, 32.05, 40.05, 48.05, 56.05, 64.05];
  assert.deepEqual(
    strongEntries({ kick, fps: FPS, beat: BEAT, starts }),
    [32.05, 40.05, 48.05, 56.05, 64.05],
  );
  // A kick on every other beat is 50 %: not strong. Four in five is.
  const half = kickCurve(80, 0, { every: 2 });
  assert.deepEqual(
    strongEntries({ kick: half, fps: FPS, beat: BEAT, starts }),
    [],
  );
  const most = kickCurve(80, 0, { skip: (k) => k % 5 === 4 });
  assert.equal(
    strongEntries({ kick: most, fps: FPS, beat: BEAT, starts }).length,
    starts.length,
  );
  // No beat, no kick: none.
  assert.deepEqual(strongEntries({ kick, fps: FPS, beat: null, starts }), []);
  assert.deepEqual(
    strongEntries({ kick: null, fps: FPS, beat: BEAT, starts }),
    [],
  );
});

const STRONG = [32.05, 40.051, 48.052, 56.052, 64.053];

test('the entry with strong entry points: the first start, and every start without a usable place, at firstStart', () => {
  const entry = (place, first = 32.05) =>
    songEntry({
      place,
      starts: STARTS,
      strong: STRONG,
      first,
      duration: DURATION,
      nearEndS: 12,
    });
  for (const place of [null, undefined, Number.NaN, -3, DURATION + 1])
    assert.equal(entry(place), 32.05, String(place));
  // A place in the quiet opening (kept before this change): firstStart.
  assert.equal(entry(10.2), 32.05);
  assert.equal(entry(31), 32.05);
  // The strong bar start just before the place.
  assert.equal(entry(33), 32.05);
  assert.equal(entry(42), 40.051);
  assert.equal(entry(69), 64.053);
  // Near the end: back to firstStart, not to the top.
  assert.equal(entry(DURATION - 12), 32.05);
  assert.equal(entry(80), 32.05);
  // A firstStart that is not one of the strong ones: the first strong one.
  assert.equal(entry(null, 3), 32.05);
  assert.equal(entry(null, null), 32.05);
});

test('the walk from start to start goes over the strong entry points only, and from the last back to firstStart', () => {
  let place = null;
  const entries = [];
  for (let i = 0; i < 12; i += 1) {
    const at = songEntry({
      place,
      starts: STARTS,
      strong: STRONG,
      first: 32.05,
      duration: DURATION,
      nearEndS: 12,
    });
    entries.push(at);
    const heardMs = 5000;
    const fadeMs = Math.min(8000, Math.max(2200, 10000 - heardMs));
    place = songPlaceAfter({
      atS: at + heardMs / 1000,
      fadeMs,
      duration: DURATION,
    });
  }
  assert.deepEqual(
    entries.slice(0, 11),
    [
      32.05, 40.051, 48.052, 56.052, 64.053, 32.05, 40.051, 48.052, 56.052,
      64.053, 32.05,
    ],
  );
});

test('a song without a strong entry point: everything as before (all entry points, the first start at the top)', () => {
  for (const strong of [[], null, undefined, ['x'], [-1]])
    assert.equal(
      songEntry({
        place: null,
        starts: STARTS,
        strong,
        first: null,
        duration: DURATION,
      }),
      0,
    );
  assert.equal(
    songEntry({ place: 10.2, starts: STARTS, strong: [], duration: DURATION }),
    8.048,
  );
});

test('one start of the continuing song with strong entry points', () => {
  const data = {
    duration: DURATION,
    starts: STARTS,
    strongStarts: STRONG,
    firstStart: 32.05,
  };
  // The very first start, storage refused (nothing read) or junk: firstStart.
  for (const stored of [null, 'junk', serializeSongPlace(35.2, 30)])
    assert.deepEqual(
      songContinuing({ data, look: {}, stored, continues: true }).entry,
      { at: 32.05, duration: DURATION },
    );
  assert.equal(
    songContinuing({
      data,
      look: {},
      stored: serializeSongPlace(45, DURATION),
      continues: true,
    }).entry.at,
    40.051,
  );
  // Switched off (songContinues false, ?song=plain): from the song's top.
  assert.deepEqual(
    songContinuing({ data, look: {}, stored: null, continues: false }),
    { entry: null, keepPlace: null },
  );
});
