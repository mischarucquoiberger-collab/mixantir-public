/**
 * The four sound switches (SPEC 23.2, 24.3 point 9): the app's music, the
 * click sounds, the motion sounds (src/audio/motionSound.js) and Jarvis's
 * voice (off: Jarvis shows his words and says nothing). Kept in
 * localStorage under `mixantir.sound.music`, `mixantir.sound.clicks`,
 * `mixantir.sound.motion` and `mixantir.sound.jarvis`, '1' or '0', on when
 * missing or unreadable. Every change is told with the window event
 * `mixantir:sound-settings`, detail `{ music, clicks, motion, jarvis }`
 * (src/audio/ambience.js, the click sound, the motion sound and Jarvis
 * listen). Imports nothing, never throws.
 */
export const MUSIC_KEY = 'mixantir.sound.music';
export const CLICKS_KEY = 'mixantir.sound.clicks';
export const MOTION_KEY = 'mixantir.sound.motion';
export const JARVIS_KEY = 'mixantir.sound.jarvis';
export const SETTINGS_EVENT = 'mixantir:sound-settings';
/** Asks the click sound (src/audio/clickSound.js) for one click. */
export const CLICK_REQUEST_EVENT = 'mixantir:click-request';

const KEYS = {
  music: MUSIC_KEY,
  clicks: CLICKS_KEY,
  motion: MOTION_KEY,
  jarvis: JARVIS_KEY,
};

function storageOf(window) {
  try {
    return window?.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * The switches as stored: `{ music, clicks, motion, jarvis }`, each on
 * unless '0'.
 */
export function readSoundSettings(window = globalThis) {
  const storage = storageOf(window);
  const read = (key) => {
    try {
      return storage?.getItem(key) !== '0';
    } catch {
      return true;
    }
  };
  return {
    music: read(MUSIC_KEY),
    clicks: read(CLICKS_KEY),
    motion: read(MOTION_KEY),
    jarvis: read(JARVIS_KEY),
  };
}

/**
 * Set one switch ('music', 'clicks', 'motion' or 'jarvis'), keep it, and
 * tell the page. Returns every switch as it is now.
 */
export function writeSoundSetting(window = globalThis, name, on) {
  const key = KEYS[name];
  if (!key) return readSoundSettings(window);
  try {
    storageOf(window)?.setItem(key, on ? '1' : '0');
  } catch {
    // Not kept: it holds for this page.
  }
  const detail = { ...readSoundSettings(window), [name]: Boolean(on) };
  try {
    const Event = window.CustomEvent ?? globalThis.CustomEvent;
    window.dispatchEvent(new Event(SETTINGS_EVENT, { detail }));
  } catch {
    // No events here.
  }
  return detail;
}

/**
 * One click now, as the switches are now: none while the click sounds are
 * off. For a control that sounds its own click (data-click-sound="own"),
 * once it has done what it does. Never throws.
 */
export function requestClick(window = globalThis) {
  try {
    const Event = window.CustomEvent ?? globalThis.CustomEvent;
    window.dispatchEvent(new Event(CLICK_REQUEST_EVENT));
  } catch {
    // No events here.
  }
}
