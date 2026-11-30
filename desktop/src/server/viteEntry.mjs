// Finds Vite's ESM entry inside a project, and parses the child's arguments.
// The child lives outside the project, so a bare `import('vite')` would not
// find the project's copy (F2).
import fs from 'node:fs';
import path from 'node:path';

function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * The absolute path of the ESM entry of `<projectRoot>/node_modules/vite`:
 * `exports['.'].import` (a string, or its `.default`), else `module`, else
 * `main`.
 * @param {string} projectRoot
 * @param {{ readFileSync?: typeof fs.readFileSync }} [options]
 * @returns {string}
 * @throws {Error} with `.code` `no-deps` (no Vite installed) or `bad-vite` (no usable entry)
 */
export function resolveViteEntry(
  projectRoot,
  { readFileSync = fs.readFileSync } = {},
) {
  const pkgPath = path.join(
    projectRoot,
    'node_modules',
    'vite',
    'package.json',
  );
  let text;
  try {
    text = readFileSync(pkgPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw codedError('no-deps', `Vite is not installed in ${projectRoot}`);
    }
    throw error;
  }
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    throw codedError(
      'bad-vite',
      `Vite's package.json in ${projectRoot} is not valid JSON`,
    );
  }
  const dot = pkg?.exports?.['.'];
  const fromImport =
    dot && typeof dot === 'object' && !Array.isArray(dot)
      ? dot.import
      : undefined;
  let target = null;
  if (typeof fromImport === 'string') target = fromImport;
  else if (fromImport && typeof fromImport.default === 'string') {
    target = fromImport.default;
  } else if (typeof pkg?.module === 'string') target = pkg.module;
  else if (typeof pkg?.main === 'string') target = pkg.main;
  if (!target) {
    throw codedError(
      'bad-vite',
      `Vite in ${projectRoot} declares no ESM entry`,
    );
  }
  return path.resolve(path.dirname(pkgPath), target);
}

/**
 * Parses `['--root', R, '--port', P, '--cache-dir', C?]` (also `--name=value`).
 * Unknown arguments are ignored.
 * @param {string[]} argv
 * @returns {{ root: string, port: number, cacheDir: string|null }}
 * @throws {Error} with `.code` `bad-args`
 */
export function parseChildArgs(argv) {
  const values = {};
  const list = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < list.length; i += 1) {
    const arg = String(list[i]);
    const match = /^--(root|port|cache-dir)(?:=(.*))?$/.exec(arg);
    if (!match) continue;
    if (match[2] !== undefined) values[match[1]] = match[2];
    else {
      values[match[1]] = list[i + 1];
      i += 1;
    }
  }
  const root = values.root;
  if (typeof root !== 'string' || root === '' || !path.isAbsolute(root)) {
    throw codedError(
      'bad-args',
      'the server child needs --root <absolute folder>',
    );
  }
  const portText = values.port;
  const port = /^\d{1,5}$/.test(String(portText ?? ''))
    ? Number(portText)
    : NaN;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw codedError('bad-args', 'the server child needs --port <1024..65535>');
  }
  const cacheDir =
    typeof values['cache-dir'] === 'string' && values['cache-dir'] !== ''
      ? values['cache-dir']
      : null;
  return { root, port, cacheDir };
}
