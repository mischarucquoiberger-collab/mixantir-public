import { CAMERA_SEEDS, CATALOG_RETRY_DELAY_MS } from './policy.js';
import {
  lookupModelSpec,
  horizontalFovRangeDeg,
  fixedHorizontalFovDeg,
} from './modelSpecs.js';

const PACK_NOTE_KEY_ENV = /^[A-Z][A-Z0-9_]{2,63}$/;
const PACK_NOTE_PACK = /^[a-z0-9-]{1,40}$/;
const PACK_NOTE_REJECTED_ERROR = /^http-(400|401|403)$/;
const PACK_NOTES_MAX = 16;

/**
 * The panel note for a camera list that could not be read twice in a row:
 * the built-in sample cameras are shown instead (D17).
 */
export const CAMERA_LIST_NOTE = Object.freeze({
  pack: 'camera-list',
  title: '',
  kind: 'list-unavailable',
  keyEnv: '',
});

/**
 * The same note in LIVE ONLY mode: no sample camera is shown there (SPEC
 * 22.4), so the note says only that the list could not be read.
 */
export const CAMERA_LIST_NOTE_LIVE = Object.freeze({
  ...CAMERA_LIST_NOTE,
  live: true,
});

/**
 * The panel note for a live list the server read with no camera on air:
 * NO LIVE CAMERA ON AIR, and how to see the snapshot cameras (SPEC 22.4).
 */
export const NO_LIVE_CAMERA_NOTE = Object.freeze({
  pack: 'camera-list',
  title: '',
  kind: 'no-live',
  keyEnv: '',
});

/**
 * The server's `live` summary of a live list (SPEC 22.3), as whole counts and
 * booleans, or null when the answer carries none.
 * @param {unknown} live
 */
export function liveSummaryFrom(live) {
  if (!live || typeof live !== 'object') return null;
  const count = (value) =>
    Number.isFinite(Number(value)) && Number(value) >= 0
      ? Math.floor(Number(value))
      : 0;
  return Object.freeze({
    enabled: live.enabled !== false,
    complete: live.complete !== false,
    // SPEC 22.12: the census's fast pass is through. An older server sends
    // no `ready`: then its `complete` stands in.
    ready:
      live.ready === undefined ? live.complete !== false : live.ready !== false,
    total: count(live.total),
    on: count(live.on),
    off: count(live.off),
    unknown: count(live.unknown),
  });
}

/** A kept answer older than this is not used (SPEC 22.12). */
export const PREFETCH_MAX_AGE_MS = 60000;

/**
 * A kept list answer (`_prefetchedCatalog`), when it was made with this
 * LIVE ONLY choice and is at most PREFETCH_MAX_AGE_MS old (one without a
 * time was made just now, by the layer's own watch); otherwise null.
 */
export function usablePrefetch(prefetched, liveOnly, now = Date.now()) {
  if (!prefetched || prefetched.liveOnly !== liveOnly) return null;
  if (!Array.isArray(prefetched.data?.sources)) return null;
  if (
    Number.isFinite(prefetched.at) &&
    now - prefetched.at > PREFETCH_MAX_AGE_MS
  )
    return null;
  return prefetched;
}

/**
 * Waits `promise`, or rejects with the signal's reason as soon as it aborts.
 * @param {Promise<unknown>} promise
 * @param {AbortSignal|undefined} signal
 */
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Waits `ms`, or rejects with the signal's reason as soon as it aborts.
 * @param {number} ms
 * @param {AbortSignal|undefined} signal
 * @returns {Promise<void>}
 */
function pauseUnlessAborted(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * The camera packs whose key is not set or was refused by the provider, from
 * the `packs` rows of `/api/cctv/sources`. Pure. Only variable names are kept,
 * never a value. `keyRejected` is believed when the server sends it; a server
 * that predates the field is read by its error (HTTP 400, 401 or 403 with a
 * key set). An optional key that is simply not set needs no note.
 * @param {unknown} packs
 * @returns {ReadonlyArray<{pack: string, title: string,
 *   kind: 'key-missing'|'key-rejected', keyEnv: string}>}
 */
export function packNotesFrom(packs) {
  const notes = [];
  if (Array.isArray(packs)) {
    for (const row of packs) {
      if (notes.length >= PACK_NOTES_MAX) break;
      if (!row || typeof row !== 'object') continue;
      const { pack, keyEnv } = row;
      if (typeof keyEnv !== 'string' || !PACK_NOTE_KEY_ENV.test(keyEnv))
        continue;
      if (typeof pack !== 'string' || !PACK_NOTE_PACK.test(pack)) continue;
      const rejected =
        typeof row.keyRejected === 'boolean'
          ? row.keyRejected
          : row.state === 'error' &&
            row.keySet === true &&
            PACK_NOTE_REJECTED_ERROR.test(String(row.lastError ?? ''));
      const kind = rejected
        ? 'key-rejected'
        : row.state === 'key-missing'
          ? 'key-missing'
          : '';
      if (!kind) continue;
      notes.push(
        Object.freeze({
          pack,
          title: String(row.title || row.pack)
            .trim()
            .slice(0, 40),
          kind,
          keyEnv,
        }),
      );
    }
  }
  return Object.freeze(notes);
}

/**
 * Applies datasheet enrichment to a camera in place: when it names a known
 * hardware `model` (and, when published, a matching `manufacturer`), the spec
 * record is attached for the HUD and the datasheet's horizontal FOV range
 * rides along as `specFovMinDeg`/`specFovMaxDeg`. Only fixed-lens hardware
 * fills the FOV, and only when none was given: an explicit source/seed
 * `fovDeg` or a curated pose is never overwritten. A PTZ/varifocal range says
 * what the lens CAN do, not where it is zoomed now.
 * Unknown models — the common case — change nothing.
 * @param {Object} camera - Camera being built (mutated).
 * @param {{model?:string, manufacturer?:string, explicitFov?:boolean}} hardware
 *   - Hardware model/manufacturer from a source or seed, and whether that
 *   source or seed stated its own `fovDeg`.
 * @param {(v:number,min:number,max:number)=>number} clamp - Pose clamp helper.
 */
function applyModelEnrichment(camera, hardware, clamp) {
  const { model, manufacturer, explicitFov } = hardware;
  const spec = model ? lookupModelSpec(model, manufacturer) : null;
  if (!spec) return;
  const range = horizontalFovRangeDeg(spec);
  if (range) {
    camera.specFovMinDeg = range.minDeg;
    camera.specFovMaxDeg = range.maxDeg;
  }
  const fixedFov = fixedHorizontalFovDeg(spec);
  if (fixedFov && !explicitFov && camera.poseSource !== 'curated') {
    camera.fovDeg = clamp(fixedFov, 20, 125);
    camera.fovSource = 'datasheet';
  }
  camera.spec = spec;
}

export function createCatalog({ state: layerState, services, parts, source }) {
  const { CITY_POIS } = services.locations;

  /**
   * Builds the initial camera catalog from CAMERA_SEEDS definitions.
   * Each seed is resolved against its city's POI coordinates, offset, and
   * passed through ensureCameraPose to populate derived fields.
   * @returns {Object[]} Array of fully-initialized camera objects.
   */

  function seedCatalog() {
    const catalog = [];
    for (const seed of CAMERA_SEEDS) {
      const city = CITY_POIS[seed.cityId];
      const poi = city?.pois?.[seed.poiIndex];
      if (!city || !poi) continue;
      const { latOffset, lonOffset } = parts.model.offsetDegrees(
        poi.lat,
        seed.offsetNorthM || 0,
        seed.offsetEastM || 0,
      );
      const camera = {
        id: seed.id,
        name: seed.label,
        cityId: seed.cityId,
        city: city.name,
        provider: 'OSM Camera Grid',
        sourceKind: 'seed',
        feedType: 'image',
        feedConfigured: false,
        headingConfidence: 'medium',
        lat: poi.lat + latOffset,
        lon: poi.lon + lonOffset,
        headingDeg: parts.model.normalizeHeading(
          seed.headingDeg ?? poi.heading ?? 0,
        ),
        fovDeg: parts.model.clamp(seed.fovDeg ?? 70, 20, 120),
        rangeM: parts.model.clamp(seed.rangeM ?? 700, 260, 1800),
        mountHeightM: parts.model.clamp(seed.elevationM ?? 22, 8, 80),
        groundElevationM: Number(city.groundElevation) || 0,
        absoluteHeightM:
          (Number(city.groundElevation) || 0) +
          parts.model.clamp(seed.elevationM ?? 22, 8, 80),
        pitchDeg: parts.model.clamp(seed.pitchDeg ?? -17, -40, -4),
      };
      applyModelEnrichment(
        camera,
        { model: seed.model, explicitFov: seed.fovDeg != null },
        parts.model.clamp,
      );
      parts.model.ensureCameraPose(camera);
      catalog.push(camera);
    }
    return catalog;
  }

  /**
   * Looks up a city ID from CITY_POIS by exact or partial name match.
   * @param {string} cityName
   * @returns {string|null} Matching city ID or null.
   */

  function cityIdByName(cityName) {
    const probe = String(cityName || '')
      .trim()
      .toLowerCase();
    if (!probe) return null;
    for (const [cityId, city] of Object.entries(CITY_POIS)) {
      if (city.name.toLowerCase() === probe) return cityId;
    }
    for (const [cityId, city] of Object.entries(CITY_POIS)) {
      if (
        city.name.toLowerCase().includes(probe) ||
        probe.includes(city.name.toLowerCase())
      )
        return cityId;
    }
    return null;
  }

  /**
   * Fetches configured camera sources from the backend. A read that fails is
   * asked for once more after CATALOG_RETRY_DELAY_MS (the server's catalog
   * load is single-flight and its provider calls are budgeted); when that fails
   * too, the panel is told through the `list-unavailable` note and the caller
   * falls back to the sample cameras. An abort is thrown on, also while
   * waiting.
   * @returns {Promise<Object[]>} Array of raw source objects, or empty on failure.
   */

  /**
   * Waits for a warm ask still in flight (SPEC 22.12). Its answer is taken
   * when it is a list; when it failed or was given up, this read asks
   * itself. Aborting `signal` throws on.
   */
  async function adoptFlight(flight, signal) {
    try {
      const data = await abortable(flight.promise, signal);
      if (Array.isArray(data?.sources)) return data;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    return source.getCatalog({ signal, liveOnly: flight.liveOnly });
  }

  async function readCameraSources(liveOnly, signal) {
    const prefetched = usablePrefetch(layerState._prefetchedCatalog, liveOnly);
    layerState._prefetchedCatalog = null;
    // SPEC 22.12: the warm ask still in flight is waited for, not repeated.
    const flight =
      !prefetched && layerState._prefetchInFlight?.liveOnly === liveOnly
        ? layerState._prefetchInFlight
        : null;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const data =
          attempt === 1 && prefetched
            ? prefetched.data
            : attempt === 1 && flight
              ? await adoptFlight(flight, signal)
              : await source.getCatalog({ signal, liveOnly });
        signal?.throwIfAborted();
        layerState._listAnsweredAt =
          attempt === 1 && prefetched && Number.isFinite(prefetched.at)
            ? prefetched.at
            : Date.now();
        const sources = Array.isArray(data?.sources) ? data.sources : [];
        const notes = packNotesFrom(data?.packs);
        const live = liveOnly ? liveSummaryFrom(data?.live) : null;
        layerState._liveCensus = live;
        layerState._liveListReadFailed = false;
        // An empty live list is an answer, not a failure: no sample camera.
        // It says NO LIVE CAMERA ON AIR only once the server has checked
        // (SPEC 22.14); until then the panel says it is checking.
        layerState._packNotes =
          liveOnly && !sources.length && live?.ready !== false
            ? Object.freeze([NO_LIVE_CAMERA_NOTE, ...notes])
            : notes;
        return sources;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        if (attempt >= 2) {
          layerState._liveCensus = null;
          // A live list that could not be read is asked again soon, like a
          // not-ready answer (lifecycle.js, SPEC 22.12).
          layerState._liveListReadFailed = liveOnly;
          layerState._packNotes = Object.freeze([
            liveOnly ? CAMERA_LIST_NOTE_LIVE : CAMERA_LIST_NOTE,
          ]);
          return [];
        }
      }
      await pauseUnlessAborted(CATALOG_RETRY_DELAY_MS, signal);
    }
  }

  /**
   * Reads the camera list for the current LIVE ONLY choice. A change of the
   * choice while the read is in flight cancels it and asks again, so the
   * list read always matches the last choice (`_loadedLiveOnly`). Aborting
   * the layer's source signal (destroy, re-init) throws on. The panel's
   * `catalogLoading` belongs to init (lifecycle.js), which holds it from
   * before this read until the records are in place (SPEC 22.8).
   */
  async function loadCameraSources() {
    const signal = layerState._sourceAbort?.signal;
    for (;;) {
      signal?.throwIfAborted();
      const liveOnly = layerState._liveOnly === true;
      const request = new AbortController();
      const forward = () => request.abort(signal.reason);
      signal?.addEventListener('abort', forward, { once: true });
      layerState._catalogRequest = {
        liveOnly,
        abort: () => request.abort(),
      };
      try {
        const sources = await readCameraSources(liveOnly, request.signal);
        if (liveOnly === (layerState._liveOnly === true)) {
          layerState._loadedLiveOnly = liveOnly;
          return sources;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        if (!request.signal.aborted) throw error;
        // The choice changed while asking: ask again with the new one.
      } finally {
        signal?.removeEventListener('abort', forward);
        layerState._catalogRequest = null;
      }
    }
  }

  /**
   * Merges raw backend sources with seed data to produce the final camera catalog.
   * Seeds provide fallback values for heading, FOV, range, etc. when not specified
   * by the source. Each camera is passed through ensureCameraPose.
   * @param {Object[]} rawSources - Raw source objects from the backend.
   * @returns {Object[]} Array of fully-initialized camera objects.
   */

  function buildCatalogFromSources(rawSources) {
    const sources = Array.isArray(rawSources) ? rawSources : [];
    if (!sources.length) return [];

    const seeded = seedCatalog();
    const seedById = new Map(seeded.map((camera) => [camera.id, camera]));

    const catalog = [];
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      const id = String(source.id || '').trim();
      if (!id) continue;
      const seed = seedById.get(id);
      const cityId =
        String(source.cityId || '').trim() ||
        cityIdByName(source.city) ||
        seed?.cityId ||
        '';
      const city = cityId && CITY_POIS[cityId] ? CITY_POIS[cityId] : null;

      const lat = parts.model.safeNumber(source.lat, seed?.lat ?? NaN);
      const lon = parts.model.safeNumber(source.lon, seed?.lon ?? NaN);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const sourceHeading = parts.model.safeNumber(source.headingDeg, NaN);
      const headingDeg = parts.model.normalizeHeading(
        Number.isFinite(sourceHeading)
          ? sourceHeading
          : (seed?.headingDeg ?? parts.model.headingFromId(id)),
      );
      const fovDeg = parts.model.clamp(
        parts.model.safeNumber(source.fovDeg, seed?.fovDeg ?? 74),
        20,
        125,
      );
      // Same floor as the pose model (model.js): the packs' 145/210 m ranges
      // are intentional, and inflating them to 220 m pushed the monitor
      // plane's far edge into higher ground (owner field test 2026-09-13).
      const rangeM = parts.model.clamp(
        parts.model.safeNumber(source.rangeM, seed?.rangeM ?? 700),
        120,
        2200,
      );
      const mountHeightM = parts.model.clamp(
        parts.model.safeNumber(source.mountHeightM, seed?.mountHeightM ?? 24),
        6,
        120,
      );
      const pitchDeg = parts.model.clamp(
        parts.model.safeNumber(source.pitchDeg, seed?.pitchDeg ?? -17),
        -55,
        -2,
      );
      const groundElevationM = parts.model.safeNumber(
        source.groundElevationM,
        city?.groundElevation ?? seed?.groundElevationM ?? 0,
      );
      const feedType = parts.model.normalizeFeedType(
        source.feedType || source.type || 'image',
      );
      const headingConfidence = String(
        source.headingConfidence || (seed ? 'high' : 'low'),
      ).toLowerCase();
      // CAL badge input (design §3b passthrough): hand-authored file/env source
      // entries may carry poseSource:'curated'. Austin Open Data rows never set
      // this — they stay RAW PRIOR until a human manually calibrates them.
      const poseSource =
        source.poseSource === 'curated' ? 'curated' : seed?.poseSource || null;

      const camera = {
        id,
        name: String(source.name || seed?.name || id),
        cityId,
        city: String(source.city || city?.name || seed?.city || 'Global'),
        provider: String(
          source.provider || seed?.provider || 'Configured CCTV Source',
        ),
        sourceKind: String(
          source.sourceKind ||
            source.kind ||
            (source.url ? 'configured' : 'seed'),
        ).toLowerCase(),
        feedType,
        feedConfigured: typeof source.url === 'string' && !!source.url.trim(),
        lat,
        lon,
        headingDeg,
        headingConfidence,
        fovDeg,
        rangeM,
        mountHeightM,
        groundElevationM,
        absoluteHeightM: groundElevationM + mountHeightM,
        pitchDeg,
        frameRefreshMs: parts.model.safeNumber(source.frameRefreshMs, NaN),
        license: String(source.license || source.licenseNote || ''),
        credit: String(source.credit || ''),
        code: String(source.code || ''),
        sourceUrl: String(source.sourceUrl || ''),
        browserMediaUrl: String(source.browserMediaUrl || ''),
        // A video camera that also lists a still: the wall shows it by that.
        hasStill: source.hasStill === true,
        accuracyM: parts.model.safeNumber(source.accuracyM, NaN),
        positionSource: String(source.positionSource || ''),
        // Shipped precompute (see server/providers/cctv/groundHeights.js).
        groundHeights:
          source.groundHeights && typeof source.groundHeights === 'object'
            ? source.groundHeights
            : null,
        poseSource,
        model: String(source.model || ''),
        manufacturer: String(source.manufacturer || ''),
      };
      applyModelEnrichment(
        camera,
        {
          model: source.model || seed?.model,
          manufacturer: source.model ? source.manufacturer : '',
          explicitFov:
            (source.fovDeg != null && Number.isFinite(Number(source.fovDeg))) ||
            CAMERA_SEEDS.some(
              (entry) => entry.id === id && entry.fovDeg != null,
            ),
        },
        parts.model.clamp,
      );
      parts.model.ensureCameraPose(camera);
      catalog.push(camera);
    }

    return catalog;
  }
  return {
    seedCatalog,
    cityIdByName,
    loadCameraSources,
    readCameraSources,
    buildCatalogFromSources,
  };
}
