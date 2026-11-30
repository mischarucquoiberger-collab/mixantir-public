// The Blender-simulated flight: 12 cylindrical keys per pixel (rho, theta, z in
// orb-local units, theta unwrapped) plus [release, arrive, omega, 0] timing.
// Packed into a float texture the vertex shader reads with texelFetch.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";

export const PIXELS_PER_ROW = 256;
const FETCH_TIMEOUT_MS = 20000;

/**
 * @param {number} pixelCount must match the orb bake (record i is the same pixel)
 * @returns {Promise<{ keys: number, canonical: object, texture: THREE.DataTexture,
 *   timing: Float32Array, start: Float32Array }>}
 */
export async function loadFlight(pixelCount, base = "/jarvis/assets/") {
  const res = await fetch(base + "flight.json", { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`flight.json: HTTP ${res.status}`);
  const m = await res.json();
  if (m.version !== 1) throw new Error(`flight.json: unsupported version ${m.version}`);
  if (m.pixelCount !== pixelCount) throw new Error(`flight.json: ${m.pixelCount} pixels, orb has ${pixelCount}`);
  if (!Number.isInteger(m.keys) || m.keys < 4) throw new Error("flight.json: keys must be an integer >= 4");
  const f = m.files;
  if (!f || !/^[\w.-]+$/.test(f.keys ?? "") || !/^[\w.-]+$/.test(f.timing ?? "")) throw new Error("flight.json: bad files");

  const K = m.keys;
  const [keysBuf, timingBuf] = await Promise.all([
    fetchBinary(base + f.keys, pixelCount * K * 12),
    fetchBinary(base + f.timing, pixelCount * 16),
  ]);
  const keys = new Float32Array(keysBuf);
  const timing = new Float32Array(timingBuf);
  for (let i = 0; i < pixelCount; i += 101) {
    const rel = timing[i * 4], arr = timing[i * 4 + 1];
    if (!(rel >= 0 && arr > rel && arr <= 4.3) || !Number.isFinite(keys[i * K * 3])) {
      throw new Error(`flight: bad record ${i}`);
    }
  }

  // RGBA32F texture: PIXELS_PER_ROW pixels per row, K texels per pixel.
  const width = PIXELS_PER_ROW * K;
  const height = Math.ceil(pixelCount / PIXELS_PER_ROW);
  const data = new Float32Array(width * height * 4);
  const start = new Float32Array(pixelCount * 2); // canonical start, Cartesian
  for (let i = 0; i < pixelCount; i++) {
    const row = Math.floor(i / PIXELS_PER_ROW);
    const col0 = (i % PIXELS_PER_ROW) * K;
    for (let k = 0; k < K; k++) {
      const src = (i * K + k) * 3;
      const dst = (row * width + col0 + k) * 4;
      data[dst] = keys[src];
      data[dst + 1] = keys[src + 1];
      data[dst + 2] = keys[src + 2];
    }
    const rho = keys[i * K * 3], th = keys[i * K * 3 + 1];
    start[i * 2] = rho * Math.cos(th);
    start[i * 2 + 1] = rho * Math.sin(th);
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const protoRadius = Number(m.timing && m.timing.protoRadius) > 0 ? Number(m.timing.protoRadius) : 0.6;
  return { keys: K, canonical: m.canonical, protoRadius, texture, timing, start };
}

async function fetchBinary(url, expectedBytes) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== expectedBytes) throw new Error(`${url}: ${buf.byteLength} bytes, expected ${expectedBytes}`);
  return buf;
}
