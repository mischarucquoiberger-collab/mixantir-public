/**
 * The camera theater's rules (CctvTheater.vue): the large view of the camera
 * panel's own picture. Pure: the digital zoom and its pan, the keys, what the
 * picture is, and how large the live canvas is drawn. Imports nothing, so a
 * view in any boundary group can use it.
 */

/** Kill switch: false takes the theater, its buttons and its keys away. */
export const CCTV_THEATER_ENABLED = true;

export const THEATER_MIN_ZOOM = 1;
export const THEATER_MAX_ZOOM = 5;
/**
 * The rungs ZOOM IN, ZOOM OUT and the keys + and - go up and down, so the
 * label reads a tidy number. The wheel and a pinch stay continuous.
 */
export const THEATER_ZOOM_LADDER = Object.freeze([1, 1.5, 2, 3, 4, 5]);
/** A double click on the picture switches between 1x and this. */
export const THEATER_DOUBLE_ZOOM = 2.5;
/** The fade and slight scale of opening and closing. */
export const THEATER_FADE_MS = 160;
/** The live canvas in the theater is painted up to this rate (panel: 15). */
export const THEATER_VIDEO_FPS = 30;

// Below this the zoom counts as 1x (the wheel's small steps end there).
const SNAP = 0.01;

/** A zoom inside 1x to 5x; anything that is not a number is 1x. */
export function clampZoom(zoom) {
  const value = Number(zoom);
  if (!Number.isFinite(value)) return THEATER_MIN_ZOOM;
  const clamped = Math.min(THEATER_MAX_ZOOM, Math.max(THEATER_MIN_ZOOM, value));
  return clamped - THEATER_MIN_ZOOM < SNAP ? THEATER_MIN_ZOOM : clamped;
}

/**
 * The picture's box inside the stage at 1x: as large as the stage allows in
 * the picture's own proportions, never stretched or cut. Without a known
 * proportion it is the stage itself.
 * @param {{width: number, height: number}} stage
 * @param {number} aspect The picture's width over its height.
 * @returns {{width: number, height: number}}
 */
export function fitPicture(stage, aspect) {
  const width = Math.max(0, Number(stage?.width) || 0);
  const height = Math.max(0, Number(stage?.height) || 0);
  const ratio = Number(aspect);
  if (!(ratio > 0) || !Number.isFinite(ratio) || !width || !height)
    return { width, height };
  return width / height > ratio
    ? { width: height * ratio, height }
    : { width, height: width / ratio };
}

/**
 * The pan kept inside its limits: a picture larger than the stage may move
 * until its edge meets the stage's edge, never further; one that fits is
 * centred. Offsets are in CSS pixels from the centre.
 * @param {{zoom: number, panX: number, panY: number}} view
 * @param {{stage: {width: number, height: number},
 *   picture: {width: number, height: number}}} layout
 * @returns {{zoom: number, panX: number, panY: number}}
 */
export function clampPan(view, layout) {
  const zoom = clampZoom(view?.zoom);
  const limit = (picture, stage) =>
    Math.max(0, ((Number(picture) || 0) * zoom - (Number(stage) || 0)) / 2);
  const keep = (value, max) => {
    const n = Number(value);
    if (!Number.isFinite(n) || max <= 0) return 0;
    return Math.min(max, Math.max(-max, n));
  };
  return {
    zoom,
    panX: keep(view?.panX, limit(layout?.picture?.width, layout?.stage?.width)),
    panY: keep(
      view?.panY,
      limit(layout?.picture?.height, layout?.stage?.height),
    ),
  };
}

/**
 * Zoom to `nextZoom` keeping the picture's point under `point` where it is
 * (`point` from the stage's centre, CSS pixels; none: the centre).
 * @returns {{zoom: number, panX: number, panY: number}}
 */
export function zoomAt(view, nextZoom, point, layout) {
  const from = clampPan(view, layout);
  const zoom = clampZoom(nextZoom);
  const x = Number(point?.x) || 0;
  const y = Number(point?.y) || 0;
  const scale = zoom / from.zoom;
  return clampPan(
    {
      zoom,
      panX: x - (x - from.panX) * scale,
      panY: y - (y - from.panY) * scale,
    },
    layout,
  );
}

/** Move the picture by (dx, dy) CSS pixels, inside its limits. */
export function panBy(view, dx, dy, layout) {
  return clampPan(
    {
      zoom: view?.zoom,
      panX: (Number(view?.panX) || 0) + (Number(dx) || 0),
      panY: (Number(view?.panY) || 0) + (Number(dy) || 0),
    },
    layout,
  );
}

/**
 * The zoom a wheel turn asks for: about x1.35 per notch of a mouse wheel,
 * finer for a trackpad, and a pinch on a trackpad (the browser sends it as
 * a wheel with Ctrl) as fast as the fingers move. Up zooms in.
 * @param {number} zoom
 * @param {{deltaY: number, deltaMode?: number, ctrlKey?: boolean}} wheel
 */
export function wheelZoom(zoom, wheel) {
  const lines = wheel?.deltaMode === 1;
  const pages = wheel?.deltaMode === 2;
  const delta = (Number(wheel?.deltaY) || 0) * (pages ? 800 : lines ? 40 : 1);
  const rate = wheel?.ctrlKey ? 0.01 : 0.0025;
  // A single event never more than one notch's worth either way.
  const step = Math.max(-0.6, Math.min(0.6, -delta * rate));
  return clampZoom(clampZoom(zoom) * Math.exp(step));
}

/**
 * The next zoom of ZOOM IN (`+1`) or ZOOM OUT (`-1`): the next rung of the
 * ladder that way. From between two rungs (the wheel's 2.4x) it is the
 * nearer one that way (3x up, 2x down); at a limit it stays there.
 */
export function stepZoom(zoom, direction) {
  const current = clampZoom(zoom);
  const ladder = THEATER_ZOOM_LADDER;
  const next =
    direction > 0
      ? ladder.find((rung) => rung > current + SNAP)
      : ladder.findLast((rung) => rung < current - SNAP);
  return next ?? (direction > 0 ? THEATER_MAX_ZOOM : THEATER_MIN_ZOOM);
}

/** A double click: 1x goes to 2.5x, any other zoom back to 1x. */
export function doubleClickZoom(zoom) {
  return clampZoom(zoom) > THEATER_MIN_ZOOM
    ? THEATER_MIN_ZOOM
    : THEATER_DOUBLE_ZOOM;
}

/**
 * What a key does while the theater is open, or null. ArrowLeft and
 * ArrowRight follow the row on screen, so in a right-to-left language the
 * left arrow is NEXT. A chord with Ctrl, Cmd or Alt is left to the browser.
 * @param {{key: string, ctrlKey?: boolean, metaKey?: boolean,
 *   altKey?: boolean, isComposing?: boolean}} event
 * @param {{rtl?: boolean, fullscreen?: boolean}} [options] `fullscreen`:
 *   whether FULL SCREEN is offered.
 * @returns {null|'close'|'prev'|'next'|'zoomIn'|'zoomOut'|'reset'|'fullscreen'}
 */
export function theaterKeyAction(
  event,
  { rtl = false, fullscreen = false } = {},
) {
  if (!event || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case 'Escape':
      return 'close';
    case 'ArrowLeft':
      return rtl ? 'next' : 'prev';
    case 'ArrowRight':
      return rtl ? 'prev' : 'next';
    case '+':
    case '=':
      return 'zoomIn';
    case '-':
    case '_':
      return 'zoomOut';
    case '0':
      return 'reset';
    case 'f':
    case 'F':
      return fullscreen ? 'fullscreen' : null;
    default:
      return null;
  }
}

/**
 * What the picture is, as the read-out names it: the layer's live video, an
 * MJPEG stream drawn on the same canvas, a still on screen, or nothing.
 * @param {{live?: boolean, feedType?: string, still?: boolean}} input The
 *   panel store's `live`, the camera's feed type, and whether the panel shows
 *   a still.
 * @returns {'video'|'mjpeg'|'still'|'none'}
 */
export function theaterKind({ live, feedType, still } = {}) {
  if (live) {
    const type = String(feedType || '').toLowerCase();
    return type === 'mjpeg' || type === 'mjpg' ? 'mjpeg' : 'video';
  }
  return still ? 'still' : 'none';
}

/** The panel's canvas is never drawn narrower than this (today's size). */
export const CCTV_VIDEO_BASE_WIDTH = 640;
/** Nor wider than this, whatever the source and the screen. */
export const CCTV_VIDEO_MAX_WIDTH = 3840;
// Sizes move in steps, so a zoom does not reallocate the canvas every frame.
const WIDTH_STEP = 64;

/**
 * The width the live canvas is drawn at: the width its picture is shown at
 * on screen (zoom included) times the device pixel ratio, never narrower than
 * the panel's 640 px, never wider than the source itself (nothing sharper
 * than the source exists) nor 3840 px.
 * @param {{videoWidth: number, videoHeight: number,
 *   shown?: {width: number, height: number}, dpr?: number}} input `shown`:
 *   the canvas's box on screen (getBoundingClientRect), object-fit: contain.
 * @returns {number}
 */
export function cctvVideoDrawWidth({
  videoWidth,
  videoHeight,
  shown,
  dpr = 1,
}) {
  const source = Math.floor(Number(videoWidth) || 0);
  if (source <= 0) return 0;
  const cap = Math.min(source, CCTV_VIDEO_MAX_WIDTH);
  const base = Math.min(cap, CCTV_VIDEO_BASE_WIDTH);
  const aspect = source / Math.max(1, Number(videoHeight) || 0);
  const picture = fitPicture(shown, aspect).width;
  const ratio = Number(dpr) > 0 ? Number(dpr) : 1;
  const wanted = Math.ceil((picture * ratio) / WIDTH_STEP) * WIDTH_STEP;
  return Math.max(base, Math.min(cap, wanted));
}
