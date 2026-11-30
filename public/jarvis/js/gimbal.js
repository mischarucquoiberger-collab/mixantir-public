// The gimbal (Blender, contract 4.2): the three orbit rings as a rigged gimbal.
// Reads the `gimbal` section of orb.json (no file): per ring a quaternion track
// for the gyro (thinking, a loop) and the wobble (an error), and the lock's
// curves (listening: how far each ring swings to face the viewer, and its
// radius factor). The lock's rotation itself is computed by the page each
// frame. Optional: anything missing or wrong gives { ok: false, reason }.
// Never throws.

const RINGS = 3;

/**
 * @typedef {{ keys: number, seconds: number, loop: boolean, quat: number[][][] }} QuatClip
 * @typedef {{ keys: number, amount: number[][], scale: number[][] }} LockClip
 * @typedef {{ ok: true, reason: "ok", clips: { gyro?: QuatClip, wobble?: QuatClip, lock?: LockClip }, standIn: boolean }
 *   | { ok: false, reason: string }} Gimbal
 */

/**
 * @param {{ manifest?: object }} bake
 * @returns {Gimbal}
 */
export function loadGimbal(bake) {
  try {
    const sec = bake && bake.manifest && bake.manifest.gimbal;
    if (!sec) return { ok: false, reason: "no gimbal section" };
    if (sec.version !== 1) return { ok: false, reason: `gimbal version ${sec.version}` };
    if (sec.rings !== RINGS) return { ok: false, reason: "gimbal: rings must be 3" };
    const src = sec.clips || {};
    const clips = {};
    for (const name of ["gyro", "wobble"]) {
      const c = readQuatClip(src[name], name === "gyro");
      if (c) clips[name] = c;
    }
    const lock = readLock(src.lock);
    if (lock) clips.lock = lock;
    if (!Object.keys(clips).length) return { ok: false, reason: "gimbal: no valid clip" };
    return { ok: true, reason: "ok", clips, standIn: Boolean(sec.standIn) };
  } catch (err) {
    return { ok: false, reason: `gimbal: ${err && err.message ? err.message : "failed"}` };
  }
}

function readQuatClip(c, needLoop) {
  if (!c || !Number.isInteger(c.keys) || c.keys < 2 || !(Number(c.seconds) > 0)) return null;
  if (needLoop && c.loop !== true) return null;
  if (!Array.isArray(c.quat) || c.quat.length !== RINGS) return null;
  const quat = [];
  for (const ring of c.quat) {
    if (!Array.isArray(ring) || ring.length !== c.keys) return null;
    const keys = [];
    for (const q of ring) {
      if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return null;
      const l = Math.hypot(q[0], q[1], q[2], q[3]);
      if (!(l > 0.5)) return null;
      keys.push([q[0] / l, q[1] / l, q[2] / l, q[3] / l]);
    }
    quat.push(keys);
  }
  return { keys: c.keys, seconds: Number(c.seconds), loop: c.loop === true, quat };
}

function readLock(c) {
  if (!c || !Number.isInteger(c.keys) || c.keys < 2) return null;
  const ok = (arr, lo, hi) => Array.isArray(arr) && arr.length === RINGS
    && arr.every((r) => Array.isArray(r) && r.length === c.keys && r.every((x) => Number.isFinite(x) && x >= lo && x <= hi));
  if (!ok(c.amount, -0.2, 1.3) || !ok(c.scale, 0.5, 1.5)) return null;
  return { keys: c.keys, amount: c.amount.map((r) => r.slice()), scale: c.scale.map((r) => r.slice()) };
}

/**
 * A quaternion track at u (0..1): normalised lerp on the shorter arc between keys.
 * @param {number[][]} keys @param {number} u @param {number[]} out
 */
export function sampleQuat(keys, u, out) {
  const n = keys.length;
  const x = Math.min(1, Math.max(0, u)) * (n - 1);
  const k = Math.min(Math.floor(x), n - 2);
  const f = x - k;
  const a = keys[k], b = keys[k + 1];
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  let l = 0;
  for (let i = 0; i < 4; i++) { out[i] = a[i] + (s * b[i] - a[i]) * f; l += out[i] * out[i]; }
  l = Math.sqrt(l) || 1;
  for (let i = 0; i < 4; i++) out[i] /= l;
  return out;
}

/** A scalar track at u (0..1), linear between keys. */
export function sampleTrack(values, u) {
  const n = values.length;
  const x = Math.min(1, Math.max(0, u)) * (n - 1);
  const k = Math.min(Math.floor(x), n - 2);
  return values[k] + (values[k + 1] - values[k]) * (x - k);
}
