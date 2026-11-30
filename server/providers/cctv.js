import { createCctvCatalog } from './cctv/catalog.js';
import { quebecBrowserVideoEnabled } from './cctv/quebec.js';
import { normalizeFeedType, isVideoFeedType } from './cctv/normalize.js';
import {
  buildSyntheticCctvSvg,
  cctvLiveMediaType,
  proxyMediaResponse,
  fetchCctvImageFromUpstream,
  fetchTxdotSnapshot,
  fetchCctvMediaUpstream,
  watchDownstreamClose,
} from './cctv/media.js';
import {
  CCTV_FLOORED_FRAME_PACKS,
  CCTV_FRAME_FETCH_TIMEOUT_MS,
  CCTV_KEYED_SLOTS_CEILING,
  CCTV_MAX_SOURCES_CEILING,
  CCTV_OTTAWA_FLOOR_MARGIN_MS,
  CCTV_OTTAWA_SETTLE_MARGIN_MS,
  CCTV_RATE_BUDGETS,
  CCTV_SECRET_ENV_NAMES,
  CCTV_STREETVIEW_DAY_BUDGET,
  CCTV_STREETVIEW_MINUTE_BUDGET,
  CCTV_THROTTLED_STALE_REFRESHES,
} from './cctv/constants.js';
import { createRateBudgets } from './cctv/rateBudget.js';
import {
  createStreetViewFallback,
  streetViewBudgets,
  streetViewLimits,
} from './cctv/streetView.js';
import {
  createFrameBroker,
  createFrameFailureLog,
} from './cctv/frameBroker.js';
import { createSourcesView } from './cctv/sourcesView.js';
import { sanitizeCctvRangeHeader } from './cctv/range.js';
import { admitSameSiteKeyless } from './common/same-site.js';
import { PROXY_SIGNALS } from '../../src/localRequestGate.mjs';
import { createHlsPuller } from './cctv/stream.js';
import {
  createOnAirCensus,
  onAirCensusFromEnv,
  onAirWaitFromEnv,
} from './cctv/onAir.js';
import { isMlitRiverAdjustmentImage } from './cctv/worldCameras.js';
import { ottawaAuthorizedFrameUrl } from './cctv/ottawa.js';
import { googleServerApiKey } from './places/google-key.js';
export { CCTV_FRAME_FETCH_TIMEOUT_MS, fetchCctvImageFromUpstream };
/**
 * Vite plugin: CCTV camera proxy with source registry, frame/media serving,
 * fallback chain (upstream -> Street View -> synthetic SVG), and health tracking.
 *
 * Endpoints:
 *   GET /api/cctv/sources        — list all registered camera sources
 *   GET /api/cctv/status         — pack status, catalog facts, budgets (no camera rows)
 *   GET /api/cctv/health         — per-camera health/status report
 *   GET /api/cctv/stream/:id     — stream info (feedType, URLs) for a camera
 *   GET /api/cctv/media/:id      — proxy live video media from upstream
 *   GET /api/cctv/frame/:id      — single frame with fallback chain
 *
 * Nothing touches the disk unless `cacheDir` is given: it then holds the
 * saved camera lists, the request budgets and the Ottawa per-camera floor
 * (never a frame).
 *
 * Every frame answer says what it is: `X-CCTV-Frame-State` is `live`,
 * `stale` (an older picture of the camera) or `offline` (not a camera
 * picture), and `X-CCTV-Frame-Age-Ms` is set for the first two. A frame
 * request with `lastGood=1` (or from an image element) may get a held
 * picture for at most a minute; a plain request behaves as it always has.
 *
 * @param {object} [options]
 * @param {string} [options.sourceRoot=process.cwd()]
 * @param {string|null} [options.cacheDir=null] - Absolute directory, or null for memory only.
 * @param {Array<object>} [options.livePacks] - Test seam, passed to the catalog.
 * @param {number} [options.bootstrapPatienceMs] - Test seam, passed to the catalog.
 * @param {number} [options.framePatienceMs] - Test seam, passed to the frame broker.
 * @returns {import('vite').Plugin}
 */
/** At most this many multipart MJPEG relays run at once (Taiwan's cameras). */
const CCTV_MJPEG_RELAY_LIMIT = 4;
/** Each MJPEG relay ends after this long; the page connects again. */
const CCTV_MJPEG_RELAY_MAX_MS = 10 * 60_000;

export function cctvProxy({
  sourceRoot = process.cwd(),
  cacheDir = null,
  livePacks,
  bootstrapPatienceMs,
  framePatienceMs,
  mjpegRelayMaxMs = CCTV_MJPEG_RELAY_MAX_MS,
  mjpegRelayLimit = CCTV_MJPEG_RELAY_LIMIT,
  // Test seams of the on-air census (onAir.js): clock, timers, probe, waitMs.
  onAir: onAirOptions = {},
} = {}) {
  /** The responses of the MJPEG relays now running. */
  const mjpegRelays = new Set();
  /** Camera id -> MJPEG relays of it that delivered their first byte and still run. */
  const mjpegPlaying = new Map();
  /** The Street View caps, read once per server start (GEV_STREETVIEW_PER_MIN/DAY). */
  const streetViewCaps = streetViewLimits();
  const budgets = createRateBudgets({
    budgets: { ...CCTV_RATE_BUDGETS, ...streetViewBudgets(streetViewCaps) },
    dir: cacheDir,
  });
  const getCctvSources = createCctvCatalog({
    sourceRoot,
    cacheDir,
    budgets,
    ...(livePacks === undefined ? {} : { livePacks }),
    ...(bootstrapPatienceMs === undefined ? {} : { bootstrapPatienceMs }),
  });
  /** `/sources` body parts: the camera array is serialized once per catalog. */
  const sourcesView = createSourcesView();
  /** Camera id -> source, built once per catalog array instead of per request. */
  const sourceIndexes = new WeakMap();
  const sourceIndex = (sources) => {
    let index = sourceIndexes.get(sources);
    if (!index) {
      index = new Map(sources.map((source) => [source.id, source]));
      sourceIndexes.set(sources, index);
    }
    return index;
  };
  /** `catalog` of /sources and /status: always the facts of `sources`. */
  const catalogFacts = (sources, quebecVideo) => ({
    version: sourcesView.version(sources, quebecVideo),
    count: sources.length,
    ...getCctvSources.catalogInfo(sources),
  });
  /**
   * `source` (a row of the list `sources`) comes from a saved list too old
   * for its picture addresses (catalog.js picturesHeld: Estonia's or
   * Florida's after a break, until the new list is in). Its addresses are
   * never asked; it gets the waiting card.
   */
  const picturesHeld = (sources, source) =>
    Boolean(source) && getCctvSources.picturesHeld(sources).has(source.pack);
  /** Id index of the catalog most recently served; frame attempts of other ids are not recorded. */
  let servedIndex = null;
  /** Rate-limited information lines for failing camera frames. */
  const failureLog = createFrameFailureLog();
  /** Single-flight, last good frame and backoff for every still camera except World, Oregon and Ottawa. */
  const frames = createFrameBroker({
    onAttempt: (attempt) => noteAttempt(attempt),
    ...(framePatienceMs === undefined ? {} : { patienceMs: framePatienceMs }),
  });
  /** Frame requests of each kind since this instance started (`/status`). */
  let lastGoodRequests = 0;
  let plainRequests = 0;
  /**
   * @type {Map<string,{id:string,status:string,sourceKind:string,label:string,message:string,updatedAt:number,
   *   state?:string,staleReason?:string,frameAt?:number,failures?:number,lastOkAt?:number,nextRetryAt?:number,latencyMs?:number,
   *   pictureAt?:number,pictureAgeSource?:string,periodMs?:number}>}
   */
  const health = new Map();
  /** Cap on health map entries to prevent unbounded growth. Sized to the
   * largest catalog the proxy can serve (the CCTV_MAX_SOURCES ceiling plus
   * the keyed packs' own slots) so health/status observability is never
   * evicted for a served camera. */
  const HEALTH_MAX_ENTRIES =
    CCTV_MAX_SOURCES_CEILING + CCTV_KEYED_SLOTS_CEILING;
  /**
   * The on-air census (SPEC 22.3): which video cameras of the served catalog
   * are on air now. It learns from the relay below and the MJPEG route, and
   * probes only Caltrans, only while /sources?live=1 or /onair was asked in
   * the last 5 minutes: two at a time, 1.5 s apart, at most 300 requests an
   * hour, paused while the host stops answering (SPEC 22.13).
   * CCTV_ONAIR_CENSUS=0: every video camera is live.
   */
  const { waitMs: onAirWaitOption, ...censusOptions } = onAirOptions;
  const onAirWaitMs =
    onAirWaitOption ?? onAirWaitFromEnv(process.env.CCTV_ONAIR_WAIT_MS);
  const census = createOnAirCensus({
    enabled: onAirCensusFromEnv(process.env.CCTV_ONAIR_CENSUS),
    dir: cacheDir,
    unavailable: (cameraId) => puller.unavailable(cameraId),
    ...censusOptions,
  });
  /**
   * The relay obeys the operator's pause (SPEC 22.14): a camera of a pack the
   * census's breaker holds is refused without a request, and every relay
   * request counts toward that breaker (a host failure) or closes it (an
   * answer, a delivered segment). A census switched off, or one without
   * these two methods: no gate, and the relay behaves as before.
   */
  const hlsGate =
    census.enabled &&
    typeof census.packPaused === 'function' &&
    typeof census.noteHostAnswer === 'function'
      ? {
          paused: (pack) => census.packPaused(pack),
          note: (pack, result) => census.noteHostAnswer(pack, result),
        }
      : null;
  /** Live HLS strategies (see ./cctv/stream.js). Shared across dev and preview. */
  const puller = createHlsPuller({
    onVerdict: (cameraId, verdict, detail) =>
      census.noteRelay(cameraId, verdict, detail),
    gate: hlsGate,
  });
  /**
   * Bounded transient image reuse keeps cadence-limited providers (World
   * stills, Ottawa's once-a-minute API) inside their refresh floor. The byte
   * cap is the real bound; the entry cap only limits map overhead.
   */
  const WORLD_FRAME_CACHE_MAX_ENTRIES = 1024;
  /** Retry a failed fetch sooner than a full refresh window, never under a minute. */
  const THROTTLED_FRAME_FAILURE_BACKOFF_MS = 60 * 1000;
  const WORLD_FRAME_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
  const WORLD_FRAME_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  const worldFrameCache = new Map();
  const worldFrameInflight = new Map();
  const worldFrameNextAllowedAt = new Map();
  /** Consecutive failed throttled fetches per camera; 0 after a success. */
  const throttledFailures = new Map();
  let worldFrameCacheBytes = 0;

  function getWorldFrameCache(cameraId) {
    const entry = worldFrameCache.get(cameraId);
    if (!entry) return null;
    worldFrameCache.delete(cameraId);
    worldFrameCache.set(cameraId, entry);
    return entry;
  }

  function storeWorldFrame(cameraId, image) {
    if (
      !Buffer.isBuffer(image?.body) ||
      image.body.length > WORLD_FRAME_CACHE_MAX_ENTRY_BYTES
    )
      return;
    const previous = worldFrameCache.get(cameraId);
    if (previous) worldFrameCacheBytes -= previous.body.length;
    const entry = {
      body: image.body,
      contentType: image.contentType,
      fetchedAt: Date.now(),
    };
    worldFrameCache.delete(cameraId);
    worldFrameCache.set(cameraId, entry);
    worldFrameCacheBytes += entry.body.length;
    while (
      worldFrameCache.size > WORLD_FRAME_CACHE_MAX_ENTRIES ||
      worldFrameCacheBytes > WORLD_FRAME_CACHE_MAX_BYTES
    ) {
      const oldestId = worldFrameCache.keys().next().value;
      const oldest = worldFrameCache.get(oldestId);
      worldFrameCache.delete(oldestId);
      worldFrameCacheBytes -= oldest.body.length;
    }
  }

  function setNextAllowedAt(cameraId, at) {
    worldFrameNextAllowedAt.delete(cameraId);
    worldFrameNextAllowedAt.set(cameraId, at);
    while (worldFrameNextAllowedAt.size > 4096) {
      worldFrameNextAllowedAt.delete(
        worldFrameNextAllowedAt.keys().next().value,
      );
    }
  }

  function setThrottledFailures(cameraId, count) {
    throttledFailures.delete(cameraId);
    throttledFailures.set(cameraId, count);
    while (throttledFailures.size > 4096) {
      throttledFailures.delete(throttledFailures.keys().next().value);
    }
  }

  /**
   * Record one finished upstream frame attempt (broker or throttled path) in
   * the camera's health row, without changing its state, and log failures.
   * Only cameras of the catalog most recently served are recorded.
   */
  function noteAttempt({
    cameraId,
    ok,
    reason,
    status,
    failures,
    lastOkAt,
    nextRetryAt,
    latencyMs,
  } = {}) {
    try {
      const source = servedIndex?.get(cameraId);
      if (!source) return;
      // A camera's first attempt writes a complete row, readable while the
      // request is still busy (a Street View fallback can take seconds); the
      // response branch then writes the row it answers with.
      const first = health.has(cameraId)
        ? {}
        : ok
          ? {
              status: 'ok',
              sourceKind: 'snapshot',
              label: source.provider || 'Configured source',
              message: 'Upstream snapshot active',
            }
          : {
              status: 'degraded',
              sourceKind: 'synthetic',
              label: source.provider || 'Synthetic fallback',
              message: 'Upstream unavailable',
            };
      setHealth(cameraId, {
        ...first,
        failures,
        lastOkAt,
        nextRetryAt,
        latencyMs,
      });
      if (!ok)
        failureLog.note({
          cameraId,
          pack: source.pack || 'unknown',
          reason,
          status,
          failures,
        });
    } catch {
      /* health bookkeeping never fails a frame */
    }
  }

  /**
   * Fetch a frame from a provider with a per-camera refresh floor. Inside the
   * floor the last frame is reused; with no frame to reuse the caller gets
   * `{ throttled: true }` and serves a placeholder, so a cadence-limited camera
   * never falls through to the key-bearing Street View fallback. A failed
   * fetch backs off for a minute (capped at the floor) instead of a full
   * window. After a failed refresh the previous frame is offered as `stale`
   * only while it is at most CCTV_THROTTLED_STALE_REFRESHES refresh periods
   * old. Every result that carries a cached frame carries its `fetchedAt`.
   *
   * With `persistFloor` (Ottawa with a cache directory) the per-camera floor
   * is also kept in the shared rate-state files, so a restart or a second
   * process never asks the provider again inside the floor.
   */
  async function fetchThrottledFrame(
    source,
    cameraId,
    frameUrl,
    { persistFloor = false } = {},
  ) {
    const cached = getWorldFrameCache(cameraId);
    const rawRefreshMs = Number(source?.frameRefreshMs);
    const refreshMs =
      Number.isFinite(rawRefreshMs) && rawRefreshMs > 0
        ? rawRefreshMs
        : 5 * 60 * 1000;
    const now = Date.now();
    if (cached && now - cached.fetchedAt < refreshMs) {
      return { ok: true, ...cached, cached: true };
    }

    const inflight = worldFrameInflight.get(cameraId);
    if (inflight) return inflight;
    const stale =
      cached &&
      now - cached.fetchedAt <= CCTV_THROTTLED_STALE_REFRESHES * refreshMs
        ? {
            ok: true,
            body: cached.body,
            contentType: cached.contentType,
            fetchedAt: cached.fetchedAt,
            stale: true,
          }
        : null;
    // Ottawa: inside the persisted floor's margin the held frame is still
    // the newest picture the provider's rule allows, so it stays live.
    if (
      persistFloor &&
      cached &&
      now - cached.fetchedAt < refreshMs + CCTV_OTTAWA_FLOOR_MARGIN_MS
    )
      return { ok: true, ...cached, cached: true };
    const nextAllowedAt = worldFrameNextAllowedAt.get(cameraId) || 0;
    if (now < nextAllowedAt) return stale || { ok: false, throttled: true };
    if (!frameUrl) return stale;
    setNextAllowedAt(cameraId, now + refreshMs);
    // The interval of the saved Ottawa floor once it is stamped for this
    // request (0 when it is not), and when the request to Ottawa settled.
    let stampedFloorMs = 0;
    let settledAt = null;
    let request;
    request = (async () => {
      if (persistFloor) {
        const floorMs = refreshMs + CCTV_OTTAWA_FLOOR_MARGIN_MS;
        let floor;
        try {
          floor = await budgets.touch('ottawa-frames', cameraId, floorMs);
        } catch {
          floor = { ok: false, reason: 'lock' };
        }
        if (!floor?.ok) {
          const retryAfterMs = Number(floor?.retryAfterMs);
          setNextAllowedAt(
            cameraId,
            Date.now() +
              (Number.isFinite(retryAfterMs) && retryAfterMs > 0
                ? retryAfterMs
                : THROTTLED_FRAME_FAILURE_BACKOFF_MS),
          );
          // Still the newest picture the provider's rule allows.
          if (cached && Date.now() - cached.fetchedAt < floorMs)
            return { ok: true, ...cached, cached: true };
          return stale || { ok: false, throttled: true };
        }
        stampedFloorMs = floorMs;
      }
      let outcome = null;
      const startedAt = Date.now();
      let image;
      try {
        image = await fetchCctvImageFromUpstream(frameUrl, {
          onOutcome: (reported) => {
            outcome = reported;
          },
        });
      } finally {
        // Taken first, so never after the held picture's fetchedAt below.
        if (stampedFloorMs > 0) settledAt = Date.now();
      }
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (image?.ok) {
        storeWorldFrame(cameraId, image);
        setThrottledFailures(cameraId, 0);
        noteAttempt({
          cameraId,
          ok: true,
          failures: 0,
          lastOkAt: Date.now(),
          nextRetryAt: 0,
          latencyMs,
        });
        return image;
      }
      const retryAt =
        Date.now() + Math.min(refreshMs, THROTTLED_FRAME_FAILURE_BACKOFF_MS);
      setNextAllowedAt(cameraId, retryAt);
      const failures = (throttledFailures.get(cameraId) || 0) + 1;
      setThrottledFailures(cameraId, failures);
      noteAttempt({
        cameraId,
        ok: false,
        reason: outcome?.reason || 'failed',
        status: outcome?.status,
        failures,
        nextRetryAt: retryAt,
        latencyMs,
      });
      return stale || image;
    })().finally(() => {
      if (worldFrameInflight.get(cameraId) === request)
        worldFrameInflight.delete(cameraId);
      // Ottawa: the saved floor was stamped before the request left, and a
      // slow request may have reached Ottawa late. Whatever the outcome, move
      // it (never earlier) to the refresh period plus the settle margin after
      // the request settled, so another process on the folder, or this one
      // when it does not hold the picture, waits that long. Called here,
      // after the picture is held and the in-flight entry is gone, so the
      // lock never delays fetchedAt. Not awaited: a free lock's few
      // milliseconds run before the answer goes out, a busy lock delays no
      // answer, and a refusal or error (even a budgets object without
      // extend) changes nothing.
      if (stampedFloorMs > 0 && settledAt !== null) {
        try {
          budgets
            .extend(
              'ottawa-frames',
              cameraId,
              settledAt + refreshMs + CCTV_OTTAWA_SETTLE_MARGIN_MS,
              stampedFloorMs,
            )
            .catch(() => {});
        } catch {
          // No floor moved; the answer goes out as it would have.
        }
      }
    });
    worldFrameInflight.set(cameraId, request);
    return request;
  }

  /**
   * Update the health entry for a camera, evicting the oldest entry if at
   * capacity. Only a camera of the catalog most recently served gets a new
   * row: a request for any other id is answered but adds nothing, so no
   * caller can fill the table with made-up ids. A row that exists is kept up
   * to date, also after its camera left the catalog (its card then says
   * offline). The six original fields keep their merge rule. `state` is the
   * patch's, or derived from a patch `status` (`ok` is live, anything else
   * offline), else kept; `frameAt`, `staleReason` and the picture facts
   * (`pictureAt`, `pictureAgeSource`, `periodMs`, contract C3) follow every
   * patch that has a status (so an answer that is not a held frame clears
   * them); the
   * attempt counters keep their previous value unless the patch defines one.
   */
  const setHealth = (cameraId, patch) => {
    if (!servedIndex?.has(cameraId) && !health.has(cameraId)) return;
    // While an MJPEG relay of the camera plays, the row says so: a still
    // fetched meanwhile (the page keeps its poster fresh) or a standby that
    // failed only updates the counters. Before 2026-11-30 the panel said
    // "Upstream snapshot active" under a moving Taiwan picture.
    if (!patch.relay && (mjpegPlaying.get(cameraId) ?? 0) > 0)
      patch = {
        failures: patch.failures,
        lastOkAt: patch.lastOkAt,
        nextRetryAt: patch.nextRetryAt,
        latencyMs: patch.latencyMs,
      };
    // Evict oldest entries if the health map grows beyond the cap
    if (!health.has(cameraId) && health.size >= HEALTH_MAX_ENTRIES) {
      const oldest = health.keys().next().value;
      health.delete(oldest);
    }
    const prev = health.get(cameraId) || {};
    const pick = (name) =>
      patch[name] !== undefined ? patch[name] : prev[name];
    health.set(cameraId, {
      id: cameraId,
      status: patch.status || prev.status || 'unknown',
      sourceKind: patch.sourceKind || prev.sourceKind || 'unknown',
      label: patch.label || prev.label || '',
      message: patch.message || prev.message || '',
      updatedAt: Date.now(),
      state:
        patch.state ||
        (patch.status
          ? patch.status === 'ok'
            ? 'live'
            : 'offline'
          : prev.state),
      frameAt: patch.status ? patch.frameAt : prev.frameAt,
      staleReason: patch.status ? patch.staleReason : prev.staleReason,
      pictureAt: patch.status ? patch.pictureAt : prev.pictureAt,
      pictureAgeSource: patch.status
        ? patch.pictureAgeSource
        : prev.pictureAgeSource,
      periodMs: patch.status ? patch.periodMs : prev.periodMs,
      failures: pick('failures'),
      lastOkAt: pick('lastOkAt'),
      nextRetryAt: pick('nextRetryAt'),
      latencyMs: pick('latencyMs'),
    });
  };

  /**
   * Snapshot all camera health entries as an array: the six original fields
   * first, then the optional frame fields that are known.
   */
  const listHealth = (now = Date.now()) =>
    Array.from(health.values(), (entry) => {
      const row = {
        id: entry.id,
        status: entry.status,
        sourceKind: entry.sourceKind,
        label: entry.label,
        message: entry.message,
        updatedAt: entry.updatedAt,
      };
      if (entry.state !== undefined) row.state = entry.state;
      if (entry.state === 'stale' && entry.staleReason)
        row.staleReason = entry.staleReason;
      if (entry.failures !== undefined) row.failures = entry.failures;
      if (entry.lastOkAt !== undefined) row.lastOkAt = entry.lastOkAt;
      if (entry.latencyMs !== undefined) row.latencyMs = entry.latencyMs;
      if (entry.nextRetryAt > now) row.nextRetryAt = entry.nextRetryAt;
      if (
        entry.frameAt !== undefined &&
        (entry.state === 'live' || entry.state === 'stale')
      )
        row.frameAgeMs = Math.max(0, now - entry.frameAt);
      if (entry.state === 'live' || entry.state === 'stale') {
        if (entry.pictureAt !== undefined)
          row.pictureAgeMs = Math.max(0, now - entry.pictureAt);
        if (entry.pictureAgeSource !== undefined)
          row.pictureAgeSource = entry.pictureAgeSource;
        if (entry.periodMs !== undefined) row.periodMs = entry.periodMs;
      }
      return row;
    });

  /** Build a JSON payload describing stream info (feedType, URLs) for a camera. */
  const buildStreamPayload = (source, cameraId) => {
    const feedType = normalizeFeedType(source?.feedType || 'image');
    return {
      id: cameraId,
      feedType,
      mediaUrl: isVideoFeedType(feedType)
        ? `/api/cctv/media/${encodeURIComponent(cameraId)}`
        : null,
      frameUrl: `/api/cctv/frame/${encodeURIComponent(cameraId)}`,
      provider: source?.provider || '',
      sourceKind:
        source?.sourceKind || (source?.url ? 'configured' : 'fallback'),
    };
  };

  /**
   * Google Street View stand-in (./cctv/streetView.js). Server-side call,
   * never reaches the browser — prefers GOOGLE_MAPS_SERVER_API_KEY (#33: a
   * key scoped to Street View Static/Places, restricted by server IP rather
   * than HTTP referrer) and falls back to the browser-exposed
   * GOOGLE_MAPS_API_KEY for setups that haven't split the two yet. Google
   * bills every request, so the stand-in has an off switch
   * (CCTV_STREETVIEW_FALLBACK), reuses a picture for its hold time, asks
   * about a camera at most once in ten minutes otherwise, and keeps to the
   * two Street View budgets; when it does not ask, the answer is null, as
   * without a key.
   */
  const streetView = createStreetViewFallback({
    budgets,
    limits: streetViewCaps,
    apiKey: googleServerApiKey,
  });
  const streetViewFallback = (request) => streetView.request(request);
  /** The Street View budgets are listed in /status while the stand-in may ask Google. */
  const STREETVIEW_BUDGET_NAMES = [
    CCTV_STREETVIEW_MINUTE_BUDGET,
    CCTV_STREETVIEW_DAY_BUDGET,
  ];
  const listedBudgets = (rows) =>
    streetView.active()
      ? rows
      : rows.filter((row) => !STREETVIEW_BUDGET_NAMES.includes(row.name));

  /** `text` without the value of any configured camera or Google key (8 characters or more). */
  const withoutSecretValues = (text) => {
    let out = String(text ?? '');
    for (const name of CCTV_SECRET_ENV_NAMES) {
      const value = String(process.env[name] ?? '').trim();
      if (value.length >= 8) out = out.split(value).join(' ');
    }
    return out;
  };

  /**
   * The outer catch of a frame request: the offline card instead of a 500, so
   * a picture element never shows a broken image. One rate-limited
   * information line names the error type and its reason: the message
   * without any key value, URL or name=value pair, at most 120 characters
   * (frameBroker.js logSafeMessage).
   */
  const answerFrameError = (req, res, error) => {
    let cameraId = 'camera';
    try {
      const raw = String(req.url || '')
        .split('?')[0]
        .slice('/frame/'.length)
        .trim();
      cameraId = decodeURIComponent(raw) || 'camera';
    } catch {
      cameraId = 'camera';
    }
    let message = '';
    try {
      message = withoutSecretValues(error?.message);
    } catch {
      message = '';
    }
    failureLog.note({
      cameraId,
      pack: 'unknown',
      reason: 'exception-' + (error?.name || 'Error'),
      failures: 1,
      message,
    });
    try {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store',
        'X-CCTV-Source': 'synthetic',
        'X-CCTV-Frame-State': 'offline',
      });
      res.end(
        buildSyntheticCctvSvg({
          cameraId,
          label: cameraId,
          city: '',
          status: 'UPSTREAM UNAVAILABLE',
        }),
      );
    } catch {
      try {
        res.end();
      } catch {
        /* the connection is gone */
      }
    }
  };

  /**
   * The provider's close, once: it resolves when the census's and the saved
   * lists' file work has ended (the census's last save and its lock's
   * removal), so a caller may then remove the cache folder. The server's
   * close event starts it but nobody waits for an event listener, so the
   * plugin's closeBundle answers it too: Vite's dev server close (also on
   * SIGTERM, before its process.exit) awaits every plugin's closeBundle.
   * vite preview runs no plugin hook at close and exits right after its
   * HTTP server closed; there the census removes its lock synchronously at
   * process exit (onAir.js), and the last save can be lost.
   */
  let served = false;
  let closing = null;
  const shutDown = () =>
    (closing ??= (async () => {
      puller.shutdown();
      const censusClosed = census.close();
      // A replaced server instance schedules no further catalog work.
      getCctvSources.dispose();
      await Promise.allSettled([censusClosed, getCctvSources.settled()]);
    })());

  const installMiddleware = (server) => {
    served = true;
    server.httpServer?.on('close', shutDown);
    server.middlewares.use('/api/cctv', async (req, res) => {
      // Decided before anything that can throw: a frame request always gets
      // a picture, even when the handler fails.
      const frameRequest = String(req.url || '').startsWith('/frame/');
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        // Refuse cross-site requests before any catalog or upstream work. The
        // keyless gate keeps the routes reachable behind a reverse proxy; the
        // key-bearing Street View fallback below has its own check.
        if (admitSameSiteKeyless(req, res)) return;
        const sources = await getCctvSources();
        const sourceById = sourceIndex(sources);
        servedIndex = sourceById;
        // The census keeps what it knows across catalog changes: cameras no
        // longer served keep their verdicts and priors (not served, not
        // probed) and leave only by age. No probe here.
        census.setCatalog(sources);

        if (url.pathname === '/onair') {
          census.demand();
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(census.snapshot()));
          return;
        }

        if (
          url.pathname === '/sources' &&
          url.searchParams.get('live') === '1'
        ) {
          // Only the cameras whose video is on air now (SPEC 22.3). While a
          // probed camera without a prior off is still unknown the answer
          // waits for the census, at most onAirWaitMs (2 s, SPEC 22.12); cameras
          // still unknown then are left out, live.complete and live.ready are
          // false, and the page asks again soon.
          census.demand();
          const downstream = watchDownstreamClose(res);
          await census.waitReady({
            timeoutMs: onAirWaitMs,
            signal: downstream.signal,
          });
          if (downstream.closed) return;
          // The catalog may have changed during the wait (another request
          // handed the census a newer one): rows, facts and the census's
          // numbers all come from the catalog served now.
          const current = await getCctvSources();
          census.setCatalog(current);
          const quebecVideo = quebecBrowserVideoEnabled();
          const counts = census.counts();
          const body = sourcesView.liveBody({
            sources: current,
            quebecVideo,
            liveIds: census.liveIds(),
            trimmedPacks: getCctvSources.trimmedPacks(current),
            packs: getCctvSources.packStatus(current),
            catalog: catalogFacts(current, quebecVideo),
            live: {
              enabled: census.enabled,
              complete: census.complete(),
              // SPEC 22.12: every ACTIVE camera that could soon be on has
              // been asked or cannot be asked now (a paused pack, a used-up
              // budget); false while the first pass runs.
              ready: census.ready(),
              total: counts.total,
              on: counts.on,
              off: counts.off,
              unknown: counts.unknown,
              // SPEC 22.13: the ACTIVE packs whose host stopped answering.
              paused: census.paused(),
            },
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(body);
          return;
        }

        if (url.pathname === '/sources') {
          const quebecVideo = quebecBrowserVideoEnabled();
          const body = sourcesView.body({
            sources,
            quebecVideo,
            trimmedPacks: getCctvSources.trimmedPacks(sources),
            packs: getCctvSources.packStatus(sources),
            catalog: catalogFacts(sources, quebecVideo),
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(body);
          return;
        }

        if (url.pathname === '/status') {
          const body = {
            packs: getCctvSources.packStatus(sources),
            catalog: catalogFacts(sources, quebecBrowserVideoEnabled()),
            budgets: listedBudgets(await budgets.snapshot()),
            frames: { ...frames.stats(), lastGoodRequests, plainRequests },
            video: puller.stats(),
            onAir: census.stats(),
          };
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(body));
          return;
        }

        if (url.pathname === '/health') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          const now = Date.now();
          res.end(JSON.stringify({ now, cameras: listHealth(now) }));
          return;
        }

        if (url.pathname.startsWith('/stream/')) {
          const cameraId =
            decodeURIComponent(url.pathname.replace('/stream/', '').trim()) ||
            'camera';
          const source = sourceById.get(cameraId);
          const payload = buildStreamPayload(source, cameraId);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(payload));
          return;
        }

        if (url.pathname.startsWith('/media/')) {
          const match = /^\/media\/([^/]+)(?:\/(seg_(\d+)\.ts))?$/.exec(
            url.pathname,
          );
          if (!match) {
            res.writeHead(404);
            res.end();
            return;
          }
          const cameraId = decodeURIComponent(match[1]);
          const source = sourceById.get(cameraId);
          const mediaUrl = source?.url || '';
          const feedType = normalizeFeedType(source?.feedType || 'image');
          // Live feeds only. A still camera is served by /frame, whose fetch
          // keeps redirects on the registered origin, accepts only raster
          // images and caps the body; relaying it here would bypass all three.
          if (!isVideoFeedType(feedType) && feedType !== 'mjpeg') {
            res.writeHead(404, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            });
            res.end(
              JSON.stringify({
                error: 'No live media for this camera; use the frame endpoint',
              }),
            );
            return;
          }
          const leaseId = url.searchParams.get('lease');
          if (feedType === 'hls' && !/^[a-f0-9-]{36}$/i.test(leaseId || '')) {
            res.writeHead(400);
            res.end();
            return;
          }
          if (req.method === 'DELETE') {
            if (leaseId) puller.release(cameraId, leaseId);
            res.writeHead(204);
            res.end();
            return;
          }
          if (req.method !== 'GET') {
            res.writeHead(405);
            res.end();
            return;
          }
          // No stream for a camera whose pictures are held (picturesHeld);
          // the page shows stills (the waiting card) meanwhile. No health
          // change: the camera has not failed.
          if (picturesHeld(sources, source)) {
            res.writeHead(503, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
              'Retry-After': '2',
            });
            res.end(JSON.stringify({ error: 'Live stream unavailable' }));
            return;
          }
          if (feedType === 'hls') {
            if (
              !/^https?:\/\//i.test(mediaUrl) ||
              !/\.m3u8(?:\?|$)/i.test(mediaUrl)
            ) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  error:
                    'This stream requires an unsupported transport; use the frame fallback',
                }),
              );
              return;
            }
            if (match[2]) {
              const body = puller.getSegment(
                cameraId,
                url.searchParams.get('session'),
                Number(match[3]),
                leaseId,
              );
              res.writeHead(body ? 200 : 404, {
                'Content-Type': 'video/mp2t',
                'Cache-Control': 'no-store',
              });
              res.end(body || undefined);
              return;
            }
            // A camera whose video is not on air, or of an operator paused
            // by the census (SPEC 22.14): answer at once; the page stays on
            // its still until Retry-After (contract C2).
            const answerUnavailable = () => {
              const left = puller.refusal(cameraId, source?.pack);
              if (!left) return false;
              const retryAfterS = Math.ceil(left / 1000);
              res.writeHead(503, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
                'Retry-After': String(retryAfterS),
                'X-CCTV-Video': 'unavailable',
              });
              res.end(
                JSON.stringify({
                  error: 'Live stream unavailable',
                  retryAfterS,
                }),
              );
              return true;
            };
            if (answerUnavailable()) return;
            const downstream = watchDownstreamClose(res);
            let entry;
            const cancelPending = () => {
              if (entry) puller.release(cameraId, leaseId);
            };
            try {
              entry = await puller.ensure(cameraId, mediaUrl, leaseId, {
                purpose: url.searchParams.get('purpose'),
                pack: source?.pack,
              });
              if (downstream.closed) {
                cancelPending();
                return;
              }
              downstream.signal.addEventListener('abort', cancelPending, {
                once: true,
              });
              if (!(await puller.waitReady(entry, downstream.signal)))
                throw new Error('Stream unavailable');
              const playlist = await puller.buildPlaylist(
                entry,
                cameraId,
                leaseId,
              );
              if (downstream.closed) return;
              if (!playlist) throw new Error('Stream unavailable');
              setHealth(cameraId, {
                status: 'ok',
                sourceKind: 'live',
                label: source?.provider || 'Configured source',
                message: 'Live HLS connected',
              });
              res.writeHead(200, {
                'Content-Type': 'application/vnd.apple.mpegurl',
                'Cache-Control': 'no-store',
                'X-CCTV-Source': 'hls-pull',
                'X-CCTV-Session': entry.token,
              });
              res.end(playlist);
            } catch (error) {
              // The relay's own limits (session pool, two per operator): not
              // the camera's fault, no health change; the page may ask again.
              if (
                /^HLS (?:session|origin) capacity reached$/.test(
                  String(error?.message),
                )
              ) {
                if (!downstream.closed) {
                  res.writeHead(503, {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store',
                    'Retry-After': '5',
                    'X-CCTV-Video': 'busy',
                  });
                  res.end(JSON.stringify({ error: 'Too many live streams' }));
                }
                return;
              }
              setHealth(cameraId, {
                status: 'degraded',
                sourceKind: 'fallback',
                label: source?.provider || 'Configured source',
                message: 'Live HLS unavailable',
              });
              if (!downstream.closed && answerUnavailable()) return;
              if (!downstream.closed) {
                res.writeHead(503, {
                  'Content-Type': 'application/json',
                  'Cache-Control': 'no-store',
                  'Retry-After': '2',
                });
                res.end(JSON.stringify({ error: 'Live stream unavailable' }));
              }
            } finally {
              downstream.signal.removeEventListener('abort', cancelPending);
            }
            return;
          }
          if (match[2] || req.method !== 'GET') {
            res.writeHead(404);
            res.end();
            return;
          }

          if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) {
            setHealth(cameraId, {
              status: 'degraded',
              sourceKind: 'fallback',
              label: source?.provider || 'No upstream URL',
              message: 'No stream URL configured',
            });
            res.writeHead(404, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            });
            res.end(
              JSON.stringify({
                error: 'No media URL configured for this camera',
              }),
            );
            return;
          }

          // MJPEG: a bounded number of relays, each with a time limit. A
          // response that ended or closed no longer holds its slot.
          if (feedType === 'mjpeg') {
            for (const held of mjpegRelays)
              if (held.writableEnded || held.destroyed)
                mjpegRelays.delete(held);
            if (mjpegRelays.size >= mjpegRelayLimit) {
              res.writeHead(503, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
                'Retry-After': '30',
                'X-CCTV-Video': 'busy',
              });
              res.end(JSON.stringify({ error: 'Too many live streams' }));
              return;
            }
            mjpegRelays.add(res);
            // Destroying the response closes it early, and the relay's close
            // handler then cancels the upstream body (proxyMediaResponse).
            const limit = setTimeout(() => {
              if (!res.writableEnded) res.destroy?.();
            }, mjpegRelayMaxMs);
            limit.unref?.();
            const releaseSlot = () => {
              clearTimeout(limit);
              mjpegRelays.delete(res);
            };
            res.once?.('close', releaseSlot);
            res.once?.('finish', releaseSlot);
          }

          // Bound before the request goes out: most of the wait is before any
          // header arrives, and a viewer who leaves during it must take the
          // upstream request with them.
          const downstream = watchDownstreamClose(res);
          let relayedFirstByte = false;
          try {
            const upstreamHeaders = {
              'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
            };
            // Never forward the client's own string: a Range this proxy does
            // not accept is dropped and the request proceeds without one.
            const requestRange = sanitizeCctvRangeHeader(req.headers?.range);
            if (requestRange) upstreamHeaders.Range = requestRange;
            const upstream = await fetchCctvMediaUpstream(mediaUrl, {
              headers: upstreamHeaders,
              signal: downstream.signal,
            });
            if (downstream.closed) {
              // The headers arrived for a viewer who is no longer there.
              try {
                await upstream.body?.cancel();
              } catch {
                /* already closed */
              }
              return;
            }
            if (!upstream.ok) {
              try {
                await upstream.body?.cancel();
              } catch {
                /* already closed */
              }
              if (feedType === 'mjpeg') census.noteMjpeg(cameraId, false);
              setHealth(cameraId, {
                status: 'degraded',
                sourceKind: 'upstream',
                label: source?.provider || 'Configured source',
                message: `Upstream HTTP ${upstream.status}`,
              });
              res.writeHead(upstream.status, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
              });
              res.end(
                JSON.stringify({
                  error: `Upstream returned ${upstream.status}`,
                }),
              );
              return;
            }

            // The relayed type is the feed kind's own, checked before the
            // camera counts as healthy and before any byte is relayed.
            const contentType = cctvLiveMediaType(
              feedType,
              upstream.headers.get('content-type'),
            );
            if (!contentType) {
              try {
                await upstream.body?.cancel();
              } catch {
                /* already closed */
              }
              if (feedType === 'mjpeg') census.noteMjpeg(cameraId, false);
              setHealth(cameraId, {
                status: 'degraded',
                sourceKind: 'upstream',
                label: source?.provider || 'Configured source',
                message: 'Unexpected media type',
              });
              res.writeHead(502, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
              });
              res.end(JSON.stringify({ error: 'Media proxy failed' }));
              return;
            }
            // An MJPEG relay counts once its first byte is relayed: it is on
            // air, and its health row says "Live stream connected" for as
            // long as it plays (see setHealth).
            const firstByte =
              feedType === 'mjpeg'
                ? () => {
                    relayedFirstByte = true;
                    census.noteMjpeg(cameraId, true);
                    mjpegPlaying.set(
                      cameraId,
                      (mjpegPlaying.get(cameraId) ?? 0) + 1,
                    );
                    let playing = true;
                    const stopped = () => {
                      if (!playing) return;
                      playing = false;
                      const left = (mjpegPlaying.get(cameraId) ?? 1) - 1;
                      if (left > 0) mjpegPlaying.set(cameraId, left);
                      else mjpegPlaying.delete(cameraId);
                    };
                    res.once?.('close', stopped);
                    res.once?.('finish', stopped);
                    if (res.writableEnded || res.destroyed) stopped();
                    setHealth(cameraId, {
                      relay: true,
                      status: 'ok',
                      sourceKind: 'live',
                      label: source?.provider || 'Configured source',
                      message: 'Live stream connected',
                    });
                  }
                : null;
            if (!firstByte)
              setHealth(cameraId, {
                status: 'ok',
                sourceKind: isVideoFeedType(feedType) ? 'live' : 'snapshot',
                label: source?.provider || 'Configured source',
                message: isVideoFeedType(feedType)
                  ? 'Live stream connected'
                  : 'Snapshot feed connected',
              });

            await proxyMediaResponse(res, upstream, {
              contentType,
              sourceHeader: isVideoFeedType(feedType)
                ? 'live-media'
                : 'upstream-image',
              ...(firstByte ? { onFirstByte: firstByte } : {}),
            });
            return;
          } catch (error) {
            if (downstream.closed) {
              // The viewer left mid-request. That is not a camera fault and
              // there is nobody to answer.
              return;
            }
            const timedOut =
              error?.name === 'AbortError' || error?.name === 'TimeoutError';
            // GET /api/cctv/health serializes `message`, and the CCTV panel
            // renders it as a status label, so the raw error would leave the
            // server by a different door than the sanitized body below and
            // land on screen.
            //
            // The log line drops the text too, unlike the catch at the bottom
            // of this file: a media-fetch failure names the camera's upstream
            // host, and these lines get pasted into issues. The status codes
            // below carry the diagnosis — 504 for a timeout, 502 otherwise.
            console.warn('[CCTV Proxy] media fetch failed');
            if (feedType === 'mjpeg' && !relayedFirstByte)
              census.noteMjpeg(cameraId, false);
            setHealth(cameraId, {
              status: 'degraded',
              sourceKind: 'upstream',
              label: source?.provider || 'Configured source',
              message: 'Media fetch failed',
            });
            res.writeHead(timedOut ? 504 : 502, {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            });
            res.end(
              JSON.stringify({
                error: timedOut
                  ? 'Upstream media timeout'
                  : 'Media proxy failed',
              }),
            );
            return;
          }
        }

        if (!url.pathname.startsWith('/frame/')) {
          // A frame path that URL parsing folds away (/frame/..) still gets
          // a picture.
          if (frameRequest) {
            const notFound = new Error('not found');
            notFound.name = 'NotFound';
            answerFrameError(req, res, notFound);
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }

        // A last-good request may get a held picture; every other request
        // is a plain one and behaves as before.
        const lastGoodParam = url.searchParams.get('lastGood');
        const acceptLastGood =
          lastGoodParam === '1' ||
          (lastGoodParam !== '0' &&
            String(req.headers?.['sec-fetch-dest'] ?? '').toLowerCase() ===
              'image');
        if (acceptLastGood) lastGoodRequests += 1;
        else plainRequests += 1;

        const cameraId =
          decodeURIComponent(url.pathname.replace('/frame/', '').trim()) ||
          'camera';
        const source = sourceById.get(cameraId);
        const label = url.searchParams.get('label') || source?.name || cameraId;
        const city = url.searchParams.get('city') || source?.city || '';
        if (picturesHeld(sources, source)) {
          // The saved picture address may have rotated: the waiting card of
          // a camera inside its provider's floor (below), and nobody is
          // asked: no upstream picture, no held picture, no Street View, no
          // health row, no failure line, no backoff.
          res.writeHead(200, {
            'Content-Type': 'image/svg+xml',
            'Cache-Control': 'no-store',
            'X-CCTV-Source': 'synthetic',
            'X-CCTV-Frame-State': 'offline',
          });
          res.end(
            buildSyntheticCctvSvg({
              cameraId,
              label,
              city,
              status: 'WAITING FOR NEXT FRAME',
            }),
          );
          return;
        }
        const lat = Number(url.searchParams.get('lat') || source?.lat);
        const lon = Number(url.searchParams.get('lon') || source?.lon);
        const heading = Number(
          url.searchParams.get('heading') || source?.headingDeg,
        );
        const fov = Number(url.searchParams.get('fov') || source?.fovDeg);
        const pitch = Number(url.searchParams.get('pitch') || source?.pitchDeg);

        // Only use server-registered upstream URLs — never accept client-supplied URLs
        // (prevents SSRF via ?upstream= query parameter)
        const upstreamCandidate =
          source?.snapshotUrl ||
          (!isVideoFeedType(normalizeFeedType(source?.feedType))
            ? source?.url
            : '');

        const upstreamImage = CCTV_FLOORED_FRAME_PACKS.includes(source?.pack)
          ? await fetchThrottledFrame(source, cameraId, upstreamCandidate)
          : source?.sourceKind === 'ottawa-traffic'
            ? await fetchThrottledFrame(
                source,
                cameraId,
                ottawaAuthorizedFrameUrl(upstreamCandidate),
                { persistFloor: cacheDir !== null },
              )
            : await frames.request({
                cameraId,
                url: source ? upstreamCandidate : '',
                acceptLastGood,
                fetchFrame: (report, conditional) =>
                  source.sourceKind === 'txdot-its'
                    ? fetchTxdotSnapshot(upstreamCandidate, {
                        onOutcome: report,
                      })
                    : fetchCctvImageFromUpstream(upstreamCandidate, {
                        allowMjpeg: source.sourceKind === 'taiwan-highway-motc',
                        onOutcome: report,
                        conditional,
                      }),
              });
        if (
          source?.sourceKind === 'mlit-river' &&
          isMlitRiverAdjustmentImage(upstreamImage)
        ) {
          const svg = buildSyntheticCctvSvg({
            cameraId,
            label,
            city,
            status: 'CAMERA UNDER ADJUSTMENT',
          });
          setHealth(cameraId, {
            status: 'degraded',
            sourceKind: 'snapshot',
            label: source.provider || 'MLIT river cameras',
            message: 'Provider camera under adjustment',
          });
          res.writeHead(200, {
            'Content-Type': 'image/svg+xml',
            'Cache-Control': 'no-store',
            'X-CCTV-Source': 'provider-maintenance',
            'X-CCTV-Frame-State': 'offline',
          });
          res.end(svg);
          return;
        }
        if (upstreamImage?.throttled) {
          // Inside the provider's refresh floor with no frame to reuse: a
          // placeholder, not Street View. A camera whose last attempt failed
          // says it is offline (and a health row still saying live or stale,
          // whose held picture just grew too old, says so too); otherwise it
          // is only waiting for the provider's next allowed picture, with no
          // health change.
          const lastAttemptFailed = (throttledFailures.get(cameraId) || 0) > 0;
          const shownState = health.get(cameraId)?.state;
          if (
            lastAttemptFailed &&
            (shownState === 'live' || shownState === 'stale')
          )
            setHealth(cameraId, {
              status: 'degraded',
              sourceKind: 'synthetic',
              label: source?.provider || 'Synthetic fallback',
              message: 'Upstream unavailable',
            });
          res.writeHead(200, {
            'Content-Type': 'image/svg+xml',
            'Cache-Control': 'no-store',
            'X-CCTV-Source': 'synthetic',
            'X-CCTV-Frame-State': 'offline',
          });
          res.end(
            buildSyntheticCctvSvg({
              cameraId,
              label,
              city,
              status: lastAttemptFailed
                ? 'UPSTREAM UNAVAILABLE'
                : 'WAITING FOR NEXT FRAME',
            }),
          );
          return;
        }
        if (upstreamImage?.ok) {
          // The broker's results carry `state`; the throttled path's carry
          // `stale` / `cached` and the time the frame was fetched.
          let frameState = 'live';
          let staleReason;
          let message;
          let ageMs;
          if (upstreamImage.state) {
            ageMs = upstreamImage.ageMs;
            if (upstreamImage.state === 'live') {
              message = upstreamImage.cached
                ? 'Cached snapshot active'
                : 'Upstream snapshot active';
            } else {
              frameState = 'stale';
              staleReason =
                upstreamImage.reason === 'pending' ? 'pending' : 'failed';
              message =
                staleReason === 'pending'
                  ? 'Serving last snapshot; refresh pending'
                  : 'Serving last snapshot; refresh failed';
            }
          } else {
            ageMs = Date.now() - (upstreamImage.fetchedAt ?? Date.now());
            if (upstreamImage.stale) {
              frameState = 'stale';
              staleReason = 'failed';
              message = 'Serving last snapshot; refresh failed';
            } else {
              message = upstreamImage.cached
                ? 'Cached snapshot active'
                : 'Upstream snapshot active';
            }
          }
          ageMs = Math.max(0, Math.round(Number(ageMs) || 0));
          // Contract C3: the picture's own age, its source, the camera's
          // rhythm and the next picture's due time, as the broker knows them
          // (the throttled paths know none of them: unknown).
          const pictureHeaders = {
            'X-CCTV-Picture-Age-Source':
              upstreamImage.pictureAgeSource || 'unknown',
          };
          const wholeMs = (value) =>
            Number.isFinite(value) && value >= 0
              ? String(Math.round(value))
              : undefined;
          for (const [name, value] of [
            ['X-CCTV-Picture-Age-Ms', upstreamImage.pictureAgeMs],
            ['X-CCTV-Period-Ms', upstreamImage.periodMs],
            ['X-CCTV-Next-Due-Ms', upstreamImage.nextDueMs],
          ]) {
            const text = wholeMs(value);
            if (text !== undefined) pictureHeaders[name] = text;
          }
          setHealth(cameraId, {
            status: frameState === 'live' ? 'ok' : 'degraded',
            sourceKind: 'snapshot',
            label: source?.provider || 'Configured source',
            message,
            state: frameState,
            frameAt: Date.now() - ageMs,
            staleReason,
            pictureAt: Number.isFinite(upstreamImage.pictureAt)
              ? upstreamImage.pictureAt
              : undefined,
            pictureAgeSource: pictureHeaders['X-CCTV-Picture-Age-Source'],
            periodMs: Number.isFinite(upstreamImage.periodMs)
              ? upstreamImage.periodMs
              : undefined,
          });
          res.writeHead(200, {
            'Content-Type': upstreamImage.contentType,
            'Cache-Control': 'no-store',
            'X-CCTV-Source': 'upstream-image',
            'X-CCTV-Frame-State': frameState,
            'X-CCTV-Frame-Age-Ms': String(ageMs),
            ...pictureHeaders,
          });
          res.end(upstreamImage.body);
          return;
        }

        // The Street View fallback spends the Google key, so a forwarded
        // request (whose client this server cannot see) gets the placeholder,
        // as if no key were configured. Any forwarding header counts, even an
        // empty one.
        const forwarded = PROXY_SIGNALS.some(
          (name) => req.headers?.[name] !== undefined,
        );
        // A request that says `standIn=0` (the LIVE wall, which shows no
        // Street View photo) gets the same placeholder and spends nothing.
        const noStandIn = url.searchParams.get('standIn') === '0';
        const sv =
          forwarded || noStandIn
            ? null
            : await streetViewFallback({
                cameraId,
                lat,
                lon,
                heading,
                fov,
                pitch,
              });
        if (sv?.ok) {
          setHealth(cameraId, {
            status: 'degraded',
            sourceKind: 'streetview',
            label: 'Google Street View',
            message: 'Fallback Street View frame',
          });
          res.writeHead(200, {
            'Content-Type': sv.contentType,
            'Cache-Control': 'no-store',
            'X-CCTV-Source': 'streetview',
            'X-CCTV-Frame-State': 'offline',
          });
          res.end(sv.body);
          return;
        }

        const svg = buildSyntheticCctvSvg({
          cameraId,
          label,
          city,
          status: source?.url
            ? 'UPSTREAM UNAVAILABLE'
            : 'NO UPSTREAM CONFIGURED',
          // A video camera has no still picture: say so instead of "offline".
          ...(source?.url &&
          !source.snapshotUrl &&
          isVideoFeedType(normalizeFeedType(source.feedType))
            ? { kind: 'video-only' }
            : {}),
        });

        setHealth(cameraId, {
          status: 'degraded',
          sourceKind: 'synthetic',
          label: source?.provider || 'Synthetic fallback',
          message: source?.url
            ? 'Upstream unavailable'
            : 'No source configured',
        });

        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'no-store',
          'X-CCTV-Source': 'synthetic',
          'X-CCTV-Frame-State': 'offline',
        });
        res.end(svg);
      } catch (error) {
        if (frameRequest) {
          answerFrameError(req, res, error);
          return;
        }
        console.error('[CCTV Proxy]', error?.message || String(error));
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'CCTV proxy error' }));
      }
    });
  };
  return {
    name: 'cctv-proxy',
    configureServer: installMiddleware,
    configurePreviewServer: installMiddleware,
    // Also called at the end of a build: a plugin that never served has
    // nothing to close.
    closeBundle: () => (served ? shutDown() : undefined),
  };
}
