import {
  CCTV_RHYTHM_CHAIN_GAP_MS,
  CCTV_RHYTHM_DUE_MARGIN_MS,
  CCTV_RHYTHM_HISTORY,
  CCTV_RHYTHM_MAX_PERIOD_MS,
  CCTV_RHYTHM_MIN_PERIOD_MS,
  CCTV_RHYTHM_PROBE_EVERY,
} from './constants.js';

/**
 * The still rhythm: pure arithmetic over one camera's record, used by the
 * frame broker (frameBroker.js). The lead's rule above every detail: the
 * rhythm may spare the operator requests, but a new picture is never shown
 * later than the plain way would show it, and no period is stated that is
 * not known.
 *
 * - A camera starts in the plain way (the broker asks whenever its held
 *   picture was fetched 5 s ago or more).
 * - A gap between two pictures is learned only when no picture can have
 *   been missed between them: both are dated by the operator (Last-Modified
 *   against its Date, or a time its feed carries), and the operator was
 *   answering without a pause from the sighting of the first to the sighting
 *   of the second (no two answers more than CCTV_RHYTHM_CHAIN_GAP_MS apart).
 *   Any other gap teaches nothing. A shorter strict gap replaces the learned
 *   period at once; the period is the shortest of the last
 *   CCTV_RHYTHM_HISTORY strict gaps.
 * - Only a learned period of CCTV_RHYTHM_MIN_PERIOD_MS or more lets the
 *   broker hold the picture until the next one is due (one period after the
 *   last, less CCTV_RHYTHM_DUE_MARGIN_MS); from then on it asks in the plain
 *   way until a new picture comes. Every CCTV_RHYTHM_PROBE_EVERY-th cycle it
 *   also asks once at half the period. A new picture that appeared or was
 *   found before its due time puts the camera back into the plain way.
 * - A page request after an absence longer than one period always asks.
 * - Only a learned period is stated (X-CCTV-Period-Ms, X-CCTV-Next-Due-Ms,
 *   the health row's periodMs): no table figure is ever sent or worded. A
 *   table once said 300 s for Caltrans while ca-d7-x1100 renewed about 122 s
 *   apart (2026-11-29), and the page said "every 5 min".
 *
 * No timers and no clock: every function takes the time it is asked at. A
 * time earlier than one already noted (the clock was set back) is unknown,
 * and the broker asks.
 */

/** A new rhythm record: nothing known until the camera teaches it. */
export function createRhythm() {
  return {
    /** Strict gaps, oldest first. */
    gaps: [],
    /** The newest picture: its time (undefined when unknown), dated by the operator, seen at. */
    last: undefined,
    /** The last upstream answer, and when the current unbroken run of answers began. */
    lastAnswerAt: undefined,
    chainSince: undefined,
    /** Pictures since the period was learned; the probe of this cycle was made. */
    cycles: 0,
    probed: false,
    lastRequestAt: undefined,
  };
}

function learnedMs(rhythm) {
  return rhythm.gaps.length > 0 ? Math.min(...rhythm.gaps) : undefined;
}

/**
 * The camera's period: the learned one, else unknown. `holds` says whether
 * the broker may hold the picture until due.
 *
 * @returns {{periodMs: number|undefined, known: boolean, holds: boolean}}
 */
export function rhythmPeriod(rhythm) {
  const learned = learnedMs(rhythm);
  if (learned !== undefined)
    return {
      periodMs: Math.round(learned),
      known: true,
      holds: learned >= CCTV_RHYTHM_MIN_PERIOD_MS,
    };
  return { periodMs: undefined, known: false, holds: false };
}

/** When the next new picture is expected, or undefined when unknown. */
export function rhythmDueAt(rhythm) {
  const at = rhythm.last?.at;
  const { periodMs, known } = rhythmPeriod(rhythm);
  return known && Number.isFinite(at) ? at + periodMs : undefined;
}

/** The time from which the broker asks again: the due time less the margin. */
function askFrom(rhythm) {
  const due = rhythmDueAt(rhythm);
  return due === undefined ? undefined : due - CCTV_RHYTHM_DUE_MARGIN_MS;
}

function startAgain(rhythm) {
  rhythm.gaps = [];
  rhythm.cycles = 0;
}

/**
 * Note an upstream answer that carried or confirmed a picture (a 200 or a
 * 304) at `at`, before noteNewPicture. Returns whether the answer before it
 * was at most CCTV_RHYTHM_CHAIN_GAP_MS earlier (no pause).
 */
export function noteAnswer(rhythm, at) {
  const previous = rhythm.lastAnswerAt;
  const recent =
    Number.isFinite(previous) &&
    at >= previous &&
    at - previous <= CCTV_RHYTHM_CHAIN_GAP_MS;
  if (!recent) rhythm.chainSince = at;
  rhythm.lastAnswerAt = at;
  return recent;
}

/**
 * Note a new picture seen at `now`: its time (undefined when unknown) and
 * whether the operator dated it. A strict gap is learned; a picture that
 * appeared or was found before its due time starts the learning again.
 */
export function noteNewPicture(rhythm, pictureAt, dated, now) {
  const previous = rhythm.last;
  const holds = rhythmPeriod(rhythm).holds;
  const from = askFrom(rhythm);
  const known = Number.isFinite(pictureAt);
  if (
    holds &&
    from !== undefined &&
    (now < from || (known && pictureAt < from))
  ) {
    startAgain(rhythm);
  } else if (
    dated &&
    known &&
    previous?.dated === true &&
    Number.isFinite(previous.at) &&
    Number.isFinite(rhythm.chainSince) &&
    rhythm.chainSince <= previous.seenAt
  ) {
    const gap = pictureAt - previous.at;
    if (gap >= 1000 && gap <= CCTV_RHYTHM_MAX_PERIOD_MS) {
      const learned = learnedMs(rhythm);
      if (learned === undefined || gap < learned) {
        rhythm.gaps = [gap];
        rhythm.cycles = 0;
      } else {
        rhythm.gaps.push(gap);
        while (rhythm.gaps.length > CCTV_RHYTHM_HISTORY) rhythm.gaps.shift();
        rhythm.cycles += 1;
      }
    } else if (holds) {
      rhythm.cycles += 1;
    }
  } else if (holds) {
    rhythm.cycles += 1;
  }
  rhythm.last = {
    at: known ? pictureAt : undefined,
    dated: Boolean(dated && known),
    seenAt: now,
  };
  rhythm.probed = false;
}

function probeAt(rhythm) {
  if (rhythm.cycles % CCTV_RHYTHM_PROBE_EVERY !== CCTV_RHYTHM_PROBE_EVERY - 1)
    return undefined;
  const { periodMs } = rhythmPeriod(rhythm);
  return rhythm.last.at + periodMs / 2;
}

/** Note an upstream request leaving at `now` (it may be the half-period ask). */
export function noteAsk(rhythm, now) {
  const at = rhythm.last?.at === undefined ? undefined : probeAt(rhythm);
  if (at !== undefined && now >= at) rhythm.probed = true;
}

/** Note a page request at `now`, after the broker decided about it. */
export function noteRequest(rhythm, now) {
  rhythm.lastRequestAt = now;
}

/**
 * Whether the broker should ask the operator at `now`: false only while a
 * learned period holds the picture (not due, no probe, no absence), true
 * from the due time, null when it has no opinion (the plain way).
 */
export function rhythmShouldAsk(rhythm, now) {
  const { periodMs, holds } = rhythmPeriod(rhythm);
  const last = rhythm.last;
  if (!holds || !Number.isFinite(last?.at)) return null;
  // A clock set back: nothing noted can be trusted against `now`.
  if (
    now < last.at ||
    now < last.seenAt ||
    (Number.isFinite(rhythm.lastAnswerAt) && now < rhythm.lastAnswerAt)
  )
    return null;
  if (
    Number.isFinite(rhythm.lastRequestAt) &&
    (now < rhythm.lastRequestAt || now - rhythm.lastRequestAt > periodMs)
  )
    return true;
  if (now >= askFrom(rhythm)) return true;
  const probe = probeAt(rhythm);
  if (!rhythm.probed && probe !== undefined && now >= probe) return true;
  return false;
}
