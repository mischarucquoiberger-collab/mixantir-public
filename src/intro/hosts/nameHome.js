/**
 * The dark ending under the Mac overlay (SPEC 18): the name goes home.
 * Loaded by ./page.js only when the black cover comes, so the always-loaded
 * part stays tiny.
 *
 * - drawName: the black cover gets the overlay's last picture, the plate
 *   (with its soft glow, at its level at the end of the loading) and the
 *   sharp lettering, at the place and size the overlay draws them (the
 *   frame's cover rule and the narrow-window rule, look.js frameMapping),
 *   so the cut from the overlay to the page cannot be seen.
 * - nameHome: at "go" the black (and the plate with it) dissolves into the
 *   app while the lettering glides and shrinks to the header's title
 *   (#title-wordmark) and becomes it: for the last part of the glide the
 *   gliding lettering fades as the title fades in, with a soft glow that
 *   dies away. The title is hidden meanwhile and always shown again.
 * The numbers are look.json's finale.home.
 */
import lookTable from '../data/look.json' with { type: 'json' };
import { frameMapping, layerAt, normalizeLook } from '../look.js';

const SVG = 'http://www.w3.org/2000/svg';
const look = normalizeLook(lookTable);

export const DEFAULT_HOME = Object.freeze({
  retireMs: 500,
  holdMs: 200,
  dissolveMs: 600,
  glideMs: 800,
  landMs: 200,
  glowMs: 400,
  limitMs: 1500,
});
// Ease in and out for the glide; the black dissolves a little softer.
export const GLIDE_EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';
const DISSOLVE_EASE = 'cubic-bezier(0.45, 0, 0.55, 1)';
// The title's glow when the name lands: white close to the letters, the
// red of the opening further out; it dies to the title's own shadow.
const LAND_GLOW =
  '0 0 8px rgba(255, 246, 238, 0.9), 0 0 22px rgba(224, 38, 14, 0.8)';
// A mono font's capitals stand about this share of the font size high
// (only when the browser cannot measure the title's letters).
const CAP_SHARE = 0.72;

/** The numbers of finale.home, each a finite number of ms not below 0. */
export function homeTimes(raw = lookTable.finale?.home) {
  const times = { ...DEFAULT_HOME };
  for (const key of Object.keys(DEFAULT_HOME)) {
    const value = raw?.[key];
    if (Number.isFinite(value) && value >= 0) times[key] = value;
  }
  // The title fades in within the glide, never before it starts.
  times.landMs = Math.min(times.landMs, times.glideMs);
  return times;
}

/** The sharp lettering's box in the window (CSS px), as the overlay has it. */
export function nameBox(width, height, table = look) {
  const map = frameMapping(width, height, table.frame);
  const { x, y, w, h } = table.wordmark;
  return {
    x: map.x + x * map.scale,
    y: map.y + y * map.scale,
    w: w * map.scale,
    h: h * map.scale,
  };
}

/** The plate's box in the window (CSS px): the whole frame. */
export function plateBox(width, height, table = look) {
  const map = frameMapping(width, height, table.frame);
  return {
    x: map.x,
    y: map.y,
    w: table.frame.w * map.scale,
    h: table.frame.h * map.scale,
  };
}

/**
 * The ink of the header's title (CSS px): its letters from the left edge
 * of its box to the last letter (without the letter spacing after it), and
 * from the top of its capitals to the baseline. `metrics` is what the
 * browser measures of the font (canvas measureText): fontAscent, the
 * capitals' ascent and descent from the baseline. Without it the capitals
 * stand CAP_SHARE of the font size high, centred in the box.
 */
export function titleInk(
  rect,
  { fontSize, letterSpacing = 0, metrics = null },
) {
  const w = Math.max(0, rect.width - Math.max(0, letterSpacing));
  if (
    metrics &&
    [metrics.fontAscent, metrics.ascent, metrics.descent].every(Number.isFinite)
  ) {
    const baseline = rect.top + metrics.fontAscent;
    return {
      x: rect.left,
      y: baseline - metrics.ascent,
      w,
      h: metrics.ascent + metrics.descent,
    };
  }
  const h = fontSize * CAP_SHARE;
  return { x: rect.left, y: rect.top + (rect.height - h) / 2, w, h };
}

const round = (value) => Math.round(value * 1000) / 1000;
// A scale needs finer steps: a step of it moves the far end of a wide box.
const fine = (value) => Math.round(value * 1e6) / 1e6;

/**
 * The glide as keyframes of a transform about the lettering's top left
 * corner: from its own box to the title's ink box (the two boxes' widths
 * and heights may differ a little: the title is another font). The motion
 * eases in and out and arrives at `arriveAt` (a share of the animation),
 * then rests: an ease in and out still creeps over its last tenth, and the
 * title fading in over a name a few pixels off would be seen twice.
 */
export function glideKeyframes(from, to, arriveAt = 1) {
  const dx = round(to.x - from.x);
  const dy = round(to.y - from.y);
  const sx = fine(to.w / from.w);
  const sy = fine(to.h / from.h);
  const end = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  const at = Math.min(1, Math.max(0.05, arriveAt));
  const frames = [
    {
      transform: 'translate(0px, 0px) scale(1, 1)',
      offset: 0,
      easing: GLIDE_EASE,
    },
    { transform: end, offset: round(at) },
  ];
  if (at < 1) frames.push({ transform: end, offset: 1 });
  return frames;
}

/** Where the motion arrives: halfway through the land (share of the glide). */
export const arriveOf = (times) =>
  times.glideMs > 0 ? 1 - times.landMs / 2 / times.glideMs : 1;

/** The gliding lettering's opacity: whole until the land, then out. */
export function landKeyframes(times) {
  const at = times.glideMs > 0 ? 1 - times.landMs / times.glideMs : 0;
  return [
    { opacity: 1, offset: 0 },
    { opacity: 1, offset: round(at) },
    { opacity: 0, offset: 1 },
  ];
}

/**
 * Whether the name can go home; else the reason (the caller then fades the
 * black and the lettering evenly in place, SPEC 18 point 4).
 * @param {{ reduced: boolean, title: DOMRect|null, view: {w:number,h:number},
 *   drawn: boolean, animates: boolean }} state
 */
export function homeBlocked({ reduced, title, view, drawn, animates }) {
  if (reduced) return 'reduced-motion';
  if (!drawn) return 'no-lettering';
  if (!animates) return 'no-animations';
  if (!title || !(title.width > 0) || !(title.height > 0)) return 'no-title';
  // A title outside the window has no place to go to.
  if (
    title.right <= 0 ||
    title.bottom <= 0 ||
    title.left >= view.w ||
    title.top >= view.h
  )
    return 'title-unseen';
  return null;
}

/** Where the plate's picture is (the opening's assets, as pageRun has them). */
function plateUrl(root, window) {
  const src = lookTable.layers?.find((layer) => layer.id === 'plate')?.src;
  if (!src) return null;
  const base = root.getAttribute('data-mx-assets') || '/intro/';
  return new window.URL(src, new window.URL(base, window.document.baseURI))
    .href;
}

function place(element, box) {
  Object.assign(element.style, {
    position: 'absolute',
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.w}px`,
    height: `${box.h}px`,
    margin: '0',
  });
}

/**
 * The overlay's last picture on the black cover: the black (with the plate
 * on it) and the lettering above, both children of the cover, whose own
 * background turns clear in the same frame. Resolves true once the plate
 * can be drawn (or false without it: the lettering alone, on black), so the
 * cover says it is up only then. `stillCovered` says whether the cover is
 * still the one asked for (a "go" may come first).
 * @returns {Promise<boolean>}
 */
export function drawName(root, window, stillCovered = () => true) {
  const document = window.document;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const black = document.createElement('div');
  black.dataset.mxCover = 'black';
  black.style.cssText =
    'position:absolute;top:0;right:0;bottom:0;left:0;margin:0;background:#000;overflow:hidden';
  const name = document.createElementNS(SVG, 'svg');
  name.dataset.mxCover = 'name';
  const { viewBox, paths } = look.wordmark;
  if (!viewBox || !paths?.length) return Promise.resolve(false);
  name.setAttribute('viewBox', viewBox);
  name.setAttribute('preserveAspectRatio', 'none');
  name.setAttribute('fill', '#ffffff');
  name.setAttribute('shape-rendering', 'geometricPrecision');
  name.setAttribute('aria-hidden', 'true');
  for (const path of paths) {
    const copy = document.createElementNS(SVG, 'path');
    copy.setAttribute('d', path.d);
    copy.setAttribute('fill-rule', path.rule);
    name.appendChild(copy);
  }
  place(name, nameBox(w, h));
  name.style.overflow = 'visible';
  name.style.transformOrigin = '0 0';
  const url = plateUrl(root, window);
  const plateLayer = look.layers.find((layer) => layer.id === 'plate');
  const img = url ? document.createElement('img') : null;
  const decoded = img
    ? new Promise((resolve) => {
        img.alt = '';
        img.decoding = 'sync';
        img.src = url;
        const drawable = () => img.complete && img.naturalWidth > 0;
        if (typeof img.decode === 'function')
          img.decode().then(
            () => resolve(true),
            () => resolve(drawable()),
          );
        else resolve(drawable());
      })
    : Promise.resolve(false);
  return decoded.then((plate) => {
    if (!stillCovered()) return false;
    if (plate) {
      place(img, plateBox(w, h));
      img.style.opacity = String(
        plateLayer ? layerAt(plateLayer, 1).opacity : 1,
      );
      black.appendChild(img);
    }
    root.replaceChildren(black, name);
    root.style.background = 'transparent';
    loadTitleFont(window);
    return plate;
  });
}

/** The font of a computed style as the canvas and document.fonts take it. */
const fontOf = (style) =>
  `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

/**
 * The title's web font asked for while the cover is up: a font that came
 * late moved the title after the glide had aimed at it.
 */
function loadTitleFont(window) {
  try {
    const title = window.document.getElementById('title-wordmark');
    if (!title || !window.document.fonts?.load) return;
    window.document.fonts
      .load(fontOf(window.getComputedStyle(title)), title.textContent || '')
      .catch(() => {});
  } catch {
    // The glide measures what is there.
  }
}

/** What the browser measures of the title's letters (null: not measurable). */
function measure(window, title, style) {
  try {
    const canvas = window.document.createElement('canvas');
    const context = canvas.getContext?.('2d');
    if (!context) return null;
    context.font = fontOf(style);
    const text = context.measureText(title.textContent || '');
    return {
      fontAscent: text.fontBoundingBoxAscent,
      ascent: text.actualBoundingBoxAscent,
      descent: text.actualBoundingBoxDescent,
    };
  } catch {
    return null;
  }
}

/**
 * The name goes home. Returns how long it takes (ms; the caller removes
 * the cover after that), or 0 when it cannot (the caller fades evenly).
 * @param {HTMLElement} root the cover
 * @param {Window} window
 * @param {{ coveredAt?: number }} options when the cover was drawn
 *   (performance ms): the name rests on black at least holdMs from then
 */
export function nameHome(root, window, { coveredAt = null } = {}) {
  const document = window.document;
  const times = homeTimes();
  const black = root.querySelector('[data-mx-cover="black"]');
  const name = root.querySelector('[data-mx-cover="name"]');
  const title = document.getElementById('title-wordmark');
  const rect = title?.getBoundingClientRect?.() ?? null;
  const blocked = homeBlocked({
    reduced:
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
    title: rect,
    view: { w: window.innerWidth, h: window.innerHeight },
    drawn: Boolean(black && name),
    animates: typeof name?.animate === 'function',
  });
  if (blocked) return 0;
  const style = window.getComputedStyle(title);
  const inkNow = (box = title.getBoundingClientRect()) =>
    titleInk(box, {
      fontSize: parseFloat(style.fontSize) || 26,
      letterSpacing: parseFloat(style.letterSpacing) || 0,
      metrics: measure(window, title, style),
    });
  let to = inkNow(rect);
  const from = nameBox(window.innerWidth, window.innerHeight);
  const now = window.performance.now();
  const delay = Number.isFinite(coveredAt)
    ? Math.max(0, Math.min(times.holdMs, coveredAt + times.holdMs - now))
    : times.holdMs;
  const landAt = delay + times.glideMs - times.landMs;
  const quiet = (animation) => {
    animation?.finished?.catch?.(() => {});
    return animation;
  };

  // The title is not shown while the name is on its way; it is always shown
  // again, at the end of its fade-in or at the limit, whatever happens.
  const before = title.style.opacity;
  const shadow =
    style.textShadow && style.textShadow !== 'none'
      ? style.textShadow
      : '0 0 0 rgba(0, 0, 0, 0)';
  let shown = false;
  let landing = null;
  const show = () => {
    if (shown) return;
    shown = true;
    title.style.opacity = before;
    landing?.cancel();
  };
  title.style.opacity = '0';
  window.setTimeout(show, Math.max(times.limitMs, landAt + times.landMs + 50));

  try {
    quiet(
      black.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay,
        duration: Math.max(1, times.dissolveMs),
        easing: DISSOLVE_EASE,
        fill: 'both',
      }),
    );
    const plate = black.querySelector('img');
    if (plate)
      // The plate's letters must not stay behind as a second name: its glow
      // goes in the first half of the black's dissolve.
      quiet(
        plate.animate([{ opacity: plate.style.opacity || 1 }, { opacity: 0 }], {
          delay,
          duration: Math.max(1, times.dissolveMs / 2),
          easing: 'cubic-bezier(0, 0, 0.4, 1)',
          fill: 'both',
        }),
      );
    const glide = quiet(
      name.animate(glideKeyframes(from, to, arriveOf(times)), {
        delay,
        duration: Math.max(1, times.glideMs),
        easing: 'linear',
        fill: 'both',
      }),
    );
    // Aimed again where the title is now (a late font, the app's layout
    // settling): early in the glide, while the name moves fast, so the
    // change cannot be seen.
    const aim = () => {
      try {
        const next = inkNow();
        if (
          !shown &&
          next.w > 0 &&
          ['x', 'y', 'w', 'h'].some(
            (key) => Math.abs(next[key] - to[key]) > 0.5,
          )
        ) {
          to = next;
          glide?.effect?.setKeyframes?.(
            glideKeyframes(from, to, arriveOf(times)),
          );
        }
      } catch {
        // It lands where it aimed first.
      }
    };
    window.document.fonts?.ready?.then?.(aim, () => {});
    window.setTimeout(aim, delay + times.glideMs * 0.35);
    quiet(
      name.animate(landKeyframes(times), {
        delay,
        duration: Math.max(1, times.glideMs),
        easing: 'linear',
        fill: 'both',
      }),
    );
    landing = quiet(
      title.animate([{ opacity: 0 }, { opacity: 1 }], {
        delay: landAt,
        duration: Math.max(1, times.landMs),
        easing: 'linear',
        fill: 'both',
      }),
    );
    landing?.finished?.then?.(show, () => {});
    quiet(
      title.animate(
        [
          { textShadow: `${LAND_GLOW}, ${shadow}` },
          {
            textShadow: `0 0 0 rgba(255, 246, 238, 0), 0 0 0 rgba(224, 38, 14, 0), ${shadow}`,
          },
        ],
        {
          delay: landAt,
          duration: Math.max(1, times.glowMs),
          easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
        },
      ),
    );
  } catch {
    show();
    return 0;
  }
  return Math.max(delay + times.dissolveMs, delay + times.glideMs);
}
