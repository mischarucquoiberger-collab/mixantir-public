// The server child's environment (D5): the app's own environment minus the
// names the app owns or that must never reach the server, with the usual tool
// folders appended to PATH. Nothing is added from .env.

export const REMOVED_ENV = Object.freeze([
  'HOST',
  'PORT',
  'GEV_LAUNCHER',
  'GEV_KEY_SETUP_EXTERNAL_KEYS',
]);

const REMOVED_PREFIX = 'GEV_DESKTOP_';
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/**
 * Folders a Finder launch lacks on its PATH (D5).
 * @param {string} home
 * @returns {string[]}
 */
export function extraPathDirs(home) {
  return ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];
}

/**
 * Builds the server child's environment. The input is not changed.
 * @param {Record<string, string|undefined>} parentEnv
 * @param {{ home: string }} options
 * @returns {Record<string, string>}
 */
export function buildServerEnv(parentEnv, { home }) {
  const env = {};
  for (const [name, value] of Object.entries(parentEnv ?? {})) {
    if (REMOVED_ENV.includes(name) || name.startsWith(REMOVED_PREFIX)) continue;
    if (value === undefined) continue;
    env[name] = value;
  }
  const base =
    typeof env.PATH === 'string' && env.PATH !== '' ? env.PATH : SYSTEM_PATH;
  const parts = base.split(':');
  for (const dir of extraPathDirs(home)) {
    if (!parts.includes(dir)) parts.push(dir);
  }
  env.PATH = parts.join(':');
  return env;
}
