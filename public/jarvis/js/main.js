// JARVIS orb core: boot, the frame loop, following #orb-slot, the pointer,
// the size-driven level of detail, and window.jarvis.
//
// The core owns only the orb. It uses #scene (the canvas), #orb-slot (where
// the orb stands: its centre is the slot's centre, its footprint fits inside
// the slot) and #poster (shown when the orb cannot run). Any other element
// may be present or missing. The conversation, the keyboard and the rest of
// the interface belong to whoever hosts the core (public/shell/ here, the
// Mixantir host there) and reach the orb through window.jarvis.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";
import { readParams } from "./params.js";
import { loadBake } from "./bake.js";
import { loadFlight } from "./flight.js";
import { buildGeometry, layoutIntro } from "./grains.js";
import { createScene, glBackendName, CAM_Z } from "./scene.js";
import { introCurves, INTRO_END, UI_FADE_END } from "./intro.js";
import { OrbStates } from "./states.js";
import { MAX_RIPPLES } from "./shaders.js";
import { KNOT_SCALE, T_IGNITE, T_END } from "./shaders.js";
import { loadMech } from "./mech.js";
import { loadGimbal, sampleQuat, sampleTrack } from "./gimbal.js";
import { loadAtmos, attachAtmos, trailUniform, TRAIL_S } from "./atmos.js";
import { readLens, lensUniform } from "./lens.js";
import { loadHud, createHud, updateHud, parseHudTime } from "./hud.js";

const params = readParams();
const HUD_TIME = parseHudTime(params.hudtime); // p2: ?hudtime=HH:MM:SS pins the instruments' clock
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = (id) => document.getElementById(id);

const TIER_FRACTION = { high: 1, mid: 0.5, low: 0.25 };
const FOOTPRINT = 1.75;             // orb extent in shell radii (outer ring 1.68; ignition overshoot is capped to it)
const FOOTPRINT_MARGIN = 8;         // px kept clear of the slot's edges (a large slot)
const MARGIN_SHARE = 0.04;          // a small slot keeps this share of its side instead
const REDUCED_FADE_S = 0.6;
const MOODS = ["idle", "listening", "thinking", "speaking"];

const orb = new OrbStates({ calm: reducedMotion });

// ---------------------------------------------------------------------------
// Level of detail: everything the orb's size on screen changes, as continuous
// functions of the shell's radius in CSS px, so a shrink reads as one orb.
// At and above DETAIL_FULL_PX the values are exactly the large orb's (tuned
// at 240 px). Below DETAIL_SMALL_PX they are the small orb's. Between the two
// every value is blended in log space by a smoothstep of log(radius).
// ---------------------------------------------------------------------------
const DETAIL_FULL_PX = 110;
const DETAIL_SMALL_PX = 34;
const GRAIN_PX = 2.1;               // orb grain edge in CSS px at the focal plane (large orb)
const BLOOM_RADIUS = 0.45;          // UnrealBloomPass radius of the large orb (scene.js)
const BLOOM_THRESHOLD = 0.1;

/** The large orb's values (unchanged from the approved page). */
function largeDetail(r) {
  const grain = GRAIN_PX * clamp(Math.sqrt(r / 240), 0.78, 1.12);
  return {
    fraction: 1,
    bright: clamp(Math.pow(r / 240, 1.15), 0.3, 1.15),
    grain,
    spread: grain,
    halo: 1,
    glow: 1,
    bloomGain: 1,
    bloomRadius: BLOOM_RADIUS,
    bloomThreshold: BLOOM_THRESHOLD,
    flareGain: 1,
  };
}

/**
 * The small orb's values. Fewer, finer grains: the share drawn keeps the
 * rings' arcs closed (about two grains per device px of ring at scale 2)
 * while the shell stays a fine speckle, and brightness keeps the large orb's
 * light per area of screen, so it is the same orb, never a white blob. The
 * triad spread never drops under one device px, so the red, green and blue
 * fringes stay distinct. The bloom stays tight and close.
 */
function smallDetail(r, dpr) {
  const fraction = clamp(0.13 * Math.pow(r / 25, 1.25), 0.06, 1);
  // two device px a grain, so the three grains of a pixel overlap and add to white
  const grain = clamp((SMALL_GRAIN_DEV / dpr) * Math.pow(r / 25, 0.3), 0.5, GRAIN_PX);
  // light per area of screen of the large orb at 240 px (fraction * bright *
  // grain area / r^2), with the grain area the shader really draws: whole
  // device px, sub-pixel grains at reduced energy
  const ref = (GRAIN_PX * GRAIN_PX) / (240 * 240);
  const area = drawnArea(grain, dpr);
  const bright = clamp((SMALL_SURFACE * ref * r * r) / (fraction * area), 0.05, 1.6);
  return {
    fraction,
    bright,
    grain,
    // a fine fringe: about half a device px each side at rest
    spread: grain * SMALL_SPREAD,
    halo: SMALL_HALO,
    glow: SMALL_GLOW,
    bloomGain: 0.55,
    bloomRadius: 0.12,
    bloomThreshold: 0.16,
    flareGain: 0.35,
  };
}

/** A grain's drawn area in CSS px^2, as the vertex shader sizes it (whole device px). */
function drawnArea(grain, dpr) {
  const dev = grain * dpr;
  const side = Math.max(1, Math.floor(dev + 0.5));
  const energy = dev < 1 ? dev * dev : 1;
  return (side * side * energy) / (dpr * dpr);
}
/** The small orb's grain edge in device px: shell, core and inner shell round to 2, rings to 1. */
const SMALL_GRAIN_DEV = 1.9;
/** The small orb's triad spread unit, as a share of its grain edge (the large orb's is 1). */
const SMALL_SPREAD = 0.52;
/** The halo dust's light and triad spread on the small orb: sparse dust reads as noise at a few dozen px. */
const SMALL_HALO = 0.5;
/** The voice's and the ripples' glow on the small orb: loud must not fill the disc white. */
const SMALL_GLOW = 0.55;

/** The small orb's light per area of screen, relative to the large orb's. */
const SMALL_SURFACE = 1.15;

const _detail = { fraction: 1, bright: 1, grain: GRAIN_PX, spread: GRAIN_PX, halo: 1, glow: 1, bloomGain: 1, bloomRadius: BLOOM_RADIUS, bloomThreshold: BLOOM_THRESHOLD, flareGain: 1 };
/**
 * @param {number} r shell radius, CSS px
 * @param {number} dpr device scale
 */
function orbDetail(r, dpr) {
  const big = largeDetail(r);
  if (r >= DETAIL_FULL_PX) return Object.assign(_detail, big);
  const small = smallDetail(r, dpr);
  const x = clamp(Math.log(r / DETAIL_SMALL_PX) / Math.log(DETAIL_FULL_PX / DETAIL_SMALL_PX), 0, 1);
  const k = x * x * (3 - 2 * x);
  for (const key of Object.keys(big)) {
    const a = small[key], b = big[key];
    _detail[key] = a > 0 && b > 0 ? Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * k) : a + (b - a) * k;
  }
  return _detail;
}

// ---------------------------------------------------------------------------
// Timeline state
// ---------------------------------------------------------------------------
/** mode: "boot" | "intro" (playing) | "frozen" (seeked) | "live" */
const clock = {
  mode: "boot",
  t: 0,            // intro time
  orbTime: 0,      // drives all idle motion; equals t during the intro
  real: 0,         // seconds since boot, for ripples and scans
  fadeStart: -1,   // reduced-motion fade-in start (real seconds)
};
let view = null;   // the WebGL view, once ready
let tierName = "high";
let fpsEMA = 60;
let lastFrame = performance.now();
let rafId = 0;
let framesDrawn = 0;
/** A call made before the first frame: "hold" | "skip" | "play" | null. */
let pending = null;
/** Where the orb stands now, CSS px: the slot's centre and its smaller side. */
const slotNow = { x: 0, y: 0, size: 0 };
let radiusNow = 0;

let resolveReady;
let readyState = null; // { ok, reason } once settled
const ready = new Promise((resolve) => { resolveReady = resolve; });
function settle(ok, reason) {
  if (readyState) return;
  readyState = { ok, reason };
  resolveReady(readyState);
}

// ---------------------------------------------------------------------------
// WebGL view
// ---------------------------------------------------------------------------
/** WebGL2 present? Checked on a throwaway canvas so three.js never logs a failure. */
function hasWebGL2() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<{ view: object|null, reason: string }>} */
async function startView() {
  const canvas = $("scene");
  if (!(canvas instanceof HTMLCanvasElement)) return { view: null, reason: "no-canvas" };
  if (!hasWebGL2()) return { view: null, reason: "no-webgl2" };
  let bake;
  try {
    bake = await loadBake();
  } catch (err) {
    console.warn(`JARVIS: orb bake unavailable (${err.message}); showing the poster.`);
    return { view: null, reason: "bake" };
  }
  // The Blender-simulated flight is optional: any failure falls back to the math flight.
  // The optional files load together, each with its own limit, so one stalled file
  // costs its own limit only, never the sum: a file that misses it turns its system off.
  // patmos: the atmosphere and the lens; p2: the instruments; p1: the mechanics
  const [flight, atmos, hudData, mech] = await Promise.all([
    loadFlight(bake.pixelCount).catch(() => null),
    params.atmos ? loadAtmos(bake).catch((err) => ({ failed: String(err && err.message) })) : null,
    params.hud ? loadHud(bake).catch((err) => ({ failed: String(err && err.message) })) : null,
    params.mech ? loadMech(bake) : { ok: false, reason: "off (?mech=0)" },
  ]);
  const lensRead = readLens(bake.manifest && bake.manifest.lens);
  const geometry = buildGeometry(bake);
  let s;
  try {
    s = createScene(canvas, geometry, { toneMapper: params.toneMapper, flight });
  } catch {
    return { view: null, reason: "no-webgl2" };
  }
  const u = s.uniforms;
  u.uCubeHalf.value = bake.cubeHalf;
  // the mechanics are optional: without them (or with ?mech=0) the orb is as before
  if (mech.ok) u.uMech.value = mech.texture;
  const gimbal = params.gimbal ? loadGimbal(bake) : { ok: false, reason: "off (?gimbal=0)" };
  bake.rings.forEach((r, k) => {
    u.uRingAxisA.value[k].fromArray(r.normalA);
    u.uRingAxisB.value[k].fromArray(r.normalB);
  });

  // patmos: switch the shader to the atmosphere and the lens before its first compile
  const extras = { atmos: null, atmosReason: atmos ? atmos.failed || "ok" : "off", lens: null, lensReason: params.lens ? lensRead.reason : "off" };
  if (atmos && !atmos.failed) {
    attachAtmos(s, geometry, atmos, reducedMotion ? 1 / 3 : 1);
    extras.atmos = atmos;
  }
  if (params.lens && lensRead.lens) {
    s.material.defines.LENS = 1;
    s.uniforms.uLens = { value: new THREE.Vector3() };
    s.material.needsUpdate = true;
    extras.lens = lensRead.lens;
  }
  if (atmos === null && !bake.manifest.atmos) extras.atmosReason = "no-section";
  extras.hud = hudData && !hudData.failed ? createHud(s, hudData) : null; // p2
  extras.hudReason = hudData ? hudData.failed || "ok" : "off";

  const v = {
    s, bake, geometry, canvas, extras,
    backend: glBackendName(s.gl),
    active: bake.pixelCount,   // the tier's count (the intro always draws all of it)
    drawn: bake.pixelCount,    // pixels drawn now (the level of detail, capped by the tier)
    layout: null,
    layoutKey: "",
    flight,
    sim: false,
    flareTex: null,
    lean: new THREE.Quaternion(),
    leanTarget: new THREE.Quaternion(),
    pointer: { x: -1, y: -1, inside: false, lastRippleAt: 0, lastX: 0, lastY: 0 },
    orbC: new THREE.Vector3(),
    orbS: 1,
    rot: new THREE.Matrix4(),
    rotInv: new THREE.Matrix3(),
    mech,
    gimbal,
  };

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    cancelAnimationFrame(rafId);
    rafId = 0;
    view = null;
    settle(false, "context-lost");
    showPoster();
  });
  return { view: v, reason: "ok" };
}

/** The Blender lens flare is optional; a missing file is skipped silently. */
function loadFlare(v) {
  new THREE.TextureLoader().load(
    "/jarvis/assets/flare.png",
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      v.s.flare.material.uniforms.tFlare.value = tex;
      v.flareTex = tex;
    },
    undefined,
    () => { v.flareTex = null; },
  );
}

function showPoster() {
  const canvas = $("scene");
  if (canvas) canvas.hidden = true;
  const poster = $("poster");
  if (!poster) return;
  poster.src = "/jarvis/assets/poster.png";
  poster.alt = "";
  poster.hidden = false;
}

function setTier(v, name) {
  tierName = name;
  v.active = Math.max(3, Math.floor(v.bake.pixelCount * TIER_FRACTION[name]));
  setDrawn(v, v.active);
  v.layoutKey = ""; // force a fresh grid
}

/** Draw the first `pixels` records (any prefix is a uniform subsample of every layer). */
function setDrawn(v, pixels) {
  const n = Math.max(1, Math.min(v.active, Math.round(pixels)));
  if (n === v.drawn && v.geometry.drawRange.count === n * 3) return;
  v.drawn = n;
  v.geometry.setDrawRange(0, n * 3);
}

/** Viewport and DPR, with DPR capped at 2. */
function viewportSize() {
  return { W: Math.max(1, innerWidth), H: Math.max(1, innerHeight), dpr: Math.min(2, devicePixelRatio || 1) };
}

function applySize(v) {
  const { W, H, dpr } = viewportSize();
  const cur = v.s.size;
  if (cur.W !== W || cur.H !== H || cur.dpr !== dpr) v.s.setSize(W, H, dpr);
}

/** The slot's box in CSS px; the whole viewport when there is no slot or it has no size. */
function slotRect(W, H) {
  const el = $("orb-slot");
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  return { left: 0, top: 0, width: W, height: H };
}

/**
 * Place the orb in #orb-slot: its centre is the slot's centre, and its
 * footprint, 1.75 shell radii (outer ring 1.68), fits inside min(width,
 * height) / 2 less a margin (8 px, or 4% of the side for a small slot).
 * Perspective is accounted for: a sphere of radius R at distance D covers
 * R / sqrt(1 - (R/D)^2) on the focal plane.
 */
function trackSlot(v) {
  const { W, H } = v.s.size;
  const wpp = v.s.worldPerPx();
  const r = slotRect(W, H);
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const side = Math.min(r.width, r.height);
  const margin = Math.min(FOOTPRINT_MARGIN, side * MARGIN_SHARE);
  const allowedPx = Math.max(4, side / 2 - margin);
  const a = allowedPx * wpp;
  const R = a / Math.sqrt(1 + (a / CAM_Z) ** 2);
  v.orbC.set((cx - W / 2) * wpp, (H / 2 - cy) * wpp, 0);
  v.orbS = Math.max(0.01, R / FOOTPRINT);
  slotNow.x = cx;
  slotNow.y = cy;
  slotNow.size = side;
  radiusNow = v.orbS / wpp;
}

/**
 * Simulated flight on landscape, roomy viewports at mid/high tier when its files
 * loaded; the math flight otherwise. ?flight=sim|math forces either.
 */
function wantSimFlight(v) {
  if (!v.flight) return false;
  if (params.flight === "math") return false;
  if (params.flight === "sim") return true;
  if (tierName === "low") return false;
  const { W, H } = v.s.size;
  const aspect = W / H;
  return aspect >= 1.25 && aspect <= 2.5 && Math.min(W, H) >= 600;
}

/** Recompute the opening field when the viewport, tier or orb centre changes. */
function ensureLayout(v) {
  const { W, H } = v.s.size;
  const sim = wantSimFlight(v);
  const key = `${W}x${H}@${v.s.size.dpr}:${v.active}:${v.orbC.x.toFixed(3)},${v.orbC.y.toFixed(3)}:${sim}`;
  if (key === v.layoutKey) return;
  v.layoutKey = key;
  v.sim = sim;
  v.layout = layoutIntro(v.bake, v.geometry, {
    active: v.active, W, H, dpr: v.s.size.dpr, wpp: v.s.worldPerPx(), cx: v.orbC.x, cy: v.orbC.y,
    random: params.randomAssign, sim: sim ? v.flight : null,
  });
  // Arrival times, sorted, so the proto-orb can dim its grains as it fills.
  const fl = v.geometry.attributes.aFlight.array;
  v.arrivals = new Float32Array(v.active);
  for (let i = 0; i < v.active; i++) v.arrivals[i] = fl[i * 12];
  v.arrivals.sort();
  const u = v.s.uniforms;
  u.uSim.value = sim ? 1 : 0;
  u.uProtoR.value = v.flight ? v.flight.protoRadius : 0.6;
  u.uGridGrain.value = v.layout.grain;
  u.uStripe.value = v.layout.stripe;
  v.s.finalPass.uniforms.uPitch.value = v.layout.pitch * v.s.size.dpr;
}

// Orientation as a function of orb time (deterministic; the intro uses it too).
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _m4 = new THREE.Matrix4();
function orbRotation(ot, out) {
  _e.set(0.38 + 0.05 * Math.sin(ot * 0.21), ot * 0.2, 0.08 * Math.sin(ot * 0.13), "XYZ");
  _q.setFromEuler(_e);
  return out.makeRotationFromQuaternion(_q);
}

// ---------------------------------------------------------------------------
// Pointer: lean toward the cursor, ripple under it
// ---------------------------------------------------------------------------
function onPointerMove(e) {
  if (!view) return;
  const p = view.pointer;
  p.x = e.clientX; p.y = e.clientY; p.inside = true;
  const hit = pointerOnShell(view, p.x, p.y);
  if (!hit) return;
  const now = performance.now();
  const moved = Math.hypot(p.x - p.lastX, p.y - p.lastY);
  // a small orb gets its ripples for smaller moves
  const minMove = clamp(radiusNow / 24, 2, 10);
  if (moved > minMove && now - p.lastRippleAt > 70) {
    p.lastRippleAt = now; p.lastX = p.x; p.lastY = p.y;
    orb.ripple(hit, Math.min(1, 0.35 + moved / (minMove * 8)), clock.real);
  }
}

/** Ray from the camera through a screen point, against the shell sphere; local direction or null. */
const _ray = new THREE.Ray();
const _sph = new THREE.Sphere();
const _hit = new THREE.Vector3();
function pointerOnShell(v, x, y) {
  const { W, H } = v.s.size;
  const wpp = v.s.worldPerPx();
  const target = new THREE.Vector3((x - W / 2) * wpp, (H / 2 - y) * wpp, 0);
  _ray.origin.set(0, 0, CAM_Z);
  _ray.direction.copy(target).sub(_ray.origin).normalize();
  _sph.set(v.orbC, v.orbS * 1.02);
  if (!_ray.intersectSphere(_sph, _hit)) return null;
  _hit.sub(v.orbC).divideScalar(v.orbS).applyMatrix3(v.rotInv).normalize();
  return [_hit.x, _hit.y, _hit.z];
}

/** What a typed key does: the listening nudge and a ripple at the front pole. */
function keystroke() {
  orb.keystroke();
  if (!view) return;
  // the front pole, in orb space: the inverse rotation of the view axis
  const front = new THREE.Vector3(0, 0, 1).applyMatrix3(view.rotInv).normalize();
  orb.ripple([front.x, front.y, front.z], 0.55, clock.real);
  orb.pulse(0.25);
}

addEventListener("pointermove", onPointerMove, { passive: true });
document.addEventListener("pointerleave", () => { if (view) view.pointer.inside = false; });

// ---------------------------------------------------------------------------
// Intro control
// ---------------------------------------------------------------------------
function playIntro() {
  resetMechClocks();
  if (reducedMotion) {
    enterLive(true);
    return;
  }
  clock.mode = "intro";
  clock.t = 0;
  clock.orbTime = 0;
  orb.forced = params.state;
}

function enterLive(fade) {
  clock.mode = "live";
  clock.t = UI_FADE_END;
  if (clock.orbTime < INTRO_END) clock.orbTime = INTRO_END;
  clock.fadeStart = fade ? clock.real : -1;
}

function seek(seconds) {
  const t = Number(seconds);
  if (!Number.isFinite(t) || !view) return;
  resetMechClocks();
  clock.mode = "frozen";
  clock.t = clamp(t, 0, UI_FADE_END);
  clock.orbTime = Math.min(clock.t, INTRO_END);
}

function play() {
  if (!view) return;
  if (clock.mode === "frozen" && clock.t < UI_FADE_END) { clock.mode = "intro"; return; }
  playIntro();
}

/** End the entrance into the live orb at once. */
function skipNow() {
  if (!view || clock.mode === "live") return;
  enterLive(false);
}

// ---------------------------------------------------------------------------
// Mechanics: which clip each panel plays, at which parameter, with what weight
// ---------------------------------------------------------------------------
const MECH_PISTON = 0.14;        // a panel's travel along its normal at a full band
const MECH_FORMED = 0.9;         // the tumblers start once the morph to the cube is this far
const mechClock = { thinking: false, formed: false, t: 0 };
// v4: the box opens when the answer comes; the systems check at rest
const UNFOLD_RISE_S = 0.26;      // the box clicks open (ease out) ...
const UNFOLD_FALL_S = 0.5;       // ... and closes again (ease in-out), whatever the morph does
const UNFOLD_CLOSE_S = 0.25;     // closes this fast when thinking resumes
const CHECK_MIN_S = 22;          // a systems check every 22 to 30 s of rest
const CHECK_SPAN_S = 8;
const CHECK_AFTER_LIVE_S = 8;    // never in the first seconds after the arrival
const CHECK_MIN_RADIUS = 24;     // px: smaller, a wave of panels is not seen (the instruments' floor)
const CHECK_TYPED_S = 4;
const mechV4 = { unfold: 0, dir: 0, popT: -1, wasThinking: false, thinkEndAt: -1, live: 0, rest: 0, next: 0, checkAt: -1, checks: 0, errAt: 0, seenErrAt: 0, seed: 0x5eed1 };
/** An answer follows thinking within this long (ms): only then does the box pop. */
const POP_AFTER_THINK_MS = 400;
/** A new error restarts the error clips only once a running one is past this share. */
const ERROR_RESTART_SHARE = 0.5;
/** A replayed arrival starts clean: no check, no pop, no error clip, no rest counted. */
function resetMechClocks() {
  mechV4.checkAt = -1; mechV4.rest = 0; mechV4.live = 0;
  mechV4.unfold = 0; mechV4.dir = 0; mechV4.popT = -1; mechV4.thinkEndAt = -1;
  mechV4.errAt = 0; mechV4.seenErrAt = orb.errorAt;
}
/** The pop's peak by the shell's radius: a full opening on a big orb, a smaller flick on a small one. */
function unfoldPeak(r) {
  if (params.pop !== null) return params.pop;
  return 0.55 + 0.45 * clamp((r - 45) / (110 - 45), 0, 1);
}
/** Seconds of rest before the next check (?check=<s> sets it, for probes). */
function checkInterval() {
  return params.check !== null ? params.check : CHECK_MIN_S + CHECK_SPAN_S * checkRandom();
}
/** A seeded 0..1 number for the checks' spacing (Math.random stays the orb's own). */
function checkRandom() {
  let t = (mechV4.seed = (mechV4.seed + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** @param {object} v the view @param {number} dt seconds */
function driveMech(v, dt) {
  const u = v.s.uniforms;
  const m = v.mech;
  if (!m || !m.ok) return; // every mechanics uniform stays at its off value
  const c = m.clips;
  const hold = params.clip;
  const st = orb.v;
  u.uMechOn.value = 1;
  u.uMechPiston.value = MECH_PISTON;

  // listening: the aperture, its amount per panel in the shader (half under reduced motion)
  const ap = c.aperture;
  u.uMechAper.value.set(ap ? ap.row : 0, ap ? ap.keys : 0, ap ? (reducedMotion ? 0.5 : 1) : 0);
  u.uMechAperHold.value = ap && hold && hold.name === "aperture" ? hold.u : -1;

  // the error clips' clock: a new error restarts them only when none is running or the
  // running one is past its half (a second error must not snap them back)
  if (orb.errorAt !== mechV4.seenErrAt) {
    mechV4.seenErrAt = orb.errorAt;
    const errS = Math.max(c.jolt ? c.jolt.seconds : 0, v.gimbal && v.gimbal.ok && v.gimbal.clips.wobble ? v.gimbal.clips.wobble.seconds : 0) || 0.9;
    const running = mechV4.errAt > 0 ? (performance.now() - mechV4.errAt) / 1000 / errS : 1;
    if (running >= ERROR_RESTART_SHARE) mechV4.errAt = orb.errorAt;
  }
  // one whole-shell rigid clip: a held deploy / jolt, else the jolt on the error's clock
  let rigid = null;
  let ru = 0;
  if (hold && (hold.name === "jolt" || hold.name === "deploy" || hold.name === "idle") && c[hold.name]) {
    rigid = c[hold.name];
    ru = hold.u;
  } else if (c.jolt && !reducedMotion && mechV4.errAt > 0 && clock.mode === "live") {
    const e = (performance.now() - mechV4.errAt) / 1000 / c.jolt.seconds;
    if (e >= 0 && e <= 1) { rigid = c.jolt; ru = e; }
  }
  // the systems check: at rest only, every 22 to 30 s of rest, one play
  const ck = c.idle;
  mechV4.live = clock.mode === "live" ? mechV4.live + dt : 0;
  if (ck && !rigid && !reducedMotion && !hold) {
    const now = performance.now();
    const atRest = clock.mode === "live" && orb.name === "idle" && orb.level === null && mechV4.unfold === 0
      && st.listen < 0.01 && st.think < 0.01 && st.speak < 0.01 && st.morph < 0.01
      && now - (orb.typingUntil - 1400) > CHECK_TYPED_S * 1000
      && radiusNow >= CHECK_MIN_RADIUS && mechV4.live >= CHECK_AFTER_LIVE_S;
    // a check plays only at rest: anything else cancels it and restarts the count of rest
    if (!atRest) { mechV4.checkAt = -1; mechV4.rest = 0; }
    if (mechV4.checkAt >= 0) {
      const e = (now - mechV4.checkAt) / 1000 / ck.seconds;
      if (e <= 1) { rigid = ck; ru = Math.max(0, e); } else mechV4.checkAt = -1;
    }
    if (!mechV4.next) mechV4.next = checkInterval();
    if (atRest && mechV4.checkAt < 0) {
      mechV4.rest += dt;
      if (mechV4.rest >= mechV4.next) {
        mechV4.checkAt = now;
        mechV4.rest = 0;
        mechV4.next = checkInterval();
        mechV4.checks += 1;
        rigid = ck;
        ru = 0;
      }
    }
  }
  if (rigid) u.uMechRigid.value.set(rigid.row, rigid.keys, ru, 1);
  else u.uMechRigid.value.set(0, 0, 0, 0);

  // thinking: the tumblers lockX, lockY, lockZ in a loop on a clock of their own,
  // which starts once the cube has formed; the angles follow the thinking weight
  const weight = st.think * st.morph;
  if (orb.name === "thinking") {
    if (!mechClock.thinking && weight < 0.05) { mechClock.t = 0; mechClock.formed = false; }
    mechClock.thinking = true;
    if (st.morph > MECH_FORMED) mechClock.formed = true;
    if (mechClock.formed) mechClock.t += dt * (reducedMotion ? 0.5 : 1);
  } else {
    mechClock.thinking = false;
  }
  // the answer: the box opens as the state leaves thinking with the cube standing,
  // holds open while the morph runs back, and closes if thinking resumes
  const uf = c.unfold;
  const thinkingNow = orb.name === "thinking";
  if (uf && !reducedMotion) {
    // a pop at the start of the way back: up to its peak, then closed again before
    // the morph's slow tail; going back to thinking closes it
    // "the answer is here": only thinking that ends into speaking (soon after) pops it;
    // an error, a hold or a stop that ends thinking does not
    const nowMs = performance.now();
    if (mechV4.wasThinking && !thinkingNow) mechV4.thinkEndAt = nowMs;
    if (orb.name === "speaking" && mechV4.thinkEndAt >= 0 && nowMs - mechV4.thinkEndAt <= POP_AFTER_THINK_MS && st.morph > 0.5) {
      // from where the box is (still closing from an earlier pop: no jump back to 0)
      const peak = unfoldPeak(radiusNow);
      const from = Math.min(0.999, mechV4.unfold / Math.max(peak, 1e-3));
      mechV4.popT = UNFOLD_RISE_S * (1 - Math.cbrt(1 - from));
      mechV4.dir = 1;
      mechV4.thinkEndAt = -1;
    }
    if (thinkingNow && mechV4.unfold > 0) { mechV4.dir = -1; mechV4.popT = -1; }
    if (mechV4.dir > 0 && mechV4.popT >= 0) {
      mechV4.popT += dt;
      const peak = unfoldPeak(radiusNow);
      const t = mechV4.popT;
      if (t < UNFOLD_RISE_S) mechV4.unfold = peak * (1 - Math.pow(1 - t / UNFOLD_RISE_S, 3));
      else if (t < UNFOLD_RISE_S + UNFOLD_FALL_S) mechV4.unfold = peak * (1 - smooth01((t - UNFOLD_RISE_S) / UNFOLD_FALL_S));
      else { mechV4.unfold = 0; mechV4.dir = 0; mechV4.popT = -1; }
    } else if (mechV4.dir < 0) {
      mechV4.unfold = Math.max(0, mechV4.unfold - dt / UNFOLD_CLOSE_S);
      if (mechV4.unfold === 0) mechV4.dir = 0;
    }
  }
  mechV4.wasThinking = thinkingNow;
  const unfoldU = uf && hold && hold.name === "unfold" ? hold.u : mechV4.unfold;
  if (uf && unfoldU > 0) u.uMechUnfold.value.set(uf.row, uf.keys, unfoldU, 1);
  else u.uMechUnfold.value.set(0, 0, 0, 0);
  const locks = ["lockX", "lockY", "lockZ"].filter((n) => c[n]);
  let spin = null;
  let su = 0;
  if (hold && locks.includes(hold.name)) {
    spin = c[hold.name];
    su = hold.u;
  } else if (locks.length) {
    const total = locks.reduce((sum, n) => sum + c[n].seconds, 0);
    let tt = mechClock.t % total;
    for (const n of locks) {
      if (tt <= c[n].seconds) { spin = c[n]; su = tt / c[n].seconds; break; }
      tt -= c[n].seconds;
    }
  }
  // the tumblers fold away as the box opens, so the two read as one move
  const spinW = weight * (1 - unfoldU);
  if (spin && spinW > 0.0005) {
    u.uMechSpin.value.set(spin.row, spin.keys, su, spinW);
    u.uMechSpinAxis.value.fromArray(spin.axis);
  } else {
    u.uMechSpin.value.set(0, 0, 0, 0);
  }

  // the arrival: the shell's panels deploy from the knot (only when the clip starts
  // exactly at the knot and ends within the arrival)
  const dp = c.deploy;
  const deployOk = dp && !reducedMotion && dp.knotScale !== null && Math.abs(dp.knotScale - KNOT_SCALE) < 1e-4
    && dp.seconds <= T_END - T_IGNITE + 1e-6;
  if (deployOk) u.uMechDeploy.value.set(dp.row, dp.keys, dp.seconds, 1);
  else u.uMechDeploy.value.set(0, 0, 1, 0);
}

// ---------------------------------------------------------------------------
// Gimbal: per ring a rotation (gyro, wobble, then the lock toward the viewer)
// and a radius factor, as uniforms for the ring branch
// ---------------------------------------------------------------------------
const gimbalState = { gyroT: 0, sides: [0, 0, 0], locked: false, view: [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()] };
const _gC = new THREE.Quaternion(), _gM = new THREE.Vector3();
const _gq = [0, 0, 0, 1], _gw = [0, 0, 0, 1];
const _gQ = new THREE.Quaternion(), _gW = new THREE.Quaternion(), _gL = new THREE.Quaternion();
const _gR = new THREE.Quaternion(), _gRi = new THREE.Quaternion(), _gN = new THREE.Vector3();
const _gT = new THREE.Vector3(), _gM4 = new THREE.Matrix4(), _gI = new THREE.Quaternion();

/**
 * @param {object} v the view @param {number} dt seconds
 * @param {THREE.Matrix3} rot3 the orb's rotation this frame (uRot)
 */
function driveGimbal(v, dt, rot3) {
  const g = v.gimbal;
  if (!g || !g.ok) return; // uGimbalOn stays 0: v3's rings
  const u = v.s.uniforms;
  const c = g.clips;
  const st = orb.v;
  u.uGimbalOn.value = 1;
  // the gyro runs on its own clock while there is thinking weight (a third under reduced motion)
  if (st.think > 0.001) gimbalState.gyroT += dt * (reducedMotion ? 1 / 3 : 1);
  else gimbalState.gyroT = 0;
  const err = c.wobble && !reducedMotion && mechV4.errAt > 0 && clock.mode === "live"
    ? (performance.now() - mechV4.errAt) / 1000 / c.wobble.seconds : -1;
  // the lock picks each ring's side once as it begins and keeps it until released
  const w = st.listen;
  if (w > 0.001 && !gimbalState.locked) gimbalState.locked = true;
  else if (w <= 0.001) { gimbalState.locked = false; gimbalState.sides = [0, 0, 0]; }
  _gM4.setFromMatrix3(rot3);
  _gR.setFromRotationMatrix(_gM4);
  _gRi.copy(_gR).invert();
  for (let k = 0; k < 3; k++) {
    _gQ.identity();
    if (c.gyro && st.think > 0.001) {
      sampleQuat(c.gyro.quat[k], (gimbalState.gyroT / c.gyro.seconds) % 1, _gq);
      _gW.set(_gq[0], _gq[1], _gq[2], _gq[3]);
      _gQ.slerp(_gW, Math.min(1, st.think));
    }
    if (err >= 0 && err <= 1) {
      sampleQuat(c.wobble.quat[k], err, _gw);
      _gW.set(_gw[0], _gw[1], _gw[2], _gw[3]);
      _gQ.premultiply(_gW);
    }
    let scale = 1;
    if (c.lock && w > 0.001) {
      const amount = sampleTrack(c.lock.amount[k], w);
      scale = sampleTrack(c.lock.scale[k], w);
      // the ring's present normal in view space, after gyro and wobble
      _gN.fromArray(v.bake.rings[k].normalA).applyQuaternion(_gQ).applyQuaternion(_gR);
      _gN.normalize();
      _gT.set(0, 0, gimbalState.sides[k] || (_gN.z >= 0 ? 1 : -1));
      const lv = gimbalState.view[k];
      if (!gimbalState.sides[k]) {
        // the side is picked once, the nearer one, as the lock begins
        gimbalState.sides[k] = _gT.z;
        lv.setFromUnitVectors(_gN, _gT);
      } else {
        // carried on from the last frame (parallel transport): a small correction
        // takes the ring's moved normal back to the axis, so it never flips or jumps
        _gM.copy(_gN).applyQuaternion(lv);
        _gC.setFromUnitVectors(_gM.normalize(), _gT);
        lv.premultiply(_gC);
      }
      _gL.copy(lv);                                            // in view space
      _gL.premultiply(_gRi).multiply(_gR);                     // back in the orb's frame
      _gI.identity().slerp(_gL, amount);
      _gQ.premultiply(_gI);
    }
    u.uGimbalQ.value[k].set(_gQ.x, _gQ.y, _gQ.z, _gQ.w);
    u.uGimbalS.value[k] = scale;
  }
}

/** info().gimbal: what is loaded, or why not. */
function gimbalInfo(v) {
  const g = v.gimbal;
  if (!g || !g.ok) return { on: false, clips: [], reason: g ? g.reason : "none" };
  const q = v.s.uniforms.uGimbalQ.value.map((x) => [x.x, x.y, x.z, x.w].map((n) => Math.round(n * 1e5) / 1e5));
  return { on: true, clips: Object.keys(g.clips), standIn: g.standIn, sides: gimbalState.sides.slice(), gyroT: Math.round(gimbalState.gyroT * 100) / 100, q };
}

/** info().mech: what is loaded and playing, or why not. */
function mechInfo(v) {
  const m = v.mech;
  if (!m || !m.ok) return { on: false, panels: 0, clips: [], reason: m ? m.reason : "none" };
  const dp = m.clips.deploy;
  return {
    on: true,
    panels: m.panels,
    clips: Object.keys(m.clips),
    standIn: m.standIn,
    deploy: Boolean(dp && dp.knotScale !== null && Math.abs(dp.knotScale - KNOT_SCALE) < 1e-4 && dp.seconds <= T_END - T_IGNITE + 1e-6),
    held: params.clip,
    thinkClock: Math.round(mechClock.t * 100) / 100,
    unfold: Math.round(mechV4.unfold * 1000) / 1000,
    checking: mechV4.checkAt >= 0,
    checks: mechV4.checks,
  };
}

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
const _rot = new THREE.Matrix4();
const _inner = new THREE.Matrix4();
const _m3 = new THREE.Matrix3();
const _leanEuler = new THREE.Euler();
const _innerEuler = new THREE.Euler();

/** A call made before the first frame takes effect here, before its uniforms. */
function firstFrame() {
  const p = pending;
  pending = null;
  if (p === "hold") seek(0);
  else if (p === "skip") skipNow();
  else if (p === "play") play();
}

function frame(now) {
  rafId = requestAnimationFrame(frame);
  const rawMs = now - lastFrame;
  const dt = Math.min(0.1, Math.max(0, rawMs / 1000));
  lastFrame = now;
  if (dt > 0) fpsEMA += (1 / dt - fpsEMA) * 0.08;
  clock.real += dt;

  const v = view;
  if (!v) return;
  if (framesDrawn === 0) firstFrame();
  probeFrame(now, rawMs);
  applyProbeDecision(v);

  // --- time
  if (clock.mode === "intro") {
    clock.t += dt;
    clock.orbTime = Math.min(clock.t, INTRO_END);
    if (clock.t >= INTRO_END) clock.orbTime = clock.t;
    if (clock.t >= UI_FADE_END) enterLive(false);
  } else if (clock.mode === "live") {
    clock.orbTime += dt * orb.rate;
  } else if (clock.mode === "frozen") {
    clock.orbTime = clock.t;
  }
  if (orb.wantsSelfPulse() && Math.random() < dt * 4.5) {
    orb.pulse(0.55 + Math.random() * 0.4);
    orb.lastPulseAt = -Infinity; // its own pulses do not count as outside ones
  }
  orb.update(dt);
  driveMech(v, dt);

  // --- layout
  applySize(v);
  trackSlot(v);
  const introOn = clock.t < INTRO_END;
  if (introOn) ensureLayout(v);

  // --- level of detail: the intro draws the tier's whole count; the live orb
  // draws what its size on screen calls for (capped by the tier)
  const { dpr } = v.s.size;
  const d = orbDetail(radiusNow, dpr);
  setDrawn(v, introOn ? v.active : v.bake.pixelCount * d.fraction);

  // --- orientation (lean only outside the intro so frozen frames are exact)
  orbRotation(clock.orbTime, _rot);
  if (!introOn && v.pointer.inside) {
    const { W, H } = v.s.size;
    const dx = (v.pointer.x - slotNow.x) / W;
    const dy = (v.pointer.y - slotNow.y) / H;
    _leanEuler.set(clamp(dy, -0.6, 0.6) * 0.32, clamp(dx, -0.6, 0.6) * 0.4, 0);
    v.leanTarget.setFromEuler(_leanEuler);
  } else {
    v.leanTarget.identity();
  }
  v.lean.slerp(v.leanTarget, 1 - Math.exp(-dt * 3));
  _m4.makeRotationFromQuaternion(v.lean);
  _rot.premultiply(_m4);
  v.rot.copy(_rot);
  _m3.setFromMatrix4(_rot);
  v.rotInv.copy(_m3).transpose();
  driveGimbal(v, dt, _m3);

  const ot = clock.orbTime;
  _inner.makeRotationFromEuler(_innerEuler.set(ot * 0.11, -ot * 0.62, 0));

  // --- uniforms
  const u = v.s.uniforms;
  const st = orb.v;
  u.uIntroOn.value = introOn ? 1 : 0;
  u.uT.value = Math.min(clock.t, INTRO_END);
  u.uOrbTime.value = ot;
  u.uClock.value = clock.real;
  u.uC.value.copy(v.orbC);
  u.uS.value = v.orbS;
  u.uRot.value.copy(_m3);
  u.uRotInner.value.setFromMatrix4(_inner);
  u.uRingAng.value.set(ot * 0.55 + 0.3, -ot * 0.38 + 1.7, ot * 0.27 + 4.1);
  u.uMorph.value = st.morph;
  u.uSpreadK.value = st.spread;
  u.uListen.value = st.listen;
  u.uSpeak.value = st.speak;
  u.uEnv.value = orb.env;
  u.uBands.value.set(orb.bands);
  u.uThink.value = st.think;
  u.uError.value = orb.error;
  for (let i = 0; i < MAX_RIPPLES; i++) {
    u.uRipple.value[i].fromArray(orb.ripples, i * 4);
    u.uRippleAmp.value[i] = orb.rippleAmp[i];
  }
  // Brightness, grain size and the triad spread follow the orb's size on screen.
  u.uBright.value = d.bright;
  u.uGrainPx.value = d.grain;
  u.uSpreadPx.value = d.spread;
  u.uHalo.value = d.halo;
  u.uGlow.value = d.glow;
  u.uProtoGain.value = protoGain(v, Math.min(clock.t, INTRO_END));
  u.uFade.value = clock.fadeStart >= 0 ? smooth01((clock.real - clock.fadeStart) / REDUCED_FADE_S) : 1;
  if (v.extras.lens) lensUniform(v.extras.lens, radiusNow, u.uLens.value); // patmos
  if (v.extras.atmos) trailUniform(v.extras.atmos, radiusNow, dpr, params.trail, u.uAtmosTrail.value); // patmos
  if (v.extras.hud) updateHud(v.extras.hud, { t: clock.t, real: clock.real, dt, radiusPx: radiusNow, dpr, grainPx: d.grain, spreadPx: d.spread, orbC: v.orbC, orbS: v.orbS, viewport: u.uViewport.value, states: orb, reduced: reducedMotion, fixedTime: HUD_TIME, fade: u.uFade.value }); // p2

  const fu = v.s.finalPass.uniforms;
  const bloom = v.s.bloom;
  bloom.radius = d.bloomRadius;
  bloom.threshold = d.bloomThreshold;
  if (introOn || clock.mode !== "live" || clock.t < UI_FADE_END) {
    const c = introCurves(clock.t, st.bloom);
    bloom.strength = c.bloom * d.bloomGain;
    u.uFlash.value = c.flash;
    fu.uFlash.value = c.flash;
    fu.uCA.value = c.ca;
    fu.toneMappingExposure.value = c.exposure;
    if (c.ring) {
      const { W, H } = v.s.size;
      const cx = slotNow.x * dpr;
      const cy = (H - slotNow.y) * dpr;
      const far = Math.hypot(Math.max(cx, W * dpr - cx), Math.max(cy, H * dpr - cy));
      fu.uRingC.value.set(cx, cy);
      fu.uRingR.value = radiusNow * dpr * 0.3 + far * easeOut(c.ring.t);
      fu.uRingW.value = 0.55 * (v.layout ? v.layout.pitch : 10) * dpr;
      fu.uRingI.value = c.ring.intensity;
    } else {
      fu.uRingI.value = 0;
    }
  } else {
    bloom.strength = st.bloom * d.bloomGain;
    u.uFlash.value = 0;
    fu.uFlash.value = 0;
    fu.uRingI.value = 0;
    fu.uCA.value = 0.0007 + 0.0025 * st.think;
    fu.toneMappingExposure.value = 1;
  }

  // lens flare: zero until ignition, a fast rise at the flash, nothing at rest,
  // with a small lift on loud speaking pulses
  if (v.flareTex) {
    const f = v.s.flare;
    f.position.copy(v.orbC);
    f.scale.setScalar(v.orbS);
    const ti = clock.t - 4.3;
    let flareI;
    if (clock.mode !== "live" && clock.t < INTRO_END) {
      flareI = ti < 0 ? 0 : Math.min(1, ti / 0.03) * Math.exp(-ti * 9);
    } else {
      flareI = 0; // nothing at rest: no streak through the idle orb
    }
    flareI += 0.12 * st.speak * Math.max(0, orb.env - 0.5) * d.flareGain;
    f.material.uniforms.uI.value = flareI * (u.uFade.value);
    f.visible = flareI > 0.001;
  }

  const t0 = performance.now();
  v.s.render();
  frameCost.push(performance.now() - t0);
  framesDrawn += 1;
  if (framesDrawn === 1) settle(true, "ok");
}

/** CPU time of the last frames' render calls (ms), for info(). */
const frameCost = {
  samples: new Float32Array(60),
  i: 0,
  push(ms) { this.samples[this.i++ % 60] = ms; },
  mean() {
    const n = Math.min(this.i, 60);
    if (!n) return 0;
    let s = 0;
    for (let k = 0; k < n; k++) s += this.samples[k];
    return s / n;
  },
};

/** Fewer, brighter grains while the proto-orb is sparse; dimmer as it fills. */
function protoGain(v, t) {
  const a = v.arrivals;
  if (!a || !a.length) return 1;
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] <= t) lo = mid + 1; else hi = mid; }
  const filled = lo / a.length;
  return Math.min(1.3, 1 / (0.3 + 1.8 * filled));
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth01 = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 2.2);

// ---------------------------------------------------------------------------
// Tier probe: start at high, watch real frames, decide once.
// Startup jank (shader compiles, texture uploads) is ignored: the first 0.5 s
// after the first rendered frame don't count, then the MEDIAN frame time over
// the next 1 s decides. A hidden tab or a gap over 250 ms restarts the window.
// The decision never lands mid-intro; it applies once the orb is live.
// ---------------------------------------------------------------------------
const PROBE_WARMUP_MS = 500;
const PROBE_WINDOW_MS = 1000;
const PROBE_GAP_MS = 250;
const probe = { active: false, firstAt: 0, windowStart: 0, samples: [], decided: null };

function startProbe() {
  probe.active = true;
  probe.firstAt = 0;
  probe.windowStart = 0;
  probe.samples = [];
  probe.decided = null;
}

/** @param {number} now rAF time @param {number} rawMs unclamped time since the last frame */
function probeFrame(now, rawMs) {
  if (!probe.active) return;
  if (!probe.firstAt) { probe.firstAt = now; return; }
  if (now - probe.firstAt < PROBE_WARMUP_MS) return;
  if (document.hidden || rawMs > PROBE_GAP_MS || !probe.windowStart) {
    probe.windowStart = now; // (re)start the measuring window
    probe.samples = [];
    return;
  }
  probe.samples.push(rawMs);
  if (now - probe.windowStart < PROBE_WINDOW_MS) return;
  const sorted = probe.samples.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  probe.decided = median > 40 ? "low" : median > 22 ? "mid" : "high";
  probe.median = median;
  probe.active = false;
}

/** Apply a decided tier only when the intro isn't playing. */
function applyProbeDecision(v) {
  if (!probe.decided) return;
  if (clock.mode !== "live") return;
  if (probe.decided !== tierName) setTier(v, probe.decided);
  probe.decided = null;
}

// ---------------------------------------------------------------------------
// window.jarvis
// ---------------------------------------------------------------------------
const round = (x, k = 10) => Math.round(x * k) / k;

window.jarvis = {
  /** Hold the entrance at `seconds` (mode "frozen"). */
  seek,
  /** Continue a frozen entrance, or play it from the start. */
  play() {
    if (!framesDrawn) { pending = "play"; return; }
    play();
  },
  /** @param {"idle"|"listening"|"thinking"|"speaking"|null} name */
  setState(name) {
    orb.forced = MOODS.includes(name) ? name : null;
  },
  /** Promise<{ ok, reason }>: after the first rendered frame, or ok false. Never rejects. */
  ready,
  /** Hold the entrance at its first (black) frame; before ready it applies at the first frame. */
  hold() {
    if (!framesDrawn) { pending = "hold"; return; }
    seek(0);
  },
  /** End the entrance into the live orb at once. */
  skip() {
    if (!framesDrawn) { pending = "skip"; return; }
    skipNow();
  },
  /** Seconds on the entrance's clock; -1 before ready. */
  time() {
    return readyState && readyState.ok && view ? clock.t : -1;
  },
  /** Alias of setState. */
  setMood(name) {
    orb.forced = MOODS.includes(name) ? name : null;
  },
  /**
   * Loudness from outside (speaking: the voice; listening: the microphone).
   * @param {number|null} level 0..1, null gives the orb its own pulses back
   * @param {ArrayLike<number>} [bands] up to 12 values 0..1
   */
  setLevel(level, bands) {
    orb.setLevel(level, bands);
  },
  /** The listening nudge and a ripple at the front pole. */
  keystroke,
  /** One speaking pulse (a word, when there is no audio level). @param {number} [strength] */
  pulse(strength = 0.7) {
    orb.pulse(strength);
  },
  /** The short error flash. */
  flashError() {
    orb.flashError();
  },
  info() {
    const v = view;
    return {
      ready: Boolean(readyState && readyState.ok && v),
      reason: readyState ? readyState.reason : "loading",
      tier: v ? tierName : "none",
      tierProbe: probe.active ? "measuring" : (probe.median ? round(probe.median) : null),
      grains: v ? v.active * 3 : 0,
      pixels: v ? v.active : 0,
      drawn: v ? v.geometry.drawRange.count : 0,
      radiusPx: v ? round(radiusNow) : 0,
      slot: { x: round(slotNow.x), y: round(slotNow.y), size: round(slotNow.size) },
      fps: round(fpsEMA),
      renderMs: round(frameCost.mean(), 100),
      glBackend: v ? v.backend : "none",
      state: orb.name,
      level: orb.level,
      t: Math.round(clock.t * 1000) / 1000,
      mode: clock.mode,
      grid: v && v.layout ? { pitch: v.layout.pitch, cols: v.layout.cols, rows: v.layout.rows, born: v.layout.born } : null,
      ripples: Array.from({ length: MAX_RIPPLES }, (_, i) => i).filter((i) => orb.rippleAmp[i] > 0 && clock.real - orb.ripples[i * 4 + 3] < 3).length,
      reducedMotion,
      ...extrasInfo(v),
      hud: v && v.bake.manifest.hud ? { on: Boolean(v.extras.hud), count: v.bake.manifest.hud.count, elements: (v.bake.manifest.hud.elements || []).map((e) => e.name), drawn: v.extras.hud ? v.extras.hud.drawn : 0, ...(v.extras.hud ? {} : { reason: v.extras.hudReason }) } : null, // p2
      toneMapper: params.toneMapper,
      flight: v ? (v.sim ? "sim" : "math") : "none",
      flightLoaded: Boolean(v && v.flight),
      flare: Boolean(v && v.flareTex),
      mech: v ? mechInfo(v) : null,
      gimbal: v ? gimbalInfo(v) : null,
    };
  },
};

/** patmos: info().atmos and info().lens; null when the manifest has no such section. */
function extrasInfo(v) {
  const m = v && v.bake.manifest;
  const e = v && v.extras;
  const a = m && m.atmos, l = m && m.lens;
  return {
    atmos: a ? { on: Boolean(e && e.atmos), count: a.count, keys: a.keys, seconds: a.seconds, ...(e && e.atmos ? { speed: e.atmos.play, trailSeconds: params.trail ? TRAIL_S : 0 } : {}), ...(e && e.atmos ? {} : { reason: e ? e.atmosReason : "loading" }) } : null,
    lens: l ? { on: Boolean(e && e.lens), fStop: l.fStop, focusDistance: l.focusDistance, ...(e && e.lens ? {} : { reason: e ? e.lensReason : "loading" }) } : null,
  };
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  let started;
  try {
    started = await startView();
  } catch (err) {
    console.warn(`JARVIS: the orb could not start (${err && err.message}).`);
    started = { view: null, reason: "bake" };
  }
  view = started.view;
  if (!view) {
    showPoster();
    clock.mode = "live";
    settle(false, started.reason);
    return;
  }

  const v = view;
  applySize(v);
  trackSlot(v);
  v.s.warm();
  loadFlare(v);

  if (params.tier) {
    setTier(v, params.tier);
  } else if (params.freeze !== null) {
    setTier(v, "high"); // deterministic review frames
  } else {
    setTier(v, "high");
    startProbe();
  }

  applySize(v);
  trackSlot(v);
  ensureLayout(v); // so the flight choice is known even when starting past the intro
  addEventListener("resize", () => { if (view) { applySize(view); } });
  watchDpr();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (view && !rafId) {
      lastFrame = performance.now();
      if (probe.active) probe.windowStart = 0; // don't count across a hidden tab
      rafId = requestAnimationFrame(frame);
    }
  });

  if (params.freeze !== null) {
    seek(params.freeze);
    orb.forced = params.state;
  } else if (params.skip || reducedMotion) {
    orb.forced = params.state;
    orb.snap();
    clock.t = UI_FADE_END;
    clock.orbTime = INTRO_END;
    enterLive(reducedMotion);
  } else {
    playIntro();
  }
  lastFrame = performance.now();
  rafId = requestAnimationFrame(frame);
}

function watchDpr() {
  const mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
  mq.addEventListener("change", () => { if (view) applySize(view); watchDpr(); }, { once: true });
}

boot();
