// The opening's two settings and its switch (SPEC 6). The settings live in
// their own file, `intro-settings.json` in the settings folder, because the
// start sequence rewrites config.json from a copy it read earlier and would
// drop or undo them. This module reads no file: the caller hands it the text.

export const INTRO_SETTINGS_FILE = 'intro-settings.json';

const FILE_VERSION = 1;
const MAX_SHOWN = 40;

/**
 * The splash first, without the film (SPEC 17.2 point 5): the loading page
 * with the song, ending in black, where the light draws back and the name
 * glides to the app's title (SPEC 18). `openingVideo` true plays the film
 * first (the menu's Opening Video); `finaleLight` true ends it in white, as
 * before 2026-11-29 (no menu item, SPEC 11 point 19). The song's switches have no menu items either (SPEC
 * 12.7): `songEffects` (the song seen in the light, the filter that opens
 * with it, the white on the beat) and `songContinues` (the song goes on
 * from start to start); both travel in `init`.
 */
export const DEFAULT_INTRO_PREFS = Object.freeze({
  openingVideo: false,
  openingSound: true,
  finaleLight: false,
  songEffects: true,
  songContinues: true,
});

function defaults() {
  return { ...DEFAULT_INTRO_PREFS };
}

/**
 * Reads the text of `intro-settings.json`. Never throws. A file that is
 * missing, not JSON, not an object or of another version gives the
 * defaults; a field that is missing or not a boolean gives its default, and
 * a field it does not know is ignored. A file without `"version"` counts as
 * version 1 (SPEC 13.3 point 17): somebody who writes only
 * `{"songEffects": false}` gets what they wrote.
 * @param {unknown} text the file's text, or null when there is no file
 * @returns {{ prefs: { openingVideo: boolean, openingSound: boolean, finaleLight: boolean, songEffects: boolean, songContinues: boolean }, error: string|null }}
 */
export function parseIntroPrefs(text) {
  if (text === null || text === undefined)
    return { prefs: defaults(), error: null };
  let raw;
  try {
    raw = JSON.parse(String(text));
  } catch {
    return { prefs: defaults(), error: `${INTRO_SETTINGS_FILE} is not JSON` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      prefs: defaults(),
      error: `${INTRO_SETTINGS_FILE} does not hold an object`,
    };
  }
  const version = Object.hasOwn(raw, 'version') ? raw.version : FILE_VERSION;
  if (version !== FILE_VERSION) {
    // The value as the file has it, cut short: it goes into desktop.log.
    let shown = JSON.stringify(raw.version ?? null) ?? 'null';
    if (shown.length > MAX_SHOWN) shown = `${shown.slice(0, MAX_SHOWN)}…`;
    return {
      prefs: defaults(),
      error: `${INTRO_SETTINGS_FILE} has version ${shown}, not ${FILE_VERSION}`,
    };
  }
  const prefs = defaults();
  for (const key of Object.keys(DEFAULT_INTRO_PREFS)) {
    if (typeof raw[key] === 'boolean') prefs[key] = raw[key];
  }
  return { prefs, error: null };
}

/**
 * The text of `intro-settings.json`: the version and every field, pretty
 * JSON with a final newline. A field that is not a boolean is written as
 * its default.
 * @param {{ openingVideo?: unknown, openingSound?: unknown, finaleLight?: unknown, songEffects?: unknown, songContinues?: unknown }} [prefs]
 * @returns {string}
 */
export function serializeIntroPrefs(prefs = {}) {
  const out = { version: FILE_VERSION };
  for (const [key, fallback] of Object.entries(DEFAULT_INTRO_PREFS)) {
    out[key] = typeof prefs?.[key] === 'boolean' ? prefs[key] : fallback;
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * The text to write at a start when `intro-settings.json` is not there yet
 * (SPEC 13.3 point 17): every switch with its default, so that the owner
 * finds them. A file that is there, even one that cannot be read, is never
 * written over.
 * @param {unknown} text the file's text, or null when there is no file
 * @returns {string|null} the text to write, or null to leave the file alone
 */
export function initialIntroSettings(text) {
  if (text !== null && text !== undefined) return null;
  return serializeIntroPrefs(DEFAULT_INTRO_PREFS);
}

/**
 * What a start does with `intro-settings.json`, from what reading it gave
 * (SPEC 13.3 point 17 and 15 point 10). Only a file that is really missing
 * (the read says ENOENT and nothing at all is at its place, not even a
 * link) is written, for the first time. A file that is there but cannot be
 * read (for a moment: EACCES, EIO, EMFILE; a folder in its place; a link to
 * nothing) is never written over: the defaults hold for this start, the
 * error says why, and `writable` is false, so that the menu's clicks do not
 * write over it either. A file that was read is parsed as before.
 * @param {{ text?: unknown, code?: unknown, entryCode?: unknown }|null} read
 *   text: the file's text when it was read; code: the read's error code;
 *   entryCode: after an ENOENT, the error code of a look at the place itself
 *   (lstat), or null when something is there
 * @returns {{ prefs: ReturnType<typeof defaults>, error: string|null, write: string|null, writable: boolean }}
 *   write: the text to write now, or null; writable: whether the file may
 *   be written later in this run
 */
export function introSettingsAtStart(read) {
  if (typeof read?.text === 'string') {
    const { prefs, error } = parseIntroPrefs(read.text);
    return { prefs, error, write: null, writable: true };
  }
  const code = typeof read?.code === 'string' ? read.code : 'unknown';
  if (code === 'ENOENT' && read?.entryCode === 'ENOENT') {
    return {
      prefs: defaults(),
      error: null,
      write: initialIntroSettings(null),
      writable: true,
    };
  }
  const what =
    code === 'ENOENT' && read?.entryCode === null
      ? 'is a link to a file that is not there'
      : `cannot be read (${code})`;
  return {
    prefs: defaults(),
    error: `${INTRO_SETTINGS_FILE} ${what}: the defaults hold for this start, and the file is not written`,
    write: null,
    writable: false,
  };
}

/**
 * Whether the launch overlay runs at all. On, except in an end-to-end run
 * (`GEV_DESKTOP_E2E=1`) unless `GEV_DESKTOP_INTRO=1` asks for it, and
 * except when `GEV_DESKTOP_INTRO=0`.
 * @param {Record<string, string|undefined>} [env]
 * @returns {boolean}
 */
export function isIntroEnabled(env = {}) {
  const intro = env?.GEV_DESKTOP_INTRO;
  if (intro === '0') return false;
  if (env?.GEV_DESKTOP_E2E === '1') return intro === '1';
  return true;
}

/**
 * The tone of the finale `init` asks for (SPEC 11 point 19): the white one
 * only when the file asks for it (SPEC 18).
 * @param {{ finaleLight?: boolean }} prefs
 * @returns {'light'|'dark'}
 */
export function introFinaleFor(prefs) {
  return prefs?.finaleLight === true ? 'light' : 'dark';
}

/**
 * The song's switches `init` carries (SPEC 12.7): on unless the file says
 * false.
 * @param {{ songEffects?: boolean, songContinues?: boolean }|null} prefs
 * @returns {{ songEffects: boolean, songContinues: boolean }}
 */
export function introSongFor(prefs) {
  return {
    songEffects: prefs?.songEffects !== false,
    songContinues: prefs?.songContinues !== false,
  };
}

/**
 * The overlay's mode from the settings: the film first only when Opening
 * Video is on; otherwise (the default, SPEC 17.2 point 5) straight to the
 * loading page.
 * @param {{ openingVideo?: boolean }} prefs
 * @returns {'video'|'loading'}
 */
export function introModeFor(prefs) {
  return prefs?.openingVideo === true ? 'video' : 'loading';
}
