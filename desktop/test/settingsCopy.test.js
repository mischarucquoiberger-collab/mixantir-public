// The one-time copy of the old app's settings after the rename: the pure
// decision (src/core/settingsCopy.js) and the file work against temporary
// folders (src/shell/settingsCopy.js). Nothing outside the temp folder is
// read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeSettingsCopy,
  hasTestSettingsFolder,
  lockPid,
  OLD_SETTINGS_FOLDER,
  planSettingsCopy,
  SETTINGS_COPY_ITEMS,
} from '../src/core/settingsCopy.js';
import { copyOldSettings, processAlive } from '../src/shell/settingsCopy.js';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEW_NAME = 'Mixantir';

// --- the decision ---------------------------------------------------------

const facts = (over = {}) => ({
  testSettingsFolder: false,
  newFolderExists: () => false,
  oldFolderExists: () => true,
  oldEntries: () => ['Local Storage', 'Preferences', 'Cookies', 'GPUCache'],
  oldLockTarget: () => null,
  isAlive: () => false,
  ...over,
});

const never = (name) => () => {
  throw new Error(`${name} must not be asked`);
};

test('the list is the spec one: storage, Preferences, the three shell files', () => {
  assert.deepEqual(SETTINGS_COPY_ITEMS, [
    'Local Storage',
    'Session Storage',
    'IndexedDB',
    'Preferences',
    'window-state.json',
    'config.json',
    'usb-grants.json',
  ]);
  assert.ok(Object.isFrozen(SETTINGS_COPY_ITEMS));
  for (const banned of ['Cookies', 'Cache', 'Code Cache', 'GPUCache'])
    assert.equal(SETTINGS_COPY_ITEMS.includes(banned), false, banned);
  assert.equal(OLD_SETTINGS_FOLDER, "God's Eye View");
});

test('a test settings folder means no copy, and no folder is looked at', () => {
  assert.deepEqual(
    planSettingsCopy({
      testSettingsFolder: true,
      newFolderExists: never('newFolderExists'),
      oldFolderExists: never('oldFolderExists'),
      oldEntries: never('oldEntries'),
      oldLockTarget: never('oldLockTarget'),
      isAlive: never('isAlive'),
    }),
    { action: 'skip', reason: 'test-settings-folder' },
  );
  assert.equal(hasTestSettingsFolder({ GEV_DESKTOP_E2E: '1' }), true);
  assert.equal(
    hasTestSettingsFolder({ GEV_DESKTOP_USER_DATA: '/tmp/profile' }),
    true,
  );
  // Set at all counts, even a path main.js would not take.
  assert.equal(hasTestSettingsFolder({ GEV_DESKTOP_USER_DATA: 'rel' }), true);
  assert.equal(hasTestSettingsFolder({ GEV_DESKTOP_USER_DATA: '' }), false);
  assert.equal(hasTestSettingsFolder({ GEV_DESKTOP_E2E: '0' }), false);
  assert.equal(hasTestSettingsFolder({}), false);
  assert.equal(hasTestSettingsFolder(undefined), false);
});

test('a new folder with something in it is never touched', () => {
  assert.deepEqual(
    planSettingsCopy(
      facts({
        newFolderExists: () => true,
        oldFolderExists: never('oldFolderExists'),
      }),
    ),
    { action: 'skip', reason: 'new-folder-exists' },
  );
});

test('without the old folder there is nothing to copy', () => {
  assert.deepEqual(
    planSettingsCopy(
      facts({ oldFolderExists: () => false, oldEntries: never('oldEntries') }),
    ),
    { action: 'skip', reason: 'no-old-folder' },
  );
  assert.deepEqual(
    planSettingsCopy(facts({ oldEntries: () => ['Cookies', 'Cache'] })),
    { action: 'skip', reason: 'nothing-to-copy' },
  );
});

test('a running old app means no copy', () => {
  assert.deepEqual(
    planSettingsCopy(
      facts({
        oldLockTarget: () => 'Mac-mini.local-4242',
        isAlive: (pid) => pid === 4242,
      }),
    ),
    { action: 'skip', reason: 'old-app-running', pid: 4242 },
  );
});

test('a lock left by an old app that is gone does not stop the copy', () => {
  assert.deepEqual(
    planSettingsCopy(
      facts({
        oldLockTarget: () => 'Mac-mini.local-4242',
        isAlive: () => false,
      }),
    ),
    { action: 'copy', items: ['Local Storage', 'Preferences'] },
  );
  // A lock that names no process is not a running app.
  assert.deepEqual(
    planSettingsCopy(
      facts({ oldLockTarget: () => 'junk', isAlive: never('isAlive') }),
    ),
    { action: 'copy', items: ['Local Storage', 'Preferences'] },
  );
});

test('only the listed items that exist are copied, in the list order', () => {
  const plan = planSettingsCopy(
    facts({
      oldEntries: () => [
        'usb-grants.json',
        'Cookies',
        'Cookies-journal',
        'Code Cache',
        'IndexedDB',
        'window-state.json',
        'SingletonLock',
        'Local State',
        'Local Storage',
      ],
    }),
  );
  assert.deepEqual(plan, {
    action: 'copy',
    items: [
      'Local Storage',
      'IndexedDB',
      'window-state.json',
      'usb-grants.json',
    ],
  });
});

test('lockPid reads the pid at the end of the lock target', () => {
  assert.equal(lockPid('Someones-MacBook-Pro.local-12345'), 12345);
  assert.equal(lockPid('host-with-dashes-7'), 7);
  assert.equal(lockPid('host-1'), null);
  assert.equal(lockPid('host-0'), null);
  assert.equal(lockPid('host-'), null);
  assert.equal(lockPid('12345'), null);
  assert.equal(lockPid(''), null);
  assert.equal(lockPid(null), null);
  assert.equal(lockPid('host-99999999999'), null);
});

test('the log line says what was copied, and stays quiet on usual starts', () => {
  assert.equal(
    describeSettingsCopy({
      action: 'copied',
      items: ['Local Storage', 'window-state.json'],
      from: '/Users/x/Library/Application Support/Old',
      ms: 12,
    }),
    'settings-copy copied Local Storage, window-state.json from /Users/x/Library/Application Support/Old ms=12',
  );
  assert.equal(
    describeSettingsCopy({
      action: 'failed',
      reason: 'ENOSPC',
      item: 'IndexedDB',
    }),
    'settings-copy failed reason=ENOSPC item=IndexedDB (nothing kept; the old folder is untouched)',
  );
  assert.equal(
    describeSettingsCopy({ action: 'failed', reason: 'EACCES', item: null }),
    'settings-copy failed reason=EACCES (nothing kept; the old folder is untouched)',
  );
  assert.equal(
    describeSettingsCopy({ action: 'skip', reason: 'old-app-running', pid: 7 }),
    'settings-copy skipped reason=old-app-running pid=7',
  );
  assert.equal(
    describeSettingsCopy({ action: 'skip', reason: 'nothing-to-copy' }),
    'settings-copy skipped reason=nothing-to-copy',
  );
  for (const reason of [
    'new-folder-exists',
    'no-old-folder',
    'test-settings-folder',
  ])
    assert.equal(describeSettingsCopy({ action: 'skip', reason }), null);
  assert.equal(describeSettingsCopy(null), null);
});

test('core/settingsCopy.js imports nothing (no Electron, no file access)', () => {
  const source = fs.readFileSync(
    path.join(DESK, 'src/core/settingsCopy.js'),
    'utf8',
  );
  assert.doesNotMatch(source, /\bimport\b|\brequire\(/);
});

// --- the file work, in a temporary Application Support --------------------

function makeAppData(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-desktop-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appData = path.join(root, 'Application Support');
  fs.mkdirSync(appData);
  return {
    root,
    appData,
    oldDir: path.join(appData, OLD_SETTINGS_FOLDER),
    newDir: path.join(appData, NEW_NAME),
  };
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A whole old settings folder, as the old app leaves it. */
function makeOldFolder(oldDir, { lockPid: pid = null } = {}) {
  write(path.join(oldDir, 'Local Storage/leveldb/000003.log'), 'scenes');
  write(
    path.join(oldDir, 'Local Storage/leveldb/CURRENT'),
    'MANIFEST-000001\n',
  );
  write(path.join(oldDir, 'Session Storage/000003.log'), 'session');
  write(
    path.join(oldDir, 'IndexedDB/http_localhost_4173.indexeddb.leveldb/LOG'),
    'idb',
  );
  write(path.join(oldDir, 'Preferences'), '{"zoom":1}');
  write(path.join(oldDir, 'window-state.json'), '{"version":1,"width":1300}\n');
  write(path.join(oldDir, 'config.json'), '{"port":4173}\n');
  write(path.join(oldDir, 'usb-grants.json'), '{"version":1,"grants":{}}\n');
  write(path.join(oldDir, 'Cookies'), 'encrypted');
  write(path.join(oldDir, 'Cache/Cache_Data/data_0'), 'cache');
  write(path.join(oldDir, 'Code Cache/js/index'), 'cache');
  write(path.join(oldDir, 'GPUCache/data_1'), 'cache');
  write(path.join(oldDir, 'Local State'), '{}');
  if (pid !== null)
    fs.symlinkSync(`Mac-mini.local-${pid}`, path.join(oldDir, 'SingletonLock'));
}

/** Every path under `dir` with its file text (links as `-> target`). */
function snapshot(dir) {
  const out = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(full)}`;
      else if (entry.isDirectory()) {
        out[`${rel}/`] = 'dir';
        walk(full);
      } else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

const hiddenLeftovers = (appData) =>
  fs.readdirSync(appData).filter((name) => name.startsWith('.'));

const deadPid = () => {
  // A process that has just ended: its pid is free.
  const result = spawnSync(process.execPath, ['-e', '0']);
  return result.pid;
};

test('copy: the listed items arrive whole, nothing else, the old folder untouched', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir, { lockPid: deadPid() });
  const before = snapshot(oldDir);
  let clock = 1000;
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
    now: () => (clock += 5),
  });
  assert.deepEqual(result, {
    action: 'copied',
    items: [...SETTINGS_COPY_ITEMS],
    from: oldDir,
    ms: 5,
  });
  assert.deepEqual(snapshot(oldDir), before, 'the old folder changed');
  const copied = snapshot(newDir);
  const expected = Object.fromEntries(
    Object.entries(before).filter(([rel]) =>
      SETTINGS_COPY_ITEMS.some(
        (item) => rel === item || rel.startsWith(`${item}/`),
      ),
    ),
  );
  assert.deepEqual(copied, expected);
  for (const banned of [
    'Cookies',
    'Cache/',
    'Code Cache/',
    'GPUCache/',
    'SingletonLock',
    'Local State',
  ])
    assert.equal(Object.hasOwn(copied, banned), false, banned);
  assert.deepEqual(hiddenLeftovers(appData), []);
  assert.match(
    describeSettingsCopy(result),
    /^settings-copy copied Local Storage, /,
  );
});

test('copy: a partial old folder gives just what it has', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  write(path.join(oldDir, 'Local Storage/leveldb/000003.log'), 'scenes');
  write(path.join(oldDir, 'window-state.json'), '{"version":1}\n');
  write(path.join(oldDir, 'Cookies'), 'encrypted');
  write(path.join(oldDir, 'GPUCache/data_1'), 'cache');
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.deepEqual(result.items, ['Local Storage', 'window-state.json']);
  assert.deepEqual(snapshot(newDir), {
    'Local Storage/': 'dir',
    'Local Storage/leveldb/': 'dir',
    'Local Storage/leveldb/000003.log': 'scenes',
    'window-state.json': '{"version":1}\n',
  });
});

test('copy: the empty folder Electron makes on app.getPath counts as missing', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  fs.mkdirSync(newDir);
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.equal(
    fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8'),
    '{"zoom":1}',
  );
  assert.deepEqual(hiddenLeftovers(appData), []);
});

test('no copy: nothing to copy leaves no new folder behind', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  assert.deepEqual(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: newDir }),
    { action: 'skip', reason: 'no-old-folder' },
  );
  write(path.join(oldDir, 'Cookies'), 'encrypted');
  write(path.join(oldDir, 'GPUCache/data_1'), 'cache');
  assert.deepEqual(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: newDir }),
    { action: 'skip', reason: 'nothing-to-copy' },
  );
  assert.equal(fs.existsSync(newDir), false);
  assert.deepEqual(hiddenLeftovers(appData), []);
});

test('no copy: a new folder with content stays exactly as it is', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  write(path.join(newDir, 'window-state.json'), '{"mine":true}\n');
  const before = snapshot(newDir);
  assert.deepEqual(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: newDir }),
    { action: 'skip', reason: 'new-folder-exists' },
  );
  assert.deepEqual(snapshot(newDir), before);
});

test('no copy: the old app is running (its lock names a live process)', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir, { lockPid: process.pid });
  assert.equal(processAlive(process.pid), true);
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.deepEqual(result, {
    action: 'skip',
    reason: 'old-app-running',
    pid: process.pid,
  });
  assert.equal(fs.existsSync(newDir), false);
  assert.equal(
    describeSettingsCopy(result),
    `settings-copy skipped reason=old-app-running pid=${process.pid}`,
  );
});

test('no copy: a test settings folder, and the real folders are never read', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const untouchable = new Proxy(
    {},
    {
      get(_target, name) {
        throw new Error(`fs.${String(name)} was used`);
      },
    },
  );
  for (const env of [
    { GEV_DESKTOP_E2E: '1' },
    { GEV_DESKTOP_USER_DATA: path.join(appData, 'profile') },
  ]) {
    assert.deepEqual(
      copyOldSettings({
        env,
        appDataDir: appData,
        userDataDir: newDir,
        fs: untouchable,
      }),
      { action: 'skip', reason: 'test-settings-folder' },
    );
  }
  assert.equal(fs.existsSync(newDir), false);
});

test('a copy that fails half way keeps nothing and lets the start go on', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const before = snapshot(oldDir);
  let calls = 0;
  const failing = {
    ...fs,
    cpSync(...args) {
      calls += 1;
      if (calls === 3) {
        // The disk fills up while IndexedDB is copied, part of it written.
        fs.mkdirSync(args[1], { recursive: true });
        fs.writeFileSync(path.join(args[1], 'half'), 'x');
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
      return fs.cpSync(...args);
    },
  };
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
    fs: failing,
  });
  assert.deepEqual(result, {
    action: 'failed',
    reason: 'ENOSPC',
    item: 'IndexedDB',
    from: oldDir,
  });
  assert.equal(fs.existsSync(newDir), false, 'a partial folder was left');
  assert.deepEqual(hiddenLeftovers(appData), []);
  assert.deepEqual(snapshot(oldDir), before);
  // Nothing is left in the way of a later attempt.
  assert.equal(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: newDir })
      .action,
    'copied',
  );
});

test('a new folder that appears during the copy wins; the copy is dropped', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const racing = {
    ...fs,
    renameSync(from, to) {
      // Another start of the new app took the folder first.
      write(path.join(newDir, 'SingletonLock'), 'theirs');
      return fs.renameSync(from, to);
    },
  };
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
    fs: racing,
  });
  assert.equal(result.action, 'failed');
  assert.match(result.reason, /^(ENOTEMPTY|EEXIST)$/);
  assert.equal(result.item, null);
  assert.deepEqual(snapshot(newDir), { SingletonLock: 'theirs' });
  assert.deepEqual(hiddenLeftovers(appData), []);
});

test('leftovers of a cut-off copy are removed, a running one is left alone', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const dead = path.join(appData, `.${NEW_NAME}.settings-copy-${deadPid()}`);
  const live = path.join(appData, `.${NEW_NAME}.settings-copy-${process.ppid}`);
  write(path.join(dead, 'Preferences'), 'half');
  write(path.join(live, 'Preferences'), 'busy');
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
    pid: process.pid,
  });
  assert.equal(result.action, 'copied');
  assert.equal(fs.existsSync(dead), false);
  assert.equal(fs.readFileSync(path.join(live, 'Preferences'), 'utf8'), 'busy');
});

test('an unreadable old folder is a failed copy, never a thrown error', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const broken = {
    ...fs,
    readdirSync(dir, ...rest) {
      if (dir === oldDir)
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.readdirSync(dir, ...rest);
    },
  };
  assert.deepEqual(
    copyOldSettings({
      env: {},
      appDataDir: appData,
      userDataDir: newDir,
      fs: broken,
    }),
    { action: 'failed', reason: 'EACCES', item: null, from: oldDir },
  );
  assert.equal(fs.existsSync(newDir), false);
});

test('main.js copies before the single-instance lock and logs the result', () => {
  const source = fs.readFileSync(path.join(DESK, 'src/main.js'), 'utf8');
  const copy = source.indexOf('const settingsCopy = copyOldSettings({');
  const lock = source.indexOf('app.requestSingleInstanceLock(');
  const override = source.indexOf("app.setPath('userData', userDataOverride);");
  assert.ok(copy > 0 && lock > copy, 'the copy must come before the lock');
  assert.ok(
    override > 0 && override < copy,
    'and after the test folder is set',
  );
  assert.match(
    source,
    /const settingsCopyLine = describeSettingsCopy\(settingsCopy\);\s*if \(settingsCopyLine\) log\(settingsCopyLine\);/,
  );
  const ready = source.slice(source.indexOf('// 3. On `ready`.'));
  assert.ok(
    ready.indexOf('desktopLog = createRotatingLog') <
      ready.indexOf('describeSettingsCopy(settingsCopy)'),
    'the line is written once the log is open',
  );
});

// --- round 1 of the lane's review -----------------------------------------

test('a settings folder that is not the default one is never filled from the old one', () => {
  assert.deepEqual(
    planSettingsCopy({
      testSettingsFolder: false,
      defaultFolder: false,
      newFolderExists: never('newFolderExists'),
      oldFolderExists: never('oldFolderExists'),
      oldEntries: never('oldEntries'),
      oldLockTarget: never('oldLockTarget'),
      isAlive: never('isAlive'),
    }),
    { action: 'skip', reason: 'not-default-folder' },
  );
  assert.equal(
    describeSettingsCopy({ action: 'skip', reason: 'not-default-folder' }),
    null,
  );
});

test('a listed item that is a link is left out and named', () => {
  const links = new Set(['Local Storage']);
  assert.deepEqual(
    planSettingsCopy(
      facts({
        oldEntries: () => ['Local Storage', 'Preferences', 'IndexedDB'],
        isLink: (name) => links.has(name),
      }),
    ),
    {
      action: 'copy',
      items: ['IndexedDB', 'Preferences'],
      links: ['Local Storage'],
    },
  );
  // Only links: nothing to copy, and the line names them.
  const only = planSettingsCopy(
    facts({
      oldEntries: () => ['Local Storage'],
      isLink: () => true,
    }),
  );
  assert.deepEqual(only, {
    action: 'skip',
    reason: 'nothing-to-copy',
    links: ['Local Storage'],
  });
  assert.equal(
    describeSettingsCopy(only),
    'settings-copy skipped reason=nothing-to-copy; links left out: Local Storage',
  );
  assert.equal(
    describeSettingsCopy({
      action: 'copied',
      items: ['Preferences'],
      from: '/old',
      ms: 3,
      links: ['Local Storage', 'IndexedDB'],
    }),
    'settings-copy copied Preferences from /old ms=3; links left out: Local Storage, IndexedDB',
  );
});

test('no copy: a settings folder elsewhere (--user-data-dir), or inside the old one', (t) => {
  const { root, appData, oldDir } = makeAppData(t);
  makeOldFolder(oldDir);
  const before = snapshot(oldDir);
  const elsewhere = path.join(root, 'somewhere', 'profile');
  fs.mkdirSync(elsewhere, { recursive: true });
  assert.deepEqual(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: elsewhere }),
    { action: 'skip', reason: 'not-default-folder' },
  );
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  const inside = path.join(oldDir, 'Mixantir');
  assert.deepEqual(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: inside }),
    { action: 'skip', reason: 'not-default-folder' },
  );
  assert.equal(fs.existsSync(inside), false);
  // The old folder itself as the settings folder.
  assert.equal(
    copyOldSettings({ env: {}, appDataDir: appData, userDataDir: oldDir })
      .reason,
    'not-default-folder',
  );
  assert.deepEqual(snapshot(oldDir), before);
});

test('copy: a listed item that is a link is not copied (the new app would write through it)', (t) => {
  const { root, appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  // Local Storage is a link to a folder elsewhere.
  fs.rmSync(path.join(oldDir, 'Local Storage'), { recursive: true });
  write(path.join(root, 'LS-real/leveldb/CURRENT'), 'elsewhere');
  fs.symlinkSync(
    path.join(root, 'LS-real'),
    path.join(oldDir, 'Local Storage'),
  );
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.deepEqual(result.links, ['Local Storage']);
  assert.equal(result.items.includes('Local Storage'), false);
  assert.equal(fs.existsSync(path.join(newDir, 'Local Storage')), false);
  assert.equal(
    fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8'),
    '{"zoom":1}',
  );
  assert.match(
    describeSettingsCopy(result),
    /; links left out: Local Storage$/,
  );
  assert.equal(
    fs.readFileSync(path.join(root, 'LS-real/leveldb/CURRENT'), 'utf8'),
    'elsewhere',
  );
});

test('copy: a new folder that holds only Finder’s .DS_Store counts as empty', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  write(path.join(newDir, '.DS_Store'), 'finder');
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.equal(fs.existsSync(path.join(newDir, '.DS_Store')), false);
  assert.equal(
    fs.readFileSync(path.join(newDir, 'window-state.json'), 'utf8'),
    '{"version":1,"width":1300}\n',
  );
  assert.deepEqual(hiddenLeftovers(appData), []);
  // Anything else beside it is content: left alone.
  const second = makeAppData(t);
  makeOldFolder(second.oldDir);
  write(path.join(second.newDir, '.DS_Store'), 'finder');
  write(path.join(second.newDir, 'Preferences'), 'mine');
  assert.deepEqual(
    copyOldSettings({
      env: {},
      appDataDir: second.appData,
      userDataDir: second.newDir,
    }),
    { action: 'skip', reason: 'new-folder-exists' },
  );
});

// The security review (round 2) and DELTAS (04:49): a link deeper inside a
// copied item is left out too; the new app must never write through it.
test('copy: links deeper inside a copied item are left out', (t) => {
  const { root, appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  write(path.join(root, 'outside/target.log'), 'outside');
  fs.symlinkSync(
    path.join(root, 'outside'),
    path.join(oldDir, 'IndexedDB/link-out'),
  );
  fs.symlinkSync(
    path.join(root, 'outside/target.log'),
    path.join(oldDir, 'Local Storage/leveldb/file-link'),
  );
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.equal(fs.existsSync(path.join(newDir, 'IndexedDB/link-out')), false);
  assert.equal(
    fs.existsSync(path.join(newDir, 'Local Storage/leveldb/file-link')),
    false,
  );
  // Everything else in those items arrived.
  assert.equal(
    fs.readFileSync(
      path.join(newDir, 'IndexedDB/http_localhost_4173.indexeddb.leveldb/LOG'),
      'utf8',
    ),
    'idb',
  );
  assert.equal(
    fs.readFileSync(path.join(newDir, 'Local Storage/leveldb/CURRENT'), 'utf8'),
    'MANIFEST-000001\n',
  );
  assert.equal(
    fs.readFileSync(path.join(root, 'outside/target.log'), 'utf8'),
    'outside',
  );
});

// SPEC 13.3 point 21 (security): the temporary folder that becomes the
// settings folder is made private (0700), as Chromium makes its own.
test('copy: the new settings folder is private to its owner (0700)', (t) => {
  const { appData, oldDir, newDir } = makeAppData(t);
  makeOldFolder(oldDir);
  // Electron has already made the new folder, empty, with its usual mode.
  fs.mkdirSync(newDir, { mode: 0o755 });
  fs.chmodSync(newDir, 0o755);
  const result = copyOldSettings({
    env: {},
    appDataDir: appData,
    userDataDir: newDir,
  });
  assert.equal(result.action, 'copied');
  assert.equal(fs.statSync(newDir).mode & 0o777, 0o700);
  const source = fs.readFileSync(
    path.join(DESK, 'src/shell/settingsCopy.js'),
    'utf8',
  );
  assert.match(
    source,
    /fs\.mkdirSync\(temp, \{ recursive: true, mode: 0o700 \}\);/,
  );
});
