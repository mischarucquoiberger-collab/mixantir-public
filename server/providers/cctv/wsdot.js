/**
 * Washington State cameras with and without WSDOT_API_KEY.
 *
 * Without a key the pack is exactly the keyless public layer
 * (`loadWsdotSourcesFromOpenData` in sources.js, one request, nearest 250).
 * With a key it asks both the documented Traveler Information API and the
 * public layer, and serves their union in the layer's order: every camera
 * the layer lists (replaced by the Traveler record when the API has it),
 * then the cameras only the API lists. Measured on 2026-11-20 the API lacks
 * eight cameras the layer lists; merging in layer order keeps them and keeps
 * the keyless nearest-first order, so the first 250 rows of the keyed list
 * are the keyless list. Rows beyond the keyless cap are reserved slots.
 *
 * Ids, picture URLs, headings, titles and poses come from one mapping
 * (`wsdotCameraSource`) that equals the keyless loader's. The access code
 * travels only in the Traveler request's query string; it is never logged,
 * returned or stored.
 */
import {
  CCTV_BUDGET_WAIT_MS,
  CCTV_SOURCE_CACHE_MS,
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_WSDOT_KEYED_MAX_SOURCES,
  DEFAULT_WSDOT_MAX_SOURCES,
  WSDOT_ANCHORS,
  WSDOT_CAMERAS_URL,
  WSDOT_IMAGE_ORIGIN,
  WSDOT_MAX_CATALOG_BYTES,
  WSDOT_TRAVELER_CAMERAS_URL,
  WSDOT_TRAVELER_MAX_CATALOG_BYTES,
} from './constants.js';
import {
  fallbackHeadingFromId,
  pinnedCameraUrl,
  prioritizeSources,
} from './normalize.js';
import { packFailure } from './packStatus.js';
import {
  WSDOT_COMPASS_HEADINGS,
  isLikelyWashingtonCoordinate,
  loadWsdotSourcesFromOpenData,
  webMercatorToWgs84,
} from './sources.js';
import {
  readResponseBytesCapped,
  readResponseJsonCapped,
} from '../common/http.js';

const TRAVELER_LICENSE = 'WSDOT Traveler Information API camera data';
const LAYER_LICENSE =
  'WSDOT Travel Center camera data (public low-volume feed)';

/** Set a non-enumerable property on a result array, like prioritizeSources. */
function setHidden(rows, name, value) {
  Object.defineProperty(rows, name, {
    value,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

/** An integer setting from `env`, defaulted and clamped. */
function clampedSetting(raw, fallback, min, max) {
  const value = Number(raw || fallback);
  return Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback;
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

/**
 * One camera, in either feed's terms -> one source, or null. The only place
 * the Washington mapping lives in this module; it builds exactly what the
 * keyless loader builds for the same camera.
 *
 * @param {{cameraId:unknown, title:unknown, imageUrl:unknown, lat:unknown,
 *   lon:unknown, direction:unknown, license:string}} camera
 * @returns {object|null}
 */
export function wsdotCameraSource({
  cameraId,
  title,
  imageUrl,
  lat,
  lon,
  direction,
  license,
}) {
  if (!Number.isSafeInteger(cameraId) || cameraId <= 0) return null;
  const url = pinnedCameraUrl(imageUrl, WSDOT_IMAGE_ORIGIN);
  if (!url) return null;
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  if (!isLikelyWashingtonCoordinate(lat, lon)) return null;

  const id = `wsdot-${cameraId}`;
  const heading =
    WSDOT_COMPASS_HEADINGS[
      String(direction || '')
        .trim()
        .toUpperCase()
    ];
  const hasHeading = Number.isFinite(heading);
  return {
    id,
    name: String(title || '').trim() || `WSDOT camera ${cameraId}`,
    city: 'Washington',
    cityId: 'washington-state',
    provider: 'WSDOT',
    lat,
    lon,
    headingDeg: hasHeading ? heading : fallbackHeadingFromId(id),
    headingConfidence: hasHeading ? 'high' : 'low',
    pitchDeg: hasHeading ? -24 : -18,
    fovDeg: hasHeading ? 56 : 44,
    rangeM: hasHeading ? 210 : 145,
    mountHeightM: hasHeading ? 10 : 8,
    feedType: 'image',
    url,
    snapshotUrl: url,
    sourceKind: 'wsdot-open-data',
    license,
  };
}

/**
 * One Traveler API row -> source | null.
 *
 * @param {object} row
 * @returns {object|null}
 */
export function wsdotTravelerCameraToSource(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.IsActive === false) return null;
  return wsdotCameraSource({
    cameraId: row.CameraID,
    title: row.Title,
    imageUrl: row.ImageURL,
    lat: row.DisplayLatitude,
    lon: row.DisplayLongitude,
    direction: row.CameraLocation?.Direction,
    license: TRAVELER_LICENSE,
  });
}

/**
 * One public-layer feature -> source | null.
 *
 * @param {object} feature
 * @returns {object|null}
 */
export function wsdotLayerFeatureToSource(feature) {
  const x = feature?.geometry?.x;
  const y = feature?.geometry?.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const attributes = feature?.attributes || {};
  const { lat, lon } = webMercatorToWgs84(x, y);
  return wsdotCameraSource({
    cameraId: attributes.CameraID,
    title: attributes.CameraTitle,
    imageUrl: attributes.ImageURL,
    lat,
    lon,
    direction: attributes.CompassDirection,
    license: LAYER_LICENSE,
  });
}

/**
 * Every camera of the Traveler API, in API order, uncapped; or
 * packFailure(reason).
 *
 * @param {{budgets?:object}} [options]
 * @param {object} [env=process.env]
 * @returns {Promise<Array<object>>}
 */
export async function loadWsdotTravelerCameras(
  options = {},
  env = process.env,
) {
  const key = String(env?.WSDOT_API_KEY ?? '').trim();
  // Only loadWsdotSources calls this, and only with a key.
  if (!key) return packFailure('exception');
  const budgets = options?.budgets;
  if (budgets) {
    let grant = null;
    try {
      grant = await budgets.acquire('wsdot-traveler', {
        maxWaitMs: CCTV_BUDGET_WAIT_MS,
      });
    } catch {
      // A budget that throws counts as a refusal; the public layer still loads.
    }
    if (!grant?.ok) {
      console.log(
        '[CCTV] WSDOT Traveler API camera list deferred: request budget in use',
      );
      return packFailure('rate-limited', { retryAfterMs: grant?.retryAfterMs });
    }
  }
  try {
    const url = new URL(WSDOT_TRAVELER_CAMERAS_URL);
    url.searchParams.set('AccessCode', key);
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      console.warn(
        '[CCTV] WSDOT Traveler API catalog redirected; redirects are not followed',
      );
      return packFailure('redirect');
    }
    if (!resp.ok) {
      await discardBody(resp);
      const hint =
        resp.status === 400 || resp.status === 401 || resp.status === 403
          ? ' (check WSDOT_API_KEY)'
          : '';
      console.warn(
        `[CCTV] WSDOT Traveler API camera download failed: ${resp.status}${hint}`,
      );
      return packFailure(`http-${resp.status}`);
    }
    const rows = await readResponseJsonCapped(
      resp,
      WSDOT_TRAVELER_MAX_CATALOG_BYTES,
    );
    if (!Array.isArray(rows)) {
      console.warn(
        '[CCTV] WSDOT Traveler API camera download error: bad-payload',
      );
      return packFailure('bad-payload');
    }
    const cameras = [];
    const seen = new Set();
    for (const row of rows) {
      const source = wsdotTravelerCameraToSource(row);
      if (!source || seen.has(source.id)) continue;
      seen.add(source.id);
      cameras.push(source);
    }
    return cameras;
  } catch (error) {
    const reason = thrownReason(error);
    console.warn(`[CCTV] WSDOT Traveler API camera download error: ${reason}`);
    return packFailure(reason);
  }
}

/**
 * Every camera of the public layer, in layer order, uncapped; or
 * packFailure(reason). Logs nothing; its caller does.
 *
 * @returns {Promise<Array<object>>}
 */
export async function loadWsdotLayerCameras() {
  try {
    const resp = await fetch(WSDOT_CAMERAS_URL, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      return packFailure('redirect');
    }
    if (!resp.ok) {
      await discardBody(resp);
      return packFailure(`http-${resp.status}`);
    }
    // The layer ships Windows-1252 bytes with no charset (sources.js).
    const payload = JSON.parse(
      new TextDecoder('windows-1252').decode(
        await readResponseBytesCapped(resp, WSDOT_MAX_CATALOG_BYTES),
      ),
    );
    if (!Array.isArray(payload?.features)) return packFailure('bad-payload');
    const cameras = [];
    for (const feature of payload.features) {
      const source = wsdotLayerFeatureToSource(feature);
      if (source) cameras.push(source);
    }
    return cameras;
  } catch (error) {
    return packFailure(thrownReason(error));
  }
}

/**
 * The Washington pack's loader.
 *
 * @param {{budgets?:object, previous?:{count:number, ageMs:number, via:string|null}|null}} [options]
 *   The catalog's loader options; `previous` summarizes the list it holds.
 * @param {object} [env=process.env]
 * @returns {Promise<Array<object>>} Cameras nearest-first; with a key the
 *   non-enumerable `via` (`traveler-api` or `open-data`), `reservedCount`,
 *   and, when a feed failed, `warning` and `refreshMs`.
 */
export async function loadWsdotSources(options = {}, env = process.env) {
  const key = String(env?.WSDOT_API_KEY ?? '').trim();
  if (!key) return loadWsdotSourcesFromOpenData();

  let [api, layer] = await Promise.all([
    loadWsdotTravelerCameras(options, env),
    loadWsdotLayerCameras(),
  ]);
  // An answer with no cameras counts as a failed feed, so the held-list,
  // fallback and sooner-refresh rules below apply to it too.
  if (!api.loadError && api.length === 0) api = packFailure('empty');
  if (!layer.loadError && layer.length === 0) layer = packFailure('empty');
  const base = clampedSetting(
    env?.CCTV_WSDOT_MAX_SOURCES,
    DEFAULT_WSDOT_MAX_SOURCES,
    8,
    1200,
  );
  const keyedMax = clampedSetting(
    env?.CCTV_WSDOT_KEYED_MAX_SOURCES,
    DEFAULT_WSDOT_KEYED_MAX_SOURCES,
    8,
    4000,
  );

  if (api.loadError) {
    const previous = options?.previous;
    if (previous?.via === 'traveler-api' && previous.count > 0) return api;
    if (!layer.loadError && layer.length > 0) {
      const rows = prioritizeSources(layer, base, WSDOT_ANCHORS);
      setHidden(rows, 'via', 'open-data');
      setHidden(rows, 'warning', api.loadError);
      setHidden(rows, 'refreshMs', CCTV_SOURCE_CACHE_MS);
      console.log(
        '[CCTV] WSDOT Traveler API unavailable; using the public WSDOT feed',
      );
      return rows;
    }
    return api;
  }

  let merged;
  if (!layer.loadError) {
    const apiById = new Map(api.map((camera) => [camera.id, camera]));
    const layerIds = new Set(layer.map((camera) => camera.id));
    merged = [
      ...layer.map((camera) => apiById.get(camera.id) ?? camera),
      ...api.filter((camera) => !layerIds.has(camera.id)),
    ];
  } else {
    merged = api;
    console.log(
      `[CCTV] WSDOT public layer unavailable (${layer.loadError}); cameras only it lists are skipped until the next refresh`,
    );
  }
  const rows = prioritizeSources(
    merged,
    Math.max(base, keyedMax),
    WSDOT_ANCHORS,
  );
  setHidden(rows, 'reservedCount', Math.max(0, rows.length - base));
  setHidden(rows, 'via', 'traveler-api');
  if (layer.loadError) setHidden(rows, 'refreshMs', CCTV_SOURCE_CACHE_MS);
  console.log(
    `[CCTV] Loaded WSDOT camera sources: ${merged.length} published (using nearest ${rows.length}) via the Traveler Information API`,
  );
  return rows;
}
