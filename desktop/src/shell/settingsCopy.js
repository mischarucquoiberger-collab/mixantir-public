// The file work of the one-time settings copy (src/core/settingsCopy.js
// decides). Called once, before `ready` and before the single-instance lock
// (which creates the new settings folder). Synchronous, and it never throws:
// whatever happens, the start goes on.
//
// The items are copied into a hidden sibling of the new folder, which is
// renamed to the new folder only when every item is in it (the rename
// replaces the empty folder Electron may have made). A copy that fails half
// way is removed, so the app never starts on a partial folder as if it were
// complete. The old folder is only read.
import nodeFs from 'node:fs';
import path from 'node:path';

import {
  hasTestSettingsFolder,
  OLD_SETTINGS_FOLDER,
  planSettingsCopy,
} from '../core/settingsCopy.js';

const TEMP_TAG = '.settings-copy-';
const DS_STORE = '.DS_Store';

/** Whether a process exists (signal 0 sends nothing; EPERM means it does). */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

const errorCode = (error) =>
  typeof error?.code === 'string' ? error.code : 'error';

/**
 * Copies the old app's settings into the new settings folder when the plan
 * says so.
 * @param {{
 *   env: Record<string, string|undefined>,
 *   appDataDir: string,
 *   userDataDir: string,
 *   fs?: typeof nodeFs,
 *   isAlive?: (pid: number) => boolean,
 *   pid?: number,
 *   now?: () => number,
 * }} options
 * @returns {{ action: 'copied', items: string[], from: string, ms: number }
 *   | { action: 'failed', reason: string, item: string|null, from: string }
 *   | { action: 'skip', reason: string, pid?: number }}
 */
export function copyOldSettings({
  env,
  appDataDir,
  userDataDir,
  fs = nodeFs,
  isAlive = processAlive,
  pid = process.pid,
  now = Date.now,
}) {
  const oldDir = path.join(appDataDir, OLD_SETTINGS_FOLDER);
  const isDirectory = (dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  };
  // Only the default folder beside the old one (not one given with
  // --user-data-dir, and never the old folder or a folder inside it).
  const defaultFolder =
    path.resolve(path.dirname(userDataDir)) === path.resolve(appDataDir) &&
    path.basename(userDataDir) !== OLD_SETTINGS_FOLDER;
  let plan;
  try {
    plan = planSettingsCopy({
      testSettingsFolder: hasTestSettingsFolder(env),
      defaultFolder,
      newFolderExists: () => {
        // Missing, or empty as Electron leaves it after app.getPath() (a
        // .DS_Store that Finder left counts as nothing): no settings yet.
        // Anything else (content, a file, an error) is left as it is.
        try {
          if (!fs.lstatSync(userDataDir).isDirectory()) return true;
          return fs.readdirSync(userDataDir).some((name) => name !== DS_STORE);
        } catch (error) {
          return error?.code !== 'ENOENT';
        }
      },
      oldFolderExists: () =>
        path.resolve(oldDir) !== path.resolve(userDataDir) &&
        isDirectory(oldDir),
      oldEntries: () => fs.readdirSync(oldDir),
      oldLockTarget: () => {
        try {
          return fs.readlinkSync(path.join(oldDir, 'SingletonLock'));
        } catch {
          return null;
        }
      },
      isAlive,
      isLink: (name) => {
        try {
          return fs.lstatSync(path.join(oldDir, name)).isSymbolicLink();
        } catch {
          return false;
        }
      },
    });
  } catch (error) {
    return {
      action: 'failed',
      reason: errorCode(error),
      item: null,
      from: oldDir,
    };
  }
  if (plan.action !== 'copy') return plan;

  const started = now();
  const parent = path.dirname(userDataDir);
  const prefix = `.${path.basename(userDataDir)}${TEMP_TAG}`;
  const temp = path.join(parent, `${prefix}${pid}`);
  const removeTemp = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort; a hidden leftover is removed by the next attempt
    }
  };
  // Leftovers of an attempt that was cut off (power loss, a kill), named
  // after a process that is gone.
  try {
    for (const name of fs.readdirSync(parent)) {
      if (!name.startsWith(prefix)) continue;
      const owner = Number(name.slice(prefix.length));
      if (Number.isInteger(owner) && owner !== pid && !isAlive(owner))
        removeTemp(path.join(parent, name));
    }
  } catch {
    // nothing to tidy
  }

  let item = null;
  try {
    removeTemp(temp);
    // It becomes the settings folder: private to its owner, as Chromium
    // makes its own (SPEC 13.3 point 21).
    fs.mkdirSync(temp, { recursive: true, mode: 0o700 });
    for (const name of plan.items) {
      item = name;
      fs.cpSync(path.join(oldDir, name), path.join(temp, name), {
        recursive: true,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
        // A clone on APFS: instant, and no extra disk space.
        mode: nodeFs.constants.COPYFILE_FICLONE,
        // A link deeper inside an item is left out as well: the new app
        // must never write through it to somewhere else. (Chromium makes
        // none there; the listed items themselves are checked above.)
        filter: (source) => {
          try {
            return !fs.lstatSync(source).isSymbolicLink();
          } catch {
            return false;
          }
        },
      });
    }
    item = null;
    // Finder's .DS_Store would stop the rename onto the empty folder.
    fs.rmSync(path.join(userDataDir, DS_STORE), { force: true });
    fs.renameSync(temp, userDataDir);
  } catch (error) {
    removeTemp(temp);
    return { action: 'failed', reason: errorCode(error), item, from: oldDir };
  }
  return {
    action: 'copied',
    items: plan.items,
    from: oldDir,
    ms: Math.max(0, Math.round(now() - started)),
    ...(plan.links ? { links: plan.links } : {}),
  };
}
