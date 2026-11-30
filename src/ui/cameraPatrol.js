import { t } from '../i18n/index.js';
import { EXCLUSIVE_SURFACE_CLASSES } from '../exclusiveSurfaces.js';

/** Kill switch: false leaves the patrol unwired (no button, no STOP state). */
export const CAMERA_PATROL_ENABLED = true;

/** Stops in one lap. The patrol never loops. */
export const CAMERA_PATROL_STOPS = 10;
/** Never two activations closer than this (the AUTO HOP floor is 8 s). */
export const CAMERA_PATROL_MIN_GAP_MS = 15000;
/** How long a stop stays after the panel shows its picture. */
export const CAMERA_PATROL_PICTURE_MS = 12000;
/** The latest a stop is left, picture or not. */
export const CAMERA_PATROL_MAX_GAP_MS = 25000;
/** How long a stop stays once the panel calls its camera offline or unavailable. */
export const CAMERA_PATROL_OFFLINE_MS = 5000;
/** The earliest an offline stop is left, after its activation. */
export const CAMERA_PATROL_OFFLINE_MIN_MS = 8000;
/** One timer, re-armed this often while a patrol runs. */
export const CAMERA_PATROL_TICK_MS = 500;
/** Flight time to each camera, as the camera wall's pick uses. */
export const CAMERA_PATROL_FLIGHT_SEC = 3.5;
/**
 * How long a stop with a picture stays once Google's 3D ground there has
 * loaded (round 3, 23 November 2026). After a jump to a far place the 3D
 * tiles show a blank, rough stand-in ground for some seconds, and it can
 * hide the camera's picture screen in the scene: in the job's real tours it
 * was still blank 6 to 8 s after the activation at some stops, and drawn at
 * 14 to 16 s at Hong Kong, so with 15 s a stop ended just as its ground
 * appeared. The real ground now gets 8 s on screen, inside the 25 s limit.
 */
export const CAMERA_PATROL_GROUND_MS = 8000;

/*
 * The memory guard (polish round 2, M1). With the owner's Cesium ion token
 * the globe shows Google's 3D cities, and the map library (CesiumJS 1.138.0)
 * keeps one object per tile of every street-level place it has shown until
 * the page is reloaded; the tileset's cache limit counts picture data only.
 * A lap flies to up to ten new places at one press, so the tour reads the
 * size of that tile tree before a lap and before each next stop, and does
 * not start, or ends, when another lap or stop would bring the page near its
 * JavaScript memory ceiling (where the tab or the app window dies). Source of
 * the figures: the two memory analyses of 23 November 2026 (memory-bound.md
 * and memory-bound.review.md, in the job's round-report folder): about 2,700
 * to 2,900 bytes of JavaScript heap per tile object (2,706 measured in the
 * Mac app, 2,900 from its starting figures) and about 32,000 tile objects
 * per new street-level place (26,113 counted in the Mac app, about 32,000
 * from the web lap's sampling profile); the ceiling (about 4 GB in Chrome
 * and in Electron) was not measured. docs/CCTV-CLIENT-STATES.md section 9.2
 * gives the arithmetic.
 */
/** Bytes of JavaScript heap per tile object of the globe's tile tree. */
export const CAMERA_PATROL_TILE_OBJECT_BYTES = 2900;
/** Tile objects one new street-level place adds to the tree. */
export const CAMERA_PATROL_TILES_PER_PLACE = 32000;
/** The page's heap ceiling when the browser gives none (jsHeapSizeLimit). */
export const CAMERA_PATROL_HEAP_CEILING_BYTES = 4 * 1024 ** 3;
/** A lap starts while its forecast tree stays under this share of the ceiling. */
export const CAMERA_PATROL_LAP_MEMORY_SHARE = 0.6;
/** A next stop starts while its forecast tree stays under this share. */
export const CAMERA_PATROL_STOP_MEMORY_SHARE = 0.7;

/** Whether `places` more new places keep the tree under `share` of the ceiling. */
const treeFits = (tiles, places, share, ceilingBytes) =>
  (tiles + places * CAMERA_PATROL_TILES_PER_PLACE) *
    CAMERA_PATROL_TILE_OBJECT_BYTES <
  share * ceilingBytes;

/**
 * Whether a lap of `stops` stops may start: (tile objects now + stops ×
 * 32,000) × 2,900 bytes under 60 % of the ceiling.
 * @param {?number} tiles The tile tree's size now; null when unknown.
 * @param {number} stops
 * @param {number} ceilingBytes
 * @returns {boolean} True also when the size is unknown.
 */
export function lapFitsMemory(tiles, stops, ceilingBytes) {
  if (tiles == null) return true;
  return treeFits(tiles, stops, CAMERA_PATROL_LAP_MEMORY_SHARE, ceilingBytes);
}

/**
 * Whether a next stop may start: (tile objects now + 32,000) × 2,900 bytes
 * under 70 % of the ceiling.
 * @param {?number} tiles The tile tree's size now; null when unknown.
 * @param {number} ceilingBytes
 * @returns {boolean} True also when the size is unknown.
 */
export function stopFitsMemory(tiles, ceilingBytes) {
  if (tiles == null) return true;
  return treeFits(tiles, 1, CAMERA_PATROL_STOP_MEMORY_SHARE, ceilingBytes);
}

/** A count a reader may give: a finite number, zero or more. */
const countOrNull = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;

/**
 * The number of tile objects in a 3D tileset's tile tree, for the memory
 * guard's reader (src/ui/applicationShell.js). The map library counts them
 * in the tileset's statistics (`numberOfTilesTotal`: raised for each tile of
 * every tileset file it reads, lowered only when a subtree expires, never by
 * the cache; a hidden tileset keeps its tree and its count). Null without a
 * tileset, for a destroyed one (its tree is gone, its old count stays) or
 * when the count cannot be read.
 * @param {?object} tileset
 * @returns {?number}
 */
export function tileTreeSizeOf(tileset) {
  try {
    if (!tileset || tileset.isDestroyed?.() === true) return null;
    return countOrNull(tileset.statistics?.numberOfTilesTotal);
  } catch {
    return null;
  }
}

/** Body classes that refuse a start and stop a running patrol. */
const BLOCKING_CLASSES = Object.freeze([
  ...EXCLUSIVE_SURFACE_CLASSES,
  'stories-mode',
]);

/** Panel states that mean "no picture is coming": the stop is cut short. */
const NO_PICTURE_STATES = new Set(['offline', 'unavailable']);

/** Operators compare trimmed and in lower case, as in the world pick. */
const operatorKey = (tile) =>
  String(tile?.operator ?? '')
    .trim()
    .toLowerCase();

/** The world pick's tile order: daylight first, then east to west. */
function eastToWest(a, b) {
  const lon = (tile) => (Number.isFinite(Number(tile?.lon)) ? +tile.lon : 0);
  return (
    Number(b?.daylight === true) - Number(a?.daylight === true) ||
    lon(b) - lon(a)
  );
}

/**
 * The stops of one lap, from the world sample and what the wall knows of its
 * cameras (`worldSample({ known: true }).known`, polish round A1). A camera
 * whose last wall answer brought no picture (offline or failed; such a
 * camera has also given its box away) is left out; where the wall gave its
 * box to a camera in daylight whose own answer brought a picture, that
 * camera takes its place (through a second replacement of the same box
 * too). A camera the wall has no answer for stays. Then the day rule: only
 * the daylight stops when there are at least two, otherwise all that are
 * left; in the pick's order (daylight first, east to west), one per camera
 * and per operator.
 * @param {?Object[]} tiles `worldSample().tiles`.
 * @param {?Map<string, {picture: boolean, replacedBy: ?Object}>} [known]
 * @returns {string[]} The camera ids, at most CAMERA_PATROL_STOPS.
 */
export function tourStops(tiles, known = null) {
  const answerOf = (id) => (known instanceof Map ? known.get(id) : null);
  const kept = [];
  const ids = new Set();
  const operators = new Set();
  const add = (tile) => {
    const id = tile?.id == null ? '' : String(tile.id);
    const operator = operatorKey(tile);
    if (!id || ids.has(id) || (operator && operators.has(operator))) return;
    ids.add(id);
    if (operator) operators.add(operator);
    kept.push(tile);
  };
  for (const tile of Array.isArray(tiles) ? tiles : []) {
    const answer = answerOf(String(tile?.id ?? ''));
    if (!answer || answer.picture) {
      add(tile);
      continue;
    }
    // Known to show no picture: left out. The camera that took its box may
    // take its place, once its own answer brought a picture.
    const seen = new Set([String(tile.id)]);
    let next = answer.replacedBy;
    while (next?.id != null && !seen.has(String(next.id))) {
      seen.add(String(next.id));
      const its = answerOf(String(next.id));
      if (!its) break;
      if (its.picture) {
        if (next.daylight === true) add(next);
        break;
      }
      next = its.replacedBy;
    }
  }
  const day = kept.filter((tile) => tile?.daylight === true);
  return (day.length >= 2 ? day : kept)
    .sort(eastToWest)
    .map((tile) => String(tile.id))
    .slice(0, CAMERA_PATROL_STOPS);
}

/**
 * FOLLOW THE SUN: the globe flies by itself from one daylight camera to the
 * next, up to ten stops from `layer.worldSample()` (daylight first, east to
 * west, one per operator) without the cameras the wall already found
 * offline (`tourStops`; kept when leaving them out would leave fewer than
 * two stops): only its daylight places when there are at least
 * two, fewer at hours when few operators have daylight, otherwise the sample
 * as it is. One lap, and it stops over the last camera with it
 * selected. Each stop goes through the shell's explicit camera focus, so
 * Cockpit and tracking refuse it as they refuse any camera flight, and any
 * refusal ends the patrol. Any other navigation ends it too
 * (`yieldToNavigation`, which the shell calls on every camera handoff).
 *
 * A stop is left 12 s after the panel shows its picture, never earlier than
 * 15 s after its activation and never later than 25 s; a camera the panel
 * calls offline or unavailable is left 5 s after it says so, never earlier
 * than 8 s after the activation (and never later than 25 s). It stops at
 * once on a press or wheel on the globe canvas or Escape, and within one
 * tick when Cameras is switched off, a surface takes the screen (Cockpit,
 * scene playback, recording, clean view, Stories) or another camera is
 * picked; it pauses while the page is hidden. One `setTimeout` chain, and
 * its listeners exist only between start and stop.
 *
 * The memory guard reads the size of the globe's tile tree before a lap
 * and before each next stop (`actions.readTileTreeSize`): a lap that would
 * bring it near the page's ceiling does not start, a stop that would ends
 * the lap there, as at its last stop; either says so once in a toast. An
 * unknown size (no reader, no photoreal tileset, a reader that throws) lets
 * the tour run as before.
 *
 * A stop with a picture also waits for Google's 3D ground there
 * (`actions.readGroundSettled`, read on each tick): it is left no earlier
 * than 8 s after the ground was first seen settled, that is the first of two
 * true answers on ticks in a row, both at least the flight's 3.5 s after the
 * activation (a true during the flight is the place flown from); until then
 * it runs on to the 25 s limit. A reader that is missing, answers null (no
 * 3D tiles shown) or anything but true or false, or throws leaves that stop
 * its earlier timing from then on. An offline stop is not held by it.
 *
 * @param {object} options
 * @param {object} options.layer The CCTV layer (`worldSample`,
 *   `selectCamera`, `focusCamera`).
 * @param {?EventTarget} options.canvas The globe canvas, or null.
 * @param {Document} options.documentRef
 * @param {() => {cameraId: string, hasFrame: boolean, loading: boolean,
 *   feedState: string}} options.readPanel What the camera panel shows.
 * @param {(state: {running: boolean}) => void} options.publish
 * @param {object} options.actions
 * @param {() => boolean} options.actions.isLayerEnabled
 * @param {() => Promise<*>} options.actions.enableLayer
 * @param {(activate: Function, focus: Function) => *} options.actions.runExplicitFocus
 * @param {(message: string) => void} options.actions.showToast
 * @param {() => ?number} [options.actions.readTileTreeSize] The tile objects
 *   of the globe's tile tree (`tileTreeSizeOf`); null when unknown.
 * @param {() => ?boolean} [options.actions.readGroundSettled] Whether the
 *   3D tiles in view have loaded (true) or still load (false); null when the
 *   globe shows no 3D tiles.
 * @returns {{start: () => Promise<boolean>, stop: (reason?: string) => void,
 *   isRunning: () => boolean, yieldToNavigation: () => void,
 *   memoryVerdict: () => object, destroy: () => void}}
 */
export function createCameraPatrol({
  layer,
  canvas = null,
  documentRef,
  readPanel,
  publish,
  actions,
}) {
  let destroyed = false;
  let running = false;
  let announced = false;
  let listening = false;
  let starting = null;
  let generation = 0;
  let timer = 0;
  let stops = [];
  let index = -1;
  let activatedAt = 0;
  let pictureAt = 0;
  let offlineAt = 0;
  /** The stop's first true ground answer of a run not yet two long; 0: none. */
  let groundTrueAt = 0;
  /** When the stop's ground was first seen settled; 0: not yet. */
  let groundAt = 0;
  /** The ground no longer counts for this stop (no reader, a null, a throw). */
  let groundOff = false;
  let seenOurs = false;
  let pausedAt = 0;
  let ownStep = false;

  const hidden = () => documentRef?.hidden === true;
  const blocked = () => {
    const list = documentRef?.body?.classList;
    return BLOCKING_CLASSES.some((name) => list?.contains?.(name) === true);
  };
  const reducedMotion = () => {
    const view = documentRef?.defaultView ?? globalThis;
    try {
      return (
        view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
      );
    } catch {
      return false;
    }
  };
  const layerOn = () => {
    try {
      return Boolean(actions?.isLayerEnabled?.());
    } catch {
      return false;
    }
  };
  const panelNow = () => {
    try {
      return readPanel?.() ?? {};
    } catch {
      return {};
    }
  };
  /** The tile objects of the globe's tile tree; null when unknown. */
  const tileTree = () => {
    try {
      return countOrNull(actions?.readTileTreeSize?.());
    } catch {
      return null;
    }
  };
  /** Whether the 3D ground in view has loaded; null when unknown. */
  const groundNow = () => {
    try {
      const settled = actions?.readGroundSettled?.();
      return typeof settled === 'boolean' ? settled : null;
    } catch {
      return null;
    }
  };
  /** The page's JavaScript heap ceiling: the browser's own, else 4 GB. */
  const heapCeiling = () => {
    const view = documentRef?.defaultView ?? globalThis;
    try {
      const limit = view?.performance?.memory?.jsHeapSizeLimit;
      if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0)
        return limit;
    } catch {
      // No figure: the default below.
    }
    return CAMERA_PATROL_HEAP_CEILING_BYTES;
  };
  const memoryFull = () =>
    actions?.showToast?.(
      t('Memory is nearly full · reload the window to tour again'),
    );

  const onPress = () => stop('user');
  const onKey = (event) => {
    if (event?.key === 'Escape') stop('user');
  };
  const onVisibility = () => {
    if (!running) return;
    if (hidden()) return pause();
    if (!pausedAt) return;
    const away = Math.max(0, Date.now() - pausedAt);
    pausedAt = 0;
    activatedAt += away;
    if (pictureAt) pictureAt += away;
    if (offlineAt) offlineAt += away;
    if (groundTrueAt) groundTrueAt += away;
    if (groundAt) groundAt += away;
    arm();
  };

  function listen() {
    if (listening) return;
    listening = true;
    canvas?.addEventListener?.('pointerdown', onPress, { passive: true });
    canvas?.addEventListener?.('wheel', onPress, { passive: true });
    // Capture phase: a dialog that stops its keydowns cannot hide Escape.
    documentRef?.addEventListener?.('keydown', onKey, { capture: true });
    documentRef?.addEventListener?.('visibilitychange', onVisibility);
  }

  function unlisten() {
    if (!listening) return;
    listening = false;
    canvas?.removeEventListener?.('pointerdown', onPress, { passive: true });
    canvas?.removeEventListener?.('wheel', onPress, { passive: true });
    documentRef?.removeEventListener?.('keydown', onKey, { capture: true });
    documentRef?.removeEventListener?.('visibilitychange', onVisibility);
  }

  function disarm() {
    if (timer) clearTimeout(timer);
    timer = 0;
  }

  /** The one timer: any earlier one is cleared first. */
  function arm() {
    disarm();
    if (running && !destroyed) timer = setTimeout(step, CAMERA_PATROL_TICK_MS);
  }

  function pause() {
    disarm();
    if (!pausedAt) pausedAt = Date.now();
  }

  /** When the current stop is left, from what the panel has shown. */
  function dueAt() {
    const floor = activatedAt + CAMERA_PATROL_MIN_GAP_MS;
    const cap = activatedAt + CAMERA_PATROL_MAX_GAP_MS;
    if (offlineAt)
      return Math.min(
        cap,
        Math.max(
          activatedAt + CAMERA_PATROL_OFFLINE_MIN_MS,
          offlineAt + CAMERA_PATROL_OFFLINE_MS,
        ),
      );
    // The 3D ground: 8 s after it was first seen settled, the limit until
    // then; nothing when it does not count for this stop.
    const ground = groundOff
      ? 0
      : groundAt
        ? groundAt + CAMERA_PATROL_GROUND_MS
        : cap;
    if (pictureAt)
      return Math.min(
        cap,
        Math.max(floor, pictureAt + CAMERA_PATROL_PICTURE_MS, ground),
      );
    return cap;
  }

  /** One tick's ground reading for the current stop (see dueAt). */
  function readGround(now) {
    if (groundOff) return;
    const settled = groundNow();
    if (settled === null) {
      groundOff = true;
      return;
    }
    if (groundAt) return;
    const landed = now - activatedAt >= CAMERA_PATROL_FLIGHT_SEC * 1000;
    if (!settled || !landed) groundTrueAt = 0;
    else if (!groundTrueAt) groundTrueAt = now;
    else groundAt = groundTrueAt;
  }

  function step() {
    timer = 0;
    if (!running || destroyed) return;
    if (!layerOn()) return stop('cameras-off');
    if (blocked()) return stop('surface');
    if (hidden()) return pause();
    if (index < 0) return activateNext();
    const id = stops[index];
    const panel = panelNow();
    const now = Date.now();
    if (panel.cameraId === id) {
      seenOurs = true;
      if (panel.hasFrame && !pictureAt) pictureAt = now;
      // An offline stop is cut short from the first reading that says so,
      // for as long as the panel keeps saying so.
      if (!NO_PICTURE_STATES.has(String(panel.feedState || ''))) offlineAt = 0;
      else if (!offlineAt) offlineAt = now;
    } else if (seenOurs && panel.cameraId) {
      // The person picked another camera: the patrol gives way.
      return stop('camera-changed');
    }
    readGround(now);
    if (now < dueAt()) return arm();
    if (index >= stops.length - 1) return stop('lap');
    // The memory guard, before each next stop: the lap ends here, as at its
    // last stop, and the toast says why.
    if (!stopFitsMemory(tileTree(), heapCeiling())) {
      stop('memory');
      return memoryFull();
    }
    activateNext();
  }

  function activateNext() {
    index += 1;
    const id = stops[index];
    activatedAt = Date.now();
    pictureAt = 0;
    offlineAt = 0;
    groundTrueAt = 0;
    groundAt = 0;
    groundOff = false;
    seenOurs = false;
    let result = false;
    // The shell announces every explicit navigation (yieldToNavigation);
    // this stop's own one must not end the patrol.
    ownStep = true;
    try {
      result = actions.runExplicitFocus(
        () => (layer.selectCamera(id) ? id : null),
        (cameraId) => layer.focusCamera(cameraId, CAMERA_PATROL_FLIGHT_SEC),
      );
    } catch {
      result = false;
    } finally {
      ownStep = false;
    }
    if (!running) return;
    if (result !== 'focused') return stop('refused');
    arm();
  }

  /** The stops of a lap started now; null when the sample cannot be read. */
  function lapIds() {
    let sample = null;
    try {
      sample = layer.worldSample({
        count: CAMERA_PATROL_STOPS,
        bench: 0,
        known: true,
      });
    } catch {
      return null;
    }
    // FOLLOW THE SUN keeps to daylight and to cameras with a picture: the
    // pick fills up with night cameras when few operators have daylight, so
    // the lap is shorter at those hours (tourStops).
    let ids = tourStops(sample?.tiles, sample?.known);
    // Fewer than two left (for a while after a short outage the wall knows
    // nearly every camera as offline): the pick as it is, so the button still
    // starts a tour; each offline stop is then cut short (dueAt).
    if (ids.length < 2) ids = tourStops(sample?.tiles);
    return ids;
  }

  /**
   * What the memory guard reads and decides now (for QA scripts and the
   * owner's checks): the tile tree's size (null: unknown), the ceiling, the
   * stops a lap started now would have (null while unknown or Cameras is
   * off), and whether a lap and a next stop may start. Changes nothing.
   * @returns {{tiles: ?number, ceilingBytes: number, lapStops: ?number,
   *   lap: boolean, nextStop: boolean}}
   */
  function memoryVerdict() {
    const tiles = tileTree();
    const ceilingBytes = heapCeiling();
    const ids = tiles != null && !destroyed && layerOn() ? lapIds() : null;
    const lapStops = ids ? ids.length : null;
    return {
      tiles,
      ceilingBytes,
      lapStops,
      lap:
        lapStops == null ||
        lapStops < 2 ||
        lapFitsMemory(tiles, lapStops, ceilingBytes),
      nextStop: stopFitsMemory(tiles, ceilingBytes),
    };
  }

  async function begin(own) {
    if (!layerOn()) {
      try {
        await actions.enableLayer();
      } catch {
        return false;
      }
      if (own !== generation || destroyed || !layerOn()) return false;
    }
    if (blocked() || reducedMotion()) return false;
    const ids = lapIds();
    if (!ids || ids.length < 2) return false;
    // The memory guard: a lap that would bring the globe's tile tree near the
    // page's ceiling does not start, and the toast says why.
    if (!lapFitsMemory(tileTree(), ids.length, heapCeiling())) {
      memoryFull();
      return false;
    }
    stops = ids.slice(0, CAMERA_PATROL_STOPS);
    index = -1;
    pausedAt = 0;
    running = true;
    step();
    if (!running || own !== generation) return false;
    announced = true;
    publish?.({ running: true });
    actions?.showToast?.(t('Following the sun · click the globe to stop'));
    return true;
  }

  /**
   * Starts one lap. Refused while a surface owns the screen, under reduced
   * motion, or with fewer than two stops.
   * @returns {Promise<boolean>} Whether a patrol is running.
   */
  function start() {
    if (destroyed) return Promise.resolve(false);
    if (running) return Promise.resolve(true);
    if (starting) return starting;
    if (blocked() || reducedMotion()) return Promise.resolve(false);
    const own = ++generation;
    listen();
    const pending = begin(own)
      .catch(() => false)
      .then((ok) => {
        if (starting === pending) starting = null;
        if (!ok && own === generation) stop('refused');
        return ok;
      });
    starting = pending;
    return pending;
  }

  /**
   * Ends the patrol where it is; the camera on screen stays selected.
   * @param {string} [reason]
   */
  function stop(reason = 'user') {
    void reason;
    generation += 1;
    starting = null;
    disarm();
    unlisten();
    const wasAnnounced = announced;
    running = false;
    announced = false;
    stops = [];
    index = -1;
    pausedAt = 0;
    if (wasAnnounced) publish?.({ running: false });
  }

  return {
    start,
    stop,
    isRunning: () => running,
    /**
     * Another navigation took the camera (a search result, Reset view, the
     * compass, a voice command): the patrol gives way, also while it is still
     * starting. Its own stops do not count.
     */
    yieldToNavigation() {
      if (ownStep) return;
      if (running || starting) stop('navigation');
    },
    memoryVerdict,
    destroy() {
      stop('destroy');
      destroyed = true;
    },
  };
}
