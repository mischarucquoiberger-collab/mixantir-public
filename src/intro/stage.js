/**
 * The picture of the opening: the layers of the look table inside the root
 * element, placed in video-frame coordinates, and their motion.
 *
 * No per-frame script: every change of progress becomes one Web Animation
 * per layer (opacity and transform, keyframes sampled along the layer's
 * curve), and drift, breathing, the glint and the finale are Web
 * Animations too, so the light keeps moving on the compositor while the
 * page's main thread is busy starting the app.
 *
 * Breathing multiplies: an inner element carries the breathing (keyframes
 * from the song's loudness curve, kept in step with the song), the outer
 * element carries progress.
 *
 * The song seen in the light (SPEC 12.2, 12.3, 12.10; songLook.js), only
 * with the song's data and only while the song can be heard: a light behind
 * each letter that follows one band of the song, the light boxes swelling
 * on the kick (not the light that hugs the letters), a kick light that
 * makes the glow pulse on the beat, sparks running out along the streak's
 * wings, all scaled by the look's one strength number. Their keyframes
 * cover the whole song; they are kept in step with the song's clock like
 * the breathing. They are made, and drawn once at an opacity nobody can
 * see, before they are needed (warmSong: the video's black cut, or the
 * start of the loading page), and a pause keeps them: a resume only sets
 * them to the song's clock again (SPEC 13.2 points 13 and 13a).
 */
import {
  BLACK,
  EASE_IN,
  EASE_OUT,
  WHITE,
  boxPercent,
  breathKeyframes,
  finaleTarget,
  isLight,
  layerAt,
  maskOf,
  originOf,
  progressKeyframes,
  sideBackground,
  transformOf,
  veilGeometry,
  veilInBox,
  veilInSteps,
  veilOutKeyframes,
  wordmarkPaths,
} from './look.js';
import { animateVeilOut } from './veilOut.js';
import { catchUpSamples } from './progress.js';
import {
  gateKeyframes,
  igniteTimes,
  kickKeyframes,
  letterBands,
  sparkKeyframes,
  sparksOf,
  stretchKeyframes,
  thumpKeyframes,
  voiceKeyframes,
  voiceLevels,
} from './songLook.js';

const SVG = 'http://www.w3.org/2000/svg';

const DECODE_LIMIT_MS = 3000;
const GLINT_MS = 300;
// How far the song's animations may drift from the song's clock before
// they are set to it again (ms; the check allows 60).
const SONG_DRIFT_MS = 30;
// How fast the song's light comes to rest when the song stops being heard.
const SONG_REST_MS = 300;
// How far the song's light on the screen may be ahead of the page's view
// of it when a new animation takes over: the compositor runs the old one
// until the change reaches it (seen: about three frames while the app
// starts, which at a kick drum made the letters flash and drop).
const SONG_AHEAD_MS = 120;
// The song's light drawn once before it is needed: its gates at an opacity
// nobody can see (a thousandth of the light: under half a level of 255),
// for this long, then it rests until the song is heard.
const WARM_OPACITY = 0.001;
const WARM_MS = 400;
let stages = 0;

/** Whether a curve changes at all over 0..1 (else it needs no animation). */
const moves = (layer) =>
  [layer.opacity, layer.scale, layer.scaleY].some(
    (curve) => curve && new Set(curve.map((point) => point[1])).size > 1,
  );

function place(element, box, frame) {
  const { left, top, width, height } = boxPercent(box, frame);
  Object.assign(element.style, {
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
  });
}

function setValues(element, values) {
  element.style.opacity = String(values.opacity);
  element.style.transform = transformOf(values);
}

/**
 * The lettering as inline SVG from its path data (white, each path with
 * its fill rule), drawn over the whole frame: the glyphs are placed inside
 * the SVG at the lettering's box. Its layer then has the plate's position,
 * and Chrome, which puts every composited layer on whole pixels, moves
 * both alike: the letters stay exactly on the plate's and the video's (a
 * layer of the box's own size could land up to a pixel apart; an <img> or
 * a CSS mask is placed on whole pixels too).
 */
function svgFromPaths(document, { viewBox, paths }, box, frame) {
  if (!viewBox || !paths?.length) return null;
  const [vx, vy, vw, vh] = viewBox.split(/[\s,]+/).map(Number);
  const [x, y, w, h] = box;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${frame.w} ${frame.h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', WHITE);
  svg.setAttribute('shape-rendering', 'geometricPrecision');
  const group = document.createElementNS(SVG, 'g');
  group.setAttribute(
    'transform',
    `translate(${x} ${y}) scale(${w / vw} ${h / vh}) translate(${-vx} ${-vy})`,
  );
  for (const path of paths) {
    const copy = document.createElementNS(SVG, 'path');
    copy.setAttribute('d', path.d);
    copy.setAttribute('fill-rule', path.rule);
    group.appendChild(copy);
  }
  svg.appendChild(group);
  return svg;
}

/** Development only: the same data read from wordmark.svg's text. */
function pathsFromText(document, text) {
  const parsed = new document.defaultView.DOMParser().parseFromString(
    text,
    'image/svg+xml',
  );
  const source = parsed.documentElement;
  if (!source || source.nodeName.toLowerCase() !== 'svg') return null;
  const paths = [...source.getElementsByTagName('path')].map((path) => ({
    letter: path.getAttribute('data-letter') || '',
    rule: path.getAttribute('fill-rule') || 'nonzero',
    d: path.getAttribute('d') || '',
  }));
  return wordmarkPaths({ viewBox: source.getAttribute('viewBox'), paths });
}

/**
 * One letter's light, its own shape blurred: the letter's path in white
 * through a filter that turns it into tiers of coloured, blurred light
 * (white-hot close to the letter, then gold, then red), added together.
 * `box` is the element's box in frame px, the path placed as the
 * lettering places it.
 */
function voiceSvg(
  document,
  { path, place, box, tiers, hollow = 0, id, strength = 1 },
) {
  const [bx, by, bw, bh] = box;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `${bx} ${by} ${bw} ${bh}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(SVG, 'defs');
  const filter = document.createElementNS(SVG, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('x', String(bx));
  filter.setAttribute('y', String(by));
  filter.setAttribute('width', String(bw));
  filter.setAttribute('height', String(bh));
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const add = (name, attributes) => {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes))
      element.setAttribute(key, String(value));
    filter.appendChild(element);
  };
  // Hollow: the letter's shape barely blurred, taken away from every tier,
  // so the light gives way right at the letter's edge and the white letter
  // keeps its outline against it (as a light behind a sign does).
  if (hollow.amount > 0)
    add('feGaussianBlur', {
      in: 'SourceAlpha',
      stdDeviation: hollow.blur,
      result: 'h',
    });
  tiers.forEach((tier, k) => {
    add('feGaussianBlur', {
      in: 'SourceAlpha',
      stdDeviation: tier.blur,
      result: `b${k}`,
    });
    if (hollow.amount > 0)
      add('feComposite', {
        in: `b${k}`,
        in2: 'h',
        operator: 'arithmetic',
        k1: 0,
        k2: 1,
        k3: -hollow.amount,
        k4: 0,
        result: `b${k}`,
      });
    add('feFlood', {
      'flood-color': tier.colour,
      'flood-opacity': tier.alpha,
      result: `f${k}`,
    });
    add('feComposite', {
      in: `f${k}`,
      in2: `b${k}`,
      operator: 'in',
      result: `c${k}`,
    });
    // Added light: each tier on top of the ones before.
    if (k > 0)
      add('feComposite', {
        in: `s${k - 1}`,
        in2: `c${k}`,
        operator: 'arithmetic',
        k1: 0,
        k2: 1,
        k3: 1,
        k4: 0,
        result: `s${k}`,
      });
    else
      add('feComposite', {
        in: `c${k}`,
        in2: `c${k}`,
        operator: 'arithmetic',
        k1: 0,
        k2: 1,
        k3: 0,
        k4: 0,
        result: `s${k}`,
      });
  });
  // The look's strength (SPEC 12.10 point 8): the light times strength,
  // each pixel at most fully lit.
  add('feComposite', {
    in: `s${tiers.length - 1}`,
    in2: `s${tiers.length - 1}`,
    operator: 'arithmetic',
    k1: 0,
    k2: strength,
    k3: 0,
    k4: 0,
    'data-mx-strength': '',
  });
  defs.appendChild(filter);
  svg.appendChild(defs);
  const group = document.createElementNS(SVG, 'g');
  group.setAttribute('filter', `url(#${id})`);
  const copy = document.createElementNS(SVG, 'path');
  copy.setAttribute('d', path.d);
  copy.setAttribute('fill-rule', path.rule);
  copy.setAttribute('fill', WHITE);
  copy.setAttribute('transform', place);
  group.appendChild(copy);
  svg.appendChild(group);
  return svg;
}

/**
 * Builds the stage.
 * @param {object} options
 * @param {Document} options.document
 * @param {HTMLElement} options.root the intro's root element
 * @param {HTMLElement|null} [options.frame] the frame box, if flags.js made it
 * @param {HTMLVideoElement|null} [options.video] the video inside the frame
 * @param {object} options.look normalized look table
 * @param {object} [options.envelope] the song's loudness curve
 * @param {(name: string) => string} options.url address of an intro image
 * @param {string} options.wordmarkUrl address of wordmark.svg
 * @param {boolean} [options.lights] draw the light layers (not in stand-by)
 * @param {boolean} [options.motion] drift, breathing, glint (not under reduced motion)
 * @param {(url: string) => Promise<string>} [options.fetchText]
 * @param {{ data: object, look: object }|null} [options.song] the song's
 *   data (normalizeSongData) and the look's song block (normalizeSongLook):
 *   the song seen in the light; null for none
 */
export function createStage({
  document,
  root,
  frame = null,
  video = null,
  look,
  envelope = null,
  url,
  wordmarkUrl,
  lights = true,
  motion = true,
  fetchText = null,
  song = null,
}) {
  const view = document.defaultView;
  const stageId = (stages += 1);
  const animations = new Set();
  // The song in the light: only with its data, the light layers and motion,
  // and a strength above 0 (the look's off switch for the pulse).
  const songOn = Boolean(
    lights && motion && song?.data && song?.look && song.look.strength > 0,
  );
  const songLook = songOn ? song.look : null;
  // Where the name's centre is (frame px): the light box swells about it.
  const nameCentre = songOn
    ? (songLook.thump.origin ?? [
        look.wordmark.x + look.wordmark.w / 2,
        look.wordmark.y + look.wordmark.h / 2,
      ])
    : null;
  const decodes = [];
  const layers = [];
  let disposed = false;
  // The finale has begun: progress no longer moves the light.
  let ending = false;
  let glintAt = -Infinity;
  let driftStart = null;

  if (!frame) {
    frame = document.createElement('div');
    frame.className = 'mx-frame';
    root.appendChild(frame);
  }
  frame.classList.add('mx-frame');

  // The layers above the plate lie in boxes of the video frame's own size
  // (1276 x 720 CSS px), one box per run of layers with the same blend,
  // each moved and scaled as a whole onto the frame's place in the window:
  // the structure of the artwork lane's reference compositor, so each
  // texture is resampled the way its renders were made (layers sized in
  // window px drew the same picture, but up to 1 % of the pixels came out
  // more than 16 levels apart; the frame's fractional offset belongs in the
  // transform too). A box is blended as a whole with its run's blend, which
  // for added light (plus-lighter) gives the same sum as each layer on its
  // own. The plate stays in the frame with the video, sized as the video is
  // (resampled as the video is, so the takeover's cross-fade stays unseen),
  // and the lettering in a box sized as the frame (see canvasFor).
  const canvases = [];
  // Every box beside the frame, to be removed at the reveal.
  const boxes = [];
  let lastBox = frame.parentNode ? frame : null;
  let run = null;
  // The last box of added light (the glint joins it).
  let lightBox = null;
  // The boxes of added light swell on the kick (song.thump): their layers
  // lie in one inner element each, which carries the swell.
  const swells = [];
  const fitOne = (canvas, x, y, scale) => {
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };
  let fitted = null;
  const fit = () => {
    const area = root.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    if (!(box.width > 0)) return;
    fitted = [
      box.left - area.left,
      box.top - area.top,
      box.width / look.frame.w,
    ];
    for (const canvas of canvases) fitOne(canvas, ...fitted);
  };
  /**
   * The box for a layer of this blend (a new one when the blend changes).
   * A box of plain layers (the lettering) is sized as the frame is, like
   * the plate and the video: Chrome puts each composited layer on whole
   * pixels, and a box moved by a transform lands up to a pixel apart from
   * them (the lettering must lie on the video's letters).
   */
  function canvasFor(blend) {
    if (run && run.blend === blend) return run.parent;
    const canvas = document.createElement('div');
    let parent = canvas;
    if (blend === 'normal') canvas.className = 'mx-frame mx-over';
    else {
      canvas.className = 'mx-canvas';
      canvas.style.width = `${look.frame.w}px`;
      canvas.style.height = `${look.frame.h}px`;
      canvas.style.mixBlendMode = blend;
      canvases.push(canvas);
      if (fitted) fitOne(canvas, ...fitted);
      if (songOn && blend === 'plus-lighter') {
        // No style of its own until it swells: its layers blend into the
        // box as before.
        parent = document.createElement('div');
        parent.className = 'mx-swell';
        parent.style.transformOrigin = `${nameCentre[0]}px ${nameCentre[1]}px`;
        canvas.appendChild(parent);
        swells.push(parent);
      }
    }
    if (lastBox) lastBox.after(canvas);
    else root.appendChild(canvas);
    lastBox = canvas;
    boxes.push(canvas);
    run = { blend, canvas, parent };
    if (blend === 'plus-lighter') lightBox = parent;
    return parent;
  }
  // The box of added light right under the lettering: the letters' own
  // lights go there (behind the sharp letters, not swelling with the box).
  let voiceCanvas = null;

  // The animations made while this list is set (the finale's).
  let made = null;
  function animate(element, keyframes, options) {
    if (disposed || typeof element.animate !== 'function') return null;
    const animation = element.animate(keyframes, options);
    animations.add(animation);
    made?.push(animation);
    const forget = () => animations.delete(animation);
    animation.addEventListener?.('cancel', forget);
    // Cancelling rejects `finished`; nobody waits on it.
    animation.finished?.catch?.(() => {});
    return animation;
  }

  function image(src) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.src = url(src);
    if (typeof img.decode === 'function') decodes.push(img.decode());
    return img;
  }

  /** Whether an image is there to be drawn (decoded, or at least loaded). */
  const drawable = (img) => Boolean(img?.complete && img.naturalWidth > 0);
  /** Resolves true when the image can be drawn, false when it cannot. */
  function decoded(img) {
    if (!img) return Promise.resolve(false);
    if (typeof img.decode !== 'function') return Promise.resolve(drawable(img));
    return img.decode().then(
      () => true,
      () => drawable(img),
    );
  }

  // The opaque layers at the bottom of the table (the plate) lie in the
  // frame right above the video, out of sight: the takeover's cross-fade
  // brings them in over it as a compositor animation (an opacity animation
  // of the video element itself is not run by the compositor while the main
  // thread is busy; this one is), and hiding the video then changes nothing
  // seen. Without a video they lie in the frame all the same.
  let bottom = true;
  for (const layer of look.layers) {
    if (layer.id === 'veil') continue;
    const light = isLight(layer);
    if (!lights && light) continue;
    if (light || layer.blend !== 'normal' || layer.tile) bottom = false;
    const outer = document.createElement('div');
    outer.className = 'mx-layer';
    outer.dataset.mxLayer = layer.id;
    if (layer.blend !== 'normal') outer.style.mixBlendMode = layer.blend;
    const entry = {
      layer,
      outer,
      inner: outer,
      progress: null,
      breath: null,
      drift: null,
      light,
      under: bottom && Boolean(video),
    };
    if (layer.tile && !layer.box) {
      // A tile over the whole window, in CSS pixels (the grain).
      outer.classList.add('mx-tile');
      if (layer.src) {
        outer.style.backgroundImage = `url("${url(layer.src)}")`;
        outer.style.backgroundSize = `${layer.tile[0]}px ${layer.tile[1]}px`;
      }
      if (lastBox) lastBox.after(outer);
      else root.appendChild(outer);
      lastBox = outer;
      run = null;
    } else {
      const isLettering =
        layer.id === 'wordmark' ||
        (layer.inline && /\.svg$/i.test(layer.src || ''));
      // The lettering's layer covers the frame (see svgFromPaths); the
      // plate's covers it as a percentage of the frame, the others are in
      // frame px of their box.
      place(
        outer,
        isLettering || !layer.box
          ? [0, 0, look.frame.w, look.frame.h]
          : layer.box,
        look.frame,
      );
      const origin = originOf(layer);
      if (origin) outer.style.transformOrigin = origin;
      const mask = maskOf(layer);
      if (mask) {
        outer.style.maskImage = mask;
        outer.style.webkitMaskImage = mask;
      }
      if (motion && layer.pulse > 0) {
        entry.inner = document.createElement('div');
        entry.inner.className = 'mx-breath';
        outer.appendChild(entry.inner);
      }
      if (isLettering) {
        outer.classList.add('mx-wordmark');
        entry.wordmark = true;
      } else if (layer.src && layer.drift) {
        const strip = document.createElement('div');
        strip.className = 'mx-drift';
        strip.append(image(layer.src), image(layer.src));
        entry.inner.appendChild(strip);
        entry.strip = strip;
      } else if (layer.src) {
        entry.img = image(layer.src);
        entry.inner.appendChild(entry.img);
      } else if (layer.color) {
        entry.inner.style.background = layer.color;
      }
      if (isLettering && songOn && !bottom && !voiceCanvas) {
        canvasFor('plus-lighter');
        voiceCanvas = run.canvas;
      }
      if (bottom) frame.appendChild(outer);
      else {
        const parent = canvasFor(layer.blend);
        // The light that hugs the letters (the bloom) stays out of the swell,
        // so no glow slides against the sharp letters (SPEC 12.10 point 6).
        if (
          songOn &&
          parent !== run.canvas &&
          songLook.thump.leave.includes(layer.id)
        )
          run.canvas.appendChild(outer);
        else parent.appendChild(outer);
      }
    }
    setValues(outer, layerAt(layer, 0));
    // Above the video nothing shows until the takeover.
    if (video && !entry.under) outer.style.visibility = 'hidden';
    layers.push(entry);
  }

  // The red light at the window's left and right edges (look.json sides).
  // It is placed in the root, against the window's edges, not in the frame,
  // which a narrow window cuts off at the sides. It lies right above the
  // plate; being added light, it sits under the lettering and its bloom
  // all the same. Like the other light layers it follows the loading
  // (progress) and is left out where they are (no lights).
  const sides = [];
  if (lights && look.sides) {
    let after = frame.parentNode === root ? frame : null;
    for (const side of ['left', 'right']) {
      const outer = document.createElement('div');
      outer.className = `mx-side mx-side-${side}`;
      outer.dataset.mxSide = side;
      outer.style.width = `${Math.round(look.sides.width * 10000) / 100}%`;
      outer.style.mixBlendMode = 'plus-lighter';
      const glow = document.createElement('div');
      glow.className = 'mx-side-glow';
      glow.style.background = sideBackground(look.sides, side);
      outer.appendChild(glow);
      setValues(outer, layerAt(look.sides, 0));
      // Above the video nothing shows until the takeover.
      if (video) outer.style.visibility = 'hidden';
      if (after) after.after(outer);
      else root.prepend(outer);
      after = outer;
      // Removed with the boxes at the reveal.
      boxes.push(outer);
      sides.push({ side, outer, glow, progress: null });
    }
  }

  fit();
  let resize = null;
  if (typeof view.ResizeObserver === 'function') {
    resize = new view.ResizeObserver(fit);
    resize.observe(root);
    resize.observe(frame);
  }

  // The lettering: inline SVG from the look table's path data (SPEC 11.1
  // point 2). Until the table carries them, development pages read the
  // same from wordmark.svg; without either, an image is the last resort.
  const word = layers.find((entry) => entry.wordmark);
  let letteringSource = null;
  const wordBox = word
    ? word.layer.box || [
        look.wordmark.x,
        look.wordmark.y,
        look.wordmark.w,
        look.wordmark.h,
      ]
    : null;
  const inline = word
    ? svgFromPaths(document, look.wordmark, wordBox, look.frame)
    : null;
  if (inline) {
    word.inner.appendChild(inline);
    letteringSource = 'data';
  }
  const lettering = (async () => {
    if (!word || inline) return;
    let svg = null;
    try {
      const text = fetchText ? await fetchText(wordmarkUrl) : null;
      if (text)
        svg = svgFromPaths(
          document,
          pathsFromText(document, text) ?? {},
          wordBox,
          look.frame,
        );
    } catch {
      svg = null;
    }
    if (disposed) return;
    if (svg) {
      word.inner.appendChild(svg);
      letteringSource = 'file';
    } else {
      const img = document.createElement('img');
      img.alt = '';
      img.src = wordmarkUrl;
      img.className = 'mx-wordmark-img';
      const { left, top, width, height } = boxPercent(wordBox, look.frame);
      Object.assign(img.style, {
        position: 'absolute',
        left: `${left}%`,
        top: `${top}%`,
        width: `${width}%`,
        height: `${height}%`,
      });
      word.inner.appendChild(img);
      letteringSource = 'image';
      if (typeof img.decode === 'function') await img.decode().catch(() => {});
    }
  })();
  if (word) {
    word.outer.style.opacity = '0';
    if (video) word.outer.style.visibility = 'hidden';
    word.outer.dataset.mxSource = inline ? 'data' : 'pending';
    lettering.then(() => {
      if (letteringSource) word.outer.dataset.mxSource = letteringSource;
    });
  }

  const glint = document.createElement('div');
  glint.className = 'mx-glint';
  const spot = document.createElement('div');
  spot.className = 'mx-glint-spot';
  glint.appendChild(spot);
  if (lights && motion) {
    const { x, y, w, h } = look.wordmark;
    place(glint, [x, y + h / 2 - 9, w, 18], look.frame);
    (lightBox ?? canvasFor('plus-lighter')).appendChild(glint);
  }

  // The song in the light (SPEC 12.2, 12.3) ---------------------------------
  // Parts that follow the song's clock: { element, id, make (keyframes for
  // the whole song), anim, rest, ignite, letter, thump, spark }.
  const songParts = [];
  // Progress factors of the song's light: { element, curve, progress }.
  const gates = [];
  const voices = [];
  let songLive = false;
  let songOff = false;
  // When the light begins (page ms): the song's light, invisible before
  // (its progress factors are 0 there), is made only from then on, so its
  // making (about 25 ms) stays away from the takeover.
  let lightFrom = Infinity;
  if (songOn) buildSong();

  function buildSong() {
    const { data } = song;
    const levels = new Map();
    const levelsOf = (band) => {
      if (!levels.has(band))
        levels.set(band, voiceLevels(data.bands[band], songLook.voices));
      return levels.get(band);
    };
    const word = look.wordmark;
    const box = wordBox ?? [word.x, word.y, word.w, word.h];
    if (
      voiceCanvas &&
      word.viewBox &&
      word.paths &&
      word.letters.length === word.paths.length
    ) {
      // The letters' lights, behind the sharp letters (M the lowest band).
      const [vx, vy, vw, vh] = word.viewBox.split(/[\s,]+/).map(Number);
      const [x, y, w, h] = box;
      const place = `translate(${x} ${y}) scale(${w / vw} ${h / vh}) translate(${-vx} ${-vy})`;
      const { voices: v } = songLook;
      const blur = Math.max(
        ...v.layers.flatMap((l) => l.tiers.map((t) => t.blur)),
      );
      const margin = Math.ceil(3 * blur + (h * v.stretch) / 2);
      const gate = document.createElement('div');
      gate.className = 'mx-voices';
      gate.style.opacity = '0';
      const bands = letterBands(word.letters.length);
      const full = v.finale.level;
      word.letters.forEach(([x0, x1], i) => {
        const band = bands[i];
        // The letter's box carries its stretch; each layer in it its light.
        const at = [
          x0 - margin,
          y - margin,
          x1 - x0 + 2 * margin,
          h + 2 * margin,
        ];
        const letter = document.createElement('div');
        letter.className = 'mx-voice-letter';
        letter.dataset.mxVoice = String(i);
        letter.dataset.mxBand = String(band);
        Object.assign(letter.style, {
          left: `${at[0]}px`,
          top: `${at[1]}px`,
          width: `${at[2]}px`,
          height: `${at[3]}px`,
        });
        gate.appendChild(letter);
        songParts.push({
          element: letter,
          id: `mx-song-stretch-${i}`,
          letter: i,
          stretch: true,
          make: () =>
            stretchKeyframes(levelsOf(band), {
              fps: data.fps,
              duration: data.duration,
              stretch: v.stretch,
              tolerance: v.tolerance,
            }),
          rest: { transform: 'scale(1, 1)' },
          ignite: { transform: `scale(1, ${1 + v.stretch * full})` },
        });
        const lights = v.layers.map((layer, j) => {
          const element = document.createElement('div');
          element.className = 'mx-voice';
          element.appendChild(
            voiceSvg(document, {
              path: word.paths[i],
              place,
              box: at,
              tiers: layer.tiers,
              hollow: layer.hollow,
              id: `mx-voice-${stageId}-${i}-${j}`,
              strength: songLook.strength,
            }),
          );
          letter.appendChild(element);
          const part = {
            element,
            id: `mx-song-voice-${i}-${j}`,
            letter: i,
            make: () =>
              voiceKeyframes(levelsOf(band), {
                fps: data.fps,
                duration: data.duration,
                opacity: layer.opacity,
                gamma: layer.gamma,
                tolerance: v.tolerance,
                maxRise: v.maxRise,
              }),
            rest: { opacity: 0 },
            ignite: {
              opacity:
                layer.opacity[0] +
                (layer.opacity[1] - layer.opacity[0]) * full ** layer.gamma,
            },
          };
          songParts.push(part);
          return part;
        });
        voices.push({
          letter: word.paths[i].letter,
          band,
          element: letter,
          lights,
        });
      });
      voiceCanvas.appendChild(gate);
      gates.push({ element: gate, curve: v.progress, progress: null });
    }
    // The light boxes swell on the kick.
    let thump = null;
    swells.forEach((swell, k) =>
      songParts.push({
        element: swell,
        id: `mx-song-thump-${k}`,
        thump: true,
        make: () =>
          (thump ??= thumpKeyframes(data.kick, {
            fps: data.fps,
            duration: data.duration,
            scale: songLook.thump.scale * songLook.strength,
            tolerance: 0.002,
            maxRise: songLook.kick.maxRise,
          })),
        rest: { transform: 'none' },
      }),
    );
    // The glow pulses on the beat (SPEC 12.10 point 8): a named light
    // layer's picture once more inside it, flaring with the kick, behind a
    // progress factor of its own.
    const kickLook = songLook.kick;
    for (const entry of layers) {
      const gain = kickLook.layers[entry.layer.id];
      if (!(gain > 0) || !entry.light || !entry.img) continue;
      const gate = document.createElement('div');
      gate.className = 'mx-kick-gate';
      gate.style.opacity = '0';
      const copy = image(entry.layer.src);
      copy.className = 'mx-kick';
      gate.appendChild(copy);
      entry.outer.appendChild(gate);
      gates.push({ element: gate, curve: kickLook.progress, progress: null });
      songParts.push({
        element: copy,
        id: `mx-song-kick-${entry.layer.id}`,
        make: () =>
          kickKeyframes(data.kick, {
            fps: data.fps,
            duration: data.duration,
            gain: Math.min(1, gain * songLook.strength),
            maxRise: kickLook.maxRise,
            tolerance: 0.004,
          }),
        rest: { opacity: 0 },
      });
    }
    // The side lights flare on the kick: their picture once more inside
    // them, added as light, about a third brighter on a full kick (the
    // side's own opacity, which follows the loading, multiplies it).
    let sideKick = null;
    for (const s of sides) {
      const copy = document.createElement('div');
      copy.className = 'mx-side-kick';
      copy.style.background = s.glow.style.background;
      copy.style.opacity = '0';
      s.outer.appendChild(copy);
      songParts.push({
        element: copy,
        id: `mx-song-side-${s.side}`,
        make: () =>
          (sideKick ??= kickKeyframes(data.kick, {
            fps: data.fps,
            duration: data.duration,
            gain: Math.min(1, look.sides.kick.gain * songLook.strength),
            maxRise: look.sides.kick.maxRise,
            tolerance: 0.004,
          })),
        rest: { opacity: 0 },
      });
    }
    // A spark runs out along each wing of the streak (a layer that grows
    // from one end of its box: the end at the name). None at peak 0.
    const sp = songLook.sparks;
    for (const entry of sp.peak > 0 ? layers : []) {
      const { layer } = entry;
      if (!entry.light || !layer.origin || !layer.box) continue;
      const [bx, , bw, bh] = layer.box;
      const outward =
        layer.origin[0] >= bx + bw - 1 ? -1 : layer.origin[0] <= bx + 1 ? 1 : 0;
      if (!outward) continue;
      const side = outward < 0 ? 'left' : 'right';
      const gate = document.createElement('div');
      gate.className = 'mx-spark-gate';
      gate.style.opacity = '0';
      const spark = document.createElement('div');
      spark.className = 'mx-spark';
      const length = Math.min(sp.length, bw);
      Object.assign(spark.style, {
        left: `${outward < 0 ? bw - length : 0}px`,
        top: `${(bh - sp.height) / 2}px`,
        width: `${length}px`,
        height: `${sp.height}px`,
        background: `radial-gradient(ellipse 50% 50% at 50% 50%, ${sp.colour} 0%, ${sp.glow}99 38%, ${sp.glow}00 100%)`,
      });
      gate.appendChild(spark);
      entry.outer.appendChild(gate);
      gates.push({ element: gate, curve: sp.progress, progress: null });
      songParts.push({
        element: spark,
        id: `mx-song-spark-${side}`,
        spark: true,
        make: () => ({
          duration: Math.round(data.duration * 1000),
          keyframes: sparkKeyframes(sparksOf(data.sparks, side), {
            duration: data.duration,
            runMs: sp.runMs,
            travel: sp.travel,
            ratio: bw / length,
            outward,
            peak: Math.min(1, sp.peak * songLook.strength),
          }),
        }),
        rest: { opacity: 0 },
      });
    }
  }

  /**
   * Keyframes as lists per property (offset, opacity or transform): the
   * same keyframes, but Chrome takes a long list of them in less than half
   * the time in this form (measured: 2000 keyframes, 8 animations, 6 ms
   * against 15 ms).
   */
  function byProperty(keyframes) {
    const lists = {};
    for (const key of Object.keys(keyframes[0]))
      lists[key] = keyframes.map((frame) => frame[key]);
    return lists;
  }

  /**
   * The song's time (ms, read now) as the animations count: their clock is
   * the time of the frame being made, which is up to a frame before now.
   */
  function songAtFrame(timeMs) {
    const frameAt = document.timeline?.currentTime;
    const lag = Number.isFinite(frameAt)
      ? Math.min(100, Math.max(0, view.performance.now() - frameAt))
      : 0;
    return timeMs - lag;
  }

  /**
   * An animation that follows the song runs from the song's time now
   * (`songMs`, ms as heard, read just before), with no pending hold: its
   * start time is set on the document's timeline. play() on a paused
   * animation would hold it at the time it was given until the compositor
   * has taken it (about three frames, longer while the app starts), and
   * from then on it would run that far behind the song (SPEC 15.1 point 3).
   * Every correction goes through here too: the start time comes from
   * performance.now(), not from the frame clock, which stands still while
   * the page is busy (SPEC 16 point 1). Where a start time cannot be set,
   * play() as before.
   */
  function runAt(animation, songMs, cycle) {
    const frameAt = document.timeline?.currentTime;
    if (Number.isFinite(frameAt) && cycle > 0) {
      let start = view.performance.now() - (((songMs % cycle) + cycle) % cycle);
      // Never ahead of the frame being made (its time would be negative).
      if (start > frameAt) start -= cycle;
      try {
        animation.startTime = start;
        if (animation.playState === 'running' && !animation.pending) return;
      } catch {
        // play() below.
      }
    }
    animation.currentTime =
      ((songAtFrame(songMs) % cycle) + cycle) % cycle || 0;
    animation.play();
  }

  /**
   * A part's animation over the whole song, made once (its keyframes are
   * long: making them is the costly part), at the song's time `timeMs`.
   */
  function songAnimation(part, timeMs) {
    if (!part.frames) {
      const made = part.make();
      part.frames = {
        duration: made.duration,
        count: made.keyframes.length,
        lists: made.keyframes.length >= 2 ? byProperty(made.keyframes) : null,
      };
    }
    const { duration, lists } = part.frames;
    if (!(duration > 0) || !lists) return null;
    if (!part.anim) {
      part.anim = animate(part.element, lists, {
        duration,
        iterations: Infinity,
        easing: 'linear',
      });
      if (!part.anim) return null;
      part.anim.id = part.id;
      part.duration = duration;
    }
    part.anim.currentTime = ((timeMs % duration) + duration) % duration;
    return part.anim;
  }

  /**
   * The song's light starts (again) at the song's time (ms): the animations
   * made before (warmSong, or kept through a pause) are set to it and run;
   * only missing ones are made.
   */
  function startSong(songMs) {
    const timeMs = songAtFrame(songMs);
    for (const part of songParts) {
      part.restAnim?.cancel();
      part.restAnim = null;
      const animation = songAnimation(part, timeMs);
      if (animation) runAt(animation, songMs, part.duration);
    }
    songLive = true;
  }

  /** The song's light without the song: paused, held at rest. */
  function holdSong(ms, fromNow = true) {
    for (const part of songParts) {
      if (!part.anim) continue;
      const from = fromNow ? partNow(part) : part.rest;
      part.anim.pause();
      part.restAnim?.cancel();
      part.restAnim = animate(part.element, [from, part.rest], {
        duration: Math.max(1, part.spark ? Math.min(ms, 150) : ms),
        easing: 'ease-out',
        fill: 'forwards',
      });
    }
  }

  /**
   * The song's light made and drawn once before it is needed (SPEC 13.2
   * point 13): every animation made now, at the song's time `songMs` (where
   * it will enter), its gates at an opacity nobody can see for WARM_MS so
   * that the compositor draws the letters' filtered lights once; then it
   * rests until the song is heard. So their first real appearance costs
   * nothing (it cost a stall of 33 to 51 ms in the Mac app).
   */
  let warmed = false;
  function warmSong(songMs = 0) {
    if (!songOn || songOff || ending || warmed || disposed) return;
    warmed = true;
    if (songLive) return;
    for (const part of songParts) songAnimation(part, songMs);
    const unseen = String(WARM_OPACITY);
    for (const gate of gates)
      if (!gate.progress) gate.element.style.opacity = unseen;
    view.setTimeout(() => {
      if (disposed) return;
      for (const gate of gates)
        if (!gate.progress && gate.element.style.opacity === unseen)
          gate.element.style.opacity = '0';
      if (!songLive && !ending) holdSong(1, false);
    }, WARM_MS);
  }

  /**
   * In step with the song: the heard time in ms (on play, seek, time
   * updates). `force`: set every animation to it, however small the drift
   * (the clock itself moved: the output's latency was read).
   */
  function syncSong(songMs, force = false) {
    if (!songOn || songOff || ending || !Number.isFinite(songMs)) return;
    if (!songLive) {
      if (view.performance.now() >= lightFrom) startSong(songMs);
      return;
    }
    const timeMs = songAtFrame(songMs);
    for (const part of songParts) {
      const animation = part.anim;
      if (!animation) continue;
      const cycle = part.duration;
      const at = ((timeMs % cycle) + cycle) % cycle;
      const shown = (((animation.currentTime ?? 0) % cycle) + cycle) % cycle;
      const drift = Math.abs(shown - at);
      // Set through runAt, also when it only drifted: after a stall the
      // frame clock still stands, and a current time set against it would
      // put the light ahead of the music by the stall (SPEC 16 point 1).
      if (
        animation.playState !== 'running' ||
        animation.pending ||
        force ||
        (drift > SONG_DRIFT_MS && drift < cycle - SONG_DRIFT_MS)
      )
        runAt(animation, songMs, cycle);
    }
  }

  /** Where a part's light is now (for an ending that starts from there). */
  function partNow(part) {
    const style = view.getComputedStyle(part.element);
    if (part.thump || part.stretch)
      return { transform: style.transform || 'none' };
    const opacity = Number(style.opacity);
    const now = { opacity: Number.isFinite(opacity) ? opacity : 0 };
    if (part.spark) now.transform = style.transform || 'none';
    return now;
  }

  /**
   * Where a part's light may be on the screen when a change made now
   * takes over: at most the brightest (or widest) it gets within
   * SONG_AHEAD_MS of now. Starting the finale's ignition from there, the
   * light only ever rises, however late the change arrives.
   */
  function partHeld(part) {
    const now = partNow(part);
    const lists = part.frames?.lists;
    const animation = part.anim;
    const cycle = part.duration;
    if (!lists || !animation || animation.currentTime === null || !(cycle > 0))
      return now;
    const key = part.thump || part.stretch ? 'transform' : 'opacity';
    const number = (value) =>
      key === 'opacity'
        ? Number(value)
        : Number(/([\d.]+)\)$/.exec(String(value))?.[1]);
    const from = (((animation.currentTime % cycle) + cycle) % cycle) / cycle;
    const to = Math.min(1, from + SONG_AHEAD_MS / cycle);
    // Between keyframes the light is a straight line, so the keyframes from
    // the one before `from` to the one after `to` bound it.
    let high = -Infinity;
    for (let i = 0; i < lists.offset.length; i += 1) {
      const next = lists.offset[i + 1] ?? 1;
      if (next < from) continue;
      high = Math.max(high, number(lists[key][i]));
      if (lists.offset[i] > to) break;
    }
    if (!Number.isFinite(high)) return now;
    if (key === 'opacity')
      return { ...now, opacity: Math.max(now.opacity, high) };
    return { transform: part.thump ? `scale(${high})` : `scale(1, ${high})` };
  }

  /**
   * The song is not heard: its light comes to rest (letters dark, box
   * still). Its animations are kept, paused: a resume sets them to the
   * song's clock again, without making them anew.
   */
  function restSong(ms = SONG_REST_MS) {
    if (!songLive) return;
    songLive = false;
    holdSong(ms);
  }

  /**
   * The finale: the letters ignite one after the other from M to R (a last
   * chord up the name), the box settles, the sparks go out. `stretch`
   * multiplies the ignition's times with the rest of the finale's first part.
   */
  function igniteSong(settleMs, stretch = 1) {
    if (!songLive) return;
    songLive = false;
    const { staggerMs, rampMs } = songLook.voices.finale;
    const times = igniteTimes(voices.length, {
      staggerMs: staggerMs * stretch,
      rampMs: rampMs * stretch,
    });
    for (const part of songParts) {
      if (!part.anim) continue;
      const from = partHeld(part);
      part.anim.cancel();
      part.anim = null;
      part.restAnim?.cancel();
      part.restAnim = null;
      if (part.letter !== undefined) {
        const { delay, duration } = times[part.letter];
        animate(part.element, [from, part.ignite], {
          delay,
          duration,
          easing: EASE_IN,
          fill: 'both',
        });
      } else
        animate(part.element, [from, part.rest], {
          duration: Math.max(
            1,
            Math.round(part.spark ? 150 * stretch : settleMs),
          ),
          easing: EASE_OUT,
          fill: 'forwards',
        });
    }
  }

  const veil = document.createElement('div');
  veil.className = 'mx-veil';
  root.appendChild(veil);

  // The plate over the video: whether it can be drawn. The cross-fade goes
  // to it only then (a missing plate never shows what lies under it), and
  // the host takes frame 0 away only once it stands.
  const under = layers.filter((entry) => entry.under && entry.img);
  const underReady = Promise.all(under.map((entry) => decoded(entry.img))).then(
    (list) => list.length > 0 && list.every(Boolean),
  );
  const underDecoded = () =>
    under.length > 0 && under.every((entry) => drawable(entry.img));
  let underShown = !video;
  for (const entry of under) {
    entry.img.style.opacity = '0';
    entry.cross = null;
  }
  /**
   * The cross-fade: the plate comes in over the playing video, `lead` ms
   * from now over `ms`. One animation that runs from now and holds the
   * plate out of sight for `lead` (an animation still in its delay is not
   * run by the compositor while the main thread is busy; a running one is,
   * measured in Chrome). Returns it; the caller re-times it through its
   * current time.
   */
  function crossUnder(lead, ms) {
    const hold = Math.max(0, Math.round(lead));
    const duration = hold + Math.max(1, ms);
    const keyframes = hold
      ? [
          { offset: 0, opacity: 0 },
          { offset: hold / duration, opacity: 0 },
          { offset: 1, opacity: 1 },
        ]
      : [{ opacity: 0 }, { opacity: 1 }];
    let first = null;
    for (const entry of under) {
      entry.cross?.cancel();
      entry.cross = animate(entry.img, keyframes, {
        duration,
        easing: 'linear',
        fill: 'forwards',
      });
      if (entry.cross) entry.cross.mxLead = hold;
      first ??= entry.cross;
    }
    return first;
  }
  /** The plate comes in now, from where it is, over `ms` (0: at once). */
  function showUnder(ms = 0) {
    underShown = true;
    for (const entry of under) {
      const from = Number(view.getComputedStyle(entry.img).opacity);
      entry.cross?.cancel();
      entry.cross = null;
      entry.img.style.opacity = '';
      if (ms > 0 && Number.isFinite(from) && from < 1)
        animate(entry.img, [{ opacity: from }, { opacity: 1 }], {
          duration: Math.max(1, ms),
          easing: 'linear',
        });
    }
  }
  // The first plain layer with a picture (the plate in every mode).
  const plate = layers.find((entry) => !entry.light && entry.img) ?? null;

  const limit = new Promise((resolve) =>
    view.setTimeout(resolve, DECODE_LIMIT_MS),
  );
  const ready = Promise.race([
    Promise.allSettled([...decodes, lettering]),
    limit,
  ]).then(() => undefined);

  /**
   * A running progress animation takes the new stretch in place: same
   * animation, same start time, new keyframes and timing. The compositor
   * keeps running the old curve until the change is committed, so an
   * arrival while the app's start holds the main thread never leaves the
   * light standing (a new animation would wait for the next frame to start).
   */
  function retarget(animation, keyframes, delay, duration) {
    if (
      !animation ||
      animation.playState !== 'running' ||
      animation.startTime === null ||
      typeof animation.effect?.setKeyframes !== 'function'
    )
      return false;
    try {
      const at = view.performance.now() + delay - animation.startTime;
      animation.effect.setKeyframes(keyframes);
      animation.effect.updateTiming({
        delay: Math.max(0, Math.round(at)),
        duration: Math.max(1, duration),
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether the light has been on screen yet: one of its progress
   * animations has really started (a start time) and run past its delay.
   * Sticky.
   */
  let lightDrawn = false;
  function drawnYet() {
    if (lightDrawn) return true;
    for (const entry of layers) {
      const animation = entry.progress;
      if (!animation || animation.startTime === null) continue;
      const delay = animation.effect?.getTiming?.().delay ?? 0;
      if ((animation.currentTime ?? -Infinity) >= delay)
        return (lightDrawn = true);
    }
    return false;
  }

  /**
   * The light follows a new stretch of progress (not once the finale runs).
   * Returns the stretch it really shows ({ samples, duration }: a late
   * light catches up from nothing), so the song's filter can follow the
   * same (SPEC 12.5), or null.
   */
  function progress(givenSamples, givenDuration, delay = 0) {
    if (ending) return null;
    let samples = givenSamples;
    let duration = givenDuration;
    // A light due now whose first animation never reached the screen (a
    // busy main thread on a cold start kept it waiting for a frame):
    // without this it would come up at the clock's value in one frame.
    // It starts from nothing and catches up (SPEC 13.1 point 2).
    if (delay <= 0 && !drawnYet() && layers.some((entry) => entry.progress))
      ({ samples, duration } = catchUpSamples({ samples, duration }));
    lightFrom = Math.min(
      lightFrom,
      view.performance.now() + Math.max(0, delay),
    );
    for (const entry of layers) {
      if (!moves(entry.layer)) continue;
      const keyframes = progressKeyframes(entry.layer, samples);
      setValues(entry.outer, keyframes[keyframes.length - 1]);
      if (retarget(entry.progress, keyframes, Math.max(0, delay), duration))
        continue;
      entry.progress?.cancel();
      entry.progress = animate(entry.outer, keyframes, {
        delay: Math.max(0, Math.round(delay)),
        duration: Math.max(1, duration),
        fill: 'both',
        easing: 'linear',
      });
    }
    // The side lights, as the layers.
    for (const s of sides) {
      const keyframes = progressKeyframes(look.sides, samples);
      setValues(s.outer, keyframes[keyframes.length - 1]);
      if (retarget(s.progress, keyframes, Math.max(0, delay), duration))
        continue;
      s.progress?.cancel();
      s.progress = animate(s.outer, keyframes, {
        delay: Math.max(0, Math.round(delay)),
        duration: Math.max(1, duration),
        fill: 'both',
        easing: 'linear',
      });
    }
    // The song's light comes in with the loading (its progress factors).
    for (const gate of gates) {
      const keyframes = gateKeyframes(gate.curve, samples);
      gate.element.style.opacity = String(
        keyframes[keyframes.length - 1].opacity,
      );
      if (retarget(gate.progress, keyframes, Math.max(0, delay), duration))
        continue;
      gate.progress?.cancel();
      gate.progress = animate(gate.element, keyframes, {
        delay: Math.max(0, Math.round(delay)),
        duration: Math.max(1, duration),
        fill: 'both',
        easing: 'linear',
      });
    }
    return { samples, duration };
  }

  /** The logo stands: the lettering fades in, the light layers come on. */
  function showLogo(fadeInMs) {
    for (const s of sides) s.outer.style.visibility = '';
    for (const entry of layers) {
      entry.outer.style.visibility = '';
      if (motion && entry.strip && entry.layer.drift && !entry.drift) {
        const { periodSec, direction } = entry.layer.drift;
        const [from, to] = direction === 1 ? ['-50%', '0%'] : ['0%', '-50%'];
        entry.drift = animate(
          entry.strip,
          [
            { transform: `translateX(${from})` },
            { transform: `translateX(${to})` },
          ],
          {
            duration: periodSec * 1000,
            iterations: Infinity,
            easing: 'linear',
          },
        );
        // One clock for every drift: a layer that syncs with another (the
        // heat with the gas it is the hottest part of) keeps its phase.
        if (entry.drift && driftStart !== null)
          entry.drift.startTime = driftStart;
        else if (entry.drift) driftStart = entry.drift.startTime;
      }
    }
    if (word && !word.shown) {
      word.shown = true;
      const ms = word.layer.fadeInMs || fadeInMs;
      setValues(word.outer, layerAt(word.layer, 0));
      lettering.then(() => {
        if (disposed) return;
        // Linear, from the takeover's frame on (look.json notes).
        animate(word.outer, [{ opacity: 0 }, { opacity: 1 }], {
          duration: Math.max(1, ms),
          easing: 'linear',
          fill: 'backwards',
        });
      });
    }
  }

  // Breathing ---------------------------------------------------------------
  // Only while the song can be heard (SPEC 11.1 point 7); otherwise the
  // breathing element rests at 1.

  /** Breathing of one layer from the song's loudness curve. */
  function startBreath(entry) {
    if (!motion || entry.inner === entry.outer || !envelope) return false;
    const breath = breathKeyframes(envelope, entry.layer.pulse);
    if (!breath) return false;
    entry.breath?.cancel();
    entry.breath = animate(entry.inner, breath.keyframes, {
      duration: breath.duration,
      iterations: Infinity,
      easing: 'linear',
    });
    entry.breathMs = breath.duration;
    return true;
  }

  /**
   * In step with the song: the heard time in ms (on play, seek, time
   * updates); `force` as in syncSong.
   */
  function breathe(timeMs, { force = false } = {}) {
    syncSong(timeMs, force);
    if (!motion || !envelope || frozen) return;
    for (const entry of layers) {
      if (!entry.breath && !startBreath(entry)) continue;
      const animation = entry.breath;
      const cycle = entry.breathMs;
      const at = ((timeMs % cycle) + cycle) % cycle;
      const shown = (((animation.currentTime ?? 0) % cycle) + cycle) % cycle;
      const drift = Math.abs(shown - at);
      // As in syncSong: never set against a frame clock that stands.
      if (
        animation.playState !== 'running' ||
        animation.pending ||
        force ||
        (drift > 60 && drift < cycle - 60)
      )
        runAt(animation, timeMs, cycle);
    }
  }

  /** The song is not heard: each breathing element eases back to 1. */
  function restBreath(ms = 300) {
    // The finale takes the song's light from where it is by itself.
    if (!ending) restSong(ms);
    for (const entry of layers) {
      if (!entry.breath) continue;
      const level = Number(view.getComputedStyle(entry.inner).opacity);
      entry.breath.cancel();
      entry.breath = null;
      if (Number.isFinite(level) && level < 1)
        animate(entry.inner, [{ opacity: level }, { opacity: 1 }], {
          duration: Math.max(1, ms),
          easing: 'ease-out',
        });
    }
  }

  /** A short glint of light along the streak (a stage arrived). */
  function glintOnce(p) {
    if (!lights || !motion || disposed || !glint.isConnected) return;
    const now = view.performance.now();
    if (now - glintAt < GLINT_MS + 80) return;
    glintAt = now;
    const peak = Math.min(1, 0.35 + 0.55 * p);
    animate(
      spot,
      [
        { transform: 'translateX(-100%)', opacity: 0 },
        { transform: 'translateX(140%)', opacity: peak, offset: 0.35 },
        { transform: 'translateX(417%)', opacity: 0 },
      ],
      { duration: GLINT_MS, easing: 'ease-in-out' },
    );
  }

  // Endings -----------------------------------------------------------------
  /** The frame's mapping into the root (CSS px) for a shaped veil. */
  function geometryOf(shape) {
    const box = root.getBoundingClientRect();
    const rect = frame.getBoundingClientRect();
    return veilGeometry(
      shape,
      {
        x: rect.left - box.left,
        y: rect.top - box.top,
        scale: rect.width / look.frame.w,
      },
      { w: box.width, h: box.height },
      look.frame,
    );
  }

  // The veil-out's hole animates a registered custom property (intro.css):
  // the browser interpolates it, no script runs per frame.
  const shaped = Boolean(view.CSS?.registerProperty);
  let veilOut = null;
  let frozen = false;
  const glows = [];

  function plainVeil(colour) {
    veil.style.background = colour;
    veil.style.maskImage = '';
    veil.style.webkitMaskImage = '';
  }

  /**
   * The finale: the light swells and the veil rises (white or black).
   * `stretch` (SPEC 12.9 point 1) multiplies every time of its first part,
   * from its start to full white, so that full white falls on the beat: the
   * layers' ramps, the flare, the breathing's rise, the letters' ignition,
   * the veil's delay and growth. The hold and the reveal keep their times.
   */
  function finale({ colour, times, reduced, p = 1, at = null, stretch = 1 }) {
    made = [];
    const k = Number.isFinite(stretch) && stretch > 0 ? stretch : 1;
    try {
      return finaleNow({ colour, times, reduced, p, k });
    } finally {
      // Timed from `at` (page ms, a moment just past: when the song's clock
      // was read for the stretch), so the next frame does not move the white
      // off the beat it was stretched to.
      const list = made;
      made = null;
      const now = view.performance.now();
      if (Number.isFinite(at) && at <= now && now - at < 250)
        for (const animation of list)
          try {
            animation.startTime = at;
          } catch {
            // Its own time it is, then.
          }
    }
  }

  function finaleNow({ colour, times, reduced, p, k }) {
    ending = true;
    // A time of the finale's first part, stretched for the beat.
    const stretched = (ms) => Math.max(1, Math.round(ms * k));
    // The dark ending (SPEC 18 point 1): no swell and no veil; the light
    // draws back, the name stays, until the moment the veil would have
    // covered everything (the overlay then says it is covered).
    if (colour === 'black') return retire(stretched(times.veilInMs));
    plainVeil(colour === 'black' ? BLACK : WHITE);
    if (reduced) restSong();
    else igniteSong(stretched(times.bloomMs), k);
    if (!reduced) {
      // The breathing freezes and rises to 1 with the swell (look.json
      // finale.envelope = freeze), so nothing breathes darker meanwhile.
      if (look.finale.envelope === 'freeze') {
        frozen = true;
        for (const entry of layers) {
          if (!entry.breath) continue;
          const level = Number(view.getComputedStyle(entry.inner).opacity);
          entry.breath.cancel();
          entry.breath = null;
          if (Number.isFinite(level) && level < 1)
            animate(entry.inner, [{ opacity: level }, { opacity: 1 }], {
              duration: stretched(times.bloomMs),
              easing: EASE_IN,
              fill: 'forwards',
            });
        }
      }
      for (const entry of layers) {
        // From where the light is (1 unless a limit ended loading early)
        // towards the table's targets, which start from the peak values.
        const from = layerAt(entry.layer, p);
        const to = finaleTarget(
          entry.layer,
          look.finale,
          layerAt(entry.layer, 1),
        );
        if (!to) continue;
        entry.progress?.cancel();
        entry.progress = animate(
          entry.outer,
          [
            { opacity: from.opacity, transform: transformOf(from) },
            { opacity: to.opacity, transform: transformOf(to) },
          ],
          {
            duration: stretched(
              look.finale.layers?.[entry.layer.id]?.rampMs ?? times.bloomMs,
            ),
            easing: EASE_IN,
            fill: 'forwards',
          },
        );
      }
    }
    const plain = colour === 'black' || reduced;
    const delay = plain ? 0 : Math.round(times.veilDelayMs * k);
    const veilIn = look.finale.veilIn;
    if (!plain && veilIn) {
      // The light from the name (SPEC 11.1 point 12) as the look table
      // draws it: a few fixed gradients of the veil-in, scaled together by
      // transform on the compositor and cross-faded by opacity
      // (look.js veilInSteps), until the white covers the window.
      const geometry = geometryOf(veilIn);
      if (look.finale.veilOut) veilOut = geometryOf(look.finale.veilOut);
      const box = veilInBox(geometry);
      const options = {
        delay,
        duration: stretched(times.veilInMs),
        easing: 'linear',
        fill: 'both',
      };
      let last = null;
      for (const step of veilInSteps(veilIn)) {
        const glow = document.createElement('div');
        glow.className = 'mx-veil-rim';
        Object.assign(glow.style, {
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
          background: step.background,
        });
        // Added light until the window is white (SPEC 11.9 point 53).
        if (veilIn.blend && veilIn.blend !== 'normal')
          glow.style.mixBlendMode = veilIn.blend;
        root.insertBefore(glow, veil);
        glows.push(glow);
        last = animate(glow, step.keyframes, options);
      }
      return last;
    }
    return animate(veil, [{ opacity: 0 }, { opacity: 1 }], {
      delay,
      duration: stretched(times.veilInMs),
      easing: EASE_IN,
      fill: 'forwards',
    });
  }

  /** The root lets every press through to the app beneath (SPEC 5.5). */
  function passive() {
    root.classList.add('mx-passive');
    root.style.pointerEvents = 'none';
  }

  /** Under the full veil: the black and the light go, the app is beneath. */
  function reveal(veilOutMs) {
    veil.style.opacity = '1';
    for (const animation of [...animations]) animation.cancel();
    frame.remove();
    for (const box of boxes) box.remove();
    for (const entry of layers) entry.outer.remove();
    for (const glow of glows.splice(0)) glow.remove();
    root.style.background = 'transparent';
    passive();
    const duration = Math.max(1, veilOutMs);
    if (veilOut && shaped) {
      // White with a soft round hole that opens where the name was, while
      // the white also fades: the app appears from the centre.
      plainVeil(WHITE);
      animateVeilOut(veil, veilOutKeyframes(look.finale.veilOut, veilOut), {
        duration,
        animate,
      });
      return;
    }
    plainVeil(WHITE);
    animate(veil, [{ opacity: 1 }, { opacity: 0 }], {
      duration,
      easing: EASE_OUT,
      fill: 'forwards',
    });
  }

  /** A plain fade of everything (short loading page, limits, failure). */
  function fadeOut(ms) {
    passive();
    animate(root, [{ opacity: 1 }, { opacity: 0 }], {
      duration: Math.max(1, ms),
      easing: 'ease-in-out',
      fill: 'forwards',
    });
  }

  /**
   * The light draws back, the name stays (SPEC 18 point 1): over `ms` the
   * side lights shrink back to the window's edges and go out, every box of
   * light, the grain and the song's lights go out; the plate (with its own
   * soft glow, brought to its level at the end of the loading, where it
   * nearly always is) and the sharp lettering stay as they are, white on
   * black. Without the lettering on the screen (the film still showing, no
   * lettering) the veil comes up black instead.
   */
  function retire(ms) {
    if (!word || !underShown) return cover('black', ms);
    ending = true;
    restSong(ms);
    const options = {
      duration: Math.max(1, ms),
      easing: 'ease-in-out',
      fill: 'forwards',
    };
    const out = (element) => {
      const from = Number(view.getComputedStyle(element).opacity);
      return animate(
        element,
        [{ opacity: Number.isFinite(from) ? from : 1 }, { opacity: 0 }],
        options,
      );
    };
    // The breathing stops for good and rests at 1, as in the white finale:
    // the plate and the name stay as they are (the page's cover draws them
    // without breathing). Seen in the real app on 2026-11-29: without this
    // the eight endless breathing animations ran on in the overlay's page,
    // its view already taken away, for as long as the song played on.
    frozen = true;
    for (const entry of layers) {
      if (!entry.breath) continue;
      const level = Number(view.getComputedStyle(entry.inner).opacity);
      entry.breath.cancel();
      entry.breath = null;
      if (Number.isFinite(level) && level < 1)
        animate(entry.inner, [{ opacity: level }, { opacity: 1 }], options);
    }
    let last = null;
    const letteringBox = word.outer.parentNode;
    const gone = [];
    const fades = [];
    const fadeOut = (element) => {
      const animation = out(element);
      gone.push(element);
      if (animation) fades.push(animation);
      return animation;
    };
    for (const box of boxes) {
      if (box === letteringBox || box === frame) continue;
      if (sides.some((side) => side.outer === box)) continue;
      last = fadeOut(box) ?? last;
    }
    for (const entry of layers)
      if (entry.outer.classList.contains('mx-tile'))
        last = fadeOut(entry.outer);
    for (const glow of glows) out(glow);
    // The drift of the gas and the heat is endless too and ran on in the
    // same way: it stops once the boxes it moves in are out (before that it
    // would be seen to snap).
    Promise.all(fades.map((animation) => animation.finished)).then(
      () => {
        for (const entry of layers) {
          if (!entry.drift) continue;
          if (!gone.some((element) => element.contains(entry.outer))) continue;
          entry.drift.cancel();
          entry.drift = null;
        }
      },
      () => {},
    );
    for (const side of sides) {
      const style = view.getComputedStyle(side.outer);
      const from = Number(style.opacity);
      const matrix = /^matrix\(([^,]+),[^,]+,[^,]+,([^,]+),/.exec(
        style.transform || '',
      );
      const sx = matrix ? Number(matrix[1]) : 1;
      const sy = matrix ? Number(matrix[2]) : 1;
      side.progress?.cancel();
      side.progress = animate(
        side.outer,
        [
          {
            opacity: Number.isFinite(from) ? from : 1,
            transform: transformOf({ sx, sy }),
          },
          {
            opacity: 0,
            // Back to the edge it lies against (the scale is across only).
            transform: transformOf({ sx: motion ? sx * 0.2 : sx, sy }),
          },
        ],
        options,
      );
      last = side.progress ?? last;
    }
    if (plate) {
      const from = Number(view.getComputedStyle(plate.outer).opacity);
      const to = layerAt(plate.layer, 1).opacity;
      if (Number.isFinite(from) && Math.abs(from - to) > 0.001) {
        plate.progress?.cancel();
        plate.progress = animate(
          plate.outer,
          [{ opacity: from }, { opacity: to }],
          options,
        );
      }
    }
    return last;
  }

  /** The veil comes up over everything in `ms` (the overlay's abort, failure). */
  function cover(colour, ms) {
    plainVeil(colour === 'white' ? WHITE : BLACK);
    return animate(veil, [{ opacity: 0 }, { opacity: 1 }], {
      duration: Math.max(1, ms),
      easing: 'linear',
      fill: 'forwards',
    });
  }

  function destroy() {
    disposed = true;
    resize?.disconnect();
    for (const animation of [...animations]) animation.cancel();
    animations.clear();
  }

  return {
    frame,
    veil,
    ready,
    underReady,
    underDecoded,
    crossUnder,
    showUnder,
    get underShown() {
      return underShown;
    },
    plateReady: plate ? decoded(plate.img) : Promise.resolve(false),
    letteringReady: lettering,
    layers,
    /** The side lights: { side, outer }. */
    sides,
    progress,
    showLogo,
    breathe,
    restBreath,
    glint: glintOnce,
    get lettering() {
      return letteringSource;
    },
    finale,
    reveal,
    fadeOut,
    cover,
    retire,
    destroy,
    /** The letters' lights: { letter, band, lights: [{ element, id }] }. */
    voices,
    /** Whether the song's light follows the song now. */
    get songLive() {
      return songLive;
    },
    /** Off for good (the song's data does not fit the song that plays). */
    songOff() {
      songOff = true;
      restSong();
    },
    warmSong,
  };
}
