/**
 * State camera packs from the shared 511 camera API (`/api/v2/get/cameras`):
 * North Carolina, Idaho, Georgia, Utah, Arizona, Nevada and Louisiana. One
 * table (state511Sites.js), one loader.
 *
 * Each site documents its API on its own `/developers/doc` page: a free key
 * is required and travels in the `key` query parameter, and a site allows
 * ten calls every 60 seconds. Without a key the pack makes no request and
 * says so once per process. With one, a request budget slot is taken first,
 * then one list request is made; redirects are refused, the body is capped,
 * and failures become reason words. The request URL (it carries the key) is
 * never logged, returned or saved.
 *
 * Every usable view of a camera becomes one still record, id
 * `<idPrefix>-<viewId>`, on the site's own picture address
 * `https://<canonical host>/map/Cctv/<viewId>`. Stream addresses are never
 * read. A heading is set only when a view description states a facing
 * ("Looking East"); the camera's road direction ("Eastbound") is not one.
 */
import {
  CCTV_BUDGET_WAIT_MS,
  STATE_511_FRAME_REFRESH_MS,
  STATE_LIST_FETCH_TIMEOUT_MS,
  STATE_LIST_MAX_CATALOG_BYTES,
} from './constants.js';
import { fallbackHeadingFromId, prioritizeSources } from './normalize.js';
import { packFailure } from './packStatus.js';
import { readResponseJsonCapped } from '../common/http.js';

const MAX_NAME_LENGTH = 160;

/** Picture path of one view: `/map/Cctv/<viewId>`. */
const STATE_511_IMAGE_PATH_RE = /^\/map\/cctv\/([A-Za-z0-9_-]{1,40})$/i;

/**
 * A stated facing in a view description ("Looking East", "Facing NW",
 * "Looking North-East"). A word followed by a slash or hyphen and another
 * direction ("Looking N/E", "Looking East/West") states no single facing and
 * gives no match.
 */
const STATE_511_FACING_RE =
  /\b(?:looking|facing)\s+((?:north|south)(?:\s*-\s*|\s)?(?:east|west)|north|south|east|west|ne|nw|se|sw|n|s|e|w)\b(?!\s*[/-]\s*(?:north|south|east|west|ne|nw|se|sw|n|s|e|w)\b)/i;

const FACING_DEGREES = Object.freeze({
  n: 0,
  north: 0,
  ne: 45,
  northeast: 45,
  e: 90,
  east: 90,
  se: 135,
  southeast: 135,
  s: 180,
  south: 180,
  sw: 225,
  southwest: 225,
  w: 270,
  west: 270,
  nw: 315,
  northwest: 315,
});

/** Packs whose "key not set" note was already logged in this process. */
const keyNoticeLogged = new Set();

/** Test seam: let the next keyless call of every site log its note again. */
export function _resetState511KeyNoticeForTest() {
  keyNoticeLogged.clear();
}

/** A field in the documented spelling (`Id`) or in lower-first spelling (`id`). */
function field(record, name) {
  if (!record || typeof record !== 'object') return undefined;
  return record[name] ?? record[name[0].toLowerCase() + name.slice(1)];
}

/** A trimmed string field, or ''. */
function text(record, name) {
  const value = field(record, name);
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

/** A number or a numeric string as a finite number, else NaN. */
function coordinate(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) return Number(value.trim());
  return NaN;
}

/** The view id of a picture address on one of the site's hosts, or ''. */
function state511ViewId(site, raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase();
  if (!site.imageHosts.includes(host) && !host.endsWith('.traveliq.co'))
    return '';
  if (url.username || url.password || url.port !== '') return '';
  const match = STATE_511_IMAGE_PATH_RE.exec(url.pathname);
  return match ? match[1] : '';
}

/**
 * The stored picture address of a view, or '' (rule D3): the site's own
 * hosts or a host of the platform (`*.traveliq.co`), no credentials, no
 * port, path `/map/Cctv/<id>`; always rebuilt on the canonical host,
 * without query or fragment.
 *
 * @param {object} site - One entry of STATE_511_SITES.
 * @param {unknown} raw - The view's `Url`.
 * @returns {string}
 */
export function state511ImageUrl(site, raw) {
  const viewId = state511ViewId(site, raw);
  return viewId ? `${site.imageOrigin}${viewId}` : '';
}

/**
 * The facing a view description states, in degrees, or NaN (rule D11).
 *
 * @param {unknown} description
 * @returns {number}
 */
export function state511Facing(description) {
  const match = STATE_511_FACING_RE.exec(String(description ?? ''));
  if (!match) return NaN;
  const word = match[1].toLowerCase().replace(/[\s-]+/g, '');
  return Object.hasOwn(FACING_DEGREES, word) ? FACING_DEGREES[word] : NaN;
}

/** True when a position lies inside the site's box. */
function insideSite(site, lat, lon) {
  const { minLat, maxLat, minLon, maxLon } = site.bounds;
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= minLat &&
    lat <= maxLat &&
    lon >= minLon &&
    lon <= maxLon
  );
}

/**
 * Every record of one answer. Pure.
 *
 * @param {object} site - One entry of STATE_511_SITES.
 * @param {unknown} rows - The answer's camera list.
 * @returns {{ cameras: object[], views: number, enabled: number, sites: number }}
 *   cameras: records in answer order, first id wins; views: view objects seen;
 *   enabled: views with Status "Enabled"; sites: cameras that gave a record.
 */
export function parseState511Cameras(site, rows) {
  const cameras = [];
  const seen = new Set();
  let views = 0;
  let enabled = 0;
  let sites = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const rowViews = field(row, 'Views');
    if (!Array.isArray(rowViews)) continue;
    const accepted = [];
    for (const view of rowViews) {
      if (!view || typeof view !== 'object') continue;
      views += 1;
      if (text(view, 'Status').toLowerCase() !== 'enabled') continue;
      enabled += 1;
      const viewId = state511ViewId(site, field(view, 'Url'));
      if (!viewId) continue;
      accepted.push({ viewId, description: text(view, 'Description') });
    }
    const lat = coordinate(field(row, 'Latitude'));
    const lon = coordinate(field(row, 'Longitude'));
    if (!insideSite(site, lat, lon) || !accepted.length) continue;

    const up = accepted.filter((view) => !/\bdown\b/i.test(view.description));
    const usable = up.length ? up : accepted;
    const base =
      text(row, 'Location') ||
      text(row, 'Roadway') ||
      `${site.label} camera ${text(row, 'Id')}`;
    let gave = false;
    usable.forEach((view, index) => {
      const id = `${site.idPrefix}-${view.viewId}`;
      if (seen.has(id)) return;
      let name = base;
      if (usable.length > 1)
        name +=
          view.description && !/\bdown\b/i.test(view.description)
            ? ` - ${view.description}`
            : ` (view ${index + 1})`;
      const heading = state511Facing(view.description);
      const hasHeading = Number.isFinite(heading);
      const imageUrl = `${site.imageOrigin}${view.viewId}`;
      seen.add(id);
      gave = true;
      cameras.push({
        id,
        name: name.slice(0, MAX_NAME_LENGTH),
        city: site.label,
        cityId: site.pack,
        provider: site.provider,
        lat,
        lon,
        headingDeg: hasHeading ? heading : fallbackHeadingFromId(id),
        headingConfidence: hasHeading ? 'high' : 'low',
        pitchDeg: hasHeading ? -24 : -18,
        fovDeg: hasHeading ? 56 : 44,
        rangeM: hasHeading ? 210 : 145,
        mountHeightM: hasHeading ? 10 : 8,
        groundElevationM: site.groundElevationM,
        feedType: 'image',
        url: imageUrl,
        snapshotUrl: imageUrl,
        frameRefreshMs: STATE_511_FRAME_REFRESH_MS,
        sourceKind: site.sourceKind,
        license: site.license,
      });
    });
    if (gave) sites += 1;
  }
  return { cameras, views, enabled, sites };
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

/** CCTV_<TOKEN>_MAX_SOURCES: the site's default, clamped to 8..its ceiling. */
function siteMaxSources(site, env) {
  const raw = Number(
    env?.[`CCTV_${site.envToken}_MAX_SOURCES`] || site.defaultMaxSources,
  );
  return Number.isFinite(raw)
    ? Math.max(8, Math.min(site.maxSourcesCeiling, Math.floor(raw)))
    : site.defaultMaxSources;
}

/**
 * The loader of one site's pack.
 *
 * @param {object} site - One entry of STATE_511_SITES.
 * @param {{budgets?: object}} [options] - The catalog's loader options; with
 *   `budgets`, one slot of the site's budget is taken before the request.
 * @param {object} [env=process.env]
 * @returns {Promise<object[]>} Nearest-first rows; [] without a key;
 *   packFailure(reason) when the list could not be loaded.
 */
export async function loadState511Sources(
  site,
  options = {},
  env = process.env,
) {
  const key = String(env?.[site.keyEnv] ?? '').trim();
  if (!key) {
    if (!keyNoticeLogged.has(site.pack)) {
      keyNoticeLogged.add(site.pack);
      console.log(`[CCTV] ${site.label} cameras off: ${site.keyEnv} not set`);
    }
    return [];
  }
  const budgets = options?.budgets;
  if (budgets) {
    let grant = null;
    try {
      grant = await budgets.acquire(site.budget, {
        maxWaitMs: CCTV_BUDGET_WAIT_MS,
      });
    } catch {
      // A budget that throws counts as a refusal: no request is made.
    }
    if (!grant?.ok) {
      console.log(
        `[CCTV] ${site.label} camera list deferred: request budget in use`,
      );
      return packFailure('rate-limited', { retryAfterMs: grant?.retryAfterMs });
    }
  }
  try {
    const url = new URL(site.listUrl);
    url.searchParams.set('key', key);
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(STATE_LIST_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      console.warn(
        `[CCTV] ${site.label} camera list redirected; redirects are not followed`,
      );
      return packFailure('redirect');
    }
    if (!resp.ok) {
      await discardBody(resp);
      // The 511 sites answer 400 "Invalid Key" to a wrong or revoked key.
      const hint =
        resp.status === 400 || resp.status === 401 || resp.status === 403
          ? ` (check ${site.keyEnv})`
          : '';
      console.warn(
        `[CCTV] ${site.label} camera download failed: ${resp.status}${hint}`,
      );
      return packFailure(`http-${resp.status}`);
    }
    const rows = await readResponseJsonCapped(
      resp,
      STATE_LIST_MAX_CATALOG_BYTES,
    );
    if (!Array.isArray(rows)) {
      console.warn(`[CCTV] ${site.label} camera download error: bad-payload`);
      return packFailure('bad-payload');
    }
    const parsed = parseState511Cameras(site, rows);
    if (!parsed.cameras.length) {
      if (rows.length)
        console.warn(
          `[CCTV] ${site.label} camera list had no usable views: ${rows.length} cameras, ${parsed.views} views, ${parsed.enabled} enabled`,
        );
      return [];
    }
    const prioritized = prioritizeSources(
      parsed.cameras,
      siteMaxSources(site, env),
      site.anchors,
    );
    console.log(
      `[CCTV] Loaded ${site.label} camera sources: ${parsed.cameras.length} views at ${parsed.sites} sites (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    const reason = thrownReason(error);
    console.warn(`[CCTV] ${site.label} camera download error: ${reason}`);
    return packFailure(reason);
  }
}
