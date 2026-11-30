// The instruments: a watchmaker's bezel round the orb, drawn in the view plane
// (it follows the orb's centre and size, never its rotation). orb_hud.f32 +
// the manifest's `hud` section (contract 4.3), a second THREE.Points with its
// own small shader in the house style: three grains a pixel (red, green, blue),
// crisp whole-pixel squares on the device grid, added into the same scene so it
// takes the same bloom and tone path. Optional: loadHud rejects with a short
// reason and the page runs without it.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";

/** The instruments' file is small (about 113 kB) and local: if it has not come in 4 s it is not there,
 *  and the orb must not wait for it (the page runs without the instruments; the reason in info()). */
const FETCH_TIMEOUT_MS = 4000;
const ELEMENTS = ["bezel", "hands", "wait", "sweep", "brackets", "spectrum"];
const PROPS = ["rot", "scale", "reveal", "gain"];
const DEFAULTS = { rot: 0, scale: 1, reveal: 1, gain: 1 };
const T_IGNITE = 4.3;

/**
 * Size rules. Below HUD_OFF_PX of shell radius nothing is drawn. The share of
 * the file drawn (by rank) follows the radius through these knots, log-linear
 * between them: hour marks, bar bases and bracket ends first; the minute marks
 * from about 40 px; everything from 110 px. Under HUD_FINE_PX a mark is one CSS
 * px snapped to the device grid and the three grains coincide (white); above it
 * the orb's own grain and triad spread.
 */
const HUD_OFF_PX = 24;
// Tuned to b2's bake: rank <= 0.02 is one pixel per hour/quarter mark, the 48 bar bases, the bracket ends and
// the hands' pivots; <= 0.04 adds one pixel per minute mark; the bars' columns come in by 0.3.
const RANK_KNOTS = [[24, 0.02], [30, 0.02], [40, 0.04], [50, 0.3], [110, 1]];
/** The second hand: a minute mark of rank under this is drawn when lit, at any size. */
const RANK_SECOND = 0.04;
const HUD_FINE_PX = 60;
/** From this radius the spectrum draws its bar columns (rank <= 0.3 in b2's bake: 7 pixels a bar). */
const SPEC_FULL_PX = 28;
/** The instruments' light: about a third of the shell's rim (tuned by eye). */
const HUD_LIGHT = 0.16;
/** The fine size's light factor (lone 1 px marks; the second hand peaks under the bloom's threshold). */
const HUD_FINE_GAIN = 1.5;
/** While thinking the wait fills over this many seconds. */
const WAIT_FULL_S = 8;

/**
 * @typedef {{ count: number, data: Float32Array, ranks: Float32Array,
 *   clips: Record<string, { seconds?: number, loop?: boolean, keys: number, param?: string,
 *   tracks: { el: number, prop: string, values: Float32Array }[] }> }} Hud
 */

/** @param {{ manifest?: any }} bake @returns {Promise<Hud>} */
export async function loadHud(bake, base = "/jarvis/assets/") {
  const m = bake.manifest;
  const h = m && m.hud;
  if (!h) throw new Error("no-section");
  if (h.version !== 1) throw new Error("bad-version");
  if (h.pixelFloats !== 8) throw new Error("bad-pixelFloats");
  const file = m.files && m.files.hud;
  if (typeof file !== "string" || !/^[\w.-]+$/.test(file)) throw new Error("bad-file-name");
  if (!Number.isInteger(h.count) || h.count < 1 || h.count > 50000) throw new Error("bad-count");
  const clips = {};
  for (const [name, c] of Object.entries(h.clips || {})) {
    if (!c || !Number.isInteger(c.keys) || c.keys < 2) throw new Error(`bad-clip-${name}`);
    const tracks = [];
    for (const [key, values] of Object.entries(c.tracks || {})) {
      const [elName, prop] = key.split(".");
      const el = ELEMENTS.indexOf(elName);
      if (el < 0 || !PROPS.includes(prop)) continue; // an unknown track is ignored
      if (!Array.isArray(values) || values.length !== c.keys || !values.every(Number.isFinite)) throw new Error(`bad-track-${name}-${key}`);
      tracks.push({ el, prop, values: Float32Array.from(values) });
    }
    clips[name] = { seconds: Number(c.seconds) > 0 ? Number(c.seconds) : 1, loop: Boolean(c.loop), keys: c.keys, param: c.param, tracks };
  }
  const res = await fetch(base + file, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`http-${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== h.count * 32) throw new Error(`size-${buf.byteLength}-expected-${h.count * 32}`);
  const data = new Float32Array(buf);
  const ranks = new Float32Array(h.count);
  let last = -Infinity;
  for (let i = 0; i < h.count; i++) {
    const o = i * 8;
    for (let k = 0; k < 8; k++) if (!Number.isFinite(data[o + k])) throw new Error(`bad-value-${i}`);
    if (Math.hypot(data[o], data[o + 1]) > 1.75 || data[o + 3] < 0 || data[o + 3] > 5) throw new Error(`bad-record-${i}`);
    if (data[o + 7] < last) throw new Error("not-sorted-by-rank");
    last = ranks[i] = data[o + 7];
  }
  return { count: h.count, data, ranks, clips };
}

const vertex = /* glsl */ `
attribute vec4 aHud;     // element, u, v, seed
attribute float aRank;
uniform vec3 uC;         // orb centre (world)
uniform float uS;        // world units per orb unit
uniform vec2 uViewport;  // device px
uniform float uDpr;
uniform float uRot[6];
uniform float uScale[6];
uniform float uReveal[6];
uniform float uGain[6];
uniform vec2 uHands;     // minute and hour marker angles, clockwise from 12 (rad)
uniform float uSecond;   // the present second, 0..60
uniform float uBands[12];
uniform vec4 uState;     // listen, think, speak, error
uniform vec4 uSize;      // rank cut, mark edge (device px), triad spread (device px), light
uniform float uClock;
uniform float uFade;
uniform float uSpecCut;  // the spectrum keeps its columns from the dock size up (it carries the voice)
varying vec3 vColor;

const vec3 PRIM_R = vec3(1.00, 0.10, 0.14);
const vec3 PRIM_G = vec3(0.10, 1.00, 0.24);
const vec3 PRIM_B = vec3(0.14, 0.20, 1.00);
const float TAU = 6.283185307179586;
const float SWEEP_SPAN = 70.0 / 360.0;
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
vec2 cw(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x + s * p.y, -s * p.x + c * p.y); }

void hide() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vColor = vec3(0.0); }

void main() {
  int ch = gl_VertexID % 3;
  int e = int(aHud.x + 0.5);
  float u = aHud.y, v = aHud.z;
  float b = uSize.w * uGain[e];
  float quiet = 1.0 - 0.6 * max(uState.y, uState.z);   // the dial dims while he thinks or speaks
  bool show = aRank <= uSize.x;
  if (e == 0) {
    // the bezel is the second hand: the present second's mark bright, the last 4 s fading
    float mark = mod(floor(u * 60.0 + 0.5), 60.0);
    float age = mod(uSecond - mark, 60.0);
    float lit = age < 4.0 ? pow(1.0 - age / 4.0, 1.6) : 0.0;
    // the hour marks carry the face (brighter), the minute marks are fine engraving
    float hourMark = mod(mark, 5.0) < 0.5 ? 1.0 : 0.0;
    // the second hand: the brightest mark, but a pixel, not a lamp (the bloom must not catch it)
    b *= (mix(0.6, 0.68, hourMark) + 0.9 * lit) * quiet;
    if (uSize.z == 0.0 && aRank > 0.04) show = false;          // fine size (no triad spread): one pixel a mark, never a pile
    if (lit > 0.0 && aRank <= ${RANK_SECOND.toFixed(3)}) show = true;
    if (u > uReveal[e]) show = false;
  } else if (e == 5) {
    // the spectrum: bar i shows band min(i, 47 - i) / 2, mirrored, lit from the base to its level
    int bar = int(floor(u * 48.0));
    int band = min(bar, 47 - bar) / 2;
    float level = uBands[band] * max(uState.x, uState.z) * (1.0 - uState.y);
    bool base = v < 0.02;                                 // one pixel a bar at rest
    bool lit = v <= level;
    if (!(base || lit)) show = false;
    b *= lit ? 1.7 : 0.35 * (1.0 - 0.5 * uState.y);
    if (aRank <= uSpecCut) show = show || (base || lit);
    if (v > uReveal[e]) show = false;
  } else {
    if (e == 1) b *= quiet;
    if (e == 3) b *= pow(clamp(1.0 - u / SWEEP_SPAN, 0.0, 1.0), 1.5); // the sweep's light falls along its 70 degrees (u = angle / turn)
    if (u > uReveal[e]) show = false;
  }
  if (uReveal[e] <= 0.0) show = false;                  // nothing of an element before its reveal starts
  if (!show || b <= 0.0005) { hide(); return; }

  vec2 p = position.xy;
  if (e == 1) p = cw(p, u < 0.5 ? uHands.x : uHands.y);  // modelled at 12 o'clock
  p = cw(p * uScale[e], uRot[e]);
  vec4 clip = projectionMatrix * viewMatrix * vec4(uC + uS * vec3(p, position.z), 1.0);
  vec2 spx = (clip.xy / clip.w * 0.5 + 0.5) * uViewport;

  float side = uSize.y;
  vec2 off = vec2((float(ch) - 1.0) * uSize.z, 0.0);
  // crisp: the square's edge on the device pixel grid
  vec2 q = spx + off;
  vec2 qs = floor(q - side * 0.5 + 0.5) + side * 0.5;
  off += qs - q;
  clip.xy += off / uViewport * 2.0 * clip.w;
  gl_Position = clip;
  gl_PointSize = side;

  vec3 prim = ch == 0 ? PRIM_R : (ch == 1 ? PRIM_G : PRIM_B);
  float err = uState.w;
  float redOnly = ch == 0 ? 1.0 + err * 1.2 * step(0.4, hash11(floor(uClock * 24.0))) : 1.0 - err;
  vColor = prim * b * redOnly * uFade;
}
`;

const fragment = /* glsl */ `
varying vec3 vColor;
void main() { gl_FragColor = vec4(vColor, 1.0); }
`;

/**
 * Build the instruments' Points and add them to the scene (after the orb, additive).
 * @param {{ scene: THREE.Scene }} s @param {Hud} hud
 */
export function createHud(s, hud) {
  const n = hud.count;
  const pos = new Float32Array(n * 9);
  const meta = new Float32Array(n * 12);
  const rank = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    for (let c = 0; c < 3; c++) {
      const vtx = i * 3 + c;
      pos.set([hud.data[o], hud.data[o + 1], hud.data[o + 2]], vtx * 3);
      meta.set([hud.data[o + 3], hud.data[o + 4], hud.data[o + 5], hud.data[o + 6]], vtx * 4);
      rank[vtx] = hud.data[o + 7];
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aHud", new THREE.BufferAttribute(meta, 4));
  g.setAttribute("aRank", new THREE.BufferAttribute(rank, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  const uniforms = {
    uC: { value: new THREE.Vector3() }, uS: { value: 1 },
    uViewport: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 },
    uRot: { value: new Float32Array(6) }, uScale: { value: new Float32Array(6).fill(1) },
    uReveal: { value: new Float32Array(6).fill(1) }, uGain: { value: new Float32Array(6).fill(1) },
    uHands: { value: new THREE.Vector2() }, uSecond: { value: 0 },
    uBands: { value: new Float32Array(12) },
    uState: { value: new THREE.Vector4() }, uSize: { value: new THREE.Vector4() },
    uClock: { value: 0 }, uFade: { value: 1 }, uSpecCut: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: vertex, fragmentShader: fragment,
    blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
  });
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  points.visible = false;
  s.scene.add(points);
  // debug: ?hudsolo=1 hides the orb's own grains so the instruments can be checked alone
  if (new URLSearchParams(location.search).get("hudsolo") === "1" && s.points) s.points.visible = false;
  const H = { hud, points, uniforms, thinkT: 0, thinkingFor: 0, drawn: 0, memo: { cut: NaN, count: 0 },
    // per-frame scratch, refilled each frame (no allocation in the frame loop)
    acc: { rot: new Float32Array(6), scale: new Float32Array(6), reveal: new Float32Array(6), gain: new Float32Array(6) },
    tz: { offsetS: 0, at: -Infinity },
    readout: { visible: false, drawn: 0, cut: -1, wait: 0, sweep: 0 } };
  // a read-out for checks: what the instruments draw in the present frame
  window.__jarvisHud = () => ({ ...H.readout });
  return H;
}

/** How many records (by rank) a cut draws. A pure function of the cut, cached by its one input. */
function countAt(H, cut) {
  if (H.memo.cut !== cut) {
    let lo = 0, hi = H.hud.count;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (H.hud.ranks[mid] <= cut) lo = mid + 1; else hi = mid; }
    H.memo.cut = cut;
    H.memo.count = lo;
  }
  return H.memo.count;
}

/** Linear between keys; a looping clip wraps. */
function sample(values, x, loop) {
  const k = values.length;
  let f = loop ? (x - Math.floor(x)) * (k - 1) : Math.min(1, Math.max(0, x)) * (k - 1);
  const i = Math.min(k - 2, Math.floor(f));
  f -= i;
  return values[i] + (values[i + 1] - values[i]) * f;
}

function applyClip(acc, clip, x) {
  if (!clip) return;
  for (const t of clip.tracks) {
    const val = sample(t.values, x, clip.loop);
    if (t.prop === "rot") acc.rot[t.el] += val;
    else acc[t.prop][t.el] *= val;
  }
}

const smooth01 = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** The share of the file drawn at a shell radius (CSS px): log-linear through RANK_KNOTS. */
export function rankCut(r) {
  if (r < HUD_OFF_PX) return -1;
  for (let i = 1; i < RANK_KNOTS.length; i++) {
    const [r0, c0] = RANK_KNOTS[i - 1], [r1, c1] = RANK_KNOTS[i];
    if (r <= r1) return c0 + (c1 - c0) * Math.log(r / r0) / Math.log(r1 / r0);
  }
  return 1;
}

/**
 * Local seconds of the day from Date.now(). The time zone's offset is read with a Date once a minute
 * (it changes at most at a daylight-saving step), so the frame loop allocates nothing.
 * @param {{ tz: { offsetS: number, at: number } }} H
 */
function localSeconds(H) {
  const now = Date.now();
  if (now - H.tz.at > 60000) { H.tz.offsetS = -new Date(now).getTimezoneOffset() * 60; H.tz.at = now; }
  const s = Math.floor(now / 1000) + H.tz.offsetS;
  return ((s % 86400) + 86400) % 86400;
}

/** "HH:MM:SS" -> seconds of the day, or null. */
export function parseHudTime(raw) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(raw ?? "");
  if (!m) return null;
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return h < 24 && mi < 60 && s < 60 ? h * 3600 + mi * 60 + s : null;
}

/**
 * Per frame.
 * @param {ReturnType<typeof createHud>} H
 * @param {{ t: number, real: number, dt: number, radiusPx: number, dpr: number, grainPx: number, spreadPx: number,
 *   orbC: THREE.Vector3, orbS: number, viewport: { x: number, y: number }, states: any, reduced: boolean,
 *   fixedTime: number|null, fade: number }} f
 */
export function updateHud(H, f) {
  const u = H.uniforms;
  const cut = rankCut(f.radiusPx);
  const st = f.states.v;
  const think = st.think, listen = st.listen, speak = st.speak;
  // nothing before the ignition, then the draw-on (a plain fade under reduced motion)
  const on = (f.t - T_IGNITE) / (H.hud.clips.drawOn ? H.hud.clips.drawOn.seconds : 0.7);
  // The arrival (re)started: a seek back, a replay, hold(). What the instruments remember starts over.
  if (f.t < T_IGNITE) { H.thinkT = 0; H.thinkingFor = 0; }
  // The think clocks follow the state every frame, drawn or not, so a hidden stretch cannot leave them
  // stale (the sweep stands still under reduced motion).
  if (think > 0.01 && !f.reduced) H.thinkT += f.dt;
  if (f.states.name === "thinking") H.thinkingFor += f.dt; else if (think < 0.02) H.thinkingFor = 0;
  // What is drawn is a function of this frame alone: the visibility and the cut.
  const visible = cut >= 0 && f.t >= T_IGNITE;
  H.points.visible = visible;
  H.drawn = visible ? countAt(H, cut) : 0;
  const r = H.readout;
  r.visible = visible; r.drawn = H.drawn; r.cut = cut;
  if (!visible) { r.wait = 0; r.sweep = 0; return; }

  const acc = H.acc;
  acc.rot.fill(0); acc.scale.fill(1); acc.reveal.fill(1); acc.gain.fill(1);
  const c = H.hud.clips;
  // the rest clip's slow breath: not at the fine size, where a 1 px mark would step through 8-bit levels
  if (c.rest && f.radiusPx >= HUD_FINE_PX) applyClip(acc, c.rest, f.real / c.rest.seconds);
  applyClip(acc, c.drawOn, f.reduced ? 1 : on);
  applyClip(acc, c.listen, listen);
  applyClip(acc, c.think, c.think ? H.thinkT / c.think.seconds : 0);
  acc.gain[3] *= think;                                   // the sweep
  acc.reveal[2] *= Math.min(1, H.thinkingFor / WAIT_FULL_S); // the wait fills...
  acc.gain[2] *= think;                                   // ...and fades when the answer starts
  r.wait = acc.reveal[2] * acc.gain[2];
  r.sweep = acc.gain[3];
  u.uRot.value.set(acc.rot); u.uScale.value.set(acc.scale); u.uReveal.value.set(acc.reveal); u.uGain.value.set(acc.gain);

  // the time (local, or ?hudtime= fixed)
  let secs;
  if (f.fixedTime !== null) secs = f.fixedTime;
  else secs = localSeconds(H);
  const sec = secs % 60, min = Math.floor(secs / 60) % 60, hr = Math.floor(secs / 3600) % 12;
  u.uSecond.value = sec;
  // on the small orb the hands step once a minute (a sweep of a few hundredths of a degree a second would
  // make a 1 px mark hop between pixels); on the large orb they glide
  const fineHands = f.radiusPx < HUD_FINE_PX;
  u.uHands.value.set(((min + (fineHands ? 0 : sec / 60)) / 60) * Math.PI * 2, ((hr + min / 60) / 12) * Math.PI * 2);

  u.uBands.value.set(f.states.bands);
  u.uState.value.set(listen, think, speak, f.states.error);
  const fine = f.radiusPx < HUD_FINE_PX;
  const edge = fine ? Math.max(1, Math.round(f.dpr)) : Math.max(1, Math.round(f.grainPx * f.dpr));
  const spread = fine ? 0 : 0.6 * f.spreadPx * f.dpr;
  // at the fine size several pixels of a mark land on one screen pixel once more than one pixel a mark is
  // drawn (cut over 0.04): their light is shared so a mark stays one quiet pixel, not a blob
  const share = fine ? 1 + (Math.min(1, 0.0097 * f.radiusPx) - 1) * smooth01((cut - 0.04) / 0.26) : 1;
  // at the fine size every mark is one lone pixel (no piles), so it can carry a little more light
  u.uSize.value.set(cut, edge, spread, HUD_LIGHT * share * (fine ? HUD_FINE_GAIN : 1));
  u.uC.value.copy(f.orbC);
  u.uS.value = f.orbS;
  u.uViewport.value.set(f.viewport.x, f.viewport.y);
  u.uDpr.value = f.dpr;
  u.uClock.value = f.real;
  u.uSpecCut.value = f.radiusPx >= SPEC_FULL_PX ? 0.3 : cut;
  u.uFade.value = f.fade * (f.reduced ? smooth01(on) : 1);
}
