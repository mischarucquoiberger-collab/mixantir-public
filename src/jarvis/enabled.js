/**
 * The one switch for Jarvis (SPEC 24.3, decision 9). While it is false the
 * app is exactly as it was before Jarvis: no entrance, no orb, no dock
 * button, the field's old sentence, the music's old rules. Set it to true and
 * every part comes back; nothing else needs to change. The server can still
 * say no at page start (GET /api/jarvis/status, `enabled` false), which
 * turns Jarvis off for that page in the same way.
 */
export const JARVIS_ENABLED = true;

let forced = null;

/** Whether this app offers Jarvis. */
export function jarvisEnabled() {
  return forced ?? JARVIS_ENABLED;
}

/**
 * Test seam: force Jarvis on (true) or off (false); anything else goes back
 * to JARVIS_ENABLED.
 * @param {boolean|null} value
 */
export function setJarvisEnabledForTests(value) {
  forced = typeof value === 'boolean' ? value : null;
}
