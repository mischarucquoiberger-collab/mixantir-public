import { createHash } from 'node:crypto';
import {
  CCTV_FRAME_BACKOFF_BASE_MS,
  CCTV_FRAME_BACKOFF_MAX_MS,
  CCTV_FRAME_FRESH_MS,
  CCTV_FRAME_LIVE_MAX_MS,
  CCTV_FRAME_LOG_INTERVAL_MS,
  CCTV_FRAME_PATIENCE_MS,
  CCTV_FRAME_STALE_MAX_MS,
  CCTV_FRAME_UNCONDITIONAL_EVERY,
  CCTV_PICTURE_MAX_LAST_MODIFIED_AGE_MS,
} from './constants.js';
import {
  createRhythm,
  noteAnswer,
  noteAsk,
  noteNewPicture,
  noteRequest,
  rhythmDueAt,
  rhythmPeriod,
  rhythmShouldAsk,
} from './rhythm.js';

/**
 * Frame broker for ordinary still cameras (every pack except World and
 * Ottawa, which keep their own throttled cache in cctv.js).
 *
 * - One upstream fetch per camera at a time, shared by every request.
 * - A plain request always asks the upstream and never gets a stored frame,
 *   so tools that call a frame "current" stay honest.
 * - A last-good request (picture elements) may get a frame fetched less than
 *   `freshMs` ago, the held frame while a fetch is slow (`patienceMs`), or the
 *   held frame after a failure, but never one older than `staleMaxMs`.
 * - Failures back off (`backoffBaseMs`, doubling, at most `backoffMaxMs`;
 *   network failures always wait the base only); only last-good requests
 *   honour the backoff.
 *
 * - The picture's own age (contract C3): from the operator's Last-Modified
 *   measured against its own Date header, else a time the feed carries,
 *   else the fetch that first saw a new picture (a changed sha1) when the
 *   answer before it came at most CCTV_RHYTHM_CHAIN_GAP_MS earlier, else
 *   unknown; a picture time after now (the clock was set back) is unknown.
 *   A held picture with an ETag or an accepted Last-Modified makes the next
 *   upstream request conditional, except every
 *   CCTV_FRAME_UNCONDITIONAL_EVERY-th; a 304, or a 200 with the same
 *   picture, is "unchanged" (no failure, the held picture stays).
 * - The rhythm (rhythm.js): only once a camera's period is learned in the
 *   strict way, a last-good request before the next picture is due gets the
 *   held picture with no upstream call ('not-due', live while nothing
 *   failed); from the due time it asks in the plain way. Only a learned
 *   period is stated (periodMs, nextDueMs). No last-good request asks within
 *   `freshMs` of the last answer.
 *
 * Nothing runs at rest: the only timer is the one-shot, unreferenced
 * patience wait of a request. Picture and rhythm facts live on the camera
 * records, so they are bounded by `maxCameras`.
 */

/** A one-shot, unreferenced timer that can be cancelled. */
function defaultWait(ms) {
  let timer = null;
  const promise = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

function byteLength(body) {
  const n = Number(body?.byteLength ?? body?.length);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function sha1(body) {
  try {
    return createHash('sha1').update(body).digest('hex');
  } catch {
    return undefined;
  }
}

/**
 * The picture's time from what the operator said, measured against the
 * operator's own Date header so its clock does not matter: Last-Modified
 * (source `last-modified`), else a time its feed carries (`feed`; without a
 * Date header it is measured against ours). A time more than a day before
 * the Date header is no picture time.
 *
 * @returns {{pictureAt: number, source: string}|null}
 */
function operatorPictureTime(result, fetchedAt) {
  const date = Date.parse(result?.date);
  const measure = (at, against) => {
    const age = against - at;
    if (!Number.isFinite(age) || age > CCTV_PICTURE_MAX_LAST_MODIFIED_AGE_MS)
      return undefined;
    return fetchedAt - Math.max(0, age);
  };
  if (typeof result?.lastModified === 'string' && Number.isFinite(date)) {
    const at = measure(Date.parse(result.lastModified), date);
    if (at !== undefined) return { pictureAt: at, source: 'last-modified' };
  }
  if (Number.isFinite(result?.feedAt)) {
    const at = measure(result.feedAt, Number.isFinite(date) ? date : fetchedAt);
    if (at !== undefined) return { pictureAt: at, source: 'feed' };
  }
  return null;
}

/**
 * @param {object} [options]
 * @param {() => number} [options.now]
 * @param {number} [options.freshMs]
 * @param {number} [options.patienceMs]
 * @param {number} [options.liveMaxMs]
 * @param {number} [options.staleMaxMs]
 * @param {number} [options.backoffBaseMs]
 * @param {number} [options.backoffMaxMs]
 * @param {number} [options.maxEntries] - Frames held at most.
 * @param {number} [options.maxBytes] - Bytes held at most, over all frames.
 * @param {number} [options.maxEntryBytes] - Larger frames are served, not kept.
 * @param {number} [options.maxCameras] - Camera records kept at most.
 * @param {(ms: number) => {promise: Promise<unknown>, cancel: () => void}} [options.wait]
 * @param {(attempt: object) => void} [options.onAttempt] - Called after every
 *   finished upstream attempt with `{ cameraId, ok, reason, status, failures,
 *   lastOkAt, nextRetryAt, latencyMs }`; its errors are ignored.
 */
export function createFrameBroker({
  now = () => Date.now(),
  freshMs = CCTV_FRAME_FRESH_MS,
  patienceMs = CCTV_FRAME_PATIENCE_MS,
  liveMaxMs = CCTV_FRAME_LIVE_MAX_MS,
  staleMaxMs = CCTV_FRAME_STALE_MAX_MS,
  backoffBaseMs = CCTV_FRAME_BACKOFF_BASE_MS,
  backoffMaxMs = CCTV_FRAME_BACKOFF_MAX_MS,
  maxEntries = 512,
  maxBytes = 32 * 1024 * 1024,
  maxEntryBytes = 2 * 1024 * 1024,
  maxCameras = 4096,
  wait = defaultWait,
  onAttempt = () => {},
} = {}) {
  /** cameraId -> { url, failures, lastOkAt, nextRetryAt, latencyMs, flight, lastReport } */
  const records = new Map();
  /** cameraId -> { body, contentType, fetchedAt, bytes }, least recently used first. */
  const frames = new Map();
  let heldBytes = 0;

  function dropFrame(cameraId) {
    const entry = frames.get(cameraId);
    if (!entry) return;
    frames.delete(cameraId);
    heldBytes -= entry.bytes;
  }

  function getFrame(cameraId) {
    const entry = frames.get(cameraId);
    if (!entry) return null;
    frames.delete(cameraId);
    frames.set(cameraId, entry);
    return entry;
  }

  function storeFrame(cameraId, entry) {
    dropFrame(cameraId);
    if (entry.bytes > maxEntryBytes || entry.bytes > maxBytes) return;
    frames.set(cameraId, entry);
    heldBytes += entry.bytes;
    while (frames.size > maxEntries || heldBytes > maxBytes) {
      const oldest = frames.keys().next().value;
      if (oldest === undefined) break;
      dropFrame(oldest);
    }
  }

  function touchRecord(cameraId) {
    let record = records.get(cameraId);
    if (record) {
      records.delete(cameraId);
    } else {
      record = {
        url: '',
        failures: 0,
        lastOkAt: undefined,
        nextRetryAt: 0,
        latencyMs: undefined,
        flight: null,
        lastReport: null,
        picture: null,
        rhythm: createRhythm(),
        asks: 0,
      };
    }
    records.set(cameraId, record);
    if (records.size > maxCameras) {
      // Least recently used first. A camera whose fetch is still running is
      // kept, so a request for it joins that fetch instead of starting a
      // second one; the map exceeds its bound by at most the running fetches.
      for (const [key, held] of records) {
        if (records.size <= maxCameras) break;
        if (key === cameraId || held.flight) continue;
        records.delete(key);
        dropFrame(key);
      }
    }
    return record;
  }

  /** The picture facts of a camera at time `t` (contract C3). */
  function pictureFacts(record, t) {
    const facts = { pictureAgeSource: 'unknown' };
    const pictureAt = record.picture?.pictureAt;
    // A picture time after now (the clock was set back) is no age.
    const dated = pictureAt !== undefined && t >= pictureAt;
    if (dated) {
      facts.pictureAt = pictureAt;
      facts.pictureAgeMs = t - pictureAt;
      facts.pictureAgeSource = record.picture.source;
    }
    const { periodMs, known } = rhythmPeriod(record.rhythm);
    if (known) {
      facts.periodMs = periodMs;
      const dueAt = rhythmDueAt(record.rhythm);
      if (dated && dueAt !== undefined)
        facts.nextDueMs = Math.max(0, dueAt - t);
    }
    return facts;
  }

  function heldResult(record, frame, reason) {
    const t = now();
    const ageMs = Math.max(0, t - frame.fetchedAt);
    // A picture that is not due yet is the newest the operator has, as far
    // as its rhythm says: live while nothing failed, whatever its age.
    const state =
      record.failures === 0 &&
      (reason === 'not-due' || t - frame.fetchedAt < liveMaxMs)
        ? 'live'
        : 'stale';
    return {
      ok: true,
      body: frame.body,
      contentType: frame.contentType,
      state,
      ageMs,
      cached: true,
      reason,
      ...pictureFacts(record, t),
    };
  }

  /**
   * Note a picture the operator sent: a new one (another sha1) gets its
   * time and feeds the rhythm; the same one keeps its time.
   */
  function notePicture(record, told, hash, fetchedAt) {
    const recent = noteAnswer(record.rhythm, fetchedAt);
    const held = record.picture;
    if (held && hash !== undefined && held.hash === hash) {
      if (held.pictureAt === undefined && told) {
        held.pictureAt = told.pictureAt;
        held.source = told.source;
      }
      return;
    }
    // First sight without an operator time: unknown. A changed picture
    // without one: counted from this fetch, the first that saw it, only
    // when the answer before came without a pause; otherwise unknown.
    const firstSeen = held && recent;
    const pictureAt = told?.pictureAt ?? (firstSeen ? fetchedAt : undefined);
    const source = told?.source ?? (firstSeen ? 'hash' : 'unknown');
    record.picture = { hash, pictureAt, source };
    noteNewPicture(record.rhythm, pictureAt, Boolean(told), fetchedAt);
  }

  function startFlight(cameraId, record, fetchFrame) {
    const token = {};
    record.flight = token;
    record.asks += 1;
    noteAsk(record.rhythm, now());
    // The held picture, when it is the camera's newest, makes the request
    // conditional, except every CCTV_FRAME_UNCONDITIONAL_EVERY-th one; a
    // Last-Modified that was no picture time is never sent.
    const held = frames.get(cameraId);
    const conditional =
      record.asks % CCTV_FRAME_UNCONDITIONAL_EVERY !== 0 &&
      held &&
      record.picture &&
      held.hash !== undefined &&
      held.hash === record.picture.hash &&
      (held.etag || held.lastModified)
        ? {
            ...(held.etag ? { etag: held.etag } : {}),
            ...(held.lastModified ? { lastModified: held.lastModified } : {}),
          }
        : null;
    token.promise = (async () => {
      // Yield first, so a fetchFrame that throws synchronously still settles
      // after the flight is registered and is cleared like any other.
      await null;
      let reported = null;
      const report = (outcome) => {
        reported = outcome && typeof outcome === 'object' ? outcome : null;
      };
      const startedAt = now();
      let result = null;
      let threw = false;
      try {
        result = await fetchFrame(report, conditional);
      } catch {
        threw = true;
      }
      const finishedAt = now();
      record.latencyMs = Math.max(0, finishedAt - startedAt);
      record.lastReport = reported;
      const current = records.get(cameraId) === record;
      let outcome;
      let reason;
      let status;
      if (
        !threw &&
        result?.ok === true &&
        result.notModified === true &&
        conditional
      ) {
        // Unchanged: the held picture stays, confirmed at this time.
        record.failures = 0;
        record.lastOkAt = finishedAt;
        record.nextRetryAt = 0;
        held.fetchedAt = finishedAt;
        if (current && frames.get(cameraId) !== held)
          storeFrame(cameraId, held);
        noteAnswer(record.rhythm, finishedAt);
        outcome = { ok: true, ...held };
      } else if (!threw && result?.ok === true && result.body != null) {
        record.failures = 0;
        record.lastOkAt = finishedAt;
        record.nextRetryAt = 0;
        const hash = sha1(result.body);
        const told = operatorPictureTime(result, finishedAt);
        notePicture(record, told, hash, finishedAt);
        const entry = {
          body: result.body,
          contentType: result.contentType,
          fetchedAt: finishedAt,
          bytes: byteLength(result.body),
          hash,
          etag: typeof result.etag === 'string' ? result.etag : undefined,
          lastModified:
            typeof result.lastModified === 'string' &&
            told?.source === 'last-modified'
              ? result.lastModified
              : undefined,
        };
        // An older frame never stands in for a newer one that was too large
        // to keep.
        if (current) storeFrame(cameraId, entry);
        outcome = { ok: true, ...entry };
      } else {
        if (threw) {
          reason = 'network';
        } else if (
          reported?.ok === false &&
          typeof reported.reason === 'string' &&
          reported.reason
        ) {
          reason = reported.reason;
          status = reported.status;
        } else {
          reason = 'failed';
        }
        record.failures += 1;
        record.nextRetryAt =
          finishedAt +
          (reason === 'network'
            ? backoffBaseMs
            : Math.min(
                backoffMaxMs,
                backoffBaseMs * 2 ** (record.failures - 1),
              ));
        outcome = { ok: false, nextRetryAt: record.nextRetryAt };
      }
      try {
        onAttempt({
          cameraId,
          ok: outcome.ok,
          reason,
          status,
          failures: record.failures,
          lastOkAt: record.lastOkAt,
          nextRetryAt: record.nextRetryAt,
          latencyMs: record.latencyMs,
        });
      } catch {
        /* an observer's failure never changes the frame result */
      }
      if (record.flight === token) record.flight = null;
      return outcome;
    })();
    return token.promise;
  }

  /**
   * @param {object} request
   * @param {string} request.cameraId
   * @param {string} request.url - The camera's registered frame URL.
   * @param {boolean} [request.acceptLastGood=false]
   * @param {(report: Function, conditional: {etag?: string, lastModified?: string}|null) => Promise<{ok: true, body: Buffer, contentType: string, lastModified?: string, etag?: string, date?: string, feedAt?: number}|{ok: true, notModified: true}|null>} request.fetchFrame
   */
  async function request({
    cameraId,
    url,
    acceptLastGood = false,
    fetchFrame,
  }) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      return { ok: false, reason: 'no-url' };
    }
    const t = now();
    const record = touchRecord(cameraId);
    if (record.url && record.url !== url) {
      record.failures = 0;
      record.nextRetryAt = 0;
      record.picture = null;
      record.rhythm = createRhythm();
    }
    record.url = url;
    const frame = getFrame(cameraId);
    const usable = (entry, at) =>
      Boolean(entry) && at - entry.fetchedAt <= staleMaxMs;

    const ask = rhythmShouldAsk(record.rhythm, t);
    noteRequest(record.rhythm, t);
    if (acceptLastGood) {
      // Never two upstream asks within freshMs, as this morning; a fetch
      // time after now (the clock was set back) is not fresh.
      const sinceFetch = frame ? t - frame.fetchedAt : undefined;
      if (frame && sinceFetch >= 0 && sinceFetch < freshMs) {
        return heldResult(record, frame, 'fresh');
      }
      if (
        ask === false &&
        frame &&
        record.failures === 0 &&
        frame.hash !== undefined &&
        frame.hash === record.picture?.hash
      ) {
        return heldResult(record, frame, 'not-due');
      }
      if (record.nextRetryAt > t) {
        if (usable(frame, t)) return heldResult(record, frame, 'backoff');
        return {
          ok: false,
          reason: 'backoff',
          nextRetryAt: record.nextRetryAt,
        };
      }
    }

    const flight =
      record.flight?.promise ?? startFlight(cameraId, record, fetchFrame);

    let outcome;
    if (acceptLastGood && usable(frame, t)) {
      let waiter = null;
      try {
        waiter = wait(patienceMs);
      } catch {
        waiter = null;
      }
      if (waiter && typeof waiter.promise?.then === 'function') {
        const winner = await Promise.race([
          flight.then((value) => ({ value })),
          waiter.promise.then(() => null),
        ]);
        if (winner === null) {
          // The wait took time: the held frame is served only while it is
          // still within its minute; otherwise this request waits for the
          // fetch like a camera with no usable frame.
          if (usable(frame, now())) return heldResult(record, frame, 'pending');
          outcome = await flight;
        } else {
          try {
            waiter.cancel?.();
          } catch {
            /* a wait double without a working cancel */
          }
          outcome = winner.value;
        }
      } else {
        outcome = await flight;
      }
    } else {
      outcome = await flight;
    }

    if (outcome.ok) {
      const at = now();
      return {
        ok: true,
        body: outcome.body,
        contentType: outcome.contentType,
        state: 'live',
        ageMs: Math.max(0, at - outcome.fetchedAt),
        cached: false,
        ...pictureFacts(record, at),
      };
    }
    if (acceptLastGood) {
      const held = getFrame(cameraId);
      if (usable(held, now())) return heldResult(record, held, 'failed');
    }
    return { ok: false, reason: 'failed', nextRetryAt: outcome.nextRetryAt };
  }

  function peek(cameraId) {
    const record = records.get(cameraId);
    if (!record) return null;
    return {
      failures: record.failures,
      lastOkAt: record.lastOkAt,
      nextRetryAt: record.nextRetryAt,
      latencyMs: record.latencyMs,
      frameAt: frames.get(cameraId)?.fetchedAt,
    };
  }

  /** A camera's picture facts (contract C3) and rhythm size, or null. */
  function picture(cameraId) {
    const record = records.get(cameraId);
    if (!record) return null;
    return {
      ...pictureFacts(record, now()),
      rhythmTimes: record.rhythm.gaps.length,
    };
  }

  function stats() {
    return { held: frames.size, bytes: heldBytes, cameras: records.size };
  }

  return { request, peek, picture, stats };
}

/** Keep log fields to a safe alphabet: never a URL, a newline or a key. */
function cleanLogField(value, max) {
  return Array.from(String(value ?? ''))
    .slice(0, max)
    .map((ch) => (/^[A-Za-z0-9._:+-]$/.test(ch) ? ch : '?'))
    .join('');
}

/** Every URL, up to the next whitespace: a scheme with `://`, a protocol-relative `//host`, or `www.`. */
const LOG_URL = /[a-z][a-z0-9+.-]*:\/\/\S*|(?:^|(?<=\s))\/\/\S+|\bwww\.\S+/gi;
/** Every `name=value` pair, its value quoted or not, with a leading `?&;,`. */
const LOG_PAIR = /[?&;,]*[^\s=&?;,'"]+=(?:"[^"]*"|'[^']*'|[^\s&;,'"]*)/g;
/** The word after an authorization scheme (`Bearer`, `APIKEY`, `Basic`, any case); the scheme stays. */
const LOG_AUTH_WORD = /\b(Bearer|APIKEY|Basic)\s+\S+/gi;
/** Any run of 24 or more characters a key, token or Base64 text is made of. */
const LOG_KEY_RUN = /[A-Za-z0-9_\-+/=%]{24,}/g;
/** Characters of a message looked at: LOG_URL and LOG_PAIR take seconds on 100,000 without whitespace. */
const LOG_MESSAGE_MAX = 2000;

/**
 * An error message fit for a log line: only its first 2,000 characters are
 * looked at (a word cut through there is dropped); the word after `Bearer`,
 * `APIKEY` or `Basic`, every URL, every `name=value` pair and every run of
 * 24 or more letters, digits and `_-+/=%` removed; whitespace shown
 * as `_`, cut to 120 characters and kept to the same safe alphabet as every
 * other field (anything else becomes `?`).
 *
 * @param {unknown} message
 * @returns {string} possibly empty
 */
export function logSafeMessage(message) {
  let text = String(message ?? '');
  if (text.length > LOG_MESSAGE_MAX) {
    const cutThrough = /\S/.test(text[LOG_MESSAGE_MAX]);
    text = text.slice(0, LOG_MESSAGE_MAX);
    if (cutThrough) text = text.replace(/\S+$/, '');
  }
  text = text
    .replace(LOG_AUTH_WORD, '$1 ')
    .replace(LOG_URL, ' ')
    .replace(LOG_PAIR, ' ')
    .replace(LOG_KEY_RUN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ /g, '_');
  return cleanLogField(text, 120);
}

function logInteger(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Rate-limited information lines for cameras whose frames fail: a camera is
 * logged on its first failure and then at most once per `intervalMs`; at
 * most `burst` lines per `burstWindowMs`, then one notice line.
 *
 * A failure may carry the `message` of an internal error; the line then ends
 * with `message=` and that message as logSafeMessage leaves it.
 *
 * @returns {{ note: (failure: {cameraId: string, pack?: string, reason?: string, status?: number, failures?: number, message?: string}) => void }}
 */
export function createFrameFailureLog({
  now = () => Date.now(),
  log = (line) => console.log(line),
  intervalMs = CCTV_FRAME_LOG_INTERVAL_MS,
  maxKeys = 2048,
  burst = 20,
  burstWindowMs = 60000,
} = {}) {
  /** cameraId -> time last logged, least recently logged first. */
  const lastLogged = new Map();
  let windowStart = -Infinity;
  let windowCount = 0;
  let noticed = false;

  function emit(line) {
    try {
      log(line);
    } catch {
      /* a broken sink never reaches the frame route */
    }
  }

  function note({ cameraId, pack, reason, status, failures, message } = {}) {
    const t = now();
    const id = cleanLogField(cameraId, 80);
    const previous = lastLogged.get(id);
    if (previous !== undefined && t - previous < intervalMs) return;
    if (t - windowStart >= burstWindowMs) {
      windowStart = t;
      windowCount = 0;
      noticed = false;
    }
    if (windowCount >= burst) {
      if (!noticed) {
        noticed = true;
        emit(
          `[CCTV] more camera frames are unavailable; not listing them for ${Math.round(burstWindowMs / 1000)} s`,
        );
      }
      return;
    }
    windowCount += 1;
    lastLogged.delete(id);
    lastLogged.set(id, t);
    while (lastLogged.size > maxKeys) {
      lastLogged.delete(lastLogged.keys().next().value);
    }
    const code = logInteger(status);
    const said = message === undefined ? '' : logSafeMessage(message);
    emit(
      `[CCTV] camera frame unavailable: id=${id} pack=${cleanLogField(pack, 40)} reason=${cleanLogField(reason, 40)}${code ? '-' + code : ''} failures=${logInteger(failures)}${said ? ' message=' + said : ''}`,
    );
  }

  return { note };
}
