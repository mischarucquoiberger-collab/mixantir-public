// URL decisions for the app window (D13) and the address bar's jobs (D25).
// Pure functions: no Electron, no file access.

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** D8: the ports a copy of the app or of the web version can be on. */
export const LINK_PORT_RANGE = Object.freeze([4173, 4193]);

/**
 * The one statement the shell runs in the page, after Settings… (D25, T12).
 * It removes `setup=1` from the address once the page has read it.
 */
export const STRIP_SETUP_SCRIPT =
  "(() => { const u = new URL(location.href); if (u.searchParams.get('setup') === '1') { u.searchParams.delete('setup'); history.replaceState(history.state, '', u.href); } })();";

function parseUrl(value, base) {
  if (typeof value !== 'string' || value === '') return null;
  try {
    return base === undefined ? new URL(value) : new URL(value, base);
  } catch {
    return null;
  }
}

function originOf(value) {
  const url = parseUrl(value);
  if (!url) return null;
  const origin = url.origin;
  return origin && origin !== 'null' ? origin : null;
}

function isLoopbackHttp(url) {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

function tailOf(url) {
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The app's origin on a port.
 * @param {number} port
 * @returns {string} `http://localhost:<port>`
 */
export function appOriginFor(port) {
  return `http://localhost:${port}`;
}

/**
 * True only for `http:`, `https:` and `mailto:` addresses: the only ones the
 * app hands to the default browser or mail program.
 * @param {string} url
 * @returns {boolean}
 */
export function isExternalUrlAllowed(url) {
  const parsed = parseUrl(url);
  return parsed !== null && EXTERNAL_PROTOCOLS.has(parsed.protocol);
}

/**
 * Main-frame navigation (D13): the app's own origin stays in the window, an
 * allowed outside address goes to the default browser, anything else is
 * cancelled.
 * @param {string} targetUrl
 * @param {string} appOrigin
 * @returns {'app'|'external'|'deny'}
 */
export function classifyNavigation(targetUrl, appOrigin) {
  const origin = originOf(targetUrl);
  if (origin !== null && origin === originOf(appOrigin)) return 'app';
  return isExternalUrlAllowed(targetUrl) ? 'external' : 'deny';
}

/**
 * `window.open` and `target="_blank"` (D13, C6).
 * @param {string} targetUrl
 * @param {string} appOrigin
 * @returns {'app-window'|'external'|'deny'}
 */
export function classifyWindowOpen(targetUrl, appOrigin) {
  const kind = classifyNavigation(targetUrl, appOrigin);
  return kind === 'app' ? 'app-window' : kind;
}

/**
 * File → Open Link… (D25): accepts a Mixantir address on this Mac and
 * rewrites it to the app's current origin, keeping path, query and hash.
 * @param {string} text
 * @param {{ appOrigin: string, portRange?: readonly [number, number] }} options
 * @returns {{ ok: true, url: string } | { ok: false, reason: 'empty'|'not-gev' }}
 */
export function resolveAppLink(
  text,
  { appOrigin, portRange = LINK_PORT_RANGE } = {},
) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '') return { ok: false, reason: 'empty' };
  const app = parseUrl(appOrigin);
  if (!app || !isLoopbackHttp(app)) return { ok: false, reason: 'not-gev' };

  let url;
  if (/^[/?#]/.test(trimmed)) {
    url = parseUrl(trimmed, `${app.origin}/`);
  } else if (/^(?:localhost|127\.0\.0\.1)(?:[:/?#]|$)/i.test(trimmed)) {
    url = parseUrl(`http://${trimmed}`);
  } else {
    url = parseUrl(trimmed);
  }
  if (!url || !isLoopbackHttp(url) || url.port === '') {
    return { ok: false, reason: 'not-gev' };
  }
  const port = Number(url.port);
  const [low, high] = Array.isArray(portRange) ? portRange : LINK_PORT_RANGE;
  const ownPort = app.port === '' ? 80 : Number(app.port);
  if (port !== ownPort && !(port >= low && port <= high)) {
    return { ok: false, reason: 'not-gev' };
  }
  return { ok: true, url: `${app.origin}${tailOf(url)}` };
}

/**
 * Mixantir → Settings… (D25): the same address with `setup=1` in the
 * query. Path, hash and the other parameters are kept as written; an address
 * that already has `setup=1` is returned unchanged.
 * @param {string} currentUrl
 * @returns {string|null} null when the address cannot be parsed
 */
export function withSetupParam(currentUrl) {
  const url = parseUrl(currentUrl);
  if (!url) return null;
  if (url.searchParams.get('setup') === '1') return currentUrl;
  if (url.searchParams.has('setup')) {
    url.searchParams.set('setup', '1');
  } else {
    // Appending keeps the other parameters byte for byte; URLSearchParams.set
    // would re-encode them (`%20` becomes `+`).
    url.search = url.search ? `${url.search}&setup=1` : '?setup=1';
  }
  return url.href;
}

/**
 * The address to load when the window comes back after a server restart:
 * the previous view on the new origin, or the bare address.
 * @param {string|null|undefined} previousUrl
 * @param {string} appOrigin
 * @returns {string}
 */
export function reopenUrlFor(previousUrl, appOrigin) {
  const app = parseUrl(appOrigin);
  const base = app ? app.origin : String(appOrigin);
  const previous = parseUrl(previousUrl);
  if (!previous || !isLoopbackHttp(previous)) return `${base}/`;
  return `${base}${tailOf(previous)}`;
}

/**
 * Whether an address carries `setup=1` in its query (D25).
 * @param {string|null|undefined} value
 * @returns {boolean}
 */
export function hasSetupParam(value) {
  return parseUrl(value)?.searchParams.get('setup') === '1';
}

/**
 * The address for the main window after a (re)start, and whether the shell
 * must schedule the removal of `setup=1` for it. A restart right after
 * Settings… returns to the Settings panel (`setup=1` kept); the new window
 * then strips the parameter like Settings… does, so it never reaches share
 * links (F23).
 * @param {string|null|undefined} previousUrl the last app address, if any
 * @param {string} appOrigin
 * @param {string} freshUrl the address of a first start
 * @returns {{ url: string, stripSetup: boolean }}
 */
export function reopenTarget(previousUrl, appOrigin, freshUrl) {
  const url = previousUrl ? reopenUrlFor(previousUrl, appOrigin) : freshUrl;
  return { url, stripSetup: hasSetupParam(url) };
}

/**
 * True for the launcher page the app ships (`file:…/src/ui/launcher.html`),
 * the only page the server log window may hold (T16).
 * @param {unknown} url
 * @returns {boolean}
 */
export function isLauncherPageUrl(url) {
  try {
    const parsed = new URL(String(url ?? ''));
    return (
      parsed.protocol === 'file:' &&
      parsed.pathname.endsWith('/src/ui/launcher.html')
    );
  } catch {
    return false;
  }
}

/**
 * The app's own address as Help → Open in Browser (and the launcher's Open
 * in Browser) opens it in the default browser: with `intro=loading`, so
 * that the browser shows the short loading page instead of the opening
 * video a second time (SPEC 11 point 17).
 * @param {string} appOrigin
 * @returns {string}
 */
export function browserUrlFor(appOrigin) {
  const app = parseUrl(appOrigin);
  const base = app ? app.origin : String(appOrigin).replace(/\/+$/, '');
  return `${base}/?intro=loading`;
}

/**
 * A link the context menu's Open Link in Browser hands to the default
 * browser (SPEC 13.3 point 19, section 11 point 17): a link of the app
 * itself gets `intro=loading`, so that the browser shows the short loading
 * page and not the opening video; its path, the other parameters (byte for
 * byte) and the hash are kept. A link that already says `intro=…`, and every
 * other link, go out unchanged.
 * @param {string} url
 * @param {string|null} appOrigin
 * @returns {string}
 */
export function browserLinkFor(url, appOrigin) {
  const link = parseUrl(url);
  const app = originOf(appOrigin);
  if (!link || app === null || link.origin !== app) return url;
  if (link.searchParams.has('intro')) return url;
  link.search = link.search ? `${link.search}&intro=loading` : '?intro=loading';
  return link.href;
}
