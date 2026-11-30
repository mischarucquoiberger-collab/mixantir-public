// Source-level guards for src/main.js, which needs Electron and cannot be
// loaded by node --test. Each test pins one review fix of T12.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(DESK, 'src/main.js'), 'utf8');

const block = (startMarker, endMarker) => {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing ${endMarker} after ${startMarker}`);
  return source.slice(start, end);
};

test('the forced-quit timer is never cleared before app.exit (D10, S32)', () => {
  const quit = block("app.on('will-quit'", '// 3. On `ready`.');
  assert.match(quit, /setTimeout\(\(\) => \{\s*log\('quit forced'\);/);
  assert.doesNotMatch(quit, /clearTimeout/);
  assert.match(quit, /app\.exit\(0\)/);
});

test('no page can hold back closing or quitting (will-prevent-unload)', () => {
  const adopt = block('const adoptAppWindow', 'const openMainWindow');
  assert.match(
    adopt,
    /contents\.on\(\s*'will-prevent-unload',\s*\(event\)\s*=>\s*event\.preventDefault\(\)/,
  );
});

test('every restart() call handles a rejection', () => {
  const calls = [...source.matchAll(/(?<![\w.])restart\((\{[^)]*\})?\)/g)];
  assert.ok(calls.length >= 3, `found ${calls.length} restart() calls`);
  for (const match of calls) {
    const after = source.slice(
      match.index + match[0].length,
      match.index + match[0].length + 12,
    );
    assert.match(after, /^\s*\.catch\(/, `unhandled: ${match[0]}`);
  }
});

test('a chosen folder is kept for Try Again until a start succeeds', () => {
  assert.match(source, /chosenFolder: null/);
  const restart = block('const restart = async', 'const launcherAction');
  assert.match(restart, /if \(folder\) state\.chosenFolder = folder;/);
  const start = block('const startSequence = async', 'const restart = async');
  assert.match(start, /const chosen = folder \?\? state\.chosenFolder;/);
  assert.doesNotMatch(start, /if \(folder\)/);
  assert.match(
    start,
    /if \(\s*writeText\([\s\S]*?\)\s*\)\s*\{?\s*state\.chosenFolder = null;?/,
  );
});

test('a reopen with setup=1 schedules the strip for the new window (F23)', () => {
  const start = block('const startSequence = async', 'const restart = async');
  assert.match(
    start,
    /const target = reopenTarget\(reopenFrom, outcome\.origin, outcome\.url\);/,
  );
  assert.match(start, /const mainWindow = openMainWindow\(target\.url\);/);
  assert.match(
    start,
    /if \(target\.stripSetup\)\s*setupStripper\.stripSetupLater\(mainWindow, outcome\.origin\);/,
  );
  const open = block('const openMainWindow', 'const startSequence = async');
  assert.match(open, /return win;/);
  // One stripper for the session, shared with Mixantir → Settings….
  const menu = block('const menuActions = createMenuActions({', '});');
  assert.match(menu, /setupStripper,/);
});

// T16: Help → Show Server Log and Help → Copy Diagnostics.

const menuSource = fs.readFileSync(
  path.join(DESK, 'src/shell/menu.js'),
  'utf8',
);
const windowsSource = fs.readFileSync(
  path.join(DESK, 'src/shell/windows.js'),
  'utf8',
);

test('T16: the menu is built with the two extra Help items', () => {
  assert.match(menuSource, /extras: true,/);
  assert.doesNotMatch(menuSource, /extras: false/);
  assert.match(menuSource, /'show-server-log'\(/);
  assert.match(menuSource, /'copy-diagnostics'\(/);
});

test('T16: Copy Diagnostics passes every line through both masks (D27)', () => {
  // The exact-value mask is loaded by its real path, like secretNames.mjs.
  assert.match(
    source,
    /unpacked\(\s*path\.join\(appPath, 'src\/server\/outputMask\.mjs'\),?\s*\)/,
  );
  assert.match(
    source,
    /diagnosticsRedact = \(line\) =>\s*redact\(maskValues\(String\(line\), collectSecretValues\(process\.env\)\)\);/,
  );
  // Until both masks are loaded nothing is copied: copyDiagnostics gets
  // null and says the item is unavailable (diagnostics.test.js).
  assert.match(source, /let diagnosticsRedact = null;/);
  const copy = block('const copyDiagnosticsNow', 'const serverLogState');
  assert.doesNotMatch(copy, /if \(!diagnosticsRedact\) return;/);
  assert.match(copy, /redact: diagnosticsRedact,/);
  assert.match(copy, /e2e: E2E,/);
  assert.match(copy, /writeText\(userFile\('diagnostics\.txt'\), text\)/);
  assert.match(copy, /clipboard\.writeText\(text\)/);
});

test('T16: the server log window shows the cleaned tail and follows it', () => {
  assert.match(source, /const SERVER_LOG_LINES = 200;/);
  const view = block('const serverLogState', 'const showServerLog');
  assert.match(view, /view: 'log',/);
  assert.match(view, /state\.supervisor\?\.tail\(SERVER_LOG_LINES\)/);
  const show = block('const showServerLog', '// Menu and About panel.');
  // One window at most: the item brings an open one forward.
  assert.match(
    show,
    /if \(serverLogWindow && !serverLogWindow\.isDestroyed\(\)\)/,
  );
  assert.match(show, /serverLogWindow\.focus\(\)/);
  // Only for a server the app owns (T10).
  assert.match(show, /state\.result\?\.mode !== 'owned'/);
  // It goes when its parent goes (a destroyed parent only detaches it).
  assert.match(show, /parent\.once\('closed', closeWithParent\)/);
  // New lines reach it as they arrive.
  const supervisor = block('const makeSupervisor', 'const startupOptions');
  assert.match(supervisor, /refreshServerLog\(\);/);
  assert.match(windowsSource, /export function createServerLogWindow/);
  assert.match(windowsSource, /width: 760,\s*height: 520,/);
  assert.match(windowsSource, /\{ parent \}/);
});

// T16 review fixes.

test('T16 review: a mask that did not load is logged once the log is open', () => {
  const ready = block('// 3. On `ready`.', 'const grants =');
  assert.match(ready, /diagnosticsRedact = null;/);
  assert.match(
    ready,
    /if \(!diagnosticsRedact\)\s*log\('note diagnostics-unavailable reason=mask-not-loaded'\);/,
  );
  // The log opens after the masks are loaded: the note comes after it.
  assert.ok(
    ready.indexOf('desktopLog = createRotatingLog') <
      ready.indexOf(
        "log('note diagnostics-unavailable reason=mask-not-loaded')",
      ),
  );
});

test('T16 review: the Copy Diagnostics box sits on the window it was chosen from', () => {
  const copy = block('const copyDiagnosticsNow', 'const serverLogState');
  assert.match(
    copy,
    /win && win === serverLogWindow && !win\.isDestroyed\(\)\s*\?\s*win\s*:\s*targetWindow\(win\)/,
  );
  // The menu hands over the window the item was used from.
  assert.match(
    source,
    /copyDiagnostics: \(win\) => copyDiagnosticsNow\(win\),/,
  );
});

test('T16 review: the log window gets cut lines and only while it holds its page', () => {
  const view = block('const serverLogState', 'const showServerLog');
  assert.match(
    view,
    /logTail: clipLinesForView\(state\.supervisor\?\.tail\(SERVER_LOG_LINES\) \?\? \[\]\)/,
  );
  assert.match(
    view,
    /if \(!isLauncherPageUrl\(win\.webContents\.getURL\(\)\)\) return;/,
  );
  const show = block('const showServerLog', '// Menu and About panel.');
  assert.match(
    show,
    /isOwnPage: \(\) => isLauncherPageUrl\(win\.webContents\.getURL\(\)\),/,
  );
  const ipcSource = fs.readFileSync(
    path.join(DESK, 'src/shell/ipc.js'),
    'utf8',
  );
  const wire = ipcSource.slice(
    ipcSource.indexOf('export function wireLauncherIpc'),
  );
  assert.equal(
    (wire.match(/if \(ctx\.isOwnPage && !ctx\.isOwnPage\(\)\) return;/g) ?? [])
      .length,
    2,
    'both state sends of wireLauncherIpc check the page',
  );
  const create = windowsSource.slice(
    windowsSource.indexOf('export function createServerLogWindow'),
    windowsSource.indexOf('export function fromMainFrame'),
  );
  assert.match(
    create,
    /webContents\.on\('will-navigate', \(event\) => event\.preventDefault\(\)\)/,
  );
  assert.match(
    create,
    /webContents\.on\('will-redirect', \(event\) => event\.preventDefault\(\)\)/,
  );
  assert.match(
    create,
    /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/,
  );
});

test('T16 review: a restart or failure screen brings the log window back', () => {
  const close = block('const closeAppWindows', 'let htmlFullScreen');
  assert.match(
    close,
    /if \(serverLogWindow && !serverLogWindow\.isDestroyed\(\)\)\s*reopenServerLog = true;/,
  );
  const open = block('const openMainWindow', '// Liveness polling');
  const shown = open.slice(open.indexOf("win.once('ready-to-show'"));
  assert.match(
    shown,
    /if \(reopenServerLog\) \{\s*reopenServerLog = false;\s*if \(state\.result\?\.mode === 'owned'\) showServerLog\(\);\s*\}/,
  );
});

// Test runs happen while the Mac may be in use (the night rule of the
// rename job): in E2E mode no window takes the keyboard focus or brings the
// app to the front.

test('a test run (E2E) shows every window inactive and focuses none', () => {
  assert.doesNotMatch(
    source,
    /\.show\(\)/,
    'main.js shows windows only through showWindow',
  );
  const shows = [...source.matchAll(/showWindow\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(shows.length >= 4, `found ${shows.length} showWindow calls`);
  for (const args of shows) assert.match(args, /, E2E$/, `showWindow(${args})`);
  const focuses = [...source.matchAll(/[\w.]+\.focus\(\)/g)];
  assert.ok(focuses.length >= 3);
  for (const match of focuses) {
    const before = source.slice(Math.max(0, match.index - 12), match.index);
    assert.match(before, /if \(!E2E\) $/, `unguarded ${match[0]}`);
  }
  assert.match(source, /createLauncherWindow\(\{ appPath, quiet: E2E \}\)/);
  // Windows the page opens (window.open) are made hidden, then shown inactive.
  assert.match(source, /\.\.\.\(E2E \? \{ show: false \} : \{\}\),/);
  assert.match(
    source,
    /onAppWindowCreated: \(win\) => \{\s*if \(E2E\) showWindow\(win, E2E\);/,
  );
  assert.match(
    source,
    /createServerLogWindow\(\{ appPath, parent, quiet: E2E \}\)/,
  );
  assert.match(
    windowsSource,
    /if \(quiet\) win\.showInactive\(\);\s*else win\.show\(\);/,
  );
  // The only other show() is the modal text sheet: macOS attaches it to its
  // window without bringing the app forward.
  const others = [...windowsSource.matchAll(/\b(\w+)\.show\(\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(others, ['win', 'sheet']);
});

// The opening (SPEC 6): the launch overlay is an added path beside today's
// start; with the switch off the shell runs exactly as before.

const introSource = fs.readFileSync(
  path.join(DESK, 'src/shell/intro.js'),
  'utf8',
);

/** Every .js/.cjs file under src/. */
function srcFiles(dir = path.join(DESK, 'src')) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...srcFiles(full));
    else if (/\.(c?js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('the opening: the switch, and today’s launcher when it is off', () => {
  assert.match(source, /const INTRO = isIntroEnabled\(process\.env\);/);
  const ready = source.slice(source.indexOf('// 3. On `ready`.'));
  assert.match(
    ready,
    /if \(INTRO\) prepareIntroWindow\(\);\s*else showLauncher\(\);\s*await startSequence\(\);/,
  );
  // The launch window is made after the navigation guard is installed, so
  // its page and the overlay get every handler of session.js.
  assert.ok(
    ready.indexOf('installContentsHandlers(app') <
      ready.indexOf('prepareIntroWindow();'),
  );
  const start = block('const startSequence = async', 'const restart = async');
  assert.match(start, /if \(!state\.intro\?\.isActive\(\)\) showLauncher\(\);/);
});

test('the relaxed autoplay rule is written once: the overlay and the app windows use it', () => {
  const hits = [];
  for (const file of srcFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const count = text.split('no-user-gesture-required').length - 1;
    if (count > 0) hits.push([path.relative(DESK, file), count]);
  }
  assert.deepEqual(hits, [['src/shell/intro.js', 1]]);
  // The one place is the exported constant.
  assert.match(
    introSource,
    /export const AUTOPLAY_WITHOUT_GESTURE = 'no-user-gesture-required';/,
  );
  // The overlay and its song pages (SPEC 6).
  const prefs = introSource.slice(
    introSource.indexOf('export function introWebPreferences'),
    introSource.indexOf('export function introPagePath'),
  );
  assert.match(prefs, /autoplayPolicy: AUTOPLAY_WITHOUT_GESTURE,/);
  assert.match(prefs, /\.\.\.hardenedWebPreferences\(/);
  // The app windows (SPEC 24.3 decision 6: Jarvis greets by voice).
  assert.match(
    windowsSource,
    /import \{ AUTOPLAY_WITHOUT_GESTURE \} from '\.\/intro\.js';/,
  );
  const app = windowsSource.slice(
    windowsSource.indexOf('export function appWebPreferences'),
    windowsSource.indexOf('export function createAppWindow'),
  );
  assert.match(app, /\.\.\.hardenedWebPreferences\(/);
  assert.match(app, /autoplayPolicy: AUTOPLAY_WITHOUT_GESTURE,/);
  assert.match(
    windowsSource,
    /webPreferences: appWebPreferences\(appPath, shell\),/,
  );
  // The hardened set keeps Chrome's rule, and the three small windows (the
  // launcher, the server log window, the text sheet) use it as it is.
  const hardened = windowsSource.slice(
    windowsSource.indexOf('export function hardenedWebPreferences'),
    windowsSource.indexOf('export function appWebPreferences'),
  );
  assert.match(
    hardened,
    /autoplayPolicy: 'document-user-activation-required',/,
  );
  const strict = [
    ...windowsSource.matchAll(
      /webPreferences: hardenedWebPreferences\(\s*path\.join\(appPath, '(src\/preload\/\w+\.cjs)'\),?\s*\)/g,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(strict, [
    'src/preload/launcherPreload.cjs',
    'src/preload/launcherPreload.cjs',
    'src/preload/promptPreload.cjs',
  ]);
  assert.equal(windowsSource.split('autoplayPolicy:').length - 1, 2);
});

test('the autoplay rule of each kind of window, from windows.js itself', async () => {
  // windows.js imports Electron, which node --test cannot load: its source
  // runs with a stand-in BrowserWindow and its imports made absolute.
  const shellDir = path.join(DESK, 'src/shell');
  const url = (file) => pathToFileURL(path.join(shellDir, file)).href;
  const text = windowsSource
    .replace(
      "import { BrowserWindow } from 'electron';",
      'const BrowserWindow = class {};',
    )
    .replace(
      "'../core/introMessages.js'",
      `'${url('../core/introMessages.js')}'`,
    )
    .replace("'./intro.js'", `'${url('intro.js')}'`);
  assert.doesNotMatch(text, /from 'electron'|from '\.\.?\//);
  const windows = await import(
    `data:text/javascript,${encodeURIComponent(text)}`
  );
  const intro = await import(url('intro.js'));
  const APP = '/Applications/Mixantir.app/Contents/Resources/app.asar';
  const appPreload = path.join(APP, 'src/preload/appPreload.cjs');

  const strict = windows.hardenedWebPreferences('/x/preload.cjs');
  assert.equal(strict.autoplayPolicy, 'document-user-activation-required');
  assert.equal(strict.sandbox, true);
  assert.equal(strict.contextIsolation, true);
  assert.equal(strict.nodeIntegration, false);

  // An app window: the hardened set, its preload, and only autoplay relaxed.
  const app = windows.appWebPreferences(APP);
  const base = windows.hardenedWebPreferences(appPreload);
  const differing = Object.keys({ ...app, ...base }).filter(
    (key) => app[key] !== base[key],
  );
  assert.deepEqual(differing, ['autoplayPolicy']);
  assert.equal(app.autoplayPolicy, 'no-user-gesture-required');
  assert.equal(app.autoplayPolicy, intro.AUTOPLAY_WITHOUT_GESTURE);
  // With the opening's shell value: the same, plus the preload's argument.
  for (const shell of ['overlay', 'page', 'off']) {
    const withShell = windows.appWebPreferences(APP, shell);
    const { additionalArguments, ...rest } = withShell;
    assert.deepEqual(rest, app);
    assert.equal(additionalArguments.length, 1);
  }
  // The overlay: relaxed too, from the same constant.
  const overlay = intro.introWebPreferences(
    windows.hardenedWebPreferences,
    APP,
  );
  assert.equal(overlay.autoplayPolicy, intro.AUTOPLAY_WITHOUT_GESTURE);
  // A new object each time: relaxing one window never relaxes another.
  app.autoplayPolicy = 'changed';
  assert.equal(
    windows.hardenedWebPreferences(appPreload).autoplayPolicy,
    'document-user-activation-required',
  );
  assert.equal(
    windows.appWebPreferences(APP).autoplayPolicy,
    'no-user-gesture-required',
  );
});

test('the opening: a failure discards the held launch window after the launcher is shown', () => {
  const failure = block('const showFailure', '// The start sequence');
  const shown = failure.indexOf('showLauncher();');
  const ends = failure.indexOf('state.intro.serverFailed(failure.kind)');
  const discard = failure.indexOf('discardHeldWindow();');
  assert.ok(shown > 0 && ends > shown && discard > ends, 'order');
  const discardBody = block(
    'const discardHeldWindow',
    'const prepareIntroWindow',
  );
  assert.match(discardBody, /state\.heldWindow = null;/);
  assert.match(discardBody, /win\.destroy\(\);/);
});

test('the opening: closing the window closes the overlay’s contents', () => {
  assert.match(
    introSource,
    /onClosed = \(\) => \{\s*feed\(\{ type: 'window-closed' \}\);/,
  );
  assert.match(introSource, /win\.on\('closed', onClosed\);/);
  assert.match(
    introSource,
    /case 'close-overlay':\s*if \(overlayAlive\(\)\) overlay\.close\(\);/,
  );
  // And main.js forgets the controller with its window.
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  assert.match(prepare, /if \(state\.intro === intro\) state\.intro = null;/);
});

test('the opening: the first-paint limit is armed at the real load', () => {
  const begin = block('const beginLoad', 'const discardHeldWindow');
  const armed = begin.indexOf('FIRST_PAINT_LIMIT_MS');
  const load = begin.indexOf('win.loadURL(url)');
  assert.ok(armed > 0 && load > armed, 'armed before the load, in beginLoad');
  assert.match(
    begin,
    /win\.webContents\.once\('did-finish-load', markPainted\);/,
  );
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  assert.doesNotMatch(prepare, /FIRST_PAINT_LIMIT_MS/);
  assert.match(prepare, /loadPage: \(url\) => beginLoad\(win, url\),/);
  assert.match(prepare, /onPageStage: \(\) => markIntroPagePainted\?\.\(\),/);
  // The held window is handed over by openMainWindow, which keeps today's
  // path for every later window (no overlay: shell 'page').
  const open = block('const openMainWindow', 'const startSequence = async');
  assert.ok(
    open.indexOf('state.intro.serverReady(url);') <
      open.indexOf('createAppWindow('),
  );
  assert.match(open, /return held;/);
  assert.match(open, /shell: INTRO \? 'page' : null,/);
  assert.match(
    source,
    /webPreferences: appWebPreferences\(appPath, INTRO \? 'page' : null\),/,
  );
  // The launch window: black, the argument 'overlay'.
  assert.match(
    prepare,
    /createAppWindow\(\{\s*appPath,\s*bounds,\s*backgroundColor: INTRO_BACKGROUND,\s*shell: 'overlay',\s*\}\)/,
  );
  // One argument gives exactly today's preferences.
  assert.match(
    windowsSource,
    /if \(shell === null \|\| shell === undefined\) return preferences;/,
  );
});

test('the opening: the folder hint comes up above the video', () => {
  const options = block('const startupOptions', 'const startSequence = async');
  assert.match(
    options,
    /setHint: \(text\) => \{\s*setLauncher\(\{ hint: text \}\);[\s\S]*?if \(state\.intro\?\.isActive\(\)\) \{\s*if \(text\) showLauncher\(\);/,
  );
  // The folder step's answer lets the video play (SPEC 11 point 15).
  const supervisor = block('const makeSupervisor', 'const startupOptions');
  assert.match(
    supervisor,
    /message\?\.phase === 'project-open'[\s\S]*?state\.intro\?\.releaseHold\('folder'\)/,
  );
});

test('no new name begins with a marker the guards above cut at', () => {
  const markers = [
    'const adoptAppWindow',
    'const openMainWindow',
    'const startSequence = async',
    'const restart = async',
    'const launcherAction',
    'const closeAppWindows',
    'let htmlFullScreen',
    'const copyDiagnosticsNow',
    'const serverLogState',
    'const showServerLog',
    'const makeSupervisor',
    'const startupOptions',
    'const menuActions = createMenuActions({',
    "app.on('will-quit'",
    '// 3. On `ready`.',
    '// Liveness polling',
    '// Menu and About panel.',
    'const grants =',
    'const showFailure',
    '// The start sequence',
    'const beginLoad',
    'const discardHeldWindow',
    'const prepareIntroWindow',
    '// Failure screen.',
  ];
  for (const marker of markers)
    assert.equal(source.split(marker).length - 1, 1, marker);
  // The opening's menu actions sit outside the pinned createMenuActions call.
  const menu = block('const menuActions = createMenuActions({', '});');
  assert.doesNotMatch(menu, /opening-|skip-opening/);
  assert.match(source, /Object\.assign\(menuActions, \{\s*'opening-video'\(\)/);
});

test('the opening: a test run logs the menu’s opening items, a normal launch does not', () => {
  const menu = block('const rebuildMenu = () => {', 'const setAbout = () => {');
  assert.match(
    menu,
    /const menu = installApplicationMenu\(\{[\s\S]*?\}\);\s*\/\/[^\n]*\n[^\n]*\n\s*if \(E2E && INTRO\) \{\s*const line = describeIntroMenu\(menu\);/,
  );
  // installApplicationMenu hands back the menu it installed.
  assert.match(
    menuSource,
    /const menu = Menu\.buildFromTemplate\(template\);\s*Menu\.setApplicationMenu\(menu\);\s*return menu;/,
  );
});

test('the opening: its settings are read before the first menu is built', () => {
  const ready = source.slice(source.indexOf('const grants ='));
  const load = ready.indexOf('if (INTRO) loadIntroPrefs();');
  const menu = ready.indexOf('rebuildMenu();');
  assert.ok(load > 0 && load < menu, 'loadIntroPrefs before rebuildMenu');
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  assert.match(prepare, /const prefs = state\.introPrefs;/);
  assert.doesNotMatch(prepare, /parseIntroPrefs/);
});

test('the opening: a test run shows the launch window a moment later, a normal launch at once', () => {
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  // The delay is the driver's (src/shell/intro.js, presentDelayMs: it also
  // keeps a window hidden that the opening decided to keep hidden).
  assert.match(prepare, /presentDelayMs: E2E \? E2E_PRESENT_DELAY_MS : 0,/);
  assert.doesNotMatch(prepare, /setTimeout\(show/);
  assert.match(source, /const E2E_PRESENT_DELAY_MS = 200;/);
  // Still shown inactive, never focused, in a test run.
  assert.match(
    prepare,
    /if \(bounds\.maximized && !E2E\) win\.maximize\(\);\s*else win\.showInactive\(\);/,
  );
});

// Round 1 of the lane's review: the two launcher bugs lived in these
// callbacks. The decisions are in src/core/introState.js (unit-tested there,
// and in its property test); main.js only follows them.
test('the opening: the end closes the launcher only by the rule, the page closes a stand-in', () => {
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  assert.match(
    prepare,
    /onEnd: \(ended\) => \{\s*if \(endClosesLauncher\(ended, state\.phase\)\) closeLauncher\(\);\s*rebuildMenu\(\);\s*\}/,
  );
  assert.match(
    prepare,
    /launcherDone: \(\) => \{\s*if \(!quitting && state\.phase === 'running'\) closeLauncher\(\);\s*\}/,
  );
  // Restart Server shows the launcher before it closes the windows: the
  // end that follows (window-closed) must leave that launcher.
  const restart = block('const restart = async', 'const launcherAction');
  assert.ok(
    restart.indexOf('showLauncher();') < restart.indexOf('closeAppWindows();'),
  );
});

test('the opening: a second start never shows the launch window the opening keeps unseen', () => {
  const second = source.slice(source.indexOf("app.on('second-instance'"));
  const handler = second.slice(0, second.indexOf("app.on('window-all-closed'"));
  assert.match(
    handler,
    /win === state\.mainWindow &&\s*state\.intro &&\s*!state\.intro\.isWindowShown\(\)\s*\)\s*win = null;/,
  );
  assert.ok(handler.indexOf('win = null;') < handler.indexOf('showWindow(win'));
});

// ---------------------------------------------------------------------------
// SPEC 13.3: the merge judges' findings that live in main.js.

// Point 16: the app is dark everywhere, so its window frames, menus and
// sheets ask macOS for the dark appearance, before the first window.
test('the app asks for the dark appearance before its first window (SPEC 13.3 point 16)', () => {
  assert.match(source, /import \{[^}]*\bnativeTheme\b[^}]*\} from 'electron';/);
  const ready = source.slice(source.indexOf('// 3. On `ready`.'));
  const theme = ready.indexOf("nativeTheme.themeSource = 'dark';");
  assert.ok(theme > 0, 'nativeTheme.themeSource is set at ready');
  for (const first of [
    'prepareIntroWindow();',
    'showLauncher();',
    'rebuildMenu();',
    'await startSequence();',
  ])
    assert.ok(theme < ready.indexOf(first), `before ${first}`);
  // Once, and for the whole app (not only while the opening is on).
  assert.equal(source.split('nativeTheme.themeSource').length - 1, 1);
  assert.doesNotMatch(
    ready.slice(Math.max(0, theme - 40), theme),
    /INTRO/,
    'not tied to the opening',
  );
});

// Point 17: the first start writes intro-settings.json with every switch;
// SPEC 15 point 10: only when the file is really missing (the decision is
// introSettingsAtStart's, unit-tested in introPrefs.test.js).
test('the opening: the first start writes its settings file with every switch', () => {
  const load = block('const loadIntroPrefs', 'const prepareIntroWindow');
  assert.match(
    load,
    /const start = introSettingsAtStart\(\s*readSettingsFile\(userFile\(INTRO_SETTINGS_FILE\)\),?\s*\);/,
  );
  assert.match(load, /state\.introPrefs = start\.prefs;/);
  assert.match(load, /state\.introPrefsWritable = start\.writable;/);
  assert.match(
    load,
    /if \(start\.write !== null\) \{\s*if \(writeText\(userFile\(INTRO_SETTINGS_FILE\), start\.write\)\)\s*log\('intro-settings created'\);/,
  );
  assert.match(source, /\bintroSettingsAtStart,\n/);
});

// SPEC 15 point 10 (the breaker): a settings file that cannot be read is
// never written over. The reader tells a file that is really missing from
// one that is there (a link to nothing reads as ENOENT too: lstat sees it),
// and the menu's clicks do not write over a file the start could not read.
test('the opening: a settings file that cannot be read is never written over', () => {
  const reader = block('const readSettingsFile', 'const writeText');
  assert.match(reader, /return \{ text: fs\.readFileSync\(file, 'utf8'\) \};/);
  assert.match(
    reader,
    /if \(code === 'ENOENT'\) \{\s*try \{\s*fs\.lstatSync\(file\);/,
  );
  assert.doesNotMatch(reader, /writeFileSync|log\(/);
  const load = block('const loadIntroPrefs', 'const prepareIntroWindow');
  assert.doesNotMatch(load, /readText\(/);
  assert.match(source, /introPrefsWritable: true,/);
  const save = block('const saveIntroPrefs', 'Object.assign(menuActions, {');
  const guard = save.indexOf('if (!state.introPrefsWritable)');
  assert.ok(guard > 0, 'the save checks introPrefsWritable');
  assert.ok(guard < save.indexOf('writeText('), 'before it writes');
  assert.match(
    save,
    /if \(!state\.introPrefsWritable\) \{\s*log\('intro-settings not-saved reason=unreadable-at-start'\);\s*return false;\s*\}/,
  );
});

// Point 18: while the overlay covers the window the View items that would
// act on it are disabled; the menu is built again once it stops covering.
test('the opening: the menu knows whether the overlay covers the window', () => {
  const menu = block('const rebuildMenu = () => {', 'const setAbout = () => {');
  assert.match(menu, /covering: Boolean\(state\.intro\?\.isActive\(\)\),/);
  assert.match(
    menu,
    /const view = describeViewMenu\(menu\);\s*if \(view && view !== lastViewMenuLine\) \{\s*lastViewMenuLine = view;\s*log\(view\);/,
  );
  const prepare = block('const prepareIntroWindow', '// Failure screen.');
  // The first build after the controller exists already disables them.
  assert.match(
    prepare,
    /state\.intro = intro;\s*(?:\/\/[^\n]*\n\s*)*rebuildMenu\(\);/,
  );
});

// Point 19: Open Link in Browser on a link of the app itself opens the
// short loading page, like Help → Open in Browser.
test('the context menu opens an own-origin link with intro=loading', () => {
  assert.match(
    source,
    /'open-link-in-browser': \(url\) =>\s*openExternal\(browserLinkFor\(url, appOrigin\(\)\)\),/,
  );
  assert.doesNotMatch(
    source,
    /'open-link-in-browser': \(url\) => openExternal\(url\)/,
  );
});

// Point 20b: Restart Server during the opening tells the opening first, so
// that its song fades (the overlay's abort) and its end says `restart`.
test('the opening: Restart Server tells the opening before the windows go', () => {
  const restart = block('const restart = async', 'const launcherAction');
  const launcher = restart.indexOf('showLauncher();');
  const told = restart.indexOf('state.intro?.restart();');
  const close = restart.indexOf('closeAppWindows();');
  assert.ok(launcher > 0 && told > launcher && close > told, 'order');
});
