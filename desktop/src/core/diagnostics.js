// The text for Help → Copy Diagnostics (T16): a short, key-free description
// of the app's state that a non-programmer can paste into a message. It
// takes no environment and reads nothing, so it can only print what it is
// given; every line passes the mask it is handed (D27).

/** The fields, in the order they are printed. */
export const DIAGNOSTIC_FIELDS = Object.freeze([
  'appVersion',
  'electron',
  'chrome',
  'macos',
  'mode',
  'port',
  'preferredPort',
  'runtime',
  'node',
  'projectRoot',
  'projectVersion',
  'logsDir',
  'lastFailure',
]);

const NONE = 'none';

function formatValue(value) {
  if (value === null || value === undefined) return NONE;
  let text;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean')
    text = String(value);
  else {
    try {
      text = JSON.stringify(value) ?? '';
    } catch {
      text = '';
    }
  }
  // One line per field, whatever the value holds.
  text = text.replace(/[\r\n]+/g, ' ').trim();
  return text === '' ? NONE : text;
}

/**
 * One `name: value` line per entry of DIAGNOSTIC_FIELDS, in that order;
 * `none` for a missing or null value; each line through `redact`. A line the
 * mask fails on is printed as `<name>: withheld`.
 * @param {Record<string, unknown>} info
 * @param {(line: string) => string} [redact]
 * @returns {string} the lines joined by '\n', without a final newline
 */
export function buildDiagnostics(info, redact = (line) => line) {
  const source = info && typeof info === 'object' ? info : {};
  return DIAGNOSTIC_FIELDS.map((name) => {
    const value = Object.hasOwn(source, name) ? source[name] : undefined;
    const line = `${name}: ${formatValue(value)}`;
    try {
      return String(redact(line)).replace(/[\r\n]+/g, ' ');
    } catch {
      return `${name}: withheld`;
    }
  }).join('\n');
}

/** The box shown after a copy (not in E2E mode). */
export const COPIED_MESSAGE = Object.freeze({
  type: 'info',
  message: 'Diagnostics copied',
  detail:
    'A short description of the app is on the clipboard: versions, port, folder and the last problem. It contains no keys. Paste it into a message to whoever is helping you.',
  buttons: ['OK'],
});

/** The box shown when the masks could not be loaded (not in E2E mode). */
export const UNAVAILABLE_MESSAGE = Object.freeze({
  type: 'warning',
  message: 'Diagnostics are not available',
  detail:
    'The app could not prepare its description safely, so nothing was copied. Quit and open the app again, then try once more.',
  buttons: ['OK'],
});

/**
 * Help → Copy Diagnostics. Without a mask (`redact` not a function) nothing
 * is copied or written: `note diagnostics-unavailable` is logged and,
 * outside E2E mode, a small box says so. Outside E2E mode the text goes to the clipboard
 * and a small box says so; in E2E mode (D23) nothing is copied or shown:
 * the text goes to a file (`writeFile`) and `note diagnostics-written` is
 * logged.
 * @param {{ info: Record<string, unknown>, redact: (line: string) => string, e2e?: boolean,
 *   writeFile: (text: string) => boolean, writeClipboard: (text: string) => void,
 *   showMessage?: (options: object) => Promise<unknown>, log?: (line: string) => void }} options
 * @returns {Promise<'file'|'clipboard'|'failed'|'unavailable'>}
 */
export async function copyDiagnostics({
  info,
  redact,
  e2e = false,
  writeFile,
  writeClipboard,
  showMessage = async () => {},
  log = () => {},
}) {
  if (typeof redact !== 'function') {
    log('note diagnostics-unavailable');
    if (!e2e) {
      try {
        await showMessage({ ...UNAVAILABLE_MESSAGE });
      } catch {
        // nothing was copied; the box is only an explanation
      }
    }
    return 'unavailable';
  }
  const text = buildDiagnostics(info, redact);
  if (e2e) {
    if (writeFile(`${text}\n`) === false) {
      log('note diagnostics-not-written');
      return 'failed';
    }
    log('note diagnostics-written');
    return 'file';
  }
  writeClipboard(text);
  log('note diagnostics-copied');
  try {
    await showMessage({ ...COPIED_MESSAGE });
  } catch {
    // the text is copied; the box is only a confirmation
  }
  return 'clipboard';
}
