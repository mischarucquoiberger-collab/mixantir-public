// End-to-end checks against the dev, built or installed app (T14, T15, T16).
// The default run is every phase but `finder` and `intro` (50 checks on this
// Mac; the opening stays off in it); `--only intro` runs the opening's own
// checks (SPEC 6) with GEV_DESKTOP_INTRO=1; `--finder-real` adds T15's
// `finder.real` to the finder phase (it may put the macOS question about the
// Desktop folder on the screen: a boss decision).
//
// Run by system Node: node scripts/e2e.mjs [--app packaged|dev|installed]
//   [--app-path <bundle>] [--only <phase,…>] [--checks <check,…>] [--keep]
//   [--port <n>] [--finder-real] [--keep-screen] [--debug-ports <a>-<b>]
// `--debug-ports` takes every launch's debugging port from that range (the
// first free one, in turn) instead of any free port the system gives.
// `--checks` runs only the groups of launches that hold one of the named
// checks (a group's checks share their launches, so a group runs whole);
// every other check is reported as skipped. `--keep-screen` is for a Mac
// somebody is working at: the one check that takes the screen,
// caps.fullscreen (macOS full screen for about a second, which takes the
// screen and the keyboard and leaves the person's own full-screen app no
// longer in front), is reported as skipped with that reason, and every
// other check runs (SPEC 15 point 14).
//
// Stopping (D28): an app this script started is stopped through its own
// ChildProcess handle. A pid read from a log, or found by `pgrep -f <run
// folder>` at clean-up, is used only after `ps` shows a command line that
// contains this run's folder. Nothing is ever stopped by name or pattern.
// SIGINT, SIGTERM and SIGHUP run the same clean-up before the script exits.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { DIAGNOSTIC_FIELDS } from '../src/core/diagnostics.js';
import { isPortFree } from '../src/core/ports.js';
import { probeServer } from '../src/core/probe.js';
import { PERMISSION_HINT } from '../src/core/startup.js';
import { createFakeProject } from '../test/helpers/fakeProject.js';
import { cdHash, installedAppCandidates } from './install-app.mjs';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));

export const DESK = path.resolve(HERE, '..');
export const PROJECT = path.resolve(HERE, '../..');
export const RUN_PREFIX = 'gev-desktop-e2e-';
export const PHASES = Object.freeze([
  'boot',
  'caps',
  'persist',
  'recover',
  'attach',
  'fallback',
  'runtime',
  'extras',
  'final',
  'finder',
  'intro',
]);

/** Phases that run only when --only names them. */
export const OPT_IN_PHASES = Object.freeze(['finder', 'intro']);
export const SEED_WINDOW_STATE = Object.freeze({
  x: 120,
  y: 140,
  width: 1111,
  height: 777,
  maximized: false,
  fullScreen: false,
});
export const APP_NAME = 'Mixantir';

/**
 * Names of globals a shell could add to the page (the check boot.no-globals
 * and rule D12 forbid them). Built from APP_NAME, so that the product's
 * name stands only where a person reads it (SPEC 13.3 point 21).
 */
export const SHELL_GLOBAL_PATTERN = new RegExp(
  `mx|${APP_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|intro|gev.?desktop|electron`,
  'i',
);

const DEFAULT_PORT = 4341;
const PAGE_READY_MS = 180_000;
const DEBUG_PORT_MS = 30_000;
const ORIGIN_MS = 120_000;
const STOP_MS = 15_000;
const ACTION_MS = 15_000;
const TREE_CHANGE =
  /restarting server|server restarted|hmr update|optimized dependencies changed/i;
const PAGE_RELOAD = /page reload\s+(\S+)/i;
const REPLACED_PAGE =
  /Execution context was destroyed|Cannot find context|Target closed|detached Frame|Session closed|frame was detached/i;

// ---------------------------------------------------------------------------
// Options, output, small helpers.

/**
 * Parses the command line.
 * @param {string[]} argv
 * @returns {{ app: 'packaged'|'dev'|'installed', appPath: string|null, only: string[]|null,
 *   checks: string[]|null, keep: boolean, port: number, finderReal: boolean,
 *   keepScreen: boolean, debugPorts: [number, number]|null }}
 */
export function parseArgs(argv) {
  const options = {
    app: 'packaged',
    appPath: null,
    only: null,
    checks: null,
    keep: false,
    port: DEFAULT_PORT,
    finderReal: false,
    keepScreen: false,
    debugPorts: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === '--app') {
      const kind = value();
      if (!['packaged', 'dev', 'installed'].includes(kind))
        throw new Error(`--app must be packaged, dev or installed`);
      options.app = kind;
    } else if (arg === '--app-path') options.appPath = path.resolve(value());
    else if (arg === '--only') {
      const names = value()
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
      for (const name of names) {
        if (!PHASES.includes(name)) throw new Error(`unknown phase ${name}`);
      }
      options.only = names;
    } else if (arg === '--checks') {
      const names = value()
        .split(',')
        .map((name) => name.trim());
      for (const name of names) {
        if (!/^[a-z]+\.[a-z0-9-]+$/.test(name))
          throw new Error(`--checks: not a check name: "${name}"`);
      }
      options.checks = names;
    } else if (arg === '--keep') options.keep = true;
    else if (arg === '--port') {
      const port = Number(value());
      if (!Number.isInteger(port) || port < 1024 || port > 65530)
        throw new Error('--port must be an integer from 1024 to 65530');
      options.port = port;
    } else if (arg === '--finder-real') options.finderReal = true;
    else if (arg === '--keep-screen') options.keepScreen = true;
    else if (arg === '--debug-ports') {
      const m = /^(\d+)-(\d+)$/.exec(value());
      const range = m ? [Number(m[1]), Number(m[2])] : null;
      if (!range || range[0] < 1024 || range[1] > 65530 || range[0] > range[1])
        throw new Error(
          '--debug-ports must be <from>-<to>, from 1024 to 65530, from <= to',
        );
      options.debugPorts = range;
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/** Why `--keep-screen` leaves a check out (SPEC 15 point 14). */
export const KEEP_SCREEN_REASON = 'takes the screen; left out by --keep-screen';

/** The checks that take the screen and the keyboard from whoever works. */
const SCREEN_TAKING_CHECKS = Object.freeze(['caps.fullscreen']);

/**
 * The skip hook of a check that takes the screen: its reason under
 * `--keep-screen`, else null (the check runs).
 * @param {string} name
 * @param {{ keepScreen?: boolean }} options
 * @returns {string|null}
 */
export function keepScreenSkip(name, options) {
  return options?.keepScreen === true && SCREEN_TAKING_CHECKS.includes(name)
    ? KEEP_SCREEN_REASON
    : null;
}

/** Counts and prints check results: `ok`, `FAIL` and `skip` lines. */
export function createReport(write = (line) => console.log(line)) {
  const totals = { passed: 0, failed: 0, skipped: 0 };
  return {
    totals,
    ok(name, detail = '') {
      totals.passed += 1;
      write(`ok ${name}${detail ? ` (${detail})` : ''}`);
    },
    fail(name, reason) {
      totals.failed += 1;
      write(`FAIL ${name}: ${reason}`);
    },
    skip(name, reason) {
      totals.skipped += 1;
      write(`skip ${name} (${reason})`);
    },
    note(text) {
      write(`  ${text}`);
    },
    summary() {
      const base = `e2e: ${totals.passed} passed, ${totals.failed} failed`;
      return totals.skipped > 0
        ? `${base}, ${totals.skipped} not verified`
        : base;
    },
    snapshot() {
      return { ...totals };
    },
    restore(snapshot) {
      Object.assign(totals, snapshot);
    },
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `probe` until it returns a truthy value or `ms` pass. */
export async function waitFor(probe, ms, everyMs = 250) {
  const end = Date.now() + ms;
  for (;;) {
    let value;
    try {
      value = await probe();
    } catch {
      value = undefined;
    }
    if (value) return value;
    if (Date.now() >= end) return null;
    await sleep(everyMs);
  }
}

/** A free TCP port found by binding port 0. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

let nextDebugPort = null;

/**
 * The debugging port of a launch: with `--debug-ports` the next free port
 * of that range (in turn, so that a port an app just left is not taken
 * again at once), else any free port.
 */
export async function debugPortFor(options) {
  const range = options?.debugPorts;
  if (!range) return freePort();
  const [from, to] = range;
  const size = to - from + 1;
  if (nextDebugPort === null || nextDebugPort < from || nextDebugPort > to)
    nextDebugPort = from;
  for (let tried = 0; tried < size; tried += 1) {
    const port = nextDebugPort;
    nextDebugPort = port >= to ? from : port + 1;
    if (await isPortFree(port)) return port;
  }
  throw new Error(`no free debugging port in ${from}-${to}`);
}

/** True when a connection to host:port is refused. */
export function connectionRefused(port, ms = 2000, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(ms, () => done(false));
    socket.once('connect', () => done(false));
    socket.once('error', (error) =>
      done(
        [
          'ECONNREFUSED',
          'EADDRNOTAVAIL',
          'EAFNOSUPPORT',
          'ENETUNREACH',
        ].includes(error?.code) &&
          (host !== '127.0.0.1' || error?.code === 'ECONNREFUSED'),
      ),
    );
  });
}

/**
 * True when nothing accepts a connection on the port on either loopback
 * address: the server binds `localhost`, which Node may resolve to ::1.
 */
export async function portClosed(port) {
  const [v4, v6] = await Promise.all([
    connectionRefused(port, 2000, '127.0.0.1'),
    connectionRefused(port, 2000, '::1'),
  ]);
  return v4 && v6;
}

/** True when `ioreg` says the screen is locked (T14). */
export async function screenLocked() {
  try {
    const { stdout } = await execFileAsync(
      '/usr/sbin/ioreg',
      ['-n', 'Root', '-d1', '-a'],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(stdout);
  } catch {
    return false;
  }
}

/**
 * D28: a pid read from a log may be signalled only when `ps` shows a command
 * line that contains this run's folder; a server pid must also show
 * `serverChild.mjs` and lead its own process group.
 * @param {number} pid
 * @param {string} runDir
 * @param {{ server?: boolean }} [options]
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function validatePid(pid, runDir, { server = false } = {}) {
  if (!Number.isInteger(pid) || pid <= 1)
    return { ok: false, reason: 'no valid pid' };
  let stdout;
  try {
    ({ stdout } = await execFileAsync('/bin/ps', [
      '-o',
      'pgid=,command=',
      '-p',
      String(pid),
    ]));
  } catch {
    return { ok: false, reason: `pid ${pid} does not exist` };
  }
  const match = /^\s*(\d+)\s+(.*)$/.exec(stdout.trim());
  if (!match) return { ok: false, reason: `pid ${pid}: unreadable ps output` };
  const [, pgid, command] = match;
  if (!command.includes(runDir))
    return { ok: false, reason: `pid ${pid} is not from this run` };
  if (server && !command.includes('serverChild.mjs'))
    return { ok: false, reason: `pid ${pid} is not a server child` };
  if (server && Number(pgid) !== pid)
    return { ok: false, reason: `pid ${pid} does not lead its group` };
  return { ok: true };
}

/** Whether a process exists (signal 0 sends nothing). */
export function pidExists(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------
// The run folder, the app binary, launches.

/**
 * The binary to start, and the arguments that come before the test switches.
 * @param {{ app: string, appPath?: string|null }} options
 * @returns {{ file: string, args: string[], cwd: string, dev: boolean }}
 */
export function appBinary({ app, appPath = null }) {
  if (app === 'dev') {
    return {
      file: path.join(
        DESK,
        'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
      ),
      args: ['.'],
      cwd: DESK,
      dev: true,
    };
  }
  const bundle =
    app === 'installed'
      ? (appPath ?? `/Applications/${APP_NAME}.app`)
      : path.join(DESK, 'release/mac-arm64', `${APP_NAME}.app`);
  return {
    file: path.join(bundle, 'Contents/MacOS', APP_NAME),
    args: [],
    cwd: os.homedir(),
    dev: false,
  };
}

/** Creates the run folder; everything a run makes lives inside it. */
export function createRunFolder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), RUN_PREFIX));
}

/** Creates a profile folder with the seeded window state (T14). */
export function createProfile(runDir, n) {
  const profile = path.join(runDir, `profile-${n}`);
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(
    path.join(profile, 'window-state.json'),
    `${JSON.stringify(SEED_WINDOW_STATE)}\n`,
  );
  return profile;
}

/**
 * The environment of a launch: the caller's minus HOST and any GEV_DESKTOP_*,
 * plus the test switches (D23).
 */
export function launchEnv({ runDir, profile, port, dev, extra = {} }) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name === 'HOST' || name.startsWith('GEV_DESKTOP_')) continue;
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, {
    GEV_DESKTOP_E2E: '1',
    GEV_DESKTOP_USER_DATA: profile,
    GEV_DESKTOP_PORT: String(port),
    GEV_DESKTOP_VITE_CACHE_DIR: path.join(runDir, 'vite-cache'),
    GEV_DESKTOP_DOWNLOAD_DIR: path.join(runDir, 'downloads'),
    CCTV_PREFER_AUSTIN: '0',
  });
  if (dev) env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined || value === null) delete env[name];
    else env[name] = String(value);
  }
  return env;
}

/**
 * The switches of every app launch of this script: muted (it may be night),
 * the mock keychain (a test run of the renamed app would otherwise write a
 * "Mixantir Safe Storage" entry into the login keychain), a fake camera,
 * and a covered window that keeps drawing.
 */
export const APP_TEST_SWITCHES = Object.freeze([
  '--mute-audio',
  '--use-mock-keychain',
  '--use-fake-device-for-media-stream',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-background-timer-throttling',
]);

/** A second start that only asks the running app for a menu action. */
export const ACTION_SWITCHES = Object.freeze([
  '--mute-audio',
  '--use-mock-keychain',
]);

let launchCounter = 0;

/** Set when the run is being cleaned up: nothing new is started after it. */
let stopping = false;

function refuseWhenStopping() {
  if (stopping) throw new Error('the run is stopping');
}

/**
 * Starts the app directly (not through LaunchServices) and keeps the handle.
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, profile: string,
 *   debugPort: number, port: number, env: object, binary: object, exited: Promise<{ code: number|null, signal: string|null }>,
 *   hasExited: () => boolean, logsDir: string }>}
 */
export async function startApp({
  options,
  runDir,
  profile,
  port,
  extraEnv = {},
}) {
  const binary = appBinary(options);
  if (!fs.existsSync(binary.file)) {
    throw new Error(`the app binary is missing: ${binary.file}`);
  }
  const debugPort = await debugPortFor(options);
  refuseWhenStopping();
  const env = launchEnv({
    runDir,
    profile,
    port,
    dev: binary.dev,
    extra: extraEnv,
  });
  launchCounter += 1;
  const outFile = path.join(runDir, `app-${launchCounter}.out.log`);
  const fd = fs.openSync(outFile, 'a');
  const args = [
    ...binary.args,
    `--remote-debugging-port=${debugPort}`,
    ...APP_TEST_SWITCHES,
    `--gev-desktop-e2e-run=${runDir}`,
  ];
  const startedAt = Date.now();
  let child;
  try {
    child = spawn(binary.file, args, {
      cwd: binary.cwd,
      env,
      stdio: ['ignore', fd, fd],
    });
  } finally {
    fs.closeSync(fd);
  }
  let exitInfo = null;
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
    child.once('error', () => {
      exitInfo = exitInfo ?? { code: null, signal: null };
      resolve(exitInfo);
    });
  });
  return {
    child,
    profile,
    debugPort,
    port,
    env,
    binary,
    exited,
    hasExited: () => exitInfo !== null,
    logsDir: path.join(profile, 'logs'),
    startedAt,
    real: false,
  };
}

/** Stops a launch through its handle: SIGTERM, then SIGKILL after `ms`. */
export async function stopApp(launch, ms = STOP_MS) {
  if (!launch || launch.hasExited()) return { exited: true, forced: false };
  launch.child.kill('SIGTERM');
  const ended = await Promise.race([
    launch.exited.then(() => true),
    sleep(ms).then(() => false),
  ]);
  if (ended) return { exited: true, forced: false };
  launch.child.kill('SIGKILL');
  await Promise.race([launch.exited, sleep(5000)]);
  return { exited: launch.hasExited(), forced: true };
}

/**
 * Asks the running app to perform a menu action: the same binary, started a
 * second time with the same environment and `--gev-desktop-action=<id>`.
 */
export async function requestAction(launch, id, runDir) {
  const child = spawn(
    launch.binary.file,
    [
      ...launch.binary.args,
      ...ACTION_SWITCHES,
      `--gev-desktop-action=${id}`,
      `--gev-desktop-e2e-run=${runDir}`,
    ],
    { cwd: launch.binary.cwd, env: launch.env, stdio: 'ignore' },
  );
  const result = await Promise.race([
    new Promise((resolve) => {
      child.once('exit', (code) => resolve({ exited: true, code }));
      child.once('error', () => resolve({ exited: true, code: null }));
    }),
    sleep(ACTION_MS).then(() => ({ exited: false, code: null })),
  ]);
  if (!result.exited) child.kill('SIGKILL');
  return result;
}

/** The whole current desktop.log of a profile ('' when there is none). */
export function readLog(profile, name = 'desktop.log') {
  try {
    return fs.readFileSync(path.join(profile, 'logs', name), 'utf8');
  } catch {
    return '';
  }
}

/** The text after the timestamp of each log line. */
export function logEvents(text) {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^\S+\s/, ''));
}

/** D30: did the server see the tree change during this launch? */
export function treeChanged(profile) {
  for (const line of logEvents(readLog(profile, 'server.log'))) {
    if (TREE_CHANGE.test(line)) return true;
    const reload = PAGE_RELOAD.exec(line);
    if (reload && !/^\/?desktop\//.test(reload[1])) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The browser side.

let puppeteerModule = null;

/** The project's own puppeteer (S9). */
export function loadPuppeteer() {
  if (!puppeteerModule) {
    puppeteerModule = createRequire(path.join(PROJECT, 'package.json'))(
      'puppeteer',
    );
  }
  return puppeteerModule;
}

/** Connects to the app's debugging port, retrying until `ms` pass. */
export async function connectBrowser(debugPort, ms = DEBUG_PORT_MS) {
  const puppeteer = loadPuppeteer();
  return waitFor(
    () =>
      puppeteer.connect({
        browserURL: `http://127.0.0.1:${debugPort}`,
        defaultViewport: null,
      }),
    ms,
    500,
  );
}

/** The first page target whose URL satisfies `test`, within `ms`. */
export async function findPage(browser, test, ms) {
  try {
    const target = await browser.waitForTarget(
      (t) => t.type() === 'page' && test(t.url()),
      { timeout: ms },
    );
    return await target.page();
  } catch {
    return null;
  }
}

/** Page targets whose URL satisfies `test`, right now. */
export function pageTargets(browser, test) {
  return browser
    .targets()
    .filter((target) => target.type() === 'page' && test(target.url()));
}

/** F17: the web app is ready. */
export async function waitForPageReady(page, ms = PAGE_READY_MS) {
  await page.waitForFunction(
    () =>
      Boolean(window.__godsEyeView?.dataManager) &&
      Boolean(
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      ),
    { timeout: ms, polling: 250 },
  );
}

/**
 * Evaluates `fn` in the page; one retry after "page ready" when the page was
 * replaced under it (T14).
 */
export async function evaluate(page, fn, ...args) {
  try {
    return await page.evaluate(fn, ...args);
  } catch (error) {
    if (!REPLACED_PAGE.test(String(error?.message ?? error))) throw error;
    await waitForPageReady(page);
    return page.evaluate(fn, ...args);
  }
}

/** Runtime.evaluate with a user gesture (as SPIKE/drive.mjs does). */
export async function gesture(page, expression, ms = 10_000) {
  const cdp = await page.createCDPSession();
  try {
    const result = await Promise.race([
      cdp.send('Runtime.evaluate', {
        expression,
        userGesture: true,
        awaitPromise: true,
        returnByValue: true,
      }),
      sleep(ms).then(() => ({ timeout: true })),
    ]);
    if (result.timeout) throw new Error(`no answer within ${ms} ms`);
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value;
  } finally {
    cdp.detach().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// The boot phase (14 checks; T12's smoke run).

const BOOT_CHECKS = [
  'boot.debug-port',
  'boot.origin',
  'boot.ready',
  'boot.visible',
  'boot.title',
  'boot.window-size',
  'boot.webgl',
  'boot.fps',
  'boot.user-agent',
  'boot.no-globals',
  'boot.env-store',
  'boot.launcher-closed',
  'boot.no-first-run',
  'boot.console',
];

/**
 * Runs checks in order. A check returns a detail string (ok), or throws
 * (FAIL). After a check marked `fatal` fails, the rest are reported as not
 * run with the reason it gives.
 */
/**
 * Whether a group of checks runs: always without `--checks`, else when one
 * of its checks is named (its checks share their launches).
 * @param {Array<{ name: string }>} checks
 * @param {string[]|null} wanted
 */
export function groupWanted(checks, wanted) {
  if (!wanted) return true;
  return checks.some((check) => wanted.includes(check.name));
}

/** The checks named by `--checks` (null: all). Set by main. */
let wantedChecks = null;

async function runChecks(report, checks) {
  if (!groupWanted(checks, wantedChecks)) {
    for (const check of checks) report.skip(check.name, 'not asked for');
    return;
  }
  let stopReason = null;
  let stopAsSkip = false;
  for (const check of checks) {
    if (stopReason) {
      if (stopAsSkip) report.skip(check.name, stopReason);
      else report.fail(check.name, `not run (${stopReason})`);
      continue;
    }
    if (check.skip) {
      const reason = await check.skip();
      if (reason) {
        report.skip(check.name, reason);
        continue;
      }
    }
    try {
      const detail = await check.run();
      report.ok(check.name, typeof detail === 'string' ? detail : '');
    } catch (error) {
      const message = String(error?.message ?? error).split('\n')[0];
      report.fail(check.name, message);
      if (check.fatal) {
        stopReason = check.fatal === 'skip' ? message : `${check.name} failed`;
        stopAsSkip = check.fatal === 'skip';
      }
    }
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * The 14 boot checks against a launch (`{ debugPort, profile }`) whose page
 * should be on `origin`, named `<prefix>.<check>`. Returns the browser and
 * the page it found (either may be null).
 */
async function bootChecks(ctx, launch, { origin, prefix = 'boot' }) {
  const { report } = ctx;
  let browser = null;
  let page = null;

  const checks = [
    {
      name: 'boot.debug-port',
      fatal: true,
      run: async () => {
        browser = await connectBrowser(launch.debugPort);
        expect(browser, 'the debugging port did not answer within 30 s');
        ctx.browser = browser;
      },
    },
    {
      name: 'boot.origin',
      fatal: true,
      run: async () => {
        page = await findPage(
          browser,
          (url) => url.startsWith(`${origin}/`),
          ORIGIN_MS,
        );
        expect(page, `no page on ${origin}/ within ${ORIGIN_MS / 1000} s`);
        ctx.page = page;
        return page.url();
      },
    },
    {
      name: 'boot.ready',
      fatal: true,
      run: async () => {
        const t0 = Date.now();
        await waitForPageReady(page);
        return `${Date.now() - t0} ms`;
      },
    },
    {
      name: 'boot.visible',
      fatal: 'skip',
      run: async () => {
        const visibility = await evaluate(page, () => document.visibilityState);
        expect(visibility === 'visible', 'the app window is hidden');
      },
    },
    {
      name: 'boot.title',
      run: async () => {
        const title = await evaluate(page, () => document.title);
        expect(title === APP_NAME, `title is ${JSON.stringify(title)}`);
      },
    },
    {
      name: 'boot.window-size',
      run: async () => {
        const size = await evaluate(page, () => [
          window.outerWidth,
          window.outerHeight,
        ]);
        expect(
          size[0] === SEED_WINDOW_STATE.width &&
            size[1] === SEED_WINDOW_STATE.height,
          `window is ${size[0]} × ${size[1]}`,
        );
      },
    },
    {
      name: 'boot.webgl',
      run: async () => {
        const info = await evaluate(page, () => {
          let gl = null;
          try {
            gl = window.__godsEyeView?.viewer?.scene?.context?._gl ?? null;
          } catch {
            gl = null;
          }
          let source = gl ? 'viewer' : null;
          if (!gl) {
            // Only the Cesium widget's own canvas: getContext returns the
            // context it already has (or null for another kind), never a new
            // one on some other canvas.
            const canvas = document.querySelector('.cesium-widget canvas');
            if (!canvas) return { cesium: false };
            gl = canvas.getContext?.('webgl2') ?? null;
            source = 'cesium-widget';
          }
          const webgl2 =
            typeof WebGL2RenderingContext !== 'undefined' &&
            gl instanceof WebGL2RenderingContext;
          const debug = gl?.getExtension?.('WEBGL_debug_renderer_info');
          const renderer = debug
            ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
            : null;
          return { cesium: true, source, webgl2, renderer };
        });
        expect(info.cesium, 'no Cesium canvas');
        expect(info.webgl2, 'the globe has no WebGL2 context');
        expect(info.renderer, 'the renderer is unknown');
        expect(
          !/SwiftShader|llvmpipe/i.test(info.renderer),
          `software rendering: ${info.renderer}`,
        );
        return info.renderer;
      },
    },
    {
      name: 'boot.fps',
      skip: async () => (ctx.locked ? 'screen locked' : null),
      run: async () => {
        const fps = await evaluate(
          page,
          () =>
            new Promise((resolve) => {
              let frames = 0;
              const t0 = performance.now();
              const step = () => {
                frames += 1;
                const elapsed = performance.now() - t0;
                if (elapsed < 2000) requestAnimationFrame(step);
                else resolve(frames / (elapsed / 1000));
              };
              requestAnimationFrame(step);
            }),
        );
        expect(fps >= 30, `${fps.toFixed(1)} frames per second`);
        return `${fps.toFixed(0)} fps`;
      },
    },
    {
      name: 'boot.user-agent',
      run: async () => {
        const ua = await evaluate(page, () => navigator.userAgent);
        expect(/ Mixantir\/\d/.test(ua), 'no Mixantir/ token');
        expect(/Electron\/45\./.test(ua), 'not Electron 45');
        expect(!ua.includes("'"), 'contains an apostrophe');
        expect(!/Pinokio\//.test(ua), 'contains Pinokio/');
      },
    },
    {
      name: 'boot.no-globals',
      run: async () => {
        const found = await evaluate(page, () =>
          Object.keys(window).filter((k) =>
            /gev.?desktop|gevLauncher|gevPrompt|electron/i.test(k),
          ),
        );
        expect(found.length === 0, `globals: ${found.join(', ')}`);
      },
    },
    {
      name: 'boot.env-store',
      run: async () => {
        const store = await evaluate(
          page,
          async () =>
            (await (await fetch('/api/setup/status')).json()).store ?? null,
        );
        expect(store === 'env-file', `store is ${JSON.stringify(store)}`);
      },
    },
    {
      name: 'boot.launcher-closed',
      run: async () => {
        const gone = await waitFor(
          () =>
            pageTargets(browser, (url) => url.endsWith('/src/ui/launcher.html'))
              .length === 0,
          5000,
        );
        expect(gone, 'the launcher window is still open');
      },
    },
    {
      // The first-run card opens only with ?welcome=1 since 2026-11-29: a
      // first start shows nothing of it (watched for 3 s with the page
      // ready), and a key reaches the app.
      name: 'boot.no-first-run',
      run: async () => {
        await waitForPageReady(page);
        const until = Date.now() + 3000;
        let samples = 0;
        while (Date.now() < until) {
          const card = await evaluate(page, () => {
            const el = document.getElementById('first-run-launcher');
            if (!el) return 'none';
            if (el.classList.contains('visible')) return 'visible';
            return el.hidden ? 'hidden' : 'shown';
          });
          expect(
            card !== 'shown' && card !== 'visible',
            `the first-run card is ${card} after ${samples * 100} ms`,
          );
          samples += 1;
          await sleep(100);
        }
        const key = await keyReachesApp(page);
        expect(key, 'Escape did not reach the app');
        return `no first-run card in ${samples} looks over 3 s; Escape reached the app's document`;
      },
    },
    {
      name: 'boot.console',
      run: async () => {
        const events = logEvents(readLog(launch.profile));
        for (const line of events.filter((e) =>
          e.startsWith('page-warning '),
        )) {
          report.note(line);
        }
        const errors = events.filter((e) => e.startsWith('page-error '));
        expect(
          errors.length === 0,
          `${errors.length} page-error line(s): ${errors[0] ?? ''}`,
        );
      },
    },
  ];
  if (checks.map((check) => check.name).join() !== BOOT_CHECKS.join()) {
    throw new Error('boot checks out of order');
  }
  for (const check of checks) {
    check.name = check.name.replace(/^boot\./, `${prefix}.`);
  }
  await runChecks(report, checks);
  return { browser, page };
}

/**
 * The boot phase against a launch on the real project. Leaves the launch
 * running in `ctx.launch` for the phases that follow on it.
 */
async function bootPhase(ctx) {
  const { options, runDir } = ctx;
  const port = options.port;
  const profile = createProfile(runDir, ctx.nextProfile());
  const launch = await startApp({ options, runDir, profile, port });
  launch.real = true;
  ctx.launches.push(launch);
  ctx.launch = launch;
  ctx.firstLaunch ??= launch;
  const { page } = await bootChecks(ctx, launch, {
    origin: `http://localhost:${port}`,
  });
  ctx.page = page;
}

// ---------------------------------------------------------------------------
// Helpers shared by the phases of T14 and T15.

function failAll(report, names, reason) {
  for (const name of names) report.fail(name, `not run (${reason})`);
}

const events = (profile) => logEvents(readLog(profile));
const hasEvent = (profile, test) => events(profile).some(test);

/** The pids of every `server pid=<n>` line of a profile's current log. */
function serverPids(profile) {
  return events(profile)
    .map((line) => /^server pid=(\d+)$/.exec(line))
    .filter(Boolean)
    .map((match) => Number(match[1]));
}

/** Stops a launch through its handle and keeps its desktop.log text. */
async function stopLaunch(ctx, launch) {
  await closeBrowser(ctx);
  ctx.page = null;
  const result = await stopApp(launch);
  launch.log ??= readLog(launch.profile);
  if (launch.hasExited()) pruneProfileCaches(launch.profile);
  return result;
}

/**
 * The browser's caches in a test profile (the video, the page's modules,
 * compiled code: about 100 MB a start). A run of the opening makes 24
 * starts, so they are deleted as soon as a start is over; the log, the
 * settings and the page's storage stay (a later start of the same profile
 * finds its kept place).
 */
export const PROFILE_CACHES = Object.freeze([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Shared Dictionary',
  'blob_storage',
]);

export function pruneProfileCaches(profile) {
  if (typeof profile !== 'string' || !path.isAbsolute(profile)) return;
  for (const name of PROFILE_CACHES)
    fs.rmSync(path.join(profile, name), { recursive: true, force: true });
}

/** The log text of a launch: kept at its stop, else the current file. */
function launchLog(launch) {
  return launch.log ?? readLog(launch.profile);
}

/** The environment of a plain server or helper process (D5 rules). */
function plainEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name === 'HOST' || name === 'PORT' || name === 'GEV_LAUNCHER') continue;
    if (name.startsWith('GEV_DESKTOP_')) continue;
    if (value !== undefined) env[name] = value;
  }
  env.CCTV_PREFER_AUSTIN = '0';
  return env;
}

/**
 * Starts a plain server on `root` with system Node and keeps its handle
 * (T14 `attach.join`). Waits until /api/setup/status answers 200.
 */
async function startPlainServer(ctx, { root, port, cacheName }) {
  refuseWhenStopping();
  const outFile = path.join(ctx.runDir, `plain-${port}.out.log`);
  const fd = fs.openSync(outFile, 'a');
  let child;
  try {
    child = spawn(
      process.execPath,
      [
        path.join(DESK, 'src/server/serverChild.mjs'),
        '--root',
        root,
        '--port',
        String(port),
        '--cache-dir',
        path.join(ctx.runDir, cacheName),
      ],
      { cwd: os.homedir(), env: plainEnv(), stdio: ['ignore', fd, fd] },
    );
  } finally {
    fs.closeSync(fd);
  }
  let exited = false;
  const exitedPromise = new Promise((resolve) => {
    child.once('exit', () => {
      exited = true;
      resolve();
    });
    child.once('error', () => {
      exited = true;
      resolve();
    });
  });
  const handle = {
    child,
    port,
    hasExited: () => exited,
    async stop(ms = 10_000) {
      if (exited) return true;
      child.kill('SIGTERM');
      const ended = await Promise.race([
        exitedPromise.then(() => true),
        sleep(ms).then(() => false),
      ]);
      if (!ended) {
        child.kill('SIGKILL');
        await Promise.race([exitedPromise, sleep(5000)]);
      }
      return ended;
    },
  };
  ctx.cleanups.push(() => handle.stop());
  const up = await waitFor(
    async () =>
      !exited &&
      (await statusCode(`http://localhost:${port}/api/setup/status`)) === 200,
    120_000,
    500,
  );
  if (!up) {
    await handle.stop();
    throw new Error(`the plain server on port ${port} did not answer 200`);
  }
  return handle;
}

async function statusCode(url) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json' },
    });
    await response.arrayBuffer().catch(() => {});
    return response.status;
  } catch {
    return 0;
  }
}

/** A launch on the real project with its page ready and the welcome closed. */
async function ensureRealLaunch(ctx) {
  const { options, runDir } = ctx;
  const port = options.port;
  const origin = `http://localhost:${port}`;
  // caps and persist follow on the boot launch (T14): the real project on
  // port P with no extra environment, still running, its page still open.
  if (
    ctx.launch &&
    !ctx.launch.hasExited() &&
    ctx.launch.real === true &&
    ctx.browser &&
    ctx.page &&
    !ctx.page.isClosed() &&
    ctx.page.url().startsWith(`${origin}/`)
  ) {
    const { page } = ctx;
    await waitForPageReady(page);
    const open = await page
      .evaluate(() => {
        const el = document.getElementById('first-run-launcher');
        return Boolean(el) && el.hidden === false;
      })
      .catch(() => false);
    if (open) await closeFirstRun(page);
    return { launch: ctx.launch, browser: ctx.browser, page };
  }
  if (ctx.launch && !ctx.launch.hasExited()) await stopLaunch(ctx, ctx.launch);
  const profile = createProfile(runDir, ctx.nextProfile());
  const launch = await startApp({ options, runDir, profile, port });
  launch.real = true;
  ctx.launches.push(launch);
  ctx.launch = launch;
  ctx.firstLaunch ??= launch;
  const browser = await connectBrowser(launch.debugPort);
  if (!browser) throw new Error('the debugging port did not answer');
  ctx.browser = browser;
  const page = await findPage(
    browser,
    (url) => url.startsWith(`${origin}/`),
    ORIGIN_MS,
  );
  if (!page) throw new Error(`no page on ${origin}/`);
  await waitForPageReady(page);
  ctx.page = page;
  await closeFirstRun(page);
  return { launch, browser, page };
}

// The card opens only with ?welcome=1 since 2026-11-29 (boot.no-first-run
// checks that): a short look, in case one is open.
async function closeFirstRun(page) {
  const shown = await waitFor(
    () =>
      page.evaluate(() => {
        const el = document.getElementById('first-run-launcher');
        return Boolean(el) && el.hidden === false;
      }),
    1500,
  );
  if (!shown) return;
  await page.keyboard.press('Escape');
  await waitFor(
    () =>
      page.evaluate(() => {
        const el = document.getElementById('first-run-launcher');
        return !el || el.hidden === true;
      }),
    5000,
  );
}

/** Page ready (F17) in a poll that tolerates the page being replaced. */
const pageIsReady = (page) =>
  page.evaluate(
    () =>
      Boolean(window.__godsEyeView?.dataManager) &&
      Boolean(
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      ),
  );

async function fixtureProject(ctx) {
  ctx.fixture ??= await createFakeProject({ parent: ctx.runDir });
  return ctx.fixture;
}

function readBuildInfo() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(DESK, 'generated/build-info.json'), 'utf8'),
    );
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// caps (15 checks; same launch as boot).

const CAPS_CHECKS = [
  'caps.layer',
  'caps.permissions',
  'caps.microphone',
  'caps.usb',
  'caps.prompt-ok',
  'caps.prompt-cancel',
  'caps.prompt-close',
  'caps.download',
  'caps.external-open',
  'caps.navigation-guard',
  'caps.same-origin-window',
  'caps.fullscreen',
  'caps.open-link',
  'caps.settings',
  'caps.home',
];

const isPrompt = (url) => url.endsWith('/src/ui/prompt.html');

async function capsPhase(ctx) {
  const { report, runDir, options } = ctx;
  const origin = `http://localhost:${options.port}`;
  let launch;
  let browser;
  let page;
  try {
    ({ launch, browser, page } = await ensureRealLaunch(ctx));
  } catch (error) {
    failAll(report, CAPS_CHECKS, `no app launch: ${error.message}`);
    return;
  }
  const profile = launch.profile;

  const promptRound = (name, act, want) => ({
    name,
    run: async () => {
      const pending = gesture(
        page,
        'window.prompt("New scene name", "Scene 1")',
        30_000,
      );
      pending.catch(() => {});
      const sheet = await findPage(browser, isPrompt, 10_000);
      expect(sheet, 'no prompt sheet appeared');
      await sheet.waitForFunction(
        () => document.querySelector('[data-role="value"]')?.value !== '',
        { timeout: 5000 },
      );
      const value = await sheet.$eval('[data-role="value"]', (el) => el.value);
      expect(value === 'Scene 1', `the field holds ${JSON.stringify(value)}`);
      await act(sheet);
      const result = await Promise.race([
        pending,
        sleep(5000).then(() => ({ timedOut: true })),
      ]);
      expect(
        !(result && typeof result === 'object' && result.timedOut),
        'prompt() did not return within 5 s',
      );
      expect(result === want, `prompt() returned ${JSON.stringify(result)}`);
      const gone = await waitFor(
        () => pageTargets(browser, isPrompt).length === 0,
        5000,
      );
      expect(gone, 'the sheet is still open');
    },
  });

  const checks = [
    {
      name: 'caps.layer',
      run: async () => {
        const enabled = await evaluate(page, async () => {
          const g = window.__godsEyeView;
          await g.dataManager.setEnabled('earthquakes', true, {
            origin: 'user',
          });
          return g.dataManager.layers.get('earthquakes')?.enabled === true;
        });
        expect(enabled, 'the earthquakes layer is not enabled');
        // Beyond the spec's flag: the layer's lifecycle settles as enabled
        // (no error or missing state) and stays so.
        const lifecycle = () =>
          page.evaluate(
            () =>
              window.__godsEyeView?.dataManager?.layers?.get('earthquakes')
                ?.lifecycleState ?? null,
          );
        const settled = await waitFor(
          async () => (await lifecycle()) === 'enabled',
          10_000,
        );
        expect(settled, `the layer's state is ${await lifecycle()}`);
        await sleep(1000);
        const after = await lifecycle();
        expect(after === 'enabled', `the layer's state became ${after}`);
        return 'lifecycleState enabled';
      },
    },
    {
      name: 'caps.permissions',
      run: async () => {
        const states = await gesture(
          page,
          'Promise.all(["geolocation","microphone","camera","notifications","clipboard-write"].map((name) => navigator.permissions.query({ name }).then((s) => [name, s.state], (e) => [name, "error " + e.message]))).then(Object.fromEntries)',
        );
        const want = {
          geolocation: 'granted',
          microphone: 'granted',
          camera: 'denied',
          notifications: 'denied',
          'clipboard-write': 'granted',
        };
        for (const [name, state] of Object.entries(want)) {
          expect(states[name] === state, `${name} is ${states[name]}`);
        }
      },
    },
    {
      name: 'caps.microphone',
      run: async () => {
        const tracks = await gesture(
          page,
          'navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { const t = s.getAudioTracks(); const n = t.length; s.getTracks().forEach((x) => x.stop()); return n; }, (e) => "error " + e.name)',
        );
        expect(tracks === 1, `audio tracks: ${tracks}`);
      },
    },
    {
      name: 'caps.usb',
      run: async () => {
        const result = await gesture(
          page,
          'navigator.usb.getDevices().then((d) => Array.isArray(d)).then((ok) => navigator.usb.requestDevice({ filters: [{ vendorId: 0x0bda, productId: 0x2838 }] }).then(() => "picked", (e) => ok + " " + e.name))',
        );
        expect(result === 'true NotFoundError', String(result));
      },
    },
    promptRound(
      'caps.prompt-ok',
      async (sheet) => {
        await sheet.$eval('[data-role="value"]', (el) => {
          el.value = '';
        });
        await sheet.type('[data-role="value"]', 'E2E scene');
        await sheet.click('[data-action="ok"]');
      },
      'E2E scene',
    ),
    promptRound(
      'caps.prompt-cancel',
      (sheet) => sheet.click('[data-action="cancel"]'),
      null,
    ),
    promptRound('caps.prompt-close', (sheet) => sheet.close(), null),
    {
      name: 'caps.download',
      run: async () => {
        await gesture(
          page,
          '(() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["gev"], { type: "text/plain" })); a.download = "gev-e2e.txt"; document.body.append(a); a.click(); a.remove(); return 1; })()',
        );
        const file = path.join(runDir, 'downloads', 'gev-e2e.txt');
        const ok = await waitFor(
          () => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === 'gev',
          5000,
        );
        expect(ok, 'gev-e2e.txt did not arrive in the download folder');
      },
    },
    {
      name: 'caps.external-open',
      run: async () => {
        const result = await gesture(
          page,
          'String(window.open("https://example.com/", "_blank", "noopener"))',
        );
        expect(result === 'null', `window.open returned ${result}`);
        const logged = await waitFor(
          () =>
            hasEvent(
              profile,
              (e) => e === 'external-open https://example.com/',
            ),
          3000,
        );
        expect(logged, 'no external-open line in desktop.log');
        expect(
          pageTargets(browser, (url) => url.startsWith('https://example.com'))
            .length === 0,
          'a page target for example.com exists',
        );
      },
    },
    {
      name: 'caps.navigation-guard',
      run: async () => {
        await gesture(page, 'location.href = "https://example.org/"; 1');
        await sleep(1000);
        expect(
          page.url().startsWith(`${origin}/`),
          `the page is on ${page.url()}`,
        );
        const logged = await waitFor(
          () =>
            hasEvent(
              profile,
              (e) => e === 'external-open https://example.org/',
            ),
          3000,
        );
        expect(logged, 'no external-open line in desktop.log');
      },
    },
    {
      name: 'caps.same-origin-window',
      run: async () => {
        await gesture(page, 'window.open("/logo.svg", "_blank"); 1');
        const second = await findPage(
          browser,
          (url) => url === `${origin}/logo.svg`,
          10_000,
        );
        expect(second, 'no second app window');
        await second.close();
      },
    },
    {
      name: 'caps.fullscreen',
      skip: async () => keepScreenSkip('caps.fullscreen', options),
      run: async () => {
        const entered = await gesture(
          page,
          'document.documentElement.requestFullscreen().then(() => Boolean(document.fullscreenElement))',
        );
        expect(entered === true, 'full screen was not entered');
        await sleep(1200);
        await gesture(page, 'document.exitFullscreen().then(() => 1)');
        const back = await waitFor(
          () =>
            page.evaluate(
              () =>
                document.fullscreenElement === null &&
                window.outerWidth === 1111,
            ),
          5000,
        );
        expect(back, 'the window did not come back to 1111 px within 5 s');
      },
    },
    {
      name: 'caps.open-link',
      run: async () => {
        const result = await requestAction(launch, 'open-link', runDir);
        expect(result.exited, 'the action request did not exit');
        const sheet = await findPage(browser, isPrompt, 10_000);
        expect(sheet, 'no Open Link sheet');
        await sheet.waitForFunction(
          () =>
            document.querySelector('[data-role="title"]')?.textContent !== '',
          { timeout: 5000 },
        );
        const value = await sheet.$eval(
          '[data-role="value"]',
          (el) => el.value,
        );
        expect(value === '', `the field is not empty: ${value}`);
        await sheet.type('[data-role="value"]', 'https://example.com/');
        await sheet.click('[data-action="ok"]');
        await sheet.waitForFunction(
          () => !document.querySelector('[data-role="error"]').hidden,
          { timeout: 5000 },
        );
        const error = await sheet.$eval(
          '[data-role="error"]',
          (el) => el.textContent,
        );
        expect(
          error === 'That is not a Mixantir link.',
          `error line: ${error}`,
        );
        await sheet.$eval('[data-role="value"]', (el) => {
          el.value = '';
        });
        await sheet.type(
          '[data-role="value"]',
          'http://localhost:4173/#lat=35.68&lon=139.76&alt=800',
        );
        await sheet.click('[data-action="ok"]');
        const closed = await waitFor(
          () => pageTargets(browser, isPrompt).length === 0,
          5000,
        );
        expect(closed, 'the sheet did not close');
        const logged = await waitFor(
          () =>
            hasEvent(
              profile,
              (e) => e === `open-link ${origin}/#lat=35.68&lon=139.76&alt=800`,
            ),
          5000,
        );
        expect(logged, 'no open-link line in desktop.log');
        const hash = await waitFor(async () => {
          const h = await page.evaluate(() => location.hash);
          return /lat=35\.6[78]/.test(h) && /lon=139\.7[56]/.test(h) && h;
        }, 20_000);
        expect(
          hash,
          `location.hash is ${await page.evaluate(() => location.hash)}`,
        );
        return hash;
      },
    },
    {
      name: 'caps.settings',
      run: async () => {
        const t0 = await evaluate(page, () => performance.timeOrigin);
        const result = await requestAction(launch, 'settings', runDir);
        expect(result.exited, 'the action request did not exit');
        const opened = await waitFor(async () => {
          const state = await page.evaluate(() => ({
            t: performance.timeOrigin,
            panel: document.getElementById('key-setup')?.hidden === false,
          }));
          return state.t !== t0 && state.panel && (await pageIsReady(page));
        }, 30_000);
        expect(opened, 'Provider Settings did not open within 30 s');
        const stripped = await waitFor(
          () =>
            page.evaluate(
              () =>
                !new URL(location.href).searchParams.has('setup') &&
                document.getElementById('key-setup')?.hidden === false,
            ),
          30_000,
        );
        expect(stripped, 'setup=1 stayed in the address (or the panel closed)');
        await page.keyboard.press('Escape');
      },
    },
    {
      name: 'caps.home',
      run: async () => {
        const t0 = await evaluate(page, () => performance.timeOrigin);
        const result = await requestAction(launch, 'home', runDir);
        expect(result.exited, 'the action request did not exit');
        const home = await waitFor(async () => {
          const state = await page.evaluate(() => ({
            t: performance.timeOrigin,
            path: location.pathname,
            search: location.search,
          }));
          return (
            state.t !== t0 &&
            state.path === '/' &&
            state.search === '' &&
            (await pageIsReady(page))
          );
        }, 30_000);
        expect(home, `the page is on ${page.url()}`);
      },
    },
  ];
  if (checks.map((check) => check.name).join() !== CAPS_CHECKS.join()) {
    throw new Error('caps checks out of order');
  }
  await runChecks(report, checks);
}

// ---------------------------------------------------------------------------
// persist (7 checks).

const PERSIST_CHECKS = [
  'persist.write',
  'persist.quit',
  'persist.no-processes',
  'persist.port-closed',
  'persist.server-log',
  'persist.window-state-saved',
  'persist.read',
];

async function persistPhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port;
  const origin = `http://localhost:${port}`;
  let launch;
  let page;
  try {
    ({ launch, page } = await ensureRealLaunch(ctx));
  } catch (error) {
    failAll(report, PERSIST_CHECKS, `no app launch: ${error.message}`);
    return;
  }
  const token = `e2e-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  let serverPid = null;
  let quitStartedAt = null;
  const checks = [
    {
      name: 'persist.write',
      run: async () => {
        const stored = await evaluate(
          page,
          (value) => {
            localStorage.setItem('gev-desktop-e2e', value);
            return localStorage.getItem('gev-desktop-e2e');
          },
          token,
        );
        expect(stored === token, 'localStorage did not keep the token');
      },
    },
    {
      name: 'persist.quit',
      run: async () => {
        serverPid = serverPids(launch.profile).at(-1) ?? null;
        expect(!launch.hasExited(), 'the app had already exited');
        const t0 = Date.now();
        quitStartedAt = t0;
        const { exited, forced } = await stopLaunch(ctx, launch);
        expect(exited && !forced, 'the app did not exit within 15 s');
        return `${Date.now() - t0} ms`;
      },
    },
    {
      name: 'persist.no-processes',
      run: async () => {
        expect(serverPid !== null, 'no server pid line in desktop.log');
        expect(!pidExists(launch.child.pid), 'the app process still exists');
        expect(!pidExists(serverPid), 'the server process still exists');
        const left = await pgrepRun(runDir);
        expect(left === '', `processes of this run remain: ${left}`);
      },
    },
    {
      name: 'persist.port-closed',
      run: async () => {
        expect(
          await portClosed(port),
          `port ${port} still accepts connections`,
        );
      },
    },
    {
      name: 'persist.server-log',
      run: async () => {
        const text = readLog(launch.profile, 'server.log');
        expect(
          text.includes(`[desktop-server] ready on http://localhost:${port}/`),
          'server.log has no ready line',
        );
      },
    },
    {
      name: 'persist.window-state-saved',
      run: async () => {
        const state = JSON.parse(
          fs.readFileSync(
            path.join(launch.profile, 'window-state.json'),
            'utf8',
          ),
        );
        expect(
          state.width === 1111 &&
            state.height === 777 &&
            state.fullScreen === false,
          JSON.stringify(state),
        );
        // The seed has neither field: the app wrote this file, at the quit.
        expect(state.version === 1, `no version 1: ${JSON.stringify(state)}`);
        const savedAt = Date.parse(state.savedAt);
        const since = quitStartedAt ?? launch.startedAt;
        expect(
          Number.isFinite(savedAt) && savedAt >= since,
          `savedAt ${state.savedAt} is before ${quitStartedAt ? 'the quit' : 'the launch'} (${new Date(since).toISOString()})`,
        );
        return `savedAt ${state.savedAt}`;
      },
    },
    {
      name: 'persist.read',
      run: async () => {
        const again = await startApp({
          options,
          runDir,
          profile: launch.profile,
          port,
        });
        ctx.launches.push(again);
        ctx.launch = again;
        try {
          const browser = await connectBrowser(again.debugPort);
          expect(browser, 'the debugging port did not answer');
          ctx.browser = browser;
          const second = await findPage(
            browser,
            (url) => url.startsWith(`${origin}/`),
            ORIGIN_MS,
          );
          expect(second, `no page on ${origin}/`);
          await waitForPageReady(second);
          const value = await evaluate(second, () =>
            localStorage.getItem('gev-desktop-e2e'),
          );
          expect(
            value === token,
            `localStorage holds ${JSON.stringify(value)}`,
          );
        } finally {
          await stopLaunch(ctx, again);
        }
      },
    },
  ];
  await runChecks(report, checks);
}

/**
 * `pgrep -f <run folder>` without a shell: the pids. Exit 1 is "nothing
 * matched"; any other failure throws, so a check never reads it as "none".
 */
export async function pgrepRunPids(runDir) {
  try {
    const { stdout } = await execFileAsync('/usr/bin/pgrep', ['-f', runDir]);
    return stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid !== process.pid);
  } catch (error) {
    if (error?.code === 1) return [];
    throw new Error(`pgrep failed (${error?.code ?? error?.message ?? error})`);
  }
}

/** The same as a string: '' when nothing matches. */
async function pgrepRun(runDir) {
  return (await pgrepRunPids(runDir)).join(' ');
}

// ---------------------------------------------------------------------------
// recover (3 checks; the fixture, fresh profile, port P+4).

const RECOVER_CHECKS = [
  'recover.error-screen',
  'recover.retry',
  'recover.clean',
];

async function recoverPhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port + 4;
  const origin = `http://localhost:${port}`;
  const fixture = await fixtureProject(ctx);
  const profile = createProfile(runDir, ctx.nextProfile());
  const launch = await startApp({
    options,
    runDir,
    profile,
    port,
    extraEnv: { GEV_DESKTOP_PROJECT_ROOT: fixture.root },
  });
  ctx.launches.push(launch);
  ctx.launch = launch;
  let browser = null;
  let firstPid = null;
  const checks = [
    {
      name: 'recover.error-screen',
      fatal: true,
      run: async () => {
        browser = await connectBrowser(launch.debugPort);
        expect(browser, 'the debugging port did not answer');
        ctx.browser = browser;
        const page = await findPage(
          browser,
          (url) => url.startsWith(`${origin}/`),
          60_000,
        );
        expect(page, `no page on ${origin}/`);
        firstPid = await waitFor(() => serverPids(profile)[0], 30_000);
        expect(firstPid, 'no server pid line');
        const valid = await validatePid(firstPid, runDir, { server: true });
        expect(valid.ok, valid.reason);
        process.kill(-firstPid, 'SIGKILL');
        // One 10 s limit for both: the launcher window and its error screen.
        const deadline = Date.now() + 10_000;
        const launcher = await findPage(
          browser,
          (url) => url.endsWith('/src/ui/launcher.html'),
          10_000,
        );
        expect(launcher, 'no launcher window within 10 s');
        const shown = await waitFor(
          () =>
            launcher.evaluate(
              () =>
                document.getElementById('launcher')?.dataset.view === 'error' &&
                document.body.innerText.includes('Mixantir stopped'),
            ),
          Math.max(0, deadline - Date.now()),
        );
        expect(shown, 'the error screen did not appear within 10 s');
        ctx.recoverLauncher = launcher;
      },
    },
    {
      name: 'recover.retry',
      run: async () => {
        const onOrigin = (url) => url.startsWith(`${origin}/`);
        // The app window went with the server: the page found after the
        // click is a new one.
        const closed = await waitFor(
          () => pageTargets(browser, onOrigin).length === 0,
          5000,
        );
        expect(closed, `a page on ${origin}/ is still open before Retry`);
        await ctx.recoverLauncher.click('[data-action="retry"]');
        const deadline = Date.now() + 20_000;
        const left = () => Math.max(0, deadline - Date.now());
        const pids = await waitFor(() => {
          const list = serverPids(profile);
          return list.length >= 2 && list;
        }, left());
        expect(pids, 'no second server pid line within 20 s');
        expect(pids[1] !== pids[0], 'the same server pid again');
        const page = await findPage(browser, onOrigin, left());
        expect(page, `no page on ${origin}/ again within 20 s`);
        const answers = await waitFor(
          async () => (await statusCode(`${origin}/api/setup/status`)) === 200,
          left(),
          500,
        );
        expect(answers, 'the new server does not answer 200 within 20 s');
      },
    },
    {
      name: 'recover.clean',
      run: async () => {
        const pids = serverPids(profile);
        expect(!launch.hasExited(), 'the app had already exited');
        const { exited, forced } = await stopLaunch(ctx, launch);
        expect(exited && !forced, 'the app did not exit within 15 s');
        for (const pid of pids) {
          expect(!pidExists(pid), `server pid ${pid} still exists`);
        }
        expect(
          await portClosed(port),
          `port ${port} still accepts connections`,
        );
      },
    },
  ];
  await runChecks(report, checks);
}

// ---------------------------------------------------------------------------
// attach (3 checks; real project, fresh profile, port P+1).

const ATTACH_CHECKS = ['attach.join', 'attach.no-child', 'attach.left-running'];

async function attachPhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port + 1;
  const origin = `http://localhost:${port}`;
  let plain;
  try {
    plain = await startPlainServer(ctx, {
      root: PROJECT,
      port,
      cacheName: 'vite-cache-2',
    });
  } catch (error) {
    failAll(report, ATTACH_CHECKS, error.message);
    return;
  }
  const profile = createProfile(runDir, ctx.nextProfile());
  const launch = await startApp({ options, runDir, profile, port });
  ctx.launches.push(launch);
  ctx.launch = launch;
  const checks = [
    {
      name: 'attach.join',
      fatal: true,
      run: async () => {
        const browser = await connectBrowser(launch.debugPort);
        expect(browser, 'the debugging port did not answer');
        ctx.browser = browser;
        const page = await findPage(
          browser,
          (url) => url.startsWith(`${origin}/`),
          ORIGIN_MS,
        );
        expect(page, `no page on ${origin}/`);
        await waitForPageReady(page);
        expect(
          hasEvent(profile, (e) =>
            e.startsWith(`start mode=attached port=${port} `),
          ),
          `start line: ${events(profile).find((e) => e.startsWith('start ')) ?? 'none'}`,
        );
      },
    },
    {
      name: 'attach.no-child',
      run: async () => {
        expect(serverPids(profile).length === 0, 'the app started a server');
      },
    },
    {
      name: 'attach.left-running',
      run: async () => {
        expect(!launch.hasExited(), 'the app had already exited');
        const { exited, forced } = await stopLaunch(ctx, launch);
        expect(exited && !forced, 'the app did not exit within 15 s');
        const code = await statusCode(`${origin}/api/setup/status`);
        expect(code === 200, `the plain server answers ${code}`);
        const stopped = await plain.stop();
        expect(stopped, 'the plain server did not stop on SIGTERM');
        expect(
          await portClosed(port),
          `port ${port} still accepts connections`,
        );
      },
    },
  ];
  try {
    await runChecks(report, checks);
  } finally {
    await plain.stop();
  }
}

// ---------------------------------------------------------------------------
// fallback (3 checks; real project, fresh profile, ports P+2 and P+3).

const FALLBACK_CHECKS = ['fallback.port', 'fallback.title', 'fallback.notice'];

async function fallbackPhase(ctx) {
  const { report, runDir, options } = ctx;
  const busyPort = options.port + 2;
  const port = options.port + 3;
  const origin = `http://localhost:${port}`;
  const busy = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('busy');
  });
  await new Promise((resolve, reject) => {
    busy.once('error', reject);
    busy.listen(busyPort, '127.0.0.1', resolve);
  });
  const closeBusy = () =>
    new Promise((resolve) => {
      busy.closeAllConnections?.();
      busy.close(() => resolve());
    });
  const profile = createProfile(runDir, ctx.nextProfile());
  let launch = null;
  try {
    launch = await startApp({ options, runDir, profile, port: busyPort });
    ctx.launches.push(launch);
    ctx.launch = launch;
    const checks = [
      {
        name: 'fallback.port',
        fatal: true,
        run: async () => {
          const browser = await connectBrowser(launch.debugPort);
          expect(browser, 'the debugging port did not answer');
          ctx.browser = browser;
          const page = await findPage(
            browser,
            (url) => url.startsWith(`${origin}/`),
            ORIGIN_MS,
          );
          expect(page, `no page on ${origin}/`);
          await waitForPageReady(page);
        },
      },
      {
        name: 'fallback.title',
        run: async () => {
          const line = `window-title Mixantir — port ${port}`;
          const ok = await waitFor(
            () => hasEvent(profile, (e) => e === line),
            10_000,
          );
          expect(ok, 'no window-title line for the fallback port');
        },
      },
      {
        name: 'fallback.notice',
        run: async () => {
          expect(
            hasEvent(profile, (e) =>
              e.startsWith(
                `notice Port ${busyPort} is in use by another program`,
              ),
            ),
            'no notice line',
          );
        },
      },
    ];
    await runChecks(report, checks);
  } finally {
    if (launch) await stopLaunch(ctx, launch);
    await closeBusy();
  }
}

// ---------------------------------------------------------------------------
// runtime (2 checks; real project, fresh profile, port P).

async function runtimePhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port;
  const origin = `http://localhost:${port}`;
  const RUNTIME_LINE = /runtime=(system|builtin) node=(\d+\.\d+\.\d+)/;
  let first = null;
  try {
    if (!ctx.firstLaunch) {
      await ensureRealLaunch(ctx);
    }
    const match = RUNTIME_LINE.exec(launchLog(ctx.firstLaunch));
    if (!match) throw new Error('no runtime= line in the first launch log');
    first = match[1];
    report.ok('runtime.default', match[0]);
  } catch (error) {
    report.fail('runtime.default', error.message);
  }
  const other = first === 'builtin' ? 'system' : 'builtin';
  if (first === null) {
    report.fail('runtime.other', 'not run (runtime.default failed)');
    return;
  }
  if (other === 'system' && !readBuildInfo()?.node?.path) {
    report.skip('runtime.other', 'no system Node');
    return;
  }
  if (ctx.launch && !ctx.launch.hasExited()) await stopLaunch(ctx, ctx.launch);
  const profile = createProfile(runDir, ctx.nextProfile());
  const launch = await startApp({
    options,
    runDir,
    profile,
    port,
    extraEnv: { GEV_DESKTOP_RUNTIME: other },
  });
  ctx.launches.push(launch);
  ctx.launch = launch;
  try {
    await runChecks(report, [
      {
        name: 'runtime.other',
        run: async () => {
          const browser = await connectBrowser(launch.debugPort);
          expect(browser, 'the debugging port did not answer');
          ctx.browser = browser;
          const page = await findPage(
            browser,
            (url) => url.startsWith(`${origin}/`),
            ORIGIN_MS,
          );
          expect(page, `no page on ${origin}/`);
          await waitForPageReady(page);
          const line = events(profile).find((e) => RUNTIME_LINE.test(e));
          expect(
            line && line.startsWith(`runtime=${other} `),
            `runtime line: ${line ?? 'none'}`,
          );
          const store = await evaluate(
            page,
            async () =>
              (await (await fetch('/api/setup/status')).json()).store ?? null,
          );
          expect(store === 'env-file', `store is ${JSON.stringify(store)}`);
          return RUNTIME_LINE.exec(line)[0];
        },
      },
    ]);
  } finally {
    await stopLaunch(ctx, launch);
  }
}

// ---------------------------------------------------------------------------
// extras (T16: 2 checks; the fixture, fresh profile, port P+4).

export const EXTRAS_CHECKS = Object.freeze([
  'extras.diagnostics',
  'extras.server-log',
]);

const isLauncherPage = (url) => url.endsWith('/src/ui/launcher.html');

/** The launcher page's own slack for "at the end" (src/ui/launcher.js). */
export const FOLLOW_SLACK_PX = 24;

/**
 * Why the text of `<profile>/diagnostics.txt` is not what the app must
 * write for its own server on `port`, or null when it is: one line per
 * entry of DIAGNOSTIC_FIELDS, in that order, with `mode: owned` and
 * `port: <port>`.
 * @param {string} text
 * @param {number} port
 * @returns {string|null}
 */
export function checkDiagnosticsText(text, port) {
  const lines = String(text ?? '')
    .split('\n')
    .filter((line) => line !== '');
  if (lines.length !== DIAGNOSTIC_FIELDS.length)
    return `expected ${DIAGNOSTIC_FIELDS.length} lines, found ${lines.length}`;
  const names = lines.map((line) => line.slice(0, line.indexOf(':')));
  if (names.some((name, i) => name !== DIAGNOSTIC_FIELDS[i]))
    return 'the fields are not in the order of DIAGNOSTIC_FIELDS';
  if (!lines.includes('mode: owned')) return 'no line "mode: owned"';
  if (!lines.includes(`port: ${port}`)) return `no line "port: ${port}"`;
  return null;
}

/** The launcher pages that show the log view, with their log text. */
async function logViews(browser) {
  const views = [];
  for (const target of pageTargets(browser, isLauncherPage)) {
    const page = await target.page().catch(() => null);
    if (!page) continue;
    const view = await page
      .evaluate(() => {
        const log = document.querySelector('[data-role="log"]');
        return {
          view: document.getElementById('launcher')?.dataset.view ?? null,
          text: log?.textContent ?? '',
          // How far the end of the log is below the visible part.
          fromEnd: log
            ? log.scrollHeight - log.scrollTop - log.clientHeight
            : null,
        };
      })
      .catch(() => null);
    if (view?.view === 'log') views.push(view);
  }
  return views;
}

async function extrasPhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port + 4;
  const origin = `http://localhost:${port}`;
  const fixture = await fixtureProject(ctx);
  const profile = createProfile(runDir, ctx.nextProfile());
  let launch = null;
  try {
    launch = await startApp({
      options,
      runDir,
      profile,
      port,
      // The fixture's server prints a line on GET /__print?line=<text>
      // (test/helpers/fakeProject.js), so the window can be seen to follow.
      extraEnv: {
        GEV_DESKTOP_PROJECT_ROOT: fixture.root,
        FAKE_VITE_MODE: 'print-on-request',
      },
    });
    ctx.launches.push(launch);
    ctx.launch = launch;
    let browser;
    try {
      browser = await connectBrowser(launch.debugPort);
      expect(browser, 'the debugging port did not answer');
      ctx.browser = browser;
      const page = await findPage(
        browser,
        (url) => url.startsWith(`${origin}/`),
        60_000,
      );
      expect(page, `no page on ${origin}/`);
      const started = await waitFor(
        () =>
          hasEvent(profile, (e) =>
            e.startsWith(`start mode=owned port=${port} `),
          ),
        30_000,
      );
      expect(started, `no "start mode=owned port=${port}" line`);
      // The splash closes once the app window has painted. After that no
      // launcher page is open, so the one the action opens is new.
      const splashGone = await waitFor(
        () => pageTargets(browser, isLauncherPage).length === 0,
        15_000,
      );
      expect(splashGone, 'the launcher window is still open');
    } catch (error) {
      failAll(report, EXTRAS_CHECKS, String(error?.message ?? error));
      return;
    }

    const checks = [
      {
        name: 'extras.diagnostics',
        run: async () => {
          const file = path.join(profile, 'diagnostics.txt');
          expect(!fs.existsSync(file), 'diagnostics.txt exists already');
          const request = await requestAction(
            launch,
            'copy-diagnostics',
            runDir,
          );
          expect(request.exited, 'the action request did not exit');
          // 5 s from the moment the request was handed over.
          const deadline = Date.now() + 5000;
          const text = await waitFor(
            () => {
              try {
                const content = fs.readFileSync(file, 'utf8');
                return checkDiagnosticsText(content, port) === null
                  ? content
                  : null;
              } catch {
                return null;
              }
            },
            Math.max(0, deadline - Date.now()),
            100,
          );
          if (!text) {
            let content = null;
            try {
              content = fs.readFileSync(file, 'utf8');
            } catch {
              content = null;
            }
            expect(
              false,
              content === null
                ? 'no diagnostics.txt within 5 s'
                : `diagnostics.txt: ${checkDiagnosticsText(content, port)}`,
            );
          }
          const noted = await waitFor(
            () => hasEvent(profile, (e) => e === 'note diagnostics-written'),
            Math.max(250, deadline - Date.now()),
            100,
          );
          expect(noted, 'no "note diagnostics-written" line');
          return `${DIAGNOSTIC_FIELDS.length} lines, mode: owned, port: ${port}`;
        },
      },
      {
        name: 'extras.server-log',
        run: async () => {
          expect(
            (await logViews(browser)).length === 0,
            'a log view is open before the action',
          );
          const ready = `[desktop-server] ready on http://localhost:${port}/`;
          const request = await requestAction(
            launch,
            'show-server-log',
            runDir,
          );
          expect(request.exited, 'the action request did not exit');
          const shown = await waitFor(
            async () =>
              (await logViews(browser)).find((view) =>
                view.text.includes(ready),
              ),
            15_000,
          );
          if (!shown) {
            const views = await logViews(browser);
            expect(
              false,
              views.length === 0
                ? 'no launcher page in the log view within 15 s'
                : `the log view does not show "${ready}"`,
            );
          }
          // One such window at most: asking again brings it forward.
          await requestAction(launch, 'show-server-log', runDir);
          await sleep(1500);
          const count = pageTargets(browser, isLauncherPage).length;
          expect(count === 1, `${count} launcher pages after a second request`);
          // It follows the log: a line the server prints now appears within
          // 5 s, and the view is at the end.
          const nonce = `gev-e2e-follow-${process.pid}-${Date.now()}`;
          const printed = await fetch(
            `http://127.0.0.1:${port}/__print?line=${encodeURIComponent(nonce)}`,
            { signal: AbortSignal.timeout(5000) },
          ).catch(() => null);
          expect(
            printed?.status === 200,
            'the server did not print on request',
          );
          await printed.arrayBuffer().catch(() => {});
          const followed = await waitFor(
            async () =>
              (await logViews(browser)).find(
                (view) =>
                  view.text.includes(nonce) &&
                  view.fromEnd !== null &&
                  view.fromEnd <= FOLLOW_SLACK_PX,
              ),
            5000,
          );
          if (!followed) {
            const views = await logViews(browser);
            expect(
              false,
              views.some((view) => view.text.includes(nonce))
                ? `the new line is shown but the view is not at the end (${views.map((v) => v.fromEnd).join(', ')} px)`
                : 'a line printed after ready did not appear within 5 s',
            );
          }
          // The app quits cleanly with the log window open.
          expect(!launch.hasExited(), 'the app had already exited');
          const { exited, forced } = await stopLaunch(ctx, launch);
          expect(exited && !forced, 'the app did not exit within 15 s');
          expect(
            logEvents(launchLog(launch)).includes('quit'),
            'no "quit" line in desktop.log',
          );
          return `${followed.text.split('\n').length} lines shown, followed a new line, clean quit`;
        },
      },
    ];
    await runChecks(report, checks);
  } finally {
    if (launch) await stopLaunch(ctx, launch);
  }
}

// ---------------------------------------------------------------------------
// final (1 check).

/**
 * What the secret scan reads: every profile's logs folder and the run
 * folder's captured output (`app-<n>.out.log`, `plain-<port>.out.log`).
 */
export function scanTargets(runDir) {
  const logs = [];
  const files = [];
  for (const name of fs.readdirSync(runDir).sort()) {
    const full = path.join(runDir, name);
    if (/^profile-\d+$/.test(name)) {
      const dir = path.join(full, 'logs');
      if (fs.existsSync(dir)) logs.push(dir);
      // T16: what Copy Diagnostics wrote in E2E mode.
      const diagnostics = path.join(full, 'diagnostics.txt');
      if (fs.existsSync(diagnostics)) files.push(diagnostics);
    } else if (name.endsWith('.out.log')) {
      files.push(full);
    }
  }
  return { logs, all: [...logs, ...files] };
}

/**
 * Runs scan-secrets on the run's logs. It prints paths, never a value.
 * @returns {Promise<{ kind: 'ok'|'no-env'|'no-logs'|'failed', line: string }>}
 */
export async function scanRun(runDir) {
  const { logs, all } = scanTargets(runDir);
  if (logs.length === 0)
    return { kind: 'no-logs', line: 'no logs folder in the run folder' };
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      path.join(DESK, 'scripts/scan-secrets.mjs'),
      ...all,
    ]);
    const line = stdout.trim().split('\n')[0] ?? '';
    // With no .env there is nothing to compare with: not verified.
    if (/^secrets: no \.env/.test(line)) return { kind: 'no-env', line };
    return { kind: 'ok', line };
  } catch (error) {
    return {
      kind: 'failed',
      line: `scan-secrets exited ${error?.code}: ${
        String(error?.stdout ?? '')
          .trim()
          .split('\n')[0]
      }`,
    };
  }
}

async function finalPhase(ctx) {
  const { report, runDir } = ctx;
  const result = await scanRun(runDir);
  if (result.kind === 'ok') report.ok('final.no-secrets', result.line);
  else if (result.kind === 'no-env')
    report.skip('final.no-secrets', 'no .env to compare with');
  else report.fail('final.no-secrets', result.line);
}

// ---------------------------------------------------------------------------
// finder (T15: 22 checks; the installed app started through LaunchServices).

/**
 * Starts the installed app with /usr/bin/open (S29). `open` gives no handle:
 * the pid comes from `app pid=<n>` and is validated before it is used (D28).
 */
async function openApp(ctx, bundle, { profile, port, extraEnv = {} }) {
  const debugPort = await debugPortFor(ctx.options);
  refuseWhenStopping();
  const vars = {
    GEV_DESKTOP_E2E: '1',
    GEV_DESKTOP_USER_DATA: profile,
    GEV_DESKTOP_PORT: String(port),
    GEV_DESKTOP_VITE_CACHE_DIR: path.join(ctx.runDir, 'vite-cache'),
    GEV_DESKTOP_DOWNLOAD_DIR: path.join(ctx.runDir, 'downloads'),
    CCTV_PREFER_AUSTIN: '0',
    ...extraEnv,
  };
  const envArgs = Object.entries(vars).flatMap(([name, value]) => [
    '--env',
    `${name}=${value}`,
  ]);
  // Known to the clean-up before `open` runs: its pid is read from the log
  // there if it is not known by then.
  const opened = { debugPort, profile, port, pid: null };
  ctx.opened.push(opened);
  await execFileAsync('/usr/bin/open', [
    '-n',
    '-a',
    bundle,
    ...envArgs,
    '--args',
    `--remote-debugging-port=${debugPort}`,
    ...APP_TEST_SWITCHES,
    `--gev-desktop-e2e-run=${ctx.runDir}`,
  ]);
  const pid = await waitFor(() => logAppPid(profile), 30_000);
  if (pid) {
    const valid = await validatePid(pid, ctx.runDir);
    if (valid.ok) opened.pid = pid;
    else throw new Error(`app pid ${pid}: ${valid.reason}`);
  }
  return opened;
}

/** The pid of the `app pid=<n>` line of a profile's log, or null. */
function logAppPid(profile) {
  const line = events(profile).find((e) => /^app pid=\d+ /.test(e));
  return line ? Number(/^app pid=(\d+)/.exec(line)[1]) : null;
}

/** Whether an opened app is known and still running. */
const openedAlive = (opened) => Boolean(opened?.pid) && pidExists(opened.pid);

/**
 * Stops an app started with `open`: SIGTERM to its validated pid, SIGKILL
 * (validated again) when it has not gone within `ms`. A pid not known yet is
 * read from the log first.
 * @returns {Promise<{ known: boolean, exited: boolean, forced: boolean }>}
 */
async function stopOpened(opened, runDir, ms = STOP_MS) {
  if (!opened.pid) {
    const pid = logAppPid(opened.profile);
    if (pid && (await validatePid(pid, runDir)).ok) opened.pid = pid;
  }
  if (!opened.pid) return { known: false, exited: false, forced: false };
  if (!pidExists(opened.pid))
    return { known: true, exited: true, forced: false };
  const valid = await validatePid(opened.pid, runDir);
  if (!valid.ok) {
    return { known: true, exited: !pidExists(opened.pid), forced: false };
  }
  process.kill(opened.pid, 'SIGTERM');
  if (await waitFor(() => !pidExists(opened.pid), ms, 200)) {
    return { known: true, exited: true, forced: false };
  }
  if ((await validatePid(opened.pid, runDir)).ok) {
    process.kill(opened.pid, 'SIGKILL');
    await waitFor(() => !pidExists(opened.pid), 5000, 200);
  }
  return { known: true, exited: !pidExists(opened.pid), forced: true };
}

/**
 * (a) and (b) of T15. Returns the installed bundle when it may be used for
 * (c), or null when every check has been failed already.
 */
async function finderOwnedAndAttached(ctx) {
  const { report, runDir, options } = ctx;
  const buildInfo = readBuildInfo();
  const runtimes = buildInfo?.node?.path ? ['system', 'builtin'] : ['builtin'];
  const names = [
    ...runtimes.flatMap((rt) => [
      `finder.${rt}.owned`,
      `finder.${rt}.env`,
      `finder.${rt}.quit`,
    ]),
    'finder.attach',
    ...BOOT_CHECKS.map((name) => `finder.${name}`),
    'finder.attach-quit',
  ];
  const bundle =
    options.appPath ??
    installedAppCandidates(os.homedir()).find((p) => fs.existsSync(p));
  const realNames = options.finderReal ? ['finder.real'] : [];
  if (!bundle || !fs.existsSync(bundle)) {
    failAll(report, [...names, ...realNames], 'no installed app');
    return null;
  }
  const [installed, built] = await Promise.all([
    cdHash(bundle),
    cdHash(path.join(DESK, 'release/mac-arm64', `${APP_NAME}.app`)),
  ]);
  if (!installed || installed !== built) {
    failAll(
      report,
      [...names, ...realNames],
      'the installed copy differs from the build (CDHash)',
    );
    return null;
  }
  report.note(`installed app: ${bundle}`);

  // (a) The app's own server on the fixture, once per runtime, port P+4.
  const fixture = await fixtureProject(ctx);
  const fixtureReal = fs.realpathSync.native(fixture.root);
  const received = path.join(fixture.root, 'received-config.json');
  const ownedPort = options.port + 4;
  for (const rt of runtimes) {
    fs.rmSync(received, { force: true });
    const profile = createProfile(runDir, ctx.nextProfile());
    let opened = null;
    let serverPid = null;
    let runtimeVersion = null;
    await runChecks(report, [
      {
        name: `finder.${rt}.owned`,
        fatal: true,
        run: async () => {
          opened = await openApp(ctx, bundle, {
            profile,
            port: ownedPort,
            extraEnv: {
              GEV_DESKTOP_PROJECT_ROOT: fixture.root,
              GEV_DESKTOP_RUNTIME: rt,
            },
          });
          expect(opened.pid, 'no app pid line within 30 s');
          const browser = await connectBrowser(opened.debugPort);
          expect(browser, 'the debugging port did not answer within 30 s');
          ctx.browser = browser;
          const started = await waitFor(
            () =>
              hasEvent(profile, (e) =>
                e.startsWith(`start mode=owned port=${ownedPort} `),
              ),
            60_000,
          );
          expect(
            started,
            `start line: ${events(profile).find((e) => e.startsWith('start ')) ?? 'none'}`,
          );
          const line = events(profile).find((e) =>
            /^runtime=(system|builtin) node=/.test(e),
          );
          expect(
            line?.startsWith(`runtime=${rt} `),
            `runtime line: ${line ?? 'none'}`,
          );
          runtimeVersion = /node=(\S+)/.exec(line)[1];
          serverPid = serverPids(profile)[0] ?? null;
          expect(serverPid, 'no server pid line');
          const page = await findPage(
            browser,
            (url) => url.startsWith(`http://localhost:${ownedPort}/`),
            30_000,
          );
          expect(page, `no page on http://localhost:${ownedPort}/`);
          return line;
        },
      },
      {
        name: `finder.${rt}.env`,
        run: async () => {
          const data = JSON.parse(fs.readFileSync(received, 'utf8'));
          expect(
            JSON.stringify(data.env) ===
              JSON.stringify({ GEV_LAUNCHER: null, HOST: null, PORT: null }),
            `env ${JSON.stringify(data.env)}`,
          );
          expect(data.runtime.cwd === fixtureReal, `cwd ${data.runtime.cwd}`);
          expect(
            String(data.runtime.path).split(':').includes('/opt/homebrew/bin'),
            'PATH lacks /opt/homebrew/bin',
          );
          expect(
            data.runtime.node === runtimeVersion,
            `node ${data.runtime.node}, log says ${runtimeVersion}`,
          );
          if (rt === 'system') {
            expect(
              data.runtime.electron === null && data.runtime.runAsNode === null,
              `electron ${data.runtime.electron}, runAsNode ${data.runtime.runAsNode}`,
            );
          } else {
            expect(data.runtime.electron, 'not running inside Electron');
          }
          return `node ${data.runtime.node}`;
        },
      },
      {
        name: `finder.${rt}.quit`,
        run: async () => {
          await closeBrowser(ctx);
          expect(openedAlive(opened), 'the app had already exited');
          const stop = await stopOpened(opened, runDir);
          expect(
            stop.exited && !stop.forced,
            'the app did not exit within 15 s',
          );
          expect(!pidExists(serverPid), 'the server process still exists');
          expect(
            await portClosed(ownedPort),
            `port ${ownedPort} still accepts connections`,
          );
        },
      },
    ]);
    await closeBrowser(ctx);
    if (opened) await stopOpened(opened, runDir);
  }

  // (b) The real web app in a Finder-style launch: the app attaches to a
  // plain server this script started, port P+5, and never reads the folder.
  const attachPort = options.port + 5;
  const bNames = names.slice(runtimes.length * 3);
  const projectRoot = buildInfo?.projectRoot ?? PROJECT;
  let plain;
  try {
    plain = await startPlainServer(ctx, {
      root: projectRoot,
      port: attachPort,
      cacheName: 'vite-cache-3',
    });
  } catch (error) {
    failAll(report, bNames, error.message);
    return bundle;
  }
  try {
    // Guard: the app must find this server, or it would start its own on the
    // real folder through LaunchServices (the macOS prompt). Asked as the
    // app asks (D7).
    const seen = await probeServer({
      port: attachPort,
      projectRoot,
      fetchImpl: fetch,
    });
    if (seen.kind !== 'gev-same-root') {
      failAll(
        report,
        bNames,
        `the plain server is not recognised (${seen.kind}); the app was not started`,
      );
      return bundle;
    }
    const profile = createProfile(runDir, ctx.nextProfile());
    let opened = null;
    let attached = false;
    await runChecks(report, [
      {
        name: 'finder.attach',
        run: async () => {
          opened = await openApp(ctx, bundle, { profile, port: attachPort });
          expect(opened.pid, 'no app pid line within 30 s');
          // A short limit: an app that does not attach is starting its own
          // server on the real folder, which is when macOS asks. Any sign
          // of that stops it at once.
          const line = await waitFor(() => {
            const list = events(profile);
            return (
              list.find((e) => e.startsWith('start mode=')) ??
              list.find(
                (e) =>
                  /^server pid=/.test(e) ||
                  e.startsWith('failure ') ||
                  e.startsWith('start-error '),
              )
            );
          }, 20_000);
          const ok =
            Boolean(
              line?.startsWith(`start mode=attached port=${attachPort} `),
            ) && serverPids(profile).length === 0;
          if (!ok) {
            await stopOpened(opened, runDir);
            expect(
              serverPids(profile).length === 0,
              'the app started a server',
            );
            throw new Error(`start line: ${line ?? 'none within 20 s'}`);
          }
          attached = true;
        },
      },
    ]);
    if (!attached) {
      // Stopped at once (finally): an app that did not attach may be
      // starting its own server on the real folder.
      failAll(report, bNames.slice(1), 'the app did not attach');
      return bundle;
    }
    await bootChecks(ctx, opened, {
      origin: `http://localhost:${attachPort}`,
      prefix: 'finder.boot',
    });
    await runChecks(report, [
      {
        name: 'finder.attach-quit',
        run: async () => {
          await closeBrowser(ctx);
          expect(openedAlive(opened), 'the app had already exited');
          const stop = await stopOpened(opened, runDir);
          expect(
            stop.exited && !stop.forced,
            'the app did not exit within 15 s',
          );
          const code = await statusCode(
            `http://localhost:${attachPort}/api/setup/status`,
          );
          expect(code === 200, `the plain server answers ${code}`);
          const stopped = await plain.stop();
          expect(stopped, 'the plain server did not stop on SIGTERM');
          expect(
            await portClosed(attachPort),
            `port ${attachPort} still accepts connections`,
          );
        },
      },
    ]);
  } finally {
    await closeBrowser(ctx);
    for (const opened of ctx.opened) await stopOpened(opened, runDir);
    await plain.stop();
  }
  return bundle;
}

/**
 * (c) `finder.real`, only with --finder-real: the real project and the app's
 * own server through `open`, port P. macOS may show its question about the
 * Desktop folder.
 */
async function finderRealPhase(ctx, bundle) {
  const { report, runDir, options } = ctx;
  const port = options.port;
  const origin = `http://localhost:${port}`;
  const profile = createProfile(runDir, ctx.nextProfile());
  let opened = null;
  try {
    await runChecks(report, [
      {
        name: 'finder.real',
        run: async () => {
          opened = await openApp(ctx, bundle, { profile, port });
          expect(opened.pid, 'no app pid line within 30 s');
          const browser = await connectBrowser(opened.debugPort);
          expect(browser, 'the debugging port did not answer within 30 s');
          ctx.browser = browser;
          const outcome = await waitFor(
            async () => {
              for (const target of pageTargets(browser, (url) =>
                url.startsWith(`${origin}/`),
              )) {
                const page = await target.page();
                if (page && (await pageIsReady(page).catch(() => false)))
                  return 'ready';
              }
              for (const target of pageTargets(browser, (url) =>
                url.endsWith('/src/ui/launcher.html'),
              )) {
                const page = await target.page();
                const waiting = await page
                  ?.evaluate((hint) => {
                    const visible = (el) =>
                      Boolean(el) &&
                      el.hidden !== true &&
                      el.getClientRects().length > 0;
                    const hintEl = document.querySelector('[data-role="hint"]');
                    return (
                      document.getElementById('launcher')?.dataset.view ===
                        'starting' &&
                      visible(hintEl) &&
                      hintEl.textContent.includes(hint) &&
                      visible(document.querySelector('[data-action="quit"]'))
                    );
                  }, PERMISSION_HINT)
                  .catch(() => false);
                if (waiting) return 'waiting';
              }
              return null;
            },
            30_000,
            500,
          );
          expect(
            outcome,
            'within 30 s neither a ready page nor the hint with a Quit button',
          );
          await closeBrowser(ctx);
          expect(openedAlive(opened), 'the app had already exited');
          const stop = await stopOpened(opened, runDir, 8000);
          expect(
            stop.exited && !stop.forced,
            'the app did not exit within 8 s',
          );
          await waitFor(async () => (await pgrepRun(runDir)) === '', 3000);
          const left = await pgrepRun(runDir);
          expect(left === '', `processes of this run remain: ${left}`);
          return outcome === 'ready'
            ? 'page ready: access was allowed earlier'
            : 'waiting for macOS: the hint and Quit are shown';
        },
      },
    ]);
  } finally {
    await closeBrowser(ctx);
    if (opened) await stopOpened(opened, runDir);
  }
}

/**
 * The finder phase. Its logs get the same secret scan as `final`: a hit is
 * a failure (`finder.no-secrets`), a clean result is a note, so the phase
 * keeps the spec's totals.
 */
async function finderPhase(ctx) {
  try {
    const bundle = await finderOwnedAndAttached(ctx);
    if (bundle && ctx.options.finderReal) await finderRealPhase(ctx, bundle);
  } finally {
    const result = await scanRun(ctx.runDir);
    if (result.kind === 'failed')
      ctx.report.fail('finder.no-secrets', result.line);
    else if (result.kind === 'no-env')
      ctx.report.note('finder logs: no .env to compare with, not scanned');
    else if (result.kind === 'no-logs') ctx.report.note('finder logs: none');
    else ctx.report.note(`finder logs: ${result.line}`);
  }
}

// ---------------------------------------------------------------------------
// intro (the opening, SPEC 6 and 11; not a default phase: run it with
// --only intro). Every launch has GEV_DESKTOP_INTRO=1 except the one that
// shows the switch off, and every launch is muted (--mute-audio; the shell
// also mutes the overlay's contents in a test run). Fixture launches on port
// P+4, the real project's on port P (its video plays to the end while the
// project's own server starts).

export const INTRO_CHECKS = Object.freeze([
  'intro.window-first',
  'intro.prefs-written',
  'intro.video-plays',
  'intro.page-held',
  'intro.smooth',
  'intro.shell-attr',
  'intro.dark-frame',
  'intro.handoff',
  'intro.view-menu',
  'intro.reload',
  'intro.restart',
  'intro.skip',
  'intro.silent-page',
  'intro.media-seek',
  'intro.close-window',
  'intro.server-fails',
  'intro.start-fails',
  'intro.default-off',
  'intro.menu',
  'intro.prefs-video-off',
  'intro.song-plays-on',
  'intro.song-ends',
  'intro.song-reload-ended',
  'intro.stop-music',
  'intro.song-restart-ended',
  'intro.song-own-sound',
  'intro.prefs-sound-off',
  'intro.prefs-broken',
  'intro.prefs-unreadable',
  'intro.overlay-crash',
  'intro.restart-loading',
  'intro.restart-tail',
  'intro.restart-video',
  'intro.escape-held',
  'intro.handoff-light',
  'intro.no-media',
  'intro.broken-overlay',
  'intro.song-webaudio',
  'intro.song-element',
  'intro.song-continues',
  'intro.real-page',
  'intro.name-home',
  'intro.real-no-card',
  'intro.second-window',
]);

/**
 * Run in the overlay page during the video (before its song exists): an
 * analyser on the song's gain where it meets the speakers, the song's
 * elements with their times, and with `deaf` every analyser hears nothing
 * (the guard of SPEC 12.5 must then hand the song to a plain element).
 */
function songHooks(deaf) {
  const rec = { analyser: null, elements: [], starts: [], last: {} };
  window.__mxSong = rec;
  rec.float = AnalyserNode.prototype.getFloatTimeDomainData;
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...rest) {
    const result = connect.call(this, destination, ...rest);
    if (
      destination instanceof AudioDestinationNode &&
      this instanceof GainNode &&
      !rec.analyser
    ) {
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 2048;
      connect.call(this, analyser);
      rec.analyser = analyser;
    }
    return result;
  };
  if (deaf)
    AnalyserNode.prototype.getFloatTimeDomainData = function (buffer) {
      buffer.fill(0);
    };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    if (this.localName === 'audio' && !rec.elements.includes(this)) {
      rec.elements.push(this);
      const index = rec.elements.length;
      const element = this;
      element.addEventListener(
        'playing',
        () => rec.starts.push([index, element.currentTime]),
        { once: true },
      );
      const id = setInterval(() => {
        if (!element.paused && element.getAttribute('src'))
          rec.last[index] = element.currentTime;
        else if (!element.getAttribute('src')) clearInterval(id);
      }, 20);
    }
    return play.apply(this, args);
  };
  return true;
}

/**
 * Run in the overlay page: the song's level (RMS) over `ms`, from the
 * analyser on its gain (Web Audio), or, with `element`, from an analyser of
 * this check's own on the plain element that plays it now.
 */
function songLevel(ms, element) {
  const rec = window.__mxSong;
  AnalyserNode.prototype.getFloatTimeDomainData = rec.float;
  let analyser = rec.analyser;
  let playing = null;
  if (element) {
    playing = rec.elements.filter((e) => !e.paused).at(-1) ?? null;
    if (!playing) return Promise.resolve({ rms: null, why: 'nothing plays' });
    const context = new AudioContext();
    const source = context.createMediaElementSource(playing);
    analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    analyser.connect(context.destination);
  }
  if (!analyser) return Promise.resolve({ rms: null, why: 'no analyser' });
  const buffer = new Float32Array(analyser.fftSize);
  return new Promise((resolve) => {
    let sum = 0;
    let count = 0;
    const begin = performance.now();
    const tick = () => {
      analyser.getFloatTimeDomainData(buffer);
      for (const value of buffer) sum += value * value;
      count += buffer.length;
      if (performance.now() - begin < ms) setTimeout(tick, 50);
      else
        resolve({
          rms: Math.sqrt(sum / Math.max(1, count)),
          elements: rec.elements.map((e) => ({
            paused: e.paused,
            src: Boolean(e.getAttribute('src')),
            volume: e.volume,
          })),
          starts: rec.starts,
          last: rec.last,
          way: document.documentElement.getAttribute('data-mx-song-audio'),
          latency: document.documentElement.getAttribute('data-mx-latency'),
        });
    };
    setTimeout(tick, 60);
  });
}

/**
 * An Escape key event for Input.dispatchKeyEvent as the keyboard sends it.
 * Measured on the built app (SPEC 13.5): a key sent through the debugging
 * port reaches the shell's before-input-event only with macOS's own key
 * code (53, kVK_Escape); without it the overlay page gets the press and
 * every repeat directly and the shell never sees them.
 * @param {'rawKeyDown'|'keyUp'} type
 * @param {{ repeat?: boolean }} [options] repeat: a repeat of a held key
 */
export function escapeKeyEvent(type, { repeat = false } = {}) {
  return {
    type,
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 53,
    ...(repeat ? { autoRepeat: true } : {}),
  };
}

/**
 * Where a start must enter the song (SPEC 12.6, 12.10 point 1), from
 * song.json and the place the last start kept (seconds, or null): with
 * strong entry points the strong one just before the place, else
 * firstStart (nothing kept, a place before every strong one, or within
 * 12 s of the end); without them the bar start before the place, else the
 * top.
 * @param {{ duration: number, starts?: number[], strongStarts?: number[], firstStart?: number }} song
 * @param {number|null} place
 * @returns {number}
 */
export function expectedSongEntry(song, place) {
  const usable =
    Number.isFinite(place) && place >= 0 && place < song.duration - 12;
  const strong = (song.strongStarts ?? []).slice().sort((a, b) => a - b);
  if (strong.length > 0) {
    const first = strong.includes(song.firstStart)
      ? song.firstStart
      : strong[0];
    if (!usable) return first;
    return strong.filter((t) => t <= place + 1e-9).at(-1) ?? first;
  }
  if (!usable) return 0;
  return (song.starts ?? []).filter((t) => t <= place + 1e-9).at(-1) ?? 0;
}

/** How long after "go" the header's title must still be hidden (ms). */
const HOME_WAY_MS = 550;
const drawnBox = (box) => Array.isArray(box) && box[2] > 0 && box[3] > 0;
const sameBox = (a, b, px) =>
  drawnBox(a) && drawnBox(b) && a.every((v, i) => Math.abs(v - b[i]) <= px);
const centreOf = (box) => [box[0] + box[2] / 2, box[1] + box[3] / 2];
const tenth = (value) => Math.round(value * 10) / 10;

/**
 * The new ending as the real page recorded it (SPEC 18, the Mac app's
 * default since finaleLight is false): the page's cover is black and holds
 * the lettering, still, until "go"; after "go" the black dissolves, the
 * lettering glides away from where the cover had it, the header's title
 * (#title-wordmark) stays hidden while the name is on its way, and at the
 * latest `limitMs` after "go" the cover is gone and the title is shown
 * where the name arrived.
 * @param {{ attrs: Array<[string, string, number]>, frames: Array<{ at: number, root: boolean, name: number[]|null, black: number|null, title: number|null, titleBox: number[]|null }>, removedAt: number|null }} rec
 *   attrs: the page's attribute changes [name, value, page ms]; frames:
 *   one per sample, boxes as [x, y, width, height] in CSS px
 * @returns {{ problems: string[], facts: object }}
 */
export function homeFindings(rec, { limitMs = 1600 } = {}) {
  const problems = [];
  const facts = {};
  const attrs = rec?.attrs ?? [];
  const frames = rec?.frames ?? [];
  const first = (name, values) =>
    attrs.find(([n, v]) => n === name && values.includes(v)) ?? null;
  const cover = first('data-mx-handoff', ['cover', 'cover-dark']);
  const veil = first('data-mx-veil', ['up']);
  const go = first('data-mx-handoff', ['go']);
  facts.cover = cover?.[1] ?? null;
  if (!cover) problems.push('no cover on the page');
  else if (cover[1] !== 'cover-dark')
    problems.push(`the cover was ${cover[1]}, not cover-dark`);
  if (!veil) problems.push("the page's cover never said it was up");
  if (!go) problems.push('no "go"');
  if (!cover || !veil || !go) return { problems, facts };
  const goAt = go[2];
  const after = (frame) => Math.round(frame.at - goAt);
  facts.veilMs = Math.round(veil[2] - cover[2]);
  facts.goAfterVeilMs = Math.round(goAt - veil[2]);

  // The cover holds the lettering on black, and it does not move, from the
  // moment the cover is up (the overlay is taken away then) until "go".
  const held = frames.filter((f) => f.at >= veil[2] && f.at <= goAt);
  facts.coverFrames = held.length;
  if (held.length === 0)
    problems.push('no picture of the page between its cover being up and "go"');
  const bare = held.find(
    (f) => !f.root || !drawnBox(f.name) || !(f.black >= 0.99),
  );
  if (bare)
    problems.push(
      `the cover without the lettering on black ${-after(bare)} ms before "go" (lettering ${JSON.stringify(bare.name)}, black ${bare.black})`,
    );
  const coverBox = held.find((f) => drawnBox(f.name))?.name ?? null;
  facts.nameBox = coverBox;
  const shifted = held.find(
    (f) => drawnBox(f.name) && !sameBox(f.name, coverBox, 0.5),
  );
  if (shifted)
    problems.push(
      `the lettering moved on the cover before "go": ${JSON.stringify(coverBox)} -> ${JSON.stringify(shifted.name)}`,
    );
  const titleBefore =
    held.filter((f) => Number.isFinite(f.title)).at(-1)?.title ?? 1;

  // While the name is on its way the header's own title is not shown.
  const way = frames.filter(
    (f) => f.at > goAt + 20 && f.at <= goAt + HOME_WAY_MS,
  );
  facts.hiddenFrames = way.length;
  if (way.length < 3)
    problems.push(
      `only ${way.length} picture(s) in the first ${HOME_WAY_MS} ms after "go"`,
    );
  const seen = way.find((f) => !(f.title <= 0.02));
  if (seen)
    problems.push(
      `the header's title was shown (opacity ${seen.title}) ${after(seen)} ms after "go", while the name was on its way`,
    );
  const glided = frames.some(
    (f) =>
      f.at > goAt &&
      f.at < goAt + limitMs &&
      f.root &&
      drawnBox(f.name) &&
      coverBox &&
      !sameBox(f.name, coverBox, 2),
  );
  if (!glided)
    problems.push(
      'the lettering did not glide (it stayed where the cover had it)',
    );
  const dissolving = frames.some(
    (f) => f.at > goAt && f.root && f.black > 0.05 && f.black < 0.95,
  );
  if (!dissolving)
    problems.push(
      'the black did not dissolve (no opacity between 0.05 and 0.95)',
    );

  // At the latest limitMs after "go": the cover gone, the title shown.
  const removedAt = rec?.removedAt;
  if (!Number.isFinite(removedAt)) problems.push('the cover was never removed');
  else {
    facts.removedMs = Math.round(removedAt - goAt);
    if (removedAt - goAt > limitMs)
      problems.push(
        `the cover went ${facts.removedMs} ms after "go" (at the latest ${limitMs} ms)`,
      );
  }
  const shownAgain = frames.find(
    (f) => f.at > goAt + 20 && f.title >= titleBefore - 0.02,
  );
  facts.titleShownMs = shownAgain ? after(shownAgain) : null;
  const end = frames.find((f) => f.at >= goAt + limitMs) ?? null;
  if (!end) problems.push(`no picture ${limitMs} ms after "go"`);
  else {
    if (end.root)
      problems.push(`the cover is still there ${limitMs} ms after "go"`);
    if (!(end.title >= titleBefore - 0.02))
      problems.push(
        `the title's opacity ${limitMs} ms after "go" is ${end.title} (before the ending ${titleBefore})`,
      );
    if (!drawnBox(end.titleBox))
      problems.push('the title has no box at the end');
  }
  // The name arrives where the title is.
  const last = frames
    .filter((f) => f.at > goAt && f.root && drawnBox(f.name))
    .at(-1);
  if (last && end && drawnBox(end.titleBox)) {
    const [nx, ny] = centreOf(last.name);
    const [tx, ty] = centreOf(end.titleBox);
    facts.landPx = tenth(Math.hypot(nx - tx, ny - ty));
    facts.landWidth = tenth(last.name[2] / end.titleBox[2]);
    if (Math.abs(nx - tx) > 8 || Math.abs(ny - ty) > 8)
      problems.push(
        `the name's last place ${JSON.stringify(last.name.map(tenth))} is ${tenth(nx - tx)}, ${tenth(ny - ty)} px from the title's ${JSON.stringify(end.titleBox)}`,
      );
    if (!(facts.landWidth >= 0.8 && facts.landWidth <= 1.15))
      problems.push(
        `the name arrived ${facts.landWidth} times as wide as the title`,
      );
  }
  const coverTitle = held.find((f) => drawnBox(f.titleBox))?.titleBox;
  if (coverTitle && end && drawnBox(end.titleBox))
    facts.titleMovedPx = tenth(
      Math.max(...coverTitle.map((v, i) => Math.abs(v - end.titleBox[i]))),
    );
  return { problems, facts };
}

/**
 * The first-run card after the reveal (it opens only with ?welcome=1 since
 * 2026-11-29): how long the page was watched after its root went (ms), and
 * every moment (ms after the removal) at which something of the card was
 * there. `card` per frame: 'none', 'hidden', 'shown' or 'visible'.
 */
export function cardAfterReveal(rec) {
  const frames = rec?.frames ?? [];
  const from = rec?.removedAt;
  if (!Number.isFinite(from)) return { watchedMs: 0, seen: [] };
  const later = frames.filter((f) => f.at >= from);
  return {
    watchedMs: later.length ? Math.round(later.at(-1).at - from) : 0,
    seen: frames
      .filter((f) => f.card === 'shown' || f.card === 'visible')
      .map((f) => Math.round(f.at - from)),
  };
}

/**
 * Run in the real app page while its stand-by root is shown (before the
 * handoff): from the cover on, at every frame (and every 16 ms) until 1.9 s
 * after "go" and at least 0.7 s after the root went, the lettering's box on
 * the page's cover, the black's opacity, the header title's opacity and
 * box, and whether the first-run card is there; then where the keyboard
 * focus is. True once it watches (false while the page is not ready).
 */
function homeSampler() {
  if (window.__mxHome) return true;
  if (!document.body || !document.getElementById('mx-intro')) return false;
  const html = document.documentElement;
  const rec = {
    attrs: [],
    frames: [],
    removedAt: null,
    focus: null,
    inert: null,
    done: false,
  };
  window.__mxHome = rec;
  const now = () => performance.now();
  const box = (element) => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
  };
  const cardState = () => {
    const card = document.getElementById('first-run-launcher');
    if (!card) return 'none';
    if (card.classList.contains('visible')) return 'visible';
    return card.hidden ? 'hidden' : 'shown';
  };
  let started = false;
  let goAt = null;
  const sample = () => {
    const root = document.getElementById('mx-intro');
    const black = root?.querySelector('[data-mx-cover="black"]') ?? null;
    const title = document.getElementById('title-wordmark');
    rec.frames.push({
      at: now(),
      root: Boolean(root),
      name: box(root?.querySelector('[data-mx-cover="name"]') ?? null),
      black: black ? Number(getComputedStyle(black).opacity) : null,
      title: title ? Number(getComputedStyle(title).opacity) : null,
      titleBox: box(title),
      card: cardState(),
    });
  };
  const over = () => {
    const t = now();
    if (t - rec.frames[0].at > 12_000) return true;
    if (goAt === null || t < goAt + 1900) return false;
    return rec.removedAt !== null && t >= rec.removedAt + 700;
  };
  const finish = () => {
    if (rec.done) return;
    const active = document.activeElement;
    rec.focus = active?.closest?.('#first-run-launcher, #mx-intro')
      ? `${active.localName} in ${active.closest('#first-run-launcher') ? 'the card' : 'the root'}`
      : (active?.localName ?? 'nothing');
    rec.inert = document.body.inert === true;
    rec.done = true;
  };
  const start = () => {
    if (started) return;
    started = true;
    sample();
    const frame = () => {
      if (over()) return finish();
      sample();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const timer = setInterval(() => {
      if (over()) {
        clearInterval(timer);
        finish();
        return;
      }
      sample();
    }, 16);
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') {
        if (rec.removedAt === null && !document.getElementById('mx-intro'))
          rec.removedAt = now();
        continue;
      }
      const value = html.getAttribute(r.attributeName);
      rec.attrs.push([r.attributeName, value, now()]);
      if (r.attributeName !== 'data-mx-handoff') continue;
      if (value === 'cover' || value === 'cover-dark') start();
      if (value === 'go') goAt ??= now();
    }
    if (started) sample();
  }).observe(html, {
    attributes: true,
    attributeFilter: ['data-mx-handoff', 'data-mx-veil', 'data-mx-shell'],
    childList: true,
  });
  return true;
}

/** The record of homeSampler once it is complete (null after 15 s). */
function homeRecordOf(page) {
  return waitFor(
    async () => {
      const r = await page
        .evaluate(() => window.__mxHome ?? null)
        .catch(() => null);
      return r?.done ? r : null;
    },
    15_000,
    100,
  );
}

/**
 * Whether a key pressed in the page reaches the app's document: nothing of
 * the opening (its key guard) and no card holds it back. Escape, because
 * the app only closes its search with it.
 * @returns {Promise<{ prevented: boolean }|null>}
 */
async function keyReachesApp(page) {
  await page.evaluate(() => {
    if (!window.__mxKeys) {
      window.__mxKeys = [];
      document.addEventListener(
        'keydown',
        (event) => window.__mxKeys.push([event.key, event.defaultPrevented]),
        true,
      );
    }
    window.__mxKeys.length = 0;
  });
  await page.keyboard.press('Escape');
  const keys = await waitFor(
    () =>
      page.evaluate(() =>
        window.__mxKeys?.some(([key]) => key === 'Escape')
          ? window.__mxKeys
          : null,
      ),
    2000,
    50,
  );
  const escape = keys?.find(([key]) => key === 'Escape');
  return escape ? { prevented: escape[1] } : null;
}

const INTRO_PAGE = /\/src\/ui\/intro\.html(?:[?#].*)?$/;

/**
 * A first picture presented later than this after the overlay page began
 * means the window got no frames from macOS (measured: 250 to 270 ms on the
 * screen, about 1000 ms for a window that was not on the screen).
 */
export const INTRO_LATE_PAINT_MS = 700;
const LAUNCHER_PAGE = /\/src\/ui\/launcher\.html(?:[?#].*)?$/;

/** Targets of the overlay page right now (a view's contents is a target). */
export function introTargets(browser) {
  return browser.targets().filter((target) => INTRO_PAGE.test(target.url()));
}

/**
 * Whether the shell's log says that an opening is on, so that an overlay
 * is in a window: an `intro start` line with no `intro end` line after it.
 * The shell puts an overlay into a window only at an opening's start and
 * takes it out before that opening's end. After the opening the overlay's
 * page lives on unseen while its song plays on (SPEC 17.2 point 6), and a
 * later load may start the song in a song-only page that is never put into
 * a window (point 7); neither can tell by itself that it is not shown:
 * their `visibilityState` says `visible` (the shell switches their
 * background throttling off), and since the dark ending (2026-11-29) the
 * overlay's page, its view taken away, still gets animation frames (about
 * 120 a second, measured even with the page emptied, while the white
 * ending's gets none), so frames cannot tell either.
 * @param {string[]} lines the profile's `intro ` lines, in order
 */
export function openingOn(lines) {
  let on = false;
  for (const line of lines) {
    if (/^intro start( |$)/.test(line)) on = true;
    else if (/^intro end( |$)/.test(line)) on = false;
  }
  return on;
}

/**
 * The overlays in a window right now, by the shell's log (openingOn): the
 * overlay pages there are while an opening is on, else none.
 * @returns {string[]}
 */
export function overlaysInWindow(browser, lines) {
  if (!openingOn(lines)) return [];
  const pages = introTargets(browser).map((t) => t.url().replace(/^.*\//, ''));
  return pages.length ? pages : ['an opening is on (no overlay page yet)'];
}

/**
 * The animations that run in a page right now (an endless one keeps a
 * hidden page drawn at the screen's rate), as "class name" strings.
 */
async function runningAnimations(page) {
  return page
    .evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running')
        .map((a) => {
          const target = a.effect?.target;
          const name = target?.className?.baseVal ?? target?.className ?? '';
          return `${target?.localName ?? '?'}.${String(name).split(' ')[0]}`;
        }),
    )
    .catch(() => null);
}

/** The song-only pages (intro.html?only=song) right now. */
export function songOnlyTargets(browser) {
  return introTargets(browser).filter((target) =>
    /[?&]only=song\b/.test(target.url()),
  );
}

/**
 * The `song start` and `song end` lines of a profile's log (SPEC 17.2
 * point 6), in order.
 * @returns {Array<{ kind: 'start'|'end', way?: string, at?: number, reason?: string, ms?: number, line: string }>}
 */
export function songLines(lines) {
  const out = [];
  for (const line of lines) {
    let m = /^song start way=(opening|load) at=(\S+)$/.exec(line);
    if (m) {
      out.push({ kind: 'start', way: m[1], at: Number(m[2]), line });
      continue;
    }
    m = /^song end reason=(\S+) ms=(\d+)$/.exec(line);
    if (m) out.push({ kind: 'end', reason: m[1], ms: Number(m[2]), line });
  }
  return out;
}

/**
 * Writes the song's kept place (SPEC 12.6) into a fresh profile before its
 * first launch, as the overlay keeps it: localStorage of the file:// origin
 * (every file:// page shares it), key gev:intro-song-at:v1. Done by the
 * bare Electron of desktop/node_modules (the same Chromium as the built
 * app) with no window, muted, the mock keychain, no Dock icon: it loads a
 * file:// page of this run that writes the place, and quits (which writes
 * localStorage to disk). The intro phase enters the song near its end this
 * way, so that its end comes within seconds (SPEC 17.2 point 13).
 */
export async function seedSongPlace(runDir, profile, text, ms = 20_000) {
  const dir = path.join(runDir, `seed-${path.basename(profile)}`);
  fs.mkdirSync(dir, { recursive: true });
  const html = path.join(dir, 'seed.html');
  fs.writeFileSync(
    html,
    `<!doctype html><meta charset="utf-8"><script>localStorage.setItem('gev:intro-song-at:v1', ${JSON.stringify(text)});</script>\n`,
  );
  const main = path.join(dir, 'seed.cjs');
  fs.writeFileSync(
    main,
    [
      "const { app, BrowserWindow } = require('electron');",
      `app.setPath('userData', ${JSON.stringify(profile)});`,
      'app.dock?.hide();',
      'app.whenReady().then(async () => {',
      '  const win = new BrowserWindow({ show: false });',
      `  await win.loadFile(${JSON.stringify(html)});`,
      '  const back = await win.webContents.executeJavaScript("localStorage.getItem(\'gev:intro-song-at:v1\')");',
      "  process.stdout.write('seeded ' + back + '\\n');",
      '  win.destroy();',
      '  app.quit();',
      '});',
      '',
    ].join('\n'),
  );
  const electron = createRequire(path.join(DESK, 'package.json'))('electron');
  const child = spawn(
    electron,
    [
      main,
      '--mute-audio',
      '--use-mock-keychain',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-background-timer-throttling',
    ],
    { cwd: dir, env: launchEnv({ runDir, profile, port: 0, dev: true }) },
  );
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', () => {});
  const code = await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(ms).then(() => 'timeout'),
  ]);
  if (code === 'timeout') child.kill('SIGKILL');
  const seeded = /^seeded (.*)$/m.exec(out)?.[1] ?? null;
  if (code !== 0 || seeded !== text)
    throw new Error(
      `the kept place was not seeded (exit ${code}): ${out.trim()}`,
    );
  return seeded;
}

async function pageOf(target) {
  try {
    const page = await target.page();
    if (page) return page;
  } catch {
    // not a page target
  }
  try {
    return (await target.asPage?.()) ?? null;
  } catch {
    return null;
  }
}

/** The overlay page, once its target exists. */
async function introPage(browser, ms) {
  const target = await waitFor(() => introTargets(browser)[0], ms, 100);
  return target ? pageOf(target) : null;
}

/** Every target URL the app shows from now on (launcher pages included). */
function watchTargets(browser) {
  const seen = [];
  const note = (target) => seen.push(target.url());
  for (const target of browser.targets()) note(target);
  browser.on('targetcreated', note);
  browser.on('targetchanged', note);
  return {
    seen,
    stop: () => {
      browser.off('targetcreated', note);
      browser.off('targetchanged', note);
    },
  };
}

/** The `ms=` of a log line, or NaN. */
export function lineMs(line) {
  const match = / ms=(\d+)/.exec(String(line ?? ''));
  return match ? Number(match[1]) : Number.NaN;
}

/** The overlay's video as its page sees it (run in the page). */
function videoState() {
  const video = document.querySelector('video');
  if (!video) return null;
  const q = video.getVideoPlaybackQuality?.();
  return {
    t: video.currentTime,
    paused: video.paused,
    muted: video.muted,
    ended: video.ended,
    readyState: video.readyState,
    src: video.currentSrc,
    played:
      video.played.length > 0
        ? [video.played.start(0), video.played.end(0)]
        : null,
    total: q?.totalVideoFrames ?? null,
    dropped: q?.droppedVideoFrames ?? null,
  };
}

/** The takeover time the artwork gives (src/intro/data/look.json). */
function takeoverAt() {
  try {
    const look = JSON.parse(
      fs.readFileSync(path.join(PROJECT, 'src/intro/data/look.json'), 'utf8'),
    );
    return Number.isFinite(look.takeoverAt) ? look.takeoverAt : null;
  } catch {
    return null;
  }
}

/**
 * The `intro menu …` lines of a profile: what the real menu showed for the
 * opening's items (and Skip Opening's key equivalent), written by a test
 * run whenever they change.
 * @returns {Array<{ video: string, sound: string, skip: string, shortcut: string, below: string }>}
 */
export function introMenuLines(lines) {
  const out = [];
  for (const line of lines) {
    const m =
      /^intro menu opening-video=(on|off) opening-sound=(on|off) skip-opening=(enabled|disabled) shortcut=(\S+) below=(".*")$/.exec(
        line,
      );
    if (m)
      out.push({
        video: m[1],
        sound: m[2],
        skip: m[3],
        shortcut: m[4],
        below: JSON.parse(m[5]),
      });
  }
  return out;
}

/**
 * Writes `text` over the file `file` of the archive `archive`, in place and
 * padded inside a comment to the file's own length, so that the archive's
 * listing and every other file stay as they are. The intro phase breaks
 * the overlay's script this way in a clone of the built app (SPEC 13.3
 * point 20c). Throws when the text does not fit.
 * @param {{ statFile: Function, getRawHeader: Function }} asar @electron/asar
 * @param {string} archive
 * @param {string} file the path inside the archive
 * @param {string} text plain ASCII
 */
export function breakArchiveFile(asar, archive, file, text) {
  const entry = asar.statFile(archive, file);
  const size = Number(entry?.size);
  const head = `${text}/*`;
  const tail = '*/\n';
  if (!Number.isInteger(size) || head.length + tail.length > size)
    throw new Error(
      `${text.length} characters are longer than ${file} (${size} bytes)`,
    );
  const { headerSize } = asar.getRawHeader(archive);
  const body = Buffer.from(
    `${head}${' '.repeat(size - head.length - tail.length)}${tail}`,
    'utf8',
  );
  const fd = fs.openSync(archive, 'r+');
  try {
    fs.writeSync(
      fd,
      body,
      0,
      body.length,
      8 + headerSize + Number(entry.offset),
    );
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The View menu states a test run logs (SPEC 13.3 point 18), in order.
 * @param {string[]} lines
 * @returns {Array<{ reload: string, devtools: string, zoom: string }>}
 */
export function introViewMenuLines(lines) {
  const out = [];
  for (const line of lines) {
    const m =
      /^intro view-menu reload=(enabled|disabled) devtools=(enabled|disabled) zoom=(enabled|disabled)$/.exec(
        line,
      );
    if (m) out.push({ reload: m[1], devtools: m[2], zoom: m[3] });
  }
  return out;
}

/** The time of the first log line that starts with `prefix` (ms), or NaN. */
export function lineTime(text, prefix) {
  for (const line of String(text ?? '').split('\n')) {
    const at = line.indexOf(' ');
    if (at > 0 && line.slice(at + 1).startsWith(prefix))
      return Date.parse(line.slice(0, at));
  }
  return Number.NaN;
}

/**
 * Where the song that plays in an overlay or song-only page is (seconds),
 * read from its audio objects (not in the DOM), or null.
 */
async function songPlace(page) {
  const list = await mediaObjects(page).catch(() => []);
  const audio = list.find((m) => m.kind === 'audio' && !m.paused);
  return audio ? audio.t : null;
}

/** Every audio and video element of a page, also those not in the DOM. */
async function mediaObjects(page) {
  const proto = await page.evaluateHandle(() => HTMLMediaElement.prototype);
  try {
    const list = await page.queryObjects(proto);
    try {
      // The list also holds the audio and video prototypes themselves
      // (their chain has HTMLMediaElement.prototype): only elements count.
      return await list.evaluate((items) =>
        items
          .filter((m) => m !== m.constructor?.prototype)
          .map((m) => ({
            kind: m.tagName.toLowerCase(),
            src: m.currentSrc || m.getAttribute('src') || '',
            paused: m.paused,
            muted: m.muted,
            volume: m.volume,
            t: m.currentTime,
            connected: m.isConnected,
          })),
      );
    } finally {
      await list.dispose();
    }
  } finally {
    await proto.dispose();
  }
}

async function introPhase(ctx) {
  const { report, runDir, options } = ctx;
  const port = options.port + 4;
  const origin = `http://localhost:${port}`;
  const onOrigin = (url) => url.startsWith(`${origin}/`);
  const fixture = await fixtureProject(ctx);
  const lines = (profile) =>
    events(profile).filter((e) => e.startsWith('intro '));
  const find = (profile, prefix) =>
    lines(profile).find((line) => line.startsWith(prefix));

  /** One launch with the opening on (unless `intro: false`). */
  const launchWith = async ({
    mode = 'mx-speak',
    intro = true,
    root = fixture.root,
    at = port,
    settings = null,
    binary = options,
    profile: given = null,
    film = true,
  } = {}) => {
    // A given profile: a later start of the same person (the song goes on).
    const profile = given ?? createProfile(runDir, ctx.nextProfile());
    // The opening's settings are set the way a person's click leaves them:
    // intro-settings.json in the settings folder, before the launch. The
    // film is off by default since SPEC 17.2 point 5; a check about the
    // film gets a fresh profile with Opening Video on (a file with only
    // that switch: the others take their defaults, and the app does not
    // write over a file that is there). `film: false` leaves the profile
    // as a first start finds it.
    if (settings !== null)
      fs.writeFileSync(path.join(profile, 'intro-settings.json'), settings);
    else if (film && given === null)
      fs.writeFileSync(
        path.join(profile, 'intro-settings.json'),
        `${JSON.stringify({ version: 1, openingVideo: true })}\n`,
      );
    const extraEnv = {};
    if (root) extraEnv.GEV_DESKTOP_PROJECT_ROOT = root;
    if (intro) extraEnv.GEV_DESKTOP_INTRO = '1';
    if (mode) extraEnv.FAKE_VITE_MODE = mode;
    const launch = await startApp({
      options: binary,
      runDir,
      profile,
      port: at,
      extraEnv,
    });
    ctx.launches.push(launch);
    ctx.launch = launch;
    const browser = await connectBrowser(launch.debugPort);
    expect(browser, 'the debugging port did not answer within 30 s');
    ctx.browser = browser;
    return { launch, profile, browser };
  };

  // -- A: the speaking fixture page, the whole video, the handoff, a reload.
  let a = null;
  let watch = null;
  let overlay = null;
  let page = null;
  const checksA = [
    {
      name: 'intro.window-first',
      fatal: true,
      run: async () => {
        a = await launchWith();
        watch = watchTargets(a.browser);
        overlay = await introPage(a.browser, 15_000);
        expect(overlay, 'no overlay page within 15 s');
        const started = await waitFor(
          () =>
            find(a.profile, 'intro shown') &&
            hasEvent(a.profile, (e) => e.startsWith('start mode=')),
          60_000,
        );
        expect(started, 'no "intro shown" and "start mode=" lines within 60 s');
        const all = events(a.profile);
        const shown = all.findIndex((e) => e.startsWith('intro shown'));
        const start = all.findIndex((e) => e.startsWith('start mode='));
        expect(shown < start, '"start mode=" came before "intro shown"');
        expect(
          !watch.seen.some((url) => LAUNCHER_PAGE.test(url)),
          'a launcher page appeared',
        );
        return `${all[shown]}; ${find(a.profile, 'intro start')}`;
      },
    },
    {
      name: 'intro.video-plays',
      fatal: true,
      run: async () => {
        const first = await waitFor(
          async () => {
            const s = await overlay.evaluate(videoState);
            return s && !s.paused && s.t > 0.2 && s;
          },
          20_000,
          100,
        );
        expect(first, 'the video did not start playing within 20 s');
        await sleep(600);
        const later = await overlay.evaluate(videoState);
        expect(later.t > first.t + 0.3, `currentTime ${first.t} -> ${later.t}`);
        expect(!later.paused, 'paused');
        expect(later.readyState >= 3, `readyState ${later.readyState}`);
        expect(later.muted === false, 'the element is muted');
        expect(
          later.played && later.played[0] < 0.05,
          `played from ${later.played?.[0]}`,
        );
        const shown = find(a.profile, 'intro shown');
        return `t ${first.t.toFixed(2)} -> ${later.t.toFixed(2)} s, played from ${later.played[0].toFixed(3)} s, element not muted, contents muted by the shell (${find(a.profile, 'intro start')}); ${shown}; ${find(a.profile, 'intro wait-end') ?? 'no wait'}`;
      },
    },
    {
      name: 'intro.page-held',
      run: async () => {
        let samples = 0;
        let ready = false;
        const deadline = Date.now() + 45_000;
        while (!find(a.profile, 'intro video-done') && Date.now() < deadline) {
          if (hasEvent(a.profile, (e) => e.startsWith('start mode=')))
            ready = true;
          const pages = pageTargets(a.browser, onOrigin).length;
          expect(pages === 0, `a page on ${origin}/ while the video plays`);
          samples += 1;
          await sleep(250);
        }
        expect(ready, 'the server was never ready during the video');
        expect(
          find(a.profile, 'intro video-done'),
          'no video-done within 45 s',
        );
        return `${samples} samples while the video played, server ready, no page on the origin`;
      },
    },
    {
      name: 'intro.smooth',
      run: async () => {
        const done = find(a.profile, 'intro video-done');
        const match =
          /^intro video-done reason=(\S+) dropped=(\d+) total=(\d+) waits=(\d+)/.exec(
            done,
          );
        expect(match, `unreadable: ${done}`);
        const [, reason, dropped, total, waits] = match;
        expect(reason === 'ended', `reason=${reason}`);
        // The Mac's load is part of the answer: other work slows the
        // compositor (read it with the result).
        const load = os.loadavg()[0].toFixed(1);
        expect(
          Number(dropped) <= 2,
          `dropped=${dropped} of ${total} (load average ${load})`,
        );
        const playing = lineMs(find(a.profile, 'intro playing'));
        const span = (lineMs(done) - playing) / 1000;
        const expected = takeoverAt();
        if (expected !== null)
          expect(
            Math.abs(span - expected) <= 0.5,
            `playing -> video-done ${span.toFixed(2)} s, takeover at ${expected} s`,
          );
        return `dropped ${dropped} of ${total}, waits ${waits}, playing -> video-done ${span.toFixed(2)} s (takeover ${expected} s), load average ${load}`;
      },
    },
    {
      name: 'intro.menu',
      run: async () => {
        // No settings file: both on. Skip Opening is enabled while the video
        // plays and disabled after it (read from the real menu, logged).
        const menus = introMenuLines(lines(a.profile));
        expect(menus.length > 0, 'no "intro menu" line');
        for (const m of menus) {
          expect(
            m.video === 'on' && m.sound === 'on',
            `Opening Video ${m.video}, Opening Sound ${m.sound}`,
          );
          expect(m.below === 'Settings…', `the items are below ${m.below}`);
        }
        const skips = menus.map((m) => m.skip);
        const on = skips.indexOf('enabled');
        expect(on >= 0, `Skip Opening never enabled (${skips.join(',')})`);
        expect(
          skips.slice(on + 1).includes('disabled'),
          `Skip Opening still enabled after the video (${skips.join(',')})`,
        );
        // Esc is its key equivalent only while it is enabled.
        for (const m of menus)
          expect(
            m.shortcut === (m.skip === 'enabled' ? 'Escape' : 'none'),
            `Skip Opening ${m.skip} with the shortcut ${m.shortcut}`,
          );
        const states = menus.map((m) => `${m.skip}/${m.shortcut}`);
        return `${menus.length} menu states: ${states.join(' -> ')}; both items checked, below "Settings…"`;
      },
    },
    {
      name: 'intro.shell-attr',
      run: async () => {
        page = await findPage(a.browser, onOrigin, 15_000);
        expect(page, `no page on ${origin}/ within 15 s after video-done`);
        const head = await waitFor(
          () => page.evaluate(() => window.__mxHead),
          10_000,
        );
        expect(head, 'the head script did not run');
        expect(
          head.shell === 'overlay',
          `the head script saw data-mx-shell=${head.shell}`,
        );
        expect(head.readyState === 'loading', `readyState ${head.readyState}`);
        const globals = await page.evaluate(
          (source, flags) => {
            const pattern = new RegExp(source, flags);
            return Object.keys(window).filter((key) => pattern.test(key));
          },
          SHELL_GLOBAL_PATTERN.source,
          SHELL_GLOBAL_PATTERN.flags,
        );
        const own = globals.filter(
          (key) => !['__mxHead', '__mxPage', '__mxSilent'].includes(key),
        );
        expect(own.length === 0, `new globals: ${own.join(', ')}`);
        return `first head script (head children ${head.headChildren}) saw "overlay" at ${head.at} ms; no global from the shell`;
      },
    },
    {
      // SPEC 13.3 point 16 (13.5 point 25): the app asks macOS for the dark
      // appearance, so the window frame, menus and sheets are dark; the
      // page sees it as its colour scheme and keeps its own colours.
      name: 'intro.dark-frame',
      run: async () => {
        const seen = await page.evaluate(() => ({
          dark: matchMedia('(prefers-color-scheme: dark)').matches,
          scheme: getComputedStyle(document.documentElement).colorScheme,
          body: getComputedStyle(document.body).backgroundColor,
        }));
        expect(seen.dark === true, 'the page does not see a dark appearance');
        const overlayDark = await overlay
          .evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
          .catch(() => null);
        expect(overlayDark !== false, 'the overlay sees a light appearance');
        return `page: prefers-color-scheme dark, color-scheme ${seen.scheme || 'normal'}, body ${seen.body}; overlay dark ${overlayDark}`;
      },
    },
    {
      name: 'intro.handoff',
      run: async () => {
        const ended = await waitFor(() => find(a.profile, 'intro end'), 60_000);
        expect(ended, 'no "intro end" within 60 s');
        expect(ended.startsWith('intro end reason=ready'), ended);
        const all = lines(a.profile);
        const order = ['intro handoff', 'intro removed', 'intro end'].map((p) =>
          all.findIndex((line) => line.startsWith(p)),
        );
        expect(
          order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])),
          `order ${order}`,
        );
        const removed = find(a.profile, 'intro removed');
        expect(/ veil=page /.test(removed), removed);
        // Since SPEC 17.2 point 6 the opening ends with its picture: the
        // view is taken away, and its page lives on unseen while the song
        // plays on (the song session's, `song start way=opening` after the
        // end).
        const unseen = await waitFor(
          () => overlaysInWindow(a.browser, lines(a.profile)).length === 0,
          12_000,
        );
        expect(unseen, 'the overlay is still shown');
        const handed = await waitFor(
          () => songLines(events(a.profile)).find((x) => x.kind === 'start'),
          5000,
        );
        expect(
          handed?.way === 'opening',
          `after the end: ${handed?.line ?? 'no "song start" line'}`,
        );
        // The unseen page asks for no frames while its song plays on: after
        // the dark ending nothing runs in it any more (seen in the real app
        // on 2026-11-29: its eight breathing and three drift animations, all
        // endless, went on for as long as the song played).
        let running = null;
        const still = await waitFor(async () => {
          running = await runningAnimations(overlay);
          return Array.isArray(running) && running.length === 0;
        }, 3000);
        expect(
          still,
          `animations still run in the unseen overlay page: ${JSON.stringify(running)}`,
        );
        // The hand-over is part of the end: the shell gives the song to
        // the session and then writes its end line, in the same moment
        // (measured: "intro removed", "song start", "intro end" within 2 ms).
        const log = readLog(a.profile);
        const everything = events(a.profile);
        const handGap =
          lineTime(log, 'intro end') - lineTime(log, 'song start way=opening');
        expect(
          everything.indexOf(handed.line) >
            everything.findIndex((l) => l.startsWith('intro removed')) &&
            handGap >= 0 &&
            handGap <= 100,
          `"song start" not with the end: ${handGap} ms before "intro end"`,
        );
        // The default ending since 2026-11-29 is the dark one (finaleLight
        // false, SPEC 18): the shell asks the page for its black cover, then
        // "go". (The white one is checked in launch L, intro.handoff-light.)
        // The stand-in page's cover is a plain div (#mx-white, black here).
        const record = await waitFor(async () => {
          const r = await page.evaluate(() => window.__mxPage);
          return r?.faded ? r : null;
        }, 5000);
        expect(record, 'the page never faded its cover');
        const values = record.handoff.map(([value]) => value);
        expect(
          values.length === 2 &&
            values[0] === 'cover-dark' &&
            values[1] === 'go',
          `handoff ${values.join(',')}`,
        );
        const focus = await page.evaluate(() => ({
          has: document.hasFocus(),
          cover: Boolean(document.getElementById('mx-white')),
        }));
        expect(!focus.cover, 'the cover is still there');
        // The page gets the keyboard at the removal only in a focused
        // window: webContents.focus() activates the app on macOS (measured),
        // which must never happen while the person uses another app. A test
        // window is never focused, so this is the path of a normal launch
        // whose person moved to another app during the opening: the focus
        // waits for the window's next focus (logged just before "intro
        // removed"). The page's own view is reported.
        const all2 = lines(a.profile);
        const deferred = all2.indexOf(
          'intro focus-page deferred=window-not-focused',
        );
        expect(
          deferred > all2.findIndex((l) => l.startsWith('intro handoff')),
          'no "intro focus-page deferred=window-not-focused" after "intro handoff"',
        );
        expect(
          !all2.includes('intro focus-page now'),
          'the page was focused in a window that is not focused',
        );
        expect(
          !watch.seen.some((url) => LAUNCHER_PAGE.test(url)),
          'a launcher page appeared',
        );
        return `${removed}; ${ended}; ${handed.line}, the overlay out of the window by the log and no animation running in its page; page handoff ${values.join(' -> ')}; page focus deferred (window not focused), hasFocus at go ${record.focusAtGo}, now ${focus.has}; no launcher page`;
      },
    },
    {
      // SPEC 13.3 point 18: while the overlay covers the window, View →
      // Reload, Force Reload, Toggle Developer Tools and the zoom items are
      // disabled in the real menu; after the removal they are back.
      name: 'intro.view-menu',
      run: async () => {
        const all = lines(a.profile);
        const start = all.findIndex((l) => l.startsWith('intro start'));
        const removed = all.findIndex((l) => l.startsWith('intro removed'));
        expect(start >= 0 && removed > start, 'no start or removal line');
        const during = introViewMenuLines(all.slice(start, removed));
        const after = introViewMenuLines(all.slice(removed));
        const off = (m) =>
          m.reload === 'disabled' &&
          m.devtools === 'disabled' &&
          m.zoom === 'disabled';
        const on = (m) =>
          m.reload === 'enabled' &&
          m.devtools === 'enabled' &&
          m.zoom === 'enabled';
        expect(
          during.length > 0,
          'no View menu line while the overlay covered',
        );
        expect(during.every(off), `while covered: ${JSON.stringify(during)}`);
        expect(
          after.length > 0 && on(after[0]),
          `after: ${JSON.stringify(after)}`,
        );
        return `while the overlay covered: reload, devtools, zoom disabled (${during.length} line); after the removal enabled`;
      },
    },
    {
      name: 'intro.reload',
      run: async () => {
        const startsBefore = lines(a.profile).filter((l) =>
          l.startsWith('intro start'),
        ).length;
        // SPEC 17.2 point 7: a reload while the song plays does not
        // interrupt it (no second song, no end, its place goes on).
        const songsBefore = songLines(events(a.profile));
        expect(
          songsBefore.length === 1 && songsBefore[0].kind === 'start',
          `before the reload: ${songsBefore.map((x) => x.line).join(' | ') || 'no song line'}`,
        );
        const carrier = await introPage(a.browser, 1000);
        const placeBefore = carrier ? await songPlace(carrier) : null;
        await page.reload({ waitUntil: 'load', timeout: 30_000 });
        const record = await waitFor(async () => {
          const r = await page.evaluate(() => window.__mxPage);
          return r?.shell?.some(([value]) => value === 'gone') ? r : null;
        }, 10_000);
        const head = await page.evaluate(() => window.__mxHead);
        expect(record, `no "gone" after the reload (head saw ${head?.shell})`);
        expect(
          overlaysInWindow(a.browser, lines(a.profile)).length === 0,
          'an overlay came back',
        );
        await sleep(1500);
        expect(
          introTargets(a.browser).length === 1 &&
            songOnlyTargets(a.browser).length === 0,
          `overlay pages after the reload: ${introTargets(a.browser)
            .map((t) => t.url().replace(/^.*\//, ''))
            .join(', ')}`,
        );
        const songsAfter = songLines(events(a.profile));
        expect(
          songsAfter.length === 1,
          `the song after the reload: ${songsAfter.map((x) => x.line).join(' | ')}`,
        );
        const placeAfter = carrier ? await songPlace(carrier) : null;
        const startsAfter = lines(a.profile).filter((l) =>
          l.startsWith('intro start'),
        ).length;
        expect(startsAfter === startsBefore, 'a second "intro start"');
        const place =
          Number.isFinite(placeBefore) && Number.isFinite(placeAfter)
            ? `the song's element ${placeBefore.toFixed(2)} -> ${placeAfter.toFixed(2)} s`
            : `the song's element not readable in the DOM (${placeBefore} -> ${placeAfter})`;
        if (Number.isFinite(placeBefore) && Number.isFinite(placeAfter))
          expect(placeAfter > placeBefore + 1, place);
        return `head saw ${head.shell}, then data-mx-shell=gone at ${record.shell.find(([v]) => v === 'gone')[1]} ms; no overlay shown; the song went on through the reload (${songsAfter[0].line}, no second song, no end; ${place})`;
      },
    },
    {
      name: 'intro.restart',
      run: async () => {
        // Help → Restart Server: a new window, no overlay, the page's own
        // short loading page (data-mx-shell="page").
        const pidsBefore = serverPids(a.profile);
        const startsBefore = lines(a.profile).filter((l) =>
          l.startsWith('intro start'),
        ).length;
        const result = await requestAction(a.launch, 'restart-server', runDir);
        expect(result.exited, 'the second instance did not exit');
        const pids = await waitFor(() => {
          const list = serverPids(a.profile);
          return list.length > pidsBefore.length && list;
        }, 30_000);
        expect(pids, 'no new server pid line within 30 s');
        const fresh = await waitFor(async () => {
          for (const target of pageTargets(a.browser, onOrigin)) {
            const candidate = await target.page();
            const head = await candidate
              ?.evaluate(() => window.__mxHead)
              .catch(() => null);
            if (head?.shell === 'page') return { candidate, head };
          }
          return null;
        }, 30_000);
        expect(fresh, 'no new page with data-mx-shell=page within 30 s');
        await sleep(1000);
        expect(
          overlaysInWindow(a.browser, lines(a.profile)).length === 0,
          'an overlay appeared',
        );
        const startsAfter = lines(a.profile).filter((l) =>
          l.startsWith('intro start'),
        ).length;
        expect(startsAfter === startsBefore, 'a second "intro start"');
        // SPEC 17.2 point 7: Restart Server while the song plays: it goes
        // on through the gap between the windows (no end, no second song,
        // and no pause: the new window before its first paint is not "a
        // window that cannot be seen"; measured before the fix: `song
        // seen=off` and `on` 80 ms apart, a dip in the sound).
        const all3 = events(a.profile);
        const asked = all3.lastIndexOf('e2e-action restart-server');
        const dips = all3
          .slice(asked)
          .filter((l) => l.startsWith('song seen=off'));
        expect(
          dips.length === 0,
          `the song paused during Restart Server: ${all3
            .slice(asked)
            .filter((l) => l.startsWith('song '))
            .join(' | ')}`,
        );
        const songs = songLines(events(a.profile));
        expect(
          songs.length === 1 &&
            songs[0].kind === 'start' &&
            songOnlyTargets(a.browser).length === 0,
          `the song after Restart Server: ${songs.map((x) => x.line).join(' | ')}; ${songOnlyTargets(a.browser).length} song-only page`,
        );
        return `server pid ${pidsBefore.at(-1)} -> ${pids.at(-1)}; the new window's head script saw "page"; no overlay shown; the opening's song went on (${songs[0].line}, no end, no second song)`;
      },
    },
  ];
  try {
    await runChecks(report, checksA);
  } finally {
    watch?.stop();
    if (a) await stopLaunch(ctx, a.launch);
  }

  // -- B: the silent page (the preload's probe), skipped with Escape.
  let b = null;
  const checksB = [
    {
      name: 'intro.skip',
      fatal: true,
      run: async () => {
        b = await launchWith({ mode: 'mx-silent' });
        const view = await introPage(b.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const playing = await waitFor(
          async () => {
            const s = await view.evaluate(videoState);
            return s && !s.paused && s.t > 1 && s;
          },
          20_000,
          100,
        );
        expect(playing, 'the video did not play');
        const pressed = Date.now();
        await view.keyboard.press('Escape');
        const done = await waitFor(
          () => find(b.profile, 'intro video-done'),
          5000,
          50,
        );
        expect(done, 'no video-done within 5 s of Escape');
        expect(/reason=skipped/.test(done), done);
        const loaded = await findPage(b.browser, onOrigin, 5000);
        expect(loaded, `no page on ${origin}/ within 5 s`);
        const via = find(b.profile, 'intro skip')
          ? 'the shell (before-input-event)'
          : 'the overlay page';
        return `${done}; page ${Date.now() - pressed} ms after the key; Escape taken by ${via}`;
      },
    },
    {
      name: 'intro.silent-page',
      run: async () => {
        const ended = await waitFor(() => find(b.profile, 'intro end'), 40_000);
        expect(ended, 'no "intro end" within 40 s');
        expect(ended.startsWith('intro end reason=ready'), ended);
        const probe = find(b.profile, 'intro page-probe');
        expect(probe, 'no page-probe line');
        // Its page may live on unseen while the song plays on (SPEC 17.2
        // point 6): the view is gone from the window.
        const gone = await waitFor(
          () => overlaysInWindow(b.browser, lines(b.profile)).length === 0,
          12_000,
        );
        expect(gone, 'the overlay is still shown');
        const silent = await findPage(b.browser, onOrigin, 1000);
        const seen = await silent.evaluate(() => ({
          handoff: document.documentElement.getAttribute('data-mx-handoff'),
          shell: document.documentElement.getAttribute('data-mx-shell'),
          visible: document.visibilityState,
        }));
        expect(seen.visible === 'visible', `visibilityState ${seen.visible}`);
        return `${probe}; ${find(b.profile, 'intro removed')}; ${ended}; page data-mx-handoff=${seen.handoff}`;
      },
    },
  ];
  try {
    await runChecks(report, checksB);
  } finally {
    if (b) await stopLaunch(ctx, b.launch);
  }

  // -- C: a seek in the video, then the window is closed during it.
  let c = null;
  let cView = null;
  const checksC = [
    {
      name: 'intro.media-seek',
      fatal: true,
      run: async () => {
        c = await launchWith();
        cView = await introPage(c.browser, 15_000);
        expect(cView, 'no overlay page within 15 s');
        const playing = await waitFor(
          async () => {
            const s = await cView.evaluate(videoState);
            return s && !s.paused && s.t > 0.5 && s;
          },
          20_000,
          100,
        );
        expect(playing, 'the video did not play');
        const seek = await cView.evaluate(
          () =>
            new Promise((resolve) => {
              const video = document.querySelector('video');
              const started = performance.now();
              video.addEventListener(
                'seeked',
                () =>
                  resolve({
                    ms: performance.now() - started,
                    t: video.currentTime,
                  }),
                { once: true },
              );
              video.currentTime = 20;
              setTimeout(() => resolve(null), 3000);
            }),
        );
        expect(seek, 'no seeked event within 3 s');
        await sleep(500);
        const after = await cView.evaluate(videoState);
        expect(
          after.t > 20.2 && !after.paused,
          `after the seek t=${after.t} paused=${after.paused}`,
        );
        const src = decodeURIComponent(after.src);
        const packaged = options.app !== 'dev';
        if (packaged) {
          expect(
            src.includes('/app.asar/generated/intro/media/intro.mp4'),
            src,
          );
          const unpacked = path.join(
            path.dirname(appBinary(options).file),
            '../Resources/app.asar.unpacked/generated/intro/media/intro.mp4',
          );
          expect(fs.existsSync(unpacked), `no ${unpacked}`);
        }
        return `seeked to ${seek.t.toFixed(2)} s in ${Math.round(seek.ms)} ms, then t=${after.t.toFixed(2)} s; src ${src.slice(src.indexOf('/generated/'))}${packaged ? ' (read from app.asar.unpacked)' : ''}`;
      },
    },
    {
      name: 'intro.close-window',
      run: async () => {
        // The launch window's own contents (nothing loaded yet: puppeteer
        // does not list it) is a target too: closing it closes the window,
        // as Cmd+W would.
        const cdp = await c.browser.target().createCDPSession();
        const { targetInfos } = await cdp.send('Target.getTargets');
        const own = targetInfos.find(
          (t) => t.type === 'page' && (t.url === '' || t.url === 'about:blank'),
        );
        expect(own, 'no target for the window itself');
        const pids = serverPids(c.profile);
        await cdp
          .send('Target.closeTarget', { targetId: own.targetId })
          .catch(() => {});
        const exited = await Promise.race([
          c.launch.exited.then(() => true),
          sleep(15_000).then(() => false),
        ]);
        await closeBrowser(ctx);
        expect(
          exited,
          'the app did not quit within 15 s of the window closing',
        );
        const left = await waitFor(
          async () => (await pgrepRunPids(runDir)).length === 0,
          10_000,
        );
        expect(left, `processes of this run remain: ${await pgrepRun(runDir)}`);
        for (const pid of pids)
          expect(!pidExists(pid), `server pid ${pid} still exists`);
        const log = readLog(c.profile);
        // Read from the line's start: no other line's text can pass for it.
        expect(
          logEvents(log).some((l) =>
            l.startsWith('intro end reason=window-closed'),
          ),
          'no "intro end reason=window-closed"',
        );
        return `${logEvents(log).find((l) => l.startsWith('intro end'))}; app and server gone, nothing of the run left`;
      },
    },
  ];
  try {
    await runChecks(report, checksC);
  } finally {
    if (c) await stopLaunch(ctx, c.launch);
  }

  // -- D: the server dies during the video.
  let d = null;
  const checksD = [
    {
      name: 'intro.server-fails',
      run: async () => {
        d = await launchWith();
        const view = await introPage(d.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const pid = await waitFor(() => serverPids(d.profile)[0], 30_000);
        expect(pid, 'no server pid line');
        const playing = await waitFor(
          async () => {
            const s = await view.evaluate(videoState);
            return s && !s.paused && s.t > 0.5 && s;
          },
          20_000,
          100,
        );
        expect(playing, 'the video did not play');
        const valid = await validatePid(pid, runDir, { server: true });
        expect(valid.ok, valid.reason);
        process.kill(-pid, 'SIGKILL');
        const launcher = await findPage(
          d.browser,
          (url) => LAUNCHER_PAGE.test(url),
          10_000,
        );
        expect(launcher, 'no launcher window within 10 s');
        const error = await waitFor(
          () =>
            launcher.evaluate(
              () =>
                document.getElementById('launcher')?.dataset.view === 'error',
            ),
          10_000,
        );
        expect(error, 'the launcher is not in its error view');
        const gone = await waitFor(
          () => introTargets(d.browser).length === 0,
          5000,
        );
        expect(gone, 'the overlay is still there (its sound would go on)');
        expect(
          pageTargets(d.browser, onOrigin).length === 0,
          'a page on the origin is left',
        );
        return `${find(d.profile, 'intro end')}; launcher error view, no overlay, no page`;
      },
    },
  ];
  try {
    await runChecks(report, checksD);
  } finally {
    if (d) await stopLaunch(ctx, d.launch);
  }

  // -- E: the start fails before the server (a folder that is not there).
  let e = null;
  const checksE = [
    {
      name: 'intro.start-fails',
      run: async () => {
        e = await launchWith({ root: path.join(runDir, 'no-such-folder') });
        const launcher = await findPage(
          e.browser,
          (url) => LAUNCHER_PAGE.test(url),
          30_000,
        );
        expect(launcher, 'no launcher window within 30 s');
        const error = await waitFor(
          () =>
            launcher.evaluate(
              () =>
                document.getElementById('launcher')?.dataset.view === 'error',
            ),
          10_000,
        );
        expect(error, 'the launcher is not in its error view');
        const gone = await waitFor(
          () => introTargets(e.browser).length === 0,
          5000,
        );
        expect(gone, 'the overlay is still there');
        const others = e.browser
          .targets()
          .filter((t) => t.type() === 'page' && !LAUNCHER_PAGE.test(t.url()));
        expect(
          others.length === 0,
          `other windows are left: ${others.map((t) => t.url() || '(blank)').join(', ')}`,
        );
        const failure = events(e.profile).find((l) => l.startsWith('failure '));
        return `${failure}; ${find(e.profile, 'intro end')}; only the launcher is left`;
      },
    },
  ];
  try {
    await runChecks(report, checksE);
  } finally {
    if (e) await stopLaunch(ctx, e.launch);
  }

  // -- F: the switch off (a plain test run): today's start, no overlay.
  let f = null;
  const checksF = [
    {
      name: 'intro.default-off',
      run: async () => {
        f = await launchWith({ intro: false });
        const watchF = watchTargets(f.browser);
        const loaded = await findPage(f.browser, onOrigin, 60_000);
        expect(loaded, `no page on ${origin}/`);
        const head = await waitFor(
          () => loaded.evaluate(() => window.__mxHead),
          10_000,
        );
        await sleep(1000);
        watchF.stop();
        expect(
          head?.shell === 'off',
          `the page saw data-mx-shell=${head?.shell}`,
        );
        expect(
          !watchF.seen.some((url) => INTRO_PAGE.test(url)),
          'an overlay page appeared',
        );
        expect(
          lines(f.profile).length === 0,
          `intro lines: ${lines(f.profile).join(' | ')}`,
        );
        return 'no overlay, no "intro " line, data-mx-shell=off';
      },
    },
  ];
  try {
    await runChecks(report, checksF);
  } finally {
    if (f) await stopLaunch(ctx, f.launch);
  }

  const prefsWrittenH = () => [
    {
      // SPEC 13.3 point 17: a first start (no settings file) writes the
      // file with every switch, so that the owner finds them; since SPEC
      // 17.2 point 5 the film is off in it (launch H, the default start),
      // and since SPEC 18 the white ending too (finaleLight false).
      name: 'intro.prefs-written',
      run: async () => {
        const file = path.join(h.profile, 'intro-settings.json');
        const text = await waitFor(() => {
          try {
            return fs.readFileSync(file, 'utf8');
          } catch {
            return null;
          }
        }, 10_000);
        expect(text, 'no intro-settings.json after the first start');
        const written = JSON.parse(text);
        expect(
          JSON.stringify(written) ===
            JSON.stringify({
              version: 1,
              openingVideo: false,
              openingSound: true,
              finaleLight: false,
              songEffects: true,
              songContinues: true,
            }),
          `written: ${text.trim()}`,
        );
        expect(
          events(h.profile).includes('intro-settings created'),
          'no "intro-settings created" line',
        );
        return `intro-settings.json written with ${Object.keys(written).length - 1} switches, the film and the white ending off, the rest on`;
      },
    },
  ];

  // -- H: the default start since SPEC 17.2 point 5, a first start with no
  // settings file: Opening Video off, so the overlay starts at the logo and
  // plays the loading page with the song; the page is not held.
  let h = null;
  const checksH = [
    {
      name: 'intro.prefs-video-off',
      fatal: true,
      run: async () => {
        h = await launchWith({ film: false });
        const view = await introPage(h.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const loaded = await waitFor(
          () => find(h.profile, 'intro page-load'),
          30_000,
        );
        expect(loaded, 'no "intro page-load" within 30 s');
        const start = find(h.profile, 'intro start');
        expect(/^intro start mode=loading sound=on /.test(start), start);
        const done = find(h.profile, 'intro video-done');
        expect(
          / reason=skipped /.test(` ${done ?? ''}`),
          done ?? 'no video-done',
        );
        // The page loads at once: as soon as the window is shown and the
        // server is ready, not after a video.
        const log = readLog(h.profile);
        const ready = Math.max(
          lineTime(log, 'intro shown'),
          lineTime(log, 'start mode='),
        );
        const wait = lineTime(log, 'intro page-load') - ready;
        expect(
          Number.isFinite(wait) && wait <= 1000,
          `page-load ${wait} ms after the window was shown and the server ready`,
        );
        // No video in the overlay; the song plays (not in the DOM: read as
        // objects), not muted.
        const song = await waitFor(
          async () => {
            const list = await mediaObjects(view);
            const audio = list.find((m) => m.kind === 'audio' && !m.paused);
            return audio && audio.t > 0.3 ? { list, audio } : null;
          },
          15_000,
          200,
        );
        expect(song, 'the song did not play within 15 s');
        // The overlay page drops its video element at init in this mode:
        // none is in the page and none plays.
        const videos = song.list.filter(
          (m) => m.kind === 'video' && (m.connected || !m.paused),
        );
        expect(
          videos.length === 0,
          `a video in the overlay: ${videos[0]?.src}`,
        );
        expect(song.audio.muted === false, 'the song element is muted');
        expect(
          /\/generated\/intro\/media\/loading\.mp3$/.test(
            decodeURIComponent(song.audio.src),
          ),
          song.audio.src,
        );
        const menus = introMenuLines(lines(h.profile));
        expect(
          menus.length > 0 &&
            menus.every((m) => m.video === 'off' && m.sound === 'on'),
          `menu: ${JSON.stringify(menus.at(-1) ?? null)}`,
        );
        const ended = await waitFor(() => find(h.profile, 'intro end'), 40_000);
        expect(ended?.startsWith('intro end reason=ready'), ended ?? 'no end');
        expect(
          !lines(h.profile).some((l) => / reason=ended /.test(l)),
          'a video-done reason=ended',
        );
        return `${start}; ${done}; page-load ${wait} ms after shown and server; song t=${song.audio.t.toFixed(2)} s, not muted, no video; menu Opening Video off, Opening Sound on; ${ended}`;
      },
    },
  ];
  checksH.splice(1, 0, ...prefsWrittenH());
  try {
    await runChecks(report, checksH);
  } finally {
    if (h) await stopLaunch(ctx, h.launch);
  }

  // -- M: the song after the opening (SPEC 17.2 points 6 to 9, 13). One
  // start with the film off (the default) and the song's kept place seeded
  // near its end (65 s of 81.6: the entry is the strong start near 64 s),
  // so that its end comes within seconds of the reveal. Then, in order: a
  // reload after the end starts it again, Stop Music ends that one,
  // Restart Server after it starts it again, and a sound of the page's own
  // makes it give way. (A hidden or minimised window is checked at the
  // reducer, desktop/test/songSession.test.js: minimising and restoring a
  // window would take the screen and the keyboard of whoever works at the
  // Mac, and the test has no way to do it without the window manager.)
  let m = null;
  let mPage = null;
  let mSong = null;
  const songsOf = (profile) => songLines(events(profile));
  const songText = (profile) =>
    songsOf(profile)
      .map((x) => x.line)
      .join(' | ') || 'no song line';
  const appPage = async (browser, wanted = null) =>
    waitFor(async () => {
      for (const target of pageTargets(browser, onOrigin)) {
        const candidate = await target.page().catch(() => null);
        if (!candidate) continue;
        if (!wanted) return candidate;
        const head = await candidate
          .evaluate(() => window.__mxHead)
          .catch(() => null);
        if (head?.shell === wanted) return candidate;
      }
      return null;
    }, 30_000);
  const checksM = [
    {
      name: 'intro.song-plays-on',
      fatal: true,
      run: async () => {
        mSong = JSON.parse(
          fs.readFileSync(
            path.join(PROJECT, 'src/intro/data/song.json'),
            'utf8',
          ),
        );
        const profile = createProfile(runDir, ctx.nextProfile());
        const kept = JSON.stringify({ at: 65, of: mSong.duration });
        await seedSongPlace(runDir, profile, kept);
        m = await launchWith({ profile, film: false });
        const ended = await waitFor(() => find(m.profile, 'intro end'), 60_000);
        expect(
          ended?.startsWith('intro end reason=ready'),
          ended ?? 'no "intro end" within 60 s',
        );
        const handed = await waitFor(
          () => songsOf(m.profile).find((x) => x.kind === 'start'),
          5000,
        );
        expect(
          handed?.way === 'opening',
          `after the end: ${songText(m.profile)}`,
        );
        const want = expectedSongEntry(mSong, 65);
        const start = find(m.profile, 'intro start');
        expect(/^intro start mode=loading /.test(start), start);
        // The overlay's page is unseen now and its song goes on.
        const carrier = await introPage(m.browser, 2000);
        expect(carrier, 'no overlay page after the end');
        const unseen = await waitFor(
          () => overlaysInWindow(m.browser, lines(m.profile)).length === 0,
          5000,
        );
        expect(
          unseen,
          `the overlay is still shown: ${overlaysInWindow(m.browser, lines(m.profile)).join(', ')}; ${lines(m.profile).slice(-6).join(' | ')}`,
        );
        const p1 = await songPlace(carrier);
        await sleep(1000);
        const p2 = await songPlace(carrier);
        expect(
          Number.isFinite(p1) && Number.isFinite(p2) && p2 > p1 + 0.5,
          `the song's place after the reveal: ${p1} -> ${p2}`,
        );
        // The song was entered from the seeded place.
        expect(
          handed.at >= want - 0.25 && handed.at < mSong.duration,
          `${handed.line}: entered before ${want} s (kept 65 s)?`,
        );
        mPage = await appPage(m.browser);
        expect(mPage, `no page on ${origin}/`);
        return `${ended}; ${handed.line} (entry for the kept 65 s: ${want} s); the overlay unseen, its song ${p1.toFixed(2)} -> ${p2.toFixed(2)} s a second later`;
      },
    },
    {
      name: 'intro.song-ends',
      fatal: true,
      run: async () => {
        const end = await waitFor(
          () => songsOf(m.profile).find((x) => x.kind === 'end'),
          40_000,
          100,
        );
        expect(end, `no "song end" within 40 s: ${songText(m.profile)}`);
        expect(end.reason === 'ended', end.line);
        const gone = await waitFor(
          () => introTargets(m.browser).length === 0,
          5000,
        );
        expect(gone, 'the overlay page is still there after the song ended');
        const removed = lineTime(readLog(m.profile), 'intro removed');
        const endAt = lineTime(readLog(m.profile), 'song end');
        return `${end.line}, ${((endAt - removed) / 1000).toFixed(1)} s after the removal; the overlay's page closed`;
      },
    },
    {
      name: 'intro.song-reload-ended',
      fatal: true,
      run: async () => {
        const before = songsOf(m.profile).length;
        await mPage.reload({ waitUntil: 'load', timeout: 30_000 });
        const again = await waitFor(
          () =>
            songsOf(m.profile)
              .slice(before)
              .find((x) => x.kind === 'start'),
          10_000,
          50,
        );
        expect(
          again,
          `no new "song start" after the reload: ${songText(m.profile)}`,
        );
        expect(again.way === 'load', again.line);
        const only = songOnlyTargets(m.browser);
        expect(only.length === 1, `${only.length} song-only pages`);
        const carrier = await pageOf(only[0]);
        const p1 = await songPlace(carrier);
        await sleep(800);
        const p2 = await songPlace(carrier);
        expect(
          Number.isFinite(p1) && p2 > p1 + 0.4,
          `the new song's place: ${p1} -> ${p2}`,
        );
        expect(
          overlaysInWindow(m.browser, lines(m.profile)).length === 0,
          'the song-only page is shown',
        );
        // After a song that ended, the kept place is its end: the next one
        // enters at the first strong start again (SPEC 12.10 point 1).
        const want = expectedSongEntry(mSong, null);
        expect(
          Math.abs(again.at - want) <= 1.5,
          `${again.line}, not near ${want} s`,
        );
        return `${again.line} in a song-only page that is not shown (${p1.toFixed(2)} -> ${p2.toFixed(2)} s)`;
      },
    },
    {
      name: 'intro.stop-music',
      run: async () => {
        const menu = () =>
          lines(m.profile).filter((l) => l.startsWith('intro music-menu'));
        const enabled = await waitFor(
          () =>
            menu().at(-1) ===
              'intro music-menu stop-music=enabled shortcut=none below="Skip Opening"' &&
            menu().at(-1),
          5000,
        );
        expect(
          enabled,
          `the menu while the song plays: ${menu().at(-1) ?? 'no line'}`,
        );
        const before = songsOf(m.profile).length;
        const asked = Date.now();
        const result = await requestAction(m.launch, 'stop-music', runDir);
        expect(result.exited, 'the second instance did not exit');
        const end = await waitFor(
          () =>
            songsOf(m.profile)
              .slice(before)
              .find((x) => x.kind === 'end'),
          5000,
          20,
        );
        expect(
          end?.reason === 'stopped',
          end?.line ?? `no "song end": ${songText(m.profile)}`,
        );
        const off = await waitFor(
          () =>
            /stop-music=disabled/.test(menu().at(-1) ?? '') && menu().at(-1),
          3000,
        );
        expect(off, `the menu after the stop: ${menu().at(-1)}`);
        const closed = await waitFor(
          () => songOnlyTargets(m.browser).length === 0,
          5000,
        );
        expect(closed, 'the song-only page is still there');
        const ms = lineTime(readLog(m.profile), 'e2e-action stop-music');
        const endAt = Date.parse(
          (
            readLog(m.profile)
              .split('\n')
              .find((l) => l.includes(end.line)) ?? ''
          ).split(' ')[0],
        );
        return `${enabled}; Stop Music asked from outside; ${end.line} ${Number.isFinite(endAt - ms) ? `${endAt - ms} ms after the action` : `(${Date.now() - asked} ms here)`}; then ${off}; the page closed`;
      },
    },
    {
      name: 'intro.song-restart-ended',
      fatal: true,
      run: async () => {
        const before = songsOf(m.profile).length;
        const result = await requestAction(m.launch, 'restart-server', runDir);
        expect(result.exited, 'the second instance did not exit');
        mPage = await appPage(m.browser, 'page');
        expect(mPage, 'no new window with data-mx-shell=page within 30 s');
        const again = await waitFor(
          () =>
            songsOf(m.profile)
              .slice(before)
              .find((x) => x.kind === 'start'),
          15_000,
          50,
        );
        expect(
          again?.way === 'load',
          `after Restart Server: ${songText(m.profile)}`,
        );
        expect(
          songOnlyTargets(m.browser).length === 1 &&
            introTargets(m.browser).length === 1,
          `${introTargets(m.browser).length} overlay pages`,
        );
        // A song that starts while no window can be seen is paused, and
        // goes on when one is seen (SPEC 17.2 point 10): the new window is
        // shown inactive by then.
        const page = await pageOf(songOnlyTargets(m.browser)[0]);
        const p1 = await songPlace(page);
        let p2 = null;
        await waitFor(
          async () => {
            p2 = await songPlace(page);
            return Number.isFinite(p1) && Number.isFinite(p2) && p2 > p1 + 0.5;
          },
          5000,
          250,
        );
        const seenLines = events(m.profile).filter((l) =>
          l.startsWith('song seen='),
        );
        expect(
          Number.isFinite(p1) && Number.isFinite(p2) && p2 > p1 + 0.5,
          `the new song does not go on: ${p1} -> ${p2}; ${seenLines.join(' | ') || 'no "song seen" line'}`,
        );
        return `Restart Server after Stop Music: ${again.line}, one song-only page, its song ${p1.toFixed(2)} -> ${p2.toFixed(2)} s; ${seenLines.join(', ') || 'no "song seen" line'}`;
      },
    },
    {
      name: 'intro.song-own-sound',
      // Measured on Electron 45.4.1 (a window that is never shown, its page
      // playing a tone through Web Audio): with --mute-audio Chromium
      // reports no audible state at all (no audio-state-changed,
      // isCurrentlyAudible false); with the contents muted instead, both
      // come (audible true, the event's own field as main.js reads it).
      // Every launch here is muted with --mute-audio, so the rule is
      // checked at the reducer (desktop/test/songSession.test.js).
      skip: () =>
        APP_TEST_SWITCHES.includes('--mute-audio')
          ? 'Chromium reports no audible state under --mute-audio (measured); the rule is checked at the reducer'
          : null,
      run: async () => {
        const before = songsOf(m.profile).length;
        // A sound of the app page's own (as the radio would start one):
        // a tone through Web Audio, started with a user gesture.
        const started = await gesture(
          mPage,
          `(() => { const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.2; o.connect(g).connect(c.destination); o.start(); window.__e2eTone = c; return c.resume().then(() => c.state); })()`,
        );
        expect(started === 'running', `the page's tone: ${started}`);
        try {
          const end = await waitFor(
            () =>
              songsOf(m.profile)
                .slice(before)
                .find((x) => x.kind === 'end'),
            6000,
            20,
          );
          expect(
            end?.reason === 'own-sound',
            end?.line ??
              `no "song end" within 6 s of the page's sound: ${songText(m.profile)}`,
          );
          const closed = await waitFor(
            () => songOnlyTargets(m.browser).length === 0,
            5000,
          );
          expect(closed, 'the song-only page is still there');
          return `the page's own tone (AudioContext ${started}): ${end.line}; the song-only page closed`;
        } finally {
          await mPage.evaluate(() => window.__e2eTone?.close()).catch(() => {});
        }
      },
    },
  ];
  try {
    await runChecks(report, checksM);
  } finally {
    if (m) await stopLaunch(ctx, m.launch);
  }

  // -- I: Opening Sound off: the overlay's contents and its media are muted.
  let i = null;
  const checksI = [
    {
      name: 'intro.prefs-sound-off',
      run: async () => {
        i = await launchWith({
          settings: `${JSON.stringify({ version: 1, openingVideo: true, openingSound: false })}\n`,
        });
        const view = await introPage(i.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const playing = await waitFor(
          async () => {
            const s = await view.evaluate(videoState);
            return s && !s.paused && s.t > 0.5 && s;
          },
          20_000,
          100,
        );
        expect(playing, 'the video did not play');
        expect(playing.muted === true, 'the video element is not muted');
        const start = find(i.profile, 'intro start');
        expect(/^intro start mode=video sound=off /.test(start), start);
        const contents = lines(i.profile).filter((l) =>
          l.startsWith('intro audio'),
        );
        expect(
          contents.length > 0 &&
            contents.every((l) => l === 'intro audio muted=1'),
          `contents: ${contents.join(' | ') || 'no "intro audio" line'}`,
        );
        // The loading page's song is silent too.
        await view.keyboard.press('Escape');
        const song = await waitFor(
          async () => {
            const list = await mediaObjects(view);
            const audio = list.find((m) => m.kind === 'audio');
            return audio ? { list, audio } : null;
          },
          10_000,
          200,
        );
        const audioNote = song
          ? `song element muted=${song.audio.muted} paused=${song.audio.paused}`
          : 'no song element';
        if (song)
          expect(
            song.audio.muted === true || song.audio.paused,
            `the song is playing unmuted (${audioNote})`,
          );
        const menus = introMenuLines(lines(i.profile));
        expect(
          menus.length > 0 &&
            menus.every((m) => m.video === 'on' && m.sound === 'off'),
          `menu: ${JSON.stringify(menus.at(-1) ?? null)}`,
        );
        return `${start}; ${contents.join(', ')}; video element muted at t=${playing.t.toFixed(2)} s; ${audioNote}; menu Opening Video on, Opening Sound off`;
      },
    },
  ];
  try {
    await runChecks(report, checksI);
  } finally {
    if (i) await stopLaunch(ctx, i.launch);
  }

  // -- J: a settings file that is not JSON: the defaults, logged, the file
  // left as it is.
  let j = null;
  const checksJ = [
    {
      name: 'intro.prefs-broken',
      run: async () => {
        const broken = '{ "version": 1, "openingVideo": fal';
        j = await launchWith({ settings: broken });
        const view = await introPage(j.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        // The defaults since SPEC 17.2 point 5: no film, the song plays.
        const song = await waitFor(
          async () => {
            const list = await mediaObjects(view).catch(() => []);
            const audio = list.find((m) => m.kind === 'audio' && !m.paused);
            return audio && audio.t > 0.3 ? { list, audio } : null;
          },
          20_000,
          200,
        );
        expect(song, 'the song did not play (defaults: Opening Sound on)');
        expect(song.audio.muted === false, 'the song element is muted');
        expect(
          !song.list.some((m) => m.kind === 'video' && !m.paused),
          'a video plays (defaults: Opening Video off)',
        );
        const error = events(j.profile).find((l) =>
          l.startsWith('intro-settings-error'),
        );
        expect(
          error === 'intro-settings-error intro-settings.json is not JSON',
          error ?? 'no intro-settings-error line',
        );
        const start = find(j.profile, 'intro start');
        expect(/^intro start mode=loading sound=on /.test(start), start);
        const menus = introMenuLines(lines(j.profile));
        expect(
          menus.length > 0 &&
            menus.every((m) => m.video === 'off' && m.sound === 'on'),
          `menu: ${JSON.stringify(menus.at(-1) ?? null)}`,
        );
        const text = fs.readFileSync(
          path.join(j.profile, 'intro-settings.json'),
          'utf8',
        );
        expect(text === broken, 'the broken file was changed');
        return `${error}; ${start}; menu Opening Video off, Opening Sound on (the defaults); the song plays unmuted, no video; the file is left as it was`;
      },
    },
    {
      // The breaker, round 2 (SPEC 15 point 10): a settings file that is
      // there but cannot be read is never written over. Two launches: a
      // file the app may write but not read (mode 0200; before, the app
      // wrote the defaults over it and the hand-set switch was lost), and a
      // link to a file that is not there (before, the write made the link's
      // target). Each: the defaults for this start, one line that says why,
      // nothing written.
      name: 'intro.prefs-unreadable',
      run: async () => {
        const hand = '{"songEffects": false}\n';
        const notes = [];
        for (const kind of ['write-only', 'link-to-nothing']) {
          const profile = createProfile(runDir, ctx.nextProfile());
          const file = path.join(profile, 'intro-settings.json');
          const target = path.join(profile, 'elsewhere', 'intro-settings.json');
          if (kind === 'write-only') {
            fs.writeFileSync(file, hand);
            fs.chmodSync(file, 0o200);
          } else fs.symlinkSync(target, file);
          let u = null;
          let start = null;
          let all = [];
          try {
            u = await launchWith({ profile });
            start = await waitFor(() => find(u.profile, 'intro start'), 30_000);
            all = events(u.profile);
          } finally {
            if (u) await stopLaunch(ctx, u.launch);
          }
          expect(start, `${kind}: no "intro start" within 30 s`);
          // The defaults: the song's effects are on (the file's false was
          // not read), and the film is off (SPEC 17.2 point 5).
          expect(
            /^intro start mode=loading sound=on /.test(start) &&
              !start.includes('song-effects=off'),
            `${kind}: ${start}`,
          );
          const errors = all.filter((l) => l.startsWith('intro-settings'));
          const why =
            kind === 'write-only'
              ? 'cannot be read (EACCES)'
              : 'is a link to a file that is not there';
          expect(
            errors.length === 1 &&
              errors[0] ===
                `intro-settings-error intro-settings.json ${why}: the defaults hold for this start, and the file is not written`,
            `${kind}: ${errors.join(' | ') || 'no intro-settings line'}`,
          );
          expect(
            !all.some(
              (l) =>
                l.startsWith('write-error intro-settings.json') ||
                l.startsWith('read-error intro-settings.json'),
            ),
            `${kind}: a read-error or write-error line`,
          );
          // After the app has gone: the file is as it was.
          if (kind === 'write-only') {
            const mode = fs.statSync(file).mode & 0o777;
            expect(mode === 0o200, `the mode became ${mode.toString(8)}`);
            fs.chmodSync(file, 0o600);
            const text = fs.readFileSync(file, 'utf8');
            expect(text === hand, `written over: ${text.trim()}`);
          } else {
            expect(
              fs.lstatSync(file).isSymbolicLink() &&
                fs.readlinkSync(file) === target,
              'the link was changed',
            );
            expect(!fs.existsSync(target), "the link's target was made");
          }
          notes.push(`${kind}: "${errors[0]}", the file as it was`);
        }
        return notes.join('; ');
      },
    },
  ];
  try {
    await runChecks(report, checksJ);
  } finally {
    if (j) await stopLaunch(ctx, j.launch);
  }

  // -- K: the failures the lifecycle review found in round 1. The overlay
  // crashes after the window was shown and before the server is ready: the
  // launcher stands in, then must go when the page is alive (it stayed above
  // the app before). Help → Restart Server during the loading page and in
  // the song's tail: the app must restart (it quit before).
  let k = null;
  const checksK = [
    {
      name: 'intro.overlay-crash',
      run: async () => {
        // The speaking fixture's server listens 1.5 s late: time to crash.
        k = await launchWith();
        const watchK = watchTargets(k.browser);
        try {
          const shown = await waitFor(
            () => find(k.profile, 'intro shown'),
            15_000,
            20,
          );
          expect(shown, 'no "intro shown" within 15 s');
          const target = await waitFor(
            () => introTargets(k.browser)[0],
            5000,
            20,
          );
          expect(target, 'no overlay target');
          expect(
            !hasEvent(k.profile, (l) => l.startsWith('start mode=')),
            'the server was ready before the crash (the fixture answered early)',
          );
          const session = await target.createCDPSession();
          session.send('Page.crash').catch(() => {});
          const broken = await waitFor(
            () => find(k.profile, 'intro broken'),
            10_000,
            50,
          );
          expect(broken, 'no "intro broken" within 10 s of the crash');
          expect(/^intro broken reason=gone-/.test(broken), broken);
          const launcher = await waitFor(
            () => watchK.seen.some((url) => LAUNCHER_PAGE.test(url)),
            10_000,
            50,
          );
          expect(launcher, 'the launcher did not stand in for the start');
          const page = await findPage(k.browser, onOrigin, 30_000);
          expect(page, `no page on ${origin}/ within 30 s`);
          const closed = await waitFor(
            () => find(k.profile, 'intro launcher-closed'),
            30_000,
            50,
          );
          expect(closed, 'no "intro launcher-closed" after the page spoke');
          const gone = await waitFor(
            () =>
              pageTargets(k.browser, (url) => LAUNCHER_PAGE.test(url))
                .length === 0,
            5000,
            50,
          );
          expect(gone, 'the launcher window is still open above the app');
          // It stays closed, and the app runs on.
          await sleep(3000);
          expect(
            pageTargets(k.browser, (url) => LAUNCHER_PAGE.test(url)).length ===
              0,
            'a launcher window came back',
          );
          expect(!k.launch.hasExited(), 'the app quit');
          const shell = await waitFor(
            () =>
              page
                .evaluate(() =>
                  document.documentElement.getAttribute('data-mx-shell'),
                )
                .catch(() => null),
            5000,
          );
          expect(shell === 'gone', `the page has data-mx-shell=${shell}`);
          const end = find(k.profile, 'intro end');
          return `${broken}; launcher stood in; ${find(k.profile, 'intro page-load')}; ${end}; ${closed}; page data-mx-shell=${shell}; no launcher left 3 s later`;
        } finally {
          watchK.stop();
        }
      },
    },
  ];
  try {
    await runChecks(report, checksK);
  } finally {
    if (k) await stopLaunch(ctx, k.launch);
  }

  /**
   * Help → Restart Server at the first log line starting with `mark`. The
   * opening that still runs fades out (the overlay's abort, 0.25 s) instead
   * of being cut, and its end says `restart` (SPEC 13.3 point 20b).
   */
  const restartAt = async (
    name,
    mark,
    { video = false, phase = null, songAfter = 'load' } = {},
  ) => {
    // Opening Video off: the loading page comes at once (a short launch).
    const r = await launchWith({
      settings: `${JSON.stringify({ version: 1, openingVideo: video, openingSound: true })}\n`,
    });
    try {
      // Restart Server waits for a start in progress: the server is ready
      // first (during the video it may not be yet).
      const seen = await waitFor(
        () =>
          hasEvent(r.profile, (l) => l.startsWith('start mode=')) &&
          (find(r.profile, mark) ??
            events(r.profile).find((l) => l.startsWith(mark))),
        60_000,
        10,
      );
      expect(seen, `no "${mark}" and "start mode=" within 60 s`);
      const pidsBefore = serverPids(r.profile);
      const ended = find(r.profile, 'intro end');
      const result = await requestAction(r.launch, 'restart-server', runDir);
      expect(result.exited, 'the second instance did not exit');
      const pids = await waitFor(() => {
        const list = serverPids(r.profile);
        return list.length > pidsBefore.length && list;
      }, 30_000);
      expect(!r.launch.hasExited(), 'the app quit instead of restarting');
      expect(pids, 'no new server pid line within 30 s');
      const fresh = await waitFor(async () => {
        for (const target of pageTargets(r.browser, onOrigin)) {
          const candidate = await target.page();
          const head = await candidate
            ?.evaluate(() => window.__mxHead)
            .catch(() => null);
          if (head?.shell === 'page') return head;
        }
        return null;
      }, 30_000);
      expect(fresh, 'no new page with data-mx-shell=page within 30 s');
      const noLauncher = await waitFor(
        () =>
          pageTargets(r.browser, (url) => LAUNCHER_PAGE.test(url)).length === 0,
        10_000,
      );
      expect(noLauncher, 'the launcher is still open after the restart');
      expect(
        overlaysInWindow(r.browser, lines(r.profile)).length === 0,
        'an overlay is left in a window',
      );
      // The song after the restart (SPEC 17.2 point 7): one that played on
      // goes on through the gap; after an opening that the restart ended,
      // the new window's load starts it in a song-only page.
      const songWant = songAfter;
      const songSeen = await waitFor(() => {
        const list = songLines(events(r.profile));
        if (songWant === 'goes-on')
          return list.length === 1 && list[0].way === 'opening' ? list : null;
        return list.some((x) => x.kind === 'start' && x.way === 'load')
          ? list
          : null;
      }, 8000);
      expect(
        songSeen &&
          introTargets(r.browser).length === 1 &&
          !songSeen.some((x) => x.kind === 'end'),
        `the song after the restart (${songWant}): ${songLines(
          events(r.profile),
        )
          .map((x) => x.line)
          .join(' | ')}; ${introTargets(r.browser).length} overlay pages`,
      );
      expect(!r.launch.hasExited(), 'the app quit');
      const end = find(r.profile, 'intro end');
      let fade = 'the opening had ended before';
      if (!ended) {
        expect(
          /^intro end reason=restart /.test(end ?? ''),
          `the opening ended with ${end ?? 'no end line'}`,
        );
        const told = find(r.profile, 'intro restart');
        expect(told, 'no "intro restart" line');
        if (phase)
          expect(
            told.endsWith(` phase=${phase}`),
            `${told} (not during the ${phase})`,
          );
        // Closed after the overlay's fade (released) or its 0.5 s limit,
        // not in the same instant as the window.
        const ms = lineMs(end) - lineMs(told);
        expect(ms >= 150 && ms <= 800, `restart -> end ${ms} ms`);
        fade = `${told}; the overlay closed ${ms} ms later`;
      }
      const songText = songSeen.map((x) => x.line).join(', ');
      return `${name}: "${seen}", then Restart Server; ${fade}; ${end}; the song: ${songText}; server pid ${pidsBefore.at(-1)} -> ${pids.at(-1)}; new window's head saw "page"; no launcher, no overlay; the app runs`;
    } finally {
      await stopLaunch(ctx, r.launch);
    }
  };
  const checksR = [
    {
      name: 'intro.restart-loading',
      run: () => restartAt('loading page', 'intro settled'),
    },
    {
      // The song's tail is the song session's since SPEC 17.2 point 6:
      // the opening has ended, its song plays on and goes on.
      name: 'intro.restart-tail',
      run: () =>
        restartAt("song's tail", 'intro end reason=ready', {
          songAfter: 'goes-on',
        }),
    },
    {
      // The breaker's case: Restart Server (here asked from outside, as the
      // menu item is grey during the video) while the video plays.
      name: 'intro.restart-video',
      run: () =>
        restartAt('video', 'intro playing', { video: true, phase: 'video' }),
    },
  ];
  await runChecks(report, checksR);

  // -- L: a held Escape (SPEC 11 point 58, 13.3 point 20a). The first press
  // skips the video; the keyboard's repeats are swallowed by the shell and
  // never reach the overlay page, so they cannot silence the song. This
  // start has the white ending (finaleLight true in its settings file, with
  // the film on): the dark one is the default since 2026-11-29, and the
  // white one is checked here (intro.handoff-light).
  let held = null;
  const checksL = [
    {
      name: 'intro.escape-held',
      run: async () => {
        held = await launchWith({
          settings: `${JSON.stringify({ version: 1, openingVideo: true, finaleLight: true })}\n`,
        });
        const view = await introPage(held.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const playing = await waitFor(
          async () => {
            const v = await view.evaluate(videoState);
            return v && !v.paused && v.t > 1 && v;
          },
          20_000,
          100,
        );
        expect(playing, 'the video did not play');
        // Every Escape keydown the overlay page itself gets.
        await view.evaluate(() => {
          window.__mxEscapes = [];
          window.addEventListener(
            'keydown',
            (event) => {
              if (event.key === 'Escape')
                window.__mxEscapes.push(event.repeat ? 'repeat' : 'press');
            },
            true,
          );
        });
        // Held for about 2.2 s: one press, then the repeats, into the
        // loading page, sent as the keyboard sends them (macOS's own key
        // code): only then do they pass the shell's before-input-event, as
        // a real key does. (puppeteer's keyboard leaves that code out, and
        // its keys went straight to the page: measured in 13.5.)
        const keys = await view.createCDPSession();
        let repeats = 0;
        try {
          await keys.send(
            'Input.dispatchKeyEvent',
            escapeKeyEvent('rawKeyDown'),
          );
          for (let i = 0; i < 22; i += 1) {
            await sleep(100);
            await keys
              .send(
                'Input.dispatchKeyEvent',
                escapeKeyEvent('rawKeyDown', { repeat: true }),
              )
              .catch(() => {});
            repeats += 1;
          }
          await keys
            .send('Input.dispatchKeyEvent', escapeKeyEvent('keyUp'))
            .catch(() => {});
        } finally {
          await keys.detach().catch(() => {});
        }
        // Read at once, while the overlay page is surely still there.
        const reached = await view
          .evaluate(() => window.__mxEscapes)
          .catch(() => null);
        const done = await waitFor(
          () => find(held.profile, 'intro video-done'),
          5000,
          50,
        );
        expect(done, 'no video-done after the press');
        expect(/reason=skipped/.test(done), done);
        await sleep(1000);
        const all = lines(held.profile);
        const skips = all.filter((l) => l.startsWith('intro skip'));
        expect(skips.length === 1, `skip lines: ${skips.join(' | ')}`);
        const escapes = all.filter((l) => l.startsWith('intro escape'));
        expect(escapes.length === 0, `silenced: ${escapes.join(' | ')}`);
        expect(
          Array.isArray(reached) && reached.length === 0,
          `the overlay page got ${JSON.stringify(reached)}`,
        );
        return `one press and ${repeats} repeats: ${skips[0]}; no "intro escape"; the overlay page got no Escape keydown`;
      },
    },
    {
      // The white ending, kept for finaleLight true (SPEC 18): the overlay
      // says it is covered with the light tone, so the shell asks the page
      // for its white cover, then "go", and the page's white fades.
      name: 'intro.handoff-light',
      run: async () => {
        expect(held, 'no launch (intro.escape-held did not get that far)');
        const ended = await waitFor(
          () => find(held.profile, 'intro end'),
          60_000,
        );
        expect(
          ended?.startsWith('intro end reason=ready'),
          ended ?? 'no "intro end" within 60 s',
        );
        const settings = JSON.parse(
          fs.readFileSync(
            path.join(held.profile, 'intro-settings.json'),
            'utf8',
          ),
        );
        expect(
          settings.finaleLight === true,
          `the settings file: ${JSON.stringify(settings)}`,
        );
        const lit = await findPage(held.browser, onOrigin, 5000);
        expect(lit, `no page on ${origin}/`);
        const record = await waitFor(async () => {
          const r = await lit.evaluate(() => window.__mxPage).catch(() => null);
          return r?.faded ? r : null;
        }, 5000);
        expect(record, 'the page never faded its white');
        const values = record.handoff.map(([value]) => value);
        expect(
          values.length === 2 && values[0] === 'cover' && values[1] === 'go',
          `handoff ${values.join(',')}`,
        );
        return `finaleLight true in the settings file; ${find(held.profile, 'intro removed')}; ${ended}; page handoff ${values.join(' -> ')}, its white faded`;
      },
    },
  ];
  try {
    await runChecks(report, checksL);
  } finally {
    if (held) await stopLaunch(ctx, held.launch);
  }

  // -- N: a build without its media (SPEC 13.3 point 20d; the breaker: with
  // the media deleted beside the archive the shell did not see it, because
  // the archive still lists them). A clone of the built app (APFS: no
  // second copy on disk while the run folder is on the build's volume)
  // without app.asar.unpacked/generated/intro/media must log media-missing
  // and open at the logo.
  const checksN = [
    {
      name: 'intro.no-media',
      run: async () => {
        // Only the build in release/ (never a copy in /Applications).
        if (options.app !== 'packaged') {
          report.note('intro.no-media: only for the build in release/');
          return `--app ${options.app}: nothing to check`;
        }
        const source = appBinary(options).file.replace(
          /\/Contents\/MacOS\/[^/]+$/,
          '',
        );
        const clone = path.join(runDir, 'no-media', `${APP_NAME}.app`);
        fs.mkdirSync(path.dirname(clone), { recursive: true });
        // -c: an APFS clone, which takes no room on the build's own volume.
        // Where a clone is not possible (the run folder on another volume),
        // macOS's cp falls back to a full copy (man cp): about 280 MB until
        // the clean-up below.
        await execFileAsync('/bin/cp', ['-c', '-R', source, clone]);
        let n = null;
        try {
          const media = path.join(
            clone,
            'Contents/Resources/app.asar.unpacked/generated/intro/media',
          );
          fs.rmSync(media, { recursive: true, force: true });
          n = await launchWith({
            binary: { ...options, app: 'installed', appPath: clone },
          });
          const missing = await waitFor(
            () => find(n.profile, 'intro media-missing'),
            20_000,
          );
          expect(missing === 'intro media-missing file=intro.mp4', missing);
          const start = find(n.profile, 'intro start');
          expect(/^intro start mode=loading /.test(start ?? ''), start);
          const ended = await waitFor(
            () => find(n.profile, 'intro end'),
            90_000,
          );
          expect(ended?.startsWith('intro end reason=ready'), ended);
          return `${missing}; ${start}; ${ended}`;
        } finally {
          if (n) await stopLaunch(ctx, n.launch);
          fs.rmSync(path.dirname(clone), { recursive: true, force: true });
        }
      },
    },
  ];
  await runChecks(report, checksN);

  // -- O: an overlay whose script never runs (SPEC 13.3 point 20c; the
  // breaker: the window was shown empty at 1.38 s by the show limit, and the
  // start window took over only at 1.74 s). In a clone of the built app the
  // overlay's script throws at once: the window must stay unseen until the
  // overlay counts as broken, the start window stands in, and the window
  // comes with its page.
  const checksO = [
    {
      name: 'intro.broken-overlay',
      run: async () => {
        if (options.app !== 'packaged') {
          report.note('intro.broken-overlay: only for the build in release/');
          return `--app ${options.app}: nothing to check`;
        }
        const source = appBinary(options).file.replace(
          /\/Contents\/MacOS\/[^/]+$/,
          '',
        );
        const clone = path.join(runDir, 'broken-overlay', `${APP_NAME}.app`);
        fs.mkdirSync(path.dirname(clone), { recursive: true });
        // An APFS clone (no room on the build's own volume); elsewhere cp
        // falls back to a full copy of about 280 MB (man cp).
        await execFileAsync('/bin/cp', ['-c', '-R', source, clone]);
        let o = null;
        let watchO = null;
        try {
          const asar = createRequire(path.join(DESK, 'package.json'))(
            '@electron/asar',
          );
          breakArchiveFile(
            asar,
            path.join(clone, 'Contents/Resources/app.asar'),
            'generated/intro/overlay.js',
            "throw new Error('overlay broken on purpose');",
          );
          o = await launchWith({
            binary: { ...options, app: 'installed', appPath: clone },
          });
          watchO = watchTargets(o.browser);
          const broken = await waitFor(
            () => find(o.profile, 'intro broken'),
            15_000,
            20,
          );
          expect(broken, 'no "intro broken" within 15 s');
          expect(/^intro broken reason=no-hello /.test(broken), broken);
          const all = lines(o.profile);
          const at = all.findIndex((l) => l.startsWith('intro broken'));
          const early = all
            .slice(0, at)
            .filter((l) => l.startsWith('intro shown'));
          expect(early.length === 0, `shown before: ${early.join(' | ')}`);
          const held = all
            .slice(0, at)
            .find((l) => l.startsWith('intro show-held reason=no-hello'));
          expect(held, 'no "intro show-held reason=no-hello" before it');
          const launcher = await waitFor(
            () => watchO.seen.some((url) => LAUNCHER_PAGE.test(url)),
            10_000,
            50,
          );
          expect(launcher, 'the launcher did not stand in for the start');
          const shown = await waitFor(
            () => find(o.profile, 'intro shown'),
            60_000,
          );
          expect(/ reason=page(-loaded)?$/.test(shown ?? ''), shown);
          const ended = find(o.profile, 'intro end');
          expect(/^intro end reason=overlay-failed /.test(ended ?? ''), ended);
          const thrown =
            find(o.profile, 'intro console-error') ?? 'no console line';
          return `${thrown}; ${held}; ${broken}; the launcher stood in; ${shown}; ${ended}`;
        } finally {
          watchO?.stop();
          if (o) await stopLaunch(ctx, o.launch);
          fs.rmSync(path.dirname(clone), { recursive: true, force: true });
        }
      },
    },
  ];
  await runChecks(report, checksO);

  // -- S: the song as it is heard (SPEC 12.5, 12.8): the way the overlay
  // took is in the log, and the song is audible to an analyser either way.
  // The video is skipped (Escape) so that the loading page comes at once.
  // The second launch makes the overlay's analysers deaf: the guard must
  // hand the song to a plain element at the same place.
  const songLaunch = async (deaf) => {
    const s = await launchWith();
    try {
      const view = await introPage(s.browser, 15_000);
      expect(view, 'no overlay page within 15 s');
      const playing = await waitFor(
        async () => {
          const v = await view.evaluate(videoState);
          return v && !v.paused && v.t > 0.3 && v;
        },
        20_000,
        100,
      );
      expect(playing, 'the video did not play');
      await view.evaluate(songHooks, deaf);
      await view.keyboard.press('Escape');
      const line = await waitFor(() => find(s.profile, 'intro song'), 15_000);
      expect(line, 'no "intro song" line within 15 s of the skip');
      // The song's fade-in (1.4 s), then its level.
      await sleep(1500);
      const level = await view.evaluate(songLevel, 600, deaf);
      return { line, level, start: find(s.profile, 'intro start') };
    } finally {
      await stopLaunch(ctx, s.launch);
    }
  };
  const checksS = [
    {
      name: 'intro.song-webaudio',
      run: async () => {
        const { line, level, start } = await songLaunch(false);
        const m =
          /^intro song audio=webaudio heard=(\d+) latency=(\d+) ms=\d+$/.exec(
            line,
          );
        expect(m, `the way: ${line}`);
        expect(Number(m[1]) <= 300, `heard only after ${m[1]} ms`);
        expect(level.way === 'webaudio', `data-mx-song-audio=${level.way}`);
        // The output's latency the light is shifted by (SPEC 12.9 point 2):
        // within its limit, and the value the page uses.
        expect(Number(m[2]) <= 300, `latency ${m[2]} ms`);
        expect(
          level.latency === m[2],
          `data-mx-latency=${level.latency}, the log says ${m[2]}`,
        );
        expect(
          level.rms !== null && level.rms > 0.003,
          `the song's level after its gain: ${level.rms ?? level.why}`,
        );
        return `${line}; RMS after the filter and the gain ${level.rms.toFixed(4)} (contents muted by the shell, --mute-audio); ${start}`;
      },
    },
    {
      name: 'intro.song-element',
      run: async () => {
        const { line, level } = await songLaunch(true);
        expect(
          /^intro song audio=element why=silent ms=\d+$/.test(line),
          `the way: ${line}`,
        );
        expect(level.way === 'element', `data-mx-song-audio=${level.way}`);
        expect(level.latency === '0', `data-mx-latency=${level.latency}`);
        const [first, second] = level.elements ?? [];
        expect(
          level.elements?.length === 2 &&
            first.paused &&
            !first.src &&
            second &&
            !second.paused,
          `elements ${JSON.stringify(level.elements)}`,
        );
        const left = level.last?.[1];
        const took = level.starts?.find(([index]) => index === 2)?.[1];
        expect(
          Number.isFinite(left) &&
            Number.isFinite(took) &&
            Math.abs(took - left) <= 0.3,
          `the first stopped at ${left} s, the second began at ${took} s`,
        );
        expect(
          level.rms !== null && level.rms > 0.003,
          `the plain element's level: ${level.rms ?? level.why}`,
        );
        return `${line}; the first element stopped at ${left.toFixed(3)} s, the plain one took it on at ${took.toFixed(3)} s; RMS of the plain element ${level.rms.toFixed(4)}`;
      },
    },
  ];
  await runChecks(report, checksS);

  // -- Q: the song goes on from start to start, and only where it has a
  // beat (SPEC 12.6, 12.10 point 1; the song critic's must-fix: entered at
  // the song's beatless top, the first four launches showed almost nothing
  // of its light). Two starts of one person (one profile): the first enters
  // at the first strong entry point, the second at the strong one just
  // before the place the first kept (the overlay's own storage).
  const entryLaunch = async (profile, passed = null) => {
    const q = await launchWith({ profile });
    try {
      const view = await introPage(q.browser, 15_000);
      expect(view, 'no overlay page within 15 s');
      // The place kept by the start before, read before this start's own
      // fade-out writes a new one.
      const kept = await waitFor(
        () =>
          view
            .evaluate(() => {
              try {
                return { text: localStorage.getItem('gev:intro-song-at:v1') };
              } catch (error) {
                return { error: String(error) };
              }
            })
            .catch(() => null),
        5000,
        100,
      );
      const playing = await waitFor(
        async () => {
          const v = await view.evaluate(videoState);
          return v && !v.paused && v.t > 0.3 && v;
        },
        20_000,
        100,
      );
      expect(playing, 'the video did not play');
      await view.evaluate(songHooks, false);
      await view.keyboard.press('Escape');
      const entry = await waitFor(
        () =>
          view
            .evaluate(() => window.__mxSong?.starts?.[0]?.[1] ?? null)
            .catch(() => null),
        15_000,
        50,
      );
      expect(Number.isFinite(entry), 'the song never played');
      const ended = await waitFor(() => find(q.profile, 'intro end'), 60_000);
      expect(ended?.startsWith('intro end reason=ready'), ended);
      // The song plays on after the opening (SPEC 17.2 point 6) and its
      // place is kept when the app quits: it plays on here until it has
      // passed the next strong entry point, so that the next start must
      // enter at another one (before, the place was kept at the fade-out
      // at the reveal).
      const next = (passed ?? [])
        .slice()
        .sort((x, y) => x - y)
        .find((t) => t > entry + 0.5);
      if (Number.isFinite(next))
        await waitFor(
          async () => {
            const t = await songPlace(view);
            return Number.isFinite(t) && t > next + 1;
          },
          20_000,
          200,
        );
      const quitAt = await songPlace(view);
      // The kept place is in the profile's storage once the app has quit.
      return { entry, kept, profile: q.profile, quitAt };
    } finally {
      await stopLaunch(ctx, q.launch);
    }
  };
  const checksQ = [
    {
      name: 'intro.song-continues',
      run: async () => {
        let song;
        try {
          song = JSON.parse(
            fs.readFileSync(
              path.join(PROJECT, 'src/intro/data/song.json'),
              'utf8',
            ),
          );
        } catch (error) {
          throw new Error(`no song.json in the project (${error.message})`);
        }
        const near = (a, b) => Math.abs(a - b) <= 0.25;
        const first = await entryLaunch(null, song.strongStarts ?? []);
        expect(
          first.kept && first.kept.text === null,
          `a fresh profile already kept ${JSON.stringify(first.kept)}`,
        );
        const want1 = expectedSongEntry(song, null);
        expect(
          near(first.entry, want1),
          `the first start entered the song at ${first.entry.toFixed(3)} s, not at ${want1} s`,
        );
        const second = await entryLaunch(first.profile);
        const place = (() => {
          try {
            return JSON.parse(second.kept?.text ?? 'null')?.at ?? null;
          } catch {
            return null;
          }
        })();
        expect(
          Number.isFinite(place),
          `the first start kept no place: ${JSON.stringify(second.kept)}`,
        );
        const want2 = expectedSongEntry(song, place);
        expect(
          near(second.entry, want2),
          `the second start entered the song at ${second.entry.toFixed(3)} s, not at ${want2} s (kept ${place} s)`,
        );
        expect(
          !near(second.entry, first.entry),
          `both starts entered at ${first.entry.toFixed(3)} s`,
        );
        return `first start entered the song at ${first.entry.toFixed(3)} s (firstStart ${song.firstStart ?? 'none'}), quit at ${first.quitAt?.toFixed?.(2) ?? '?'} s; it kept ${place} s; the second start entered at ${second.entry.toFixed(3)} s (expected ${want2} s)`;
      },
    },
  ];
  await runChecks(report, checksQ);

  // -- G: the real project page under the overlay (it speaks the real
  // attributes); the video is skipped after 2 s.
  let g = null;
  let gReal = null;
  const checksG = [
    {
      name: 'intro.real-page',
      run: async () => {
        g = await launchWith({ mode: null, root: null, at: options.port });
        const realOrigin = `http://localhost:${options.port}`;
        const view = await introPage(g.browser, 15_000);
        expect(view, 'no overlay page within 15 s');
        const playing = await waitFor(
          async () => {
            const s = await view.evaluate(videoState);
            return s && !s.paused && s.t > 2 && s;
          },
          30_000,
          100,
        );
        expect(playing, 'the video did not play');
        // When the overlay page's first picture was presented, from its
        // own start (paint timing: reported only once the frame was shown).
        const painted = await view
          .evaluate(
            () =>
              performance
                .getEntriesByType('paint')
                .find((e) => e.name === 'first-contentful-paint')?.startTime ??
              null,
          )
          .catch(() => null);
        // The whole video, while the project's real server starts (the
        // page loads after it): its frames are counted in video-done.
        const real = await findPage(
          g.browser,
          (url) => url.startsWith(`${realOrigin}/`),
          60_000,
        );
        expect(real, `no page on ${realOrigin}/`);
        gReal = real;
        // intro.name-home and intro.real-no-card watch the page from its
        // cover on (installed while the stand-by root is shown).
        await waitFor(
          () => real.evaluate(homeSampler).catch(() => false),
          60_000,
          100,
        );
        const ended = await waitFor(
          () => find(g.profile, 'intro end'),
          150_000,
          500,
        );
        expect(ended, 'no "intro end" within 150 s');
        await waitForPageReady(real, 60_000);
        const gone = await waitFor(
          () => overlaysInWindow(g.browser, lines(g.profile)).length === 0,
          12_000,
        );
        expect(gone, 'the overlay is still shown');
        const seen = await real.evaluate(() => ({
          shell: document.documentElement.getAttribute('data-mx-shell'),
          intro: document.documentElement.getAttribute('data-mx-intro'),
          handoff: document.documentElement.getAttribute('data-mx-handoff'),
          root: Boolean(document.getElementById('mx-intro')),
          focus: document.hasFocus(),
        }));
        expect(ended.startsWith('intro end reason=ready'), ended);
        const stages = lines(g.profile).filter((l) =>
          l.startsWith('intro page-probe'),
        );
        const done = find(g.profile, 'intro video-done');
        expect(/reason=ended/.test(done ?? ''), done ?? 'no video-done');
        // The opening's window comes before the real server, and so does
        // its first picture when the window gets frames. `intro shown` now
        // means the picture was really on the screen (SPEC 11.8 point 48):
        // a window that macOS gives no frames (not on the screen at that
        // moment) paints only after about a second, after the server.
        const all = events(g.profile);
        const madeAt = all.findIndex((e) => e.startsWith('intro start'));
        const shownAt = all.findIndex((e) => e.startsWith('intro shown'));
        const startAt = all.findIndex((e) => e.startsWith('start mode='));
        expect(
          madeAt >= 0 && startAt > madeAt,
          '"start mode=" came before "intro start"',
        );
        const late = painted !== null && painted > INTRO_LATE_PAINT_MS;
        if (!late)
          expect(
            shownAt >= 0 && startAt > shownAt,
            '"start mode=" came before "intro shown"',
          );
        const order = late
          ? `first picture presented ${Math.round(painted)} ms after the opening's page began: the window got no frames until then, so the server came first`
          : `first picture presented ${painted === null ? '?' : Math.round(painted)} ms after the opening's page began, before the server`;
        return `${done}; ${ended}; ${order}; page data-mx-shell=${seen.shell} data-mx-intro=${seen.intro} data-mx-handoff=${seen.handoff} root=${seen.root} hasFocus=${seen.focus}${stages.length ? ` (${stages[0]})` : ''}; ${find(g.profile, 'intro removed') ?? 'no removed line'}; load average ${os.loadavg()[0].toFixed(1)}`;
      },
    },
    {
      // SPEC 18, the Mac app's default ending (finaleLight false): the
      // page's black cover holds the same lettering, still, until "go"; then
      // the black dissolves while the name glides to the header's title
      // (#title-wordmark), the title stays hidden while the name is on its
      // way, and at the latest 1.6 s after "go" the cover is gone and the
      // title is shown where the name arrived (the product's own limit for
      // the title is 1.5 s).
      name: 'intro.name-home',
      run: async () => {
        expect(gReal, 'no real page (intro.real-page did not get that far)');
        const rec = await homeRecordOf(gReal);
        expect(rec, 'the page was not watched to the end of its cover');
        const { problems, facts } = homeFindings(rec);
        expect(problems.length === 0, problems.join('; '));
        return `${facts.cover}; the cover up ${facts.veilMs} ms after it came, "go" ${facts.goAfterVeilMs} ms later; the lettering on black and still in ${facts.coverFrames} pictures before "go" (box ${JSON.stringify(facts.nameBox)}); the title hidden in ${facts.hiddenFrames} pictures in the first 0.55 s after "go", shown again ${facts.titleShownMs} ms after it; the cover gone ${facts.removedMs} ms after "go"; the name's last place ${facts.landPx} px from the title's centre, ${facts.landWidth} times its width; the title moved ${facts.titleMovedPx ?? '?'} px during the ending`;
      },
    },
    {
      // The first-run card opens only with ?welcome=1 since 2026-11-29:
      // after the reveal nothing of it is there, the keyboard focus is not
      // held by it or by the opening, and a key reaches the app. (The window
      // is never focused in a test, so this is the page's own focus.)
      name: 'intro.real-no-card',
      run: async () => {
        expect(gReal, 'no real page (intro.real-page did not get that far)');
        const rec = await homeRecordOf(gReal);
        expect(rec, "the page's root never went while it was watched");
        const card = cardAfterReveal(rec);
        expect(
          card.watchedMs >= 600,
          `watched only ${card.watchedMs} ms after the root went`,
        );
        expect(
          card.seen.length === 0,
          `the first-run card was there ${card.seen[0]} ms after the root went`,
        );
        expect(
          !/ in the (card|root)$/.test(rec.focus ?? ''),
          `the keyboard focus is on ${rec.focus}`,
        );
        expect(rec.inert === false, "the app's part of the page is inert");
        const key = await keyReachesApp(gReal);
        expect(key, 'Escape did not reach the app');
        return `no first-run card in the ${card.watchedMs} ms after the root went; the focus on ${rec.focus}, the app not inert; Escape reached the app's document (defaultPrevented ${key.prevented})`;
      },
    },
    {
      // The breaker, round 2 (SPEC 15 point 15): a window the page opens
      // itself (window.open of the app's own address) runs in the opener's
      // renderer process, so the window's own arguments ("page") do not
      // reach its preload and it keeps the opener's data-mx-shell value,
      // "overlay". It must still show only the short loading page (the
      // session storage it gets from its opener says the shell's first load
      // was seen): no overlay, no second opening, no film. This pins today's
      // behaviour, so that a change that trusts "overlay" in a second window
      // is seen.
      name: 'intro.second-window',
      run: async () => {
        expect(gReal, 'no real page (intro.real-page did not get that far)');
        const realOrigin = `http://localhost:${options.port}`;
        const onReal = (url) => url.startsWith(`${realOrigin}/`);
        const startsBefore = lines(g.profile).filter((l) =>
          l.startsWith('intro start'),
        ).length;
        const known = new Set(pageTargets(g.browser, onReal));
        const opened = await gesture(
          gReal,
          'window.open(location.origin + "/", "_blank") ? 1 : 0',
        );
        expect(opened === 1, `window.open returned ${opened}`);
        const target = await waitFor(
          () => pageTargets(g.browser, onReal).find((t) => !known.has(t)),
          15_000,
          50,
        );
        expect(target, 'no second window on the app within 15 s');
        const second = await target.page();
        expect(second, 'the second window has no page');
        try {
          // Read from as early as the page answers until its root is gone.
          const seen = [];
          const done = await waitFor(
            async () => {
              const now = await second
                .evaluate(() => {
                  const html = document.documentElement;
                  const root = document.getElementById('mx-intro');
                  return {
                    shell: html.getAttribute('data-mx-shell'),
                    intro: html.getAttribute('data-mx-intro'),
                    root: Boolean(root),
                    video: Boolean(root?.querySelector('video')),
                    boot: html.getAttribute('data-mx-boot'),
                  };
                })
                .catch(() => null);
              if (now) seen.push(now);
              return now && now.boot && !now.root && seen.length > 1
                ? now
                : null;
            },
            60_000,
            100,
          );
          expect(seen.length > 0, 'the second window never answered');
          const shells = [...new Set(seen.map((x) => x.shell))];
          const intros = [
            ...new Set(seen.map((x) => x.intro).filter((v) => v !== null)),
          ];
          expect(
            shells.length === 1 && shells[0] === 'overlay',
            `data-mx-shell in the second window: ${shells.join(', ')}`,
          );
          expect(
            intros.length > 0 && intros.every((v) => v === 'loading'),
            `data-mx-intro in the second window: ${intros.join(', ') || 'none'}`,
          );
          expect(
            seen.every((x) => !x.video),
            'the second window has a video',
          );
          expect(done, 'the root of the second window did not go within 60 s');
          expect(
            overlaysInWindow(g.browser, lines(g.profile)).length === 0,
            'an overlay came with the second window',
          );
          const songs = songLines(events(g.profile)).filter(
            (x) => x.kind === 'start',
          );
          expect(
            songOnlyTargets(g.browser).length <= 1 &&
              introTargets(g.browser).length <= 1,
            `two songs: ${introTargets(g.browser)
              .map((t) => t.url().replace(/^.*\//, ''))
              .join(', ')} (${songs.map((x) => x.line).join(' | ')})`,
          );
          const startsAfter = lines(g.profile).filter((l) =>
            l.startsWith('intro start'),
          ).length;
          expect(startsAfter === startsBefore, 'a second "intro start"');
          const withRoot = seen.filter((x) => x.root).length;
          return `the page's own window.open: data-mx-shell=${shells[0]} (the opener's), data-mx-intro=${intros.join(',')}, no video, the root went (seen in ${withRoot} of ${seen.length} samples), no overlay, no second "intro start"`;
        } finally {
          await second.close().catch(() => {});
        }
      },
    },
  ];
  try {
    await runChecks(report, checksG);
  } finally {
    if (g) await stopLaunch(ctx, g.launch);
  }
}

/** Every phase and the function that runs it. */
const PHASE_RUNNERS = {
  boot: bootPhase,
  caps: capsPhase,
  persist: persistPhase,
  recover: recoverPhase,
  attach: attachPhase,
  fallback: fallbackPhase,
  runtime: runtimePhase,
  extras: extrasPhase,
  final: finalPhase,
  finder: finderPhase,
  intro: introPhase,
};

/**
 * The phases of a run without --only: all but `finder` (T15 runs it on the
 * installed copy) and `intro` (the opening's checks), in order.
 * @returns {string[]}
 */
export function defaultPhases() {
  return PHASES.filter((p) => !OPT_IN_PHASES.includes(p) && PHASE_RUNNERS[p]);
}

// ---------------------------------------------------------------------------
// Main.

async function closeBrowser(ctx) {
  if (!ctx.browser) return;
  try {
    await ctx.browser.disconnect();
  } catch {
    // already gone
  }
  ctx.browser = null;
}

/**
 * Signals the processes of this run that are still there: each pid from
 * `pgrep -f <run folder>` is validated with ps first (D28); a server child
 * that leads its group gets the group signal. SIGTERM, then SIGKILL.
 * @returns {Promise<{ found: number[], remaining: number[] }>}
 */
export async function stopLeftovers(runDir) {
  const found = await pgrepRunPids(runDir);
  const signal = async (name) => {
    for (const pid of await pgrepRunPids(runDir)) {
      if (!(await validatePid(pid, runDir)).ok) continue;
      const server = (await validatePid(pid, runDir, { server: true })).ok;
      try {
        process.kill(server ? -pid : pid, name);
      } catch {
        // gone in the meantime
      }
    }
  };
  if (found.length > 0) {
    await signal('SIGTERM');
    await waitFor(
      async () => (await pgrepRunPids(runDir)).length === 0,
      10_000,
    );
    if ((await pgrepRunPids(runDir)).length > 0) {
      await signal('SIGKILL');
      await waitFor(
        async () => (await pgrepRunPids(runDir)).length === 0,
        5000,
      );
    }
  }
  return { found, remaining: await pgrepRunPids(runDir) };
}

/**
 * The clean-up of a run, after the last phase or on a signal: handles
 * first, validated pids second, then a search for anything of the run that
 * is left. Every leftover is a `FAIL e2e.cleanup`.
 */
async function cleanUp(ctx, caffeinate) {
  const { report, runDir, options } = ctx;
  stopping = true;
  await closeBrowser(ctx);
  for (const launch of ctx.launches) {
    const { exited } = await stopApp(launch);
    if (!exited) report.fail('e2e.cleanup', 'an app launch did not exit');
  }
  for (const opened of ctx.opened) {
    const stop = await stopOpened(opened, runDir);
    if (stop.known && !stop.exited) {
      report.fail('e2e.cleanup', `app pid ${opened.pid} did not exit`);
    }
  }
  for (const cleanup of ctx.cleanups.reverse()) {
    try {
      await cleanup();
    } catch {
      // Reported by the leftover search.
    }
  }
  try {
    // A moment for children that are on their way out.
    await waitFor(async () => (await pgrepRunPids(runDir)).length === 0, 5000);
    const { found, remaining } = await stopLeftovers(runDir);
    if (remaining.length > 0) {
      report.fail(
        'e2e.cleanup',
        `processes of this run remain: ${remaining.join(' ')}`,
      );
    } else if (found.length > 0) {
      report.fail(
        'e2e.cleanup',
        `processes of this run were left and have been stopped: ${found.join(' ')}`,
      );
    }
  } catch (error) {
    report.fail('e2e.cleanup', `the leftover search failed: ${error.message}`);
  }
  if (caffeinate.exitCode === null && caffeinate.signalCode === null) {
    caffeinate.kill('SIGTERM');
  }
  if (options.keep) report.note(`run folder kept: ${runDir}`);
  else fs.rmSync(runDir, { recursive: true, force: true });
}

/**
 * Runs the selected phases and returns the exit code.
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`e2e: ${error.message}`);
    return 2;
  }
  const ports = Array.from({ length: 6 }, (_, i) => options.port + i);
  for (const port of ports) {
    if (!(await isPortFree(port))) {
      console.error(`e2e: port ${port} is in use; refusing to run`);
      return 2;
    }
  }

  stopping = false;
  wantedChecks = options.checks;
  const runDir = createRunFolder();
  const report = createReport();
  const caffeinate = spawn(
    '/usr/bin/caffeinate',
    ['-d', '-u', '-w', String(process.pid)],
    {
      stdio: 'ignore',
    },
  );
  caffeinate.on('error', () => {});
  let profiles = 0;
  const ctx = {
    options,
    runDir,
    report,
    locked: await screenLocked(),
    launches: [],
    launch: null,
    firstLaunch: null,
    browser: null,
    page: null,
    fixture: null,
    cleanups: [],
    opened: [],
    cleanup: null,
    nextProfile: () => (profiles += 1),
  };
  if (ctx.locked) report.note('the screen is locked');

  let selected = options.only;
  if (!selected) {
    selected = defaultPhases();
    for (const phase of PHASES) {
      if (!OPT_IN_PHASES.includes(phase) && !PHASE_RUNNERS[phase]) {
        report.note(`phase ${phase} is not built and is left out`);
      }
    }
  }
  const cleanUpOnce = () => (ctx.cleanup ??= cleanUp(ctx, caffeinate));
  let interrupted = null;
  const onSignal = (signal) => {
    if (interrupted) {
      console.log(`e2e: ${signal} again; the clean-up is still running`);
      return;
    }
    interrupted = signal;
    stopping = true;
    report.fail('e2e', `interrupted by ${signal}`);
    cleanUpOnce()
      .catch((error) =>
        report.fail('e2e.cleanup', String(error?.message ?? error)),
      )
      .finally(() => {
        console.log(report.summary());
        process.exit(128 + (os.constants.signals[signal] ?? 1));
      });
  };
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of SIGNALS) process.on(signal, onSignal);

  try {
    for (const phase of selected) {
      if (stopping) break;
      const runner = PHASE_RUNNERS[phase];
      if (!runner) {
        report.skip(phase, 'not built yet');
        continue;
      }
      const before = report.snapshot();
      await runner(ctx);
      const failed = report.totals.failed > before.failed;
      if (
        !stopping &&
        failed &&
        ctx.launch &&
        treeChanged(ctx.launch.profile)
      ) {
        console.log(`tree changed during the run: ${phase}`);
        await closeBrowser(ctx);
        await stopApp(ctx.launch);
        ctx.launch = null;
        report.restore(before);
        await runner(ctx);
      }
    }
  } catch (error) {
    if (!stopping)
      report.fail('e2e', String(error?.message ?? error).split('\n')[0]);
  } finally {
    stopping = true;
    try {
      await cleanUpOnce();
    } catch (error) {
      report.fail('e2e.cleanup', String(error?.message ?? error));
    }
  }
  // An interrupted run ends in its signal handler.
  if (interrupted) await new Promise(() => {});
  for (const signal of SIGNALS) process.off(signal, onSignal);
  console.log(report.summary());
  return report.totals.failed === 0 ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`e2e: ${error?.stack ?? error}`);
      process.exitCode = 1;
    },
  );
}
