// User settings, build info, and the choice of project folder, port and Node
// runtime (D22, D24). This module reads no file at all: the caller hands it
// the texts and objects, and the project folder is checked by the server
// child (D4).
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const DEFAULT_PORT = 4173;
export const PROJECT_PACKAGE_NAME = 'gods-eye-view';
// D24. 'system' = the Node that built the app, when usable; 'builtin' = Electron's own.
export const DEFAULT_RUNTIME = 'system';

const RUNTIMES = new Set(['system', 'builtin']);
const MIN_PORT = 1024;
const MAX_PORT = 65535;

function isAbsolutePath(value) {
  return typeof value === 'string' && value !== '' && path.isAbsolute(value);
}

function isPort(value) {
  return Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT;
}

function parsePortText(value) {
  if (typeof value !== 'string' || !/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return isPort(port) ? port : null;
}

function isRuntime(value) {
  return typeof value === 'string' && RUNTIMES.has(value);
}

function sanitizeConfig(raw) {
  const config = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return config;
  if (isAbsolutePath(raw.projectRoot)) config.projectRoot = raw.projectRoot;
  if (isPort(raw.port)) config.port = raw.port;
  if (isRuntime(raw.runtime)) config.runtime = raw.runtime;
  if (isAbsolutePath(raw.nodePath)) config.nodePath = raw.nodePath;
  return config;
}

/**
 * Parses the text of `config.json` and keeps only the known, valid fields.
 * Never throws.
 * @param {string} text
 * @returns {{ config: { projectRoot?: string, port?: number, runtime?: 'system'|'builtin', nodePath?: string }, error: string|null }}
 */
export function parseUserConfig(text) {
  let raw;
  try {
    raw = JSON.parse(String(text));
  } catch {
    return { config: {}, error: 'config.json is not valid JSON' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { config: {}, error: 'config.json does not hold a JSON object' };
  }
  return { config: sanitizeConfig(raw), error: null };
}

/**
 * Turns settings into the text of `config.json`: the known, valid fields as
 * pretty JSON with a final newline.
 * @param {object} config
 * @returns {string}
 */
export function serializeUserConfig(config) {
  return `${JSON.stringify(sanitizeConfig(config), null, 2)}\n`;
}

/**
 * Decides which project folder, port and runtime to use, and reads the
 * test-only switches (D22, D23, D24).
 * @param {{ env?: object, userConfig?: object, buildInfo?: object, devFallbackRoot?: string|null }} [input]
 * @returns {{ projectRoot: string|null, projectRootSource: 'env'|'user-config'|'build'|'dev'|'none',
 *   port: number, portSource: 'env'|'user-config'|'default',
 *   runtime: 'system'|'builtin', runtimeSource: 'env'|'user-config'|'default',
 *   nodePath: string|null, nodeRange: string|null,
 *   viteCacheDir: string|null, downloadDir: string|null, e2e: boolean }}
 */
export function resolveSettings({
  env = {},
  userConfig = {},
  buildInfo = {},
  devFallbackRoot = null,
} = {}) {
  const e = env ?? {};
  const user = sanitizeConfig(userConfig ?? {});
  const build = buildInfo && typeof buildInfo === 'object' ? buildInfo : {};

  let projectRoot = null;
  let projectRootSource = 'none';
  if (isAbsolutePath(e.GEV_DESKTOP_PROJECT_ROOT)) {
    projectRoot = e.GEV_DESKTOP_PROJECT_ROOT;
    projectRootSource = 'env';
  } else if (user.projectRoot) {
    projectRoot = user.projectRoot;
    projectRootSource = 'user-config';
  } else if (isAbsolutePath(build.projectRoot)) {
    projectRoot = build.projectRoot;
    projectRootSource = 'build';
  } else if (isAbsolutePath(devFallbackRoot)) {
    projectRoot = devFallbackRoot;
    projectRootSource = 'dev';
  }

  let port = DEFAULT_PORT;
  let portSource = 'default';
  const envPort = parsePortText(e.GEV_DESKTOP_PORT);
  if (envPort !== null) {
    port = envPort;
    portSource = 'env';
  } else if (user.port) {
    port = user.port;
    portSource = 'user-config';
  }

  let runtime = DEFAULT_RUNTIME;
  let runtimeSource = 'default';
  if (isRuntime(e.GEV_DESKTOP_RUNTIME)) {
    runtime = e.GEV_DESKTOP_RUNTIME;
    runtimeSource = 'env';
  } else if (user.runtime) {
    runtime = user.runtime;
    runtimeSource = 'user-config';
  }

  const node = build.node && typeof build.node === 'object' ? build.node : {};
  const nodePath =
    user.nodePath ?? (isAbsolutePath(node.path) ? node.path : null);
  const nodeRange =
    typeof node.engines === 'string' && node.engines.trim() !== ''
      ? node.engines
      : null;

  return {
    projectRoot,
    projectRootSource,
    port,
    portSource,
    runtime,
    runtimeSource,
    nodePath,
    nodeRange,
    viteCacheDir: isAbsolutePath(e.GEV_DESKTOP_VITE_CACHE_DIR)
      ? e.GEV_DESKTOP_VITE_CACHE_DIR
      : null,
    downloadDir: isAbsolutePath(e.GEV_DESKTOP_DOWNLOAD_DIR)
      ? e.GEV_DESKTOP_DOWNLOAD_DIR
      : null,
    e2e: e.GEV_DESKTOP_E2E === '1',
  };
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;
const COMPARATOR_PATTERN = /^(>=|<=|>|<|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function parseRange(range) {
  if (typeof range !== 'string' || range.trim() === '') return null;
  const alternatives = [];
  for (const alternative of range.split('||')) {
    const parts = alternative.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return null;
    const comparators = [];
    for (const part of parts) {
      const match = COMPARATOR_PATTERN.exec(part);
      if (!match) return null;
      comparators.push({
        op: match[1] ?? '=',
        version: [
          Number(match[2]),
          Number(match[3] ?? 0),
          Number(match[4] ?? 0),
        ],
      });
    }
    alternatives.push(comparators);
  }
  return alternatives;
}

function holds({ op, version }, actual) {
  const order = compareVersions(actual, version);
  switch (op) {
    case '>=':
      return order >= 0;
    case '>':
      return order > 0;
    case '<=':
      return order <= 0;
    case '<':
      return order < 0;
    default:
      return order === 0;
  }
}

/**
 * Whether a Node version satisfies an `engines.node` range written with
 * `||`, spaces and the comparators `>=`, `>`, `<=`, `<`, `=`. Any other
 * syntax, an empty range or an unparsable version gives false.
 * @param {string} version
 * @param {string} range
 * @returns {boolean}
 */
export function satisfiesNodeRange(version, range) {
  const match = VERSION_PATTERN.exec(String(version ?? '').trim());
  if (!match) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const alternatives = parseRange(range);
  if (!alternatives) return false;
  return alternatives.some((comparators) =>
    comparators.every((comparator) => holds(comparator, actual)),
  );
}

/**
 * Decides which Node runs the server child (D24). Never throws.
 * @param {{ runtime?: string, nodePath?: string|null, nodeRange?: string|null }} wanted
 * @param {{ execFileImpl?: Function, timeoutMs?: number }} [options]
 * @returns {Promise<{ kind: 'system', execPath: string, version: string }
 *   | { kind: 'builtin', version: null, reason: 'chosen'|'no-node-recorded'|'node-not-runnable'|'node-version-outside-range' }>}
 */
export async function resolveRuntime(wanted, options) {
  const { runtime, nodePath, nodeRange } = wanted ?? {};
  const { execFileImpl = promisify(execFile), timeoutMs = 3000 } =
    options ?? {};
  const builtin = (reason) => ({ kind: 'builtin', version: null, reason });
  if (runtime === 'builtin') return builtin('chosen');
  if (!nodePath) return builtin('no-node-recorded');
  let stdout;
  try {
    ({ stdout } = await execFileImpl(nodePath, ['--version'], {
      timeout: timeoutMs,
      cwd: os.homedir(),
    }));
  } catch {
    return builtin('node-not-runnable');
  }
  const match = /^v(\d+\.\d+\.\d+)$/.exec(String(stdout ?? '').trim());
  if (!match) return builtin('node-not-runnable');
  const version = match[1];
  let fits;
  try {
    fits = satisfiesNodeRange(version, nodeRange);
  } catch {
    fits = false;
  }
  if (!fits) return builtin('node-version-outside-range');
  return { kind: 'system', execPath: nodePath, version };
}
