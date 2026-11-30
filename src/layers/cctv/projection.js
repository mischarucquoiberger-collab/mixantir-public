import {
  attachCctvVideo,
  videoBackoffMs,
  VIDEO_PROBE_STARTUP_TIMEOUT_MS,
  VIDEO_RECONNECT_BASE_MS,
  VIDEO_RECONNECT_MAX_MS,
  VIDEO_RECONNECT_MAX_PROBES,
} from './videoPlayback.js';
import {
  CCTV_PROJECTION_OVERLAY_SOURCE_ID,
  CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
  PLANE_OUTLINE_COLOR,
  PROJECTION_CANVAS_WIDTH,
  PROJECTION_CANVAS_HEIGHT,
} from './policy.js';

/** The monitor plane's alpha over its frame, as its image material had it. */
const PLANE_ALPHA = 0.95;

/** A plain white image, for a plane with no media (tests). */
const WHITE_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">' +
      '<rect width="1" height="1" fill="#fff"/></svg>',
  );

/**
 * A multipart MJPEG stream with no new picture for this long (or none at all
 * since it was opened) has failed: the runtime falls back to single frames.
 * Taiwan's cameras send about 3 pictures a second.
 */
export const MJPEG_STALL_MS = 8000;
/**
 * A stream that played this long and then ends is opened again at once.
 * Taiwan's camera host ends every stream after about half a minute (30 to
 * 34 s seen on 2026-11-29), so this stays well under that.
 */
const MJPEG_LONG_RUN_MS = 20_000;
/** Healthy play this long resets the failed-try count (a long run, as above). */
const MJPEG_HEALTHY_MS = MJPEG_LONG_RUN_MS;
/**
 * Make before break: a stream that has played this long (from its own first
 * picture) gets a second live image beside it, the standby, whose first
 * picture takes over before the host can cut the old one. Play counts on
 * across such a swap (the long-run and healthy rules above).
 */
export const MJPEG_RENEW_MS = 20_000;
/** A standby with no picture this long has failed (quietly). */
export const MJPEG_STANDBY_WAIT_MS = 4000;
/** A failed standby is tried once more, this long after it failed. */
const MJPEG_STANDBY_RETRY_MS = 1000;
/** How often a connecting standby is looked at for its first picture. */
const MJPEG_STANDBY_POLL_MS = 100;

/** Copy a position's coordinates into `out`. */
function copyPosition(from, out) {
  out.x = from.x;
  out.y = from.y;
  out.z = from.z;
  return out;
}

export function createProjection({
  state: layerState,
  services,
  parts,
  source,
}) {
  const { holdContinuousRender, releaseContinuousRender } = services.render;
  // Test seam (D14): a session double, so the live state can be tested
  // without hls.js. The application passes no `media` service.
  const attachVideo = services.media?.attachVideo ?? attachCctvVideo;
  // Jitter source of the reconnect waits (stage 2); a test passes a fixed one.
  const random = services.media?.random ?? Math.random;
  const notify = () => parts.presentation?.notifyListeners?.();
  /** The wait before reconnect probe number `step` (5, 10, 20 … s ±20%). */
  const reconnectWaitMs = (step) =>
    videoBackoffMs(step, {
      baseMs: VIDEO_RECONNECT_BASE_MS,
      maxMs: VIDEO_RECONNECT_MAX_MS,
      random,
    });

  /**
   * Build the protected label associated with one active monitor plane.
   * @param {{cameraId: string, name: string, position: object|Function}} input
   * @returns {Object} Shared-host presentation entry.
   */

  function createCctvProjectionOverlayEntry({ cameraId, name, position }) {
    return {
      id: String(cameraId),
      position,
      variant: 'selected',
      selected: true,
      protected: true,
      paintLane: 'selected',
      collisionGroup: 'ambient-card',
      priority: Number.MAX_SAFE_INTEGER - 1,
      title: String(name || cameraId || 'CAMERA'),
      details: [],
      accent: '#6be8ff',
      interactive: false,
      gapPx: 6,
      verticalOnly: true,
      placement: 'above',
      edgeFade: 'keyhole',
      horizonCull: true,
      terrainOcclusion: false,
    };
  }

  /**
   * Re-derives the monitor plane's placement (position, orientation,
   * dimensions) + label from the record's current frustum geometry, so the plane
   * always caps the wireframe exactly (corner rays terminate on its corners).
   * No-op when the record has no plane runtime (idle neighbors have no plane).
   * @param {Object} record - Camera record.
   */

  function updatePlanePlacement(record) {
    const runtime = record?.projection;
    const plane = runtime?.plane;
    if (!plane) return;
    const geometry =
      record.frustumGeometry ||
      parts.geometry.computeFrustumGeometry(
        record.camera,
        parts.ground.groundAltFor(record),
        record.probeClampRangeM,
      );
    const positions =
      record.frustumPositions || parts.rendering.frustumCartesians(geometry);
    placePlane(plane, record.camera, geometry, positions);
    if (runtime.labelPosition)
      copyPosition(positions.label, runtime.labelPosition);
    parts.drawSets.writePlane(plane);
  }

  /** Pose a plane handle on the frustum's far cap. */
  function placePlane(plane, camera, geometry, positions) {
    plane.center = positions.capCenter;
    plane.orientation = parts.model.planeOrientationFor(
      camera,
      positions.capCenter,
    );
    plane.size = [geometry.halfW * 2, geometry.halfH * 2];
  }

  /**
   * Give the monitor plane another image: a canvas, or the video element.
   * @param {Object} runtime - Projection runtime.
   * @param {{canvas: HTMLCanvasElement}|{video: HTMLVideoElement}} source
   */
  function setPlaneSource(runtime, source) {
    runtime.planeSource = source;
    if (!runtime.plane) return;
    runtime.plane.source = source;
    parts.drawSets.writePlane(runtime.plane);
  }

  /**
   * Clear the active monitor-plane label source and ownership marker.
   */

  function clearProjectionOverlay() {
    layerState._cctvOverlayHost.clearSource(CCTV_PROJECTION_OVERLAY_SOURCE_ID);
    layerState._cctvOverlayHost.setVisible(
      CCTV_PROJECTION_OVERLAY_SOURCE_ID,
      false,
    );
    layerState._projectionOverlayOwnerId = null;
  }

  /**
   * Shows/hides the monitor plane and its associated shared-host label.
   * @param {Object} runtime - Projection runtime.
   * @param {boolean} visible
   */

  function setPlaneVisible(runtime, visible) {
    if (!runtime) return;
    if (runtime.plane && runtime.plane.show !== !!visible) {
      runtime.plane.show = !!visible;
      parts.drawSets.writePlane(runtime.plane);
    }
    if (visible && runtime.overlayEntry && runtime.cameraId) {
      if (layerState._projectionOverlayOwnerId !== runtime.cameraId) {
        layerState._cctvOverlayHost.setEntries(
          CCTV_PROJECTION_OVERLAY_SOURCE_ID,
          [runtime.overlayEntry],
          CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
        );
        layerState._cctvOverlayHost.setVisible(
          CCTV_PROJECTION_OVERLAY_SOURCE_ID,
          true,
        );
        layerState._projectionOverlayOwnerId = runtime.cameraId;
      }
    } else if (layerState._projectionOverlayOwnerId === runtime.cameraId) {
      clearProjectionOverlay();
    }
  }

  /** A plain white plane image, for a plane with no media (tests). */
  function plainPlaneSource() {
    return { image: WHITE_IMAGE };
  }

  /** Create the monitor plane plus its cached host-label presentation. */

  function createProjectionPlane(record, runtime, geometry, positions) {
    runtime.labelPosition ||= { x: 0, y: 0, z: 0 };
    copyPosition(positions.label, runtime.labelPosition);
    runtime.cameraId = String(record.camera.id);
    runtime.overlayEntry = createCctvProjectionOverlayEntry({
      cameraId: runtime.cameraId,
      name: record.camera.name,
      position: () => runtime.labelPosition,
    });
    const plane = {
      id: `cctv-${record.camera.id}-plane`,
      cameraId: record.camera.id,
      source: runtime.planeSource || plainPlaneSource(),
      alpha: PLANE_ALPHA,
      outline: { color: PLANE_OUTLINE_COLOR, widthPx: 1 },
      show: false,
    };
    placePlane(plane, record.camera, geometry, positions);
    runtime.plane = plane;
    parts.drawSets.writePlane(plane);
    return plane;
  }

  /**
   * The one place that sets a projection still's `onload` and `onerror`.
   * A load marks the runtime ready with a new stamp; an error (or the deadline
   * in refreshProjectionImage) marks the last attempt as failed, which the
   * placeholder words as "frame unavailable".
   * @param {Object} record - Camera record (kept for symmetry with callers).
   * @param {Object} runtime - Projection runtime.
   * @param {HTMLImageElement} image - The runtime's still element.
   */

  function armRuntimeImage(record, runtime, image) {
    image.onload = () => {
      runtime.imageLoading = false;
      runtime.imageReady = true;
      runtime.imageFailed = false;
      runtime.imageStamp = Date.now();
    };
    image.onerror = () => {
      runtime.imageLoading = false;
      runtime.imageReady = false;
      runtime.imageFailed = true;
    };
  }

  /**
   * A detached, muted video element for one session, and the function that
   * binds it to the monitor plane once it knows its size (the element's
   * width/height follow the real stream dimensions); the renderer reads it at
   * a new size on any later resolution change (camera switch, adaptive
   * source). It binds only while the element is the runtime's own video, so
   * a reconnect probe never takes the plane from the stills.
   * @param {Object} runtime - Projection runtime.
   * @returns {{video: HTMLVideoElement, bindVideoTexture: Function}}
   */

  function createVideoElement(runtime) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    const bindVideoTexture = () => {
      if (runtime.video !== video || runtime.disposed) return;
      if (!(video.videoWidth > 0 && video.videoHeight > 0)) return;
      video.width = video.videoWidth;
      video.height = video.videoHeight;
      if (runtime.planeSource?.video !== video)
        setPlaneSource(runtime, { video });
    };
    video.addEventListener('loadedmetadata', bindVideoTexture);
    video.addEventListener('resize', bindVideoTexture);
    return { video, bindVideoTexture };
  }

  /** Start a session on `video` with the camera's current media URL. The
   *  big viewer's sessions say so to the relay (`purpose=viewer`, its pool). */
  function startVideoSession(record, runtime, video, extra = {}) {
    return attachVideo(
      video,
      parts.frames.mediaUrlFor(record.camera),
      parts.model.normalizeFeedType(record.camera.feedType),
      {
        purpose: 'viewer',
        onState: (state) => handleVideoState(record, runtime, video, state),
        onHealthy: () => handleVideoHealthy(record, runtime, video),
        onFailure: (reason, detail) =>
          handleVideoFailure(record, runtime, video, reason, detail),
        onLatency: (ms) => handleVideoLatency(runtime, video, ms),
        ...extra,
      },
    );
  }

  /**
   * Contract C1: how far behind real time the runtime's own video plays
   * (`liveBehindMs`, ms, at least 0), kept only while it plays; null when
   * unknown (no PROGRAM-DATE-TIME from the relay) or not playing.
   */
  function handleVideoLatency(runtime, video, ms) {
    if (runtime.disposed || video !== runtime.video) return;
    if (runtime.liveState !== 'playing') return;
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return;
    const behind = Math.max(0, Math.round(ms));
    if (runtime.liveBehindMs === behind) return;
    runtime.liveBehindMs = behind;
    notify();
  }

  /**
   * A video session reported a state ('playing', 'stalled', 'recovering').
   * A probe that plays is promoted; any other state of a probe is ignored
   * (stills stay in front). For the runtime's own video a change is stored
   * and the panel is told. Anything else (an ended session) is ignored.
   * @param {Object} record - Camera record.
   * @param {Object} runtime - Projection runtime.
   * @param {HTMLVideoElement} video - The session's video element.
   * @param {string} state - The reported state.
   */

  function handleVideoState(record, runtime, video, state) {
    if (runtime.disposed) return;
    if (runtime.recovery?.probe?.video === video) {
      if (state === 'playing') promoteRecoveryProbe(record, runtime);
      return;
    }
    if (video !== runtime.video) return;
    if (runtime.liveState === state) return;
    runtime.liveState = state;
    if (state !== 'playing') runtime.liveBehindMs = null;
    notify();
  }

  /** Healthy playback of the runtime's own video resets the retry count. */
  function handleVideoHealthy(record, runtime, video) {
    if (!runtime.disposed && video === runtime.video)
      runtime.recoveryAttempt = 0;
  }

  /**
   * A session ended. The runtime's own video falls back to stills as before
   * and, unless this browser cannot play the stream, a retry is planned; a
   * probe that failed plans the next retry. Anything else is ignored.
   * @param {Object} record - Camera record.
   * @param {Object} runtime - Projection runtime.
   * @param {HTMLVideoElement} video - The session's video element.
   * @param {string} reason - Why the session ended (videoPlayback.js).
   * @param {{retryAfterMs?: number|null}} [detail] - With 'unavailable'
   *   (contract C2): the relay's wait; no video request before it ends.
   */

  function handleVideoFailure(record, runtime, video, reason, detail) {
    if (runtime.disposed) return;
    const waitMs =
      reason === 'unavailable' &&
      Number.isFinite(detail?.retryAfterMs) &&
      detail.retryAfterMs >= 0
        ? detail.retryAfterMs
        : null;
    if (video === runtime.video) {
      runtime.liveBehindMs = null;
      runtime.video = null;
      runtime.mode = 'image';
      // SPEC 22.9: with LIVE ONLY on no still stands in; the plane shows the
      // placeholder with the live state's words while the retries run.
      if (runtime.liveOnly) {
        runtime.image = null;
        runtime.drawnImageStamp = -1;
        runtime.lastPlaceholderPaintAt = 0;
      } else {
        runtime.image = new Image();
        runtime.image.decoding = 'async';
        armRuntimeImage(record, runtime, runtime.image);
      }
      setPlaneSource(runtime, { canvas: runtime.canvas });
      if (!runtime.liveOnly) parts.frames.refreshProjectionImage(record, true);
      runtime.playback = null;
      runtime.fallbackFromVideo = true;
      if (reason === 'unsupported') {
        runtime.videoUnsupported = true;
        runtime.liveState = 'down';
        notify();
      } else if (waitMs !== null) {
        waitOutUnavailable(record, runtime, waitMs);
      } else {
        scheduleVideoRecovery(record, runtime);
      }
      return;
    }
    if (runtime.recovery?.probe?.video === video) {
      // The probe's session has already disposed itself (and its lease).
      runtime.recovery.probe = null;
      // A still-first camera's first try failed: from now on its stills
      // stand in for a failed stream, as for any other video camera.
      if (runtime.stillFirst) {
        runtime.stillFirst = false;
        runtime.fallbackFromVideo = true;
      }
      if (reason === 'unsupported') {
        runtime.videoUnsupported = true;
        cancelVideoRecovery(runtime);
        runtime.liveState = 'down';
        notify();
      } else if (waitMs !== null) {
        waitOutUnavailable(record, runtime, waitMs);
      } else {
        scheduleVideoRecovery(record, runtime);
      }
    }
  }

  /**
   * C2: the relay marked the camera's video unavailable for `waitMs`. Stills
   * stay (and keep refreshing); the live state is 'down' (the existing note
   * LIVE VIDEO UNAVAILABLE, no countdown) until `videoUnavailableUntil`, when
   * one probe is planned. The relay's word is not a failed try: the count of
   * tries is left as it was.
   */
  function waitOutUnavailable(record, runtime, waitMs) {
    runtime.videoUnavailableUntil = Date.now() + waitMs;
    runtime.recoveryNotBefore = runtime.videoUnavailableUntil;
    scheduleVideoRecovery(record, runtime, { resume: true });
  }

  /**
   * The probe plays: stop the still loader and make the probe's session the
   * runtime's video. The retry count is kept (only healthy playback resets
   * it), so a stream that plays for a moment and dies waits longer next time.
   */
  function promoteRecoveryProbe(record, runtime) {
    const { probe, timer } = runtime.recovery;
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
    }
    runtime.image = null;
    runtime.imageLoading = false;
    runtime.imageReady = false;
    runtime.video = probe.video;
    runtime.playback = probe.playback;
    runtime.mode = 'video';
    runtime.fallbackFromVideo = false;
    runtime.stillFirst = false;
    runtime.recoveryParked = false;
    runtime.videoUnavailableUntil = 0;
    runtime.liveState = 'playing';
    clearTimeout(timer);
    runtime.recovery = null;
    probe.bindVideoTexture();
    notify();
  }

  /**
   * Open the live multipart stream of an MJPEG camera in one image element
   * (contract: one stream per active camera). The element also carries the
   * few video-like fields the panel's surface reads (cctvVideo.js), so the
   * panel paints the moving picture: currentTime counts the new pictures.
   * @param {Object} record - Camera record.
   * @param {Object} runtime - Projection runtime of an MJPEG camera.
   */
  function startMjpegStream(record, runtime) {
    const stream = createMjpegStream();
    stream.image.onerror = () => failMjpegStream(record, runtime, stream);
    runtime.mjpegStream = stream;
    runtime.image = stream.image;
    runtime.mode = 'mjpeg';
    runtime.liveState = 'connecting';
    runtime.drawnImageStamp = -1;
    runtime.lastFrameSignature = null;
    armMjpegDeadline(record, runtime, stream);
    stream.image.src = mjpegStreamUrl(record);
  }

  /** One live image (no src yet) with the fields the panel reads. */
  function createMjpegStream() {
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    let pictures = 0;
    const define = (name, get) =>
      Object.defineProperty(img, name, { configurable: true, get });
    define('readyState', () => (pictures > 0 ? 4 : 0));
    define('videoWidth', () => img.naturalWidth || 0);
    define('videoHeight', () => img.naturalHeight || 0);
    define('currentTime', () => pictures);
    return {
      image: img,
      openedAt: Date.now(),
      // Start of the play this stream carries on (kept across a swap), and
      // this stream's own first picture (its renewal counts from it).
      playingSince: 0,
      firstPictureAt: 0,
      timer: null,
      renewTimer: null,
      pollTimer: null,
      standbyTries: 0,
      // Ended while its standby connects: closed, waiting to be replaced.
      ended: false,
      countPicture: () => {
        pictures += 1;
      },
    };
  }

  /** The viewer's stream URL; a standby's carries its own cache-buster. */
  function mjpegStreamUrl(record, renew = 0) {
    const url = parts.frames.mediaUrlFor(record.camera);
    const query = renew ? `purpose=viewer&renew=${renew}` : 'purpose=viewer';
    return `${url}${url.includes('?') ? '&' : '?'}${query}`;
  }

  function armMjpegRenewal(record, runtime, stream, delay) {
    clearTimeout(stream.renewTimer);
    stream.renewTimer = setTimeout(
      () => openMjpegStandby(record, runtime, stream),
      delay,
    );
    stream.renewTimer.unref?.();
  }

  /** Open the standby beside the playing stream (two tries per stream). */
  function openMjpegStandby(record, runtime, playing) {
    playing.renewTimer = null;
    if (
      runtime.disposed ||
      runtime.mjpegStream !== playing ||
      playing.ended ||
      runtime.mjpegStandby ||
      playing.standbyTries >= 2 ||
      !layerState._enabled ||
      record.camera.id !== layerState._activeCameraId
    )
      return;
    playing.standbyTries += 1;
    const standby = createMjpegStream();
    const fail = () => failMjpegStandby(record, runtime, standby);
    const look = () => {
      if (runtime.mjpegStandby !== standby) return;
      clearTimeout(standby.pollTimer);
      if (standby.image.naturalWidth > 0)
        promoteMjpegStandby(record, runtime, standby);
      else {
        standby.pollTimer = setTimeout(look, MJPEG_STANDBY_POLL_MS);
        standby.pollTimer.unref?.();
      }
    };
    standby.image.onerror = fail;
    standby.image.onload = look;
    standby.timer = setTimeout(fail, MJPEG_STANDBY_WAIT_MS);
    standby.timer.unref?.();
    runtime.mjpegStandby = standby;
    standby.image.src = mjpegStreamUrl(record, Date.now());
    look();
  }

  /**
   * The standby shows its first picture: it becomes the stream (same mode,
   * still 'playing', no still asked) and the old image is closed at once.
   */
  function promoteMjpegStandby(record, runtime, standby) {
    const old = runtime.mjpegStream;
    clearTimeout(standby.timer);
    clearTimeout(standby.pollTimer);
    standby.pollTimer = null;
    runtime.mjpegStandby = null;
    if (old) shutMjpegImage(old);
    standby.image.onload = null;
    standby.image.onerror = () => failMjpegStream(record, runtime, standby);
    const now = Date.now();
    standby.playingSince = old?.playingSince || now;
    standby.firstPictureAt = now;
    standby.countPicture();
    runtime.mjpegStream = standby;
    runtime.image = standby.image;
    runtime.lastFrameSignature = null;
    armMjpegDeadline(record, runtime, standby);
    armMjpegRenewal(record, runtime, standby, MJPEG_RENEW_MS);
    if (runtime.liveState !== 'playing') {
      runtime.liveState = 'playing';
      notify();
    }
  }

  /**
   * The standby failed (error, or no picture in time): it is closed and the
   * playing stream left alone, with one more try a second later. If the
   * stream it was to replace has ended meanwhile, that stream fails now.
   */
  function failMjpegStandby(record, runtime, standby) {
    if (runtime.disposed || runtime.mjpegStandby !== standby) return;
    closeMjpegStandby(runtime);
    const playing = runtime.mjpegStream;
    if (!playing) return;
    if (playing.ended) fallBackMjpeg(record, runtime, playing);
    else if (playing.standbyTries < 2)
      armMjpegRenewal(record, runtime, playing, MJPEG_STANDBY_RETRY_MS);
  }

  function armMjpegDeadline(record, runtime, stream) {
    clearTimeout(stream.timer);
    stream.timer = setTimeout(
      () => failMjpegStream(record, runtime, stream),
      MJPEG_STALL_MS,
    );
    stream.timer.unref?.();
  }

  /** End one live image: a multipart load ends only when src is ''. */
  function shutMjpegImage(stream) {
    clearTimeout(stream.timer);
    clearTimeout(stream.renewTimer);
    clearTimeout(stream.pollTimer);
    stream.timer = null;
    stream.renewTimer = null;
    stream.pollTimer = null;
    stream.image.onerror = null;
    stream.image.onload = null;
    stream.image.src = '';
  }

  function closeMjpegStandby(runtime) {
    if (!runtime.mjpegStandby) return;
    shutMjpegImage(runtime.mjpegStandby);
    runtime.mjpegStandby = null;
  }

  /** Close the stream and its standby, if any. */
  function closeMjpegStream(runtime) {
    closeMjpegStandby(runtime);
    const stream = runtime.mjpegStream;
    if (!stream) return;
    shutMjpegImage(stream);
    runtime.mjpegStream = null;
    if (runtime.image === stream.image) runtime.image = null;
  }

  /**
   * frames.js saw a new picture on the live stream (its frame signature
   * changed): the camera plays, and the stall deadline starts again.
   * @param {Object} record - Camera record.
   */
  function noteMjpegPicture(record) {
    const runtime = record?.projection;
    const stream = runtime?.mjpegStream;
    if (!stream || runtime.disposed || stream.ended) return;
    const now = Date.now();
    stream.countPicture();
    if (!stream.playingSince) stream.playingSince = now;
    if (!stream.firstPictureAt) {
      stream.firstPictureAt = now;
      armMjpegRenewal(record, runtime, stream, MJPEG_RENEW_MS);
    }
    if (now - stream.playingSince >= MJPEG_HEALTHY_MS)
      runtime.recoveryAttempt = 0;
    armMjpegDeadline(record, runtime, stream);
    if (runtime.liveState !== 'playing') {
      runtime.liveState = 'playing';
      notify();
    }
  }

  /**
   * frames.js saw the live image lose its picture after it had played: the
   * host cut the stream off mid-picture, which the element reports with no
   * event. It ends now rather than at the stall deadline.
   * @param {Object} record - Camera record.
   */
  function endMjpegStream(record) {
    const runtime = record?.projection;
    const stream = runtime?.mjpegStream;
    if (!stream || runtime.disposed || !stream.playingSince) return;
    failMjpegStream(record, runtime, stream);
  }

  /**
   * The stream failed (error, nothing at start, or no new picture). While a
   * standby connects, the stream is closed and the standby kept: it takes
   * over with its first picture (or this fails too if it fails).
   */
  function failMjpegStream(record, runtime, stream) {
    if (runtime.disposed || runtime.mjpegStream !== stream || stream.ended)
      return;
    if (runtime.mjpegStandby) {
      shutMjpegImage(stream);
      stream.ended = true;
      return;
    }
    fallBackMjpeg(record, runtime, stream);
  }

  /**
   * After a long healthy run the stream is simply opened again (the relay
   * ends each stream after its time limit); otherwise single frames stand in
   * and the stream is tried again with the reconnect back-off.
   */
  function fallBackMjpeg(record, runtime, stream) {
    const longRun =
      stream.playingSince > 0 &&
      Date.now() - stream.playingSince >= MJPEG_LONG_RUN_MS;
    closeMjpegStream(runtime);
    if (longRun) {
      startMjpegStream(record, runtime);
      notify();
      return;
    }
    runtime.mode = 'image';
    // SPEC 22.9: with LIVE ONLY on no single frame stands in for the stream.
    if (runtime.liveOnly) {
      runtime.image = null;
      runtime.lastPlaceholderPaintAt = 0;
    } else {
      runtime.image = new Image();
      runtime.image.decoding = 'async';
      runtime.image.crossOrigin = 'anonymous';
      armRuntimeImage(record, runtime, runtime.image);
    }
    runtime.drawnImageStamp = -1;
    runtime.lastFrameSignature = null;
    let delay;
    if (runtime.recoveryAttempt >= VIDEO_RECONNECT_MAX_PROBES) {
      runtime.recoveryAttempt = 0;
      delay = VIDEO_RECONNECT_MAX_MS;
    } else {
      runtime.recoveryAttempt += 1;
      delay = reconnectWaitMs(runtime.recoveryAttempt);
    }
    runtime.liveState = 'retrying';
    runtime.recoveryNotBefore = Date.now() + delay;
    clearTimeout(runtime.mjpegRetryTimer);
    runtime.mjpegRetryTimer = setTimeout(() => {
      runtime.mjpegRetryTimer = null;
      retryMjpegStream(record, runtime);
    }, delay);
    runtime.mjpegRetryTimer.unref?.();
    if (!runtime.liveOnly) parts.frames.refreshProjectionImage(record, true);
    notify();
  }

  function retryMjpegStream(record, runtime) {
    if (
      runtime.disposed ||
      record.projection !== runtime ||
      !layerState._enabled ||
      record.camera.id !== layerState._activeCameraId
    )
      return;
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
    }
    runtime.imageLoading = false;
    runtime.imageReady = false;
    startMjpegStream(record, runtime);
    notify();
  }

  /**
   * Plan the next reconnect probe. A new failure counts one more try (after
   * six the camera gives up until it is selected again, and not for five
   * minutes); `resume` goes on with the remembered count, not before the
   * remembered time. Any waiting timer or running probe is ended first, so
   * one camera never has two attempts at a time.
   * @param {Object} record - Camera record.
   * @param {Object} runtime - Projection runtime (in fallback).
   * @param {{resume?: boolean}} [options]
   */

  function scheduleVideoRecovery(record, runtime, { resume = false } = {}) {
    if (runtime.recovery) {
      clearTimeout(runtime.recovery.timer);
      runtime.recovery.probe?.playback?.dispose();
      runtime.recovery = null;
    }
    runtime.recoveryParked = false;
    let delay;
    if (resume) {
      delay = Math.max(0, runtime.recoveryNotBefore - Date.now());
    } else {
      if (runtime.recoveryAttempt >= VIDEO_RECONNECT_MAX_PROBES) {
        runtime.recovery = null;
        runtime.recoveryAttempt = 0;
        runtime.recoveryNotBefore = Date.now() + VIDEO_RECONNECT_MAX_MS;
        runtime.liveState = 'down';
        notify();
        return;
      }
      runtime.recoveryAttempt += 1;
      delay = reconnectWaitMs(runtime.recoveryAttempt);
    }
    const at = Date.now() + delay;
    runtime.recoveryNotBefore = at;
    // While the relay's wait (C2) runs the note has no countdown.
    runtime.liveState =
      Date.now() < (runtime.videoUnavailableUntil || 0) ? 'down' : 'retrying';
    const timer = setTimeout(() => {
      if (runtime.recovery?.timer !== timer) return;
      startRecoveryProbe(record, runtime);
    }, delay);
    timer.unref?.();
    runtime.recovery = {
      timer,
      nextAt: at,
      probe: null,
      waitingVisible: false,
    };
    notify();
  }

  /**
   * The wait is over: start a probe behind the stills, unless the camera is
   * no longer shown (the retries are parked) or the page is hidden (the
   * probe waits for the page to be visible, without counting a try).
   */
  function startRecoveryProbe(record, runtime) {
    if (
      runtime.disposed ||
      record.projection !== runtime ||
      !layerState._enabled ||
      record.camera.id !== layerState._activeCameraId
    ) {
      cancelVideoRecovery(runtime, { park: true });
      return;
    }
    if (typeof document !== 'undefined' && document.hidden === true) {
      runtime.recovery.waitingVisible = true;
      runtime.recovery.nextAt = null;
      notify();
      return;
    }
    const { video, bindVideoTexture } = createVideoElement(runtime);
    const probe = { video, bindVideoTexture, playback: null };
    runtime.recovery.probe = probe;
    runtime.recovery.nextAt = null;
    probe.playback = startVideoSession(record, runtime, video, {
      startupTimeoutMs: VIDEO_PROBE_STARTUP_TIMEOUT_MS,
    });
    notify();
  }

  /**
   * End any planned or running retry. With `park` (the camera is not shown)
   * the retries stop until it is shown again, and a probe cut short counts
   * as a failed try, so a tour of cameras cannot start a fresh stream on
   * every visit.
   * @param {Object} runtime - Projection runtime.
   * @param {{park?: boolean}} [options]
   */

  function cancelVideoRecovery(runtime, { park = false } = {}) {
    const recovery = runtime.recovery;
    if (recovery) {
      clearTimeout(recovery.timer);
      if (recovery.probe) {
        recovery.probe.playback?.dispose();
        if (park) {
          runtime.recoveryAttempt = Math.min(
            runtime.recoveryAttempt + 1,
            VIDEO_RECONNECT_MAX_PROBES,
          );
          runtime.recoveryNotBefore =
            Date.now() + reconnectWaitMs(runtime.recoveryAttempt);
        }
      }
      runtime.recovery = null;
    }
    if (park) runtime.recoveryParked = true;
  }

  /**
   * Creates the projection runtime for a camera record: an offscreen canvas,
   * the monitor plane plus associated host label, and either an
   * <img> or <video> element depending on the feed type.
   *
   * The plane is the only projection representation (v2): the frustum's far cap,
   * perpendicular to the view axis (§2b — never billboarded; a wall primitive
   * can't pitch, the plane can). It is textured with the live frame: video
   * element direct, canvas double-buffer otherwise.
   *
   * @param {Object} record - Camera record.
   * @returns {Object|null} Projection runtime, or null if no viewer.
   */

  function createProjectionRuntime(record) {
    if (!layerState._viewer) return null;
    // Québec 511 denies CORS pixel access; Québec map previews are native DOM
    // videos positioned over the globe, never Cesium video textures.
    if (parts.model.isBrowserOverlayCamera(record.camera)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = PROJECTION_CANVAS_WIDTH;
    canvas.height = PROJECTION_CANVAS_HEIGHT;
    const ctx = canvas.getContext('2d', { alpha: true });

    const feedType = parts.model.normalizeFeedType(record.camera.feedType);
    const mode = parts.model.isVideoFeedType(feedType)
      ? 'video'
      : feedType === 'mjpeg'
        ? 'mjpeg'
        : 'image';
    const runtime = {
      mode,
      canvas,
      ctx,
      image: null,
      video: null,
      plane: null,
      cameraId: String(record.camera.id),
      labelPosition: { x: 0, y: 0, z: 0 },
      overlayEntry: null,
      planeSource: { canvas },
      buffers: null,
      bufferIndex: 0,
      lastTextureSwapAt: 0,
      lastImageRefreshAt: 0,
      imageReady: false,
      imageLoading: false,
      // When the pending still was asked for (0 = none), and whether the last
      // attempt failed or ran out of time (refreshProjectionImage's deadline).
      imageRequestedAt: 0,
      imageFailed: false,
      imageStamp: 0,
      drawnImageStamp: -1,
      // Signature of the pixels currently ON the canvas, plus the reused 64x36
      // scratch used to compute it. null = "nothing known", which always redraws.
      lastFrameSignature: null,
      signatureCanvas: null,
      signatureCtx: null,
      lastPlaceholderPaintAt: 0,
      // canvasStamp increments on every canvas write (frame blit / placeholder
      // paint); lastSwappedCanvasStamp trails it so refreshProjectionTextures
      // only re-uploads the plane texture when there is genuinely new content.
      canvasStamp: 1,
      lastSwappedCanvasStamp: 0,
      // Live video: 'connecting' until the first moving picture ('playing'),
      // 'stalled'/'recovering' while it stands still, 'retrying' while stills
      // stand in and a reconnect is planned, 'down' when none is. '' for a
      // still camera.
      liveState: mode === 'image' ? '' : 'connecting',
      // C1: how far behind real time the playing video is (ms), else null.
      // C2: no video request before this time (this clock; 0 = none).
      liveBehindMs: null,
      videoUnavailableUntil: 0,
      // Stage 2: stills stand in for a stream that failed; this browser
      // cannot play the stream (never retried); failed tries since the last
      // healthy playback; no probe before this time (this clock); retries
      // stopped because the camera is not shown; the planned or running
      // retry ({ timer, nextAt, probe, waitingVisible }).
      fallbackFromVideo: false,
      videoUnsupported: false,
      recoveryAttempt: 0,
      recoveryNotBefore: 0,
      recoveryParked: false,
      recovery: null,
      // MJPEG: whether the feed is a multipart stream, the open stream
      // ({ image, playingSince, timer, … }), the standby that is to replace
      // it, and the planned retry.
      mjpeg: mode === 'mjpeg',
      mjpegStream: null,
      mjpegStandby: null,
      mjpegRetryTimer: null,
      // A video camera that lists a still: the still is in front while the
      // first session connects behind it (until it plays or fails).
      stillFirst: false,
      // SPEC 22.9: LIVE ONLY was on when this video or MJPEG runtime was made.
      // Then no still is ever shown or asked for it (no still first, none
      // after a failure; frames.js refreshProjectionImage asks nothing).
      liveOnly: mode !== 'image' && layerState._liveOnly === true,
      disposed: false,
    };

    parts.frames.paintProjectionPlaceholder(
      ctx,
      record.camera,
      null,
      'connecting',
    );

    if (
      mode === 'video' &&
      record.camera.hasStill === true &&
      !runtime.liveOnly
    ) {
      // Breaker must-fix 4: a video camera that lists a still (Caltrans)
      // shows it at once, refreshed as a still camera's, while its first
      // session connects behind it like a reconnect probe (with the normal
      // start deadline); the first moving picture takes over the plane.
      runtime.mode = 'image';
      runtime.stillFirst = true;
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      armRuntimeImage(record, runtime, img);
      runtime.image = img;
      const { video, bindVideoTexture } = createVideoElement(runtime);
      const probe = { video, bindVideoTexture, playback: null };
      runtime.recovery = {
        timer: null,
        nextAt: null,
        probe,
        waitingVisible: false,
      };
      probe.playback = startVideoSession(record, runtime, video);
    } else if (mode === 'video') {
      // The first attempt keeps today's 30 s start deadline.
      const { video } = createVideoElement(runtime);
      runtime.video = video;
      runtime.playback = startVideoSession(record, runtime, video);
    } else if (mode === 'mjpeg') {
      startMjpegStream(record, runtime);
    } else {
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      armRuntimeImage(record, runtime, img);
      runtime.image = img;
    }

    // Monitor plane = the frustum's far cap: video feeds bind the video element
    // directly (the renderer reads it every frame); image feeds start on the
    // placeholder canvas and switch to double-buffer swaps at <=1Hz.
    const geometry =
      record.frustumGeometry ||
      parts.geometry.computeFrustumGeometry(
        record.camera,
        parts.ground.groundAltFor(record),
        record.probeClampRangeM,
      );
    const positions =
      record.frustumPositions || parts.rendering.frustumCartesians(geometry);
    createProjectionPlane(record, runtime, geometry, positions);

    return runtime;
  }

  /**
   * Lazily initializes the projection runtime for a record if it doesn't exist yet.
   * @param {Object} record - Camera record.
   * @returns {Object|null} The record's projection runtime.
   */

  function ensureProjectionRuntime(record) {
    if (!record) return null;
    if (record.projection && !record.projection.disposed)
      return record.projection;
    const runtime = createProjectionRuntime(record);
    record.projection = runtime;
    if (runtime) {
      layerState._projectionEntities.push(runtime);
    }
    // A still-first camera asks for its still at once.
    if (runtime?.stillFirst) parts.frames.refreshProjectionImage(record, true);
    return runtime;
  }

  /**
   * Tears down a projection runtime: stops video playback, removes the monitor
   * plane, and clears its host label if it owns the active source.
   * @param {Object} runtime - Projection runtime to destroy.
   */

  function destroyProjectionRuntime(runtime) {
    if (!runtime || runtime.disposed) return;
    cancelVideoRecovery(runtime);
    closeMjpegStream(runtime);
    clearTimeout(runtime.mjpegRetryTimer);
    runtime.mjpegRetryTimer = null;
    runtime.disposed = true;
    runtime.playback?.dispose();
    runtime.playback = null;
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
    }
    if (runtime.video) {
      runtime.video.pause();
      runtime.video.removeAttribute('src');
      runtime.video.load();
    }
    if (runtime.plane) {
      parts.drawSets.removePlane(runtime.plane);
      runtime.plane = null;
    }
    if (layerState._projectionOverlayOwnerId === runtime.cameraId)
      clearProjectionOverlay();
    runtime.overlayEntry = null;
    runtime.labelPosition = null;
    runtime.planeSource = null;
  }

  function startProjectionLoop() {
    if (layerState._projectionRaf) return;
    if (!parts.model.projectionLoopIsNeeded()) return;
    // The armed projection loop uploads video textures / runs focus fades per
    // frame — the scene must render continuously while it runs. Released when
    // the tick self-stops. (perf wave 2)
    holdContinuousRender('cctv-projection');

    const tick = () => {
      if (!layerState._viewer || !parts.model.projectionLoopIsNeeded()) {
        layerState._projectionRaf = 0;
        releaseContinuousRender('cctv-projection');
        return;
      }

      parts.rendering.refreshCctvFocusStyles(performance.now());

      const active = parts.selection.getActiveRecord();
      if (layerState._enabled && layerState._showProjection && active) {
        ensureProjectionRuntime(active);
        if (active.projection && !active.projection.video) {
          parts.frames.drawProjectionFrame(active);
          parts.frames.refreshProjectionTextures(active);
        }
      }

      layerState._projectionRaf = requestAnimationFrame(tick);
    };

    layerState._projectionRaf = requestAnimationFrame(tick);
  }

  /** Cancels the projection animation loop. */

  function stopProjectionLoop() {
    if (layerState._projectionRaf) {
      cancelAnimationFrame(layerState._projectionRaf);
      layerState._projectionRaf = 0;
    }
    releaseContinuousRender('cctv-projection');
  }

  /**
   * Pauses video playback on all non-active camera projections and resumes
   * the active one (if projection is enabled).
   * @param {string|null} activeId - ID of the currently active camera.
   */

  /**
   * The active camera's decoded <video>, for a second surface (the panel card)
   * to paint from. Null when the active feed is a still or not yet attached.
   * @returns {HTMLVideoElement|null}
   */
  function getActiveVideoElement() {
    if (!layerState._enabled) return null;
    const runtime = parts.selection.getActiveRecord()?.projection;
    if (runtime?.mjpegStream && runtime.liveState === 'playing')
      return runtime.mjpegStream.image;
    return runtime?.video || null;
  }

  function pauseInactiveProjectionFeeds(activeId) {
    for (const record of layerState._records) {
      const runtime = record.projection;
      const active = record.camera.id === activeId && layerState._enabled;
      // An MJPEG stream is only open for the active camera; so is a
      // still-first camera's first session (it ends as a video's would).
      if (
        (runtime?.mjpeg === true || runtime?.stillFirst === true) &&
        !active
      ) {
        destroyProjectionRuntime(runtime);
        record.projection = null;
        layerState._projectionEntities = layerState._projectionEntities.filter(
          (entry) => entry !== runtime,
        );
        continue;
      }
      // Stills that stand in for a failed stream are kept (B9); their
      // retries are parked while the camera is not shown and go on, with
      // the remembered count and not before the remembered time, when it is.
      if (runtime?.fallbackFromVideo === true) {
        if (!active) cancelVideoRecovery(runtime, { park: true });
        else if (
          runtime.recoveryParked &&
          !runtime.videoUnsupported &&
          runtime.recovery === null
        )
          scheduleVideoRecovery(record, runtime, { resume: true });
        continue;
      }
      if (!runtime?.video) continue;
      if (active) {
        runtime.video.play().catch(() => {});
      } else {
        destroyProjectionRuntime(runtime);
        record.projection = null;
        layerState._projectionEntities = layerState._projectionEntities.filter(
          (entry) => entry !== runtime,
        );
      }
    }
  }
  /**
   * The page became visible again (one listener, lifecycle.js). A playing
   * stream is asked to play; a retry that came due while the page was hidden
   * starts at once, with its count kept. A retry that is still waiting out
   * its time keeps waiting (D11).
   */
  function handleVisibilityChange() {
    if (typeof document === 'undefined' || document.hidden) return;
    if (!layerState._enabled) return;
    const record = parts.selection?.getActiveRecord?.();
    const runtime = record?.projection;
    if (!runtime || runtime.disposed) return;
    if (runtime.video) {
      try {
        runtime.video.play?.()?.catch?.(() => {});
      } catch {
        // A refused play changes nothing.
      }
      return;
    }
    if (
      runtime.fallbackFromVideo &&
      runtime.recovery?.waitingVisible === true
    ) {
      runtime.recoveryNotBefore = 0;
      scheduleVideoRecovery(record, runtime, { resume: true });
    }
  }

  return {
    createCctvProjectionOverlayEntry,
    handleVisibilityChange,
    getActiveVideoElement,
    updatePlanePlacement,
    clearProjectionOverlay,
    setPlaneVisible,
    setPlaneSource,
    plainPlaneSource,
    createProjectionPlane,
    createProjectionRuntime,
    ensureProjectionRuntime,
    destroyProjectionRuntime,
    noteMjpegPicture,
    endMjpegStream,
    startProjectionLoop,
    stopProjectionLoop,
    pauseInactiveProjectionFeeds,
  };
}
