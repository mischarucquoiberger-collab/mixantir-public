/**
 * What the web page does the moment the opening's root has gone, whichever
 * way it went (the end of the white or of a plain fade, the end of the Mac
 * overlay's cover, giving up): the app as it would be without an opening.
 * - The first-run card, held out of sight while the root was there
 *   (intro.css), fades in over 0.4 s (SPEC 11.9 point 51, 13.1 point 1).
 * - The keyboard focus comes back (SPEC 13.1 point 11a): while the root was
 *   shown the app's part of the page was inert, so the card's own focus
 *   call, made under the cover, was lost and Enter did nothing. When the
 *   focus is on nothing and the card is up, its main button gets it; a
 *   surface of the app that holds the focus keeps it (and one that took
 *   the screen hides the card, which then is not up).
 * Imports nothing, never throws.
 */
export const WELCOME_IN_MS = 400;

/** The first-run card comes in now that nothing covers it. */
export function welcomeIn(document, ms = WELCOME_IN_MS) {
  try {
    for (const element of document.querySelectorAll(
      '[data-gev-view="welcome"] > *',
    ))
      element
        .animate?.([{ opacity: 0 }, { opacity: 1 }], {
          duration: ms,
          easing: 'ease-out',
        })
        ?.finished?.catch?.(() => {});
  } catch {
    // Shown at once.
  }
}

/**
 * The focus is on nothing and the first-run card is up: its main button
 * gets it (as the card itself would have done). True when it did.
 */
export function focusApp(document) {
  try {
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement
    )
      return false;
    const card = document.getElementById('first-run-launcher');
    const button = card?.querySelector('[data-first-run-primary]');
    if (
      !button ||
      card.hidden ||
      !card.classList.contains('visible') ||
      card.getAttribute('aria-hidden') === 'true' ||
      button.disabled
    )
      return false;
    const style = document.defaultView?.getComputedStyle?.(card);
    if (style && (style.display === 'none' || style.visibility === 'hidden'))
      return false;
    button.focus({ preventScroll: true });
    return document.activeElement === button;
  } catch {
    return false;
  }
}

/** Both, right after the root was removed. */
export function revealApp(document) {
  if (!document) return;
  welcomeIn(document);
  focusApp(document);
}
