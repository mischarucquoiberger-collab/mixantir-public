/**
 * The displayed loading progress, 0 to 1, from the arrivals of real start
 * stages. Pure: every function takes the time as an argument.
 *
 * Shown progress = the smaller of two curves (SPEC 11.1 point 10):
 * - the real progress: it creeps towards the next stage's value while that
 *   stage is awaited (never reaching it), catches up smoothly when it
 *   arrives, never goes back and reaches 1 only once the app has settled;
 * - a ceiling that rises evenly from 0 to 0.9 over the span T = max(the
 *   minimum time, the expected loading time). Once the app has settled the
 *   light ends at the later of the minimum time and `settled` plus a short
 *   ramp (SPEC 11.9 point 49): the expected time only shapes the rise
 *   while the app has not settled, it is never waited out. The band from
 *   0.9 to 1 (the peak) is entered at the later of `settled` and 85 % of
 *   that end.
 * So a start that loads faster than the minimum still rises evenly and
 * peaks at the end, and a slow one waits below the peak until it is done.
 * Each stage's share comes from how long it took last time (measured by
 * the host and kept under TIMINGS_KEY, capped so that one slow start
 * cannot slow the next ones), so the light rises evenly. A start that
 * hangs still shows the light building: after a stage is well overdue the
 * real progress creeps on by time, slowly, towards PATIENCE_TOP (below the
 * peak), and never stops. And a start that waits for `settled` once T is
 * over does not stand at 0.9: the ceiling creeps on towards CREEP_TOP
 * (SPEC 13.1 point 3), so the last tenth is never still; the peak itself
 * still waits for `settled`.
 */

/** Every stage in start order: the Mac shell's two, then the page's (5.4). */
export const STAGES = Object.freeze([
  'server',
  'page',
  'boot',
  'scene',
  'viewer',
  'tiles',
  'systems',
  'controls',
  'data',
  'tools',
  'ready',
  'uncovered',
  'settled',
]);

/** Stage names are the contract with the Mac app. */
export const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** localStorage key of the measured timings (read and written in try/catch). */
export const TIMINGS_KEY = 'gev:intro-timings:v1';

/** The ceiling's top before the peak band, and the band's share of T. */
export const CEILING_TOP = 0.9;
export const BAND_SHARE = 0.15;
/**
 * The ceiling eases in over its first 600 ms (smoothstep, about a 300 ms
 * time constant), so the first light (the streak rises steeply at the
 * lowest progress) does not pop on (the design critic's note of 02:19).
 */
export const START_EASE_MS = 600;
/**
 * Waiting in the last tenth (T is over, the app has not settled): the
 * ceiling creeps from 0.9 towards CREEP_TOP with this time constant
 * (about 0.93 after 1 s, 0.95 after 2.5 s), never reaching it.
 */
export const CREEP_TOP = 0.97;
export const CREEP_MS = 2000;
/**
 * A light whose first picture comes after it was due (a busy main thread
 * on a cold start held its first animation back) starts from nothing and
 * joins its curve over this time (SPEC 13.1 point 2), never jumping.
 */
export const CATCH_UP_MS = 600;

/**
 * Built-in timings for the first start, in milliseconds each stage takes
 * after the one before (the first: after the light began). Medians of five
 * starts on the dev server, headless Chrome, keyless globe, 2026-11-26
 * (scripts/qa-intro.mjs --only timings prints them again):
 * - full: measured when the light began as the lettering stood, 0.7 s
 *   after the takeover; the app's start (released at the takeover) had
 *   reached `ready` by then, so only `uncovered` and `settled` were still
 *   to come. The light now begins 0.3 s after the takeover (SPEC 13.1
 *   point 4), so on a first start these come about 0.4 s later than said
 *   here; the minimum time (3.7 s of light) rules a fast start anyway, and
 *   every start keeps its own timings for the next one.
 * - loading: the short loading page starts with the page itself.
 * - overlay: the Mac overlay; the server is usually up during the video
 *   and the page is loaded only once the video is done (server, page and
 *   boot are estimates: the page's own load comes before boot).
 * Most of `uncovered` is the app's own minimum of 1 s for its loading screen.
 */
export const DEFAULT_TIMINGS = Object.freeze({
  full: Object.freeze({
    boot: 0,
    scene: 0,
    viewer: 0,
    tiles: 0,
    systems: 0,
    controls: 0,
    data: 0,
    tools: 0,
    ready: 0,
    uncovered: 762,
    settled: 377,
  }),
  loading: Object.freeze({
    boot: 127,
    scene: 2,
    viewer: 1,
    tiles: 259,
    systems: 43,
    controls: 207,
    data: 32,
    tools: 10,
    ready: 1,
    uncovered: 989,
    settled: 375,
  }),
  overlay: Object.freeze({
    server: 0,
    page: 50,
    boot: 900,
    scene: 2,
    viewer: 1,
    tiles: 259,
    systems: 43,
    controls: 207,
    data: 32,
    tools: 10,
    ready: 1,
    uncovered: 989,
    settled: 375,
  }),
});

/**
 * Stored timings are capped when a plan is made (SPEC 11.9 point 49): no
 * stage longer than three times its built-in default (at least
 * STAGE_FLOOR_MS, since many defaults are 0) and the whole not longer than
 * TOTAL_CAP_MS (scaled down evenly).
 */
export const STAGE_CAP_FACTOR = 3;
export const STAGE_FLOOR_MS = 1000;
export const TOTAL_CAP_MS = 15000;
/**
 * A stage that is overdue (1.5 times its expected time, at least 1 s): the
 * light creeps on by time towards PATIENCE_TOP with a time constant of
 * PATIENCE_MS (about a third of the way in 8 s, two thirds in 22 s).
 */
export const PATIENCE_TOP = 0.75;
export const PATIENCE_MS = 20000;
const PATIENCE_AFTER = 1.5;
const PATIENCE_LEAST_MS = 1000;

const SHELL_STAGES = new Set(['server', 'page']);
const MAX_STAGE_MS = 60000;
// Share of the gap to the next stage reached when it arrives on time, and
// the share left for the slow approach after that (never reached).
const ON_TIME = 0.85;
const LATE = 0.13;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const easeOut = (x) => 1 - (1 - x) * (1 - x);

/** Validated timings of one kind: known stages, whole ms in 0..60000. */
function cleanTimings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const stage of STAGES) {
    const ms = raw[stage];
    if (typeof ms === 'number' && Number.isFinite(ms))
      out[stage] = Math.round(clamp(ms, 0, MAX_STAGE_MS));
  }
  return out;
}

/**
 * The plan of a start: the stages in order, how long each is expected to
 * take, and the progress value it stands for (settled = 1).
 */
export function stagePlan(kind, stored = {}) {
  const defaults = DEFAULT_TIMINGS[kind] || DEFAULT_TIMINGS.full;
  const order = STAGES.filter(
    (stage) => kind === 'overlay' || !SHELL_STAGES.has(stage),
  );
  const given = cleanTimings(stored?.[kind]);
  const expected = { ...defaults };
  for (const stage of order) {
    const fallback = defaults[stage] ?? 0;
    expected[stage] =
      stage in given
        ? Math.min(
            given[stage],
            Math.max(STAGE_CAP_FACTOR * fallback, STAGE_FLOOR_MS),
          )
        : fallback;
  }
  let total = order.reduce((sum, stage) => sum + expected[stage], 0);
  if (total > TOTAL_CAP_MS) {
    const factor = TOTAL_CAP_MS / total;
    for (const stage of order) expected[stage] *= factor;
    total = TOTAL_CAP_MS;
  }
  const values = {};
  let sum = 0;
  for (const stage of order) {
    sum += expected[stage];
    values[stage] =
      total > 0 ? sum / total : (order.indexOf(stage) + 1) / order.length;
  }
  values.settled = 1;
  return { kind, order, expected, values, total };
}

/**
 * When the peak band begins and when the light reaches 1, as ms after the
 * light began (SPEC 11.9 point 49): the top at the later of the minimum
 * span and `settled` plus `rampMs`; the band at the later of `settled` and
 * 85 % of the top. The expected span plays no part once the app has
 * settled. Without a minimum of its own the span counts as the minimum.
 * Shared with the sequence, which ends the loading page at the top.
 * @param {{ spanMs: number, minSpanMs?: number, settledOffset: number, rampMs: number }} times
 */
export function peakTimes({ spanMs, minSpanMs, settledOffset, rampMs }) {
  const least = Math.max(0, finiteOr(minSpanMs, finiteOr(spanMs, 0)));
  const settled = Math.max(0, finiteOr(settledOffset, 0));
  const top = Math.max(least, settled + Math.max(0, finiteOr(rampMs, 0)));
  const band = Math.max((1 - BAND_SHARE) * top, settled);
  return { band, top };
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * A progress model at the start of the light.
 * @param {object} plan stagePlan(...)
 * @param {number} now when the light begins
 * @param {{ spanMs?: number, minSpanMs?: number, rampMs?: number }} [options]
 *   spanMs: T, the time the ceiling takes to rise to 0.9 while the app has
 *   not settled (default: the plan's expected total); minSpanMs: the
 *   minimum time of the loading page from the light's start (default: T);
 *   rampMs: the shortest climb through the peak band
 */
export function startProgress(
  plan,
  now,
  { spanMs, minSpanMs, rampMs = 600 } = {},
) {
  const span = Math.max(1, finiteOr(spanMs, plan.total));
  const model = {
    plan,
    begin: now,
    spanMs: span,
    minSpanMs: Math.max(0, Math.min(span, finiteOr(minSpanMs, span))),
    rampMs: Math.max(0, finiteOr(rampMs, 600)),
    settledAt: null,
    arrivals: {},
    reached: -1,
    value: 0,
    segment: null,
  };
  model.segment = creepSegment(model, now, 0);
  return model;
}

function nextIndex(model) {
  return Math.min(model.reached + 1, model.plan.order.length - 1);
}

/** Creep from `from` (catching up to the reached value first). */
function creepSegment(model, now, from) {
  const { plan } = model;
  const next = plan.order[nextIndex(model)];
  const target = model.reached >= 0 ? model.value : 0;
  const catchTo = Math.max(from, target);
  const catchMs =
    catchTo > from
      ? Math.round(clamp(250 + 900 * (catchTo - from), 250, 700))
      : 0;
  return {
    kind: 'creep',
    start: now,
    from,
    catchTo,
    catchMs,
    next: Math.max(catchTo, plan.values[next] ?? 1),
    expected: Math.max(120, plan.expected[next] ?? 1000),
  };
}

/** When an overdue stage's slow creep by time begins (ms after the segment). */
function patienceFrom(segment) {
  return (
    segment.catchMs +
    Math.max(PATIENCE_AFTER * segment.expected, PATIENCE_LEAST_MS)
  );
}

/** Progress along a segment, x ms after its start. */
function along(segment, x) {
  if (x < segment.catchMs)
    return (
      segment.from +
      (segment.catchTo - segment.from) * easeOut(x / segment.catchMs)
    );
  const u = Math.max(0, (x - segment.catchMs) / segment.expected);
  const share =
    u <= 1
      ? ON_TIME * u
      : ON_TIME + LATE * (1 - Math.exp((-(u - 1) * ON_TIME) / LATE));
  const staged = segment.catchTo + (segment.next - segment.catchTo) * share;
  // Overdue: the light goes on building by time (a start that hangs).
  const wait = x - patienceFrom(segment);
  if (segment.next >= 1 || wait <= 0 || segment.catchTo >= PATIENCE_TOP)
    return staged;
  const patient =
    segment.catchTo +
    (PATIENCE_TOP - segment.catchTo) * (1 - Math.exp(-wait / PATIENCE_MS));
  return Math.max(staged, patient);
}

/** The real progress at `now` (without the ceiling). */
export function realAt(model, now) {
  const { segment } = model;
  return clamp(along(segment, Math.max(0, now - segment.start)), 0, 1);
}

/** The even rise to 0.9 over T, eased in over its first START_EASE_MS. */
function evenAt(model, t) {
  if (t <= 0) return 0;
  const x = Math.min(1, t / START_EASE_MS);
  return CEILING_TOP * Math.min(1, t / model.spanMs) * (x * x * (3 - 2 * x));
}

/** The ceiling while the app has not settled: the even rise, then the creep. */
function waitingAt(model, t) {
  if (t <= model.spanMs) return evenAt(model, t);
  return (
    CEILING_TOP +
    (CREEP_TOP - CEILING_TOP) * (1 - Math.exp(-(t - model.spanMs) / CREEP_MS))
  );
}

function peakOf(model) {
  return peakTimes({
    spanMs: model.spanMs,
    minSpanMs: model.minSpanMs,
    settledOffset: model.settledAt - model.begin,
    rampMs: model.rampMs,
  });
}

/**
 * The ceiling at `now`: an even rise to 0.9; after settled it heads for 0.9
 * at the top (never slower than before) and crosses the peak band from
 * its start to 1 at the top.
 */
export function ceilingAt(model, now) {
  const t = now - model.begin;
  if (t <= 0) return 0;
  if (model.settledAt === null) return waitingAt(model, t);
  const settled = Math.max(0, model.settledAt - model.begin);
  if (t <= settled) return waitingAt(model, t);
  const { band, top } = peakOf(model);
  const start = waitingAt(model, settled);
  // From where it was at settled to 0.9 at the top: the rest of the rise,
  // squeezed when the expected time was longer than the wait (from where
  // the creep took it, when that is higher: never back).
  const toward = (at) =>
    Math.max(
      start,
      evenAt(model, at),
      top > settled
        ? start +
            (CEILING_TOP - start) *
              Math.min(1, (at - settled) / (top - settled))
        : CEILING_TOP,
    );
  if (t <= band) return toward(t);
  const from = toward(band);
  const u = top > band ? Math.min(1, (t - band) / (top - band)) : 1;
  return from + (1 - from) * u;
}

/** The displayed progress at `now`. */
export function progressAt(model, now) {
  return Math.min(realAt(model, now), ceilingAt(model, now));
}

/** When the displayed progress reaches 1 (null before settled). */
export function peakAt(model) {
  if (model.settledAt === null) return null;
  return model.begin + peakOf(model).top;
}

/**
 * A stage arrived. Stages may arrive out of order; one at or below what is
 * already reached changes nothing (the light never goes back). `settled`
 * lets the real progress head for 1 and opens the peak band.
 */
export function arriveStage(model, stage, now) {
  if (!STAGE_PATTERN.test(String(stage))) return model;
  const arrivals = model.arrivals[stage]
    ? model.arrivals
    : { ...model.arrivals, [stage]: now };
  if (stage === 'settled') {
    if (model.settledAt !== null) return { ...model, arrivals };
    const next = {
      ...model,
      arrivals,
      settledAt: Math.max(now, model.begin),
      reached: model.plan.order.length - 1,
      value: 1,
    };
    const from = realAt(model, now);
    next.segment = {
      kind: 'creep',
      start: now,
      from,
      catchTo: 1,
      catchMs: Math.round(clamp(250 + 900 * (1 - from), 250, 700)),
      next: 1,
      expected: 120,
    };
    return next;
  }
  const index = model.plan.order.indexOf(stage);
  if (model.settledAt !== null || index <= model.reached)
    return { ...model, arrivals };
  const next = { ...model, arrivals, reached: index };
  next.value = Math.max(model.value, model.plan.values[stage]);
  next.segment = creepSegment(next, now, realAt(model, now));
  return next;
}

/**
 * The displayed progress from `now` on as samples { offset, p } over
 * `duration` ms, for keyframes (linear between them); `target` is where
 * it is heading. The samples run until the curve stands still (or creeps
 * too slowly to matter) and include its corners.
 */
export function progressSamples(model, now, count = 32) {
  const { segment } = model;
  const corners = [];
  const creepEnd =
    segment.start +
    segment.catchMs +
    segment.expected * (1 + (4 * LATE) / ON_TIME);
  corners.push(
    segment.start + segment.catchMs,
    segment.start + segment.catchMs + segment.expected,
  );
  let end = Math.max(creepEnd, model.begin + model.spanMs);
  corners.push(model.begin + model.spanMs);
  for (let i = 1; i <= 6; i += 1)
    corners.push(model.begin + (START_EASE_MS * i) / 6);
  if (model.settledAt !== null) {
    const { band, top } = peakOf(model);
    corners.push(model.settledAt, model.begin + band, model.begin + top);
    end = Math.max(segment.start + segment.catchMs, model.begin + top);
  } else if (segment.next < 1 && segment.catchTo < PATIENCE_TOP) {
    // A hanging start: the slow creep by time, out to most of its way.
    const from = segment.start + patienceFrom(segment);
    corners.push(from);
    end = Math.max(end, from + 3 * PATIENCE_MS);
  } else {
    // Waiting for settled in the last tenth: the ceiling's creep, out to
    // most of its way (SPEC 13.1 point 3).
    end = Math.max(end, model.begin + model.spanMs + 3 * CREEP_MS);
  }
  end = Math.max(end, now + 1);
  const times = new Set();
  // Denser near now, where the curve bends most.
  for (let i = 0; i < count; i += 1)
    times.add(now + (end - now) * (i / (count - 1)) ** 1.6);
  for (const corner of corners)
    if (corner > now && corner < end) times.add(corner);
  const samples = [...times]
    .sort((a, b) => a - b)
    .map((t) => ({
      offset: (t - now) / (end - now),
      p: clamp(progressAt(model, t), 0, 1),
    }));
  return {
    samples,
    duration: Math.max(1, Math.round(end - now)),
    target: samples[samples.length - 1].p,
  };
}

/**
 * The samples of a light that is drawn for the first time only now,
 * although it was due earlier (SPEC 13.1 point 2): it starts from nothing
 * and joins the curve smoothly over `ms` (smoothstep), so a late start
 * never jumps to the clock's value. Pure. Samples that already start at 0
 * come back as they are.
 * @param {{ samples: { offset: number, p: number }[], duration: number }} set
 * @param {number} [ms]
 * @returns {{ samples: { offset: number, p: number }[], duration: number }}
 */
export function catchUpSamples({ samples, duration }, ms = CATCH_UP_MS) {
  if (!samples?.length || !(samples[0].p > 0) || !(ms > 0))
    return { samples, duration };
  const length = Math.max(duration, ms);
  // The curve at `t` ms from now (linear between its samples, then held).
  const curve = (t) => {
    const x = Math.min(1, t / duration);
    for (let i = 1; i < samples.length; i += 1)
      if (samples[i].offset >= x) {
        const a = samples[i - 1];
        const b = samples[i];
        const u =
          b.offset > a.offset ? (x - a.offset) / (b.offset - a.offset) : 1;
        return a.p + (b.p - a.p) * u;
      }
    return samples[samples.length - 1].p;
  };
  const ease = (t) => {
    const x = Math.min(1, Math.max(0, t / ms));
    return x * x * (3 - 2 * x);
  };
  const times = new Set(samples.map((sample) => sample.offset * duration));
  for (let i = 0; i <= 12; i += 1) times.add((ms * i) / 12);
  times.add(length);
  const out = [...times]
    .filter((t) => t >= 0 && t <= length)
    .sort((a, b) => a - b)
    .map((t) => ({ offset: t / length, p: clamp(curve(t) * ease(t), 0, 1) }));
  return { samples: out, duration: Math.round(length) };
}

/**
 * How long each stage took in this start, by arrival order, as timings to
 * store for the next one (stages that never came take nothing). Null when
 * the start did not settle.
 */
export function measuredTimings(model) {
  const { arrivals, begin, plan } = model;
  if (!Number.isFinite(arrivals.settled)) return null;
  const arrived = plan.order
    .filter((stage) => Number.isFinite(arrivals[stage]))
    .sort((a, b) => arrivals[a] - arrivals[b]);
  const out = Object.fromEntries(plan.order.map((stage) => [stage, 0]));
  let previous = begin;
  for (const stage of arrived) {
    const at = Math.max(arrivals[stage], begin);
    out[stage] = Math.round(clamp(at - previous, 0, MAX_STAGE_MS));
    previous = Math.max(previous, at);
  }
  const total = arrivals.settled - begin;
  return total >= 200 && total <= 180000 ? out : null;
}

/** Stored timings read from their text; never throws. */
export function parseTimings(text) {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const kind of Object.keys(DEFAULT_TIMINGS)) {
      const clean = cleanTimings(raw[kind]);
      if (Object.keys(clean).length) out[kind] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

/** The text to store: the earlier kinds kept, this kind replaced. */
export function serializeTimings(previousText, kind, timings) {
  return JSON.stringify({
    ...parseTimings(previousText),
    [kind]: cleanTimings(timings),
  });
}
