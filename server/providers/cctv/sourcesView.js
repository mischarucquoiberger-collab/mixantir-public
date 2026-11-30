/**
 * The public view of the camera catalog for `GET /api/cctv/sources`.
 *
 * The camera array is the large part of the answer (thousands of rows) and
 * changes only when the catalog does, so it is serialized once per catalog
 * array and per Québec-video flag, and the small parts (trim notes, pack
 * status, catalog facts) are serialized per request around it. The catalog
 * version is a hash of that serialized array, so it stays the same across
 * refreshes that change no camera. Frame and media URLs never leave the
 * server: they are not part of the projection.
 */
import { createHash } from 'node:crypto';
import { normalizeFeedType } from './normalize.js';
import { quebec511VideoUrl } from './quebec.js';

/**
 * The 30-field public projection of one catalog source (`url` and
 * `snapshotUrl` withheld; `hasStill` says only whether a still is listed).
 *
 * @param {object} source - A normalized catalog source.
 * @param {boolean} quebecVideo - Whether Québec browser video is opted in.
 */
export function projectCctvSource(source, quebecVideo) {
  return {
    id: source.id,
    pack: source.pack,
    name: source.name,
    city: source.city,
    cityId: source.cityId,
    provider: source.provider,
    lat: source.lat,
    lon: source.lon,
    frameRefreshMs: source.frameRefreshMs,
    headingDeg: source.headingDeg,
    headingConfidence: source.headingConfidence || '',
    pitchDeg: source.pitchDeg,
    fovDeg: source.fovDeg,
    rangeM: source.rangeM,
    mountHeightM: source.mountHeightM,
    groundElevationM: source.groundElevationM,
    feedType: normalizeFeedType(source.feedType),
    hasStill: Boolean(source.snapshotUrl),
    sourceKind: source.sourceKind || (source.url ? 'configured' : 'fallback'),
    sourceUrl: source.sourceUrl || '',
    browserMediaUrl:
      quebecVideo && source.sourceKind === 'quebec-511-browser'
        ? quebec511VideoUrl(source.id)
        : '',
    accuracyM: source.accuracyM,
    positionSource: source.positionSource || '',
    poseSource: source.poseSource,
    model: source.model || '',
    manufacturer: source.manufacturer || '',
    license: source.license,
    credit: source.credit || '',
    code: source.code || '',
    groundHeights: source.groundHeights || null,
  };
}

/**
 * @param {object} [options]
 * @param {(value: unknown) => string} [options.stringify=JSON.stringify] - Test seam.
 * @returns {{
 *   body: (parts: {sources: Array<object>, quebecVideo: boolean, trimmedPacks: Array<object>, packs: Array<object>, catalog: object}) => string,
 *   version: (sources: Array<object>, quebecVideo: boolean) => string,
 * }}
 */
export function createSourcesView({ stringify = JSON.stringify } = {}) {
  /** sources array -> { true?: {json, version}, false?: {json, version} } */
  const serialized = new WeakMap();

  function cameras(sources, quebecVideo) {
    const flag = Boolean(quebecVideo);
    let slots = serialized.get(sources);
    if (!slots) {
      slots = {};
      serialized.set(sources, slots);
    }
    if (!slots[flag]) {
      const json = stringify(
        sources.map((source) => projectCctvSource(source, flag)),
      );
      slots[flag] = {
        json,
        version: createHash('sha256').update(json).digest('hex').slice(0, 16),
      };
    }
    return slots[flag];
  }

  /** sources array -> { [flag]: { key, json, version, count } }: the live set. */
  const liveSerialized = new WeakMap();

  /**
   * The rows of `ids` (in catalog order), serialized once per catalog array,
   * Québec flag and live set: the same live set answers from the cache, a
   * changed one is serialized again (only its rows, never the whole array).
   */
  function liveCameras(sources, quebecVideo, ids) {
    const flag = Boolean(quebecVideo);
    const key = ids.join('\n');
    let slots = liveSerialized.get(sources);
    if (!slots) {
      slots = {};
      liveSerialized.set(sources, slots);
    }
    if (slots[flag]?.key !== key) {
      const wanted = new Set(ids);
      const rows = sources.filter((source) => wanted.has(source.id));
      const json = stringify(
        rows.map((source) => projectCctvSource(source, flag)),
      );
      slots[flag] = {
        key,
        json,
        count: rows.length,
        version: createHash('sha256')
          .update('live\n' + json)
          .digest('hex')
          .slice(0, 16),
      };
    }
    return slots[flag];
  }

  return {
    /**
     * `/sources?live=1`: the shape of `body`, only the rows of `liveIds`,
     * `catalog.count` and `catalog.version` of the served set, plus `live`.
     */
    liveBody({
      sources,
      quebecVideo,
      liveIds,
      trimmedPacks,
      packs,
      catalog,
      live,
    }) {
      const served = liveCameras(sources, quebecVideo, liveIds);
      return (
        '{"trimmedPacks":' +
        stringify(trimmedPacks) +
        ',"sources":' +
        served.json +
        ',"packs":' +
        stringify(packs) +
        ',"catalog":' +
        stringify({
          ...catalog,
          version: served.version,
          count: served.count,
        }) +
        ',"live":' +
        stringify(live) +
        '}'
      );
    },
    body({ sources, quebecVideo, trimmedPacks, packs, catalog }) {
      return (
        '{"trimmedPacks":' +
        stringify(trimmedPacks) +
        ',"sources":' +
        cameras(sources, quebecVideo).json +
        ',"packs":' +
        stringify(packs) +
        ',"catalog":' +
        stringify(catalog) +
        '}'
      );
    },
    version(sources, quebecVideo) {
      return cameras(sources, quebecVideo).version;
    },
  };
}
