// The atmosphere: the halo dust rides a flow simulated in Blender, baked as one
// closed loop of `keys` positions per halo pixel (orb.json `atmos`, files.atmos).
// Packed into a float texture the vertex shader reads with texelFetch, in the
// manner of flight.js. Optional: any failure leaves the halo's own orbits.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";

const FETCH_TIMEOUT_MS = 4000;   // optional: a stalled file turns this system off, never holds the orb
const HALO_LAYER = 4;
/** Texture rows stay at most this wide (WebGL2 guarantees 2048; every Mac GPU 16384). */
const MAX_WIDTH = 4096;

/**
 * @typedef {{ count: number, keys: number, seconds: number, perRow: number,
 *   texture: THREE.DataTexture, ordinal: Float32Array }} Atmos
 *   ordinal: per vertex (three per pixel), the pixel's rank among the halo
 *   records in record order, or -1 for any other layer. A per-vertex attribute,
 *   so it holds for any prefix of the records the level of detail draws.
 */

/**
 * @param {import("./bake.js").Bake & { manifest?: any }} bake
 * @returns {Promise<Atmos>} rejects with a short reason
 */
export async function loadAtmos(bake, base = "/jarvis/assets/") {
  const m = bake.manifest;
  const a = m && m.atmos;
  if (!a) throw new Error("no-section");
  if (a.version !== 1) throw new Error("bad-version");
  const file = m.files && m.files.atmos;
  if (typeof file !== "string" || !/^[\w.-]+$/.test(file)) throw new Error("bad-file-name");
  const keys = a.keys, count = a.count, seconds = a.seconds;
  if (!Number.isInteger(keys) || keys < 4 || keys > 256) throw new Error("bad-keys");
  if (!(Number.isFinite(seconds) && seconds > 0.5)) throw new Error("bad-seconds");

  // the halo ordinal of every record
  const n = bake.pixelCount;
  const ordinal = new Float32Array(n * 3).fill(-1);
  let halo = 0;
  for (let i = 0; i < n; i++) {
    if (bake.meta[i * 4] !== HALO_LAYER) continue;
    ordinal[i * 3] = ordinal[i * 3 + 1] = ordinal[i * 3 + 2] = halo++;
  }
  if (count !== halo) throw new Error(`count-${count}-but-${halo}-halo-pixels`);

  const res = await fetch(base + file, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`http-${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== count * keys * 12) throw new Error(`size-${buf.byteLength}-expected-${count * keys * 12}`);
  const src = new Float32Array(buf);
  for (let i = 0; i < src.length; i += 7) {
    if (!Number.isFinite(src[i]) || Math.abs(src[i]) > 10) throw new Error(`bad-value-at-${i}`);
  }

  // RGBA32F: perRow halo pixels a row, `keys` texels each
  const perRow = Math.max(1, Math.floor(MAX_WIDTH / keys));
  const width = perRow * keys;
  const height = Math.ceil(count / perRow);
  const data = new Float32Array(width * height * 4);
  for (let h = 0; h < count; h++) {
    const row = Math.floor(h / perRow);
    const col0 = (h % perRow) * keys;
    for (let k = 0; k < keys; k++) {
      const s = (h * keys + k) * 3;
      const d = (row * width + col0 + k) * 4;
      data[d] = src[s];
      data[d + 1] = src[s + 1];
      data[d + 2] = src[s + 2];
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { count, keys, seconds, perRow, texture, ordinal };
}

/**
 * Switch the scene's grain shader to the atmosphere: compile-time defines (so with
 * the atmosphere off the shader is exactly today's), the texture, the attribute.
 * @param {{ material: THREE.ShaderMaterial, uniforms: object }} s
 * @param {THREE.BufferGeometry} geometry
 * @param {Atmos} atmos
 * @param {number} speed 1, or a third with reduced motion
 */
export function attachAtmos(s, geometry, atmos, speed) {
  geometry.setAttribute("aHalo", new THREE.BufferAttribute(atmos.ordinal, 1));
  s.material.defines.ATMOS = 1;
  s.material.defines.ATMOS_KEYS = atmos.keys;
  s.material.defines.ATMOS_PER_ROW = atmos.perRow;
  s.material.defines.ATMOS_BREATH = ATMOS_BREATH.toFixed(3);
  s.uniforms.uAtmos = { value: atmos.texture };
  // loops per second of orb time: the bake played ATMOS_SPEED times faster
  atmos.play = speed * ATMOS_SPEED;
  s.uniforms.uAtmosRate = { value: atmos.play / atmos.seconds };
  s.uniforms.uAtmosTurn = { value: ATMOS_TURN * speed };
  s.uniforms.uAtmosTrail = { value: new THREE.Vector4() };
  s.material.needsUpdate = true;
}

/** The bake plays this much faster than it was baked (24 s loop in 16 s). */
export const ATMOS_SPEED = 1.5;
/** The whole cloud turns about Y as one body, rad per second of orb time (low, so the currents dominate). */
export const ATMOS_TURN = 0.02;
/** The wind trails: each halo grain is drawn swept over its own flow of the last TRAIL_S seconds of
 *  orb time (a shutter; with ATMOS_SPEED 1.5 that is TRAIL_S * 1.5 s of the baked loop). */
export const TRAIL_S = 1.1;
/** The longest trail, as a share of the shell's radius on screen (24 px on the 206-px stage orb). */
export const TRAIL_CAP_R = 0.116;
/** Trails come in with the orb's size like the lens: none at a shell radius of TRAIL_FROM_PX CSS px and
 *  below (the dock and the talk orb stay the crisp jewel), all of them from TRAIL_FULL_PX. */
export const TRAIL_FROM_PX = 56;
export const TRAIL_FULL_PX = 110;

/**
 * The trail uniform for this frame: x = the trail as a share of the loop, y = its length cap in
 * device px, z = its gain (the size ramp; 0 when switched off).
 * @param {Atmos & { play: number }} atmos @param {number} radiusPx @param {number} dpr @param {boolean} on
 * @param {{ set(x: number, y: number, z: number, w: number): unknown }} out
 */
export function trailUniform(atmos, radiusPx, dpr, on, out) {
  const x = Math.min(1, Math.max(0, Math.log(radiusPx / TRAIL_FROM_PX) / Math.log(TRAIL_FULL_PX / TRAIL_FROM_PX)));
  const gain = on ? x * x * (3 - 2 * x) : 0;
  out.set((TRAIL_S * atmos.play) / atmos.seconds, TRAIL_CAP_R * radiusPx * dpr, gain, 0);
  return out;
}
/** Speaking breathes the cloud outward with the level, at most this share. */
export const ATMOS_BREATH = 0.04;
