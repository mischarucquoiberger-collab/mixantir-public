// Grain geometry: each baked pixel becomes three sub-pixel grains (R, G, B),
// stored pixel-major so any prefix of the draw range is a uniform subsample.
import * as THREE from "/jarvis/vendor/three/build/three.module.js";

export const GRID_STRIPE = 0.3;  // stripe pitch as a fraction of the cell pitch (3 stripes fill 0.9)

/** @param {import("./bake.js").Bake} bake */
export function buildGeometry(bake) {
  const n = bake.pixelCount;
  const v = n * 3;
  const posA = new Float32Array(v * 3);
  const posB = new Float32Array(v * 3);
  const nrm = new Float32Array(v * 3);
  const meta = new Float32Array(v * 4);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const o3 = (i * 3 + c) * 3;
      const o4 = (i * 3 + c) * 4;
      for (let k = 0; k < 3; k++) {
        posA[o3 + k] = bake.posA[i * 3 + k];
        posB[o3 + k] = bake.posB[i * 3 + k];
        nrm[o3 + k] = bake.normal[i * 3 + k];
      }
      meta[o4] = bake.meta[i * 4];
      meta[o4 + 1] = bake.meta[i * 4 + 1] / 255;
      meta[o4 + 2] = bake.meta[i * 4 + 2] / 255;
      meta[o4 + 3] = bake.meta[i * 4 + 3];
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(posA, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  g.setAttribute("aPosB", new THREE.BufferAttribute(posB, 3));
  g.setAttribute("aMeta", new THREE.BufferAttribute(meta, 4));
  const start = new THREE.BufferAttribute(new Float32Array(v * 4), 4);
  const flight = new THREE.BufferAttribute(new Float32Array(v * 4), 4);
  start.setUsage(THREE.DynamicDrawUsage);
  flight.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("aStart", start);
  g.setAttribute("aFlight", flight);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4); // never culled
  return g;
}

/** A tiny deterministic PRNG so the layout is identical on every load. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Lay the active pixels out as the opening LCD field and compute each one's
 * release and arrival. Pure function of the viewport and the orb centre.
 *
 * @param {import("./bake.js").Bake} bake
 * @param {THREE.BufferGeometry} geom
 * @param {{ active: number, W: number, H: number, dpr: number, wpp: number, cx: number, cy: number, random: boolean, sim?: object|null }} o
 *   sim: the loaded Blender flight; when given, pixels are placed by rank of their canonical start.
 *   W/H in CSS px, wpp = world units per CSS px on the focal plane, (cx, cy) orb centre in world units.
 * @returns {{ pitch: number, cols: number, rows: number, cells: number, born: number }}
 */
export function layoutIntro(bake, geom, o) {
  const { active, W, H, wpp, cx, cy } = o;
  const rnd = mulberry32(0x5eed);

  // Pitch so that the grid exactly covers the viewport with at most floor(active/3) cells.
  const maxCells = Math.floor(active / 3);
  let pitch = Math.sqrt((W * H) / maxCells);
  let cols = Math.ceil(W / pitch);
  let rows = Math.ceil(H / pitch);
  while (cols * rows > maxCells) {
    pitch *= 1.002;
    cols = Math.ceil(W / pitch);
    rows = Math.ceil(H / pitch);
  }
  const cells = cols * rows;
  // stripe spacing on whole device pixels so the triads render crisp
  const stripeDev = Math.max(2, Math.round(GRID_STRIPE * pitch * o.dpr));
  const stripe = stripeDev / o.dpr;
  const grainDev = stripeDev - Math.max(1, Math.round(stripeDev * 0.15));
  const x0 = W / 2 - (cols * pitch) / 2 + pitch / 2;
  const y0 = H / 2 - (rows * pitch) / 2 + pitch / 2;
  const halfDiag = Math.hypot(W, H) / 2;

  // Cell data, then pair cells with pixels by angle so the vortex pulls continuous
  // regions of the screen into continuous regions of the orb.
  const cellX = new Float32Array(cells), cellY = new Float32Array(cells);
  const cellAng = new Float32Array(cells), cellHash = new Float32Array(cells), cellRel = new Float32Array(cells);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const k = r * cols + c;
      const px = x0 + c * pitch, py = y0 + r * pitch;
      cellX[k] = px; cellY[k] = py;
      const dx = px - W / 2, dy = H / 2 - py;
      cellAng[k] = Math.atan2(dy, dx) + (rnd() - 0.5) * 0.12;
      cellHash[k] = rnd();
      // The iris: release in order of distance from the screen centre, plus jitter.
      const dn = Math.hypot(dx, dy) / halfDiag;
      cellRel[k] = Math.min(1.56, 0.55 + 0.95 * Math.pow(dn, 1.12) + (rnd() - 0.5) * 0.07);
    }
  }
  const used = cells * 3;
  const pixAng = new Float32Array(used);
  for (let i = 0; i < used; i++) pixAng[i] = Math.atan2(bake.posA[i * 3 + 1], bake.posA[i * 3]) + (rnd() - 0.5) * 0.12;

  const cellOrder = Array.from({ length: cells }, (_, k) => k);
  const pixOrder = Array.from({ length: used }, (_, i) => i);
  if (o.random) {
    shuffle(cellOrder, rnd);
  } else {
    cellOrder.sort((a, b) => cellAng[a] - cellAng[b]);
    pixOrder.sort((a, b) => pixAng[a] - pixAng[b]);
  }

  const start = geom.attributes.aStart.array;
  const flight = geom.attributes.aFlight.array;
  // Farthest any cell is from the orb centre, to normalise flight length.
  let maxR0 = 1e-3;
  for (const [px, py] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    maxR0 = Math.max(maxR0, Math.hypot((px - W / 2) * wpp - cx, (H / 2 - py) * wpp - cy));
  }

  const write = (pixel, sx, sy, hash, rel, arr, ph, twist, simFlag = 0) => {
    for (let ch = 0; ch < 3; ch++) {
      const o4 = (pixel * 3 + ch) * 4;
      start[o4] = sx; start[o4 + 1] = sy; start[o4 + 2] = hash; start[o4 + 3] = rel;
      flight[o4] = arr; flight[o4 + 1] = ph; flight[o4 + 2] = twist; flight[o4 + 3] = simFlag;
    }
  };

  if (o.sim) {
    layoutSimulated(o.sim, { active, used, cols, rows, cellX, cellY, cellHash, stripe, W, H, wpp, cx, cy, rnd, write });
    geom.attributes.aStart.needsUpdate = true;
    geom.attributes.aFlight.needsUpdate = true;
    return { pitch, cols, rows, cells, born: active - used, stripe, grain: grainDev / o.dpr };
  }

  for (let j = 0; j < used; j++) {
    const pixel = pixOrder[j];
    const cell = cellOrder[Math.floor(j / 3)];
    const row = j % 3; // three pixels stacked as rows inside a cell
    const pxCss = cellX[cell];
    const pyCss = cellY[cell] + (row - 1) * stripe;
    const sx = (pxCss - W / 2) * wpp;
    const sy = (H / 2 - pyCss) * wpp;
    const rel = cellRel[cell] + (rnd() - 0.5) * 0.02;
    const r0n = Math.hypot(sx - cx, sy - cy) / maxR0;
    // Two spiral density waves: grains on some angles travel faster, so the
    // stream gathers into arms instead of rotating as one sheet.
    const th0 = Math.atan2(sy - cy, sx - cx);
    const arm = Math.sin(2 * th0 - 6.0 * r0n);
    const arr = Math.min(4.05, Math.max(rel + 1.0, rel + 1.3 + 1.2 * r0n + 0.5 * arm + 0.25 * rnd()));
    write(pixel, sx, sy, cellHash[cell], rel, arr, rnd(), 1.55 + 0.7 * rnd());
  }
  // Pixels beyond the grid are born inside the proto-orb as it gathers.
  for (let i = used; i < active; i++) {
    write(i, cx, cy, rnd(), -1, 2.2 + 1.8 * rnd(), rnd(), 2);
  }

  geom.attributes.aStart.needsUpdate = true;
  geom.attributes.aFlight.needsUpdate = true;
  return { pitch, cols, rows, cells, born: active - used, stripe, grain: grainDev / o.dpr };
}

/**
 * Retarget the simulated flight onto the real grid, keeping the canonical layout by
 * rank: pixels are sorted by canonical row (top first) and split into one group per
 * real triad row, then each group is sorted by x to give the columns.
 * The two grids have different row lengths, so groups straddle canonical rows. To
 * keep that from shearing rows sideways, each canonical row is walked in
 * bit-reversed x order (any run of it is spread evenly across the width), and the
 * columns use x normalised within the pixel's own canonical row.
 * Timing comes from the simulation; aFlight.z carries omega, aFlight.w = 1 marks it.
 */
function layoutSimulated(sim, g) {
  const { active, used, cols, rows, cellX, cellY, cellHash, stripe, W, H, wpp, cx, cy, rnd, write } = g;
  const cs = sim.start;
  const pitch = sim.canonical && sim.canonical.pitch > 0 ? sim.canonical.pitch : 0.041667;
  const rowOf = new Int32Array(active);
  for (let i = 0; i < active; i++) rowOf[i] = Math.round(cs[i * 2 + 1] / (pitch / 3));

  // x rank within each canonical row
  const byRow = new Map();
  for (let i = 0; i < active; i++) {
    const list = byRow.get(rowOf[i]);
    if (list) list.push(i); else byRow.set(rowOf[i], [i]);
  }
  const xn = new Float32Array(active);   // 0..1 across its own row
  const spread = new Float32Array(active); // van der Corput of the x rank
  for (const list of byRow.values()) {
    list.sort((a, b) => cs[a * 2] - cs[b * 2]);
    list.forEach((i, rank) => {
      xn[i] = list.length > 1 ? rank / (list.length - 1) : 0.5;
      spread[i] = vanDerCorput(rank);
    });
  }
  const order = Array.from({ length: active }, (_, i) => i);
  order.sort((a, b) => (rowOf[b] - rowOf[a]) || (spread[a] - spread[b]));

  const t = sim.timing;
  for (let r3 = 0; r3 < rows * 3; r3++) {
    const group = order.slice(r3 * cols, r3 * cols + cols);
    group.sort((a, b) => xn[a] - xn[b]);
    const cellRow = Math.floor(r3 / 3);
    const subRow = r3 % 3;
    for (let c = 0; c < group.length; c++) {
      const pixel = group[c];
      const cell = cellRow * cols + c;
      const sx = (cellX[cell] - W / 2) * wpp;
      const sy = (H / 2 - (cellY[cell] + (subRow - 1) * stripe)) * wpp;
      write(pixel, sx, sy, cellHash[cell], t[pixel * 4], t[pixel * 4 + 1], rnd(), t[pixel * 4 + 2], 1);
    }
  }
  // the remainder (fewer cells than pixels) is born inside the proto-orb
  for (let j = used; j < active; j++) write(order[j], cx, cy, rnd(), -1, 2.2 + 1.8 * rnd(), rnd(), 2, 0);
}

/** Base-2 radical inverse: 0, .5, .25, .75, ... */
function vanDerCorput(n) {
  let v = 0, f = 0.5;
  while (n > 0) { v += f * (n & 1); n >>= 1; f *= 0.5; }
  return v;
}

function shuffle(a, rnd) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}
