/**
 * Ohio cameras from the documented OHGO public API (Ohio Department of
 * Transportation, https://publicapi.ohgo.com/docs/v1/cameras).
 *
 * The API needs a free key (OHGO_API_KEY). It travels in the documented
 * `Authorization: APIKEY <key>` header, so it never appears in a URL, a
 * catalog record or a log line. Without a key the pack makes no request and
 * says so once per process. One list request per refresh (`page-all=true`),
 * redirects refused, body capped. The documentation spells fields in
 * PascalCase while the live JSON is camelCase; both are read.
 *
 * Every camera view becomes one record: the first view of site `N` is
 * `ohgo-<N>` (leading zeros dropped), further views `ohgo-<N>-v2`, `-v3`.
 * Pictures must sit under OHGO_IMAGE_ORIGIN (`/images/<region>/<file>`).
 */
import {
  CCTV_BUDGET_WAIT_MS,
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_OHGO_MAX_SOURCES,
  OHGO_ANCHORS,
  OHGO_CAMERAS_URL,
  OHGO_GROUND_ELEVATION_M,
  OHGO_IMAGE_ORIGIN,
  OHGO_MAX_CATALOG_BYTES,
} from './constants.js';
import {
  fallbackHeadingFromId,
  pinnedCameraUrl,
  prioritizeSources,
} from './normalize.js';
import { packFailure } from './packStatus.js';
import { readResponseJsonCapped } from '../common/http.js';
import { directionToHeading } from '../../../src/data/directionText.js';

/** Single-facing compass codes as headings in degrees. */
const OHGO_COMPASS_HEADINGS = Object.freeze({
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
});

/** Ohio, with room for the Cincinnati-area cameras across the state line. */
const OHIO_BOUNDS = Object.freeze({
  minLat: 38.2,
  maxLat: 42.4,
  minLon: -85.2,
  maxLon: -80.3,
});

/** Picture paths the pack accepts: `/images/<region>/<file>.(jpg|jpeg|png)`. */
const OHGO_IMAGE_PATH_RE =
  /^\/images\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.(?:jpe?g|png)$/i;

const MAX_NAME_LENGTH = 160;
/** Longest direction text shown in a multi-view name suffix. */
const MAX_DIRECTION_LABEL_LENGTH = 24;

let ohgoKeyNoticeLogged = false;

/** Test seam: let the next keyless call log the "key not set" note again. */
export function _resetOhgoKeyNoticeForTest() {
  ohgoKeyNoticeLogged = false;
}

/** A field in either casing: `camelCase` (live JSON) or `PascalCase` (docs). */
function field(record, camelName) {
  if (!record || typeof record !== 'object') return undefined;
  const pascalName = camelName[0].toUpperCase() + camelName.slice(1);
  return record[camelName] ?? record[pascalName];
}

/** A camera's views, or null when the field is not an array. */
function cameraViews(camera) {
  const views = field(camera, 'cameraViews');
  return Array.isArray(views) ? views : null;
}

/** The provider's site id as the id part of a record, or '' when unusable. */
function ohgoSiteId(raw) {
  const id = String(raw ?? '').trim();
  if (/^\d{1,20}$/.test(id)) return id.replace(/^0+(?=\d)/, '');
  if (/^[A-Za-z0-9_-]{1,40}$/.test(id)) return id.toLowerCase();
  return '';
}

/** A picture URL on the pinned directory with no query or hash, or ''. */
function ohgoImageUrl(raw) {
  const pinned = pinnedCameraUrl(raw, OHGO_IMAGE_ORIGIN);
  if (!pinned) return '';
  const text = String(raw ?? '').trim();
  if (text.includes('?') || text.includes('#')) return '';
  const url = new URL(pinned);
  if (url.search || url.hash) return '';
  if (!OHGO_IMAGE_PATH_RE.test(url.pathname)) return '';
  return `${url.origin}${url.pathname}`;
}

/** Heading in degrees for a view direction, or NaN when it is not a facing. */
function ohgoHeading(direction) {
  const code = String(direction ?? '')
    .trim()
    .toUpperCase();
  if (!code) return NaN;
  if (Object.hasOwn(OHGO_COMPASS_HEADINGS, code))
    return OHGO_COMPASS_HEADINGS[code];
  return directionToHeading(code, true);
}

/** A coordinate that is a JavaScript number inside the Ohio box. */
function isOhioCoordinate(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= OHIO_BOUNDS.minLat &&
    lat <= OHIO_BOUNDS.maxLat &&
    lon >= OHIO_BOUNDS.minLon &&
    lon <= OHIO_BOUNDS.maxLon
  );
}

/** The site's name without the trailing `, <digits>` the feed appends. */
function ohgoName(camera, view, siteId) {
  const raw = [
    field(camera, 'location'),
    field(camera, 'description'),
    field(view, 'mainRoute'),
  ].find((value) => typeof value === 'string' && value.trim());
  const name = String(raw ?? '')
    .trim()
    .replace(/,\s*\d+$/, '')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return name || `OHGO camera ${siteId}`;
}

/**
 * One OHGO camera view -> one source, or null. Reads PascalCase and camelCase
 * field names.
 *
 * @param {object} camera - One entry of the list's `results`.
 * @param {object} view - One entry of the camera's `cameraViews`.
 * @param {number} viewIndex - Position of `view` in the camera's views.
 * @returns {object|null}
 */
export function ohgoViewToSource(camera, view, viewIndex) {
  if (!camera || typeof camera !== 'object') return null;
  if (!view || typeof view !== 'object') return null;
  const views = cameraViews(camera);
  if (!views) return null;
  const siteId = ohgoSiteId(field(camera, 'id'));
  if (!siteId) return null;
  const index =
    Number.isSafeInteger(viewIndex) && viewIndex > 0 ? viewIndex : 0;
  const lat = field(camera, 'latitude');
  const lon = field(camera, 'longitude');
  if (!isOhioCoordinate(lat, lon)) return null;
  const imageUrl =
    ohgoImageUrl(field(view, 'largeUrl')) ||
    ohgoImageUrl(field(view, 'smallUrl'));
  if (!imageUrl) return null;

  const id = index === 0 ? `ohgo-${siteId}` : `ohgo-${siteId}-v${index + 1}`;
  const direction = String(field(view, 'direction') ?? '').trim();
  const heading = ohgoHeading(direction);
  const hasHeading = Number.isFinite(heading);
  let name = ohgoName(camera, view, siteId);
  if (views.length > 1)
    name += hasHeading
      ? ` (${direction.slice(0, MAX_DIRECTION_LABEL_LENGTH).trim()})`
      : ` (view ${index + 1})`;

  return {
    id,
    name,
    city: 'Ohio',
    cityId: 'ohio',
    provider: 'OHGO (Ohio DOT)',
    lat,
    lon,
    headingDeg: hasHeading ? heading : fallbackHeadingFromId(id),
    headingConfidence: hasHeading ? 'high' : 'low',
    pitchDeg: hasHeading ? -24 : -18,
    fovDeg: hasHeading ? 56 : 44,
    rangeM: hasHeading ? 210 : 145,
    mountHeightM: hasHeading ? 10 : 8,
    groundElevationM: OHGO_GROUND_ELEVATION_M,
    feedType: 'image',
    url: imageUrl,
    snapshotUrl: imageUrl,
    sourceKind: 'ohgo-open-data',
    license: 'OHGO Public API, Ohio Department of Transportation',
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

/** CCTV_OHIO_MAX_SOURCES: default 1500, clamped to 8..3000. */
function ohgoMaxSources(env) {
  const raw = Number(env?.CCTV_OHIO_MAX_SOURCES || DEFAULT_OHGO_MAX_SOURCES);
  return Number.isFinite(raw)
    ? Math.max(8, Math.min(3000, Math.floor(raw)))
    : DEFAULT_OHGO_MAX_SOURCES;
}

/**
 * Load the Ohio camera pack.
 *
 * @param {{budgets?:object}} [options] - The catalog's loader options; with
 *   `budgets`, one `ohgo` slot is taken before the request.
 * @param {object} [env=process.env]
 * @returns {Promise<Array<object>>} Cameras nearest an Ohio city first; `[]`
 *   without a key; `packFailure(reason)` when the list could not be loaded.
 */
export async function loadOhgoSources(options = {}, env = process.env) {
  const key = String(env?.OHGO_API_KEY ?? '').trim();
  if (!key) {
    if (!ohgoKeyNoticeLogged) {
      ohgoKeyNoticeLogged = true;
      console.log('[CCTV] Ohio cameras off: OHGO_API_KEY not set');
    }
    return [];
  }
  const budgets = options?.budgets;
  if (budgets) {
    let grant = null;
    try {
      grant = await budgets.acquire('ohgo', {
        maxWaitMs: CCTV_BUDGET_WAIT_MS,
      });
    } catch {
      // A budget that throws counts as a refusal.
    }
    if (!grant?.ok) {
      console.log('[CCTV] OHGO camera list deferred: request budget in use');
      return packFailure('rate-limited', { retryAfterMs: grant?.retryAfterMs });
    }
  }
  try {
    const resp = await fetch(OHGO_CAMERAS_URL, {
      headers: {
        Accept: 'application/json',
        Authorization: `APIKEY ${key}`,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      console.warn(
        '[CCTV] OHGO catalog redirected; redirects are not followed',
      );
      return packFailure('redirect');
    }
    if (!resp.ok) {
      await discardBody(resp);
      const hint =
        resp.status === 400 || resp.status === 401 || resp.status === 403
          ? ' (check OHGO_API_KEY)'
          : '';
      console.warn(`[CCTV] OHGO camera download failed: ${resp.status}${hint}`);
      return packFailure(`http-${resp.status}`);
    }
    const payload = await readResponseJsonCapped(resp, OHGO_MAX_CATALOG_BYTES);
    const results = field(payload, 'results');
    if (!Array.isArray(results)) {
      console.warn('[CCTV] OHGO camera download error: bad-payload');
      return packFailure('bad-payload');
    }
    if (Number(field(payload, 'totalPageCount')) > 1)
      console.log(
        '[CCTV] OHGO answered with a partial page; using what arrived',
      );

    const cameras = [];
    const seen = new Set();
    const sites = new Set();
    for (const camera of results) {
      const views = cameraViews(camera);
      if (!views) continue;
      views.forEach((view, index) => {
        const source = ohgoViewToSource(camera, view, index);
        if (!source || seen.has(source.id)) return;
        seen.add(source.id);
        sites.add(ohgoSiteId(field(camera, 'id')));
        cameras.push(source);
      });
    }

    const prioritized = prioritizeSources(
      cameras,
      ohgoMaxSources(env),
      OHGO_ANCHORS,
    );
    console.log(
      `[CCTV] Loaded OHGO camera sources: ${cameras.length} views at ${sites.size} sites (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    const reason = thrownReason(error);
    console.warn(`[CCTV] OHGO camera download error: ${reason}`);
    return packFailure(reason);
  }
}
