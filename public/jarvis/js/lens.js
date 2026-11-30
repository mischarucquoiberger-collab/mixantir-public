// The lens: depth of field with square bokeh, from the Blender camera's numbers
// (orb.json `lens`, no file). Optional: a missing or bad section leaves the page
// exactly as it was (the shader's LENS code is not even compiled).

/**
 * @typedef {{ focalLengthMm: number, fStop: number, cameraDistance: number, focusDistance: number,
 *   sensorWidthMm?: number, blades?: number, rotationDeg?: number }} LensSection
 * @typedef {{ on: true, fStop: number, focusDistance: number, cameraDistance: number,
 *   focalLengthMm: number, k: number }} Lens
 */

/**
 * Validate the `lens` section and precompute its constant.
 *
 * The rule (contract 4.4). For a grain whose depth along the view axis is `z`
 * (orb units: 1 = the shell's radius; after the orb's rotation; toward the
 * viewer positive):
 *
 *     f     = focalLengthMm / 1000                                   metres = orb units
 *     d     = cameraDistance - z                                     orb units
 *     K     = f * cameraDistance / (fStop * (focusDistance - f))     dimensionless
 *     cocPx = radiusPx * K * |d - focusDistance| / d                 blur diameter, CSS px
 *     side  = sqrt(grain^2 + cocPx^2)                                square edge, CSS px
 *     light = light * grain^2 / side^2                               same energy
 *
 * `radiusPx` is the shell's radius on screen (CSS px), so the blur is a fixed
 * share of the orb's size: a fraction of a pixel on the small orb. K is the
 * circle of confusion on the sensor, f^2 |d - F| / (N d (F - f)), divided by
 * the image of one orb unit at the camera distance, f / D (thin lens, D >> f).
 *
 * @param {unknown} s the manifest's `lens` section
 * @returns {{ lens: Lens | null, reason: string }}
 */
export function readLens(s) {
  if (s === undefined || s === null) return { lens: null, reason: "no-section" };
  const num = (k) => (s && typeof s === "object" && Number.isFinite(s[k]) ? s[k] : NaN);
  if (typeof s !== "object" || s.version !== 1) return { lens: null, reason: "bad-version" };
  const focalLengthMm = num("focalLengthMm"), fStop = num("fStop");
  const cameraDistance = num("cameraDistance"), focusDistance = num("focusDistance");
  const f = focalLengthMm / 1000;
  if (!(focalLengthMm > 0 && fStop > 0 && cameraDistance > 3 && focusDistance > f + 0.01)) {
    return { lens: null, reason: "bad-numbers" };
  }
  const k = (f * cameraDistance) / (fStop * (focusDistance - f));
  return { lens: { on: true, fStop, focusDistance, cameraDistance, focalLengthMm, k }, reason: "ok" };
}

/**
 * The small orb (a shell radius up to about 50 CSS px: the dock and the talk
 * boxes of 80 to 184 px) keeps its crisp jewel exactly: at those sizes the blur
 * is one to four device px on the near and far dust only, which rounds a 1-px
 * speck up to a dim 2- to 4-px square, and under a third of a px on the shell.
 * So the depth of field comes in with the orb's size: exactly 0 at LENS_FROM_PX
 * and below (the shader then skips the lens entirely), all of it from LENS_FULL_PX (the large orb's
 * level of detail starts there too), a smoothstep of log(radius) between.
 */
export const LENS_FROM_PX = 56;
export const LENS_FULL_PX = 110;

/** @param {number} radiusPx shell radius, CSS px @returns {number} 0..1 */
export function lensGain(radiusPx) {
  const x = Math.min(1, Math.max(0, Math.log(radiusPx / LENS_FROM_PX) / Math.log(LENS_FULL_PX / LENS_FROM_PX)));
  return x * x * (3 - 2 * x);
}

/**
 * The lens's per-frame uniform: x = radiusPx * K * lensGain(radiusPx) (CSS px of
 * blur per unit of |d - F| / d), y = cameraDistance, z = focusDistance.
 * @param {Lens} lens @param {number} radiusPx @param {{ set(x: number, y: number, z: number): unknown }} out
 */
export function lensUniform(lens, radiusPx, out) {
  out.set(radiusPx * lens.k * lensGain(radiusPx), lens.cameraDistance, lens.focusDistance);
  return out;
}
