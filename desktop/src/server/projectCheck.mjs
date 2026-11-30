// Checks the project folder and says what is wrong with it (D4). Synchronous
// on purpose: this is the call that may wait for a macOS privacy prompt, and
// it must block the child's main thread, not a thread-pool thread (S32).
import nodeFs from 'node:fs';
import path from 'node:path';

const PROJECT_PACKAGE_NAME = 'gods-eye-view';
const DENIED = new Set(['EPERM', 'EACCES']);
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

/**
 * @param {string} dir the folder as given
 * @param {{ fs?: typeof nodeFs }} [options]
 * @returns {{ ok: true, root: string, version: string }
 *   | { ok: false, code: 'missing'|'no-access'|'not-gev'|'no-deps'|'read-only', path: string }}
 * @throws on an unexpected file-system error
 */
export function checkProject(dir, { fs = nodeFs } = {}) {
  const fail = (code) => ({ ok: false, code, path: dir });

  let root;
  try {
    root = fs.realpathSync.native(dir);
  } catch (error) {
    if (ABSENT.has(error?.code)) return fail('missing');
    if (DENIED.has(error?.code)) return fail('no-access');
    throw error;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch (error) {
    if (DENIED.has(error?.code)) return fail('no-access');
    if (
      error instanceof SyntaxError ||
      ABSENT.has(error?.code) ||
      error?.code === 'EISDIR'
    ) {
      return fail('not-gev');
    }
    throw error;
  }
  if (!pkg || typeof pkg !== 'object' || pkg.name !== PROJECT_PACKAGE_NAME) {
    return fail('not-gev');
  }

  try {
    fs.statSync(path.join(root, 'node_modules', 'vite', 'package.json'));
  } catch (error) {
    if (ABSENT.has(error?.code)) return fail('no-deps');
    if (DENIED.has(error?.code)) return fail('no-access');
    throw error;
  }

  try {
    fs.accessSync(root, (fs.constants ?? nodeFs.constants).W_OK);
  } catch {
    return fail('read-only');
  }

  return {
    ok: true,
    root,
    version: typeof pkg.version === 'string' ? pkg.version : '',
  };
}
