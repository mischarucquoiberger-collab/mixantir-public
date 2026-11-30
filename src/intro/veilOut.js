/**
 * The reveal on an element: white with a soft round hole that opens where
 * the name was (--mx-h, a registered property in intro.css: the browser
 * interpolates it, no script runs per frame), its opacity on the table's
 * curve, and its colour warming over the dark app (the tint's key points).
 * Shared by the web page's own reveal (stage.js) and the page under the
 * Mac overlay (hosts/coverOut.js), so both hosts end alike (SPEC 11.9
 * point 52). `frames` comes from veilOutKeyframes (look.js).
 */
import { EASE_OUT } from './look.js';

export function animateVeilOut(element, frames, { duration, animate }) {
  element.style.setProperty('--mx-h', '0px');
  element.style.maskImage = frames.mask;
  element.style.webkitMaskImage = frames.mask;
  element.style.maskRepeat = 'no-repeat';
  element.style.webkitMaskRepeat = 'no-repeat';
  const run = (keyframes, easing) =>
    animate(element, keyframes, { duration, easing, fill: 'forwards' });
  run(frames.hole, EASE_OUT);
  run(frames.opacity, frames.opacityEasing);
  if (frames.tint) run(frames.tint, 'linear');
}
