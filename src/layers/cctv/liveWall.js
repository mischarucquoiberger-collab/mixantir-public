import {
  sunElevationDeg,
  inWorldPickDaylight,
  sunIsUp,
} from '../../data/cctvWorldPick.js';
import { attachCctvVideo } from './videoPlayback.js';

/**
 * The live wall (SPEC 22.5): with LIVE ONLY on, the camera wall is a wall of
 * playing video. Every tile owns one media element: a `<video>` played
 * through `attachCctvVideo` with the tile purpose, or an MJPEG `<img>` that
 * is renewed 20 s into each stream (the big viewer's recipe in
 * projection.js, written small here). Never a still.
 */

/** At most this many tiles. */
export const LIVE_WALL_TILES = 8;
/** At most this many tiles of one operator (the relay's share per operator). */
export const LIVE_WALL_PER_OPERATOR = 2;
/** At most this many bench cameras per operator. */
export const LIVE_WALL_BENCH_PER_OPERATOR = 4;
/** The two tiles of one operator are at least this far apart when possible. */
export const LIVE_WALL_MIN_APART_KM = 20;
/** The sample stays the same this long (a reopened wall shows the same cameras). */
export const LIVE_WALL_SAMPLE_MS = 10 * 60_000;
/** Tiles start this far apart, so the relay is not asked for eight at once. */
export const LIVE_WALL_STAGGER_MS = 300;
/** At most this many bench cameras take one box after its first one failed. */
export const LIVE_WALL_MAX_BOX_SWAPS = 3;
/** An MJPEG stream is renewed this long after its first picture. */
export const LIVE_WALL_MJPEG_RENEW_MS = 20_000;
/** How often an MJPEG image is looked at for its first picture. */
export const LIVE_WALL_MJPEG_POLL_MS = 100;
/** A tile's first MJPEG stream must show a picture within this. */
export const LIVE_WALL_MJPEG_FIRST_MS = 8000;
/** A standby must show its first picture within this. */
export const LIVE_WALL_MJPEG_STANDBY_MS = 4000;
/** A failed standby is tried once more this long after. */
export const LIVE_WALL_MJPEG_RETRY_MS = 1000;
/**
 * Tries a standby gets per renewal. When both fail the tile keeps its
 * picture until its stream ends, then starts the same camera once more as a
 * fresh stream (SPEC 22.8); only a failed fresh start gives the box away.
 */
export const LIVE_WALL_MJPEG_TRIES = 2;
/**
 * A stream whose renewal failed counts as ended this long after its own
 * first picture, if no error said so earlier: Taiwan's camera host ends
 * every stream after about half a minute (30 to 34 s seen on 2026-11-29).
 */
export const LIVE_WALL_MJPEG_END_MS = 30_000;
/** Starts in one box (first start, restart, each replacement) are at least this far apart. */
export const LIVE_WALL_BOX_START_GAP_MS = 2000;

const EARTH_RADIUS_KM = 6371;
const DEG = Math.PI / 180;

function hashOf(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function distanceKm(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const operatorKey = (operator) =>
  String(operator ?? '')
    .trim()
    .toLowerCase();

/** The grid's columns for a wall of `count` tiles (8: 4x2, 6: 3x2, 4 and 2: 2 wide). */
export function liveWallColumns(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 1) return 1;
  if (n <= 4) return 2;
  if (n <= 6) return 3;
  return 4;
}

/**
 * Orders picks so that no two tiles of one operator stand side by side or
 * above each other in a grid of `columns`, when the picks allow it.
 */
export function arrangeLiveTiles(picks, columns) {
  const left = [...picks];
  const placed = [];
  const width = Math.max(1, Math.floor(columns) || 1);
  while (left.length) {
    const i = placed.length;
    const near = new Set();
    if (i % width > 0) near.add(operatorKey(placed[i - 1].operator));
    if (i >= width) near.add(operatorKey(placed[i - width].operator));
    let index = left.findIndex((pick) => !near.has(operatorKey(pick.operator)));
    if (index < 0) index = 0;
    placed.push(left.splice(index, 1)[0]);
  }
  return placed;
}

/**
 * Picks the live wall from cameras with a video feed:
 * `cameras` = [{id, name, city, operator, lat, lon, feedType}]. At most 2
 * per operator and `count` tiles, daylight first, the two of one operator at
 * least 20 km apart when possible, never neighbours in the grid; a bench of
 * up to 4 more per operator, nearest-first order not implied. The order is
 * seeded by the ten-minute window of `nowMs`, so it holds for that window.
 * @returns {{tiles: Object[], bench: Object[], columns: number}}
 */
export function pickLiveCameras(
  cameras,
  {
    nowMs = Date.now(),
    count = LIVE_WALL_TILES,
    perOperator = LIVE_WALL_PER_OPERATOR,
    benchPerOperator = LIVE_WALL_BENCH_PER_OPERATOR,
  } = {},
) {
  const window = Math.floor(nowMs / LIVE_WALL_SAMPLE_MS);
  const judgedAt = window * LIVE_WALL_SAMPLE_MS + LIVE_WALL_SAMPLE_MS / 2;
  const groups = new Map();
  for (const camera of cameras || []) {
    const id = typeof camera?.id === 'string' ? camera.id : '';
    const lat = Number(camera?.lat);
    const lon = Number(camera?.lon);
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const operator = String(camera.operator ?? '').trim();
    const key = operator.toLowerCase();
    const sunDeg = sunElevationDeg(lat, lon, judgedAt);
    const pick = {
      id,
      name: String(camera.name ?? ''),
      city: String(camera.city ?? ''),
      operator,
      lat,
      lon,
      feedType: camera.feedType === 'mjpeg' ? 'mjpeg' : 'hls',
      daylight: inWorldPickDaylight(sunDeg),
      sunUp: sunIsUp(sunDeg),
      sunDeg,
      rank: hashOf(`${window}|${id}`),
    };
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pick);
  }
  const operators = [];
  for (const [key, list] of groups) {
    list.sort(
      (a, b) => Number(b.daylight) - Number(a.daylight) || a.rank - b.rank,
    );
    const chosen = [list[0]];
    if (perOperator > 1 && list.length > 1) {
      const far = list.find(
        (pick, i) =>
          i > 0 && distanceKm(list[0], pick) >= LIVE_WALL_MIN_APART_KM,
      );
      chosen.push(far ?? list[1]);
    }
    const rest = list.filter((pick) => !chosen.includes(pick));
    operators.push({
      key,
      daylight: list[0].daylight,
      rank: hashOf(`${window}|operator|${key}`),
      chosen: chosen.slice(0, Math.max(1, perOperator)),
      bench: rest.slice(0, Math.max(0, benchPerOperator)),
    });
  }
  operators.sort(
    (a, b) => Number(b.daylight) - Number(a.daylight) || a.rank - b.rank,
  );
  const limit = Math.max(0, Math.floor(count));
  // First one camera of each operator, then the second ones: more operators
  // before more of one.
  const firsts = operators.map((op) => op.chosen[0]);
  const seconds = operators.map((op) => op.chosen[1]).filter(Boolean);
  const picked = [...firsts, ...seconds].slice(0, limit);
  const inWall = new Set(picked.map((pick) => operatorKey(pick.operator)));
  const bench = [];
  for (const op of operators) {
    if (!inWall.has(op.key)) continue;
    // A second camera that did not fit leads its operator's bench.
    for (const pick of op.chosen) if (!picked.includes(pick)) bench.push(pick);
    bench.push(...op.bench);
  }
  // Daylight tiles first, then the night ones, each row without neighbours.
  picked.sort((a, b) => Number(b.daylight) - Number(a.daylight));
  const columns = liveWallColumns(picked.length);
  const strip = ({ rank, sunDeg, ...pick }) => pick;
  return {
    tiles: arrangeLiveTiles(picked, columns).map(strip),
    bench: bench.map(strip),
    columns,
  };
}

/**
 * The live wall's engine for one layer: `liveSample()` and
 * `openLiveWallSession()`.
 * @param {Object} context - The layer context ({ state, parts, source }).
 * @param {Object} [runtime] - Test seams; every default is the browser's.
 */
export function createLiveWall(
  { state: layerState, parts, source },
  runtime = {},
) {
  const now = runtime.now ?? (() => Date.now());
  const setTimer =
    runtime.setTimer ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer?.unref?.();
      return timer;
    });
  const clearTimer = runtime.clearTimer ?? ((timer) => clearTimeout(timer));
  const attachVideo = runtime.attachVideo ?? attachCctvVideo;
  const documentOf = () =>
    runtime.documentRef !== undefined
      ? runtime.documentRef
      : typeof document !== 'undefined'
        ? document
        : null;

  let memo = null;
  let current = null;
  /** Takes the open session's borrowed camera from it (null: none open). */
  let takeSuspended = null;

  /** Whether a camera plays live video on this wall (HLS or MJPEG, not the overlay). */
  function isLiveCamera(camera) {
    const model = parts.model;
    if (!camera || model.isBrowserOverlayCamera(camera)) return false;
    if (camera.browserMediaUrl) return false;
    const type = String(camera.feedType ?? '').toLowerCase();
    return (
      type === 'mjpeg' || (type === 'hls' && model.isVideoFeedCamera(camera))
    );
  }

  /**
   * The wall's cameras from the loaded list; the same answer for ten
   * minutes while the list is the same. Empty while the layer is off.
   */
  function liveSample({ nowMs = now() } = {}) {
    // The list is not there yet (SPEC 22.8): it is being read, reloaded in
    // place, or init has built the records but enable() has not run yet
    // (enable waits for init, which can wait for ground heights, so the
    // panel may already count the cameras). `pending` tells the wall to
    // wait instead of calling the list empty.
    const loading =
      layerState._catalogLoading === true || Boolean(layerState._catalogReload);
    if (!layerState._enabled || loading) {
      memo = null;
      return { tiles: [], bench: [], columns: 1, pending: true };
    }
    const records = layerState._records || [];
    if (
      memo &&
      memo.records === records &&
      memo.length === records.length &&
      nowMs >= memo.at &&
      nowMs - memo.at < LIVE_WALL_SAMPLE_MS
    )
      return memo.result;
    const cameras = [];
    for (const record of records) {
      const camera = record?.camera;
      if (!isLiveCamera(camera)) continue;
      cameras.push({
        id: camera.id,
        name: camera.name,
        city: camera.city,
        operator: camera.provider,
        lat: camera.lat,
        lon: camera.lon,
        feedType: String(camera.feedType).toLowerCase(),
      });
    }
    const result = pickLiveCameras(cameras, { nowMs });
    memo = { at: nowMs, records, length: records.length, result };
    return result;
  }

  /**
   * Opens a live wall session. It reports `onChange({closed: false, tiles})`
   * at every change and `onChange({closed: true, tiles: []})` once when it
   * closes itself because the layer went off. `close()` releases every
   * stream in the same tick.
   *
   * With `suspendActive` (SPEC 22.8) the layer's active camera is cleared in
   * place (no flight) before any tile starts, so the wall gets both relay
   * sessions of every operator. `close()` puts the active camera back as the
   * wall found it (SPEC 22.9), chosen or provisional, with
   * `_openingCameraProvisional` and `_autoHopSuspended` as they were: the
   * suspension is not the person's deselect. Nothing comes back when the
   * layer went off, another camera is active meanwhile, or the camera left
   * the list. `close({ resume: false })` (a pick, a destroy) leaves it
   * cleared. `layerState._liveWallOpen` is true from the session's start
   * until it stops, also when it closes itself.
   */
  function openLiveWallSession({
    tiles,
    bench = [],
    onChange,
    suspendActive = false,
  } = {}) {
    // A newer session takes over the camera the open one borrowed, so the
    // old handle's close puts nothing back under this wall; it comes back
    // when this one closes.
    let suspended = current ? (takeSuspended?.() ?? null) : null;
    current?.stop();
    current = null;
    takeSuspended = null;
    if (suspendActive && layerState._enabled && layerState._activeCameraId) {
      const id = layerState._activeCameraId;
      const chosen = layerState._openingCameraProvisional !== true;
      const flags = {
        provisional: layerState._openingCameraProvisional,
        autoHopSuspended: layerState._autoHopSuspended,
      };
      if (parts.selection?.deactivateActiveCamera?.())
        suspended = { id, chosen, flags };
    }
    const resume = () => {
      const held = suspended;
      suspended = null;
      if (
        !held ||
        !layerState._enabled ||
        layerState._activeCameraId ||
        !layerState._recordById?.has(held.id)
      )
        return;
      parts.selection?.setActiveCamera?.(held.id);
      if (layerState._activeCameraId !== held.id) return;
      // setActiveCamera ends the opening pick and the auto-hop pause; the
      // wall only borrowed the camera, so both read as before it opened.
      layerState._openingCameraProvisional = held.flags.provisional;
      layerState._autoHopSuspended = held.flags.autoHopSuspended;
      parts.presentation?.notifyListeners?.();
    };
    const report = (change) => {
      try {
        onChange?.(change);
      } catch (error) {
        console.warn('[Data:CCTV] live wall listener error:', error);
      }
    };
    if (!layerState._enabled) {
      let cancelled = false;
      Promise.resolve().then(() => {
        if (!cancelled) report({ closed: true, tiles: [] });
      });
      return {
        suspended: null,
        close() {
          cancelled = true;
        },
      };
    }
    const session = createSession(tiles, bench, (change) => {
      // The layer went off: nothing is selected again.
      if (change?.closed) suspended = null;
      report(change);
    });
    current = session;
    takeSuspended = () => {
      const held = suspended;
      suspended = null;
      return held;
    };
    session.start();
    return {
      suspended: suspended
        ? { id: suspended.id, chosen: suspended.chosen }
        : null,
      close: ({ resume: again = true } = {}) => {
        const stopped = session.stop();
        if (again) resume();
        else suspended = null;
        return stopped;
      },
    };
  }

  function createSession(tilePicks, benchPicks, report) {
    const valid = (pick) => typeof pick?.id === 'string' && pick.id !== '';
    const benchQueue = (Array.isArray(benchPicks) ? benchPicks : []).filter(
      valid,
    );
    const documentRef = documentOf();
    const boxes = (Array.isArray(tilePicks) ? tilePicks : [])
      .filter(valid)
      .map((pick, slot) => newBox(pick, slot, 0, null));
    const columns = liveWallColumns(boxes.length);
    // The grid is set by the opening count: a box that leaves leaves its
    // place empty, so no other box moves.
    const rows = Math.max(1, Math.ceil(boxes.length / columns));
    let closed = false;
    const hidden = () => documentRef?.hidden === true;

    function newBox(pick, slot, swaps, lastStartAt) {
      return {
        slot,
        pick,
        swaps,
        // When this box last started a stream (kept across replacements).
        lastStartAt,
        state: 'connecting',
        element: null,
        behindMs: null,
        openedAt: 0,
        firstPictureMs: null,
        gone: false,
        run: null,
        startTimer: null,
      };
    }

    const viewOf = (box) => ({
      slot: box.slot,
      id: box.pick.id,
      name: String(box.pick.name ?? ''),
      city: String(box.pick.city ?? ''),
      operator: String(box.pick.operator ?? ''),
      feedType: box.pick.feedType === 'mjpeg' ? 'mjpeg' : 'hls',
      daylight: box.pick.daylight === true,
      sunUp: box.pick.sunUp === true,
      state: box.state,
      element: box.element,
      behindMs: box.behindMs,
      firstPictureMs: box.firstPictureMs,
      swaps: box.swaps,
      columns,
    });
    const publish = () => {
      if (!closed)
        report({
          closed: false,
          columns,
          rows,
          tiles: boxes.filter((box) => !box.gone).map(viewOf),
        });
    };

    const onLayerChange = () => {
      if (!layerState._enabled) closeItself();
    };
    const onVisibility = () => {
      if (closed) return;
      if (hidden()) {
        for (const box of boxes) release(box);
        publish();
      } else connectAll();
    };

    function start() {
      layerState._liveWallOpen = true;
      layerState._listeners?.add(onLayerChange);
      documentRef?.addEventListener?.('visibilitychange', onVisibility);
      publish();
      if (!hidden()) connectAll();
    }

    /** Connects every box that has no stream, LIVE_WALL_STAGGER_MS apart. */
    function connectAll() {
      let order = 0;
      for (const box of boxes) {
        if (box.gone || box.run || box.startTimer) continue;
        box.state = 'connecting';
        const delay = order * LIVE_WALL_STAGGER_MS;
        order += 1;
        if (delay === 0) connect(box);
        else
          box.startTimer = setTimer(() => {
            box.startTimer = null;
            connect(box);
          }, delay);
      }
      publish();
    }

    /** Releases a box's stream and timers; the box keeps its camera. */
    function release(box) {
      clearTimer(box.startTimer);
      box.startTimer = null;
      const run = box.run;
      box.run = null;
      if (run) run.stop();
      box.element = null;
      box.behindMs = null;
      if (!box.gone) box.state = 'connecting';
    }

    /** Wait before a box's next start, so its starts stay 2 s apart. */
    const startWait = (box) =>
      box.lastStartAt === null
        ? 0
        : Math.max(0, box.lastStartAt + LIVE_WALL_BOX_START_GAP_MS - now());

    function connect(box) {
      if (closed || box.gone || box.run || hidden()) return;
      const wait = startWait(box);
      if (wait > 0) {
        if (!box.startTimer)
          box.startTimer = setTimer(() => {
            box.startTimer = null;
            connect(box);
          }, wait);
        return;
      }
      const camera = layerState._recordById?.get(box.pick.id)?.camera;
      if (!camera) {
        fail(box, null, 'missing');
        return;
      }
      box.lastStartAt = now();
      box.openedAt = now();
      box.state = 'connecting';
      box.behindMs = null;
      const run =
        box.pick.feedType === 'mjpeg'
          ? runMjpeg(box, camera)
          : runHls(box, camera);
      box.run = run;
      box.element = run.element;
      publish();
    }

    function firstPicture(box, run) {
      if (box.run !== run) return;
      if (box.firstPictureMs === null)
        box.firstPictureMs = Math.max(0, now() - box.openedAt);
    }

    function runHls(box, camera) {
      const video = documentRef.createElement('video');
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.setAttribute?.('muted', '');
      video.setAttribute?.('playsinline', '');
      video.className = 'camera-wall-tile__media';
      const run = { element: video, handle: null, stop: null };
      run.handle = attachVideo(video, source.getMediaUrl(camera), 'hls', {
        purpose: 'tile',
        reportBusy: true,
        onState: (state) => {
          if (closed || box.run !== run) return;
          if (state === 'playing') firstPicture(box, run);
          box.state = state;
          publish();
        },
        onLatency: (ms) => {
          if (closed || box.run !== run) return;
          box.behindMs = Number.isFinite(ms) && ms >= 0 ? ms : null;
          publish();
        },
        onFailure: (reason) => {
          if (closed || box.run !== run) return;
          fail(box, run, reason);
        },
      });
      run.stop = () => {
        try {
          run.handle?.dispose?.();
        } catch {
          // A player that fails to stop has nothing left to show.
        }
        video.remove?.();
      };
      return run;
    }

    /**
     * One MJPEG tile: an `<img>` on the camera's stream, and 20 s after its
     * first picture a standby `<img>` beside it that takes over at its own
     * first picture (two tries, 1 s apart). An `<img>` cannot read the
     * relay's busy answer, so two failed tries do not fail the tile: it keeps
     * its picture until its stream ends (an error, or LIVE_WALL_MJPEG_END_MS
     * after its first picture) and then starts the same camera once more as
     * a fresh stream. Only a fresh start with no picture within
     * LIVE_WALL_MJPEG_FIRST_MS gives the box away.
     */
    function runMjpeg(box, camera) {
      const base = source.getMediaUrl(camera);
      let renewals = 0;
      const timers = new Set();
      const later = (fn, ms) => {
        const timer = setTimer(() => {
          timers.delete(timer);
          fn();
        }, ms);
        timers.add(timer);
        return timer;
      };
      const cancel = (timer) => {
        if (!timer) return;
        timers.delete(timer);
        clearTimer(timer);
      };
      const open = () => {
        const image = documentRef.createElement('img');
        image.className = 'camera-wall-tile__media';
        image.alt = '';
        image.decoding = 'async';
        renewals += 1;
        image.src =
          renewals === 1
            ? base
            : `${base}${base.includes('?') ? '&' : '?'}renew=${now()}`;
        return image;
      };
      const shut = (image) => {
        if (!image) return;
        image.onerror = null;
        image.onload = null;
        // A multipart load ends only when src is emptied.
        image.src = '';
        image.removeAttribute?.('src');
        image.remove?.();
      };
      const run = { element: null, stop: null, swaps: 0 };
      let playing = open();
      let standby = null;
      let poll = null;
      let deadline = null;
      let renew = null;
      let ending = null;
      let tries = 0;
      run.element = playing;

      const failTile = (reason) => {
        if (closed || box.run !== run) return;
        fail(box, run, reason);
      };
      const watch = (image, onPicture, waitMs, onMiss) => {
        cancel(poll);
        cancel(deadline);
        const look = () => {
          poll = null;
          if (image.naturalWidth > 0) {
            cancel(deadline);
            deadline = null;
            onPicture();
          } else poll = later(look, LIVE_WALL_MJPEG_POLL_MS);
        };
        deadline = later(() => {
          deadline = null;
          cancel(poll);
          poll = null;
          onMiss();
        }, waitMs);
        image.onerror = () => {
          cancel(poll);
          cancel(deadline);
          poll = null;
          deadline = null;
          onMiss();
        };
        look();
      };
      let playingSince = 0;
      const takeOver = (image) => {
        const old = playing;
        playing = image;
        standby = null;
        tries = 0;
        playingSince = now();
        cancel(ending);
        ending = null;
        playing.onerror = () => streamEnded();
        if (old !== image) {
          run.swaps += 1;
          shut(old);
        }
        run.element = playing;
        box.element = playing;
        box.state = 'playing';
        armRenewal();
        publish();
      };
      const armRenewal = () => {
        cancel(renew);
        renew = later(openStandby, LIVE_WALL_MJPEG_RENEW_MS);
      };
      // The playing stream ended (or is due to): the same camera once more.
      const streamEnded = () => {
        if (closed || box.run !== run) return;
        cancel(ending);
        cancel(renew);
        cancel(poll);
        cancel(deadline);
        ending = renew = poll = deadline = null;
        if (standby) shut(standby);
        standby = null;
        freshStart();
      };
      const freshStart = () => {
        if (closed || box.run !== run) return;
        const wait = startWait(box);
        if (wait > 0) {
          renew = later(() => {
            renew = null;
            freshStart();
          }, wait);
          return;
        }
        box.lastStartAt = now();
        box.state = 'recovering';
        publish();
        const fresh = open();
        standby = fresh;
        watch(
          fresh,
          () => takeOver(fresh),
          LIVE_WALL_MJPEG_FIRST_MS,
          () => {
            shut(fresh);
            if (standby === fresh) standby = null;
            failTile('restart-failed');
          },
        );
      };
      const openStandby = () => {
        renew = null;
        if (closed || box.run !== run) return;
        tries += 1;
        standby = open();
        const candidate = standby;
        watch(
          candidate,
          // The standby shows its first picture: it takes over at once.
          () => takeOver(candidate),
          LIVE_WALL_MJPEG_STANDBY_MS,
          () => {
            shut(candidate);
            if (standby === candidate) standby = null;
            if (tries < LIVE_WALL_MJPEG_TRIES)
              renew = later(openStandby, LIVE_WALL_MJPEG_RETRY_MS);
            else {
              // Both tries failed (a full relay looks the same as a dead
              // camera to an <img>): keep the picture until the stream ends.
              playing.onerror = () => streamEnded();
              ending = later(
                streamEnded,
                Math.max(0, playingSince + LIVE_WALL_MJPEG_END_MS - now()),
              );
            }
          },
        );
      };
      watch(
        playing,
        () => {
          if (closed || box.run !== run) return;
          firstPicture(box, run);
          takeOver(playing);
        },
        LIVE_WALL_MJPEG_FIRST_MS,
        () => failTile('startup-timeout'),
      );
      run.stop = () => {
        for (const timer of timers) clearTimer(timer);
        timers.clear();
        poll = deadline = renew = ending = null;
        shut(standby);
        shut(playing);
        standby = null;
      };
      return run;
    }

    /**
     * A box's stream failed: the next bench camera of the same operator
     * takes the box (at most LIVE_WALL_MAX_BOX_SWAPS); a busy relay, or no
     * camera left, and the box leaves the wall.
     */
    function fail(box, run, reason) {
      if (closed || box.gone) return;
      if (run && box.run !== run) return;
      release(box);
      const index =
        reason === 'busy' || box.swaps >= LIVE_WALL_MAX_BOX_SWAPS
          ? -1
          : benchQueue.findIndex(
              (pick) =>
                operatorKey(pick.operator) === operatorKey(box.pick.operator) &&
                !boxes.some((each) => !each.gone && each.pick.id === pick.id),
            );
      if (index < 0) {
        box.gone = true;
        box.state = 'gone';
        publish();
        return;
      }
      const [pick] = benchQueue.splice(index, 1);
      const next = newBox(pick, box.slot, box.swaps + 1, box.lastStartAt);
      boxes[boxes.indexOf(box)] = next;
      box.gone = true;
      connect(next);
      publish();
    }

    /** Releases every stream, timer and listener at once. */
    function stop() {
      if (closed) return false;
      closed = true;
      if (current?.stop === stop) current = null;
      // A newer session opened in the same tick sets it again in its start().
      layerState._liveWallOpen = false;
      for (const box of boxes) release(box);
      boxes.length = 0;
      benchQueue.length = 0;
      layerState._listeners?.delete(onLayerChange);
      documentRef?.removeEventListener?.('visibilitychange', onVisibility);
      return true;
    }

    function closeItself() {
      if (stop()) report({ closed: true, tiles: [] });
    }

    return { start, stop };
  }

  return { liveSample, openLiveWallSession };
}
