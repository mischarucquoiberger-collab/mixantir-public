import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TIMINGS,
  STAGES,
  STAGE_PATTERN,
  TIMINGS_KEY,
  CATCH_UP_MS,
  CEILING_TOP,
  CREEP_TOP,
  arriveStage,
  catchUpSamples,
  ceilingAt,
  measuredTimings,
  parseTimings,
  peakAt,
  peakTimes,
  progressAt,
  progressSamples,
  realAt,
  serializeTimings,
  stagePlan,
  startProgress,
} from './progress.js';

test('the built-in timings: the measured medians; full starts its light when the app is ready', () => {
  const full = stagePlan('full');
  assert.equal(full.values.ready, 0);
  assert.ok(full.values.uncovered > 0.5 && full.values.uncovered < 1);
  assert.ok(stagePlan('loading').values.boot > 0);
});

test('the stage names are the contract: lower-case words', () => {
  for (const stage of [...STAGES, 'failed', 'veil'])
    assert.match(stage, STAGE_PATTERN);
  assert.equal(TIMINGS_KEY, 'gev:intro-timings:v1');
  for (const kind of Object.keys(DEFAULT_TIMINGS))
    assert.ok(DEFAULT_TIMINGS[kind].settled > 0, kind);
});

test('a plan spreads the stages by their expected time; settled is 1', () => {
  const plan = stagePlan('full', {
    full: { boot: 1000, scene: 1000, viewer: 1000 },
  });
  assert.deepEqual(plan.order.slice(0, 3), ['boot', 'scene', 'viewer']);
  assert.ok(!plan.order.includes('server'), 'no shell stages on the web');
  assert.equal(plan.values.settled, 1);
  assert.ok(
    Math.abs(plan.values.scene - 2 * plan.values.boot) < 1e-9,
    'equal times, equal shares',
  );
  let previous = 0;
  for (const stage of plan.order) {
    assert.ok(plan.values[stage] >= previous, stage);
    previous = plan.values[stage];
  }
  assert.deepEqual(stagePlan('overlay').order.slice(0, 2), ['server', 'page']);
});

test('the light creeps towards the next stage, evenly while it is on time, and never reaches it', () => {
  const plan = stagePlan('loading');
  const model = startProgress(plan, 0);
  const first = plan.values.boot;
  // The stage's expected time (never under 120 ms, so that it is a creep).
  const expected = model.segment.expected;
  assert.equal(expected, Math.max(120, plan.expected.boot));
  assert.equal(realAt(model, 0), 0);
  const half = realAt(model, expected / 2);
  const whole = realAt(model, expected);
  assert.ok(Math.abs(half - whole / 2) < 1e-9, 'linear while on time');
  assert.ok(whole < first && whole > first * 0.8);
  // Late, but not yet overdue (the creep by time waits 1 s at least).
  const late = realAt(model, 990);
  assert.ok(late < first, 'never reaches the stage it waits for');
  assert.ok(late > whole);
});

test('a stage arrival catches up smoothly and never moves the light back', () => {
  const plan = stagePlan('loading');
  let model = startProgress(plan, 0);
  model = arriveStage(model, 'tools', 100);
  const before = realAt(model, 100);
  const caught = realAt(model, 100 + model.segment.catchMs);
  assert.ok(caught >= plan.values.tools - 1e-9, 'it reaches the arrived value');
  assert.ok(before < caught);
  const later = arriveStage(model, 'boot', 2000);
  assert.equal(
    later.segment,
    model.segment,
    'an earlier stage changes nothing',
  );
  let last = 0;
  const steps = [
    ['boot', 0],
    ['scene', 300],
    ['data', 900],
    ['viewer', 1000],
    ['ready', 2600],
    ['uncovered', 2700],
  ];
  let m = startProgress(plan, 0, { spanMs: 4000 });
  for (let t = 0; t <= 6000; t += 25) {
    for (const [stage, at] of steps) if (at === t) m = arriveStage(m, stage, t);
    const p = progressAt(m, t);
    assert.ok(p >= last - 1e-12, `never back at ${t}`);
    // Above 0.9 only by the slow creep of SPEC 13.1 point 3 (once T is
    // over), never to the peak.
    assert.ok(p <= (t <= 4000 ? 0.9 : CREEP_TOP), 'the peak waits for settled');
    last = p;
  }
});

test('SPEC 11.1.10: all stages at 1.9 s under a 4.0 s minimum: at most 0.5 at 2.0 s, even rise, peak at the end', () => {
  const plan = stagePlan('loading');
  let model = startProgress(plan, 0, { spanMs: 4000, rampMs: 600 });
  for (const stage of plan.order) model = arriveStage(model, stage, 1900);
  assert.ok(progressAt(model, 2000) <= 0.5, String(progressAt(model, 2000)));
  // The first light eases in (no pop): at 150 ms well under the even line.
  assert.ok(progressAt(model, 150) < 0.25 * ((0.9 * 150) / 4000));
  assert.ok(progressAt(model, 300) > 0 && progressAt(model, 600) > 0);
  // The real progress is done: the ceiling rules, evenly to 0.9 * t / T ...
  for (const t of [2600, 3000, 3400])
    assert.ok(Math.abs(progressAt(model, t) - (0.9 * t) / 4000) < 1e-9, t);
  // ... then through the peak band in the last 15 %: 1 exactly at 4.0 s.
  assert.ok(progressAt(model, 3700) > (0.9 * 3700) / 4000);
  assert.ok(progressAt(model, 3999) < 1);
  assert.equal(progressAt(model, 4000), 1);
  assert.equal(peakAt(model), 4000);
  assert.deepEqual(
    peakTimes({ spanMs: 4000, settledOffset: 1900, rampMs: 600 }),
    {
      band: 3400,
      top: 4000,
    },
  );
});

test('a slow start waits below the peak until settled, then climbs it in the ramp', () => {
  const plan = stagePlan('loading');
  let model = startProgress(plan, 1000, { spanMs: 2000, rampMs: 300 });
  model = arriveStage(model, 'boot', 1300);
  model = arriveStage(model, 'uncovered', 2500);
  // While it waits in the last tenth the light creeps on towards 0.97
  // (SPEC 13.1 point 3), never to the peak.
  assert.ok(ceilingAt(model, 5000) > 0.9 && ceilingAt(model, 5000) < CREEP_TOP);
  assert.ok(progressAt(model, 5000) < CREEP_TOP);
  assert.ok(progressAt(model, 9000) < 1, 'never 1 before settled');
  assert.equal(peakAt(model), null);
  const waited = progressAt(model, 6000);
  model = arriveStage(model, 'settled', 6000);
  assert.equal(peakAt(model), 6300);
  assert.ok(progressAt(model, 6000) >= waited - 1e-9, 'never back at settled');
  assert.ok(progressAt(model, 6000) < CREEP_TOP);
  assert.equal(progressAt(model, 6300), 1);
  assert.equal(arriveStage(model, 'uncovered', 6400).segment, model.segment);
  assert.equal(
    arriveStage(model, 'settled', 6400).settledAt,
    6000,
    'settled counts once',
  );
});

test('samples cover the curve from now until it stands still; the target is where it heads', () => {
  const plan = stagePlan('loading');
  let model = startProgress(plan, 0, { spanMs: 3300 });
  model = arriveStage(model, 'boot', 200);
  const { samples, duration, target } = progressSamples(model, 300, 16);
  assert.equal(samples[0].offset, 0);
  assert.equal(samples.at(-1).offset, 1);
  assert.ok(Math.abs(samples[0].p - progressAt(model, 300)) < 1e-9);
  assert.ok(
    Math.abs(target - progressAt(model, 300 + duration)) < 1e-4,
    'the last sample is the value at the end',
  );
  for (let i = 1; i < samples.length; i += 1) {
    assert.ok(samples[i].offset > samples[i - 1].offset);
    assert.ok(samples[i].p >= samples[i - 1].p - 1e-12);
  }
  for (const stage of plan.order) model = arriveStage(model, stage, 1000);
  const final = progressSamples(model, 1200);
  assert.equal(final.duration, 3300 - 1200);
  assert.equal(final.target, 1);
  // Between samples the keyframes are linear: close to the real curve.
  for (let i = 1; i < final.samples.length; i += 1) {
    const [a, b] = [final.samples[i - 1], final.samples[i]];
    const mid = 1200 + ((a.offset + b.offset) / 2) * final.duration;
    assert.ok(Math.abs((a.p + b.p) / 2 - progressAt(model, mid)) < 0.02, mid);
  }
});

test('measured timings: each stage from the one before, by arrival; missing stages take nothing', () => {
  const plan = stagePlan('full');
  let model = startProgress(plan, 1000);
  for (const [stage, at] of [
    ['boot', 1200],
    ['scene', 1250],
    ['tiles', 2000],
    ['uncovered', 3000],
    ['ready', 3100],
    ['settled', 4500],
  ])
    model = arriveStage(model, stage, at);
  const timings = measuredTimings(model);
  assert.equal(timings.boot, 200);
  assert.equal(timings.scene, 50);
  assert.equal(timings.viewer, 0);
  assert.equal(timings.tiles, 750);
  assert.equal(timings.uncovered, 1000);
  assert.equal(timings.ready, 100);
  assert.equal(timings.settled, 1400);
  assert.equal(measuredTimings(startProgress(plan, 0)), null, 'not settled');
  const next = stagePlan('full', { full: timings });
  assert.equal(next.expected.viewer, 0);
  assert.equal(
    next.expected.settled,
    3 * DEFAULT_TIMINGS.full.settled,
    'capped at three times its default',
  );
  assert.ok(Math.abs(next.values.boot - 200 / next.total) < 1e-9);
});

test('stored timings: read and written as text, never throwing, other kinds kept', () => {
  assert.deepEqual(parseTimings(null), {});
  assert.deepEqual(parseTimings('not json'), {});
  assert.deepEqual(parseTimings('[1,2]'), {});
  assert.deepEqual(
    parseTimings(
      JSON.stringify({ full: { boot: 12.4, nope: 3, scene: -5, tiles: 1e9 } }),
    ),
    { full: { boot: 12, scene: 0, tiles: 60000 } },
  );
  const text = serializeTimings(
    JSON.stringify({ loading: { boot: 900 } }),
    'full',
    { boot: 300, settled: 1000 },
  );
  assert.deepEqual(JSON.parse(text), {
    loading: { boot: 900 },
    full: { boot: 300, settled: 1000 },
  });
});

test('SPEC 11.9 point 49: stored timings of 20 s, settled after 2.6 s, minimum 4.0 s: the page ends at 4.0 s', () => {
  const plan = stagePlan('loading');
  let model = startProgress(plan, 0, {
    spanMs: 20000,
    minSpanMs: 4000,
    rampMs: 600,
  });
  // Before settled the long expectation only slows the rise.
  assert.ok(progressAt(model, 2500) <= (0.9 * 2500) / 20000 + 1e-9);
  for (const stage of plan.order) model = arriveStage(model, stage, 2600);
  assert.equal(
    peakAt(model),
    4000,
    'the later of the minimum and settled + ramp',
  );
  assert.deepEqual(
    peakTimes({
      spanMs: 20000,
      minSpanMs: 4000,
      settledOffset: 2600,
      rampMs: 600,
    }),
    { band: 3400, top: 4000 },
  );
  let last = 0;
  for (let t = 0; t <= 4000; t += 20) {
    const p = progressAt(model, t);
    assert.ok(p >= last - 1e-12, `never back at ${t}`);
    last = p;
  }
  assert.equal(progressAt(model, 4000), 1);
  assert.ok(progressAt(model, 3399) < 0.9, 'the peak band only at the end');
  // Settled late: the ramp after it.
  assert.deepEqual(
    peakTimes({
      spanMs: 20000,
      minSpanMs: 4000,
      settledOffset: 9000,
      rampMs: 600,
    }),
    { band: 9000, top: 9600 },
  );
  // The short page has no minimum: settled + its ramp.
  assert.equal(
    peakTimes({ spanMs: 20000, minSpanMs: 0, settledOffset: 2000, rampMs: 300 })
      .top,
    2300,
  );
  // Without a minimum of its own the span is the minimum (as before).
  assert.equal(
    peakTimes({ spanMs: 4000, settledOffset: 1000, rampMs: 600 }).top,
    4000,
  );
});

test('stored timings are capped: no stage over three times its default (at least 1 s), the whole at most 15 s', () => {
  const slow = stagePlan('full', { full: { tiles: 30000, uncovered: 9000 } });
  assert.equal(slow.expected.tiles, 1000, 'a default of 0 still allows 1 s');
  assert.equal(slow.expected.uncovered, 3 * DEFAULT_TIMINGS.full.uncovered);
  const huge = Object.fromEntries(STAGES.map((stage) => [stage, 60000]));
  for (const kind of ['full', 'loading', 'overlay']) {
    const plan = stagePlan(kind, { [kind]: huge });
    assert.ok(plan.total <= 15000 + 1e-6, `${kind}: ${plan.total}`);
    assert.ok(plan.total > 5000, kind);
  }
  const fine = stagePlan('loading', { loading: { boot: 200 } });
  assert.equal(fine.expected.boot, 200, 'a normal value is kept');
});

test('a start that hangs still shows the light building, slowly, below the peak', () => {
  const plan = stagePlan('full');
  let model = startProgress(plan, 0, { spanMs: 3300, minSpanMs: 3300 });
  for (const stage of ['boot', 'scene', 'viewer'])
    model = arriveStage(model, stage, 100);
  const at = (s) => progressAt(model, s * 1000);
  assert.ok(at(1) < 0.05, 'nothing yet while it may still be on time');
  assert.ok(at(10) > 0.1, String(at(10)));
  assert.ok(at(30) > 0.2, String(at(30)));
  assert.ok(at(30) > at(25) + 0.01, 'still rising after 30 s');
  assert.ok(at(44) > at(30));
  assert.ok(at(120) < 0.8, 'the peak waits for the app');
  // A stage that comes later never moves it back.
  const later = arriveStage(model, 'tiles', 20000);
  assert.ok(progressAt(later, 20000) >= at(20) - 1e-9);
  assert.ok(progressAt(later, 21000) >= progressAt(later, 20000));
  // On time, nothing changes: the creep is the stages' own.
  const quick = startProgress(stagePlan('loading'), 0);
  const expected = quick.segment.expected;
  assert.ok(
    Math.abs(realAt(quick, expected / 2) - realAt(quick, expected) / 2) < 1e-9,
  );
});

// SPEC 13.1 point 3: the last tenth never stands still --------------------------

test('SPEC 13.1 point 3: waiting for settled in the last tenth, the light creeps on from 0.9 towards 0.97, then climbs the peak at settled', () => {
  const plan = stagePlan('full');
  let model = startProgress(plan, 0, { spanMs: 3400, minSpanMs: 3400 });
  for (const stage of plan.order.slice(0, -1))
    model = arriveStage(model, stage, 200);
  assert.ok(Math.abs(progressAt(model, 3400) - CEILING_TOP) < 1e-9);
  let last = 0;
  const values = [];
  for (let t = 3400; t <= 9400; t += 250) {
    const p = progressAt(model, t);
    assert.ok(p >= last - 1e-12, `never back at ${t}`);
    assert.ok(p < CREEP_TOP, `below 0.97 at ${t}`);
    values.push(p);
    last = p;
  }
  // It moves: every second of the wait a visible step, slower and slower.
  for (let i = 4; i < values.length; i += 4)
    assert.ok(values[i] - values[i - 4] > 0.002, `moves at ${3400 + i * 250}`);
  assert.ok(progressAt(model, 4400) > 0.915, String(progressAt(model, 4400)));
  assert.ok(progressAt(model, 5900) > 0.935, String(progressAt(model, 5900)));
  // The samples carry the creep (the compositor's animation runs it).
  const { samples, duration } = progressSamples(model, 3400);
  assert.ok(duration >= 4000, String(duration));
  assert.ok(samples.at(-1).p > 0.95 && samples.at(-1).p < CREEP_TOP);
  // Settled after the wait: from where it crept to 1 in the ramp, never back.
  const crept = progressAt(model, 5900);
  model = arriveStage(model, 'settled', 5900);
  assert.ok(progressAt(model, 5900) >= crept - 1e-9);
  for (let t = 5900; t <= 6500; t += 25)
    assert.ok(progressAt(model, t + 25) >= progressAt(model, t) - 1e-12, t);
  assert.equal(progressAt(model, 6500), 1);
});

// SPEC 13.1 point 2: a late light catches up, it never jumps --------------------

test('SPEC 13.1 point 2: a light first drawn late starts from nothing and joins its curve over at least 0.6 s', () => {
  const plan = stagePlan('full');
  let model = startProgress(plan, 0, { spanMs: 3700, minSpanMs: 3700 });
  for (const stage of plan.order.slice(0, -2))
    model = arriveStage(model, stage, 100);
  // The light was due at 0; its first picture comes at 1.5 s.
  const late = progressSamples(model, 1500);
  assert.ok(late.samples[0].p > 0.2, 'the clock is well on');
  const caught = catchUpSamples(late);
  assert.ok(CATCH_UP_MS >= 600);
  assert.equal(caught.samples[0].offset, 0);
  assert.equal(caught.samples[0].p, 0, 'from nothing');
  assert.equal(caught.samples.at(-1).offset, 1);
  assert.ok(caught.duration >= late.duration);
  const at = (set, ms) => {
    const x = ms / set.duration;
    const list = set.samples;
    for (let i = 1; i < list.length; i += 1)
      if (list[i].offset >= x) {
        const a = list[i - 1];
        const b = list[i];
        const u =
          b.offset > a.offset ? (x - a.offset) / (b.offset - a.offset) : 1;
        return a.p + (b.p - a.p) * u;
      }
    return list.at(-1).p;
  };
  let last = -1;
  let steepest = 0;
  for (let ms = 0; ms <= caught.duration; ms += 16) {
    const p = at(caught, ms);
    assert.ok(p >= last - 1e-12, `never back at ${ms}`);
    if (last >= 0) steepest = Math.max(steepest, p - last);
    last = p;
  }
  // No jump: no frame adds more than the whole catch-up spread over 0.6 s.
  assert.ok(steepest < 0.06, String(steepest));
  // Joined by 0.6 s, and the curve's own values from there on.
  for (const ms of [CATCH_UP_MS, CATCH_UP_MS + 500, late.duration])
    assert.ok(Math.abs(at(caught, ms) - at(late, ms)) < 1e-6, String(ms));
  assert.ok(at(caught, CATCH_UP_MS / 2) < at(late, CATCH_UP_MS / 2));
  // A short stretch (the last ramp) is lengthened to the catch-up's time.
  const short = {
    samples: [
      { offset: 0, p: 0.8 },
      { offset: 1, p: 1 },
    ],
    duration: 300,
  };
  const longer = catchUpSamples(short);
  assert.equal(longer.duration, CATCH_UP_MS);
  assert.equal(longer.samples.at(-1).p, 1);
  assert.equal(longer.samples[0].p, 0);
  // Nothing to catch up: as it was.
  const fresh = progressSamples(model, 0);
  assert.equal(fresh.samples[0].p, 0);
  assert.deepEqual(catchUpSamples(fresh), {
    samples: fresh.samples,
    duration: fresh.duration,
  });
});
