#!/usr/bin/env node
// Copies the built app to /Applications (D26, T15).
//
// Run: node scripts/install-app.mjs [--dest <folder>]
//
// It replaces only its own earlier build (same bundle identifier, not
// running). A bundle with any other identifier is never touched, and nothing
// is ever stopped: a running copy is reported and left alone. "Running" is
// read from every process's command line (ps) and executable files (lsof),
// matched as plain text against the bundle's path; when either cannot be
// read, the copy counts as running.
//
//   installed: <destination bundle>                  exit 0
//   one plain sentence, nothing changed              exit 3
//   what failed, the earlier copy put back           exit 1
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));

export const APP_NAME = 'Mixantir.app';
export const BUNDLE_ID = 'local.godseyeview.desktop';
export const SOURCE_BUNDLE = path.resolve(
  HERE,
  '..',
  'release/mac-arm64',
  APP_NAME,
);
const PREVIOUS_NAME = `.${APP_NAME}.previous`;

/**
 * What to do (D26).
 * @param {{ sourceValid: boolean, destDirWritable: boolean,
 *   existing: null | { identifier: string|null, running: boolean } }} input
 * @returns {{ action: 'copy' } | { action: 'replace' }
 *   | { action: 'refuse', reason: 'source-invalid'|'not-writable'|'not-ours'|'running' }}
 */
export function planInstall({ sourceValid, destDirWritable, existing }) {
  if (sourceValid !== true)
    return { action: 'refuse', reason: 'source-invalid' };
  if (destDirWritable !== true)
    return { action: 'refuse', reason: 'not-writable' };
  if (!existing) return { action: 'copy' };
  if (existing.identifier !== BUNDLE_ID)
    return { action: 'refuse', reason: 'not-ours' };
  if (existing.running === 'unknown')
    return { action: 'refuse', reason: 'running-unknown' };
  if (existing.running) return { action: 'refuse', reason: 'running' };
  return { action: 'replace' };
}

/**
 * The pids of processes that run from inside a bundle. Plain text matching,
 * no pattern: a `ps -axww -o pid=,command=` line counts when its command
 * contains `<prefix>/Contents/`, and an `lsof -d txt -Fn` process counts when
 * one of its names starts with `<prefix>/` (this catches a copy started
 * through a relative path).
 * @param {{ prefixes: string[], psText: string, lsofText: string }} input
 * @returns {number[]}
 */
export function processesInBundle({ prefixes, psText, lsofText }) {
  const roots = [...new Set(prefixes.filter(Boolean))];
  const pids = new Set();
  for (const line of String(psText ?? '').split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    if (roots.some((root) => match[2].includes(`${root}/Contents/`))) {
      pids.add(Number(match[1]));
    }
  }
  let pid = null;
  for (const line of String(lsofText ?? '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (
      line.startsWith('n') &&
      Number.isInteger(pid) &&
      roots.some((root) => line.slice(1).startsWith(`${root}/`))
    ) {
      pids.add(pid);
    }
  }
  return [...pids].sort((a, b) => a - b);
}

/** Where an installed copy may be, in the order install-app chooses. */
export function installedAppCandidates(home) {
  return [`/Applications/${APP_NAME}`, `${home}/Applications/${APP_NAME}`];
}

/** The `CDHash=` value of `codesign -dvvv` output, or null. */
export function parseCdHash(text) {
  const match = /^CDHash=([0-9a-f]+)\s*$/m.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** `--dest <folder>` or nothing. */
export function parseInstallArgs(argv) {
  const options = { dest: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dest') {
      const value = argv[i + 1];
      if (value === undefined || value === '')
        throw new Error('--dest needs a folder');
      options.dest = value;
      i += 1;
    } else {
      throw new Error(`unknown option ${argv[i]}`);
    }
  }
  return options;
}

async function run(file, args) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error?.code === 'number' ? error.code : 1,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? ''),
    };
  }
}

/** codesign --verify --deep --strict exits 0. */
export async function signatureValid(bundle) {
  return (
    (await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]))
      .code === 0
  );
}

/** The bundle's CDHash from `codesign -dvvv`, or null. */
export async function cdHash(bundle) {
  const result = await run('/usr/bin/codesign', ['-dvvv', bundle]);
  return result.code === 0 ? parseCdHash(result.stderr) : null;
}

async function signedIdentifier(bundle) {
  const result = await run('/usr/bin/codesign', ['-dv', bundle]);
  if (result.code !== 0) return null;
  const match = /^Identifier=(\S+)\s*$/m.exec(result.stderr);
  return match ? match[1] : null;
}

async function plistIdentifier(bundle) {
  const result = await run('/usr/bin/plutil', [
    '-extract',
    'CFBundleIdentifier',
    'raw',
    path.join(bundle, 'Contents/Info.plist'),
  ]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

function realPath(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

/**
 * Whether a process runs from inside the bundle: true, false, or 'unknown'
 * when ps or lsof could not be read (counted as running). Only looks.
 */
export async function bundleRunning(bundle) {
  const absolute = path.resolve(bundle);
  const prefixes = [absolute, realPath(absolute)];
  const ps = await run('/bin/ps', ['-axww', '-o', 'pid=,command=']);
  if (ps.code !== 0 || ps.stdout.trim() === '') return 'unknown';
  const lsof = await run('/usr/sbin/lsof', ['-n', '-w', '-d', 'txt', '-Fn']);
  if (lsof.code !== 0 || lsof.stdout.trim() === '') return 'unknown';
  return (
    processesInBundle({
      prefixes,
      psText: ps.stdout,
      lsofText: lsof.stdout,
    }).length > 0
  );
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function chooseDestDir(dest) {
  if (dest) return path.resolve(dest);
  if (writable('/Applications')) return '/Applications';
  const home = path.join(os.homedir(), 'Applications');
  try {
    fs.mkdirSync(home, { recursive: true });
  } catch {
    // Reported as not writable below.
  }
  return home;
}

/** Copies the copy back out of the way and says what failed. */
function rollBack(destBundle, previous, reason, write) {
  try {
    fs.rmSync(destBundle, { recursive: true, force: true });
  } catch {
    // Reported below.
  }
  if (previous && exists(previous)) {
    try {
      fs.renameSync(previous, destBundle);
    } catch (error) {
      write(
        `install failed: could not put the earlier copy back (${error?.code ?? error}); it is at ${previous}`,
      );
    }
  }
  write(`install failed: ${reason}`);
  return 1;
}

/**
 * The CLI.
 * @returns {Promise<number>} exit code
 */
export async function main(
  argv,
  { write = (line) => console.log(line), source = SOURCE_BUNDLE } = {},
) {
  let options;
  try {
    options = parseInstallArgs(argv);
  } catch (error) {
    write(`install-app: ${error.message}`);
    return 2;
  }
  const sourceValid =
    exists(source) &&
    (await signatureValid(source)) &&
    (await signedIdentifier(source)) === BUNDLE_ID;
  const destDir = chooseDestDir(options.dest);
  const destBundle = path.join(destDir, APP_NAME);
  const previousPath = path.join(destDir, PREVIOUS_NAME);
  const destThere = exists(destBundle);
  const previousThere = exists(previousPath);
  // A `.previous` of ours is the earlier copy, left by a run that stopped
  // half way. With no copy in place it is the one to keep.
  const previousOurs =
    previousThere && (await plistIdentifier(previousPath)) === BUNDLE_ID;
  const runningEither = async () => {
    const values = [
      destThere ? await bundleRunning(destBundle) : false,
      previousOurs ? await bundleRunning(previousPath) : false,
    ];
    if (values.includes(true)) return true;
    return values.includes('unknown') ? 'unknown' : false;
  };
  let existing = null;
  if (destThere) {
    existing = {
      identifier: await plistIdentifier(destBundle),
      running: await runningEither(),
    };
  } else if (previousOurs) {
    existing = { identifier: BUNDLE_ID, running: await runningEither() };
  }
  const plan = planInstall({
    sourceValid,
    destDirWritable: writable(destDir),
    existing,
  });
  if (plan.action === 'refuse') {
    const messages = {
      'source-invalid': `The build in ${path.dirname(source)} is missing or its signature is not valid. Run npm run build first. Nothing was changed.`,
      'not-writable': `${destDir} is not writable. Nothing was changed.`,
      'not-ours': `A different app named Mixantir is already in ${destDir}. Nothing was changed.`,
      running: `Mixantir is open. Quit it and run this again.`,
      'running-unknown': `Could not tell whether Mixantir is open (ps or lsof failed). Nothing was changed.`,
    };
    write(messages[plan.reason]);
    return 3;
  }

  let previous = null;
  if (plan.action === 'replace') {
    previous = previousPath;
    if (previousThere && !previousOurs) {
      write(
        `${previous} is in the way and is not this app. Nothing was changed.`,
      );
      return 3;
    }
    if (destThere && previousOurs) {
      // Both are ours. A copy in place with a valid signature is newer and
      // whole: it becomes the earlier copy, and the stale one goes. A copy
      // in place without one is a half-finished copy: the stale one is the
      // earlier copy and stays.
      if (await signatureValid(destBundle)) {
        fs.rmSync(previous, { recursive: true, force: true });
        fs.renameSync(destBundle, previous);
      } else {
        fs.rmSync(destBundle, { recursive: true, force: true });
      }
    } else if (destThere) {
      fs.renameSync(destBundle, previous);
    }
    // Otherwise only the `.previous` of ours is there: it stays as the
    // earlier copy, put back if the new one fails.
  }

  const copy = await run('/usr/bin/ditto', [source, destBundle]);
  if (copy.code !== 0) {
    return rollBack(
      destBundle,
      previous,
      `ditto failed (${copy.stderr.trim().split('\n')[0]})`,
      write,
    );
  }
  if (!(await signatureValid(destBundle))) {
    return rollBack(
      destBundle,
      previous,
      'the copy has no valid signature',
      write,
    );
  }
  const [sourceHash, destHash] = [
    await cdHash(source),
    await cdHash(destBundle),
  ];
  if (!sourceHash || sourceHash !== destHash) {
    return rollBack(
      destBundle,
      previous,
      'the copy differs from the build (CDHash)',
      write,
    );
  }
  const attributes = await run('/usr/bin/xattr', ['-lr', destBundle]);
  if (
    attributes.code !== 0 ||
    attributes.stdout.includes('com.apple.quarantine')
  ) {
    return rollBack(
      destBundle,
      previous,
      'the copy is quarantined or its attributes cannot be read',
      write,
    );
  }
  if (previous) fs.rmSync(previous, { recursive: true, force: true });
  write(`installed: ${destBundle}`);
  return 0;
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
      console.error(`install-app: ${error?.stack ?? error}`);
      process.exitCode = 1;
    },
  );
}
