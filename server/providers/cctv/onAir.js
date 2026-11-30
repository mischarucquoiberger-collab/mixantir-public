/**
 * The on-air census (SPEC 22.3): for every video camera of the served
 * catalog (feedType `hls` or `mjpeg`), whether its live video is on air now.
 *
 * - ACTIVE packs (`caltrans` only) are probed with ONE request (SPEC 22.13):
 *   the camera's own playlist, read with the relay's own fetch helper
 *   (stream.js fetchHlsBytes: no redirects, its byte limit, its timeout and
 *   its User-Agent). `on` when the answer is a playlist (#EXTM3U) that lists
 *   a variant stream on its own origin or a segment (the listed variant is
 *   not fetched), `off` on 404/410, anything else no verdict (retry
 *   after 5 min, doubling to 60 min; three in a row read `off`; a camera
 *   already `off` stays on its off ladder, SPEC 22.14). A first
 *   `off` of a camera that had no verdict or read `on` is confirmed once,
 *   90 s later (SPEC 22.8: a stream that was only slow to start); an `off`
 *   after an earlier `off` (also a saved or stale one) is not (SPEC 22.9).
 * - Freshness (SPEC 22.9): a verdict of an ACTIVE camera is served only
 *   until its recheck is overdue by more than 10 min (`serveUntil`). Past
 *   that it reads `unknown` and the old verdict is only a prior.
 * - PASSIVE packs (every other video camera) are never probed: they read `on`
 *   until the relay or the MJPEG route says otherwise.
 * - The relay's knowledge counts for every pack: a camera it has marked
 *   unavailable reads `off` while the mark holds (`unavailable`), a session
 *   that delivered a segment reads `on` for 60 min (`noteRelay`). The MJPEG
 *   route reports its first byte (`on`) and a failure before it (`off` for
 *   20 min, doubling to 2 h) through `noteMjpeg`.
 * - Pace (SPEC 22.13: a guest of the operator's host): never more than 2
 *   probes in flight and at least 1.5 s between two launches, always. While
 *   a live list would wait (`ready()` false) the cameras that hold it are
 *   asked first, those on at the last check before those never judged.
 *   `on` is rechecked after 60 min (10 % jitter), a confirmed
 *   `off` after 60 min doubling per further `off` to 4 h.
 * - The breaker, per ACTIVE pack (SPEC 22.13, 22.14): probes in a row that
 *   end without an answer from the host (a timeout, a connection error, a
 *   refused redirect, a 5xx, a 403, a 429) are counted; any answer (a
 *   verdict, a 200 that is no playlist, a 400, a 401, a body refused by the
 *   relay's rules) ends that count. Answers without a verdict are counted
 *   too, from one verdict to the next (a failure between them does not end
 *   that count: it is no verdict either). 6 failures in a row, or 12
 *   answers without a verdict, open the breaker: nothing for 20 min, then
 *   exactly one probe; when that probe leaves it open the pause doubles, up
 *   to 6 h. An answer closes a breaker that failures opened; only a verdict
 *   closes one that answers without a verdict opened.
 * - The host's own wait (SPEC 22.14): a Retry-After (seconds or an HTTP
 *   date) on a 429 or 503 is kept in its own field, `retryUntil`, at most
 *   24 h ahead; only time ends it (no answer, no breaker opening or
 *   closing). While a pack is paused (breaker open or host's wait) every
 *   camera of it reads unknown (a fresh on too: it could not be played; the
 *   verdict is kept and served again after the pause while still fresh),
 *   none holds the list, and nothing is launched for it. The video relay
 *   reads the same pause (`packPaused`) and reports what the host told it
 *   (`noteHostAnswer`).
 * - The budget, per ACTIVE pack: at most 300 probe requests in any rolling
 *   hour (every request the default probe sends is counted, before it is
 *   sent); when it is used up nothing is launched for the pack until the
 *   oldest request leaves the hour, and its cameras do not hold the list.
 * - Demand-owned: nothing is probed unless `demand()` was called in the last
 *   5 min (the routes /sources?live=1 and /onair call it). Nothing at start,
 *   and nothing before the saved file was read.
 * - One census per cache folder (SPEC 22.14): with a directory, the census
 *   takes the lock `on-air.lock` at its first demand (created exclusively;
 *   it holds the pid, the machine's name and a heartbeat time, written anew
 *   every 30 s while demanded and at every save). Only the holder probes and
 *   writes `on-air.json`. A census that cannot take it (another holder whose
 *   heartbeat is under 2 min old) launches nothing; while demanded it reads
 *   the file again every 30 s (its answers follow the holder's verdicts and
 *   pauses) and tries for the lock each time. A lock whose heartbeat is 2
 *   min old or older is taken over (written anew, then read back a moment
 *   later to see who won); so is, at once, a lock written on this machine
 *   by another process whose pid is no longer alive (a server stopped with
 *   a kill). A pid that cannot be judged (another machine or container, a
 *   lock without the machine's name, no permission) counts as alive. The
 *   holder removes its lock at close and once its demand has ended for good
 *   (5 min without a request, no probe in flight), and at process exit
 *   (synchronously, should the exit come before the close has ended); it
 *   never removes another's. A census without a directory needs no lock.
 * - With a directory, verdicts and each pack's breaker and budget are saved
 *   to `on-air.json` (whole file, then rename; at most once every 30 s, also
 *   when a pass a live list waited for ends, plus at close) and read at
 *   start; a
 *   verdict younger than 24 h is served while it is fresh (its saved due
 *   time plus 10 min). An older one (up to 30 days) is only a prior: never
 *   served. A prior or stale verdict orders the next asks (`on` first, then
 *   the cameras never judged, whose answer is often an off-air stream's
 *   slow 404; `off` last), and a camera whose prior is `off`, or that was
 *   asked since it became unknown and gave no verdict, does not hold the
 *   live list's wait (`ready`, `waitReady`). A census switched off writes
 *   no file.
 *   After the saved packs are read the last launch is the newest saved
 *   request (the 1.5 s gap holds across a restart).
 * - Knowledge is never thrown away because the catalog changed: verdicts and
 *   priors of cameras not in the served catalog are kept, in memory and in
 *   the file, only not served and not probed. They leave by age alone (older
 *   than 30 days) or by the bound of 5,000 remembered cameras (oldest first).
 *   The back-off of probes without a verdict is kept as well (SPEC 22.14);
 *   it leaves 24 h after the camera's last such probe or by the same bound.
 * - The file is written only when the census learned something since the
 *   last save: a probe's request, verdict or counted answer or failure, a
 *   change of a pack's breaker or host's wait, the relay's or the MJPEG
 *   route's knowledge, or a camera dropped by age or by the bound. A
 *   catalog, a revision, a demand or a close alone never write it; a census
 *   that learned nothing leaves the file byte for byte as it found it, and
 *   a start and a close alone leave no lock either.
 *
 * Every clock, timer, pid and fetch is injectable. No camera outside the
 * served catalog and no camera of a keyed pack is ever asked.
 */
import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeFeedType } from './normalize.js';
import { CCTV_KEYED_SLOT_PRIORITY } from './constants.js';
import {
  HLS_LIMITS,
  fetchHlsBytes,
  parseHlsMedia,
  sameOriginHlsUrl,
} from './stream.js';

export const ONAIR_FILE = 'on-air.json';
/** The lock of the one census that probes for a cache folder (SPEC 22.14). */
export const ONAIR_LOCK = 'on-air.lock';

export const ONAIR_LIMITS = Object.freeze({
  activePacks: Object.freeze(['caltrans']),
  /** Probes in flight at most, in every phase (SPEC 22.13; the 12-at-once pass is gone). */
  inFlight: 2,
  launchGapMs: 1500,
  /** The breaker: failures in a row that pause a pack, the first pause, its cap. */
  breakerFailures: 6,
  /** Answers without a verdict (since the last verdict) that open the breaker too (SPEC 22.14). */
  noVerdictToOpen: 12,
  breakerMs: 20 * 60 * 1000,
  breakerMaxMs: 6 * 60 * 60 * 1000,
  /** A Retry-After is honoured up to this far ahead. */
  retryAfterMaxMs: 24 * 60 * 60 * 1000,
  /** The budget: probe requests to one pack in any rolling window. */
  budgetPerHour: 300,
  budgetWindowMs: 60 * 60 * 1000,
  onRecheckMs: 60 * 60 * 1000,
  jitter: 0.1,
  confirmOffMs: 90 * 1000,
  offRecheckMs: 60 * 60 * 1000,
  offRecheckMaxMs: 4 * 60 * 60 * 1000,
  failRetryMs: 5 * 60 * 1000,
  failRetryMaxMs: 60 * 60 * 1000,
  failuresToOff: 3,
  relayOnMs: 60 * 60 * 1000,
  mjpegOffMs: 20 * 60 * 1000,
  mjpegOffMaxMs: 2 * 60 * 60 * 1000,
  demandMs: 5 * 60 * 1000,
  saveEveryMs: 30 * 1000,
  /** The lock (SPEC 22.14): heartbeat and re-read period, the age of a lost holder, the wait before a lock taken over is read back. */
  lockBeatMs: 30 * 1000,
  lockStaleMs: 2 * 60 * 1000,
  lockSettleMs: 1000,
  overdueGraceMs: 10 * 60 * 1000,
  maxAgeMs: 24 * 60 * 60 * 1000,
  priorMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
  /** At most this many cameras remembered (verdicts and priors); the oldest go first. */
  rememberMax: 5000,
  /** How long /sources?live=1 waits for the census (SPEC 22.12: 2 s; was 15 s). */
  waitMs: 2000,
});

/** CCTV_ONAIR_CENSUS: on unless it is exactly "0". */
export function onAirCensusFromEnv(value) {
  return String(value ?? '').trim() !== '0';
}

/** CCTV_ONAIR_WAIT_MS: how long /sources?live=1 waits, 2 000 when unset, 0 to 120 000. */
export function onAirWaitFromEnv(value) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n)
    ? Math.min(120000, Math.max(0, n))
    : ONAIR_LIMITS.waitMs;
}

const KEYED = new Set(CCTV_KEYED_SLOT_PRIORITY);
const VIDEO = new Set(['hls', 'mjpeg']);

/** Whether a catalog row is a video camera the census counts. */
export const isLiveFeed = (source) =>
  VIDEO.has(normalizeFeedType(source?.feedType));

/**
 * A Retry-After value (whole seconds or an HTTP date) as a time in ms, or
 * null when there is none or it cannot be read.
 *
 * @param {unknown} value
 * @param {number} [now]
 */
export function parseRetryAfter(value, now = Date.now()) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return now + Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isFinite(at) ? at : null;
}

/** A playlist that lists a variant stream on its own origin, or a segment. */
function listsStream(text, base) {
  if (!text.startsWith('#EXTM3U')) return false;
  if (text.includes('#EXTINF:')) {
    try {
      return parseHlsMedia(text, base).length > 0;
    } catch {
      return false;
    }
  }
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.some((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return false;
    const uri = lines[i + 1];
    if (!uri || uri.startsWith('#')) return false;
    try {
      sameOriginHlsUrl(uri, base);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Probe one playlist with ONE request (SPEC 22.13) and say how the host
 * answered: `{ verdict, failure, status, retryAfter }`.
 * - verdict 'on': a 200 whose text is a playlist listing a variant stream
 *   or a segment; 'off': 404 or 410; null: no verdict.
 * - failure true: no answer from the host (a timeout, a connection error, a
 *   refused redirect, a body that never arrived, a 5xx, a 403, a 429).
 *   Every other ending is an answer (a 200 that is no playlist, another 4xx).
 * - retryAfter: the raw Retry-After header of a 429 or 503, else null.
 *
 * @param {string} url - The camera's listed playlist.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 */
export async function probeHlsPlaylistAnswer(url, { fetchImpl, signal } = {}) {
  try {
    sameOriginHlsUrl(url, url);
  } catch {
    // Not an address the relay would ask: nothing is sent.
    return { verdict: null, failure: false, status: null, retryAfter: null };
  }
  let response = null;
  const capture = async (target, init) => {
    response = await (fetchImpl ?? globalThis.fetch)(target, init);
    return response;
  };
  let text;
  try {
    text = (
      await fetchHlsBytes(url, {
        fetchImpl: capture,
        signal,
        maxBytes: HLS_LIMITS.playlistBytes,
        timeoutMs: HLS_LIMITS.timeoutMs,
      })
    ).toString('utf8');
  } catch (error) {
    const status = response ? response.status : null;
    const answer = (verdict, failure) => ({
      verdict,
      failure,
      status,
      retryAfter:
        failure && (status === 429 || status === 503)
          ? (response.headers?.get?.('retry-after') ?? null)
          : null,
    });
    // No response at all: a timeout, a connection error, a refused redirect.
    if (!response) return answer(null, true);
    if (status === 404 || status === 410) return answer('off', false);
    if (status === 403 || status === 429 || status >= 500)
      return answer(null, true);
    // A 2xx whose body never arrived (timeout, connection lost) is no answer;
    // one refused by the relay's own rules (too large, redirected) is one.
    if (
      response.ok &&
      (error?.name === 'AbortError' ||
        error?.name === 'TimeoutError' ||
        error instanceof TypeError)
    )
      return answer(null, true);
    return answer(null, false);
  }
  return {
    verdict: listsStream(text, url) ? 'on' : null,
    failure: false,
    status: response?.status ?? 200,
    retryAfter: null,
  };
}

/**
 * Probe one playlist: 'on', 'off' or null (no verdict). One request.
 *
 * @param {string} url - The camera's listed playlist.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 */
export async function probeHlsPlaylist(url, options = {}) {
  return (await probeHlsPlaylistAnswer(url, options)).verdict;
}

/**
 * A probe's result, from the seam's vocabulary: 'on' | 'off' (answers),
 * null (an answer without a verdict) or
 * `{ verdict, failure, retryAfter }` (probeHlsPlaylistAnswer). A probe that
 * throws is a failure (no answer from the host).
 */
const outcomeOf = (value) => {
  if (value === 'on' || value === 'off')
    return { verdict: value, failure: false, retryAfter: null };
  if (value && typeof value === 'object') {
    const failure = value.failure === true;
    return {
      verdict:
        !failure && (value.verdict === 'on' || value.verdict === 'off')
          ? value.verdict
          : null,
      failure,
      retryAfter: value.retryAfter ?? null,
    };
  }
  return { verdict: null, failure: false, retryAfter: null };
};

/** Census objects made in this process (part of each lock's id). */
let censusSeq = 0;

/**
 * Whether a process with this pid runs on this machine: true, false (no such
 * process), or null (cannot tell). One owned by another user is alive.
 */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    return null;
  }
}

const exitSteps = new Set();
let exitHooked = false;
/**
 * Run `step` (synchronous) when this process exits, until the returned
 * function is called. One 'exit' listener serves every census.
 */
export function onProcessExit(step) {
  exitSteps.add(step);
  if (!exitHooked) {
    exitHooked = true;
    process.on('exit', () => {
      for (const run of [...exitSteps]) {
        try {
          run();
        } catch {
          /* the next census still gives its lock back */
        }
      }
    });
  }
  return () => exitSteps.delete(step);
}

function machineName() {
  try {
    return os.hostname() || '';
  } catch {
    return '';
  }
}

/**
 * @param {object} [options]
 * @param {boolean} [options.enabled=true] - false: every video camera is live.
 * @param {string|null} [options.dir=null] - Camera cache folder, or null.
 * @param {(cameraId: string) => number} [options.unavailable] - The relay's mark (ms left).
 * @param {(url: string, opts: {signal: AbortSignal, fetchImpl: typeof fetch}) => Promise<'on'|'off'|null|{verdict: 'on'|'off'|null, failure?: boolean, retryAfter?: string|null}>} [options.probe]
 *   - A test seam: 'on'/'off' and null are answers from the host; an object
 *     with `failure: true`, or a throw, is no answer (it counts for the breaker).
 * @param {typeof fetch} [options.fetchImpl] - Used by the default probe.
 * @param {() => number} [options.now]
 * @param {typeof setTimeout} [options.setTimer]
 * @param {typeof clearTimeout} [options.clearTimer]
 * @param {() => number} [options.random]
 * @param {() => number} [options.pid] - The process id written into the lock.
 * @param {string} [options.host] - This machine's name, written into the lock.
 * @param {(pid: number) => boolean|null} [options.pidAlive] - Whether a pid
 *   runs on this machine (null: cannot tell, counted as alive).
 * @param {object} [options.fs] - node:fs/promises seam.
 * @param {{readFileSync: Function, rmSync: Function}|null} [options.syncFs] -
 *   For the lock's removal at process exit; by default node:fs with the real
 *   fs, none with another fs.
 * @param {(step: () => void) => () => void} [options.atExit] - Registers a
 *   synchronous step for process exit; answers its removal.
 * @param {object} [options.limits]
 */
export function createOnAirCensus({
  enabled = true,
  dir = null,
  unavailable = () => 0,
  fetchImpl,
  probe = null,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  random = Math.random,
  pid = () => process.pid,
  host = machineName(),
  pidAlive = processAlive,
  fs = fsp,
  syncFs = fs === fsp ? fsSync : null,
  atExit = onProcessExit,
  limits = ONAIR_LIMITS,
} = {}) {
  const L = { ...ONAIR_LIMITS, ...limits };
  // The default probe sends its request through the counting fetch that
  // launch() hands it (opts.fetchImpl).
  const probeOf = probe ?? ((url, opts) => probeHlsPlaylistAnswer(url, opts));
  const active = new Set(L.activePacks.filter((pack) => !KEYED.has(pack)));
  /**
   * pack -> its breaker and budget (SPEC 22.13, 22.14): host failures in a
   * row, answers without a verdict since the last verdict (`blanks`), the
   * breaker's pause length and end, the end of the host's own wait
   * (`retryUntil`: only time ends it), whether the one probe after a pause
   * is in flight, and the times of the probe requests of the last hour
   * (oldest first).
   */
  const packs = new Map();
  const packOf = (pack) => {
    let p = packs.get(pack);
    if (!p) {
      p = {
        failures: 0,
        blanks: 0,
        pauseMs: 0,
        pausedUntil: null,
        retryUntil: null,
        trial: false,
        requests: [],
      };
      packs.set(pack, p);
    }
    return p;
  };
  /** The breaker is open: 6 failures in a row, or 12 answers without a verdict since the last verdict. */
  const isOpen = (p) =>
    p.failures >= L.breakerFailures || p.blanks >= L.noVerdictToOpen;
  /** The host's own wait (a Retry-After) has not ended. */
  const isHeld = (p, t) => p.retryUntil !== null && t < p.retryUntil;
  /** Open, or held by the host's own wait. */
  const isPaused = (pack, t = now()) => {
    const p = packs.get(pack);
    return (
      Boolean(p) &&
      (isOpen(p) ||
        (p.pausedUntil !== null && t < p.pausedUntil) ||
        isHeld(p, t))
    );
  };
  /** Probe requests to `pack` in the rolling hour before `t`. */
  const requestsLastHour = (pack, t = now()) => {
    const p = packs.get(pack);
    if (!p) return 0;
    while (p.requests.length && t - p.requests[0] >= L.budgetWindowMs)
      p.requests.shift();
    return p.requests.length;
  };
  /**
   * The earliest time a probe of `pack` may be launched: `t` (now), a later
   * time (a pause, the host's own wait, the budget), or Infinity (the one
   * probe after a pause is in flight; its answer kicks the census).
   */
  const packGate = (pack, t) => {
    const p = packs.get(pack);
    if (!p) return t;
    if (isOpen(p) && p.trial) return Infinity;
    let at = t;
    if (p.pausedUntil !== null && p.pausedUntil > at) at = p.pausedUntil;
    if (p.retryUntil !== null && p.retryUntil > at) at = p.retryUntil;
    const used = requestsLastHour(pack, t);
    if (used >= L.budgetPerHour)
      at = Math.max(at, p.requests[used - L.budgetPerHour] + L.budgetWindowMs);
    return at;
  };
  /** The pack can be asked now: not paused and budget left (else its cameras hold nothing). */
  const asksNow = (pack, t = now()) =>
    !isPaused(pack, t) && packGate(pack, t) <= t;
  /** Keep the host's own wait until `until`, at most 24 h ahead; the later end wins. */
  const holdUntil = (p, until, t) => {
    if (until === null || !Number.isFinite(until) || until <= t) return;
    const end = Math.min(until, t + L.retryAfterMaxMs);
    if (end > (p.retryUntil ?? -Infinity)) p.retryUntil = end;
  };
  /**
   * After a pack's counts changed: a breaker that just opened pauses 20 min;
   * the one probe after a pause that leaves it open doubles the pause (up to
   * 6 h); a closed breaker has no pause. The host's own wait is not touched.
   */
  const settleBreaker = (p, wasOpen, trial, t) => {
    const open = isOpen(p);
    if (open && !wasOpen) {
      p.pauseMs = L.breakerMs;
      p.pausedUntil = t + p.pauseMs;
    } else if (open && trial) {
      p.pauseMs = Math.min(L.breakerMaxMs, p.pauseMs * 2 || L.breakerMs);
      p.pausedUntil = t + p.pauseMs;
    } else if (!open) {
      p.pauseMs = 0;
      p.pausedUntil = null;
    }
  };
  const packKey = (p) =>
    `${p.failures} ${p.blanks} ${p.pauseMs} ${p.pausedUntil} ${p.retryUntil}`;
  /** The census may launch (the saved file was read, or there is none). */
  let fileRead = dir === null;
  /** cameraId -> { state: 'on'|'off', at, due, serveUntil, offs, fails, until?, confirm? } */
  const entries = new Map();
  /** cameraId -> a saved verdict 24 h to 30 days old: never served. */
  const priors = new Map();
  /** cameraId -> consecutive no-verdict probes of a camera with no verdict yet. */
  const pendingFails = new Map();
  /** cameraId -> earliest next probe of a camera without a verdict. */
  const retryAt = new Map();
  /** cameraId -> when a probe gave no verdict (SPEC 22.9: such a camera does not hold the list). */
  const noVerdict = new Map();
  let catalog = null;
  /** The video rows of `catalog` and the ACTIVE ones among them. */
  let video = [];
  let probed = [];
  let probedIds = new Set();
  let videoIds = new Set();
  let lastDemand = -Infinity;
  let inFlight = 0;
  let lastLaunch = -Infinity;
  let timer = null;
  let closed = false;
  let revision = 0;
  let dirty = false;
  let lastSave = -Infinity;
  let saveTimer = null;
  const controller = new AbortController();
  const waiters = new Set();
  const stats = {
    probes: 0,
    on: 0,
    off: 0,
    none: 0,
    requests: 0,
    firstRequestAt: null,
    lastRequestAt: null,
    confirmedOn: 0,
    confirmedOff: 0,
    passStartedAt: null,
    passEndedAt: null,
  };
  // The lock (SPEC 22.14): one census per cache folder probes and writes.
  const lockFile = dir === null ? null : path.join(dir, ONAIR_LOCK);
  censusSeq += 1;
  const lockId = `${pid()}-${censusSeq}-${now()}`;
  /** 'held' (this census probes and writes), 'follower' (another one does), or 'none'. */
  let lock = 'none';
  /** When this census last wrote (or made) its lock. */
  let lastBeat = -Infinity;
  /** Since when the lock could not be read (a lock half written, or garbage). */
  let unreadableSince = null;
  /** Lock and file work, one step at a time. */
  let lockChain = Promise.resolve();
  /** Removes the lock's step at process exit (registered while held). */
  let exitStepOff = null;
  let cycleTimer = null;
  let cycleRun = null;
  /** Waits on the census's clock that close() cuts short. */
  const pauses = new Set();

  /** A new revision: waiters look again. Nothing learned, nothing to save. */
  const touch = () => {
    revision += 1;
    for (const wake of [...waiters]) wake();
  };
  /** The census learned something: a new revision, and the file is behind. */
  const bump = () => {
    dirty = true;
    touch();
  };
  const jittered = (ms) => Math.round(ms * (1 + L.jitter * (2 * random() - 1)));

  /** Cameras the census may probe: ACTIVE pack, HLS, never a keyed pack. */
  const probeable = (source) =>
    active.has(source.pack) &&
    !KEYED.has(source.pack) &&
    normalizeFeedType(source.feedType) === 'hls' &&
    /^https?:\/\//i.test(source.url || '') &&
    /\.m3u8(?:\?|$)/i.test(source.url || '');

  /** The saved file, parsed, or null (none, or unreadable). */
  const readSaved = async () => {
    try {
      const raw = JSON.parse(
        await fs.readFile(path.join(dir, ONAIR_FILE), 'utf8'),
      );
      return raw && typeof raw === 'object' ? raw : null;
    } catch {
      return null;
    }
  };

  /**
   * Take what a saved file holds: at start, when this census takes the
   * lock, and every 30 s while another census holds it (SPEC 22.14).
   * Cameras: the newer verdict wins; one 24 h to 30 days old is a prior.
   * Packs: the file's breaker (the census that probes is its authority), the
   * later of the two host waits, the requests of both; the last launch is
   * the newest saved request. Whether a camera aged out or the bound
   * dropped one.
   */
  const adopt = (raw, t) => {
    let agedOut = false;
    const cameras =
      raw.cameras && typeof raw.cameras === 'object' ? raw.cameras : {};
    for (const [id, e] of Object.entries(cameras)) {
      if (e?.state !== 'on' && e?.state !== 'off') continue;
      const at = Number(e.at);
      if (!Number.isFinite(at) || at > t) continue;
      const known = Math.max(
        entries.get(id)?.at ?? -Infinity,
        priors.get(id)?.at ?? -Infinity,
      );
      if (at <= known) continue;
      if (t - at >= L.maxAgeMs) {
        // Too old to serve; kept as a prior while younger than 30 days.
        if (t - at < L.priorMaxAgeMs) priors.set(id, { ...e, at });
        else agedOut = true;
        continue;
      }
      const due =
        typeof e.due === 'number' && Number.isFinite(e.due) ? e.due : at;
      entries.set(id, {
        state: e.state,
        at,
        due,
        serveUntil: due + L.overdueGraceMs,
        offs: Math.max(0, Number(e.offs) || 0),
        fails: 0,
        ...(Number.isFinite(Number(e.until)) ? { until: Number(e.until) } : {}),
      });
    }
    // The breaker, the host's wait and the budget of each ACTIVE pack (SPEC
    // 22.13, 22.14): a restart does not start asking again.
    const saved =
      raw.packs && typeof raw.packs === 'object' && !Array.isArray(raw.packs)
        ? raw.packs
        : {};
    const cap = Math.max(L.breakerMaxMs, L.retryAfterMaxMs);
    const count = (v) => Math.min(1e6, Math.max(0, Math.floor(Number(v) || 0)));
    const timeOf = (v) =>
      v !== null && v !== undefined && Number.isFinite(Number(v))
        ? Number(v)
        : null;
    for (const pack of active) {
      const s =
        saved[pack] && typeof saved[pack] === 'object' ? saved[pack] : {};
      const p = packOf(pack);
      p.failures = count(s.failures);
      p.blanks = count(s.blanks);
      p.pauseMs = Math.min(cap, Math.max(0, Number(s.pauseMs) || 0));
      const until = timeOf(s.pausedUntil);
      p.pausedUntil = until === null ? null : Math.min(until, t + cap);
      let retry = timeOf(s.retryUntil);
      // A file from before SPEC 22.14 kept a host's wait in pausedUntil
      // while the breaker was closed: it is that wait.
      if (!('retryUntil' in s) && p.pausedUntil !== null && !isOpen(p))
        retry = p.pausedUntil;
      if (!isOpen(p)) {
        p.pauseMs = 0;
        p.pausedUntil = null;
      }
      holdUntil(p, retry, t);
      const requests = (Array.isArray(s.requests) ? s.requests : [])
        .map(Number)
        .filter(
          (at) => Number.isFinite(at) && at <= t && t - at < L.budgetWindowMs,
        );
      p.requests = [...new Set([...p.requests, ...requests])].sort(
        (a, b) => a - b,
      );
      // The 1.5 s gap holds across a restart and a takeover.
      if (p.requests.length)
        lastLaunch = Math.max(lastLaunch, p.requests[p.requests.length - 1]);
    }
    return trim() || agedOut;
  };

  const loaded = (async () => {
    if (dir === null) return;
    // The census is fully built before anything below runs (kick at the end).
    await null;
    try {
      const raw = await readSaved();
      // Cameras of other catalogs stay (not served, not probed). Only a
      // camera aged out or past the bound changes the file; turning a
      // verdict into a prior does not (the saved record is the same).
      if (raw) {
        if (adopt(raw, now())) dirty = true;
        touch();
      }
    } catch {
      /* an unreadable file: everything is unknown */
    } finally {
      fileRead = true;
    }
    // A demand that came while the file was read starts now.
    kick();
  })();

  /**
   * Keep at most `rememberMax` cameras (verdicts and priors together): the
   * ones whose last verdict is oldest go first. Whether any went.
   */
  const trim = () => {
    const ids = new Set([...priors.keys(), ...entries.keys()]);
    const excess = ids.size - L.rememberMax;
    if (excess <= 0) return false;
    const lastAt = (id) =>
      Math.max(
        entries.get(id)?.at ?? -Infinity,
        priors.get(id)?.at ?? -Infinity,
      );
    const oldest = [...ids].sort((a, b) => lastAt(a) - lastAt(b));
    for (const id of oldest.slice(0, excess)) {
      entries.delete(id);
      priors.delete(id);
    }
    return true;
  };

  /** Drop verdicts and priors 30 days old or older. Whether any went. */
  const ageOut = (t) => {
    let any = false;
    for (const map of [priors, entries])
      for (const [id, e] of [...map])
        if (t - e.at >= L.priorMaxAgeMs) {
          map.delete(id);
          any = true;
        }
    return any;
  };

  /**
   * The bookkeeping of probes without a verdict (SPEC 22.14) is kept for
   * cameras that left the served catalog, so a catalog that flips does not
   * wipe a camera's back-off. It leaves 24 h after the camera's last such
   * probe, or by the bound of 5,000 cameras (the oldest first); a probe in
   * flight keeps it.
   */
  const prune = (t = now()) => {
    const lastBlank = (id) => noVerdict.get(id) ?? -Infinity;
    const drop = (id) => {
      pendingFails.delete(id);
      retryAt.delete(id);
      noVerdict.delete(id);
    };
    const kept = [];
    for (const id of new Set([
      ...pendingFails.keys(),
      ...retryAt.keys(),
      ...noVerdict.keys(),
    ])) {
      if (retryAt.get(id) === Infinity) continue;
      if (t - lastBlank(id) >= L.maxAgeMs) drop(id);
      else kept.push(id);
    }
    const excess = kept.length - L.rememberMax;
    if (excess > 0)
      kept
        .sort((a, b) => lastBlank(a) - lastBlank(b))
        .slice(0, excess)
        .forEach(drop);
  };

  /** Use `sources` as the served catalog (the same array again is free). */
  const setCatalog = (sources) => {
    if (!Array.isArray(sources) || sources === catalog) return;
    catalog = sources;
    video = sources.filter(isLiveFeed);
    probed = video.filter(probeable);
    probedIds = new Set(probed.map((source) => source.id));
    videoIds = new Set(video.map((source) => source.id));
    prune();
    // A catalog alone teaches nothing: a new revision, no save.
    touch();
    kick();
  };

  /** 'on', 'off' or 'unknown' for one video row of the served catalog. */
  const stateOf = (source) => {
    if (!enabled) return 'on';
    if (unavailable(source.id) > 0) return 'off';
    const entry = entries.get(source.id);
    if (!probeable(source)) {
      // Passive: on unless a held off says otherwise.
      if (entry?.state === 'off' && entry.until > now()) return 'off';
      return 'on';
    }
    // SPEC 22.13: while its pack is paused (the host does not answer, or
    // asked us to wait) no camera of it is served, also not a fresh on: it
    // could not be played. Its verdict stays as it was and is served again
    // once the pause ends, if it is still fresh.
    if (isPaused(source.pack)) return 'unknown';
    // SPEC 22.9: served only while fresh; past that the verdict is a prior.
    return entry && now() <= entry.serveUntil ? entry.state : 'unknown';
  };

  const complete = () =>
    !enabled || probed.every((source) => stateOf(source) !== 'unknown');

  /** The last verdict known of a camera, fresh or not (an entry, else a saved prior). */
  const priorOff = (id) =>
    (entries.get(id)?.state ?? priors.get(id)?.state) === 'off';
  /** The same, `on` (for one that holds the list: a stale on or a prior on). */
  const priorOn = (id) =>
    (entries.get(id)?.state ?? priors.get(id)?.state) === 'on';

  /** Asked since it became unknown, and no verdict came (SPEC 22.9). */
  const askedBlank = (id) =>
    (noVerdict.get(id) ?? -Infinity) >
    (entries.get(id)?.serveUntil ?? -Infinity);

  /**
   * Whether a live list waits for this ACTIVE camera: unknown, its prior is
   * not `off` (SPEC 22.8), it was not asked in vain since it became
   * unknown (SPEC 22.9), and its pack can be asked now (not paused, budget
   * left; SPEC 22.13).
   */
  const holds = (source) =>
    stateOf(source) === 'unknown' &&
    !priorOff(source.id) &&
    !askedBlank(source.id) &&
    asksNow(source.pack);

  /** The names of the ACTIVE packs paused now (SPEC 22.13). */
  const paused = () => {
    const t = now();
    return [...active].filter((pack) => isPaused(pack, t));
  };

  /**
   * Per ACTIVE pack, for /status: paused, the end of the pause (the later
   * of the breaker's end and the host's own wait), the pause's length (the
   * breaker's, or the time left of the host's wait when that ends later),
   * the host failures in a row and the budget used.
   */
  const packStats = () => {
    const t = now();
    const out = {};
    for (const pack of active) {
      const p = packOf(pack);
      const on = isPaused(pack, t);
      const hostLater =
        isHeld(p, t) && p.retryUntil > (p.pausedUntil ?? -Infinity);
      out[pack] = {
        paused: on,
        pausedUntil: on ? (hostLater ? p.retryUntil : p.pausedUntil) : null,
        pauseMs: on ? (hostLater ? p.retryUntil - t : p.pauseMs) : 0,
        hostFailures: p.failures,
        requestsLastHour: requestsLastHour(pack, t),
      };
    }
    return out;
  };

  /** The live list may be served: no ACTIVE camera holds it. */
  const ready = () => !enabled || !probed.some(holds);

  const counts = () => {
    const c = { total: video.length, on: 0, off: 0, unknown: 0 };
    for (const source of video) c[stateOf(source)] += 1;
    return c;
  };

  /** Ids of the served video cameras that are on air now, in catalog order. */
  const liveIds = () =>
    video.filter((source) => stateOf(source) === 'on').map((s) => s.id);

  const snapshot = () => {
    const cameras = {};
    const c = { total: video.length, on: 0, off: 0, unknown: 0 };
    for (const source of video) {
      const state = stateOf(source);
      c[state] += 1;
      if (state !== 'unknown') cameras[source.id] = state;
    }
    return {
      now: now(),
      enabled,
      complete: complete(),
      counts: c,
      cameras,
      paused: paused(),
    };
  };

  /** A route asked in the last 5 min; a negative age (clock set back) is none. */
  const demanded = () => {
    const age = now() - lastDemand;
    return age >= 0 && age <= L.demandMs;
  };

  /**
   * A route asked: probes may run for the next 5 minutes. With a folder the
   * first demand also asks for the lock (SPEC 22.14); the promise resolves
   * once that is settled. It never rejects; the routes do not wait for it.
   */
  const demand = () => {
    lastDemand = now();
    kick();
    if (dir === null || !enabled || closed) return Promise.resolve();
    if (cycleRun) return cycleRun;
    if (cycleTimer) return Promise.resolve();
    return runCycle();
  };

  const dueAt = (source) => {
    const entry = entries.get(source.id);
    if (entry) return entry.due;
    return retryAt.get(source.id) ?? -Infinity;
  };

  // ---- The lock (SPEC 22.14) ----

  /** Run one step of lock or file work after the ones before it; never rejects. */
  const serial = (step) => {
    const run = lockChain.then(step).catch(() => false);
    lockChain = run;
    return run;
  };
  /** Wait `ms` on the census's clock; close() cuts it short. */
  const pauseFor = (ms) =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      let handle = null;
      const done = () => {
        pauses.delete(done);
        if (handle) clearTimer(handle);
        resolve();
      };
      pauses.add(done);
      handle = setTimer(done, ms);
      handle?.unref?.();
    });
  const lockBody = () =>
    JSON.stringify({ pid: pid(), host, id: lockId, beat: now() });
  /** The lock as found: null (none), `{ id, beat, pid, host }`, or `{ bad: true }` (not readable as a lock). */
  const readLock = async () => {
    let text;
    try {
      text = await fs.readFile(lockFile, 'utf8');
    } catch (error) {
      return error?.code === 'ENOENT' ? null : { bad: true };
    }
    try {
      const raw = JSON.parse(text);
      const beat = Number(raw?.beat);
      if (typeof raw?.id === 'string' && Number.isFinite(beat))
        return {
          id: raw.id,
          beat,
          pid: Number.isSafeInteger(raw.pid) && raw.pid > 0 ? raw.pid : null,
          host: typeof raw.host === 'string' && raw.host ? raw.host : null,
        };
    } catch {
      /* half written, or not a lock */
    }
    return { bad: true };
  };
  const isMine = (seen) => Boolean(seen) && !seen.bad && seen.id === lockId;
  /**
   * The holder of another's lock is known to be gone: the lock was written
   * on this machine by another process, and its pid is no longer alive. A
   * lock of this same process, of another machine or without the machine's
   * name, and a pid that cannot be judged, keep the heartbeat rule.
   */
  const holderGone = (seen) => {
    if (seen.pid === null || seen.pid === pid() || !host || seen.host !== host)
      return false;
    try {
      return pidAlive(seen.pid) === false;
    } catch {
      return false;
    }
  };
  /** At process exit: the lock goes, only while it is still this census's own. */
  const releaseAtExit = () => {
    try {
      if (JSON.parse(syncFs.readFileSync(lockFile, 'utf8'))?.id === lockId)
        syncFs.rmSync(lockFile, { force: true });
    } catch {
      /* gone already, or not readable as a lock: left as it is */
    }
  };
  const exitStepOn = () => {
    if (exitStepOff || !syncFs || typeof atExit !== 'function') return;
    try {
      exitStepOff = atExit(releaseAtExit) ?? null;
    } catch {
      exitStepOff = null;
    }
  };
  const exitStepGone = () => {
    try {
      exitStepOff?.();
    } catch {
      /* nothing to undo */
    }
    exitStepOff = null;
  };
  /** Make the lock only if there is none (exclusive): 'made', 'exists' or 'failed'. */
  const createLock = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fs.writeFile(lockFile, lockBody(), { flag: 'wx' });
        return 'made';
      } catch (error) {
        if (error?.code === 'EEXIST') return 'exists';
        if (error?.code !== 'ENOENT' || attempt) return 'failed';
        // The folder is not there yet (its first demand).
        await fs.mkdir(dir, { recursive: true }).catch(() => {});
      }
    }
    return 'failed';
  };
  /** Write the lock anew (a whole file, then rename): a heartbeat or a takeover. */
  const writeLock = async () => {
    const temp = `${lockFile}.${lockId}.tmp`;
    try {
      await fs.writeFile(temp, lockBody());
      await fs.rename(temp, lockFile);
      return true;
    } catch {
      await fs.rm?.(temp, { force: true }).catch(() => {});
      return false;
    }
  };
  const won = () => {
    lock = 'held';
    lastBeat = now();
    unreadableSince = null;
    exitStepOn();
    return true;
  };
  const lost = () => {
    lock = 'follower';
    return false;
  };
  /**
   * Take the lock: made when there is none; a holder whose heartbeat is
   * under 2 min old keeps it; an older one (or a lock that could not be
   * read for 2 min) is written anew and read back a moment later to see
   * who won. A lock that cannot be made at all is a lock not held (nothing
   * is probed then). Whether this census holds it now.
   */
  const takeLocked = async () => {
    if (lock === 'held') return true;
    let made = await createLock();
    if (made === 'made') return won();
    if (made === 'failed') return lost();
    const seen = await readLock();
    if (seen === null) {
      made = await createLock();
      return made === 'made' ? won() : lost();
    }
    if (isMine(seen)) return won();
    const t = now();
    let stale;
    if (seen.bad) {
      unreadableSince ??= t;
      stale = t - unreadableSince >= L.lockStaleMs;
    } else {
      unreadableSince = null;
      const age = t - seen.beat;
      // A heartbeat far ahead (a clock set back) is no sign of life either,
      // nor is a fresh one whose process is gone (a server stopped with a
      // kill): that lock is taken over at once.
      stale = age >= L.lockStaleMs || age <= -L.lockStaleMs || holderGone(seen);
    }
    if (!stale) return lost();
    if (!(await writeLock())) return lost();
    await pauseFor(L.lockSettleMs);
    return isMine(await readLock()) ? won() : lost();
  };
  /**
   * The holder's heartbeat (every 30 s while demanded, and at every save):
   * the lock is still its own, and is written anew. A lock another census
   * took over makes this one a follower; a missing one is made again.
   * Whether this census still holds it.
   */
  const beatLocked = async () => {
    if (lock !== 'held') return false;
    const seen = await readLock();
    if (seen && !seen.bad && seen.id !== lockId) return lost();
    if (seen === null) {
      if ((await createLock()) !== 'made') return lost();
    } else if (!(await writeLock())) return lost();
    lastBeat = now();
    return true;
  };
  /** Give the lock back: it is removed only while it is still this census's own. */
  const releaseLocked = async () => {
    const held = lock === 'held';
    lock = 'none';
    if (held && isMine(await readLock()))
      await fs.rm?.(lockFile, { force: true }).catch(() => {});
    if (held) exitStepGone();
  };
  /** Read the file again and take what it holds. */
  const rereadLocked = async () => {
    const raw = await readSaved();
    if (!raw) return;
    adopt(raw, now());
    touch();
  };
  /** This census may launch: no folder, or it holds the lock with a heartbeat under 2 min old. */
  const mayProbe = () =>
    dir === null || (lock === 'held' && now() - lastBeat < L.lockStaleMs);

  /**
   * Write the file (inside the lock's chain). Only the holder of the lock
   * writes: a census without it takes it first and reads the file again (a
   * newer verdict of the last holder is kept); a holder refreshes its
   * heartbeat first. Whether it was written.
   */
  const writeLocked = async () => {
    if (lock !== 'held') {
      if (!(await takeLocked())) return false;
      await rereadLocked();
    } else if (!(await beatLocked())) return false;
    dirty = false;
    lastSave = now();
    ageOut(lastSave);
    trim();
    const cameras = {};
    // Priors first, so a fresh verdict of the same camera replaces its prior.
    for (const [id, e] of priors)
      cameras[id] = {
        state: e.state,
        at: e.at,
        due: Number.isFinite(Number(e.due)) ? Number(e.due) : e.at,
        offs: Math.max(0, Number(e.offs) || 0),
        ...(Number.isFinite(Number(e.until)) ? { until: Number(e.until) } : {}),
      };
    for (const [id, e] of entries)
      cameras[id] = {
        state: e.state,
        at: e.at,
        // A probe in flight keeps due at Infinity; its scheduled due is saved.
        due: Number.isFinite(e.due) ? e.due : e.serveUntil - L.overdueGraceMs,
        offs: e.offs,
        ...(e.until !== undefined ? { until: e.until } : {}),
      };
    // Each ACTIVE pack's breaker, the host's wait and the request times of
    // its last hour.
    const packsOut = {};
    for (const [pack, p] of packs) {
      const requests = p.requests.filter(
        (at) => lastSave - at < L.budgetWindowMs,
      );
      const retryUntil = isHeld(p, lastSave) ? p.retryUntil : null;
      if (
        p.failures === 0 &&
        p.blanks === 0 &&
        p.pausedUntil === null &&
        retryUntil === null &&
        !requests.length
      )
        continue;
      packsOut[pack] = {
        failures: p.failures,
        blanks: p.blanks,
        pauseMs: p.pauseMs,
        pausedUntil: p.pausedUntil,
        retryUntil,
        requests,
      };
    }
    const json = JSON.stringify({
      v: 1,
      savedAt: lastSave,
      cameras,
      packs: packsOut,
    });
    const file = path.join(dir, ONAIR_FILE);
    const temp = `${file}.${pid()}.${process.hrtime.bigint()}.tmp`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(temp, json);
      await fs.rename(temp, file);
    } catch {
      await fs.rm?.(temp, { force: true }).catch(() => {});
    }
    return true;
  };

  const save = async () => {
    // A census switched off writes no file, ever (SPEC 22.9).
    if (dir === null || !enabled) return;
    // Never before the file was read: that would write over what it holds.
    await loaded;
    await serial(async () => {
      if (!dirty) return;
      const had = lock === 'held';
      await writeLocked();
      // A save that took the lock without demand (the relay's knowledge, a
      // trim at start) gives it back at once.
      if (!had && lock === 'held' && !demanded() && inFlight === 0)
        await releaseLocked();
    });
  };
  /**
   * At most one write every 30 s, also when a pass that a live list waited
   * for ends (`passEnded`: written at once only when the last write is 30 s
   * old; SPEC 22.14), plus one at close. A census that follows another one's
   * lock writes nothing.
   */
  const scheduleSave = (passEnded = false) => {
    if (dir === null || !enabled || !dirty || closed || lock === 'follower')
      return;
    if (passEnded && now() - lastSave >= L.saveEveryMs) {
      if (saveTimer) clearTimer(saveTimer);
      saveTimer = null;
      save();
      return;
    }
    if (saveTimer) return;
    saveTimer = setTimer(
      () => {
        saveTimer = null;
        save();
      },
      Math.max(0, lastSave + L.saveEveryMs - now()),
    );
    saveTimer.unref?.();
  };

  /**
   * The lock's round: at the first demand, then every 30 s while demanded.
   * The holder writes its heartbeat; once its demand has ended for good (5
   * min without a request, no probe in flight) it writes what it learned
   * and gives the lock back. A census without the lock tries for it and
   * reads the file again (the holder's verdicts and pauses).
   */
  const runCycle = () => {
    if (cycleRun) return cycleRun;
    cycleRun = serial(async () => {
      if (closed || dir === null || !enabled) return;
      await loaded;
      if (closed) return;
      if (lock === 'held') {
        if (!demanded() && inFlight === 0) {
          if (dirty) await writeLocked();
          await releaseLocked();
          return;
        }
        if (!(await beatLocked())) await rereadLocked();
        return;
      }
      if (!demanded()) {
        lock = 'none';
        return;
      }
      await takeLocked();
      await rereadLocked();
    }).then(() => {
      cycleRun = null;
      try {
        if (!closed && (lock === 'held' || (lock === 'follower' && demanded())))
          armCycle();
        kick();
      } catch {
        /* never thrown to a route */
      }
    });
    return cycleRun;
  };
  const armCycle = () => {
    if (cycleTimer || closed) return;
    cycleTimer = setTimer(() => {
      cycleTimer = null;
      runCycle();
    }, L.lockBeatMs);
    cycleTimer.unref?.();
  };

  const record = (id, verdict) => {
    const t = now();
    const entry = entries.get(id);
    if (entry?.confirm && verdict === 'on') stats.confirmedOn += 1;
    if (entry?.confirm && verdict === 'off') stats.confirmedOff += 1;
    const wasFresh = entry !== undefined && t <= entry.serveUntil;
    if (verdict === 'on') {
      pendingFails.delete(id);
      retryAt.delete(id);
      noVerdict.delete(id);
      const changed = entry?.state !== 'on' || !wasFresh;
      const due = t + jittered(L.onRecheckMs);
      entries.set(id, {
        state: 'on',
        at: t,
        due,
        serveUntil: due + L.overdueGraceMs,
        offs: 0,
        fails: 0,
      });
      stats.on += 1;
      if (changed) bump();
      else dirty = true;
    } else if (verdict === 'off') {
      pendingFails.delete(id);
      retryAt.delete(id);
      noVerdict.delete(id);
      // A first off (no verdict before, or on) is asked again 90 s later;
      // a second off in a row waits offRecheckMs, then doubles to the cap.
      // A saved prior off counts as the first (SPEC 22.9: no confirmation).
      const offs =
        entry?.state === 'off'
          ? entry.offs + 1
          : !entry && priors.get(id)?.state === 'off'
            ? 2
            : 1;
      const first = offs === 1;
      const due =
        t +
        (first
          ? L.confirmOffMs
          : Math.min(L.offRecheckMaxMs, L.offRecheckMs * 2 ** (offs - 2)));
      entries.set(id, {
        state: 'off',
        at: t,
        due,
        serveUntil: due + L.overdueGraceMs,
        offs,
        fails: 0,
        ...(first ? { confirm: true } : {}),
      });
      stats.off += 1;
      bump();
    } else {
      stats.none += 1;
      // Asked while unknown and no verdict: it no longer holds the list.
      if (!wasFresh) noVerdict.set(id, t);
      const fails = (entry ? entry.fails : (pendingFails.get(id) ?? 0)) + 1;
      // SPEC 22.14: a camera already off (also a saved prior off) stays on
      // its slow off ladder; an answer without a verdict is no reason to
      // ask it again in 5 min.
      if (fails >= L.failuresToOff || priorOff(id)) {
        record(id, 'off');
        return;
      }
      const wait = Math.min(L.failRetryMaxMs, L.failRetryMs * 2 ** (fails - 1));
      if (entry) {
        entry.fails = fails;
        entry.due = t + wait;
      } else {
        pendingFails.set(id, fails);
        retryAt.set(id, t + wait);
      }
      dirty = true;
    }
  };

  /**
   * A probe of `pack` ended (SPEC 22.13, 22.14): a failure counts toward the
   * breaker and its Retry-After is kept as the host's own wait; any answer
   * ends the failure count; an answer without a verdict counts toward the
   * other count, and a verdict ends it. The breaker opens, doubles or
   * closes accordingly (settleBreaker).
   */
  const noteHost = (pack, { verdict, failure, retryAfter }, trial) => {
    const p = packOf(pack);
    const t = now();
    if (trial) p.trial = false;
    const before = packKey(p);
    const wasOpen = isOpen(p);
    if (failure) {
      p.failures += 1;
      holdUntil(p, parseRetryAfter(retryAfter, t), t);
    } else {
      p.failures = 0;
      p.blanks = verdict ? 0 : p.blanks + 1;
    }
    settleBreaker(p, wasOpen, trial, t);
    if (packKey(p) !== before) bump();
  };

  /**
   * For the video relay (SPEC 22.14): a relay request to the host of `pack`
   * ended. A failure counts toward the breaker, a retry-after (ms) is kept
   * as the host's own wait. An answer that is no failure ends the failure
   * count and closes a breaker that failures opened; it is no verdict (it
   * does not close one that answers without a verdict opened) and it never
   * ends the host's wait. Safe at any time; it never throws and never
   * launches before the file is read or after close.
   */
  const noteHostAnswer = (pack, answer) => {
    try {
      if (!enabled || closed || !active.has(pack)) return;
      const p = packOf(pack);
      const t = now();
      const before = packKey(p);
      const wasOpen = isOpen(p);
      if (answer?.failure === true) p.failures += 1;
      else p.failures = 0;
      const ms = answer?.retryAfterMs;
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0)
        holdUntil(p, t + ms, t);
      settleBreaker(p, wasOpen, false, t);
      if (packKey(p) === before) return;
      bump();
      scheduleSave(false);
      // A breaker the relay closed: the census may ask again.
      if (wasOpen && !isOpen(p)) kick();
    } catch {
      /* the relay never sees an error from here */
    }
  };

  /** For the video relay: whether `pack` is paused now (false for a pack the census does not probe). */
  const packPaused = (pack) => {
    try {
      return enabled && active.has(pack) && isPaused(pack, now());
    } catch {
      return false;
    }
  };

  const launch = (source) => {
    const t = now();
    inFlight += 1;
    lastLaunch = t;
    stats.probes += 1;
    const p = packOf(source.pack);
    // The one probe after a pause (half-open): nothing else of the pack
    // until it answers.
    const trial = isOpen(p);
    if (trial) p.trial = true;
    // The budget counts the probe's request before it is sent; a probe that
    // sent more (the default probe sends one) counts each further one. A
    // request is part of the saved budget, also one in flight at close.
    p.requests.push(t);
    dirty = true;
    let sent = 0;
    const counted = (url, init) => {
      const at = now();
      sent += 1;
      stats.requests += 1;
      stats.firstRequestAt ??= at;
      stats.lastRequestAt = at;
      if (sent > 1) {
        p.requests.push(at);
        dirty = true;
      }
      return (fetchImpl ?? globalThis.fetch)(url, init);
    };
    // Not due again until this probe answers.
    const entry = entries.get(source.id);
    const retryBefore = retryAt.get(source.id);
    if (entry) entry.due = Infinity;
    else retryAt.set(source.id, Infinity);
    Promise.resolve()
      .then(() =>
        probeOf(source.url, { signal: controller.signal, fetchImpl: counted }),
      )
      .then(outcomeOf, () => ({
        verdict: null,
        failure: true,
        retryAfter: null,
      }))
      .then((outcome) => {
        inFlight -= 1;
        if (closed) return;
        // What the host said counts for its pack, served camera or not.
        noteHost(source.pack, outcome, trial);
        // A camera that left the catalog meanwhile is not recorded; what was
        // known of it stays, due again as it was before this probe. The
        // freed slot goes to the next camera that is due.
        if (!videoIds.has(source.id)) {
          const kept = entries.get(source.id);
          if (kept?.due === Infinity)
            kept.due = kept.serveUntil - L.overdueGraceMs;
          else if (!kept && retryAt.get(source.id) === Infinity) {
            if (retryBefore === undefined) retryAt.delete(source.id);
            else retryAt.set(source.id, retryBefore);
          }
          kick();
          return;
        }
        record(source.id, outcome.verdict);
        kick();
      });
  };

  /** Launch what is due within the pace; arm one timer for the next step. */
  const kick = () => {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
    if (!enabled || closed || !fileRead || !demanded() || !mayProbe()) {
      // What the last probes of a demand window taught is still saved.
      scheduleSave(false);
      return;
    }
    const t = now();
    // Cameras that hold the list are asked first, at the same pace as every
    // other probe (SPEC 22.13: at most 2 in flight, 1.5 s apart, always).
    const waiting = !ready();
    let passEnded = false;
    if (
      waiting &&
      (stats.passStartedAt === null || stats.passEndedAt !== null)
    ) {
      // passStartedAt/passEndedAt: the last pass that a live list waited for.
      stats.passStartedAt = t;
      stats.passEndedAt = null;
    } else if (
      !waiting &&
      stats.passStartedAt !== null &&
      stats.passEndedAt === null
    ) {
      stats.passEndedAt = t;
      passEnded = true;
    }
    let next = Infinity;
    // A camera the relay marked is asked again right after its mark ends
    // (or after its pack's pause).
    for (const source of probed) {
      const ms = unavailable(source.id);
      if (ms > 0 && dueAt(source) !== Infinity)
        next = Math.min(next, Math.max(t + ms, packGate(source.pack, t)));
    }
    // Cameras that hold the list first (asked now), then what is due, an
    // off (fresh or old) last. Among those that hold it, the ones on at the
    // last check go before the never judged: an off-air stream answers its
    // 404 only after seconds (8.5 s on Caltrans's host), so the cameras that
    // were live before a restart come back first.
    const due = probed
      .filter((source) => unavailable(source.id) <= 0)
      .map((source) => {
        const hold = holds(source);
        const wasOn = hold && priorOn(source.id);
        // A fresh on is rechecked before any off, so that it never goes
        // stale (a stale on would hold the list); an off may wait.
        const rank = wasOn ? 0 : hold ? 1 : priorOff(source.id) ? 3 : 2;
        const at = dueAt(source);
        return [source, hold && at !== Infinity ? Math.min(at, t) : at, rank];
      })
      .filter(([, at]) => at !== Infinity)
      .sort((a, b) => a[2] - b[2] || a[1] - b[1]);
    for (const [source, at] of due) {
      // A paused pack or one without budget waits (one timer, at its end).
      const when = Math.max(at, packGate(source.pack, t));
      if (when > t) {
        next = Math.min(next, when);
        continue;
      }
      if (inFlight >= L.inFlight) break;
      if (t - lastLaunch < L.launchGapMs) {
        next = Math.min(next, lastLaunch + L.launchGapMs);
        break;
      }
      launch(source);
    }
    scheduleSave(passEnded);
    // Stop at the end of the demand window; the next demand() starts again.
    // With every slot taken, the next answer kicks.
    const end = lastDemand + L.demandMs + 1;
    if (next !== Infinity && inFlight < L.inFlight) {
      timer = setTimer(kick, Math.max(0, Math.min(next, end) - t));
      timer.unref?.();
    }
  };

  /** The relay's knowledge (stream.js onVerdict). */
  const noteRelay = (cameraId, verdict, detail) => {
    if (!enabled || closed || !videoIds.has(cameraId)) return;
    if (verdict === 'on') {
      const entry = entries.get(cameraId);
      const t = now();
      // A delivered segment: on, no probe needed for 60 min.
      if (entry?.state === 'on' && t - entry.at < 5000) return;
      const changed = entry?.state !== 'on';
      pendingFails.delete(cameraId);
      retryAt.delete(cameraId);
      noVerdict.delete(cameraId);
      entries.set(cameraId, {
        state: 'on',
        at: t,
        due: t + L.relayOnMs,
        serveUntil: t + L.relayOnMs + L.overdueGraceMs,
        offs: 0,
        fails: 0,
      });
      if (changed) bump();
      else dirty = true;
      scheduleSave(false);
    } else if (verdict === 'off') {
      // The mark itself is read through `unavailable` while it holds; an
      // ACTIVE camera records an off verdict (SPEC 22.9) and is asked again
      // right after the mark ends.
      const ms = Math.max(0, Number(detail?.ms) || 0);
      const t = now();
      const entry = entries.get(cameraId);
      if (probedIds.has(cameraId)) {
        const offs = entry?.state === 'off' ? entry.offs + 1 : 1;
        pendingFails.delete(cameraId);
        retryAt.delete(cameraId);
        noVerdict.delete(cameraId);
        entries.set(cameraId, {
          state: 'off',
          at: t,
          due: t + ms,
          serveUntil: t + ms + L.overdueGraceMs,
          offs,
          fails: 0,
          ...(offs === 1 ? { confirm: true } : {}),
        });
      } else if (entry) entry.due = Math.min(entry.due, t + ms);
      else if (retryAt.has(cameraId) && retryAt.get(cameraId) !== Infinity)
        retryAt.set(cameraId, Math.min(retryAt.get(cameraId), t + ms));
      bump();
      kick();
    }
  };

  /** The MJPEG route: first byte (true) or a failure before it (false). */
  const noteMjpeg = (cameraId, ok) => {
    if (!enabled || closed || !videoIds.has(cameraId)) return;
    const t = now();
    const entry = entries.get(cameraId);
    if (ok) {
      const changed = entry?.state !== 'on' || entry.until > t;
      entries.set(cameraId, {
        state: 'on',
        at: t,
        due: t + L.relayOnMs,
        serveUntil: t + L.relayOnMs + L.overdueGraceMs,
        offs: 0,
        fails: 0,
      });
      if (changed) bump();
      else dirty = true;
    } else {
      const offs = entry?.state === 'off' ? entry.offs + 1 : 1;
      const ms = Math.min(L.mjpegOffMaxMs, L.mjpegOffMs * 2 ** (offs - 1));
      entries.set(cameraId, {
        state: 'off',
        at: t,
        due: t + ms,
        serveUntil: t + ms + L.overdueGraceMs,
        until: t + ms,
        offs,
        fails: 0,
      });
      bump();
    }
    scheduleSave(false);
  };

  /** Resolve when `until()` holds, or after `timeoutMs`; with complete(). */
  const waitFor = async (until, { timeoutMs = L.waitMs, signal } = {}) => {
    await loaded;
    if (until() || timeoutMs <= 0) return complete();
    return new Promise((resolve) => {
      let t = null;
      const done = () => {
        waiters.delete(check);
        if (t) clearTimer(t);
        signal?.removeEventListener?.('abort', done);
        resolve(complete());
      };
      const check = () => {
        if (until() || closed) done();
      };
      waiters.add(check);
      t = setTimer(done, timeoutMs);
      t.unref?.();
      signal?.addEventListener?.('abort', done, { once: true });
    });
  };

  /** Resolve when every ACTIVE camera has a verdict, or after `timeoutMs`. */
  const waitComplete = (options) => waitFor(complete, options);
  /** Resolve when ready() (the live list's wait, SPEC 22.8); with complete(). */
  const waitReady = (options) => waitFor(ready, options);

  const close = async () => {
    closed = true;
    controller.abort();
    for (const handle of [timer, saveTimer, cycleTimer])
      if (handle) clearTimer(handle);
    timer = saveTimer = cycleTimer = null;
    for (const wake of [...pauses]) wake();
    for (const wake of [...waiters]) wake();
    await save().catch(() => {});
    // The lock goes at close (only while it is still this census's own).
    if (dir !== null) await serial(releaseLocked);
    exitStepGone();
  };

  return {
    enabled,
    setCatalog,
    demand,
    stateOf,
    complete,
    ready,
    counts,
    liveIds,
    snapshot,
    waitComplete,
    waitReady,
    noteRelay,
    noteMjpeg,
    noteHostAnswer,
    packPaused,
    close,
    loaded,
    revision: () => revision,
    paused,
    stats: () => ({
      ...stats,
      inFlight,
      waiting: !ready(),
      demanded: demanded(),
      priors: priors.size,
      // SPEC 22.13: per ACTIVE pack, the breaker and the budget.
      packs: packStats(),
      // SPEC 22.14: answers without a verdict since the last verdict, per
      // ACTIVE pack, and this census's part in the folder's lock.
      noVerdicts: Object.fromEntries(
        [...active].map((pack) => [pack, packOf(pack).blanks]),
      ),
      lock: dir === null ? 'memory' : lock,
    }),
  };
}
