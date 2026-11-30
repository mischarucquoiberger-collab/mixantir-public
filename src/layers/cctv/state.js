export function createState({ services }) {
  const {
    clearOverlaySource,
    hitTestWorldOverlay,
    setOverlayEntries,
    setOverlaySourceVisible,
  } = services.overlays;
  const layerState = {};

  // ---------------------------------------------------------------------------
  // Module-scoped mutable state
  // ---------------------------------------------------------------------------

  layerState._viewer = null;

  /** The catalog's camera icons: the icon book over their draw set. */
  layerState._icons = null;
  layerState._counts = null;

  layerState._records = [];

  layerState._recordById = new Map();

  layerState._coverageEntities = [];

  layerState._projectionEntities = [];

  layerState._enabled = false;

  layerState._activeCameraId = null;

  // Advances when a user reselects the already-active camera. The geometry
  // activation remains a no-op, but browser-only camera UI can retry playback.
  layerState._activeCameraReselection = 0;

  layerState._coverageMode = 'on';
  // 'off' | 'on' (wireframes) | 'viewshed' (color-coded volumes)

  layerState._showProjection = true;

  layerState._autoHop = false;

  // Only cameras whose live video is on air now (SPEC 22.4): the camera list
  // is read from /api/cctv/sources?live=1. `_loadedLiveOnly` is the choice the
  // current records were read with (null before the first read).
  layerState._liveOnly = true;
  layerState._loadedLiveOnly = null;
  // The catalog read in flight ({ liveOnly, abort }), and whether one is.
  layerState._catalogRequest = null;
  layerState._catalogLoading = false;
  // The token of the init whose read owns `_catalogLoading`, or null.
  layerState._catalogLoadingToken = null;
  // How many init() runs are under way (a re-init can overlap an older one).
  layerState._initInFlight = 0;
  // A reload in place after a LIVE ONLY change: { enabled, activeCameraId,
  // openingProvisional, autoHopSuspended } kept from before the first change.
  layerState._catalogReload = null;
  // True while a reload's enable() opens no camera (the person had cleared it).
  layerState._reloadKeepsNone = false;
  // The ids (strings) of the loaded list's cameras, or null before a read.
  layerState._loadedSourceIds = null;
  // The server's `live` summary of the last live read, or null.
  layerState._liveCensus = null;
  // The live list watch (SPEC 22.9, lifecycle.js) asks for the live list again
  // every 4 minutes, or 60 s after an incomplete answer; this is its timer.
  layerState._liveRecheckTimer = 0;
  layerState._liveRecheckAbort = null;
  // Later reads of an incomplete live list in a row (at most 5, then 4 min).
  layerState._liveRecheckCount = 0;
  // While the watch runs, its listener on the layer's notifications, and the
  // active camera's id when last seen with its video down (else null).
  layerState._liveDownListener = null;
  layerState._liveDownSeen = null;
  // The early ask 3 s after that video went down, and when the last one was
  // planned (Date.now(), null before any): at most one per 30 s.
  layerState._liveDownTimer = 0;
  layerState._liveDownAskAt = null;
  // The wait (ms) the watch's last armed ask got, 0 before the first.
  layerState._liveWatchDelay = 0;
  // An ask fell due while the page was hidden: it is made when it is shown.
  layerState._liveWatchDue = false;
  // Whether the last live answer was complete (false: the 60 s wait applies).
  layerState._liveLastComplete = true;
  // Whether the last live answer's census was ready (false: the 4, 10, 25,
  // 60 s series applies, SPEC 22.12).
  layerState._liveLastReady = true;
  // Whether the last live list read failed twice (catalog.js): it then counts
  // as not ready and is asked again on that series.
  layerState._liveListReadFailed = false;
  // The warm ask before the first start still in flight (warmList.js):
  // { liveOnly, at, promise }; the first read waits for it.
  layerState._prefetchInFlight = null;
  // When the list the last read used was made (catalog.js).
  layerState._listAnsweredAt = 0;
  // When the last live list answer landed (Date.now()), 0 before any.
  layerState._liveListAnsweredAt = 0;
  // A changed live list waits for a quiet moment to be loaded.
  layerState._liveListStale = false;
  // The 15 s look for that quiet moment.
  layerState._liveQuietTimer = 0;
  // True while a live wall session is open: the list is never reloaded under it.
  layerState._liveWallOpen = false;
  layerState._prefetchedCatalog = null;

  // True while the active camera is the one enable() opened on and nobody has
  // chosen a camera since: each settled move then re-picks the one nearest
  // the view, so a share flight that lands after enable still opens nearby.

  layerState._openingCameraProvisional = false;

  // An explicit empty-space deselect keeps AUTO HOP configured but prevents its
  // timer from silently choosing a replacement. A later explicit activation or
  // AUTO HOP toggle-on releases the hold.

  layerState._autoHopSuspended = false;

  layerState._autoHopSec = 18;

  layerState._lastHopAt = 0;

  layerState._lastViewContext = '';

  layerState._clickSubscription = null;

  layerState._count = 0;

  layerState._lastUpdate = null;

  layerState._lastHealthSyncAt = 0;

  layerState._lastError = null;

  layerState._healthById = new Map();

  // The quiet health read that follows a settled panel picture (health.js).
  layerState._healthFollowUpTimer = 0;

  // Camera packs whose key is not set or was refused (catalog.js packNotesFrom).
  layerState._packNotes = Object.freeze([]);

  layerState._calibrationById = new Map();

  layerState._listeners = new Set();

  layerState._projectionRaf = 0;

  layerState._removeFocusAppearListener = null;

  layerState._lastFocusStyleAt = 0;

  /** Icons whose animated emphasis remains outside the 1.0 deadband. */

  layerState._activeFocusStyleCount = 0;

  // The view pass's screen-point scratch: its projection writes only x and y.
  layerState._scratchViewScreen = { x: 0, y: 0 };

  // Counts view passes; a record shown by the latest pass carries its number.

  layerState._viewPassId = 0;

  // Records whose icons the last view pass showed (see refreshHorizonCulling):
  // geometry refinement, the tiles-ready completion pass and ambient cards
  // work over these, not the whole catalog.

  layerState._viewRecords = [];
  // The view records plus the best-ranked camera of each visible cell.
  layerState._pickerRecords = [];

  // The active camera's coverage neighbours, including grouped ones. A
  // grouping change in this cohort requires a coverage refresh.
  layerState._coverageCohort = null;
  // The cohort minus grouped cameras, last drawn by refreshCoverageStyles.
  // These belong to the geometry working set even off screen.
  layerState._coverageVisibleIds = new Set();

  // View pass triggers besides camera settle: an interval while the camera
  // moves, and a canvas resize observer.

  layerState._viewMotionTimer = 0;

  layerState._viewResizeObserver = null;

  layerState._viewResizeCanvas = null;

  // The camera port the moveStart/moveEnd listeners are on.

  layerState._viewListenerCamera = null;
  // Reruns the view pass when terrain loads or the surface changes.
  layerState._surfaceListener = null;
  layerState._surfaceListenerGlobe = null;

  // A motion pass changed the shown set and the settle pass has not yet told
  // subscribers; the camera pose the last view pass ran at.

  layerState._viewUnpublished = false;

  layerState._viewPose = null;

  // { at, ms } — when the last motion pass ran and what it cost.

  layerState._viewMotionPass = null;

  // Retries the view geometry a drain left unresolved, once cells warm.

  layerState._viewGeometryRetryTimer = 0;

  // { key, count } — the active camera's coverage-overlap count, which the
  // summary reads on every notification.

  layerState._neighborCountCache = null;

  // { view, active, list } — the camera picker's index uiState publishes,
  // rebuilt only when the view pass or the active camera changes.

  layerState._cameraIndexCache = null;

  // Staggered geometry-load queue state (see startGeometryLoadQueue).

  layerState._geoQueue = [];

  layerState._geoQueueTimer = 0;

  layerState._geoLoading = false;

  layerState._geoLoadTotal = 0;

  layerState._geoLoadDone = 0;

  layerState._geoProgressNotifier = null;

  // One-shot completion latch for shared floor resolution: the enable-time queue
  // can drain while DEM cells or 3D tiles are still loading. The first update()
  // tick that sees projectionTilesReady() re-enqueues unresolved records ONCE;
  // shared mesh cells remain one-shot and idle ticks stay sample-free. Reset by
  // startGeometryLoadQueue so each enable-time drain gets its own completion pass.

  layerState._tilesReadyReenqueued = false;

  // Calibration ADJUST mode (viewshed/gizmo design §3c): while true, the active
  // camera renders the direct-manipulation gizmo. Reset on layer disable.

  layerState._calibrationMode = false;

  layerState._gizmo = null;

  layerState._lastTransientNotifyAt = 0;

  // Task 5: last surface regime the record geometry was recomputed for. The
  // map-stack change listener compares the CURRENT regime (derived live from
  // whether the renderer shows the globe) against this so bing→osm switches (same 'terrain-globe'
  // regime) don't trigger a pointless full-catalog rewrite.

  layerState._lastAppliedRegime = null;

  // Task 5: window listener handle for the 'gev:map-stack-changed' CustomEvent
  // main.js dispatches from MapStackController's onChange (removed in destroy).

  layerState._mapStackListener = null;

  // Field-test fix (2026-07-06): the Off of the camera's moveEnd listener for
  // the horizon-culling pass (called in destroy). Event-driven only — never a per-frame loop, so
  // the zero-steady-state-work invariant holds.

  layerState._horizonCullListener = null;

  // Ambient card tier state (2026-07-29 design). The card set is rebuilt only
  // on moveEnd/enable/activation (refreshAmbientCards); frame slots are STABLE
  // objects shared with the overlay host so landed frames appear without an
  // entry rebuild.

  layerState._cardIds = new Set();

  /** @type {Map<string,{misses:number,since:number}>} */

  layerState._cardGraceState = new Map();

  /** @type {Map<string,{frame:*, stamp:number, failCount:number, lastAttemptAt:number}>} */

  layerState._cardFrameSlots = new Map();

  layerState._cardFetchTimer = 0;

  /** In-flight card-frame fetch count (burst allows up to 4, steady is 1). */

  layerState._cardFetchInFlightCount = 0;

  /** @type {Set<HTMLImageElement>} in-flight fetches, detached on teardown. */

  layerState._cardFetchImages = new Set();

  /** @type {Set<string>} camera ids with an in-flight fetch (no double-fetch). */

  layerState._cardFetchPendingIds = new Set();

  layerState._cardFetchCount = 0;

  layerState._cardLastFetchAt = 0;

  layerState._cardMinFetchSpacingMs = null;

  /** Pacer mode telemetry: 'burst' during cold fill, 'steady' after. */

  layerState._cardFetchMode = 'steady';

  layerState.DEFAULT_CCTV_OVERLAY_HOST = Object.freeze({
    clearSource: clearOverlaySource,
    hitTest: hitTestWorldOverlay,
    setEntries: setOverlayEntries,
    setVisible: setOverlaySourceVisible,
  });

  layerState._cctvOverlayHost = layerState.DEFAULT_CCTV_OVERLAY_HOST;

  layerState._projectionOverlayOwnerId = null;

  /**
   * Product presentation option. Shipped behavior keeps the active camera's
   * thumbnail absent because its monitor plane is the active representation.
   */

  layerState._activeCameraCardEnabled = false;

  /** Camera id currently holding the hover-summoned pinned card (or null). */

  layerState._hoverCardId = null;

  layerState._hoverReleaseTimer = 0;

  layerState._hoverLastPickAt = 0;

  // True between camera.moveStart and moveEnd — hover picking pauses while the
  // camera is in motion (picks during a flight would fight the reselection).

  layerState._cameraMoving = false;

  // The Off of the camera's moveStart listener.
  layerState._moveStartListener = null;
  layerState._sourceAbort = null;
  return layerState;
}
