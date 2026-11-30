/**
 * Oregon cameras from the documented ODOT TripCheck API (CCTV inventory,
 * `GET https://api.odot.state.or.us/tripcheck/Cctv/Inventory`, served by
 * Azure API Management).
 *
 * The API needs a free subscription key (ODOT_TRIPCHECK_API_KEY). It travels
 * in the documented `Ocp-Apim-Subscription-Key` header, so it never appears
 * in a URL, a record or a log line. Without a key the pack makes no request
 * and says so once per process. One request per refresh, after a budget slot
 * of `odot-tripcheck` (4 per 24 hours); redirects refused, body capped.
 *
 * The same cameras are served without a key by the World pack from the saved
 * config file (`world-or-<N>` ids). To keep those ids, every live camera is
 * matched against the saved cameras (rule D7): by picture id first, then by
 * device number and place, else it gets a new id that no saved camera has.
 * A live list that matches fewer than ODOT_MIN_SAVED_MATCH_PERCENT of the
 * saved cameras is not used at all (the World pack keeps serving them).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CCTV_BUDGET_WAIT_MS,
  DEFAULT_OREGON_MAX_SOURCES,
  DEFAULT_WORLD_CCTV_SOURCE_FILE,
  ODOT_MIN_SAVED_MATCH_PERCENT,
  ODOT_TRIPCHECK_INVENTORY_URL,
  OREGON_ANCHORS,
  OREGON_MAX_SOURCES_CEILING,
  STATE_LIST_FETCH_TIMEOUT_MS,
  STATE_LIST_MAX_CATALOG_BYTES,
  TRIPCHECK_FRAME_REFRESH_MS,
  TRIPCHECK_IMAGE_ORIGIN,
} from './constants.js';
import { pinnedCameraUrl, prioritizeSources } from './normalize.js';
import { packFailure } from './packStatus.js';
import { readResponseJsonCapped } from '../common/http.js';

const LABEL = 'Oregon TripCheck';
const KEY_ENV = 'ODOT_TRIPCHECK_API_KEY';
const BUDGET = 'odot-tripcheck';
const MAX_NAME_LENGTH = 180;
/** The World policy's box for Oregon cameras (worldCameras.js). */
const OREGON_BOUNDS = Object.freeze({
  minLat: 41,
  maxLat: 47,
  minLon: -125,
  maxLon: -116,
});
/** Farthest a re-issued picture may move and keep its saved id, in metres. */
const SAME_PLACE_M = 500;
const EARTH_RADIUS_M = 6371000;

const SAVED_ID_RE = /^world-or-(\d{1,9})$/;
const IMAGE_PATH_RE = /^\/roadcams\/cams\/([^/]+\.jpe?g)$/i;
const PICTURE_ID_RE = /_pid(\d{1,9})\.jpe?g$/i;

let keyNoticeLogged = false;
let deferralLogged = false;

/** Test seam: let the next call log the key note and the deferral line again. */
export function _resetOregonNoticesForTest() {
  keyNoticeLogged = false;
  deferralLogged = false;
}

/**
 * The stored picture address of a TripCheck camera, or ''. An absolute
 * address, a path or a bare file name are read against the TripCheck
 * picture directory; only that directory on tripcheck.com is accepted, and
 * query and fragment are dropped.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function tripcheckImageUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim(), TRIPCHECK_IMAGE_ORIGIN);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase();
  if (host !== 'tripcheck.com' && host !== 'www.tripcheck.com') return '';
  if (url.username || url.password || url.port !== '') return '';
  const match = IMAGE_PATH_RE.exec(url.pathname);
  if (!match || /%2f|%5c/i.test(match[1])) return '';
  return (
    pinnedCameraUrl(
      TRIPCHECK_IMAGE_ORIGIN + match[1],
      TRIPCHECK_IMAGE_ORIGIN,
    ) ?? ''
  );
}

/**
 * The number after `_pid` in a stored picture address, or null.
 *
 * @param {unknown} url
 * @returns {number|null}
 */
export function tripcheckPictureId(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(
      new URL(String(url ?? ''), TRIPCHECK_IMAGE_ORIGIN).pathname,
    );
  } catch {
    return null;
  }
  const match = PICTURE_ID_RE.exec(pathname);
  return match ? Number(match[1]) : null;
}

/** A number or a numeric string as a finite number, else NaN. */
function coordinate(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) return Number(value.trim());
  return NaN;
}

/** True when a position lies inside the Oregon box. */
function insideOregon(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= OREGON_BOUNDS.minLat &&
    lat <= OREGON_BOUNDS.maxLat &&
    lon >= OREGON_BOUNDS.minLon &&
    lon <= OREGON_BOUNDS.maxLon
  );
}

/** A device number (a number or a digit string of 1 to 9 digits), or null. */
function deviceNumber(raw) {
  if (typeof raw === 'number')
    return Number.isSafeInteger(raw) && raw >= 0 && raw <= 999999999
      ? raw
      : null;
  if (typeof raw === 'string' && /^\d{1,9}$/.test(raw.trim()))
    return Number(raw.trim());
  return null;
}

/**
 * The saved Oregon cameras of the World config file, by picture id and by number.
 *
 * @param {string} [sourceRoot=process.cwd()]
 * @returns {{ byPicture: Map<number, Saved>, byNumber: Map<number, Saved>, count: number }}
 *   Saved = { id: string, number: number, lat: number, lon: number }
 */
export function loadSavedOregonIndex(sourceRoot = process.cwd()) {
  const byPicture = new Map();
  const byNumber = new Map();
  let rows;
  try {
    const payload = JSON.parse(
      fs.readFileSync(
        path.resolve(
          sourceRoot ?? process.cwd(),
          DEFAULT_WORLD_CCTV_SOURCE_FILE,
        ),
        'utf8',
      ),
    );
    rows = Array.isArray(payload) ? payload : [];
  } catch {
    return { byPicture, byNumber, count: 0 };
  }
  const ids = new Set();
  for (const row of rows) {
    if (row?.sourceKind !== 'tripcheck-odot') continue;
    const id = String(row.id ?? '').trim();
    const match = SAVED_ID_RE.exec(id);
    if (!match || ids.has(id)) continue;
    ids.add(id);
    const saved = {
      id,
      number: Number(match[1]),
      lat: Number(row.lat),
      lon: Number(row.lon),
    };
    const picture = tripcheckPictureId(row.url || row.snapshotUrl);
    if (picture !== null && !byPicture.has(picture))
      byPicture.set(picture, saved);
    if (!byNumber.has(saved.number)) byNumber.set(saved.number, saved);
  }
  return { byPicture, byNumber, count: ids.size };
}

/**
 * The cameras of one API answer, or null when the answer has no camera list. Pure.
 *
 * @param {unknown} payload
 * @returns {Array<{ deviceId: number, name: string, lat: number, lon: number, url: string, pictureId: number | null }> | null}
 */
export function parseTripcheckInventory(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.CCTVInventoryRequest)
      ? payload.CCTVInventoryRequest
      : null;
  if (!list) return null;
  const cameras = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const deviceId = deviceNumber(row['device-id']);
    if (deviceId === null || seen.has(deviceId)) continue;
    const lat = coordinate(row.latitude);
    const lon = coordinate(row.longitude);
    if (!insideOregon(lat, lon)) continue;
    const url = tripcheckImageUrl(row['cctv-url']);
    if (!url) continue;
    seen.add(deviceId);
    const rawName =
      typeof row['device-name'] === 'string' ? row['device-name'].trim() : '';
    cameras.push({
      deviceId,
      name: rawName.slice(0, MAX_NAME_LENGTH) || `TripCheck camera ${deviceId}`,
      lat,
      lon,
      url,
      pictureId: tripcheckPictureId(url),
    });
  }
  return cameras;
}

/** Equirectangular distance in metres. */
function distanceM(aLat, aLon, bLat, bLon) {
  const rad = Math.PI / 180;
  const x = (bLon - aLon) * rad * Math.cos(((aLat + bLat) / 2) * rad);
  const y = (bLat - aLat) * rad;
  return EARTH_RADIUS_M * Math.hypot(x, y);
}

/**
 * Rule D7, steps 1 to 3. Pure. The result keeps the answer order.
 *
 * @param {Array<object>} cameras - parseTripcheckInventory's result.
 * @param {{byPicture: Map, byNumber: Map, count: number}} index
 * @returns {{ cameras: Array<object & { id: string }>,
 *   stats: { picture: number, number: number, fresh: number, dropped: number, agree: number, unmatched: number } }}
 */
export function assignOregonIds(cameras, index) {
  const list = Array.isArray(cameras) ? cameras : [];
  const stats = {
    picture: 0,
    number: 0,
    fresh: 0,
    dropped: 0,
    agree: 0,
    unmatched: 0,
  };
  const ids = new Array(list.length).fill(null);
  const taken = new Set();

  // Pass 1: the picture decides.
  list.forEach((cam, i) => {
    if (cam.pictureId === null || cam.pictureId === undefined) return;
    const saved = index.byPicture.get(cam.pictureId);
    if (!saved || taken.has(saved.id)) return;
    ids[i] = saved.id;
    taken.add(saved.id);
    stats.picture += 1;
    if (cam.deviceId === saved.number) stats.agree += 1;
  });

  // Pass 2: number and place, else a new id no saved camera has.
  list.forEach((cam, i) => {
    if (ids[i]) return;
    const saved = index.byNumber.get(cam.deviceId);
    if (
      saved &&
      !taken.has(saved.id) &&
      distanceM(cam.lat, cam.lon, saved.lat, saved.lon) <= SAME_PLACE_M
    ) {
      ids[i] = saved.id;
      taken.add(saved.id);
      stats.number += 1;
      return;
    }
    const id = saved ? `world-or-d${cam.deviceId}` : `world-or-${cam.deviceId}`;
    if (taken.has(id)) {
      stats.dropped += 1;
      return;
    }
    ids[i] = id;
    taken.add(id);
    stats.fresh += 1;
  });

  stats.unmatched = Math.max(0, index.count - stats.picture - stats.number);
  return {
    cameras: list
      .map((cam, i) => (ids[i] ? { ...cam, id: ids[i] } : null))
      .filter(Boolean),
    stats,
  };
}

/**
 * Rule D7, the guard (B2). Pure.
 *
 * @param {{picture: number, number: number}} stats
 * @param {number} savedCount
 * @returns {{ ok: boolean, matched: number, saved: number, percent: number }}
 */
export function oregonIdGuard(stats, savedCount) {
  const matched = (Number(stats?.picture) || 0) + (Number(stats?.number) || 0);
  const saved = Number(savedCount) || 0;
  return {
    ok: saved > 0 && matched * 100 >= ODOT_MIN_SAVED_MATCH_PERCENT * saved,
    matched,
    saved,
    percent: saved > 0 ? Math.floor((matched * 100) / saved) : 0,
  };
}

/** One matched camera as a catalog record (the World pack's shape). */
function oregonRecord(cam) {
  return {
    id: cam.id,
    name: cam.name,
    city: 'Oregon',
    cityId: 'oregon',
    provider: 'TripCheck (ODOT)',
    lat: cam.lat,
    lon: cam.lon,
    headingConfidence: 'low',
    feedType: 'image',
    sourceKind: 'tripcheck-odot',
    url: cam.url,
    snapshotUrl: cam.url,
    frameRefreshMs: TRIPCHECK_FRAME_REFRESH_MS,
    license: 'ODOT TripCheck API, CCTV inventory',
    credit: 'Oregon Department of Transportation',
  };
}

/** Cancel a response body we are not going to read. */
async function discardBody(resp) {
  try {
    await resp.body?.cancel();
  } catch {
    /* no-op */
  }
}

/** A thrown download error as a reason word (never its message). */
function thrownReason(error) {
  if (error?.code === 'RESPONSE_TOO_LARGE') return 'too-large';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
    return 'timeout';
  if (error instanceof SyntaxError) return 'bad-payload';
  return 'network';
}

/** CCTV_OREGON_MAX_SOURCES: default 2000, clamped to 8..4000. */
function oregonMaxSources(env) {
  const raw = Number(
    env?.CCTV_OREGON_MAX_SOURCES || DEFAULT_OREGON_MAX_SOURCES,
  );
  return Number.isFinite(raw)
    ? Math.max(8, Math.min(OREGON_MAX_SOURCES_CEILING, Math.floor(raw)))
    : DEFAULT_OREGON_MAX_SOURCES;
}

/**
 * The Oregon pack's loader; same contract as the 511 loader.
 *
 * @param {{budgets?: object, sourceRoot?: string}} [options]
 * @param {object} [env=process.env]
 * @returns {Promise<object[]>} Nearest-first rows; [] without a key;
 *   packFailure(reason) when the list could not be loaded or used.
 */
export async function loadOregonSources(options = {}, env = process.env) {
  const key = String(env?.[KEY_ENV] ?? '').trim();
  if (!key) {
    if (!keyNoticeLogged) {
      keyNoticeLogged = true;
      console.log(`[CCTV] ${LABEL} cameras off: ${KEY_ENV} not set`);
    }
    return [];
  }
  const budgets = options?.budgets;
  if (budgets) {
    let grant = null;
    try {
      grant = await budgets.acquire(BUDGET, { maxWaitMs: CCTV_BUDGET_WAIT_MS });
    } catch {
      // A budget that throws counts as a refusal: no request is made.
    }
    if (!grant?.ok) {
      if (!deferralLogged) {
        deferralLogged = true;
        console.log(
          `[CCTV] ${LABEL} camera list deferred: request budget in use`,
        );
      }
      return packFailure('rate-limited', { retryAfterMs: grant?.retryAfterMs });
    }
    deferralLogged = false;
  }
  try {
    const resp = await fetch(ODOT_TRIPCHECK_INVENTORY_URL, {
      headers: {
        Accept: 'application/json',
        'Ocp-Apim-Subscription-Key': key,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(STATE_LIST_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      console.warn(
        `[CCTV] ${LABEL} camera list redirected; redirects are not followed`,
      );
      return packFailure('redirect');
    }
    if (!resp.ok) {
      await discardBody(resp);
      const hint =
        resp.status === 400 || resp.status === 401 || resp.status === 403
          ? ` (check ${KEY_ENV})`
          : '';
      console.warn(
        `[CCTV] ${LABEL} camera download failed: ${resp.status}${hint}`,
      );
      return packFailure(`http-${resp.status}`);
    }
    const payload = await readResponseJsonCapped(
      resp,
      STATE_LIST_MAX_CATALOG_BYTES,
    );
    const parsed = parseTripcheckInventory(payload);
    if (!parsed) {
      console.warn(`[CCTV] ${LABEL} camera download error: bad-payload`);
      return packFailure('bad-payload');
    }
    const index = loadSavedOregonIndex(options?.sourceRoot);
    if (index.count === 0) {
      console.warn(
        `[CCTV] ${LABEL} camera list not used: no saved Oregon cameras to match (${DEFAULT_WORLD_CCTV_SOURCE_FILE})`,
      );
      return packFailure('bad-payload');
    }
    const { cameras, stats } = assignOregonIds(parsed, index);
    const guard = oregonIdGuard(stats, index.count);
    if (!guard.ok) {
      console.warn(
        `[CCTV] ${LABEL} camera list not used: ${guard.matched} of ${guard.saved} saved Oregon cameras matched (${guard.percent}%; ${ODOT_MIN_SAVED_MATCH_PERCENT}% needed). The saved Oregon cameras stay on.`,
      );
      return packFailure('bad-payload');
    }
    const rows = cameras.map(oregonRecord);
    const prioritized = prioritizeSources(
      rows,
      oregonMaxSources(env),
      OREGON_ANCHORS,
    );
    console.log(
      `[CCTV] Loaded ${LABEL} cameras: ${rows.length} listed, using nearest ${prioritized.length} (${guard.matched} keep their id: ${stats.picture} by picture, ${stats.number} by number and place; ${stats.fresh} new; ${stats.unmatched} saved cameras not listed stay in the World pack; device number equals the saved number for ${stats.agree} of ${stats.picture})`,
    );
    return prioritized;
  } catch (error) {
    const reason = thrownReason(error);
    console.warn(`[CCTV] ${LABEL} camera download error: ${reason}`);
    return packFailure(reason);
  }
}
