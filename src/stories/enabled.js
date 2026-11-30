/**
 * The one switch for Mixantir Stories. The owner took Stories off the app
 * (2026-11-30). While it is false nothing leads to Stories: no STORIES
 * button or card, no welcome or scene button, no voice action, no story
 * from an address, and the Stories code is never started. Set it to true
 * and every entry comes back as it was; nothing was deleted. The server
 * keeps a copy for the voice and chat tools (STORIES_ENABLED in
 * server/providers/openai/tools.js): change both; a test fails if they differ.
 */
export const STORIES_ENABLED = false;

let forced = null;

/** Whether this app offers Stories. */
export function storiesEnabled() {
  return forced ?? STORIES_ENABLED;
}

/**
 * Test seam: force Stories on (true) or off (false); anything else goes
 * back to STORIES_ENABLED.
 * @param {boolean|null} value
 */
export function setStoriesEnabledForTests(value) {
  forced = typeof value === 'boolean' ? value : null;
}
