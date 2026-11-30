// The orb's mechanics (Blender): the shell's 216 LED panels as rigid parts.
// Loads files.mech (orb_mech.f32) as a float texture the vertex shader reads
// with texelFetch: width = one column per panel, rows = the panel centres and
// the clips' keys (contract 4.2). Optional: anything missing or wrong gives
// { ok: false, reason } and the orb runs as it did without it. Never throws.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";

const FETCH_TIMEOUT_MS = 4000;   // optional: a stalled file turns this system off, never holds the orb
const PANELS = 216;
const PANEL_PIXELS = 100;
const RIGID = ["deploy", "aperture", "jolt", "unfold", "idle"];
/** Clips driven by a parameter rather than a clock (no seconds). */
const PARAM = ["aperture", "unfold"];
/** Rigid clips of the cube form (space B, about the panel's cube centre). */
const SPACE_B = ["unfold"];
const SPIN = ["lockX", "lockY", "lockZ"];

/**
 * @typedef {{ kind: "rigid"|"spin", row: number, keys: number, seconds: number,
 *   axis: number[]|null, knotScale: number|null }} MechClip
 * @typedef {{ ok: true, reason: "ok", texture: THREE.DataTexture, panels: number,
 *   height: number, clips: Record<string, MechClip>, standIn: boolean }
 *   | { ok: false, reason: string }} Mech
 */

/**
 * @param {import("./bake.js").Bake & { manifest?: object }} bake
 * @param {string} [base]
 * @returns {Promise<Mech>}
 */
export async function loadMech(bake, base = "/jarvis/assets/") {
  try {
    const m = bake && bake.manifest;
    const sec = m && m.mech;
    if (!sec) return { ok: false, reason: "no mech section" };
    const file = m.files && m.files.mech;
    if (typeof file !== "string" || !/^[\w.-]+$/.test(file)) return { ok: false, reason: "no files.mech" };
    if (sec.version !== 1) return { ok: false, reason: `mech version ${sec.version}` };
    if (sec.panels !== PANELS || sec.width !== PANELS) return { ok: false, reason: "mech: panels/width must be 216" };
    const height = sec.height;
    if (!Number.isInteger(height) || height < 2 || height > 8192) return { ok: false, reason: "mech: bad height" };
    const rows = sec.rows || {};
    if (rows.centreA !== 0 || rows.centreB !== 1) return { ok: false, reason: "mech: centre rows must be 0 and 1" };
    const panelCheck = checkPanels(bake);
    if (panelCheck) return { ok: false, reason: panelCheck };

    const clips = {};
    for (const [name, c] of Object.entries(sec.clips || {})) {
      const clip = readClip(name, c, height);
      if (clip) clips[name] = clip;
    }

    const res = await fetch(base + file, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, reason: `${file}: HTTP ${res.status}` };
    const buf = await res.arrayBuffer();
    const expected = PANELS * height * 16;
    if (buf.byteLength !== expected) return { ok: false, reason: `${file}: ${buf.byteLength} bytes, expected ${expected}` };
    const data = new Float32Array(buf);
    for (let i = 0; i < data.length; i += 61) {
      if (!Number.isFinite(data[i])) return { ok: false, reason: `${file}: non-finite value` };
    }
    const texture = new THREE.DataTexture(data, PANELS, height, THREE.RGBAFormat, THREE.FloatType);
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return { ok: true, reason: "ok", texture, panels: PANELS, height, clips, standIn: Boolean(sec.standIn) };
  } catch (err) {
    return { ok: false, reason: `mech: ${err && err.message ? err.message : "failed"}` };
  }
}

/** A clip as the JSON names it, or null when it does not fit the contract (it is then not played). */
function readClip(name, c, height) {
  if (!c || typeof c !== "object") return null;
  const keys = c.keys, row = c.row;
  if (!Number.isInteger(keys) || keys < 2 || !Number.isInteger(row) || row < 2) return null;
  if (RIGID.includes(name)) {
    if (c.kind !== "rigid" || row + 2 * keys > height) return null;
    if ((c.space === "B") !== SPACE_B.includes(name)) return null;
  } else if (SPIN.includes(name)) {
    if (c.kind !== "spin" || row + keys > height) return null;
    if (!Array.isArray(c.axis) || c.axis.length !== 3 || !c.axis.every(Number.isFinite)) return null;
  } else {
    return null;
  }
  const seconds = Number(c.seconds);
  if (!PARAM.includes(name) && !(seconds > 0)) return null;
  const axis = c.axis ? normalise(c.axis) : null;
  return {
    kind: c.kind, row, keys,
    space: c.space === "B" ? "B" : "A",
    seconds: seconds > 0 ? seconds : 0,
    axis,
    knotScale: Number.isFinite(c.knotScale) ? c.knotScale : null,
  };
}

/** The page's addressing (contract 4.1) must give 216 panels of exactly 100 shell pixels. */
function checkPanels(bake) {
  const count = new Int32Array(PANELS);
  const n = bake.pixelCount;
  const half = bake.cubeHalf;
  for (let i = 0; i < n; i++) {
    if (bake.meta[i * 4] !== 1) continue;
    const p = panelOf(bake.posB[i * 3] / half, bake.posB[i * 3 + 1] / half, bake.posB[i * 3 + 2] / half, bake.meta[i * 4 + 3]);
    if (p < 0 || p >= PANELS) return `mech: shell pixel ${i} has no panel`;
    count[p] += 1;
  }
  for (let p = 0; p < PANELS; p++) if (count[p] !== PANEL_PIXELS) return `mech: panel ${p} has ${count[p]} pixels`;
  return null;
}

/** Contract 4.1, the same as the shader's mechPanel(). */
export function panelOf(cx, cy, cz, face) {
  const u = face < 2 ? cz : cx;
  const v = face < 2 ? cy : (face < 4 ? cz : cy);
  const i = Math.min(59, Math.max(0, Math.floor((u * 0.5 + 0.5) * 60)));
  const j = Math.min(59, Math.max(0, Math.floor((v * 0.5 + 0.5) * 60)));
  return face * 36 + Math.floor(j / 10) * 6 + Math.floor(i / 10);
}

function normalise(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** A 1 x 1 float texture, bound while the mechanics are off. */
export function mechPlaceholder() {
  const t = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}
