/**
 * Holds the app's heavy start (the 3D engine's import and the views'
 * mounts happen when the application is created) until the opening's
 * video is over, so that it cannot make the video stutter.
 *
 * With no gate (<html data-mx-gate> absent, or anything but `closed`) the
 * start runs at once, synchronously, exactly as without an opening. Else
 * it runs when the attribute stops being `closed` (the intro host opens it
 * at the takeover or skip; flags.js's failsafe opens it too), and by
 * itself after `limitMs`.
 */

export const GATE_LIMIT_MS = 60000;

/**
 * @param {Document} document
 * @param {() => void} start
 * @param {{ limitMs?: number }} [options]
 * @returns {boolean} whether the start ran at once
 */
export function bootGate(document, start, { limitMs = GATE_LIMIT_MS } = {}) {
  const html = document.documentElement;
  if (html.getAttribute('data-mx-gate') !== 'closed') {
    start();
    return true;
  }
  const view = document.defaultView;
  let started = false;
  let timer = null;
  const observer = new view.MutationObserver(() => {
    if (html.getAttribute('data-mx-gate') !== 'closed') open();
  });
  function open() {
    if (started) return;
    started = true;
    observer.disconnect();
    view.clearTimeout(timer);
    start();
  }
  observer.observe(html, {
    attributes: true,
    attributeFilter: ['data-mx-gate'],
  });
  timer = view.setTimeout(() => {
    html.setAttribute('data-mx-gate', 'open');
    open();
  }, limitMs);
  return false;
}
