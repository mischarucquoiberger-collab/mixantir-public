// Saved window bounds (R13): what to save, and where to reopen so the window
// is always on a screen. The shell reads and writes `window-state.json`;
// this module only handles the text and the numbers.

export const DEFAULT_SIZE = Object.freeze({ width: 1440, height: 900 });
export const MIN_SIZE = Object.freeze({ width: 480, height: 360 });

// A saved window must show at least this much of itself on some display.
const MIN_VISIBLE = 100;
const FILE_VERSION = 1;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRect(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width > 0 &&
    value.height > 0
  );
}

function toState(raw) {
  if (!isRect(raw)) return null;
  for (const flag of ['maximized', 'fullScreen']) {
    if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') return null;
  }
  return {
    x: Math.round(raw.x),
    y: Math.round(raw.y),
    width: Math.round(raw.width),
    height: Math.round(raw.height),
    maximized: raw.maximized === true,
    fullScreen: raw.fullScreen === true,
  };
}

/**
 * Reads the text of `window-state.json`. Never throws.
 * @param {string} text
 * @returns {{ x: number, y: number, width: number, height: number, maximized: boolean, fullScreen: boolean } | null}
 */
export function parseWindowState(text) {
  if (typeof text !== 'string' || text === '') return null;
  try {
    return toState(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * The text of `window-state.json`.
 * @param {{ x: number, y: number, width: number, height: number, maximized: boolean, fullScreen: boolean }} state
 * @param {number} [now] milliseconds since 1970, recorded as `savedAt`
 * @returns {string}
 */
export function serializeWindowState(
  { x, y, width, height, maximized, fullScreen },
  now = Date.now(),
) {
  const data = {
    version: FILE_VERSION,
    x,
    y,
    width,
    height,
    maximized: maximized === true,
    fullScreen: fullScreen === true,
    savedAt: new Date(now).toISOString(),
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

/**
 * What to save now. The rectangle is always the normal bounds (the size
 * the window has when neither maximized nor full screen). While the page
 * itself is in HTML fullscreen nothing is saved (C5).
 * @param {{ normalBounds: { x: number, y: number, width: number, height: number }, maximized: boolean, fullScreen: boolean, htmlFullScreen: boolean }} input
 * @returns {{ x: number, y: number, width: number, height: number, maximized: boolean, fullScreen: boolean } | null}
 */
export function captureWindowState({
  normalBounds,
  maximized,
  fullScreen,
  htmlFullScreen,
} = {}) {
  if (htmlFullScreen === true) return null;
  if (!isRect(normalBounds)) return null;
  return {
    x: Math.round(normalBounds.x),
    y: Math.round(normalBounds.y),
    width: Math.round(normalBounds.width),
    height: Math.round(normalBounds.height),
    maximized: maximized === true,
    fullScreen: fullScreen === true,
  };
}

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width, height };
}

function workAreas(displays) {
  if (!Array.isArray(displays)) return [];
  return displays.map((display) => display?.workArea).filter(isRect);
}

function clamp(value, low, high) {
  return Math.min(Math.max(value, low), Math.max(low, high));
}

/**
 * Where to open the window. A saved rectangle is used only if it shows at
 * least 100 × 100 px on some display's work area; its size is then limited
 * to that work area and to MIN_SIZE, and it is moved inside that work area
 * if it sticks out. Otherwise DEFAULT_SIZE limited to the primary work area,
 * without x and y (Electron centres it).
 * @param {object|null} saved a state from parseWindowState
 * @param {Array<{ workArea: { x: number, y: number, width: number, height: number } }>} displays first = primary
 * @returns {{ x?: number, y?: number, width: number, height: number, maximized: boolean, fullScreen: boolean }}
 */
export function resolveWindowBounds(saved, displays) {
  const areas = workAreas(displays);
  const state = toState(saved);
  if (state) {
    let best = null;
    let bestArea = 0;
    for (const area of areas) {
      const { width, height } = overlap(state, area);
      if (
        width >= MIN_VISIBLE &&
        height >= MIN_VISIBLE &&
        width * height > bestArea
      ) {
        best = area;
        bestArea = width * height;
      }
    }
    if (best) {
      const width = Math.max(MIN_SIZE.width, Math.min(state.width, best.width));
      const height = Math.max(
        MIN_SIZE.height,
        Math.min(state.height, best.height),
      );
      return {
        x: clamp(state.x, best.x, best.x + best.width - width),
        y: clamp(state.y, best.y, best.y + best.height - height),
        width,
        height,
        maximized: state.maximized,
        fullScreen: state.fullScreen,
      };
    }
  }
  const primary = areas[0];
  return {
    width: primary
      ? Math.min(DEFAULT_SIZE.width, primary.width)
      : DEFAULT_SIZE.width,
    height: primary
      ? Math.min(DEFAULT_SIZE.height, primary.height)
      : DEFAULT_SIZE.height,
    maximized: false,
    fullScreen: false,
  };
}
