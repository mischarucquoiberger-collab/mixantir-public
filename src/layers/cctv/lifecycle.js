import { fromDegrees } from '../../geo/ellipsoid.js';
import { distance, dot } from '../../geo/vector.js';
import { canvasOf, findCamera, findGlobe } from '../../render/rendererOf.js';
import { viewshedColors, cameraHue } from '../../data/cctvViewshed.js';
import { CCTV_OVERLAY_SOURCE_ID } from '../../data/cctvCards.js';
import { GIZMO_ID_PREFIX } from '../../data/cctvGizmo.js';
import { inputFor } from '../../input/dispatcher.js';
import { liveSummaryFrom } from './catalog.js';
import {
  GROUND_PRIOR_INIT_WAIT_MS,
  CALIBRATION_RANGE_FLOOR_M,
  VIEW_MOTION_REFRESH_MS,
  VIEW_MOTION_MIN_MOVE_FRACTION,
  VIEW_MOTION_MIN_TURN_DEG,
  VIEW_MOTION_COST_FACTOR,
} from './policy.js';

const MIN_TURN_COS = Math.cos((VIEW_MOTION_MIN_TURN_DEG * Math.PI) / 180);

/**
 * SPEC 22.12: after a live answer whose census is not ready (`live.ready`
 * false: its fast pass still runs) the list is asked for again after these
 * waits, one per ask in a row (was 60 s, five times, on `live.complete`).
 */
export const LIVE_LIST_RECHECK_STEPS_MS = Object.freeze([
  4000, 10000, 25000, 60000, 60000, 60000,
]);
/** The longest of those waits. */
export const LIVE_LIST_RECHECK_MS = 60000;
/** At most this many later reads of a not-ready live list in a row. */
export const LIVE_LIST_RECHECK_MAX = LIVE_LIST_RECHECK_STEPS_MS.length;

/** The wait before later read number `count` (0-based) of a series, or null. */
export function liveRecheckStep(count) {
  const n = Number.isInteger(count) && count >= 0 ? count : 0;
  return n < LIVE_LIST_RECHECK_MAX ? LIVE_LIST_RECHECK_STEPS_MS[n] : null;
}
/** Otherwise the live list is asked for again after this (SPEC 22.9). */
export const LIVE_LIST_WATCH_MS = 240000;
/** A changed live list waiting for a quiet moment looks for one this often. */
export const LIVE_LIST_QUIET_LOOK_MS = 15000;
/**
 * The video of an active camera nobody picked went down: the live list is
 * asked for again this much later (the server first notes the dead stream).
 */
export const LIVE_LIST_DOWN_ASK_MS = 3000;
/** At most one such early ask in this long. */
export const LIVE_LIST_DOWN_ASK_GAP_MS = 30000;

export function createLifecycle({
  state: layerState,
  services,
  parts,
  source,
}) {
  const { activateCctvCameraFromWorldClick } = services.activation;
  const {
    resolvePickId,
    registerPickOwner,
    unregisterPickOwner,
    clickCard,
    registerClickClaim,
    unregisterClickClaim,
  } = services.picking;
  const { onFocusTargetAppear } = services.focus;
  const { releaseContinuousRender } = services.render;

  /**
   * The settled-view pass: thin the icons, queue the newly visible geometry,
   * reselect cards, and tell subscribers (the camera picker) when the shown
   * set changed since they were last told, including by motion passes.
   */
  function settleView() {
    const changed = parts.rendering.refreshHorizonCulling();
    noteViewPose();
    parts.geometryQueue.enqueueViewGeometry();
    parts.cards.refreshAmbientCards();
    if (changed || layerState._viewUnpublished) {
      layerState._viewUnpublished = false;
      parts.presentation.notifyListeners();
    }
  }

  /** Records the camera pose the last view pass ran at. */
  function noteViewPose() {
    const pose = findCamera(layerState._viewer)?.pose();
    if (!pose) return;
    layerState._viewPose = {
      position: pose.position,
      direction: pose.direction,
    };
  }

  /**
   * Whether the camera moved or turned enough since the last view pass to
   * change what is on screen. A camera that tracks or flies without settling
   * would otherwise rerun the full pass on every tick.
   */
  function viewPoseChanged() {
    const now = findCamera(layerState._viewer)?.pose();
    const pose = layerState._viewPose;
    if (!pose || !now) return true;
    // An eye with no geographic position (the earth's centre) has no height.
    const height = Math.max(1, Number.isFinite(now.height) ? now.height : 0);
    const moved = distance(now.position, pose.position);
    if (moved > height * VIEW_MOTION_MIN_MOVE_FRACTION) return true;
    return dot(now.direction, pose.direction) < MIN_TURN_COS;
  }

  function viewMotionTick() {
    if (!layerState._enabled) return;
    const now = performance.now();
    const pass = layerState._viewMotionPass;
    if (pass && now - pass.at < pass.ms * VIEW_MOTION_COST_FACTOR) return;
    if (!viewPoseChanged()) return;
    if (parts.rendering.refreshHorizonCulling())
      layerState._viewUnpublished = true;
    noteViewPose();
    parts.geometryQueue.enqueueViewGeometry();
    layerState._viewMotionPass = { at: now, ms: performance.now() - now };
  }

  function startViewMotionTimer() {
    if (layerState._viewMotionTimer) return;
    layerState._viewMotionTimer = setInterval(
      viewMotionTick,
      VIEW_MOTION_REFRESH_MS,
    );
  }

  function stopViewMotionTimer() {
    clearInterval(layerState._viewMotionTimer);
    layerState._viewMotionTimer = 0;
  }

  /**
   * Listen for the camera's moves on the viewer's camera port: hover picking
   * pauses while it moves, and the view pass reruns on an interval until the
   * move ends, then once more. A re-init against a new viewer moves the
   * listeners to its camera; one against the same viewer keeps them.
   */
  function attachViewListeners() {
    const globe = findGlobe(layerState._viewer);
    if (layerState._surfaceListenerGlobe !== globe) {
      layerState._surfaceListener?.();
      layerState._surfaceListener = null;
      layerState._surfaceListenerGlobe = globe;
    }
    if (!layerState._surfaceListener && globe?.on) {
      // Refresh drawn heights when terrain finishes loading or the surface changes.
      let version = globe.surfaceVersion?.();
      let terrainPending = globe.isSettled?.('terrain') === false ? 1 : 0;
      layerState._surfaceListener = globe.on('progress', (progress) => {
        const next = globe.surfaceVersion?.();
        const loaded = progress?.terrainPending === 0 && terrainPending !== 0;
        const swapped = next !== version;
        version = next;
        terrainPending = progress?.terrainPending ?? terrainPending;
        if (
          (loaded || swapped) &&
          layerState._enabled &&
          !layerState._cameraMoving
        )
          settleView();
      });
    }
    const viewCamera = findCamera(layerState._viewer);
    if (
      layerState._viewListenerCamera &&
      layerState._viewListenerCamera !== viewCamera
    ) {
      layerState._horizonCullListener?.();
      layerState._moveStartListener?.();
      layerState._horizonCullListener = null;
      layerState._moveStartListener = null;
      layerState._cameraMoving = false;
    }
    layerState._viewListenerCamera = viewCamera;
    if (!layerState._horizonCullListener && viewCamera) {
      // Ambient cards piggyback the same settle event: moveEnd-driven
      // reselection only, never per frame (refreshAmbientCards no-ops while
      // the layer is disabled).
      layerState._horizonCullListener = viewCamera.on('moveEnd', () => {
        layerState._cameraMoving = false;
        stopViewMotionTimer();
        parts.navigation.reopenNearestCamera();
        settleView();
      });
    }
    if (!layerState._moveStartListener && viewCamera) {
      // Item B: hover picking pauses while the camera is in motion. A long
      // move (cockpit flight, a drag) never settles, so the view pass also
      // reruns on an interval until it does.
      layerState._moveStartListener = viewCamera.on('moveStart', () => {
        layerState._cameraMoving = true;
        // enable() starts it for a move already under way.
        if (layerState._enabled) startViewMotionTimer();
      });
    }
  }

  /** Drop the move listeners; nothing reports the end of a move after it. */
  function detachViewListeners() {
    layerState._surfaceListener?.();
    layerState._surfaceListener = null;
    layerState._surfaceListenerGlobe = null;
    layerState._horizonCullListener?.();
    layerState._horizonCullListener = null;
    layerState._moveStartListener?.();
    layerState._moveStartListener = null;
    layerState._cameraMoving = false;
    layerState._viewListenerCamera = null;
    stopViewMotionTimer();
  }

  /**
   * The layer's one `visibilitychange` listener (P6): the cards first, then
   * the monitor plane's live-video supervisor. Either part may lack the
   * method (tests build parts by hand).
   */
  function handleVisibilityChange() {
    parts.cards?.handleVisibilityChange?.();
    parts.projection?.handleVisibilityChange?.();
    liveWatchVisibilityChange();
  }

  /** Resets all module-scoped runtime state to initial values. */

  function clearRuntimeState() {
    parts.geometryQueue.stopGeometryLoadQueue();
    stopViewMotionTimer();
    // Idempotent — also covers a re-init without a prior destroy().
    parts.cards.teardownAmbientCards();
    parts.projection.clearProjectionOverlay();
    // An activation probe still to answer lands on none of these records.
    for (const record of layerState._records || [])
      if (record) record.probeToken = (record.probeToken || 0) + 1;
    layerState._records = [];
    layerState._recordById = new Map();
    layerState._viewRecords = [];
    layerState._pickerRecords = [];
    layerState._cameraIndexCache = null;
    layerState._coverageVisibleIds = new Set();
    layerState._neighborCountCache = null;
    layerState._coverageCohort = null;
    layerState._viewUnpublished = false;
    layerState._viewPose = null;
    layerState._viewMotionPass = null;
    layerState._healthById = new Map();
    // The quiet health read after a settled picture (health.js) belongs to
    // this layer run: a destroy or a re-init lets it go.
    clearTimeout(layerState._healthFollowUpTimer);
    layerState._healthFollowUpTimer = 0;
    stopLiveRecheck();
    layerState._count = 0;
    layerState._lastUpdate = null;
    layerState._lastHealthSyncAt = 0;
    layerState._lastError = null;
    layerState._lastFocusStyleAt = 0;
    layerState._activeFocusStyleCount = 0;
    // Task 5: the applied-regime tracker is record-set-scoped — a fresh init
    // recomputes it against the then-current scene.
    layerState._lastAppliedRegime = null;
  }

  /**
   * Ends the live list watch (SPEC 22.9): the next ask, an ask in flight,
   * the look for a quiet moment and the watch on the active video. Disable,
   * destroy, a LIVE ONLY change and every reload or init stop it.
   */
  function stopLiveRecheck() {
    clearTimeout(layerState._liveRecheckTimer);
    layerState._liveRecheckTimer = 0;
    layerState._liveWatchDue = false;
    layerState._liveRecheckAbort?.abort();
    layerState._liveRecheckAbort = null;
    clearTimeout(layerState._liveQuietTimer);
    layerState._liveQuietTimer = 0;
    layerState._liveListStale = false;
    unwatchActiveVideo();
  }

  /** Whether the page is hidden (a hidden page asks nothing). */
  function pageHidden() {
    return (
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
    );
  }

  /** The ids of a list answer's cameras, as strings. */
  function sourceIdSet(sources) {
    const ids = new Set();
    for (const entry of Array.isArray(sources) ? sources : [])
      if (entry?.id != null) ids.add(String(entry.id));
    return ids;
  }

  /** Whether an answer holds the same cameras as the loaded list. */
  function sameCameraSet(sources) {
    const loaded = layerState._loadedSourceIds;
    const next = sourceIdSet(sources);
    if (!(loaded instanceof Set) || loaded.size !== next.size) return false;
    for (const id of next) if (!loaded.has(id)) return false;
    return true;
  }

  /**
   * Whether the person chose a camera (or cleared one) since enable opened
   * on its own: then a grown live list is not loaded under them.
   */
  function cameraPicked() {
    return (
      (!!layerState._activeCameraId && !layerState._openingCameraProvisional) ||
      layerState._autoHopSuspended === true
    );
  }

  /**
   * SPEC 22.8 rule 2: `catalogLoading` (uiState) is true from the moment a
   * list read starts (every init, so the first one and every reload, with
   * the server's wait) until the records are in place; the listeners are
   * told at both edges. The token keeps an older init (aborted by a re-init)
   * from ending a newer one's loading.
   * @returns {object} The token to end this loading with.
   */
  function beginCatalogLoading() {
    const token = {};
    layerState._catalogLoadingToken = token;
    if (layerState._catalogLoading !== true) {
      layerState._catalogLoading = true;
      parts.presentation.notifyListeners();
    }
    return token;
  }

  /** Ends the loading `token` began, unless a newer read owns it now. */
  function endCatalogLoading(token) {
    if (layerState._catalogLoadingToken !== token) return;
    layerState._catalogLoadingToken = null;
    if (layerState._catalogLoading !== true) return;
    layerState._catalogLoading = false;
    parts.presentation.notifyListeners();
  }

  /**
   * Whether the live list watch runs (SPEC 22.9): the layer is on with a
   * live list loaded, LIVE ONLY is still on, and no reload or init runs.
   */
  function liveWatchOn() {
    return (
      !!layerState._viewer &&
      layerState._enabled === true &&
      layerState._liveOnly === true &&
      layerState._loadedLiveOnly === true &&
      !layerState._initInFlight &&
      !layerState._catalogReload
    );
  }

  /** Whether the next ask is one of a not-ready series (SPEC 22.12). */
  function inRecheckSeries() {
    return (
      layerState._liveLastReady === false &&
      liveRecheckStep(layerState._liveRecheckCount || 0) !== null
    );
  }

  /**
   * The wait before the next ask: after a not-ready answer the series'
   * next step (4, 10, 25, 60, 60, 60 s), otherwise LIVE_LIST_WATCH_MS.
   */
  function liveWatchDelay() {
    return inRecheckSeries()
      ? liveRecheckStep(layerState._liveRecheckCount || 0)
      : LIVE_LIST_WATCH_MS;
  }

  /**
   * SPEC 22.9 (the list stays true while the app is open): with the layer on,
   * LIVE ONLY on and the page visible, the live list is asked for again
   * (liveWatchDelay after the last answer); the request also keeps the
   * server's census rechecking. Arms the next ask; an ask in flight arms its
   * own when it lands.
   */
  function armLiveRecheck() {
    clearTimeout(layerState._liveRecheckTimer);
    layerState._liveRecheckTimer = 0;
    layerState._liveWatchDue = false;
    if (!liveWatchOn()) return;
    watchActiveVideo();
    if (layerState._liveRecheckAbort) return;
    const delay = liveWatchDelay();
    layerState._liveWatchDelay = delay;
    layerState._liveRecheckTimer = setTimeout(liveWatchFallsDue, delay);
    layerState._liveRecheckTimer?.unref?.();
  }

  /** The next ask fell due: asked now, or when a hidden page is shown again. */
  function liveWatchFallsDue() {
    layerState._liveRecheckTimer = 0;
    if (!liveWatchOn()) return;
    if (pageHidden()) {
      layerState._liveWatchDue = true;
      return;
    }
    void askLiveListAgain();
  }

  /**
   * The page was shown again: an ask whose wait ran out meanwhile is made at
   * once, and a changed list waiting for a quiet moment looks at once.
   */
  function liveWatchVisibilityChange() {
    if (pageHidden() || !liveWatchOn() || layerState._liveRecheckAbort) return;
    const since = Date.now() - (layerState._liveListAnsweredAt || 0);
    if (layerState._liveWatchDue || since >= liveWatchDelay()) {
      void askLiveListAgain();
      return;
    }
    if (!layerState._liveRecheckTimer) armLiveRecheck();
    if (layerState._liveListStale) lookForQuietMoment();
  }

  /**
   * Whether loading another list now disturbs nobody (SPEC 22.9). Never
   * while a live wall is open. Otherwise when no camera is active, or the
   * active camera's video is down. A stream playing or connecting in the
   * viewer (any other state, also no runtime yet) is restarted by a reload
   * at most once (SPEC 22.12): only when nobody picked that camera (the
   * opening camera), the loaded list came from a not-ready answer and the
   * latest answer is ready (the cold start's completion). Once a ready list
   * is loaded, a playing camera is never restarted for a routine change.
   * `_liveCensus` is the loaded answer's summary; `_liveLastReady` already
   * holds the latest ask's answer.
   */
  function liveListQuiet() {
    if (layerState._liveWallOpen === true) return false;
    const activeId = layerState._activeCameraId;
    if (!activeId) return true;
    const liveState =
      layerState._recordById?.get(activeId)?.projection?.liveState;
    if (liveState === 'down' || liveState === 'retrying') return true;
    return (
      !cameraPicked() &&
      layerState._liveCensus?.ready === false &&
      layerState._liveLastReady === true
    );
  }

  /** A changed list waits: it looks for a quiet moment every 15 s. */
  function armQuietLook() {
    clearTimeout(layerState._liveQuietTimer);
    layerState._liveQuietTimer = 0;
    if (!layerState._liveListStale || !liveWatchOn()) return;
    layerState._liveQuietTimer = setTimeout(
      lookForQuietMoment,
      LIVE_LIST_QUIET_LOOK_MS,
    );
    layerState._liveQuietTimer?.unref?.();
  }

  /**
   * One look for a quiet moment: then the list is asked for again (that
   * fresh answer is loaded if its set still differs). A hidden page waits
   * to be shown again.
   */
  function lookForQuietMoment() {
    clearTimeout(layerState._liveQuietTimer);
    layerState._liveQuietTimer = 0;
    if (!layerState._liveListStale || !liveWatchOn() || pageHidden()) return;
    if (!layerState._liveRecheckAbort && liveListQuiet()) {
      void askLiveListAgain();
      return;
    }
    armQuietLook();
  }

  /** The active camera's id while its video is down or retrying, else null. */
  function activeVideoDown() {
    const activeId = layerState._activeCameraId;
    if (!activeId) return null;
    const liveState =
      layerState._recordById?.get(activeId)?.projection?.liveState;
    return liveState === 'down' || liveState === 'retrying' ? activeId : null;
  }

  /**
   * While the live list watch runs, the lifecycle listens to the layer's
   * notifications (projection.js tells them of every live state change), so
   * the stream of a camera nobody picked that goes down is not left on the
   * panel's LIVE VIDEO UNAVAILABLE until the next routine ask. One listener
   * at a time; stopLiveRecheck removes it.
   */
  function watchActiveVideo() {
    if (layerState._liveDownListener) return;
    const listener = () => noteActiveVideo();
    layerState._liveDownListener = listener;
    layerState._liveDownSeen = activeVideoDown();
    layerState._listeners?.add(listener);
  }

  /** Ends that listening and an early ask still to come. */
  function unwatchActiveVideo() {
    clearTimeout(layerState._liveDownTimer);
    layerState._liveDownTimer = 0;
    if (layerState._liveDownListener)
      layerState._listeners?.delete(layerState._liveDownListener);
    layerState._liveDownListener = null;
    layerState._liveDownSeen = null;
  }

  /**
   * Runs on every notification, so it only compares: when the active
   * camera's video has just gone down or begun retrying, nobody picked that
   * camera, and the page is visible, the live list is asked for again
   * LIVE_LIST_DOWN_ASK_MS later, at most once per LIVE_LIST_DOWN_ASK_GAP_MS.
   * The usual rules then decide (askLiveListAgain): an answer without that
   * camera differs, the moment is quiet since its video is down, and the
   * list reloads. A camera the person picked keeps its own retries.
   */
  function noteActiveVideo() {
    const down = activeVideoDown();
    const seen = layerState._liveDownSeen;
    layerState._liveDownSeen = down;
    if (!down || down === seen) return;
    if (cameraPicked() || !liveWatchOn() || pageHidden()) return;
    const now = Date.now();
    const last = layerState._liveDownAskAt;
    if (typeof last === 'number' && now - last < LIVE_LIST_DOWN_ASK_GAP_MS)
      return;
    layerState._liveDownAskAt = now;
    clearTimeout(layerState._liveDownTimer);
    layerState._liveDownTimer = setTimeout(
      askAfterVideoDown,
      LIVE_LIST_DOWN_ASK_MS,
    );
    layerState._liveDownTimer?.unref?.();
  }

  /**
   * The early ask, unless someone picked a camera or the video came back.
   * An ask still in flight may hold the dead camera: this one follows it.
   */
  function askAfterVideoDown() {
    layerState._liveDownTimer = 0;
    if (cameraPicked() || !activeVideoDown()) return;
    if (layerState._liveRecheckAbort) {
      layerState._liveDownTimer = setTimeout(
        askAfterVideoDown,
        LIVE_LIST_DOWN_ASK_MS,
      );
      layerState._liveDownTimer?.unref?.();
      return;
    }
    void askLiveListAgain();
  }

  /**
   * One ask of the live list (see armLiveRecheck). The same set of cameras
   * does nothing; another set is loaded in place when that disturbs nobody
   * (liveListQuiet), otherwise the list is marked stale and waits for such
   * a moment. One answer starts at most one reload, and never while
   * another reload or an init runs.
   */
  async function askLiveListAgain() {
    if (!liveWatchOn() || pageHidden() || layerState._liveRecheckAbort) return;
    clearTimeout(layerState._liveRecheckTimer);
    layerState._liveRecheckTimer = 0;
    layerState._liveWatchDue = false;
    clearTimeout(layerState._liveQuietTimer);
    layerState._liveQuietTimer = 0;
    // An ask after a not-ready answer counts toward the cap in a row.
    if (inRecheckSeries())
      layerState._liveRecheckCount = (layerState._liveRecheckCount || 0) + 1;
    const abort = new AbortController();
    layerState._liveRecheckAbort = abort;
    let data = null;
    let failed = false;
    try {
      data = await source.getCatalog({
        signal: abort.signal,
        liveOnly: true,
      });
    } catch {
      failed = true;
    } finally {
      if (layerState._liveRecheckAbort === abort)
        layerState._liveRecheckAbort = null;
    }
    // Stopped meanwhile: a LIVE ONLY change, disable, destroy, a re-init.
    if (abort.signal.aborted || !liveWatchOn()) return;
    layerState._liveListAnsweredAt = Date.now();
    // A read that failed is no answer: the next one follows on the series,
    // as after a not-ready answer (within its cap).
    if (failed || !Array.isArray(data?.sources)) {
      layerState._liveLastReady = false;
      armLiveRecheck();
      armQuietLook();
      return;
    }
    const summary = liveSummaryFrom(data?.live);
    layerState._liveLastComplete = summary?.complete !== false;
    layerState._liveLastReady = summary?.ready !== false;
    if (layerState._liveLastReady) layerState._liveRecheckCount = 0;
    // A loaded list that could not be read is replaced by the answer even
    // when the set is the same (empty): the panel's note follows it.
    if (
      sameCameraSet(data.sources) &&
      layerState._liveListReadFailed !== true
    ) {
      layerState._liveListStale = false;
      armLiveRecheck();
      return;
    }
    if (liveListQuiet()) {
      // The reload's enable arms the next ask.
      layerState._prefetchedCatalog = { liveOnly: true, data, at: Date.now() };
      void reloadCatalog({ recheck: true });
      return;
    }
    layerState._liveListStale = true;
    armLiveRecheck();
    armQuietLook();
  }

  /**
   * Reloads the camera list in place after a LIVE ONLY change (SPEC 22.4):
   * the same viewer, the layer on again when it was on, the active camera
   * kept when the new list has it. The old list's loops, cards, wall
   * pictures, projection and coverage are released first (disable, then the
   * coverage entities), and init's own re-init path builds the new records.
   * A change while a reload is still loading ends with the last choice: the
   * read asks again (catalog.js), or a later reload follows this one while
   * it keeps what the first change saw.
   * @param {{recheck?: boolean}} [options]
   * @returns {Promise<boolean>} Whether this reload finished the chain.
   */
  async function reloadCatalog({ recheck = false } = {}) {
    const viewer = layerState._viewer;
    if (!viewer) return false;
    const pending = layerState._catalogReload;
    const reload = pending ?? {
      enabled: layerState._enabled,
      activeCameraId: layerState._activeCameraId,
      openingProvisional: layerState._openingCameraProvisional,
      autoHopSuspended: layerState._autoHopSuspended,
    };
    stopLiveRecheck();
    // Marked before the switch-off for the load, so its notification reads
    // the layer as on (uiState) and the panel does not fold shut.
    layerState._catalogReload = reload;
    if (!pending && reload.enabled) methods.disable();
    parts.geometry?.destroyCoverageEntities?.();
    try {
      await methods.init(viewer, { recheck });
    } catch (error) {
      if (layerState._catalogReload !== reload) return false;
      if (error?.name === 'AbortError') return false;
      layerState._catalogReload = null;
      layerState._lastError = String(error?.message || error);
      parts.presentation.notifyListeners();
      return false;
    }
    if (layerState._catalogReload !== reload) return false;
    // Read with an older choice: init has queued the next reload.
    if (
      typeof layerState._loadedLiveOnly === 'boolean' &&
      layerState._loadedLiveOnly !== (layerState._liveOnly === true)
    )
      return false;
    layerState._catalogReload = null;
    // SPEC 22.9: a camera picked in the new list while it loaded stays; the
    // earlier camera comes back only when none is active after the load.
    const pickedMeanwhile = !!layerState._activeCameraId;
    const kept =
      !pickedMeanwhile &&
      reload.activeCameraId &&
      layerState._recordById.has(reload.activeCameraId);
    if (kept) {
      layerState._activeCameraId = reload.activeCameraId;
      layerState._openingCameraProvisional = reload.openingProvisional;
      layerState._autoHopSuspended = reload.autoHopSuspended;
    }
    // The person had cleared the camera: the reload opens none.
    const keepNone =
      !pickedMeanwhile &&
      !reload.activeCameraId &&
      reload.autoHopSuspended === true;
    if (keepNone) layerState._autoHopSuspended = true;
    if (reload.enabled && layerState._viewer === viewer) {
      layerState._reloadKeepsNone = keepNone;
      try {
        methods.enable();
      } finally {
        layerState._reloadKeepsNone = false;
      }
    } else parts.presentation.notifyListeners();
    return true;
  }

  /**
   * A LIVE ONLY change from setParams. While the list is being read the read
   * asks again; while init is past its read, init reloads when it ends;
   * otherwise the list reloads now. Before the first init nothing is read.
   * @param {boolean} liveOnly
   * @returns {boolean} Whether the choice changed.
   */
  function setLiveOnly(liveOnly) {
    const next = liveOnly !== false;
    if ((layerState._liveOnly === true) === next) return false;
    layerState._liveOnly = next;
    stopLiveRecheck();
    // The warm ask before the first start follows the choice (SPEC 22.12).
    parts.warm?.liveOnlyChanged?.(next);
    if (layerState._catalogRequest) {
      if (layerState._catalogRequest.liveOnly !== next)
        layerState._catalogRequest.abort();
      return true;
    }
    if (layerState._initInFlight) return true;
    if (layerState._viewer && layerState._loadedLiveOnly !== next)
      void reloadCatalog();
    return true;
  }

  /** After init: a list read with an older choice is reloaded at once. */
  function reloadIfStale() {
    if (
      !layerState._viewer ||
      layerState._initInFlight ||
      typeof layerState._loadedLiveOnly !== 'boolean' ||
      layerState._loadedLiveOnly === (layerState._liveOnly === true)
    )
      return;
    void reloadCatalog();
  }

  const methods = {
    /**
     * Initializes the CCTV layer: loads camera sources, builds the catalog,
     * restores calibration from localStorage, creates camera icons, sets up click
     * handling, and performs initial health sync. Coverage entities stay lazy.
     * @param {object} viewer - The viewer.
     * @param {{recheck?: boolean}} [options] - `recheck`: this read is a
     *   later read of an incomplete live list; it keeps that series' count.
     */
    async init(viewer, { recheck = false } = {}) {
      layerState._initInFlight = (layerState._initInFlight || 0) + 1;
      let loadingToken = null;
      try {
        layerState._sourceAbort?.abort();
        const sourceAbort = new AbortController();
        layerState._sourceAbort = sourceAbort;
        if (typeof document !== 'undefined')
          document.addEventListener('visibilitychange', handleVisibilityChange);
        layerState._viewer = viewer;
        clearRuntimeState();
        layerState._enabled = false;
        layerState._activeCameraId = null;
        layerState._autoHopSuspended = false;
        layerState._openingCameraProvisional = false;
        layerState._lastHopAt = 0;
        layerState._lastViewContext = '';
        layerState._calibrationById = parts.calibration.loadCalibrationStore();
        if (!recheck) layerState._liveRecheckCount = 0;

        parts.rendering.createCameraIcons(layerState._viewer);

        loadingToken = beginCatalogLoading();
        layerState._listAnsweredAt = 0;
        const sources = await parts.catalog.loadCameraSources();
        // What the live list watch compares its answers with (SPEC 22.9).
        layerState._loadedSourceIds = sourceIdSet(sources);
        layerState._liveLastComplete =
          layerState._liveCensus?.complete !== false;
        // A live list that could not be read counts as not ready: it is
        // asked again on the series (SPEC 22.12).
        layerState._liveLastReady =
          layerState._liveCensus?.ready !== false &&
          layerState._liveListReadFailed !== true;
        if (layerState._liveLastReady) layerState._liveRecheckCount = 0;
        // When the answer was made (a kept one keeps its own time).
        layerState._liveListAnsweredAt =
          layerState._listAnsweredAt || Date.now();
        const catalogFromSources =
          parts.catalog.buildCatalogFromSources(sources);
        // LIVE ONLY never shows the sample cameras (SPEC 22.4): an empty live
        // list stays empty and the panel says why.
        const catalog = catalogFromSources.length
          ? catalogFromSources
          : layerState._loadedLiveOnly === true
            ? []
            : parts.catalog.seedCatalog();

        // Viewshed color identity (design §3a): golden-angle hue over the
        // id-SORTED catalog index — deterministic across sessions for a stable
        // catalog, maximally separated for neighboring cameras.
        const hueIndexById = new Map(
          catalog
            .map((camera) => camera.id)
            .sort()
            .map((id, index) => [id, index]),
        );

        for (const camera of catalog) {
          const savedEntry = layerState._calibrationById.get(camera.id);
          if (savedEntry) {
            // Entries saved before the range floor dropped (no rangeFloorM)
            // keep their effective range by re-basing rangeScale once.
            const values =
              savedEntry.rangeFloorM === CALIBRATION_RANGE_FLOOR_M
                ? savedEntry.values
                : parts.calibration.migrateRangeScaleForFloor(
                    savedEntry.values,
                    camera.rangeM,
                  );
            savedEntry.values = values;
            savedEntry.rangeFloorM = CALIBRATION_RANGE_FLOOR_M;
            camera.calibration = parts.calibration.normalizeCalibration(values);
            camera.calSource = savedEntry.source;
          }
          parts.model.ensureCameraPose(camera);
        }

        // Task 5 (height-datum fix): batch ALL camera coords through the Re:Earth
        // ellipsoidal ground-prior resolver (network-cached — NOT a scene query;
        // the catalog's orthometric groundElevationM feeds the geoid fallback
        // chain). Bounded wait: a warm proxy cache resolves in milliseconds, so
        // records are normally built WITH their prior (correct first paint in
        // every regime); a cold/slow upstream loses the race and the batch
        // applies post-hoc via applyLateGroundPriors instead of hanging init.
        const priorsPromise = parts.ground.resolveGroundPriors(catalog);
        const priors = await Promise.race([
          priorsPromise,
          new Promise((resolve) =>
            setTimeout(() => resolve(null), GROUND_PRIOR_INIT_WAIT_MS),
          ),
        ]);
        sourceAbort.signal.throwIfAborted();

        for (let i = 0; i < catalog.length; i++) {
          const camera = catalog[i];
          // Ellipsoidal ground prior (or null while the batch is still in
          // flight). Geometry falls back to the catalog value only until the
          // batch lands.
          const groundPrior = priors?.[i] || null;
          // Cheap first-pass altitude from the ellipsoidal prior (catalog value
          // only as the pre-prior fallback) — the staggered geometry queue
          // refines with sampled tile heights after enable so the init path
          // never raycasts the scene once per camera.
          const priorGround = Number.isFinite(groundPrior?.ellipsoid)
            ? groundPrior.ellipsoid
            : Number(camera.groundElevationM) || 0;
          camera.absoluteHeightM = priorGround + camera.mountHeightM;
          const position = fromDegrees(
            camera.lon,
            camera.lat,
            camera.absoluteHeightM,
          );
          const record = {
            camera,
            position,
            coverageEntities: [],
            projection: null,
            // Task 5 (height-datum fix): regime-aware ground resolution state.
            //   groundPrior — { ellipsoid, source } from the Re:Earth batch, or
            //     drawn-terrain with its read conditions for an unanswered camera.
            //   groundResolved  — PER-REGIME one-shot latch (regime key →
            //     boolean): true once this record's resolution completed for that
            //     regime; such records are excluded from the completion pass so
            //     their geometry freezes. Re-armed only on a genuine pose change,
            //     explicit user select/move, or a surface-regime change — never
            //     on the 10s timer.
            //   groundSamples   — PER-REGIME resolved ground (regime key →
            //     metres): the accepted one-shot scene sample in google-3d, the
            //     mirrored prior in terrain-globe. Kept across re-arms as the
            //     "has ever resolved" memory for the B9c mid-stream guard.
            //   frustumPositions — cached Cartesians for pure recomputes (so
            //     plane placement never re-derives geometry it already has).
            groundPrior,
            groundResolved: {},
            groundSamples: {},
            frustumGeometry: null,
            frustumPositions: null,
            // §9.1 activation obstruction probe result: effective-range clamp so
            // the far-cap plane never clips into the tiles. Null = unclamped.
            // Reset + re-probed on every activation; cleared when the user takes
            // the range slider (slider overrides the clamp).
            probeClampRangeM: null,
            // Viewshed (design §3a/§3b): per-camera color identity + the volume
            // primitive handle (exists only in viewshed mode for the visible set).
            viewshedColors: viewshedColors(
              cameraHue(hueIndexById.get(camera.id) ?? 0),
            ),
            viewshedVolume: null,
            viewshedActiveTint: false,
          };
          layerState._records.push(record);
          layerState._recordById.set(camera.id, record);
          parts.rendering.addCameraIcon(record);
        }

        layerState._count = layerState._records.length;
        // The records are in place: the list is no longer loading.
        endCatalogLoading(loadingToken);
        // No camera is picked here: enable() opens on the one nearest the
        // viewer, unless restored params selected one first.

        // Task 5: if the prior batch lost init's bounded race, apply it post-hoc
        // when it lands (pure recomputes — applyLateGroundPriors guards against
        // a torn-down/re-inited catalog).
        if (!priors) {
          const initRecords = layerState._records.slice();
          priorsPromise
            .then((late) => {
              if (late) parts.ground.applyLateGroundPriors(initRecords, late);
            })
            .catch(() => {});
        }

        // Task 5: track the surface regime the initial geometry was computed for
        // and listen for map-stack changes (main.js re-dispatches
        // MapStackController.onChange as this CustomEvent). The handler compares
        // regimes itself, so 'switching'/'error' emissions and same-regime stack
        // swaps (bing→osm) no-op.
        layerState._lastAppliedRegime = parts.ground.currentSurfaceRegime();
        if (!layerState._mapStackListener && typeof window !== 'undefined') {
          layerState._mapStackListener = () =>
            parts.ground.handleMapStackChanged();
          window.addEventListener(
            'gev:map-stack-changed',
            layerState._mapStackListener,
          );
        }

        // Field-test fix (2026-07-06): horizon-cull on camera settle (pairs with
        // the icons' always-on-top drawing) + one initial pass so the
        // first paint is already culled.
        attachViewListeners();
        // A resize or rotation changes what is on screen without moving the
        // camera.
        const canvas = canvasOf(layerState._viewer);
        if (layerState._viewResizeCanvas !== canvas) {
          // A re-init against a new viewer observes its canvas instead.
          layerState._viewResizeObserver?.disconnect();
          layerState._viewResizeObserver = null;
          layerState._viewResizeCanvas = null;
        }
        if (
          !layerState._viewResizeObserver &&
          typeof ResizeObserver === 'function' &&
          canvas
        ) {
          let frame = 0;
          layerState._viewResizeObserver = new ResizeObserver(() => {
            if (frame || !layerState._enabled) return;
            frame = requestAnimationFrame(() => {
              frame = 0;
              if (layerState._enabled) settleView();
            });
          });
          layerState._viewResizeObserver.observe(canvas);
          layerState._viewResizeCanvas = canvas;
        }
        parts.rendering.refreshHorizonCulling();

        const input = inputFor(layerState._viewer);
        layerState._clickSubscription?.();
        const unsubscribeClick = parts.selection.bindCctvWorldClickGesture(
          input,
          (event) => {
            if (!layerState._enabled) return;
            const picked = event.topHit;
            // The card or label painted on top takes the click, read once per
            // click so every layer agrees: a live card of ours acts whatever
            // is drawn under it; another layer's is that layer's click.
            const top = clickCard?.(event) ?? null;
            if (top && top.sourceId !== CCTV_OVERLAY_SOURCE_ID) return;
            if (top) {
              // A card of ours that is going away is still not the scene.
              if (layerState._recordById.has(top.entryId))
                activateCctvCameraFromWorldClick(
                  top.entryId,
                  parts.selection.setActiveCamera,
                );
              return;
            }
            const cameraId = parts.selection.extractPickedCameraId(
              event.drawHit ?? null,
            );
            if (cameraId) {
              activateCctvCameraFromWorldClick(
                cameraId,
                parts.selection.setActiveCamera,
              );
              return;
            }
            // Any identified scene object owns this click even if its layer
            // does not register a shared pick predicate. This keeps selectable
            // siblings ahead of the CCTV selection while ID-less globe, terrain
            // and tile surfaces remain eligible for empty-space deselection.
            if (resolvePickId(picked) !== null) return;
            if (
              parts.selection.cctvEmptyClickDeselects(picked, {
                activeCameraId: layerState._activeCameraId,
                calibrationMode: layerState._calibrationMode,
              })
            ) {
              parts.selection.deactivateActiveCamera();
            }
          },
        );
        // Item B: hover summons a card on a cardless camera icon.
        const unsubscribeHover = input.onPointer('move', (movement) =>
          parts.hover.handleHoverMove(movement?.endPosition),
        );
        layerState._clickSubscription = () => {
          unsubscribeClick();
          unsubscribeHover();
        };

        await parts.health.syncHealthState(true);
        // Health ranks crowded cells: thin again now that it has arrived (a
        // no-op unless enable() ran while health was loading).
        if (parts.rendering.refreshHorizonCulling()) {
          parts.geometryQueue.enqueueViewGeometry();
          parts.cards.refreshAmbientCards();
        }
        parts.rendering.refreshCoverageStyles();
        parts.presentation.notifyListeners();
        console.log(
          '[Data:CCTV] Initialized with',
          layerState._count,
          'cameras',
        );
      } finally {
        layerState._initInFlight -= 1;
        // An abort or a failure ends this run's loading too.
        endCatalogLoading(loadingToken);
      }
      armLiveRecheck();
      // LIVE ONLY changed after the read: the list follows the last choice.
      if (
        typeof layerState._loadedLiveOnly === 'boolean' &&
        layerState._loadedLiveOnly !== (layerState._liveOnly === true)
      )
        setTimeout(reloadIfStale, 0);
    },

    /**
     * Enables the layer: shows entities, starts the projection loop, and kicks
     * the staggered geometry-load queue. Heavy work (per-camera ground
     * sampling) is deferred/batched so the frame budget never collapses at
     * enable time.
     */
    enable() {
      // Mid-reload the new list is not built yet: it opens when it is.
      if (layerState._catalogReload) {
        layerState._catalogReload.enabled = true;
        parts.presentation.notifyListeners();
        return;
      }
      layerState._enabled = true;
      if (
        layerState._records.some(
          (record) => record.camera.cityId === 'warendorf',
        )
      )
        services.credits?.showOsmCredit?.(layerState._viewer, 'cctv');
      layerState._lastUpdate = Date.now();
      // Pick-ownership (H2): camera icons use the camera id directly;
      // coverage polyline entities use `cctv-<cameraId>-<role>` entity ids.
      registerPickOwner('cctv', (pickedId) => {
        if (layerState._recordById.has(pickedId)) return true;
        if (
          typeof pickedId === 'string' &&
          pickedId.startsWith(GIZMO_ID_PREFIX)
        )
          return true;
        const coverage =
          /^cctv-(.+)-(?:ray-tl|ray-tr|ray-br|ray-bl|cap|plane|plane-label)$/.exec(
            pickedId,
          );
        return Boolean(coverage && layerState._recordById.has(coverage[1]));
      });
      registerClickClaim?.('cctv', parts.selection.countClickCard);
      if (
        !layerState._activeCameraId &&
        layerState._records.length &&
        layerState._reloadKeepsNone !== true
      ) {
        layerState._activeCameraId = parts.navigation.openingCameraId();
        layerState._autoHopSuspended = false;
        layerState._openingCameraProvisional = true;
      }
      const activeRecord = parts.selection.getActiveRecord();
      if (activeRecord) {
        parts.projection.ensureProjectionRuntime(activeRecord);
        parts.frames.refreshProjectionImage(activeRecord, true);
      }
      parts.rendering.refreshHorizonCulling();
      // Re-enabled mid-flight: moveStart has already fired.
      if (layerState._cameraMoving) startViewMotionTimer();
      parts.geometryQueue.startGeometryLoadQueue();
      parts.rendering.refreshCoverageStyles();
      parts.projection.startProjectionLoop();
      // The projection loop self-stops when idle; a focus target appearing
      // (user starts tracking a contact) is the one edge it can't see while
      // stopped, so re-arm on it. Removed on disable.
      layerState._removeFocusAppearListener?.();
      layerState._removeFocusAppearListener = onFocusTargetAppear(() =>
        parts.projection.startProjectionLoop(),
      );
      // Ambient card tier: shared host source + policy-gated frame pacer + the
      // initial selection pass (moveEnd drives every later reselection).
      layerState._cctvOverlayHost.setVisible(CCTV_OVERLAY_SOURCE_ID, true);
      parts.cards.startCardFrameLoop();
      parts.cards.refreshAmbientCards();
      parts.presentation.notifyListeners();
      armLiveRecheck();
    },

    /** Disables the layer: hides entities, stops the projection loop and load queue. */
    disable() {
      // Mid-reload the layer is already off for the load: this is the
      // person's choice. The reload's own switch-off (the layer still on)
      // keeps the reload's `enabled`.
      if (layerState._catalogReload && !layerState._enabled)
        layerState._catalogReload.enabled = false;
      services.credits?.hideOsmCredit?.(layerState._viewer, 'cctv');
      layerState._enabled = false;
      // No later read of the live list while the layer is off (SPEC 22.8).
      stopLiveRecheck();
      unregisterPickOwner('cctv');
      unregisterClickClaim?.('cctv');
      // ADJUST mode does not survive a layer toggle — predictable re-entry.
      layerState._calibrationMode = false;
      releaseContinuousRender('cctv-adjust');
      layerState._gizmo?.setEnabled(false);
      layerState._removeFocusAppearListener?.();
      layerState._removeFocusAppearListener = null;
      parts.projection.stopProjectionLoop();
      parts.geometryQueue.stopGeometryLoadQueue();
      stopViewMotionTimer();
      // Ambient cards tear down COMPLETELY on disable (owner design point 6):
      // source entries, pacer timer, in-flight handlers, and caches.
      parts.cards.teardownAmbientCards();
      // The LIVE wall's kept pictures go with it (fix round M6).
      parts.wall?.forget?.();
      parts.rendering.hideCctvVisuals();
      // Nothing is in view while the layer is off.
      layerState._viewRecords = [];
      layerState._pickerRecords = [];
      layerState._cameraIndexCache = null;
      parts.presentation.notifyListeners();
    },

    /**
     * Tears down the layer: destroys click handler, projection loop, coverage
     * entities, icons, and clears all runtime state and subscribers. It
     * releases what init attached, whichever viewer it is handed.
     */
    destroy() {
      parts.warm?.dispose?.();
      services.credits?.hideOsmCredit?.(layerState._viewer, 'cctv');
      layerState._catalogReload = null;
      layerState._prefetchedCatalog = null;
      layerState._sourceAbort?.abort();
      if (typeof document !== 'undefined')
        document.removeEventListener(
          'visibilitychange',
          handleVisibilityChange,
        );
      unregisterPickOwner('cctv');
      unregisterClickClaim?.('cctv');
      if (layerState._mapStackListener && typeof window !== 'undefined') {
        window.removeEventListener(
          'gev:map-stack-changed',
          layerState._mapStackListener,
        );
        layerState._mapStackListener = null;
      }
      detachViewListeners();
      layerState._viewResizeObserver?.disconnect();
      layerState._viewResizeObserver = null;
      layerState._viewResizeCanvas = null;
      if (layerState._gizmo) {
        layerState._gizmo.destroy();
        layerState._gizmo = null;
      }
      layerState._calibrationMode = false;
      releaseContinuousRender('cctv-adjust');
      layerState._clickSubscription?.();
      layerState._clickSubscription = null;
      parts.projection.stopProjectionLoop();
      parts.geometryQueue.stopGeometryLoadQueue();
      parts.cards.teardownAmbientCards();
      parts.geometry.destroyCoverageEntities();
      parts.rendering.destroyCameraIcons();
      parts.drawSets.dispose();
      clearRuntimeState();
      layerState._liveRecheckCount = 0;
      layerState._liveDownAskAt = null;
      layerState._loadedSourceIds = null;
      layerState._liveLastComplete = true;
      layerState._liveLastReady = true;
      layerState._liveListReadFailed = false;
      layerState._liveListAnsweredAt = 0;
      layerState._listAnsweredAt = 0;
      layerState._prefetchInFlight = null;
      layerState._catalogLoadingToken = null;
      layerState._catalogLoading = false;
      layerState._viewer = null;
      layerState._enabled = false;
      layerState._activeCameraId = null;
      layerState._autoHopSuspended = false;
      layerState._openingCameraProvisional = false;
      // Clear existing subscribers rather than replacing the Set —
      // replacing would silently orphan any unsubscribe() closures
      layerState._listeners.clear();
    },
  };

  return {
    clearRuntimeState,
    attachViewListeners,
    detachViewListeners,
    reloadCatalog,
    setLiveOnly,
    methods,
  };
}
