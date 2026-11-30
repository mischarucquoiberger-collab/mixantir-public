// The one-time copy of the old app's settings after the rename. The settings
// folder (~/Library/Application Support/<productName>) follows the product
// name, so the renamed app would start with an empty folder: no window
// place, no saved scenes, settings or calibrations of the page. Before the
// app is ready, once, the shell copies a short list of items from the old
// folder into the new one. This module decides; it reads nothing and imports
// nothing (src/shell/settingsCopy.js does the file work).

/** The settings folder of the app before the rename, beside the new one. */
export const OLD_SETTINGS_FOLDER = "God's Eye View";

/**
 * What is copied, in this order, when the old folder has it: the page's own
 * storage (Local Storage, Session Storage, IndexedDB), Chromium's
 * Preferences, and the shell's three files. Never a cache, and never
 * Cookies: they are encrypted with the old app's keychain entry.
 */
export const SETTINGS_COPY_ITEMS = Object.freeze([
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'Preferences',
  'window-state.json',
  'config.json',
  'usb-grants.json',
]);

/**
 * Whether the environment gives the app a test settings folder: the copy
 * is never made then (`GEV_DESKTOP_USER_DATA` set to anything, or E2E mode).
 * @param {Record<string, string|undefined>} env
 * @returns {boolean}
 */
export function hasTestSettingsFolder(env) {
  const userData = env?.GEV_DESKTOP_USER_DATA;
  return (
    env?.GEV_DESKTOP_E2E === '1' ||
    (typeof userData === 'string' && userData !== '')
  );
}

/**
 * The process id in the target of Chromium's `SingletonLock` link
 * (`<host name>-<pid>`), or null.
 * @param {unknown} target
 * @returns {number|null}
 */
export function lockPid(target) {
  if (typeof target !== 'string') return null;
  const match = /-(\d{1,10})$/.exec(target);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

/**
 * The decision. Each fact is asked for only when the ones before it allow a
 * copy, so a test run never looks at the real folders. `newFolderExists`
 * means "exists and holds something": Electron 45 makes the folder, empty,
 * as soon as its path is asked for, so an empty folder counts as missing.
 * `defaultFolder` is false when the settings folder is not the default one
 * beside the old folder (Electron's --user-data-dir switch): such a folder
 * is never filled from the old app's. `isLink` tells a listed item that is
 * a symbolic link: it is left out (the new app would read and write the
 * link's target from then on) and named in `links`.
 * @param {{
 *   testSettingsFolder: boolean,
 *   defaultFolder?: boolean,
 *   newFolderExists: () => boolean,
 *   oldFolderExists: () => boolean,
 *   oldEntries: () => string[],
 *   oldLockTarget: () => string|null,
 *   isAlive: (pid: number) => boolean,
 *   isLink?: (item: string) => boolean,
 * }} facts
 * @returns {{ action: 'copy', items: string[], links?: string[] }
 *   | { action: 'skip', reason: 'test-settings-folder'|'not-default-folder'|'new-folder-exists'|'no-old-folder' }
 *   | { action: 'skip', reason: 'nothing-to-copy', links?: string[] }
 *   | { action: 'skip', reason: 'old-app-running', pid: number }}
 *   links: only when a listed item was left out as a link
 */
export function planSettingsCopy(facts) {
  if (facts.testSettingsFolder)
    return { action: 'skip', reason: 'test-settings-folder' };
  if (facts.defaultFolder === false)
    return { action: 'skip', reason: 'not-default-folder' };
  if (facts.newFolderExists())
    return { action: 'skip', reason: 'new-folder-exists' };
  if (!facts.oldFolderExists())
    return { action: 'skip', reason: 'no-old-folder' };
  const present = new Set(facts.oldEntries());
  const listed = SETTINGS_COPY_ITEMS.filter((item) => present.has(item));
  const isLink =
    typeof facts.isLink === 'function' ? facts.isLink : () => false;
  const links = listed.filter((item) => isLink(item));
  const items = listed.filter((item) => !links.includes(item));
  const withLinks = links.length > 0 ? { links } : {};
  if (items.length === 0)
    return { action: 'skip', reason: 'nothing-to-copy', ...withLinks };
  const pid = lockPid(facts.oldLockTarget());
  if (pid !== null && facts.isAlive(pid))
    return { action: 'skip', reason: 'old-app-running', pid };
  return { action: 'copy', items, ...withLinks };
}

/**
 * The line for desktop.log, or null when there is nothing worth a line (the
 * usual start: the new folder exists, a test folder or another settings
 * folder is in use).
 * @param {{ action: string, reason?: string, items?: string[], pid?: number,
 *   from?: string, ms?: number, item?: string|null, links?: string[] }} result
 * @returns {string|null}
 */
export function describeSettingsCopy(result) {
  if (!result || typeof result !== 'object') return null;
  const links =
    Array.isArray(result.links) && result.links.length > 0
      ? `; links left out: ${result.links.join(', ')}`
      : '';
  if (result.action === 'copied') {
    return `settings-copy copied ${result.items.join(', ')} from ${result.from} ms=${result.ms}${links}`;
  }
  if (result.action === 'failed') {
    const item = result.item ? ` item=${result.item}` : '';
    return `settings-copy failed reason=${result.reason}${item} (nothing kept; the old folder is untouched)`;
  }
  if (result.action === 'skip') {
    if (result.reason === 'old-app-running')
      return `settings-copy skipped reason=old-app-running pid=${result.pid}`;
    if (result.reason === 'nothing-to-copy')
      return `settings-copy skipped reason=nothing-to-copy${links}`;
  }
  return null;
}
