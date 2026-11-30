import {
  CCTV_FRAME_FETCH_TIMEOUT_MS,
  CCTV_STREETVIEW_DAY_BUDGET,
  CCTV_STREETVIEW_DEFAULT_HOLD_MS,
  CCTV_STREETVIEW_LOG_INTERVAL_MS,
  CCTV_STREETVIEW_MAX_BYTES,
  CCTV_STREETVIEW_MAX_HOLD_MS,
  CCTV_STREETVIEW_MAX_PICTURES,
  CCTV_STREETVIEW_MINUTE_BUDGET,
  CCTV_STREETVIEW_PER_DAY,
  CCTV_STREETVIEW_PER_DAY_MAX,
  CCTV_STREETVIEW_PER_MIN,
  CCTV_STREETVIEW_PER_MIN_MAX,
  CCTV_STREETVIEW_RETRY_MS,
} from './constants.js';
import { cctvRasterImageType } from './media.js';

/**
 * Street View stand-in for a camera with no usable picture (the frame route
 * in cctv.js). Google bills every Street View Static request and the selected
 * camera refreshes every 10 s, so this module decides whether Google is asked:
 *
 * - `CCTV_STREETVIEW_FALLBACK` set to `off`, `0` or `false`: never.
 * - A picture Google sent is held in memory for the max-age of Google's own
 *   Cache-Control (at most 24 h; 30 min without a max-age; nothing with
 *   no-store or no-cache) and answers the camera's following requests. Memory
 *   only, never on disk: at most 64 pictures and 16 MB, oldest dropped first.
 *   Kept by camera and by the position asked for.
 * - Without a held picture a camera is asked about at most once in 10 min,
 *   also when Google answered "no picture here" (404), with an error status,
 *   or not at all.
 * - Two shared, persistent request budgets (rateBudget.js) cap all cameras
 *   together: 6 per 60 s and 300 per 24 h by default (GEV_STREETVIEW_PER_MIN,
 *   GEV_STREETVIEW_PER_DAY; 0 never asks). 300 a day stays below Google's
 *   free 10,000 requests a month. Reaching the daily cap writes one
 *   information line at most once an hour, without key or address.
 *
 * Whenever Google is not asked the answer is null, exactly as without a key.
 * Nothing runs at rest: no timer, no disk access outside the budgets.
 */

const OFF_VALUES = new Set(['off', '0', 'false']);

/**
 * The switch: unset or any value but `off`, `0` and `false` (any case) leaves
 * the stand-in on, as it always was.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {boolean}
 */
export function streetViewEnabled(env = process.env) {
  const value = String(env?.CCTV_STREETVIEW_FALLBACK ?? '')
    .trim()
    .toLowerCase();
  return !OFF_VALUES.has(value);
}

/** A whole number from 0 to `max`, else the default with one information line. */
function capFromEnv(env, name, fallback, max, log) {
  const text = String(env?.[name] ?? '').trim();
  if (text === '') return fallback;
  if (/^\d+$/.test(text)) {
    const value = Number(text);
    if (Number.isSafeInteger(value) && value <= max) return value;
  }
  try {
    log(
      `[CCTV] ${name} is not a whole number from 0 to ${max}; using ${fallback}`,
    );
  } catch {
    /* a broken sink never stops the server */
  }
  return fallback;
}

/**
 * The two caps, read once when the server starts.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {{ perMinute: number, perDay: number }}
 */
export function streetViewLimits(
  env = process.env,
  { log = (line) => console.log(line) } = {},
) {
  return {
    perMinute: capFromEnv(
      env,
      'GEV_STREETVIEW_PER_MIN',
      CCTV_STREETVIEW_PER_MIN,
      CCTV_STREETVIEW_PER_MIN_MAX,
      log,
    ),
    perDay: capFromEnv(
      env,
      'GEV_STREETVIEW_PER_DAY',
      CCTV_STREETVIEW_PER_DAY,
      CCTV_STREETVIEW_PER_DAY_MAX,
      log,
    ),
  };
}

/**
 * Budget definitions for rateBudget.js. A limit of 0 is listed but never
 * acquired: the stand-in then never asks.
 *
 * @param {{ perMinute: number, perDay: number }} limits
 */
export function streetViewBudgets({ perMinute, perDay }) {
  return {
    [CCTV_STREETVIEW_MINUTE_BUDGET]: Object.freeze({
      limit: perMinute,
      windowMs: 60_000,
    }),
    [CCTV_STREETVIEW_DAY_BUDGET]: Object.freeze({
      limit: perDay,
      windowMs: 24 * 60 * 60 * 1000,
    }),
  };
}

/**
 * How long a Street View picture may be reused, from Google's Cache-Control:
 * 0 (keep nothing) for no-store, no-cache or max-age=0; the max-age, at most
 * 24 h; 30 min when there is no usable max-age.
 *
 * @param {string|null|undefined} cacheControl
 * @returns {number} milliseconds
 */
export function streetViewHoldMs(cacheControl) {
  const directives = String(cacheControl ?? '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let maxAge = null;
  for (const directive of directives) {
    const name = directive.split('=')[0].trim();
    if (name === 'no-store' || name === 'no-cache') return 0;
    const match = /^max-age\s*=\s*"?(\d+)"?$/.exec(directive);
    if (match && maxAge === null) maxAge = Number(match[1]);
  }
  if (maxAge === null || !Number.isFinite(maxAge))
    return CCTV_STREETVIEW_DEFAULT_HOLD_MS;
  return Math.min(maxAge * 1000, CCTV_STREETVIEW_MAX_HOLD_MS);
}

/**
 * @param {object} options
 * @param {{ acquire: (name: string) => Promise<{ok: boolean, reason?: string, retryAfterMs?: number}> }} options.budgets
 *   The shared request budgets; must define the two Street View budgets.
 * @param {{ perMinute: number, perDay: number }} options.limits
 * @param {() => string} options.apiKey - The server key (read per request).
 * @param {Record<string, string|undefined>} [options.env=process.env] - Read per request for the switch.
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log]
 */
export function createStreetViewFallback({
  budgets,
  limits,
  apiKey,
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  log = (line) => console.log(line),
  maxPictures = CCTV_STREETVIEW_MAX_PICTURES,
  maxBytes = CCTV_STREETVIEW_MAX_BYTES,
  retryMs = CCTV_STREETVIEW_RETRY_MS,
  logIntervalMs = CCTV_STREETVIEW_LOG_INTERVAL_MS,
  maxAsked = 4096,
  timeoutMs = CCTV_FRAME_FETCH_TIMEOUT_MS,
}) {
  /** memory key -> { body, contentType, expiresAt, bytes }, oldest first. */
  const pictures = new Map();
  let heldBytes = 0;
  /** memory key -> time of its last Street View request, oldest first. */
  const askedAt = new Map();
  /** memory key -> the request to Google in progress. */
  const inflight = new Map();
  /** No budget is asked before this time (after a refusal). */
  let blockedUntil = 0;
  let lastCapNoteAt = null;

  const keyOf = () => String(apiKey?.() ?? '').trim();

  function drop(id) {
    const entry = pictures.get(id);
    if (!entry) return;
    pictures.delete(id);
    heldBytes -= entry.bytes;
  }

  function heldPicture(id, t) {
    const entry = pictures.get(id);
    if (!entry) return null;
    if (t >= entry.expiresAt) {
      drop(id);
      return null;
    }
    return entry;
  }

  function keep(id, body, contentType, holdMs) {
    drop(id);
    if (!(holdMs > 0) || body.length > maxBytes) return;
    pictures.set(id, {
      body,
      contentType,
      expiresAt: now() + holdMs,
      bytes: body.length,
    });
    heldBytes += body.length;
    while (pictures.size > maxPictures || heldBytes > maxBytes)
      drop(pictures.keys().next().value);
  }

  function noteAsked(id, t) {
    askedAt.delete(id);
    askedAt.set(id, t);
    for (const [entry, at] of askedAt) {
      if (askedAt.size <= maxAsked && t - at < retryMs) break;
      askedAt.delete(entry);
    }
  }

  function noteDayCap() {
    const t = now();
    if (lastCapNoteAt !== null && t - lastCapNoteAt < logIntervalMs) return;
    lastCapNoteAt = t;
    try {
      log(
        `[CCTV] Street View stand-in: daily cap of ${limits.perDay} requests reached; cameras without a picture show their placeholder card until the oldest of those requests is 24 h old (GEV_STREETVIEW_PER_DAY sets the cap)`,
      );
    } catch {
      /* a broken sink never reaches the frame route */
    }
  }

  /** One slot of each cap, the minute first (a refused day slot would stay spent for 24 h). */
  async function admitted() {
    if (!(limits.perMinute > 0) || !(limits.perDay > 0)) return false;
    if (now() < blockedUntil) return false;
    for (const name of [
      CCTV_STREETVIEW_MINUTE_BUDGET,
      CCTV_STREETVIEW_DAY_BUDGET,
    ]) {
      let result;
      try {
        result = await budgets.acquire(name);
      } catch {
        return false;
      }
      if (result?.ok) continue;
      const retryAfterMs = Number(result?.retryAfterMs);
      if (Number.isFinite(retryAfterMs) && retryAfterMs > 0)
        blockedUntil = Math.max(blockedUntil, now() + retryAfterMs);
      if (name === CCTV_STREETVIEW_DAY_BUDGET && result?.reason === 'budget')
        noteDayCap();
      return false;
    }
    return true;
  }

  async function ask(id, params, key) {
    if (!(await admitted())) return null;
    const startedAt = now();
    let counts = true;
    try {
      const sv = new URL('https://maps.googleapis.com/maps/api/streetview');
      sv.searchParams.set('size', '960x540');
      sv.searchParams.set('location', params.location);
      sv.searchParams.set('heading', params.heading);
      sv.searchParams.set('fov', params.fov);
      sv.searchParams.set('pitch', params.pitch);
      sv.searchParams.set('source', 'outdoor');
      sv.searchParams.set('return_error_code', 'true');
      sv.searchParams.set('key', key);

      const svResp = await fetchImpl(sv.toString(), {
        headers: { 'User-Agent': 'gods-eye-view-cctv-proxy/1.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const svType = cctvRasterImageType(svResp.headers.get('content-type'));
      if (!svResp.ok || !svType) {
        // A 2xx answer that is not a picture is neither "no picture here"
        // (404) nor an error status: it starts no ten-minute wait. The caps
        // still count it.
        if (svResp.ok) counts = false;
        try {
          await svResp.body?.cancel();
        } catch {
          /* no-op */
        }
        return null;
      }

      const body = Buffer.from(await svResp.arrayBuffer());
      keep(
        id,
        body,
        svType,
        streetViewHoldMs(svResp.headers.get('cache-control')),
      );
      return { ok: true, body, contentType: svType };
    } catch {
      return null;
    } finally {
      if (counts) noteAsked(id, startedAt);
    }
  }

  /**
   * A Street View picture for a camera, or null to answer as without a key.
   *
   * @param {{ cameraId?: string, lat: number, lon: number, heading?: number, fov?: number, pitch?: number }} request
   * @returns {Promise<{ok: true, body: Buffer, contentType: string}|null>}
   */
  async function request({ cameraId, lat, lon, heading, fov, pitch } = {}) {
    const key = keyOf();
    if (!key || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (!streetViewEnabled(env)) return null;
    const params = {
      location: `${lat},${lon}`,
      heading: String(Number.isFinite(heading) ? heading : 0),
      fov: String(Number.isFinite(fov) ? Math.max(20, Math.min(120, fov)) : 80),
      pitch: String(
        Number.isFinite(pitch) ? Math.max(-40, Math.min(20, pitch)) : 0,
      ),
    };
    const id = JSON.stringify([
      String(cameraId ?? '').slice(0, 128),
      params.location,
      params.heading,
      params.fov,
      params.pitch,
    ]);
    const t = now();
    const held = heldPicture(id, t);
    if (held)
      return { ok: true, body: held.body, contentType: held.contentType };
    const running = inflight.get(id);
    if (running) return running;
    const last = askedAt.get(id);
    if (last !== undefined && t - last < retryMs) return null;
    const job = ask(id, params, key).finally(() => {
      if (inflight.get(id) === job) inflight.delete(id);
    });
    inflight.set(id, job);
    return job;
  }

  /** True while the stand-in may ask Google (a server key is set and the switch is on). */
  function active() {
    return Boolean(keyOf()) && streetViewEnabled(env);
  }

  /** Test seam: what the memory holds. */
  function stats() {
    return { held: pictures.size, bytes: heldBytes };
  }

  return { request, active, stats };
}
