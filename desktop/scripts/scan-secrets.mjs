#!/usr/bin/env node
// Proves that no key value from the project's .env is in a set of files (D27).
//
// Run: node scripts/scan-secrets.mjs [path…]
// Folders are walked (symbolic links are not followed). Without arguments it
// scans desktop/generated, desktop/release/builder-debug.yml, every Info.plist
// and app.asar under desktop/release, and ~/Library/Logs/Mixantir.
//
// It prints counts and file names only, never a value, a variable name next
// to a value, or a matching line:
//   secrets: 0 hits in <n> files                      exit 0
//   secrets: <k> file(s) contain a key value: + paths exit 1
//   secrets: no .env to compare with                  exit 0
//   secrets: could not read <k> path(s): + paths      exit 2
//
// GEV_DESKTOP_SCAN_ENV_FILE points it at another .env; it exists only so that
// the tests never read the real one.
//
// The .env is read both line by line and with dotenv 16's rules (the parser
// inside Vite's loadEnv, which the server uses), and every value either gives
// is searched for. A value identical to the one the .env.example next to the
// .env gives the same variable is public and is not searched for.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_BYTES = 64 * 1024 * 1024;
const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;
// dotenv 16's own line rule, as Vite's loadEnv (and so the server) reads .env
// (vite/dist/node/chunks/dep-*.js, `const LINE`): any '#' ends an unquoted
// value, 'KEY: value' counts, quoted values may span lines.
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

function unquote(raw) {
  const value = raw.trim();
  const first = value[0];
  if (first === '"' || first === "'" || first === '`') {
    const end = value.indexOf(first, 1);
    if (end > 0) return value.slice(1, end);
    return value.slice(1);
  }
  // An unquoted value ends at an inline comment, as dotenv reads it.
  const comment = value.search(/\s#/);
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}

/** [name, value] pairs as dotenv 16 parses `text` (same rules, all occurrences). */
function dotenvEntries(text) {
  const lines = String(text ?? '').replace(/\r\n?/gm, '\n');
  const entries = [];
  const rule = new RegExp(DOTENV_LINE.source, DOTENV_LINE.flags);
  let match;
  while ((match = rule.exec(lines)) != null) {
    let value = (match[2] || '').trim();
    const quote = value[0];
    value = value.replace(/^(['"`])([\s\S]*)\1$/gm, '$2');
    if (quote === '"') {
      value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    }
    entries.push([match[1], value]);
  }
  return entries;
}

/** [name, value] pairs read line by line (the plain reading). */
function plainEntries(text) {
  const entries = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const match = LINE.exec(line);
    if (match) entries.push([match[1], unquote(match[2])]);
  }
  return entries;
}

/**
 * Both readings of a .env text, in file order: for each line the plain
 * reading, then whatever dotenv reads differently.
 */
function envEntries(text) {
  return [...plainEntries(text), ...dotenvEntries(text)];
}

/**
 * The values of the KEY=VALUE lines of a .env text: quotes removed, comments
 * and blank lines skipped, values shorter than `minLength` dropped, no
 * duplicates (first occurrence kept). Each line is read twice, line by line
 * and the way dotenv 16 reads it (Vite's loadEnv, so the server), and every
 * value either reading gives is returned.
 *
 * `publicText` is the text of the public .env.example: a value identical to
 * the one it gives the same variable is not a secret and is skipped.
 * @param {string} text
 * @param {{ minLength?: number, publicText?: string }} [options]
 * @returns {string[]}
 */
export function parseEnvValues(text, { minLength = 8, publicText } = {}) {
  const publicValues = new Map();
  if (publicText) {
    for (const [name, value] of envEntries(publicText)) {
      if (!publicValues.has(name)) publicValues.set(name, new Set());
      publicValues.get(name).add(value);
    }
  }
  const values = [];
  const seen = new Set();
  for (const [name, value] of envEntries(text)) {
    if (value.length < minLength || seen.has(value)) continue;
    if (publicValues.get(name)?.has(value)) continue;
    seen.add(value);
    values.push(value);
  }
  return values;
}

/**
 * How many of `values` occur in `text` (each value counts once).
 * @param {string} text
 * @param {string[]} values
 * @returns {number}
 */
export function countHits(text, values) {
  let hits = 0;
  for (const value of values) {
    if (value && text.includes(value)) hits += 1;
  }
  return hits;
}

function deskDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

/** The default set of paths: build output, the bundle's plists and archive, the app's logs. */
function defaultTargets() {
  const desk = deskDir();
  const release = path.join(desk, 'release');
  const targets = [
    path.join(desk, 'generated'),
    path.join(release, 'builder-debug.yml'),
  ];
  for (const file of walk(release, { onError: () => {} })) {
    const base = path.basename(file);
    if (base === 'Info.plist' || base === 'app.asar') targets.push(file);
  }
  const logs = path.join(os.homedir(), 'Library', 'Logs', 'Mixantir');
  targets.push(logs);
  return targets.filter((target) => {
    try {
      fs.lstatSync(target);
      return true;
    } catch {
      return false;
    }
  });
}

/** Regular files under `dir`, depth first; symbolic links are skipped. */
function* walk(dir, { onError }) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') onError(dir);
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, { onError });
    else if (entry.isFile()) yield full;
  }
}

/**
 * Scans the given paths for the given values.
 * @param {string[]} targets files or folders
 * @param {string[]} values
 * @returns {{ files: number, skipped: number, hits: string[], unreadable: string[] }}
 */
export function scanPaths(targets, values) {
  // Files are read as latin1, so compare against each value's UTF-8 bytes
  // read the same way.
  const needles = values.map((value) =>
    Buffer.from(value, 'utf8').toString('latin1'),
  );
  const result = { files: 0, skipped: 0, hits: [], unreadable: [] };
  const onError = (file) => result.unreadable.push(file);
  const scanFile = (file) => {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      onError(file);
      return;
    }
    if (size > MAX_BYTES) {
      result.skipped += 1;
      return;
    }
    let text;
    try {
      text = fs.readFileSync(file, 'latin1');
    } catch {
      onError(file);
      return;
    }
    result.files += 1;
    if (countHits(text, needles) > 0) result.hits.push(file);
  };
  for (const target of targets) {
    const full = path.resolve(target);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      onError(full);
      continue;
    }
    if (stat.isDirectory()) {
      for (const file of walk(full, { onError })) scanFile(file);
    } else if (stat.isFile()) {
      scanFile(full);
    } else {
      onError(full);
    }
  }
  return result;
}

/**
 * The command line: prints the summary and returns the exit code.
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, write?: (text: string) => void }} [options]
 * @returns {number}
 */
export function main(
  args,
  { env = process.env, write = (text) => process.stdout.write(text) } = {},
) {
  const envFile =
    env.GEV_DESKTOP_SCAN_ENV_FILE || path.join(deskDir(), '..', '.env');
  let envText;
  try {
    envText = fs.readFileSync(envFile, 'utf8');
  } catch {
    write('secrets: no .env to compare with\n');
    return 0;
  }
  // The public example next to the .env (<project>/.env.example) names
  // values that are not secrets, such as model names and paths.
  let publicText;
  try {
    publicText = fs.readFileSync(
      path.join(path.dirname(envFile), '.env.example'),
      'utf8',
    );
  } catch {
    publicText = undefined;
  }
  const values = parseEnvValues(envText, { publicText });
  envText = null;
  const targets = args.length > 0 ? args : defaultTargets();
  const result = scanPaths(targets, values);
  if (result.hits.length > 0) {
    write(`secrets: ${result.hits.length} file(s) contain a key value:\n`);
    for (const file of result.hits) write(`  ${file}\n`);
    return 1;
  }
  if (result.unreadable.length > 0) {
    write(`secrets: could not read ${result.unreadable.length} path(s):\n`);
    for (const file of result.unreadable) write(`  ${file}\n`);
    return 2;
  }
  const skipped =
    result.skipped > 0 ? ` (${result.skipped} skipped, larger than 64 MB)` : '';
  write(`secrets: 0 hits in ${result.files} files${skipped}\n`);
  return 0;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return (
      pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
