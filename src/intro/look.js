/**
 * The look table of the opening (data/look.json, made by the artwork lane)
 * turned into numbers the stage can animate. Pure: no DOM, no timers.
 *
 * Every box is in pixels of the video frame (1276 x 720). The page scales
 * that frame to cover the window, so the frame is the coordinate system and
 * the lettering stays where the video put it at every window shape.
 */

/** The video's frame: the coordinate system of every box. */
export const FRAME = Object.freeze({ w: 1276, h: 720 });

/** The white of the finale, one constant for every host. */
export const WHITE = '#ffffff';
export const BLACK = '#000000';

/** x², as a cubic Bézier (the degree-raised quadratic, so exact). */
export const EASE_IN = 'cubic-bezier(0.333, 0, 0.667, 0.333)';
/** 1 - (1 - x)², as a cubic Bézier. */
export const EASE_OUT = 'cubic-bezier(0.333, 0.667, 0.667, 1)';

const DEFAULT_WORDMARK = Object.freeze({
  x: 384,
  y: 334,
  w: 509,
  h: 54,
  src: '../brand/wordmark.svg',
});

/** Used for every key the look table leaves out. */
export const DEFAULT_FINALE = Object.freeze({
  bloomScale: 1.08,
  bloomMs: 700,
  veilDelayMs: 400,
  veilInMs: 500,
  holdMs: 120,
  veilOutMs: 1100,
  audioFadeOutMs: 2200,
});

const DEFAULT_TAKEOVER_AT = 23.8;
// The part of the takeover's cross-fade after takeoverAt (sequence.js).
const CROSS_TAIL_S = 0.15;
const DEFAULT_FADE_STARTS_AT = 24.1667;
const BLENDS = new Set([
  'normal',
  'plus-lighter',
  'screen',
  'lighten',
  'soft-light',
  'overlay',
  'color-dodge',
  'hard-light',
  'multiply',
]);

const finite = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round = (value, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

/** A list of [progress, value] key points, sorted, clamped to 0..1 in p. */
function points(raw, fallback, low, high) {
  if (!Array.isArray(raw)) return fallback;
  const list = raw
    .filter(
      (point) =>
        Array.isArray(point) &&
        point.length >= 2 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]),
    )
    .map(([p, value]) => [clamp(p, 0, 1), clamp(value, low, high)])
    .sort((a, b) => a[0] - b[0]);
  return list.length ? list : fallback;
}

function box(raw, fallback = null) {
  return Array.isArray(raw) &&
    raw.length === 4 &&
    raw.every((n) => Number.isFinite(n)) &&
    raw[2] > 0 &&
    raw[3] > 0
    ? raw.slice()
    : fallback;
}

function layer(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const id =
    typeof raw.id === 'string' && raw.id ? raw.id : `layer-${index + 1}`;
  const out = {
    id,
    src: typeof raw.src === 'string' && raw.src ? raw.src : null,
    box: box(raw.box),
    tile:
      Array.isArray(raw.tile) &&
      raw.tile.length === 2 &&
      raw.tile.every((n) => Number.isFinite(n) && n > 0)
        ? raw.tile.slice()
        : null,
    blend: BLENDS.has(raw.blend) ? raw.blend : 'normal',
    color: typeof raw.color === 'string' ? raw.color : null,
    opacity: points(raw.opacity, [[0, 1]], 0, 1),
    scale: points(raw.scale, [[0, 1]], 0.01, 20),
    scaleY: points(raw.scaleY, null, 0.01, 20),
    pulse: clamp(finite(raw.pulse, 0), 0, 1),
    fadeInMs: Math.max(0, finite(raw.fadeInMs, 0)),
    inline: raw.inline === true,
    origin:
      Array.isArray(raw.origin) &&
      raw.origin.length === 2 &&
      raw.origin.every((n) => Number.isFinite(n))
        ? raw.origin.slice()
        : null,
    mask: null,
    drift: null,
  };
  if (out.box && raw.mask && raw.mask.shape === 'ellipse') {
    const stops = points(raw.mask.stops, null, 0, 1);
    out.mask = {
      rx: Math.max(1, finite(raw.mask.rx, out.box[2] / 2)),
      ry: Math.max(1, finite(raw.mask.ry, out.box[3] / 2)),
      feather: clamp(finite(raw.mask.feather, 0.5), 0, 1),
      stops,
    };
  }
  if (raw.drift && finite(raw.drift.periodSec, 0) > 0) {
    out.drift = {
      periodSec: raw.drift.periodSec,
      direction: raw.drift.direction === -1 ? -1 : 1,
      syncWith:
        typeof raw.drift.syncWith === 'string' ? raw.drift.syncWith : null,
    };
  }
  return out;
}

/**
 * How a shaped veil is blended: the veil-in is added light (plus-lighter)
 * until the window is evenly white, so it can only brighten what is under
 * it; the veil-out is plain white (normal). SPEC 11.9 point 53.
 */
export const VEIL_BLENDS = Object.freeze(['plus-lighter', 'screen', 'normal']);
/** The frame pixels a narrow window keeps (SPEC 11.1 point 8). */
export const KEEP_FRAME_W = 640;
/**
 * The veil-in opens as a lens: wide first, then tall (the critic's idea,
 * SPEC 11.9 point 53): its scale is base * r^-lens across and base * r^lens
 * up, r = x^2. 0 is the plain ellipse (the egg).
 */
export const DEFAULT_LENS = 0.4;

/** A shaped veil of the finale (veilIn: an ellipse; veilOut: a circle). */
function veilShape(raw, shape) {
  if (!raw || typeof raw !== 'object') return null;
  const centre =
    Array.isArray(raw.centre) &&
    raw.centre.length === 2 &&
    raw.centre.every((n) => Number.isFinite(n))
      ? raw.centre.slice()
      : null;
  const rim = (Array.isArray(raw.rim) ? raw.rim : [])
    .filter(
      (stop) =>
        Array.isArray(stop) &&
        Number.isFinite(stop[0]) &&
        typeof stop[1] === 'string' &&
        /^#[0-9a-f]{6}$/i.test(stop[1]),
    )
    .map(([at, colour, alpha]) => [
      clamp(at, 0, 1),
      colour,
      clamp(finite(alpha, 1), 0, 1),
    ])
    .sort((a, b) => a[0] - b[0]);
  // The veil-out's colour over its progress: key points [[x, '#rrggbb']]
  // (an older table gave just [from, to]).
  const colour = (value) =>
    typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  const rawTint = Array.isArray(raw.tint) ? raw.tint : [];
  let tint = rawTint
    .filter(
      (key) => Array.isArray(key) && Number.isFinite(key[0]) && colour(key[1]),
    )
    .map(([x, value]) => [clamp(x, 0, 1), value.toLowerCase()])
    .sort((a, b) => a[0] - b[0]);
  if (!tint.length && rawTint.length === 2 && rawTint.every(colour))
    tint = [
      [0, rawTint[0].toLowerCase()],
      [1, rawTint[1].toLowerCase()],
    ];
  const fallbackBlend = shape === 'ellipse' ? 'plus-lighter' : 'normal';
  return {
    shape,
    centre,
    blend: VEIL_BLENDS.includes(raw.blend) ? raw.blend : fallbackBlend,
    lens:
      shape === 'ellipse' ? clamp(finite(raw.lens, DEFAULT_LENS), 0, 0.9) : 0,
    aspect: shape === 'ellipse' ? Math.max(0.1, finite(raw.aspect, 1)) : 1,
    softness: clamp(finite(raw.softness, 0.5), 0, 4),
    tint: tint.length ? tint : [[0, WHITE]],
    // outSquare: the veil-out's opacity is (1 - x)^2, fast at first.
    opacityEase: raw.opacityEase === 'inSquare' ? 'inSquare' : 'outSquare',
    rim: rim.length
      ? rim
      : [
          [0, WHITE, 1],
          [1, WHITE, 0],
        ],
  };
}

const VIEWBOX = /^\s*-?[\d.]+(?:[\s,]+-?[\d.]+){3}\s*$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz\d.\s,eE+-]+$/;

/**
 * The lettering's vector data (wordmark.viewBox and wordmark.paths, which
 * the lead adds to the table from public/brand/wordmark.svg): validated,
 * only path data and fill rules. Null when the table has none.
 */
export function wordmarkPaths(word) {
  const viewBox =
    typeof word?.viewBox === 'string' && VIEWBOX.test(word.viewBox)
      ? word.viewBox.trim()
      : null;
  const paths = (Array.isArray(word?.paths) ? word.paths : [])
    .filter(
      (path) =>
        path &&
        typeof path.d === 'string' &&
        path.d.length < 200000 &&
        PATH_DATA.test(path.d),
    )
    .map((path) => ({
      letter: typeof path.letter === 'string' ? path.letter.slice(0, 4) : '',
      rule: path.rule === 'evenodd' ? 'evenodd' : 'nonzero',
      d: path.d,
    }));
  return viewBox && paths.length
    ? { viewBox, paths }
    : { viewBox: null, paths: null };
}

/**
 * The look table as given, every missing key replaced by a default, so the
 * code takes the artwork lane's file as it is.
 */
export function normalizeLook(raw = {}) {
  const look = raw && typeof raw === 'object' ? raw : {};
  const frame = {
    w: Math.max(1, finite(look.frame?.w, FRAME.w)),
    h: Math.max(1, finite(look.frame?.h, FRAME.h)),
  };
  const word = look.wordmark || {};
  const wordmark = {
    x: finite(word.x, DEFAULT_WORDMARK.x),
    y: finite(word.y, DEFAULT_WORDMARK.y),
    w: Math.max(1, finite(word.w, DEFAULT_WORDMARK.w)),
    h: Math.max(1, finite(word.h, DEFAULT_WORDMARK.h)),
    src:
      typeof word.src === 'string' && word.src
        ? word.src
        : DEFAULT_WORDMARK.src,
    letters: Array.isArray(word.letters) ? word.letters : [],
    fadeInMs: Math.max(0, finite(word.fadeInMs, 0)),
    ...wordmarkPaths(word),
  };
  const video = {
    src: look.video?.src || 'media/intro.mp4',
    poster: look.video?.poster || 'poster.webp',
    duration: finite(look.video?.duration, 24.866667),
    fadeStartsAt: finite(look.video?.fadeStartsAt, DEFAULT_FADE_STARTS_AT),
  };
  // The cross-fade ends 0.15 s after takeoverAt; it must end before the
  // video's own fade (the plate replaces frames that equal it).
  const takeoverAt = clamp(
    finite(look.takeoverAt, DEFAULT_TAKEOVER_AT),
    0.25,
    Math.max(0.25, video.fadeStartsAt - CROSS_TAIL_S - 0.05),
  );
  const audio = {
    src: look.audio?.src || 'media/loading.mp3',
    gain: clamp(finite(look.audio?.gain, 0.6), 0, 1),
  };
  const rawFinale = look.finale || {};
  const finale = { ...DEFAULT_FINALE, swell: {}, layers: {} };
  for (const key of Object.keys(DEFAULT_FINALE))
    finale[key] = Math.max(0, finite(rawFinale[key], DEFAULT_FINALE[key]));
  // rampMs is the table's name for how long the light swells.
  finale.bloomMs = Math.max(
    0,
    finite(rawFinale.rampMs, finite(rawFinale.bloomMs, DEFAULT_FINALE.bloomMs)),
  );
  if (rawFinale.swell && typeof rawFinale.swell === 'object') {
    for (const [id, factor] of Object.entries(rawFinale.swell))
      if (Number.isFinite(factor) && factor > 0) finale.swell[id] = factor;
  }
  if (rawFinale.layers && typeof rawFinale.layers === 'object') {
    for (const [id, spec] of Object.entries(rawFinale.layers)) {
      if (!spec || typeof spec !== 'object') continue;
      const entry = {};
      if (Number.isFinite(spec.opacity))
        entry.opacity = clamp(spec.opacity, 0, 1);
      if (Number.isFinite(spec.scale) && spec.scale > 0)
        entry.scale = spec.scale;
      if (Number.isFinite(spec.scaleMul) && spec.scaleMul > 0)
        entry.scaleMul = spec.scaleMul;
      if (Number.isFinite(spec.rampMs) && spec.rampMs > 0)
        entry.rampMs = spec.rampMs;
      finale.layers[id] = entry;
    }
  }
  // freeze: the breathing stops following the song in the finale and rises
  // to 1 with the swell (no layer breathes darker during the gesture).
  finale.envelope = rawFinale.envelope === 'follow' ? 'follow' : 'freeze';
  finale.veilIn = veilShape(rawFinale.veilIn, 'ellipse');
  finale.veilOut = veilShape(rawFinale.veilOut, 'circle');
  const layers = (Array.isArray(look.layers) ? look.layers : [])
    .map(layer)
    .filter(Boolean);
  const sides = normalizeSides(look.sides);
  return { frame, wordmark, takeoverAt, video, audio, finale, layers, sides };
}

/**
 * The red light at the window's left and right edges (look.json sides):
 * it grows with the loading, from nothing to full, and flares a little on
 * every kick of the song. Off when the table says enabled: false.
 */
export const DEFAULT_SIDES = Object.freeze({
  width: 0.34,
  edge: '#e0260e',
  mid: '#b31408',
  deep: '#5c0603',
  opacity: [
    [0, 0],
    [0.3, 0.35],
    [0.7, 0.75],
    [1, 1],
  ],
  scale: [
    [0, 0.45],
    [1, 1],
  ],
  kick: { gain: 0.35, maxRise: 0.25 },
});

const HEX = /^#[0-9a-f]{6}$/i;

/** The side lights' numbers from the table, each with its default. */
export function normalizeSides(raw) {
  const d = DEFAULT_SIDES;
  const s = raw && typeof raw === 'object' ? raw : {};
  if (s.enabled === false) return null;
  const colour = (value, fallback) =>
    HEX.test(value) ? value.toLowerCase() : fallback;
  const kick = s.kick && typeof s.kick === 'object' ? s.kick : {};
  return {
    width: clamp(finite(s.width, d.width), 0.05, 0.5),
    edge: colour(s.colours?.edge, d.edge),
    mid: colour(s.colours?.mid, d.mid),
    deep: colour(s.colours?.deep, d.deep),
    // Shaped like a layer, so the layers' own progress keyframes fit it:
    // the reach is a scale across only (from the edge inwards).
    opacity: points(
      s.opacity,
      d.opacity.map((pt) => pt.slice()),
      0,
      1,
    ),
    scale: points(
      s.scale,
      d.scale.map((pt) => pt.slice()),
      0.01,
      20,
    ),
    scaleY: [[0, 1]],
    kick: {
      gain: clamp(finite(kick.gain, d.kick.gain), 0, 1),
      maxRise: clamp(finite(kick.maxRise, d.kick.maxRise), 0.05, 1),
    },
  };
}

/**
 * The side light's picture as CSS backgrounds, for the 'left' or 'right'
 * edge: hottest at the edge and at mid-height, falling to nothing inwards
 * (a glow down the whole height under a brighter swell at the middle).
 */
export function sideBackground(sides, side) {
  const at = side === 'right' ? '100% 50%' : '0% 50%';
  const to = side === 'right' ? 'to left' : 'to right';
  return [
    `radial-gradient(ellipse 100% 58% at ${at}, ${rgba(sides.edge, 0.95)} 0%, ${rgba(sides.mid, 0.55)} 30%, ${rgba(sides.deep, 0.2)} 62%, ${rgba(sides.deep, 0)} 100%)`,
    `radial-gradient(ellipse 55% 120% at ${at}, ${rgba(sides.mid, 0.6)} 0%, ${rgba(sides.deep, 0.25)} 45%, ${rgba(sides.deep, 0)} 100%)`,
    `linear-gradient(${to}, ${rgba(sides.edge, 0.35)} 0%, ${rgba(sides.deep, 0.12)} 35%, ${rgba(sides.deep, 0)} 70%)`,
  ].join(', ');
}

/** The sequence's times from the look table (its values win). */
export function lookTimes(look) {
  return {
    letteringMs:
      look.wordmark.fadeInMs ||
      look.layers.find((entry) => entry.id === 'wordmark')?.fadeInMs ||
      undefined,
    bloomMs: look.finale.bloomMs,
    veilDelayMs: look.finale.veilDelayMs,
    veilInMs: look.finale.veilInMs,
    holdMs: look.finale.holdMs,
    veilOutMs: look.finale.veilOutMs,
  };
}

/** The value of a piecewise-linear curve at p, held flat outside its ends. */
export function curveAt(curve, p) {
  if (!curve || !curve.length) return 1;
  if (p <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i += 1) {
    const [p1, v1] = curve[i];
    if (p <= p1) {
      const [p0, v0] = curve[i - 1];
      return p1 === p0 ? v1 : v0 + ((v1 - v0) * (p - p0)) / (p1 - p0);
    }
  }
  return curve[curve.length - 1][1];
}

/** A layer's opacity and scale at progress p. */
export function layerAt(layerDef, p) {
  const sx = curveAt(layerDef.scale, p);
  return {
    opacity: clamp(curveAt(layerDef.opacity, p), 0, 1),
    sx,
    sy: layerDef.scaleY ? curveAt(layerDef.scaleY, p) : sx,
  };
}

/** Whether the layer gives light only when loading has begun (0 at p = 0). */
export function isLight(layerDef) {
  return curveAt(layerDef.opacity, 0) <= 0;
}

export function transformOf({ sx, sy }) {
  return `scale(${round(sx)}, ${round(sy)})`;
}

/** A frame box as percentages of the frame: left, top, width, height. */
export function boxPercent(frameBox, frame = FRAME) {
  const [x, y, w, h] = frameBox;
  return {
    left: round((x / frame.w) * 100),
    top: round((y / frame.h) * 100),
    width: round((w / frame.w) * 100),
    height: round((h / frame.h) * 100),
  };
}

/** The elliptical mask of a layer as a CSS image, or null. */
export function maskOf(layerDef) {
  if (!layerDef.mask || !layerDef.box) return null;
  const { rx, ry, feather, stops } = layerDef.mask;
  const [, , w, h] = layerDef.box;
  const size = `${round((rx / w) * 100, 3)}% ${round((ry / h) * 100, 3)}%`;
  if (stops && stops.length >= 2) {
    const list = stops
      .map(
        ([at, alpha]) =>
          `rgba(0, 0, 0, ${round(alpha, 3)}) ${round(at * 100, 2)}%`,
      )
      .join(', ');
    return `radial-gradient(${size} at 50% 50%, ${list})`;
  }
  const inner = round((1 - feather) * 100, 2);
  return `radial-gradient(${size} at 50% 50%, #000 ${inner}%, transparent 100%)`;
}

/**
 * Keyframes for one change of progress: the layer's values at each sample
 * of progress over time ({ offset, p }), so a compositor animation follows
 * the layer's own curve.
 */
export function progressKeyframes(layerDef, samples) {
  const frames = [];
  for (const { offset, p } of samples) {
    const value = layerAt(layerDef, p);
    const frame = {
      offset: round(clamp(offset, 0, 1), 6),
      opacity: round(value.opacity),
      transform: transformOf(value),
    };
    const last = frames[frames.length - 1];
    if (last && last.offset === frame.offset) frames.pop();
    frames.push(frame);
  }
  if (frames.length === 1) frames.push({ ...frames[0], offset: 1 });
  frames[0].offset = 0;
  frames[frames.length - 1].offset = 1;
  return frames;
}

/**
 * What the finale does to a layer, from its values at the end of loading:
 * the layers the table names in `swell` (and the bloom) rise to full and
 * grow; a layer with its own vertical curve grows in x only. Null: the
 * layer stays as it is.
 */
export function finaleTarget(layerDef, finale, from) {
  const named = finale.layers?.[layerDef.id];
  if (named) {
    let { sx, sy } = from;
    if (named.scale !== undefined) {
      sx = named.scale;
      if (!layerDef.scaleY) sy = named.scale;
    }
    if (named.scaleMul !== undefined) {
      sx *= named.scaleMul;
      if (!layerDef.scaleY) sy *= named.scaleMul;
    }
    return { opacity: named.opacity ?? from.opacity, sx, sy };
  }
  if (finale.layers && Object.keys(finale.layers).length) return null;
  // The older form of the table: swell factors and the bloom's scale.
  const factor =
    finale.swell?.[layerDef.id] ??
    (layerDef.id === 'bloom' ? finale.bloomScale : null);
  if (!factor) return null;
  return {
    opacity: 1,
    sx: from.sx * factor,
    sy: layerDef.scaleY ? from.sy : from.sy * factor,
  };
}

/** A layer's transform origin as CSS percentages of its box. */
export function originOf(layerDef) {
  if (!layerDef.origin || !layerDef.box) return null;
  const [x, y, w, h] = layerDef.box;
  const [ox, oy] = layerDef.origin;
  return `${round(((ox - x) / w) * 100, 3)}% ${round(((oy - y) / h) * 100, 3)}%`;
}

const rgba = (hex, alpha) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${round(alpha, 3)})`;
};

/**
 * The frame's place in a window of width x height CSS px: the cover rule
 * that keeps at least KEEP_FRAME_W frame pixels (intro.css and flags.js
 * have the same rule): { x, y, scale } maps frame px to window px.
 */
export function frameMapping(width, height, frame = FRAME) {
  const w = Math.max(
    width,
    Math.min((height * frame.w) / frame.h, (width * frame.w) / KEEP_FRAME_W),
  );
  const h = (w * frame.h) / frame.w;
  return { x: (width - w) / 2, y: (height - h) / 2, scale: w / frame.w };
}

/**
 * Where a shaped veil sits in the window (CSS px) and how large it grows:
 * `centre` in frame px mapped through the frame's cover mapping; D is the
 * farthest window corner in the shape's own measure (x divided by the
 * aspect); the shape grows to (1 + softness) * D.
 * @param {object} veil finale.veilIn or finale.veilOut
 * @param {{ x: number, y: number, scale: number }} mapping frame -> window
 * @param {{ w: number, h: number }} view the window in CSS px
 */
export function veilGeometry(veil, mapping, view, frame = FRAME) {
  const [fx, fy] = veil.centre ?? [frame.w / 2, frame.h / 2];
  const cx = mapping.x + fx * mapping.scale;
  const cy = mapping.y + fy * mapping.scale;
  let far = 0;
  for (const [x, y] of [
    [0, 0],
    [view.w, 0],
    [0, view.h],
    [view.w, view.h],
  ])
    far = Math.max(far, Math.hypot((x - cx) / veil.aspect, y - cy));
  return {
    cx: round(cx, 2),
    cy: round(cy, 2),
    far: round(far, 2),
    soft: round(veil.softness * far, 2),
    end: round((1 + veil.softness) * far, 2),
    aspect: veil.aspect,
  };
}

/**
 * The veil-in as two ellipses scaled by transform (compositor animations):
 * the rim, a soft glow from white through the rim's fire colours to
 * nothing, whose radius R grows as easeIn(x) * (1 + softness) * D; and a
 * white core inside it of radius R - softness * D (none while R is
 * smaller), so the rim keeps the width softness * D as in the reference
 * page and at x = 1 the white core reaches the farthest window corner.
 * Both boxes have the full size (R at x = 1) and are centred on the name.
 */
export function veilInBox(geometry) {
  const ry = geometry.end;
  const rx = geometry.aspect * ry;
  return {
    left: round(geometry.cx - rx, 2),
    top: round(geometry.cy - ry, 2),
    width: round(2 * rx, 2),
    height: round(2 * ry, 2),
  };
}

/** The rim's background: the rim stops over the whole radius. */
export function veilRimBackground(veil) {
  const stops = veil.rim
    .map(
      ([at, colour, alpha]) => `${rgba(colour, alpha)} ${round(at * 100, 2)}%`,
    )
    .join(', ');
  return `radial-gradient(ellipse 50% 50% at 50% 50%, ${stops})`;
}

/** How far the core's pure white reaches inside its radius (veilInKeyframes). */
export const CORE_WHITE = 0.7;

/**
 * Keyframes of the veil-in's two scales over x (0..1), linear between
 * them: rim easeIn(x); core max(0, easeIn(x) - softness / (1 + softness))
 * of the full size, enlarged so that the core's pure white (its inner 70 %)
 * ends where the rim's width begins, 3 % further out: at the end the
 * farthest corner lies inside the white.
 */
export const CORE_REACH = 1.03 / CORE_WHITE;
export function veilInKeyframes(veil, count = 24) {
  const s = veil.softness;
  const lens = finite(veil.lens, DEFAULT_LENS);
  const rim = [];
  const core = [];
  const scale = (base, r) => {
    // Across r^-lens, up r^lens: a lens that is round again at r = 1.
    const sx = base > 0 ? base * r ** -lens : 0;
    const sy = base > 0 ? base * r ** lens : 0;
    return `scale(${round(Math.max(sx, 0.0001), 5)}, ${round(Math.max(sy, 0.0001), 5)})`;
  };
  for (let i = 0; i <= count; i += 1) {
    const x = i / count;
    const r = x * x;
    const c = CORE_REACH * Math.max(0, r - s / (1 + s));
    const offset = round(x, 6);
    rim.push({ offset, transform: scale(r, r) });
    core.push({ offset, transform: scale(c, r) });
  }
  return { rim, core };
}

/**
 * The veil-in as the look table draws it (its notes, finale.veilIn; the
 * reference compositor computes one gradient per frame): white from the
 * centre to f0 of the radius R, then the rim's stops spread over the rest,
 * with f0 = max(0, 1 - softness * D / R). So the rim keeps the width
 * softness * D while R grows, and f0 rises from 0 (until R reaches
 * softness * D) to 1 / (1 + softness) at the end, where the white passes
 * every corner. Here the same picture comes from a few fixed gradients,
 * one per value of f0 (0 and then evenly up to its end value), all scaled
 * together by transform like the rim of veilInKeyframes (the lens
 * included) and cross-faded by opacity as f0 moves between two of them:
 * compositor animations only. A blend of two neighbours stands for the
 * values between them.
 * @returns {{ f0: number, background: string, keyframes: object[] }[]}
 */
export function veilInSteps(veil, { steps = 6, count = 48 } = {}) {
  const s = veil.softness;
  const end = 1 / (1 + s);
  const n = Math.max(2, Math.round(steps));
  const spacing = end / (n - 1);
  const { rim } = veilInKeyframes(veil, count);
  const shareAt = (x) => {
    const r = x * x;
    return r > 0 ? Math.max(0, 1 - s / ((1 + s) * r)) : 0;
  };
  const out = [];
  for (let k = 0; k < n; k += 1) {
    const f0 = k * spacing;
    const stops = veil.rim
      .map(
        ([at, colour, alpha]) =>
          `${rgba(colour, alpha)} ${round((f0 + at * (1 - f0)) * 100, 3)}%`,
      )
      .join(', ');
    const background = `radial-gradient(ellipse 50% 50% at 50% 50%, #ffffff 0%, ${stops})`;
    const keyframes = rim.map(({ offset, transform }) => {
      const f = shareAt(offset);
      return {
        offset,
        transform,
        opacity: round(Math.max(0, 1 - Math.abs(f - f0) / spacing), 4),
      };
    });
    out.push({ f0: round(f0, 6), background, keyframes });
  }
  return out;
}

/**
 * The veil-out's mask: transparent inside R - softness * D, opaque from R
 * on (R is `--mx-h`), so the app appears from the centre.
 */
export function veilOutMask(geometry) {
  return `radial-gradient(circle at ${geometry.cx}px ${geometry.cy}px, transparent calc(var(--mx-h) - ${geometry.soft}px), #000 var(--mx-h))`;
}

/**
 * The reveal's animations from the veil-out of the table, for every host
 * (the web page's own reveal and the page under the Mac overlay, SPEC 11.9
 * point 52): the mask with the hole, the hole's radius (--mx-h, a
 * registered property in intro.css), the opacity and its curve, and the
 * tint's key points as background colours (null for a single colour).
 */
export function veilOutKeyframes(veilOut, geometry) {
  const tint = veilOut?.tint ?? [];
  return {
    mask: veilOutMask(geometry),
    hole: [{ '--mx-h': '0px' }, { '--mx-h': `${geometry.end}px` }],
    opacity: [{ opacity: 1 }, { opacity: 0 }],
    opacityEasing: veilOut?.opacityEase === 'inSquare' ? EASE_IN : EASE_OUT,
    tint:
      tint.length > 1
        ? tint.map(([offset, colour]) => ({ offset, backgroundColor: colour }))
        : null,
  };
}

/**
 * Breathing keyframes from the song's loudness curve: opacity multiplies
 * by 1 - pulse + pulse * loudness. At most `maxFrames` keyframes (the
 * loudest value of each group is kept, so beats stay beats).
 */
export function breathKeyframes(envelope, pulse, { maxFrames = 1500 } = {}) {
  const values = Array.isArray(envelope?.values) ? envelope.values : [];
  const fps = finite(envelope?.fps, 30) > 0 ? envelope.fps : 30;
  if (values.length < 2 || pulse <= 0) return null;
  const group = Math.max(1, Math.ceil(values.length / maxFrames));
  const levels = [];
  for (let i = 0; i < values.length; i += group) {
    let peak = 0;
    for (let j = i; j < Math.min(values.length, i + group); j += 1)
      peak = Math.max(peak, finite(values[j], 0));
    levels.push(clamp(peak / 255, 0, 1));
  }
  const last = levels.length - 1;
  return {
    duration: Math.round((values.length / fps) * 1000),
    keyframes: levels.map((level, i) => ({
      offset: round(i / last, 6),
      opacity: round(1 - pulse + pulse * level),
    })),
  };
}

/** The song's length as the loudness curve gives it, in milliseconds. */
export function envelopeDuration(envelope) {
  const values = Array.isArray(envelope?.values) ? envelope.values : [];
  const fps = finite(envelope?.fps, 30) > 0 ? envelope.fps : 30;
  return Math.round((values.length / fps) * 1000);
}
