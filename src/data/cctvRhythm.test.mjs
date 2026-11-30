// The still rhythm (server/providers/cctv/rhythm.js): when a camera's
// operator renews its picture, learned only from gaps in which no picture
// can have been missed, and when the frame broker may hold its picture.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRhythm,
  rhythmDueAt,
  rhythmPeriod,
  rhythmShouldAsk,
  noteAnswer,
  noteAsk,
  noteNewPicture,
  noteRequest,
} from '../../server/providers/cctv/rhythm.js';
import * as rhythmModule from '../../server/providers/cctv/rhythm.js';
import {
  CCTV_FRAME_UNCONDITIONAL_EVERY,
  CCTV_RHYTHM_CHAIN_GAP_MS,
  CCTV_RHYTHM_DUE_MARGIN_MS,
  CCTV_RHYTHM_HISTORY,
  CCTV_RHYTHM_MAX_PERIOD_MS,
  CCTV_RHYTHM_MIN_PERIOD_MS,
  CCTV_RHYTHM_PROBE_EVERY,
} from '../../server/providers/cctv/constants.js';

const T0 = 1_800_000_000_000;

test('the rhythm constants are the designed numbers', () => {
  assert.equal(CCTV_RHYTHM_MIN_PERIOD_MS, 10_000);
  assert.equal(CCTV_RHYTHM_MAX_PERIOD_MS, 15 * 60_000);
  assert.equal(CCTV_RHYTHM_HISTORY, 8);
  assert.equal(CCTV_RHYTHM_CHAIN_GAP_MS, 15_000);
  assert.equal(CCTV_RHYTHM_DUE_MARGIN_MS, 2000);
  assert.equal(CCTV_RHYTHM_PROBE_EVERY, 4);
  assert.equal(CCTV_FRAME_UNCONDITIONAL_EVERY, 10);
});

test('no period from a table: a camera states one only once it taught it', () => {
  // ca-d7-x1100 renewed about 122 s apart while a table said 300 s, and the
  // page said "every 5 min" (2026-11-29). There is no table any more.
  assert.equal(Object.hasOwn(rhythmModule, 'seedPeriodMs'), false);
  for (const r of [createRhythm(), createRhythm(300_000)]) {
    assert.deepEqual(rhythmPeriod(r), {
      periodMs: undefined,
      known: false,
      holds: false,
    });
    noteAnswer(r, T0);
    noteNewPicture(r, T0 - 1000, true, T0);
    assert.equal(rhythmPeriod(r).known, false);
    assert.equal(rhythmDueAt(r), undefined);
    assert.equal(rhythmShouldAsk(r, T0 + 1000), null);
  }
});

/** Answers every `everyMs` from `from` to `to`; new pictures at `pictures` (operator-dated). */
function watch(r, { from, to, everyMs, pictures, dated = true }) {
  let shown = -1;
  for (let t = from; t <= to; t += everyMs) {
    noteRequest(r, t);
    noteAnswer(r, t);
    const newest = pictures.filter((p) => p <= t).length - 1;
    if (newest > shown) {
      shown = newest;
      noteNewPicture(r, pictures[newest], dated, t);
    }
  }
}

test('a gap is learned only when both pictures are dated and no answer was paused', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 130_000,
    everyMs: 10_000,
    pictures: [T0 - 5000, T0 + 55_000, T0 + 115_000],
  });
  assert.deepEqual(rhythmPeriod(r), {
    periodMs: 60_000,
    known: true,
    holds: true,
  });
  assert.equal(rhythmDueAt(r), T0 + 175_000);
});

test('a pause of more than 15 s between answers teaches nothing', () => {
  const r = createRhythm();
  noteAnswer(r, T0);
  noteNewPicture(r, T0 - 1000, true, T0);
  noteAnswer(r, T0 + 15_001);
  noteNewPicture(r, T0 + 14_000, true, T0 + 15_001);
  assert.equal(rhythmPeriod(r).known, false);
  // Without a pause the next gap is learned.
  noteAnswer(r, T0 + 30_000);
  noteNewPicture(r, T0 + 29_000, true, T0 + 30_000);
  assert.equal(rhythmPeriod(r).periodMs, 15_000);
});

test('pictures not dated by the operator teach nothing', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 300_000,
    everyMs: 10_000,
    pictures: [T0, T0 + 60_000, T0 + 120_000],
    dated: false,
  });
  assert.equal(rhythmPeriod(r).known, false);
  assert.equal(rhythmShouldAsk(r, T0 + 130_000), null);
});

test('one picture holds nothing; a learned period holds until 2 s before due', () => {
  const r = createRhythm();
  noteAnswer(r, T0);
  noteNewPicture(r, T0 - 10_000, true, T0);
  assert.equal(rhythmShouldAsk(r, T0 + 10_000), null);
  watch(r, {
    from: T0 + 10_000,
    to: T0 + 300_000,
    everyMs: 10_000,
    pictures: [T0 - 10_000, T0 + 290_000],
  });
  assert.equal(rhythmPeriod(r).holds, true);
  assert.equal(rhythmShouldAsk(r, T0 + 587_999), false);
  assert.equal(
    rhythmShouldAsk(r, T0 + 590_000 - CCTV_RHYTHM_DUE_MARGIN_MS),
    true,
  );
});

test('a learned period under 10 s is the plain way', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 30_000,
    everyMs: 1000,
    pictures: [T0, T0 + 5000, T0 + 10_000, T0 + 15_000],
  });
  assert.deepEqual(rhythmPeriod(r), {
    periodMs: 5000,
    known: true,
    holds: false,
  });
  assert.equal(rhythmShouldAsk(r, T0 + 31_000), null);
});

test('a gap over 15 min teaches nothing', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 1_000_000,
    everyMs: 10_000,
    pictures: [T0, T0 + 960_000],
  });
  assert.equal(rhythmPeriod(r).known, false);
});

test('a shorter strict gap replaces the period at once; the period is the shortest of the last 8', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 50_000,
    everyMs: 5000,
    pictures: [T0, T0 + 20_000, T0 + 40_000],
  });
  assert.equal(rhythmPeriod(r).periodMs, 20_000);
  noteAnswer(r, T0 + 52_000);
  noteNewPicture(r, T0 + 52_000, true, T0 + 52_000);
  // Found before its due time: back to the plain way.
  assert.equal(rhythmPeriod(r).known, false);
  // Two strict gaps of 12 s then 14 s: the shortest stays.
  noteAnswer(r, T0 + 64_000);
  noteNewPicture(r, T0 + 64_000, true, T0 + 64_000);
  assert.equal(rhythmPeriod(r).periodMs, 12_000);
  noteAnswer(r, T0 + 76_000);
  noteAnswer(r, T0 + 78_000);
  noteNewPicture(r, T0 + 78_000, true, T0 + 78_000);
  assert.equal(rhythmPeriod(r).periodMs, 12_000);
  assert.ok(r.gaps.length <= CCTV_RHYTHM_HISTORY);
});

test('a picture that appeared before its due time starts the learning again', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 130_000,
    everyMs: 10_000,
    pictures: [T0 - 5000, T0 + 55_000, T0 + 115_000],
  });
  assert.equal(rhythmPeriod(r).periodMs, 60_000);
  // Seen at the due time, but the operator dates it 20 s early.
  noteAnswer(r, T0 + 175_000);
  noteNewPicture(r, T0 + 155_000, true, T0 + 175_000);
  assert.equal(rhythmPeriod(r).known, false);
});

test('every fourth cycle one ask at half the period', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 70_000,
    everyMs: 10_000,
    pictures: [T0 - 5000, T0 + 55_000],
  });
  const half = [];
  // Three more cycles seen at their due time (no strict gaps: a pause each).
  for (let k = 2; k <= 5; k++) {
    const at = T0 - 5000 + k * 60_000;
    for (let t = at - 55_000; t < at; t += 10_000) {
      const ask = rhythmShouldAsk(r, t);
      if (ask) {
        half.push(k);
        noteAsk(r, t);
        noteAnswer(r, t);
      }
      noteRequest(r, t);
    }
    noteRequest(r, at);
    noteAnswer(r, at);
    noteNewPicture(r, at, true, at);
  }
  // Learned at picture 1; the fourth cycle after it runs up to picture 5.
  assert.deepEqual(half, [5]);
  assert.equal(rhythmPeriod(r).periodMs, 60_000);
});

test('a page request after an absence longer than one period always asks', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 70_000,
    everyMs: 10_000,
    pictures: [T0 - 5000, T0 + 55_000],
  });
  assert.equal(rhythmShouldAsk(r, T0 + 80_000), false);
  // The last request was at 70 s; an operator clock skew moved the due time.
  r.last.at = T0 + 100_000;
  assert.equal(rhythmShouldAsk(r, T0 + 131_000), true);
});

test('a clock set back: no opinion, the broker asks', () => {
  const r = createRhythm();
  watch(r, {
    from: T0,
    to: T0 + 70_000,
    everyMs: 10_000,
    pictures: [T0 - 5000, T0 + 55_000],
  });
  assert.equal(rhythmShouldAsk(r, T0 + 80_000), false);
  assert.equal(rhythmShouldAsk(r, T0 - 3_600_000), null);
  // An answer earlier than the last one breaks the run of answers.
  assert.equal(noteAnswer(r, T0 - 3_600_000), false);
});
