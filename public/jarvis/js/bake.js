// Loads the Blender bake: /assets/orb.json plus four raw little-endian binaries.
// Counts always come from the manifest; nothing here is hardcoded.

const FETCH_TIMEOUT_MS = 20000;

/** @typedef {{ radius: number, normalA: number[], normalB: number[], count: number }} Ring */
/**
 * @typedef {{
 *   pixelCount: number, layerCounts: number[], cubeHalf: number, rings: Ring[],
 *   posA: Float32Array, posB: Float32Array, normal: Float32Array, meta: Uint8Array,
 *   maxRadius: number,
 * }} Bake
 */

/** @returns {Promise<Bake>} */
export async function loadBake(base = "/jarvis/assets/") {
  const manifest = await fetchJSON(base + "orb.json");
  validateManifest(manifest);
  const n = manifest.pixelCount;
  const f = manifest.files;
  const [posA, posB, normal, meta] = await Promise.all([
    fetchBinary(base + f.posA, n * 12),
    fetchBinary(base + f.posB, n * 12),
    fetchBinary(base + f.normal, n * 12),
    fetchBinary(base + f.meta, n * 4),
  ]);
  const bake = {
    manifest,
    pixelCount: n,
    layerCounts: manifest.layerCounts,
    cubeHalf: manifest.shell.cubeHalf,
    rings: manifest.rings.map((r) => ({
      radius: r.radius,
      normalA: unit(r.normalA),
      normalB: unit(r.normalB),
      count: r.count,
    })),
    posA: new Float32Array(posA),
    posB: new Float32Array(posB),
    normal: new Float32Array(normal),
    meta: new Uint8Array(meta),
    maxRadius: Math.max(manifest.bounds?.maxRadiusA ?? 2.6, manifest.bounds?.maxRadiusB ?? 2.6),
  };
  sanityCheck(bake);
  return bake;
}

function validateManifest(m) {
  const fail = (why) => { throw new Error(`orb.json: ${why}`); };
  if (!m || typeof m !== "object") fail("not an object");
  if (m.version !== 1) fail(`unsupported version ${m.version}`);
  if (!Number.isInteger(m.pixelCount) || m.pixelCount <= 0) fail("pixelCount must be a positive integer");
  if (!Array.isArray(m.layerCounts) || m.layerCounts.length !== 5) fail("layerCounts must list 5 layers");
  const sum = m.layerCounts.reduce((a, b) => a + b, 0);
  if (sum !== m.pixelCount) fail(`layerCounts sum ${sum} != pixelCount ${m.pixelCount}`);
  if (!m.shell || !(m.shell.cubeHalf > 0)) fail("shell.cubeHalf missing");
  if (!Array.isArray(m.rings) || m.rings.length !== 3) fail("rings must list 3 rings");
  for (const r of m.rings) {
    if (!isVec3(r.normalA) || !isVec3(r.normalB)) fail("ring normals must be [x,y,z]");
  }
  const f = m.files;
  if (!f || ["posA", "posB", "normal", "meta"].some((k) => typeof f[k] !== "string" || !/^[\w.-]+$/.test(f[k]))) {
    fail("files must name posA, posB, normal, meta");
  }
}

/** Catch a bake that parses but is garbage (NaNs, wrong layer ids). */
function sanityCheck(b) {
  const n = b.pixelCount;
  for (let i = 0; i < n * 3; i += 97) {
    if (!Number.isFinite(b.posA[i]) || !Number.isFinite(b.posB[i]) || !Number.isFinite(b.normal[i])) {
      throw new Error(`bake: non-finite value near record ${Math.floor(i / 3)}`);
    }
  }
  for (let i = 0; i < n; i += 13) {
    if (b.meta[i * 4] > 4) throw new Error(`bake: bad layer id ${b.meta[i * 4]} at record ${i}`);
  }
}

async function fetchJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function fetchBinary(url, expectedBytes) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== expectedBytes) throw new Error(`${url}: ${buf.byteLength} bytes, expected ${expectedBytes}`);
  return buf;
}

const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
function unit(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
