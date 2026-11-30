/**
 * The end of the white cover under the Mac overlay (data-mx-handoff="go"),
 * the way the web page ends its own finale: the hole opening from the name,
 * the tint and the table's opacity curve (SPEC 11.9 point 52). Loaded by
 * ./page.js only when a white cover comes, so the always-loaded part stays
 * tiny. The frame is not on the page any more: its place comes from the
 * window's size by the same cover rule.
 */
import lookTable from '../data/look.json' with { type: 'json' };
import {
  frameMapping,
  normalizeLook,
  veilGeometry,
  veilOutKeyframes,
} from '../look.js';
import { animateVeilOut } from '../veilOut.js';

const look = normalizeLook(lookTable);

/**
 * @param {HTMLElement} element the cover
 * @param {Window} window
 * @param {number} duration ms
 * @returns {boolean} false: nothing was started (the caller fades evenly)
 */
export function coverOut(element, window, duration) {
  const veilOut = look.finale.veilOut;
  if (
    !veilOut ||
    !window.CSS?.registerProperty ||
    typeof element.animate !== 'function'
  )
    return false;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const geometry = veilGeometry(
    veilOut,
    frameMapping(w, h, look.frame),
    { w, h },
    look.frame,
  );
  animateVeilOut(element, veilOutKeyframes(veilOut, geometry), {
    duration,
    animate(target, keyframes, options) {
      const animation = target.animate(keyframes, options);
      animation.finished?.catch?.(() => {});
      return animation;
    },
  });
  return true;
}
