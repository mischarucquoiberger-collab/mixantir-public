// CPU-side curves of the 5 s intro. Like the grains, every value here is a pure
// function of intro time, so ?freeze= renders any moment exactly.
import { T_IGNITE, T_END } from "./shaders.js";

export const INTRO_END = T_END;
export const UI_FADE_START = 4.95;
export const UI_FADE_END = 5.6;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * @param {number} t intro seconds
 * @param {number} restBloom bloom strength of the live orb, for a seamless hand-off
 */
export function introCurves(t, restBloom) {
  // bloom: low on the crisp field, rising through the flight, peaking at ignition
  let bloom;
  if (t < 0.6) bloom = 0.05;
  else if (t < 4.1) bloom = lerp(0.05, 0.3, smooth(0.6, 4.0, t));
  else if (t < T_IGNITE) bloom = lerp(0.3, 0.42, smooth(4.1, T_IGNITE, t));
  else {
    const s = t - T_IGNITE;
    const peak = 1.25;
    bloom = s < 0.06 ? lerp(0.42, peak, s / 0.06) : lerp(restBloom, peak, Math.exp(-(s - 0.06) * 5.5));
  }

  // ignition flash and the shock ring
  const s = t - T_IGNITE;
  const flash = s >= 0 ? Math.exp(-s * 11) * smooth(0, 0.02, s) : 0;
  const ringT = s / 0.62;                       // the ring crosses the screen in about 0.6 s
  const ringOn = s >= 0 && ringT <= 1.15;
  const ring = ringOn ? { t: ringT, intensity: (1 - smooth(0.55, 1.15, ringT)) * smooth(0, 0.04, s) } : null;

  // chromatic aberration: a touch at rest, more while grains fly fast
  // (kept tiny on the field: at the corners it would smear the sub-pixel stripes)
  const ca = 0.0007 + 0.0035 * smooth(0.9, 2.5, t) * (1 - smooth(4.2, 4.9, t)) + 0.004 * flash;

  // exposure dips as the knot concentrates, so it reads as a point not a blob
  const exposure = 1.0 - 0.45 * smooth(3.9, T_IGNITE, t) * (1 - smooth(T_IGNITE, T_IGNITE + 0.35, t));

  const ui = smooth(UI_FADE_START, UI_FADE_END, t);
  return { bloom, flash, ring, ca, exposure, ui };
}
