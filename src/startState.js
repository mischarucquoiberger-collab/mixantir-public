/**
 * How the app opens. Every start of the page (a first start, a later
 * start, a reload) opens on the whole planet over north-east Africa, in the
 * CRT style, with UTILITIES open on the left rail and CCTV open on the right
 * (Cameras stay off), whatever the last session left behind. A link that
 * carries a view (a share link) still opens that view; what it does not carry
 * follows this start. The person can change all of it during a session.
 *
 * The one switch: OWNER_START_ON = false brings back the start the app had
 * before (Cesium's default planet view over North America, Normal, the rail
 * panels as the last session left them, a reload following the live view the
 * address keeps).
 */
export const OWNER_START_ON = true;

/** The default start view. */
export const OWNER_START = Object.freeze({
  view: Object.freeze({ lon: 30.48, lat: 19.85, height: 22995430 }),
  // CRT: the button and the ACTIVE STYLE corner say CRT, the code calls it
  // 'retro' (src/view/index.js STYLE_URL_NAMES).
  style: 'retro',
  openPanels: Object.freeze(['utilities-panel', 'cctv-panel']),
  // The panels the last session left open or closed do not come back.
  restoreStoredPanels: false,
  // A reload opens this start, not the view the address last followed.
  reloadFollowsAddress: false,
});

/** The start the app had before 2026-11-30. */
export const PREVIOUS_START = Object.freeze({
  view: Object.freeze({ lon: -82.5, lat: 35, height: 23000000 }),
  style: 'normal',
  openPanels: Object.freeze([]),
  restoreStoredPanels: true,
  reloadFollowsAddress: true,
});

/** The start in force. */
export const START_STATE = OWNER_START_ON ? OWNER_START : PREVIOUS_START;

let forcedOwnerStart = null;

/**
 * The start the panel, style and address decisions follow: START_STATE,
 * unless a test forced the switch (setOwnerStartOnForTests).
 */
export function startStateInForce() {
  if (forcedOwnerStart === null) return START_STATE;
  return forcedOwnerStart ? OWNER_START : PREVIOUS_START;
}

/**
 * Test seam: force the owner's start on (true) or off (false); anything else
 * goes back to OWNER_START_ON.
 * @param {boolean|null} value
 */
export function setOwnerStartOnForTests(value) {
  forcedOwnerStart = typeof value === 'boolean' ? value : null;
}

/**
 * How a panel starts: `{ open: true }` for a panel the start opens,
 * `{ open: false }` for one it leaves as the markup draws it (whatever the
 * last session stored), or null to restore the stored choice as before.
 * @param {string} panelId
 * @param {typeof START_STATE} [state]
 * @returns {{ open: boolean }|null}
 */
export function startPanelLayout(panelId, state = startStateInForce()) {
  if (state.restoreStoredPanels) return null;
  return { open: state.openPanels.includes(panelId) };
}

/**
 * The style a start applies, or null for none: the start style, unless a
 * share link names its own style or the style is already on.
 * @param {{ style?: string }|null} initialShareState
 * @param {string} activeStyle
 * @param {typeof START_STATE} [state]
 * @returns {string|null}
 */
export function startStyleFor(
  initialShareState,
  activeStyle,
  state = startStateInForce(),
) {
  if (initialShareState?.style || state.style === activeStyle) return null;
  return state.style;
}

/**
 * True when this page load is a reload (the browser's reload, or the Mac
 * app's View > Reload): its address still carries the live view the app wrote
 * there, which is the last session, not a request.
 * @param {{ getEntriesByType?: Function }} [perf]
 */
export function isPageReload(perf = globalThis.performance) {
  try {
    const [entry] = perf?.getEntriesByType?.('navigation') || [];
    return entry?.type === 'reload';
  } catch {
    return false;
  }
}

/**
 * Whether the view a long-form address hash carries opens at start. A share
 * code (`/share/<code>`, or one a host hands in) always opens; a hash opens
 * unless this load is a reload under the owner's start.
 * @param {{ reload?: boolean, state?: typeof START_STATE }} [options]
 */
export function addressHashOpensAtStart({
  reload = isPageReload(),
  state = startStateInForce(),
} = {}) {
  return state.reloadFollowsAddress || !reload;
}
