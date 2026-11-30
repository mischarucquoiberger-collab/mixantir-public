import { CCTV_AMBIENT_CARD_MAX } from '../../data/cctvLod.js';
import { isolate, msg, t } from '../../i18n/index.js';
import {
  ACTIVE_FRAME_REFRESH_MS,
  IDLE_FRAME_REFRESH_MS,
  STILL_ROW_KEEP_MS,
} from './policy.js';
import { headingHudToken, isHeadingEstimated } from './headingConfidence.js';
import { STILL_SOURCE_KINDS } from './health.js';
import {
  specSummary,
  specFovCapabilityToken,
  isDatasheetFov,
} from './modelSpecs.js';

// The summary line names the CAL badge, the source kind and the view band in
// the page language; the codes underneath stay English.
const CAL_BADGE_LABELS = Object.freeze({
  calibrated: msg('CALIBRATED'),
  curated: msg('CURATED'),
  'raw-prior': msg('RAW PRIOR'),
});

// The same source-kind words as the CCTV panel (src/ui/cctvFrames.js).
const SOURCE_KIND_LABELS = Object.freeze({
  snapshot: msg('SNAPSHOT'),
  live: msg('LIVE'),
  fallback: msg('FALLBACK'),
  upstream: msg('UPSTREAM'),
  synthetic: msg('SYNTHETIC'),
  configured: msg('CONFIGURED'),
  seed: msg('SEED'),
  image: msg('IMAGE'),
  unknown: msg('UNKNOWN'),
});

/** CAL badge id ('raw-prior') as the summary shows it; unknown ids stay codes. */
export function summaryCalLabel(badge) {
  const key = String(badge || '');
  return CAL_BADGE_LABELS[key]
    ? t(CAL_BADGE_LABELS[key])
    : key.replace('-', ' ').toUpperCase();
}

/** Source kind ('image', 'snapshot') for the summary; HLS, MJPEG… stay codes. */
export function summarySourceLabel(kind) {
  const key = String(kind || 'image').toLowerCase();
  return SOURCE_KIND_LABELS[key]
    ? t(SOURCE_KIND_LABELS[key])
    : key.toUpperCase();
}

/** View band id ('street', 'city'…) as the HUD names it. */
export function summaryViewBandLabel(band) {
  switch (band) {
    case 'street':
      return t('STREET', { context: 'view band' });
    case 'city':
      return t('CITY', { context: 'view band' });
    case 'regional':
      return t('REGIONAL', { context: 'view band' });
    case 'global':
      return t('GLOBAL', { context: 'view band' });
    default:
      return String(band || '').toUpperCase();
  }
}

/**
 * Whether the panel reads the layer as on (uiState `enabled`): a LIVE ONLY
 * reload keeps the layer on while the new list loads.
 */
export function uiEnabled(layerState) {
  return (
    layerState._enabled === true || layerState._catalogReload?.enabled === true
  );
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** The active camera asks for a due picture this long after it is due. */
export const EARLY_FRAME_SLACK_MS = 1500;
/** ...and never sooner than this after the last answer. */
export const EARLY_FRAME_MIN_GAP_MS = 2000;
/** One picture read twice moves by a few ms; a new picture moves far more. */
const SAME_PICTURE_MS = 5000;

/**
 * The active camera's early request (design task 5), pure: once the next
 * picture is due (contract C3) plus EARLY_FRAME_SLACK_MS, and no sooner than
 * EARLY_FRAME_MIN_GAP_MS after the page's own last request (its last normal
 * tick or early request; the server's `frameAt` stands still while it answers
 * from its held picture, breaker should-fix 9) or the server's last fetch,
 * when that comes before the page's next normal request; once per picture.
 * @param {{key: number, at: number}|null} early The one already made, if any.
 * @param {object|null} row The still's health row (pictureAt, nextDueAt,
 *   frameAt).
 * @param {number} now
 * @param {number} cadenceMs The normal interval (the upper bound).
 * @returns {{key: number, at: number}|null} `at` anchors the frame URL.
 */
export function nextEarlyFrame(early, row, now, cadenceMs) {
  if (!row || !isTime(row.nextDueAt)) return early;
  const key = isTime(row.pictureAt) ? row.pictureAt : row.nextDueAt;
  if (early && Math.abs(early.key - key) < SAME_PICTURE_MS) return early;
  // The frame URL's ticks are anchored at the last early request (source.js).
  const anchor = early?.at ?? 0;
  const askedAt = anchor + Math.floor((now - anchor) / cadenceMs) * cadenceMs;
  const at = Math.max(
    row.nextDueAt + EARLY_FRAME_SLACK_MS,
    askedAt + EARLY_FRAME_MIN_GAP_MS,
    isTime(row.frameAt) ? row.frameAt + EARLY_FRAME_MIN_GAP_MS : 0,
  );
  if (at >= askedAt + cadenceMs || now < at) return early;
  return { key, at };
}

export function createPresentation({
  state: layerState,
  services,
  parts,
  source,
}) {
  /**
   * Builds a single-line summary string for the active camera, including city,
   * heading, FOV, coverage area, overlap count, projection mode, alignment
   * confidence, source type, and view context.
   * @returns {string} Summary text separated by mid-dots.
   */

  function buildSummaryText() {
    const active = parts.selection.getActiveRecord();
    if (!active) {
      if (layerState._records.length)
        return t(
          '{count} CAMERAS STANDING BY · NO CAMERA SELECTED · CLICK A CAMERA TO ACTIVATE',
          {
            count: layerState._records.length,
          },
        );
      // An empty live list the server has not finished checking (live.ready
      // false, SPEC 22.14): the same words as the panel's note and meta line.
      if (
        layerState._liveOnly !== false &&
        layerState._liveCensus?.ready === false
      )
        return t('CHECKING WHICH CAMERAS ARE ON AIR');
      // An empty live list: the same words as its note and the meta line.
      return layerState._packNotes?.some((note) => note?.kind === 'no-live')
        ? t('NO LIVE CAMERA ON AIR')
        : t('No cameras available in catalog.');
    }

    const area = parts.model.sectorAreaKm2(
      active.camera.rangeM,
      active.camera.fovDeg,
    );
    const overlapCount = parts.geometry.coverageNeighborCount(active);
    const viewKey = parts.model.currentViewContext();
    const viewBand = viewKey.split(':')[0] || 'global';
    const health = wordedHealth(
      active.camera,
      layerState._healthById.get(active.camera.id) || null,
    );
    const calBadge = parts.calibration.deriveCalBadge(active.camera);

    // Each part is isolated: in right-to-left text a code keeps its own value
    // (FOV 44°) instead of trading it with its neighbour.
    return [
      t('{city} CCTV', {
        city: active.camera.city.toUpperCase(),
      }),
      `${active.camera.name.toUpperCase()}`,
      // A synthetic bearing (headingConfidence 'low', no human calibration)
      // is tagged so a hashed guess never reads as a surveyed facing (#639).
      headingHudToken(active.camera),
      // Identified hardware labels its FOV as datasheet-sourced (catalog.js)
      // only while no manual calibration offset has moved it.
      isDatasheetFov(active.camera)
        ? t('FOV {value}° (DATASHEET)', {
            value: Math.round(active.camera.fovDeg),
          })
        : t('FOV {value}°', {
            value: Math.round(active.camera.fovDeg),
          }),
      // A PTZ/varifocal datasheet range is what the lens can do, not its
      // current zoom, so it is shown beside the estimate, never as it.
      specFovCapabilityToken(active.camera, (span) =>
        t('SPEC FOV {span}° (CAPABILITY)', { span }),
      ),
      t('COVERAGE {value}km²', { value: area.toFixed(2) }),
      overlapCount > 0
        ? t('OVERLAP {count} cams', { count: overlapCount })
        : t('ISOLATED VIEW'),
      layerState._showProjection ? t('PROJ MONITOR') : t('PROJ OFF'),
      layerState._coverageMode === 'viewshed' ? t('VIEWSHED') : null,
      t('CAL {value}', { value: summaryCalLabel(calBadge) }),
      t('SRC {value}', {
        // SPEC 22.9: a health row of kind live (the MJPEG relay's) names the
        // feed type, not LIVE, while the camera's own picture is not moving.
        value: summarySourceLabel(
          (health?.sourceKind === 'live' &&
          active.projection?.liveState !== 'playing'
            ? ''
            : health?.sourceKind) ||
            active.camera.feedType ||
            'image',
        ),
      }),
      t('{value} CONTEXT', { value: summaryViewBandLabel(viewBand) }),
      // Identified hardware: append the model's datasheet specs + attribution.
      active.camera.spec
        ? t('{spec} · SPECS: CCTV-DATABASE.COM', {
            spec: specSummary(active.camera.spec).toUpperCase(),
          })
        : null,
    ]
      .filter(Boolean)
      .map(isolate)
      .join(' · ');
  }

  /**
   * The four `source*` fields of a camera: the health row's word when there is
   * one, else what the catalog knows. Shared by getPublicCameraState and
   * activeFeed so the two cannot differ.
   * @param {Object} camera - Camera object.
   * @param {Object|null} row - The camera's health entry.
   */
  function sourceFields(camera, row) {
    const health = wordedHealth(camera, row);
    return {
      sourceKind: camera.sourceKind?.startsWith('quebec-')
        ? camera.sourceKind
        : health?.sourceKind ||
          camera.sourceKind ||
          (camera.feedConfigured ? 'configured' : 'seed'),
      sourceStatus: health?.status || 'unknown',
      sourceMessage: health?.message || '',
      sourceLabel: health?.label || camera.provider || '',
    };
  }

  /**
   * What the still on show is (D1, D20): read from the still's own health
   * row, or, while stills stand in for a failed stream and a stream attempt
   * has overwritten the row, from the last still row for STILL_ROW_KEEP_MS.
   * Plus the live-video state of the runtime. A missing value is "not known".
   * @param {Object} record - Camera record.
   * @param {Object|null} health - The camera's health entry.
   */
  function stillRow(record, health) {
    const still = health?.still || null;
    if (still && STILL_SOURCE_KINDS.has(health.sourceKind)) return still;
    if (
      still &&
      (record.projection?.fallbackFromVideo === true ||
        record.projection?.stillFirst === true) &&
      Date.now() - still.seenAt <= STILL_ROW_KEEP_MS
    )
      return still;
    return null;
  }

  /**
   * SPEC 22.9: LIVE ONLY is on and the camera is a video (HLS…) or MJPEG
   * camera. Such a camera never shows or asks a still: no frame URL, no still
   * row, and its live state is worded as live video even while it is down.
   */
  function liveOnlyCamera(camera) {
    if (layerState._liveOnly !== true || !camera) return false;
    if (camera.browserMediaUrl) return false;
    if (parts.model.isBrowserOverlayCamera?.(camera)) return false;
    const type = String(camera.feedType || '').toLowerCase();
    return (
      type === 'mjpeg' ||
      type === 'mjpg' ||
      parts.model.isVideoFeedCamera(camera) === true
    );
  }

  /**
   * The health row the source words are read from. While LIVE ONLY holds for
   * a video camera (SPEC 22.9) a still's row (written when a still was asked
   * with LIVE ONLY off) names no picture on show, and the server keeps it
   * until a stream answer replaces it: the catalog's words stand instead.
   */
  function wordedHealth(camera, health) {
    return liveOnlyCamera(camera) && STILL_SOURCE_KINDS.has(health?.sourceKind)
      ? null
      : health;
  }

  /**
   * An MJPEG camera whose stream does not play right now: it is a still, and
   * says the still's own words (its stream state is not a video state).
   * Not with LIVE ONLY on, where no still is shown (SPEC 22.9).
   */
  function mjpegStill(record) {
    const runtime = record.projection;
    return (
      runtime?.mjpeg === true &&
      runtime.liveState !== 'playing' &&
      !liveOnlyCamera(record.camera)
    );
  }

  /** When the planned retry starts; an MJPEG retry too with LIVE ONLY on. */
  function liveRetryAt(record) {
    const runtime = record.projection;
    const at = runtime?.recovery?.nextAt ?? null;
    if (at !== null || !runtime?.mjpegRetryTimer) return at;
    return liveOnlyCamera(record.camera)
      ? finiteOrNull(runtime.recoveryNotBefore)
      : null;
  }

  function feedFields(record, health) {
    const liveOnly = liveOnlyCamera(record.camera);
    const row = liveOnly ? null : stillRow(record, health);
    return {
      frameKind: row?.kind || '',
      frameState: row?.state || '',
      frameStaleReason: row?.staleReason || '',
      frameAt: row?.frameAt ?? null,
      frameLastOkAt: row?.lastOkAt ?? null,
      frameRetryAt: row?.retryAt ?? null,
      frameFailures: row?.failures || 0,
      // Contract C3: the picture's own time, where it comes from, the
      // camera's rhythm and when its next picture is due (null: not known).
      pictureAt: row?.pictureAt ?? null,
      pictureAgeSource: row?.pictureAgeSource || '',
      periodMs: row?.periodMs ?? null,
      nextDueAt: row?.nextDueAt ?? null,
      liveState: mjpegStill(record) ? '' : record.projection?.liveState || '',
      liveRetryAt: liveRetryAt(record),
      // How far behind real time playing video is (contract C1), or null.
      liveBehindMs: finiteOrNull(
        record.projection?.liveBehindMs ?? record.liveBehindMs,
      ),
      // SPEC 22.9: present only while LIVE ONLY holds for this camera.
      ...(liveOnly && { liveOnly: true }),
    };
  }

  /**
   * When the active camera's early request was made (0: none), so its frame
   * URL changes then (design task 5). A provider minimum above the normal
   * interval (Ottawa, the floored packs) never gets one; idle cameras and
   * the wall keep their own intervals.
   */
  function earlyFrameAt(record, health) {
    const sourceRefreshMs = Number(record.camera.frameRefreshMs);
    if (
      Number.isFinite(sourceRefreshMs) &&
      sourceRefreshMs > ACTIVE_FRAME_REFRESH_MS
    )
      return 0;
    record.frameEarly = nextEarlyFrame(
      record.frameEarly ?? null,
      stillRow(record, health),
      Date.now(),
      ACTIVE_FRAME_REFRESH_MS,
    );
    return record.frameEarly?.at ?? 0;
  }

  /** The early frame URL, or '' while there is none (and with LIVE ONLY). */
  function earlyFrameUrl(camera, phaseMs) {
    return phaseMs > 0 && !liveOnlyCamera(camera)
      ? parts.frames.frameUrlFor(camera, ACTIVE_FRAME_REFRESH_MS, phaseMs)
      : '';
  }

  /**
   * The active camera's feed fields, for the panel's 1 Hz ticker: no full
   * camera state, and a URL only for an early request.
   * @returns {Object|null} null when the layer is off or no camera is active.
   */
  function activeFeed() {
    if (!layerState._enabled) return null;
    const record = parts.selection.getActiveRecord();
    if (!record) return null;
    const health = layerState._healthById.get(record.camera.id) || null;
    return {
      id: record.camera.id,
      ...sourceFields(record.camera, health),
      ...feedFields(record, health),
      earlyFrameUrl: earlyFrameUrl(record.camera, earlyFrameAt(record, health)),
    };
  }

  /**
   * Builds a public-facing camera state object for UI consumption.
   * Includes all pose, calibration, CAL badge, projection, and feed metadata.
   * @param {Object} record - Camera record.
   * @param {string|null} [activeId=null] - Active camera ID for the `active` flag.
   * @returns {Object} Public camera state.
   */

  function getPublicCameraState(record, activeId = null) {
    const resolvedActiveId =
      activeId || parts.selection.getActiveRecord()?.camera.id || null;
    const camera = record.camera;
    const health = layerState._healthById.get(camera.id) || null;
    const isActive = camera.id === resolvedActiveId;
    const defaultRefreshMs = isActive
      ? ACTIVE_FRAME_REFRESH_MS
      : IDLE_FRAME_REFRESH_MS;
    const sourceRefreshMs = Number(camera.frameRefreshMs);
    const refreshMs =
      Number.isFinite(sourceRefreshMs) && sourceRefreshMs > 0
        ? Math.max(defaultRefreshMs, sourceRefreshMs)
        : defaultRefreshMs;
    const phaseMs = isActive ? earlyFrameAt(record, health) : 0;
    return {
      id: camera.id,
      name: camera.name,
      city: camera.city,
      provider: camera.provider,
      lat: camera.lat,
      lon: camera.lon,
      headingDeg: camera.headingDeg,
      // Bearing provenance (#639): the pack's confidence flag plus the derived
      // "is this a synthetic guess" bit (calibration-aware), so UI consumers
      // never have to re-derive it.
      headingConfidence: camera.headingConfidence || null,
      headingEstimated: isHeadingEstimated(camera),
      pitchDeg: camera.pitchDeg,
      fovDeg: camera.fovDeg,
      // Identified-hardware enrichment passthrough (catalog.js / modelSpecs.js).
      fovSource: isDatasheetFov(camera)
        ? 'datasheet'
        : camera.fovSource === 'datasheet'
          ? 'calibrated'
          : camera.fovSource || 'estimated',
      specFovMinDeg: camera.specFovMinDeg ?? null,
      specFovMaxDeg: camera.specFovMaxDeg ?? null,
      spec: camera.spec || null,
      rangeM: camera.rangeM,
      elevationM: camera.absoluteHeightM,
      mountHeightM: camera.mountHeightM,
      active: isActive,
      feedType: camera.feedType,
      sourceUrl: camera.sourceUrl || '',
      browserMediaUrl: camera.browserMediaUrl || '',
      accuracyM: Number.isFinite(camera.accuracyM) ? camera.accuracyM : null,
      positionSource: camera.positionSource || '',
      isVideo:
        (parts.model.isVideoFeedCamera(camera) &&
          record.projection?.mode !== 'image') ||
        (record.projection?.mjpeg === true &&
          record.projection.liveState === 'playing'),
      ...sourceFields(camera, health),
      ...feedFields(record, health),
      earlyFrameUrl: earlyFrameUrl(camera, phaseMs),
      credit: camera.credit || '',
      calibration: {
        ...parts.calibration.normalizeCalibration(camera.calibration),
      },
      // Save-gated persistence (design §3e): true while the live pose carries
      // edits that have not been SAVEd (or RESET). Drives the CAL · EDITED chip.
      calDirty: !!record.calDirty,
      // Deterministic QA seam: counts commit-grade anchor resolutions (E/N drag
      // release, numeric E/N edit, or reset), never transient gizmo moves.
      groundResolveCount: record.calibrationGroundResolveCount || 0,
      // Per-record QA seam for proving transient gizmo moves never enter the
      // shared mesh-floor sampler while unrelated catalog cells finish.
      groundMeshSampleRequestCount: record.groundMeshSampleRequestCount || 0,
      // Datum QA seam: expose the immutable Re:Earth ellipsoidal prior
      // separately from the currently applied frustum ground. Google-3D may
      // legitimately refine the latter to the rendered mesh, so callers must
      // not infer the prior by subtracting mount height from live geometry.
      // A height read from drawn terrain is unavailable as a Re:Earth prior.
      groundPriorM:
        Number.isFinite(record.groundPrior?.ellipsoid) &&
        record.groundPrior.source !== 'drawn-terrain'
          ? record.groundPrior.ellipsoid
          : null,
      intrinsics: camera.intrinsics ? { ...camera.intrinsics } : null,
      extrinsics: camera.extrinsics ? { ...camera.extrinsics } : null,
      anchor: camera.anchor ? { ...camera.anchor } : null,
      // Panel-only trust signal (design §3b, amended by LOCKED §9.2/§9.3): no
      // in-world rendering reads this, no score-based quality math backs it.
      calBadge: parts.calibration.deriveCalBadge(camera),
      poseSource: camera.poseSource || null,
      basePose: camera.basePose ? { ...camera.basePose } : null,
      // SPEC 22.9: no still for a video or MJPEG camera with LIVE ONLY on.
      frameUrl: liveOnlyCamera(camera)
        ? ''
        : parts.frames.frameUrlFor(camera, refreshMs, phaseMs),
      mediaUrl: parts.frames.mediaUrlFor(camera),
    };
  }

  /**
   * Assembles the full UI state payload containing layer toggles, camera list,
   * active camera details, summary text, and error state.
   * @returns {Object} Complete UI state for subscribers.
   */

  function uiState() {
    const active = parts.selection.getActiveRecord();
    const activeId = active?.camera.id || null;
    const payload = {
      enabled: uiEnabled(layerState),
      // Compat boolean + the full tri-state (viewshed design §3b).
      showCoverage: layerState._coverageMode !== 'off',
      coverageMode: layerState._coverageMode,
      showProjection: layerState._showProjection,
      calibrationMode: layerState._calibrationMode,
      autoHop: layerState._autoHop,
      autoHopSuspended: layerState._autoHopSuspended,
      autoHopSec: layerState._autoHopSec,
      // SPEC 22.4: the choice, whether the list is being read, and the
      // server's on-air summary of the last live read (null otherwise).
      liveOnly: layerState._liveOnly === true,
      catalogLoading: layerState._catalogLoading === true,
      live: layerState._liveCensus || null,
      count: layerState._count,
      lastUpdate: layerState._lastUpdate,
      error: layerState._lastError,
      loading: {
        active: layerState._geoLoading,
        loaded: Math.min(layerState._geoLoadDone, layerState._geoLoadTotal),
        total: layerState._geoLoadTotal,
      },
      // Ambient card tier telemetry (QA harnesses assert the fetch pacing —
      // minFrameFetchSpacingMs reads together with fetchMode: cold-fill bursts
      // legitimately reach ~250 ms, steady state stays >=1000 ms).
      ambientCards: {
        count: layerState._cardIds.size,
        limit: CCTV_AMBIENT_CARD_MAX,
        frameFetches: layerState._cardFetchCount,
        minFrameFetchSpacingMs: layerState._cardMinFetchSpacingMs,
        fetchMode: layerState._cardFetchMode,
        fetchesInFlight: layerState._cardFetchInFlightCount,
        // Item B QA seam: the hover-summoned pinned card, if any.
        hoverId: layerState._hoverCardId,
      },
      activeCameraId: activeId,
      activeCameraReselection: layerState._activeCameraReselection,
      activeCamera: active ? getPublicCameraState(active, activeId) : null,
      cameraIndex: cameraIndex(),
      summary: buildSummaryText(),
      // The same array until the next catalog load.
      packNotes: layerState._packNotes || [],
    };
    // The full per-camera state is built only when a subscriber reads it: a
    // catalog of tens of thousands would otherwise be rebuilt on every
    // progress tick for listeners that only want the active camera. It reads
    // the records live at that moment, and spreading or serializing the
    // payload builds it, so callers that want a count use `count`.
    let cameras = null;
    Object.defineProperty(payload, 'cameras', {
      enumerable: true,
      get() {
        cameras ??= layerState._records.map((record) =>
          getPublicCameraState(record, activeId),
        );
        return cameras;
      },
    });
    return payload;
  }

  /**
   * `{ id, city, name }` for the active camera, then each camera shown as an
   * icon and the best-ranked camera of each visible group. A whole catalog
   * would put tens of thousands of options in the DOM and slow every layout.
   * Consumers can compare the array by identity until the picker records or
   * active camera change.
   * @returns {{id: string, city: string, name: string}[]}
   */

  function cameraIndex() {
    const view = layerState._pickerRecords;
    const active = parts.selection.getActiveRecord();
    const cached = layerState._cameraIndexCache;
    if (cached?.view === view && cached.active === active) return cached.list;
    const records = active
      ? [active, ...view.filter((record) => record !== active)]
      : view;
    const list = records.map(({ camera }) => ({
      id: camera.id,
      city: camera.city,
      name: camera.name,
    }));
    layerState._cameraIndexCache = { view, active, list };
    return list;
  }

  /** Dispatches the current UI state to all registered subscriber callbacks. */

  function notifyListeners() {
    const payload = uiState();
    for (const callback of layerState._listeners) {
      try {
        callback(payload);
      } catch (error) {
        console.warn('[Data:CCTV] listener error:', error);
      }
    }
  }

  /**
   * Throttled notifyListeners for transient (mid-drag) calibration patches —
   * the panel re-render is DOM-heavy, so live gizmo drags publish state at
   * ≤10 Hz while the in-world geometry still tracks every processed move.
   */

  function notifyListenersThrottled() {
    const now = Date.now();
    if (now - layerState._lastTransientNotifyAt < 100) return;
    layerState._lastTransientNotifyAt = now;
    notifyListeners();
  }
  return {
    buildSummaryText,
    getPublicCameraState,
    activeFeed,
    uiState,
    notifyListeners,
    notifyListenersThrottled,
  };
}
