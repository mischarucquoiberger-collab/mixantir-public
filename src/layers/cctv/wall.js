import {
  applyFrameResult,
  cardFetchPolicy,
  createFrameSlot,
  frameFetchDue,
  frameRetryDelayMs,
  CCTV_CARD_FETCH_BURST_LIMIT,
  CCTV_CARD_FETCH_BURST_SPACING_MS,
  CCTV_CARD_FETCH_STEADY_SPACING_MS,
} from '../../data/cctvCards.js';
import { staticFrameRefreshMs } from '../../data/cctvLod.js';
import {
  pickWorldCameras,
  WORLD_PICK_BENCH,
  WORLD_PICK_COUNT,
} from '../../data/cctvWorldPick.js';
import { CARD_FRAME_TIMEOUT_MS, PROJECTION_MATTE_COLOR } from './policy.js';

/** A tile with no picture yet reads SLOW after this without an answer (D5). */
export const WALL_SLOW_MS = 3000;

/** At most this many first-answer failures are replaced from the bench. */
export const WALL_MAX_SWAPS = 6;

/**
 * At most this many bench cameras take one box: a replacement whose own
 * first answer fails gives the box to one more (polish round A3).
 */
export const WALL_MAX_BOX_SWAPS = 2;

/**
 * At most this many cameras' last answers are kept between openings: all
 * one opening can ask (12 tiles and 6 replacements).
 */
export const WALL_MEMORY_MAX = 18;

/** Size of a tile's picture canvas (16:9, enough for a 4x3 sheet). */
export const WALL_FRAME_WIDTH = 480;
export const WALL_FRAME_HEIGHT = 270;

/** The canvas filter of the blurred copy behind a picture that is not 16:9. */
export const WALL_FILL_FILTER = 'blur(12px) brightness(0.42) saturate(0.8)';

/** The two answer states that carry a camera picture. */
const PICTURE_STATES = new Set(['live', 'stale']);

/** Operators compare trimmed and in lower case, as in the world pick. */
function operatorKey(operator) {
  return String(operator ?? '')
    .trim()
    .toLowerCase();
}

/**
 * The wall's picture address: the card address with `standIn=0`, so the
 * server spends no Street View photo on a camera without a picture (it
 * would answer it as offline, and the wall does not show an offline
 * answer). The layer's other requests keep their address.
 */
function wallFrameUrl(url) {
  const text = String(url);
  return `${text}${text.includes('?') ? '&' : '?'}standIn=0`;
}

/**
 * Turns picture bytes into one 480x270 canvas: object URL -> Image -> canvas
 * (contain fit on the projection matte), and the object URL is revoked as
 * soon as the picture has loaded or failed. Same-origin bytes, so the canvas
 * stays readable.
 * @param {Blob} blob - The frame answer's bytes.
 * @param {Object} [runtime] - Browser pieces, injectable for tests.
 * @returns {Promise<HTMLCanvasElement|null>} null without a browser.
 */
export async function decodeWallFrame(
  blob,
  {
    documentRef = globalThis.document,
    ImageImpl = globalThis.Image,
    urlApi = globalThis.URL,
  } = {},
) {
  if (
    !documentRef ||
    !ImageImpl ||
    typeof urlApi?.createObjectURL !== 'function'
  )
    return null;
  const url = urlApi.createObjectURL(blob);
  let image = null;
  try {
    image = new ImageImpl();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Camera picture did not decode'));
      image.src = url;
    });
  } finally {
    if (image) {
      image.onload = null;
      image.onerror = null;
    }
    urlApi.revokeObjectURL(url);
  }
  const width = Number(image.naturalWidth || image.width) || 0;
  const height = Number(image.naturalHeight || image.height) || 0;
  if (!(width > 0 && height > 0)) return null;
  const canvas = documentRef.createElement('canvas');
  canvas.width = WALL_FRAME_WIDTH;
  canvas.height = WALL_FRAME_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const scale = Math.min(WALL_FRAME_WIDTH / width, WALL_FRAME_HEIGHT / height);
  const drawWidth = Math.round(width * scale);
  const drawHeight = Math.round(height * scale);
  context.fillStyle = PROJECTION_MATTE_COLOR;
  context.fillRect(0, 0, WALL_FRAME_WIDTH, WALL_FRAME_HEIGHT);
  if (drawWidth < WALL_FRAME_WIDTH || drawHeight < WALL_FRAME_HEIGHT) {
    // A picture that is not 16:9 (many cameras send 4:3) stays whole; the
    // bars beside or above it get a dark, blurred copy of the same picture
    // instead of flat black, so the wall reads as a wall of pictures.
    const cover = Math.max(
      WALL_FRAME_WIDTH / width,
      WALL_FRAME_HEIGHT / height,
    );
    const coverWidth = Math.round(width * cover);
    const coverHeight = Math.round(height * cover);
    context.filter = WALL_FILL_FILTER;
    context.drawImage(
      image,
      Math.round((WALL_FRAME_WIDTH - coverWidth) / 2),
      Math.round((WALL_FRAME_HEIGHT - coverHeight) / 2),
      coverWidth,
      coverHeight,
    );
    context.filter = 'none';
  }
  context.drawImage(
    image,
    Math.round((WALL_FRAME_WIDTH - drawWidth) / 2),
    Math.round((WALL_FRAME_HEIGHT - drawHeight) / 2),
    drawWidth,
    drawHeight,
  );
  return canvas;
}

/**
 * The LIVE wall's engine (plan A1, contract C2): a world sample of still
 * cameras and a wall session that loads their pictures.
 *
 * Provider load (R4) is the design: a session asks a camera again only when
 * the card rule `frameFetchDue` says so AND at least the camera's own
 * `staticFrameRefreshMs` (never under 60 s) after its previous request, so a
 * failure backoff can lengthen the wait but never shorten it. Launches follow
 * the ambient-card pacer (`cardFetchPolicy`): at most 4 in flight, 250 ms
 * apart, until every tile has had its first answer, then 1 in flight, 1 s
 * apart. Nothing is launched while the page is hidden, after close(), or once
 * the layer is off. The rule holds across openings too: the wall keeps each
 * camera's last answer (its picture and when it was asked) for at most
 * `WALL_MEMORY_MAX` cameras, so a reopened wall shows the kept pictures at
 * once and asks a camera only when it is due; an answer still on its way
 * when the wall closes is not kept. The memory is dropped when the layer is
 * off, when its run ends (destroy, a new init) and by `forget()`. Pictures
 * are loaded with `fetch` so the server's
 * `X-CCTV-Frame-State` can be read: its offline card is never shown as a
 * picture, and no tile can show a broken image.
 *
 * @param {Object} context - The layer context ({ state, parts, source }).
 * @param {Object} [runtime] - Test seams; every default is the browser's.
 * @param {Function} [runtime.fetchImpl]
 * @param {Function} [runtime.decodeFrame] - (blob) => Promise<canvas|null>.
 * @param {Function} [runtime.now]
 * @param {Function} [runtime.setTimer]
 * @param {Function} [runtime.clearTimer]
 * @param {Object|null} [runtime.documentRef]
 */
export function createWall({ state: layerState, parts, source }, runtime = {}) {
  const fetchImpl =
    runtime.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const decodeFrame = runtime.decodeFrame ?? ((blob) => decodeWallFrame(blob));
  const now = runtime.now ?? (() => Date.now());
  const setTimer =
    runtime.setTimer ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer?.unref?.();
      return timer;
    });
  const clearTimer = runtime.clearTimer ?? ((timer) => clearTimeout(timer));
  const documentOf = () =>
    runtime.documentRef !== undefined
      ? runtime.documentRef
      : typeof document !== 'undefined'
        ? document
        : null;

  /** The one open session (one session at a time). */
  let current = null;

  /**
   * The last answer of each camera the wall asked, across openings (fix
   * round M6), least recently used first; at most WALL_MEMORY_MAX entries.
   * It belongs to one layer run: `keptSignal` is that run's signal.
   */
  const kept = new Map();
  let keptSignal = null;

  /**
   * Which bench camera took a camera's box, by the camera that gave it up
   * (at most WALL_MEMORY_MAX, oldest first); dropped with the memory. The
   * tour reads it through `worldSample({ known: true })`.
   */
  const replacements = new Map();

  /** Drops every kept answer (and its picture). */
  function forget() {
    kept.clear();
    replacements.clear();
    keptSignal?.removeEventListener?.('abort', forget);
    keptSignal = null;
  }

  /** The memory of this layer run: a destroy or a new init aborts its signal. */
  function memory() {
    const signal = layerState._sourceAbort?.signal ?? null;
    if (signal !== keptSignal) {
      forget();
      if (signal && !signal.aborted) {
        keptSignal = signal;
        signal.addEventListener?.('abort', forget, { once: true });
      }
    }
    return signal?.aborted ? null : kept;
  }

  /** Keeps a tile's answer as its camera's latest (one entry per camera). */
  function remember(tile) {
    const store = memory();
    if (!store || !layerState._enabled) return;
    const id = tile.pick.id;
    store.delete(id);
    store.set(id, {
      frame: tile.frame,
      frameAt: tile.frameAt,
      pictureAt: tile.pictureAt,
      state: tile.state,
      stamp: tile.stamp,
      firstFailed: tile.firstFailed,
      launchedAt: tile.launchedAt,
      refreshMs: tile.refreshMs,
      slot: {
        stamp: tile.frameSlot.stamp,
        failCount: tile.frameSlot.failCount,
        lastAttemptAt: tile.frameSlot.lastAttemptAt,
      },
    });
    while (store.size > WALL_MEMORY_MAX)
      store.delete(store.keys().next().value);
    // A camera with a picture holds its own box again.
    if (tile.frame && PICTURE_STATES.has(tile.state)) replacements.delete(id);
  }

  /** Notes that `pick` took the box of camera `id`. */
  function rememberReplacement(id, pick) {
    if (!memory() || !layerState._enabled) return;
    replacements.delete(id);
    replacements.set(id, pick);
    while (replacements.size > WALL_MEMORY_MAX)
      replacements.delete(replacements.keys().next().value);
  }

  /** A camera's kept answer, marked as just used (so the shown ones stay). */
  function keptAnswer(id) {
    const store = memory();
    const entry = store?.get(id);
    if (!entry) return null;
    store.delete(id);
    store.set(id, entry);
    return entry;
  }

  /**
   * When a kept camera may be asked again: the session's own rule (its
   * refresh time after its last request and after its last picture, and its
   * failure backoff), read from the kept answer.
   */
  function keptDueAt(entry) {
    const { slot } = entry;
    let at = entry.launchedAt + entry.refreshMs;
    if (slot.stamp > 0) at = Math.max(at, slot.stamp + entry.refreshMs);
    if (slot.lastAttemptAt > 0)
      at = Math.max(at, slot.lastAttemptAt + frameRetryDelayMs(slot.failCount));
    return at;
  }

  /** A camera record as the world pick reads it. */
  function pickInput(camera) {
    const { isVideoFeedCamera, isBrowserOverlayCamera } = parts.model;
    return {
      id: camera.id,
      name: camera.name,
      city: camera.city,
      provider: camera.provider,
      lat: camera.lat,
      lon: camera.lon,
      // A video camera that also lists a still (catalog `hasStill`) is shown
      // by its still; the wall asks the frame route, never the video.
      // With LIVE ONLY on (SPEC 22.5) every loaded camera is a candidate
      // (the list holds only live ones), so FOLLOW THE SUN tours it.
      still:
        layerState._liveOnly === true
          ? !isBrowserOverlayCamera(camera)
          : (!isVideoFeedCamera(camera) || camera.hasStill === true) &&
            !isBrowserOverlayCamera(camera),
    };
  }

  /**
   * What the wall knows of each camera it asked, from the kept answers:
   * `picture` when its last answer brought a picture (live or last frame),
   * false when it brought none (offline or failed); `replacedBy` the camera
   * that took its box, as the pick sees it at `nowMs` (day or night judged
   * then), or null. A camera the wall has no answer for has no entry.
   */
  function wallKnowledge(nowMs) {
    const known = new Map();
    const store = memory();
    if (!store) return known;
    for (const [id, entry] of store) {
      const by = replacements.get(id);
      const camera = by ? layerState._recordById?.get(by.id)?.camera : null;
      known.set(id, {
        picture: Boolean(entry.frame) && PICTURE_STATES.has(entry.state),
        replacedBy: camera
          ? (pickWorldCameras([pickInput(camera)], {
              nowMs,
              count: 1,
              bench: 0,
            }).tiles[0] ?? null)
          : null,
      });
    }
    return known;
  }

  /**
   * Picks the wall's cameras from the loaded list: one pass over the
   * records, still cameras only (not video, not browser-played video, not a
   * Québec page camera). Empty while the layer is off.
   * @param {Object} [options]
   * @param {number} [options.nowMs]
   * @param {number} [options.count=12]
   * @param {number} [options.bench=6]
   * @param {boolean} [options.known=false] - Also give `known`, what the wall
   *   knows of the cameras it asked (`wallKnowledge`), for FOLLOW THE SUN.
   * @returns {{tiles: Object[], bench: Object[], known?: Map}}
   */
  function worldSample({
    nowMs = now(),
    count = WORLD_PICK_COUNT,
    bench = WORLD_PICK_BENCH,
    known = false,
  } = {}) {
    if (!layerState._enabled) {
      forget();
      return known
        ? { tiles: [], bench: [], known: new Map() }
        : { tiles: [], bench: [] };
    }
    const cameras = [];
    for (const record of layerState._records || []) {
      const camera = record?.camera;
      if (!camera) continue;
      cameras.push(pickInput(camera));
    }
    const sample = pickWorldCameras(cameras, { nowMs, count, bench });
    return known ? { ...sample, known: wallKnowledge(nowMs) } : sample;
  }

  /**
   * Opens a wall session over the given picks. A session opened while
   * another is open closes the other one first (without a word to it). The
   * session reports every change as `onChange({ closed: false, tiles })` and
   * reports `onChange({ closed: true, tiles: [] })` once if it closes itself
   * because the layer went off; `close()` closes it without a report.
   * @param {Object} options
   * @param {Object[]} options.tiles - Picks from worldSample().tiles.
   * @param {Object[]} [options.bench] - Spare picks for first-answer failures.
   * @param {Function} [options.onChange]
   * @returns {{close: Function}}
   */
  function openWallSession({ tiles, bench = [], onChange } = {}) {
    current?.stop();
    current = null;
    const report = (change) => {
      try {
        onChange?.(change);
      } catch (error) {
        console.warn('[Data:CCTV] wall listener error:', error);
      }
    };
    if (!layerState._enabled) {
      forget();
      let cancelled = false;
      Promise.resolve().then(() => {
        if (!cancelled) report({ closed: true, tiles: [] });
      });
      return {
        close() {
          cancelled = true;
        },
      };
    }
    const session = createSession(tiles, bench, report);
    current = session;
    session.start();
    return { close: () => session.stop() };
  }

  function createSession(tilePicks, benchPicks, report) {
    const valid = (pick) => typeof pick?.id === 'string' && pick.id !== '';
    const benchQueue = (Array.isArray(benchPicks) ? benchPicks : []).filter(
      valid,
    );
    const tiles = (Array.isArray(tilePicks) ? tilePicks : [])
      .filter(valid)
      .map((pick, slot) => newTile(pick, slot, 0));
    const documentRef = documentOf();
    let closed = false;
    let timer = null;
    let lastLaunchAt = null;
    let swaps = 0;

    /** `boxSwaps`: how many bench cameras this box has taken so far. */
    function newTile(pick, slot, boxSwaps) {
      const tile = {
        slot,
        pick,
        boxSwaps,
        frameSlot: createFrameSlot(),
        state: 'loading',
        frame: null,
        stamp: 0,
        frameAt: 0,
        pictureAt: null,
        answered: false,
        asked: false,
        firstFailed: false,
        launchedAt: 0,
        refreshMs: 0,
        pending: null,
      };
      const answer = keptAnswer(pick.id);
      if (!answer) return tile;
      // A camera whose first answer failed gets a new first try once it is
      // due again; until then its box goes to the bench at once (start()).
      if (answer.firstFailed && now() >= keptDueAt(answer)) return tile;
      // An earlier opening's answer: its picture shows at once, and the
      // camera is asked again only when it is due.
      Object.assign(tile, {
        frameSlot: { ...answer.slot, frame: answer.frame },
        frame: answer.frame,
        stamp: answer.stamp,
        frameAt: answer.frameAt,
        pictureAt: answer.pictureAt ?? null,
        state: answer.state,
        answered: true,
        asked: true,
        firstFailed: answer.firstFailed,
        launchedAt: answer.launchedAt,
        refreshMs: answer.refreshMs,
      });
      // A kept picture older than the camera's refresh time is its last
      // frame until the new answer comes.
      if (tile.frame && now() - tile.frameAt >= tile.refreshMs)
        tile.state = 'stale';
      return tile;
    }

    const hidden = () => documentRef?.hidden === true;
    const viewOf = (tile) => ({
      slot: tile.slot,
      id: tile.pick.id,
      name: String(tile.pick.name ?? ''),
      city: String(tile.pick.city ?? ''),
      operator: String(tile.pick.operator ?? ''),
      daylight: tile.pick.daylight === true,
      // The tile's Day or Night tag: the sun above the horizon (the pick's
      // sunUp). `daylight` (8 degrees) is the order's and the tour's.
      sunUp: tile.pick.sunUp === true,
      state: tile.state,
      frame: tile.frame,
      stamp: tile.stamp,
      frameAt: tile.frameAt,
      // When the picture itself was taken (the server's picture age), or
      // null when the server cannot say; frameAt is when it was fetched.
      pictureAt: tile.pictureAt,
    });
    const publish = () => {
      if (!closed) report({ closed: false, tiles: tiles.map(viewOf) });
    };

    /** The layer notifies its listeners on disable: close at once then. */
    const onLayerChange = () => {
      if (!layerState._enabled) closeItself();
    };
    const onVisibility = () => {
      if (closed) return;
      if (hidden()) {
        clearTimer(timer);
        timer = null;
        return;
      }
      pump();
    };

    function start() {
      layerState._listeners?.add(onLayerChange);
      documentRef?.addEventListener?.('visibilitychange', onVisibility);
      // A camera whose first answer failed in an earlier opening gives its
      // box to the bench at once, as it did then, without being asked again
      // until it is due. In the order of those failures, so each box takes
      // the bench camera it had then; a bench camera brought in that had
      // failed too joins the queue at its own failure's time (its box then
      // takes its second replacement, as it did then).
      const failedFirst = tiles.filter((tile) => tile.firstFailed);
      while (failedFirst.length) {
        failedFirst.sort(
          (a, b) => a.frameSlot.lastAttemptAt - b.frameSlot.lastAttemptAt,
        );
        const next = swapFromBench(failedFirst.shift());
        if (next?.firstFailed) failedFirst.push(next);
      }
      publish();
      pump();
    }

    function abortPending(tile) {
      const attempt = tile.pending;
      if (!attempt) return;
      tile.pending = null;
      clearTimer(attempt.slowTimer);
      clearTimer(attempt.deadline);
      attempt.slowTimer = null;
      attempt.deadline = null;
      attempt.controller.abort();
    }

    /** Aborts every request, clears every timer, drops every canvas. */
    function stop() {
      if (closed) return false;
      closed = true;
      if (current?.stop === stop) current = null;
      clearTimer(timer);
      timer = null;
      for (const tile of tiles) {
        abortPending(tile);
        tile.frame = null;
        tile.frameSlot.frame = null;
      }
      tiles.length = 0;
      benchQueue.length = 0;
      layerState._listeners?.delete(onLayerChange);
      documentRef?.removeEventListener?.('visibilitychange', onVisibility);
      return true;
    }

    /** The layer went off: the session closes and the memory goes. */
    function closeItself() {
      const stopped = stop();
      forget();
      if (stopped) report({ closed: true, tiles: [] });
    }

    /**
     * Earliest time a tile may be asked: never asked -> now; otherwise the
     * card rule (stale against the refresh time, past the retry spacing) and
     * never inside the camera's refresh time after its previous request.
     */
    function dueAt(tile) {
      if (tile.pending) return Infinity;
      if (!tile.asked) return -Infinity;
      const slot = tile.frameSlot;
      let at = tile.launchedAt + tile.refreshMs;
      if (slot.stamp > 0) at = Math.max(at, slot.stamp + tile.refreshMs);
      if (slot.lastAttemptAt > 0)
        at = Math.max(
          at,
          slot.lastAttemptAt + frameRetryDelayMs(slot.failCount),
        );
      return at;
    }

    function isDue(tile, t) {
      if (tile.pending) return false;
      if (!tile.asked) return true;
      return (
        t >= dueAt(tile) &&
        t - tile.launchedAt >= tile.refreshMs &&
        frameFetchDue(tile.frameSlot, tile.refreshMs, t)
      );
    }

    /** First unanswered tile in slot order, else the one due soonest. */
    function nextCandidate() {
      const fresh = tiles.find((tile) => !tile.answered && !tile.pending);
      if (fresh) return { tile: fresh, due: dueAt(fresh) };
      let best = null;
      for (const tile of tiles) {
        if (tile.pending) continue;
        const due = dueAt(tile);
        if (!best || due < best.due) best = { tile, due };
      }
      return best;
    }

    /**
     * One step of the pacer: launch at most one request, then arm one timer
     * for the next possible launch (none while hidden, none while the
     * in-flight limit holds: a settle pumps again).
     */
    function pump() {
      if (closed) return;
      clearTimer(timer);
      timer = null;
      if (!layerState._enabled) {
        closeItself();
        return;
      }
      if (hidden()) return;
      // Each pass launches or arms; only tiles that fail without a request
      // (and their bench replacements) pass again without a launch gap.
      const passes = tiles.length + WALL_MAX_SWAPS + 2;
      for (let pass = 0; pass < passes; pass += 1) {
        const t = now();
        const coldFill = tiles.some((tile) => !tile.answered);
        const inFlight = tiles.reduce(
          (sum, tile) => sum + (tile.pending ? 1 : 0),
          0,
        );
        const sinceLastLaunchMs =
          lastLaunchAt == null ? Infinity : t - lastLaunchAt;
        const policy = cardFetchPolicy({
          coldFill,
          inFlight,
          sinceLastLaunchMs,
        });
        const next = nextCandidate();
        if (!next) return;
        if (policy.launch && isDue(next.tile, t)) {
          launch(next.tile, t);
          if (closed) return;
          continue;
        }
        const burst = policy.mode === 'burst';
        if (inFlight >= (burst ? CCTV_CARD_FETCH_BURST_LIMIT : 1)) return;
        const spacing = burst
          ? CCTV_CARD_FETCH_BURST_SPACING_MS
          : CCTV_CARD_FETCH_STEADY_SPACING_MS;
        const wake = Math.max(
          next.due,
          lastLaunchAt == null ? t : lastLaunchAt + spacing,
        );
        // A wake that is already due but refused would spin; wait a step.
        arm(wake > t ? wake - t : spacing);
        return;
      }
      arm(CCTV_CARD_FETCH_STEADY_SPACING_MS);
    }

    /** Arms the session's one pacer timer (replacing any armed one). */
    function arm(delayMs) {
      clearTimer(timer);
      timer = setTimer(pump, delayMs);
    }

    function launch(tile, t) {
      const camera = layerState._recordById?.get(tile.pick.id)?.camera;
      tile.asked = true;
      tile.launchedAt = t;
      if (!camera) {
        // Not in the loaded list (any more): no request, the tile fails.
        tile.refreshMs = staticFrameRefreshMs(null);
        settle(tile, { kind: 'failed' }, t);
        publish();
        return;
      }
      const refreshMs = staticFrameRefreshMs(camera);
      tile.refreshMs = refreshMs;
      lastLaunchAt = t;
      const controller = new AbortController();
      const attempt = { controller, slowTimer: null, deadline: null };
      tile.pending = attempt;
      attempt.slowTimer = setTimer(() => {
        attempt.slowTimer = null;
        if (closed || tile.pending !== attempt) return;
        if (!tile.frame && tile.state === 'loading') {
          tile.state = 'slow';
          publish();
        }
      }, WALL_SLOW_MS);
      attempt.deadline = setTimer(() => {
        attempt.deadline = null;
        if (closed || tile.pending !== attempt) return;
        // Given up: the request is aborted and the last picture kept.
        controller.abort();
        finish(tile, attempt, { kind: 'failed' });
      }, CARD_FRAME_TIMEOUT_MS);
      let url;
      try {
        url = wallFrameUrl(source.getFrameUrl(camera, refreshMs));
      } catch {
        finish(tile, attempt, { kind: 'failed' });
        return;
      }
      request(url, controller.signal).then(
        (outcome) => finish(tile, attempt, outcome),
        () => finish(tile, attempt, { kind: 'failed' }),
      );
    }

    function finish(tile, attempt, outcome) {
      if (closed || tile.pending !== attempt) return;
      tile.pending = null;
      clearTimer(attempt.slowTimer);
      clearTimer(attempt.deadline);
      attempt.slowTimer = null;
      attempt.deadline = null;
      settle(tile, outcome, now());
      publish();
      pump();
    }

    function settle(tile, outcome, t) {
      const slot = tile.frameSlot;
      if (outcome.kind === 'picture') {
        Object.assign(
          slot,
          applyFrameResult(slot, { ok: true, frame: outcome.frame }, t),
        );
        tile.frame = outcome.frame;
        tile.stamp += 1;
        const ageMs = Number(outcome.ageMs);
        tile.frameAt = t - (Number.isFinite(ageMs) && ageMs > 0 ? ageMs : 0);
        const pictureAgeMs = outcome.pictureAgeMs;
        tile.pictureAt =
          typeof pictureAgeMs === 'number' && pictureAgeMs >= 0
            ? t - pictureAgeMs
            : null;
        tile.state = outcome.frameState;
      } else {
        Object.assign(slot, applyFrameResult(slot, { ok: false }, t));
        if (outcome.kind === 'offline') {
          // The server's offline card is not a camera picture (R5).
          tile.frame = null;
          tile.state = 'offline';
        } else {
          tile.state = tile.frame ? 'stale' : 'failed';
        }
      }
      const firstAnswer = !tile.answered;
      tile.answered = true;
      // Whether the first answer failed and no picture came since: such a
      // camera gives its box to the bench, now or at a later opening.
      if (outcome.kind === 'picture') tile.firstFailed = false;
      else if (firstAnswer) tile.firstFailed = true;
      remember(tile);
      if (firstAnswer && tile.firstFailed) {
        // A bench camera that failed in an earlier opening (and is not due
        // yet) gives the box on at once, as at a reopen.
        let next = swapFromBench(tile);
        while (next?.firstFailed) next = swapFromBench(next);
      }
    }

    /**
     * Replaces a first-answer failure by a bench camera of a new operator:
     * at most WALL_MAX_BOX_SWAPS per box and WALL_MAX_SWAPS per opening.
     * @returns {?Object} The new tile, or null when the box stays as it is.
     */
    function swapFromBench(tile) {
      if (tile.boxSwaps >= WALL_MAX_BOX_SWAPS || swaps >= WALL_MAX_SWAPS)
        return null;
      if (tiles[tile.slot] !== tile) return null;
      const shownOperators = new Set(
        tiles.map((each) => operatorKey(each.pick.operator)),
      );
      const shownIds = new Set(tiles.map((each) => each.pick.id));
      const index = benchQueue.findIndex(
        (pick) =>
          !shownOperators.has(operatorKey(pick.operator)) &&
          !shownIds.has(pick.id),
      );
      if (index < 0) return null;
      const [pick] = benchQueue.splice(index, 1);
      swaps += 1;
      rememberReplacement(tile.pick.id, pick);
      const next = newTile(pick, tile.slot, tile.boxSwaps + 1);
      tiles[tile.slot] = next;
      return next;
    }

    return { start, stop };
  }

  /**
   * Asks the frame route once and says what came back: a picture (with the
   * server's live/stale state, the time since it fetched the picture, and
   * the picture's own age, or null when the server cannot say), the
   * server's offline card, or a failure (any other answer, a body that does
   * not decode, an abort).
   */
  async function request(url, signal) {
    const response = await fetchImpl(url, { cache: 'no-store', signal });
    const header = (name) =>
      String(response?.headers?.get?.(name) ?? '')
        .trim()
        .toLowerCase();
    const frameState = header('x-cctv-frame-state');
    const type = header('content-type');
    if (
      frameState === 'offline' ||
      !response?.ok ||
      !type.startsWith('image/') ||
      !PICTURE_STATES.has(frameState)
    ) {
      response?.body?.cancel?.().catch?.(() => {});
      return { kind: frameState === 'offline' ? 'offline' : 'failed' };
    }
    const ageMs = Number(header('x-cctv-frame-age-ms'));
    const pictureText = header('x-cctv-picture-age-ms');
    const pictureAgeMs =
      pictureText !== '' &&
      header('x-cctv-picture-age-source') !== 'unknown' &&
      Number.isFinite(Number(pictureText)) &&
      Number(pictureText) >= 0
        ? Number(pictureText)
        : null;
    const blob = await response.blob();
    signal?.throwIfAborted?.();
    const frame = await decodeFrame(blob);
    if (!frame) return { kind: 'failed' };
    return { kind: 'picture', frame, frameState, ageMs, pictureAgeMs };
  }

  return {
    worldSample,
    openWallSession,
    forget,
    /** For tests: how many cameras, and pictures, the memory holds. */
    _keptForTest: () => ({
      entries: kept.size,
      pictures: [...kept.values()].filter((entry) => entry.frame).length,
    }),
  };
}
