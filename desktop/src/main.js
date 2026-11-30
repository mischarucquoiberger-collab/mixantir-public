// Electron entry (T12). It applies the test switches, takes the single
// instance lock and wires the modules of src/core and src/shell together:
// every decision is made there. The main process never reads the project
// folder (D4): the server child does, and reports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  screen,
  session,
  shell,
  WebContentsView,
} from 'electron';

import {
  parseUserConfig,
  resolveRuntime,
  resolveSettings,
  serializeUserConfig,
} from './core/config.js';
import { copyDiagnostics } from './core/diagnostics.js';
import { describeFailure } from './core/failure.js';
import {
  DEFAULT_INTRO_PREFS,
  INTRO_SETTINGS_FILE,
  introFinaleFor,
  introSettingsAtStart,
  introSongFor,
  introModeFor,
  isIntroEnabled,
  serializeIntroPrefs,
} from './core/introPrefs.js';
import { endClosesLauncher } from './core/introState.js';
import {
  clipLinesForView,
  createRedactor,
  createRotatingLog,
} from './core/logs.js';
import {
  EXTERNAL_ACTIONS,
  describeIntroMenu,
  describeMusicMenu,
  describeViewMenu,
  parseActionArgument,
} from './core/menuTemplate.js';
import {
  browserLinkFor,
  browserUrlFor,
  classifyNavigation,
  isExternalUrlAllowed,
  isLauncherPageUrl,
  reopenTarget,
} from './core/navigation.js';
import { isPortFree } from './core/ports.js';
import { probeServer } from './core/probe.js';
import { buildServerEnv } from './core/serverEnv.js';
import { seenFromWindows } from './core/songSession.js';
import { describeSettingsCopy } from './core/settingsCopy.js';
import { runStartup } from './core/startup.js';
import { createServerSupervisor } from './core/supervisor.js';
import { createUsbGrantStore } from './core/usbGrants.js';
import { desktopUserAgent } from './core/userAgent.js';
import {
  captureWindowState,
  parseWindowState,
  resolveWindowBounds,
  serializeWindowState,
} from './core/windowState.js';
import {
  createAppSong,
  createLaunchIntro,
  INTRO_BACKGROUND,
} from './shell/intro.js';
import { installPromptIpc, wireLauncherIpc } from './shell/ipc.js';
import { createSetupStripper } from './core/setupStrip.js';
import { createMenuActions, installApplicationMenu } from './shell/menu.js';
import {
  installContentsHandlers,
  installSessionHandlers,
} from './shell/session.js';
import { copyOldSettings } from './shell/settingsCopy.js';
import {
  appWebPreferences,
  BACKGROUND_COLOR,
  createAppWindow,
  createLauncherWindow,
  createServerLogWindow,
  hardenedWebPreferences,
  openTextSheet,
  showWindow,
} from './shell/windows.js';

const APP_NAME = 'Mixantir';
const COPYRIGHT =
  "Mixantir is based on God's Eye View, MIT licensed, Copyright (c) 2026 Bilawal Sidhu. Desktop wrapper built locally.";
const FILES_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';

const LOAD_RETRIES = 5;
const LOAD_RETRY_MS = 600;
// A test run shows the opening's window this much later (see present).
const E2E_PRESENT_DELAY_MS = 200;
const FIRST_PAINT_LIMIT_MS = 60_000;
const CRASH_WINDOW_MS = 60_000;
const CRASH_LIMIT = 3;
const CRASH_RELOAD_MS = 500;
const HANG_LIMIT_MS = 10_000;
const POLL_EVERY_MS = 5_000;
const POLL_TIMEOUT_MS = 4_000;
const POLL_FAILURES = 3;
const WINDOW_SAVE_MS = 500;
const QUIT_LIMIT_MS = 8_000;
const MAX_PAGE_LINES = 200;
const PAGE_LINE_LENGTH = 300;
const LAUNCHER_TAIL = 12;
const SERVER_LOG_LINES = 200;

// ---------------------------------------------------------------------------
// 1. Before `ready`: test switches, sandbox, single instance.

const E2E = process.env.GEV_DESKTOP_E2E === '1';
// The opening (SPEC 6): on, except in a test run unless GEV_DESKTOP_INTRO=1
// asks for it, and except with GEV_DESKTOP_INTRO=0. Off, the shell runs
// exactly as before it existed.
const INTRO = isIntroEnabled(process.env);
const userDataOverride = process.env.GEV_DESKTOP_USER_DATA;
if (typeof userDataOverride === 'string' && path.isAbsolute(userDataOverride)) {
  app.setPath('userData', userDataOverride);
  app.setAppLogsPath(path.join(userDataOverride, 'logs'));
} else {
  // ~/Library/Logs/<productName> (D21).
  app.setAppLogsPath();
}
// The settings folder follows the product name: after the rename, the old
// app's settings are copied into the new folder once, before the lock below
// creates it (src/core/settingsCopy.js; logged once the log is open).
const settingsCopy = copyOldSettings({
  env: process.env,
  appDataDir: app.getPath('appData'),
  userDataDir: app.getPath('userData'),
});
app.enableSandbox();

const requested = parseActionArgument(process.argv);
if (!app.requestSingleInstanceLock({ action: requested })) {
  app.quit();
} else {
  main();
}

function main() {
  // 2. The user agent (D16).
  app.userAgentFallback = desktopUserAgent(
    app.userAgentFallback,
    app.getVersion(),
    app.getName(),
  );

  const appPath = app.getAppPath();
  /** S19: a no-op when the app is not packaged. */
  const unpacked = (p) => p.replace('/app.asar/', '/app.asar.unpacked/');
  const userDataDir = () => app.getPath('userData');
  const userFile = (name) => path.join(userDataDir(), name);

  // Until the logs are open, nothing is written anywhere.
  let redact = (text) => String(text);
  // Copy Diagnostics (T16): the exact-value mask, then the name mask (D27).
  // Null until both are loaded; nothing is copied before that.
  let diagnosticsRedact = null;
  let desktopLog = null;
  let serverLog = null;
  const log = (text) => {
    if (!desktopLog) return;
    let line;
    try {
      line = redact(String(text));
    } catch {
      line = '[desktop] one line withheld (mask error)';
    }
    desktopLog.write(line.replace(/\r?\n/g, ' '));
  };

  /** Everything the shell knows about the current run. */
  const state = {
    phase: 'starting', // 'starting' | 'running' | 'failed'
    busy: false, // a start sequence is in progress
    generation: 0,
    settings: null,
    runtime: null, // { kind, version, reason? } actually in use
    lastFailure: null, // { kind, at } of the last failure screen (T16)
    supervisor: null,
    result: null, // runStartup's success
    fallbackPort: null,
    mainWindow: null,
    appWindows: new Set(),
    launcher: null,
    launcherState: {
      view: 'starting',
      status: '',
      hint: null,
      notice: null,
      startedAt: Date.now(),
      logTail: [],
      failure: null,
      app: { name: APP_NAME, version: app.getVersion() },
    },
    lastAppUrl: null,
    windowState: null,
    crashes: [],
    pageLines: 0,
    promptOpen: new Set(),
    // A folder picked with Choose Folder… that has not started yet: Try
    // Again uses it until a start with it succeeds (config.json written).
    chosenFolder: null,
    // The opening (SPEC 6): its settings (intro-settings.json), the launch
    // overlay's controller, and the launch window while it waits for the
    // server.
    introPrefs: { ...DEFAULT_INTRO_PREFS },
    // False when the start could not read intro-settings.json although it
    // is there: the file is then never written over (SPEC 15 point 10).
    introPrefsWritable: true,
    intro: null,
    heldWindow: null,
    // The song after the opening (SPEC 17.2 points 6 to 10): one session for
    // the app's run, made with the opening.
    song: null,
  };
  let quitting = false;

  const appOrigin = () =>
    state.phase === 'running' && state.result ? state.result.origin : null;

  // -------------------------------------------------------------------------
  // Small helpers around Electron.

  const showMessage = (win, options) =>
    win && !win.isDestroyed()
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options);

  const openExternal = (url) => {
    if (!isExternalUrlAllowed(url)) return;
    if (E2E) {
      log(`external-open ${url}`);
      return;
    }
    shell.openExternal(url).catch((error) => {
      log(`external-open-failed ${error?.message ?? error}`);
    });
  };

  const openSystemUrl = (url) => {
    if (E2E) {
      log(`note open-system-settings`);
      return;
    }
    shell.openExternal(url).catch(() => {});
  };

  const openPath = (target, note) => {
    if (E2E) {
      log(`note ${note}`);
      return;
    }
    shell.openPath(target).catch(() => {});
  };

  const readText = (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        log(`read-error ${path.basename(file)} ${error?.code ?? error}`);
      }
      return null;
    }
  };

  /**
   * Reads intro-settings.json and tells a file that is really missing (the
   * read says ENOENT and nothing is at its place) from one that is there
   * but cannot be read: a link to nothing reads as ENOENT too, and only a
   * look at the place itself (lstat) sees it (SPEC 15 point 10). Logs
   * nothing: introSettingsAtStart says what it means.
   * @returns {{ text: string } | { code: string, entryCode: string|null }}
   */
  const readSettingsFile = (file) => {
    try {
      return { text: fs.readFileSync(file, 'utf8') };
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'unknown';
      let entryCode = null;
      if (code === 'ENOENT') {
        try {
          fs.lstatSync(file);
        } catch (lookError) {
          entryCode =
            typeof lookError?.code === 'string' ? lookError.code : 'unknown';
        }
      }
      return { code, entryCode };
    }
  };

  const writeText = (file, text) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return true;
    } catch (error) {
      log(`write-error ${path.basename(file)} ${error?.code ?? error}`);
      return false;
    }
  };

  const liveAppWindows = () =>
    [...state.appWindows].filter((win) => !win.isDestroyed());

  /** The window a page action applies to. */
  const targetWindow = (win) => {
    if (win && !win.isDestroyed() && state.appWindows.has(win)) return win;
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && state.appWindows.has(focused)) return focused;
    if (state.mainWindow && !state.mainWindow.isDestroyed())
      return state.mainWindow;
    return liveAppWindows()[0] ?? null;
  };

  const sheet = (parent, options) => {
    const wasOpen = { value: false };
    return openTextSheet(parent, options, {
      appPath,
      onOpen: () => {
        wasOpen.value = true;
        state.promptOpen.add(parent);
      },
      onSettle: () => {
        if (wasOpen.value) state.promptOpen.delete(parent);
      },
    });
  };

  // -------------------------------------------------------------------------
  // The launcher window.

  const pushLauncherState = () => {
    const launcher = state.launcher;
    if (!launcher || launcher.isDestroyed()) return;
    try {
      launcher.webContents.send(
        'gev-desktop:launcher-state',
        state.launcherState,
      );
    } catch {
      // the page is reloading
    }
  };

  const setLauncher = (patch) => {
    state.launcherState = { ...state.launcherState, ...patch };
    pushLauncherState();
  };

  let tailTimer = null;
  const refreshLauncherTail = () => {
    if (tailTimer) return;
    tailTimer = setTimeout(() => {
      tailTimer = null;
      if (state.launcherState.view !== 'starting') return;
      setLauncher({ logTail: state.supervisor?.tail(LAUNCHER_TAIL) ?? [] });
    }, 100);
  };

  const showLauncher = () => {
    if (state.launcher && !state.launcher.isDestroyed()) {
      if (state.launcher.webContents.isLoading()) return;
      showWindow(state.launcher, E2E);
      if (!E2E) state.launcher.focus();
      return;
    }
    const launcher = createLauncherWindow({ appPath, quiet: E2E });
    state.launcher = launcher;
    wireLauncherIpc(launcher, {
      getState: () => state.launcherState,
      onAction: (name) => launcherAction(name),
    });
    launcher.on('closed', () => {
      if (state.launcher === launcher) state.launcher = null;
    });
  };

  const closeLauncher = () => {
    const launcher = state.launcher;
    state.launcher = null;
    if (launcher && !launcher.isDestroyed()) launcher.destroy();
  };

  // -------------------------------------------------------------------------
  // T16: Help → Copy Diagnostics and Help → Show Server Log.

  const describeRuntime = (runtime) => {
    if (!runtime) return null;
    if (runtime.kind === 'system') return 'system';
    return runtime.reason ? `builtin (${runtime.reason})` : 'builtin';
  };

  const systemVersion = () => {
    try {
      return typeof process.getSystemVersion === 'function'
        ? process.getSystemVersion()
        : null;
    } catch {
      return null;
    }
  };

  /** What Copy Diagnostics prints: versions, mode, port, runtime, folder. */
  const diagnosticsInfo = () => {
    const result = state.phase === 'running' ? state.result : null;
    const attached = result?.mode === 'attached';
    return {
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      macos: systemVersion(),
      mode: result ? result.mode : state.phase,
      port: result?.port ?? null,
      preferredPort: state.settings?.port ?? null,
      runtime: attached
        ? 'server started elsewhere'
        : describeRuntime(state.runtime),
      node: attached ? null : (result?.node ?? state.runtime?.version ?? null),
      projectRoot: result?.projectRoot ?? state.settings?.projectRoot ?? null,
      projectVersion: result?.version ?? null,
      logsDir: app.getPath('logs'),
      lastFailure: state.lastFailure
        ? `${state.lastFailure.kind} at ${state.lastFailure.at}`
        : null,
    };
  };

  // In E2E mode nothing is copied or shown (D23): the text goes to
  // <userData>/diagnostics.txt and `note diagnostics-written` is logged.
  // Without both masks copyDiagnostics copies nothing and says so.
  const copyDiagnosticsNow = (win) => {
    // The box goes on the window the item was chosen from: the log window
    // when it was in front, else an app window.
    const parent =
      win && win === serverLogWindow && !win.isDestroyed()
        ? win
        : targetWindow(win);
    return copyDiagnostics({
      info: diagnosticsInfo(),
      redact: diagnosticsRedact,
      e2e: E2E,
      writeFile: (text) => writeText(userFile('diagnostics.txt'), text),
      writeClipboard: (text) => clipboard.writeText(text),
      showMessage: (options) => showMessage(parent, options),
      log,
    });
  };

  // The server log window: the launcher page in its log view, the last 200
  // lines the supervisor kept (already cleaned, T06), new lines as they
  // arrive. One such window at most.
  let serverLogWindow = null;
  let serverLogTimer = null;
  // Set when a restart or a failure screen closed the log window with its
  // app window: the next app window of an owned server opens it again.
  let reopenServerLog = false;

  const serverLogState = () => ({
    view: 'log',
    status: '',
    hint: null,
    notice: `Also saved in ${path.join(app.getPath('logs'), 'server.log')}`,
    startedAt: state.launcherState.startedAt,
    // Long lines are cut for the window; server.log keeps them whole.
    logTail: clipLinesForView(state.supervisor?.tail(SERVER_LOG_LINES) ?? []),
    failure: null,
    app: { name: APP_NAME, version: app.getVersion() },
  });

  const refreshServerLog = () => {
    if (serverLogTimer || !serverLogWindow || serverLogWindow.isDestroyed())
      return;
    serverLogTimer = setTimeout(() => {
      serverLogTimer = null;
      const win = serverLogWindow;
      if (!win || win.isDestroyed()) return;
      // Only to the launcher page: the window can hold nothing else.
      if (!isLauncherPageUrl(win.webContents.getURL())) return;
      try {
        win.webContents.send('gev-desktop:launcher-state', serverLogState());
      } catch {
        // the page is reloading; it asks for the state again
      }
    }, 100);
  };

  const showServerLog = () => {
    if (serverLogWindow && !serverLogWindow.isDestroyed()) {
      if (serverLogWindow.isMinimized()) serverLogWindow.restore();
      showWindow(serverLogWindow, E2E);
      if (!E2E) serverLogWindow.focus();
      return;
    }
    // Only for a server the app owns (T10): an attached server prints into
    // the Terminal that started it.
    const parent =
      state.mainWindow && !state.mainWindow.isDestroyed()
        ? state.mainWindow
        : null;
    if (
      state.phase !== 'running' ||
      state.result?.mode !== 'owned' ||
      !state.supervisor ||
      !parent
    ) {
      log('note show-server-log-unavailable');
      return;
    }
    const win = createServerLogWindow({ appPath, parent, quiet: E2E });
    serverLogWindow = win;
    wireLauncherIpc(win, {
      getState: serverLogState,
      onAction: () => {}, // the log view has no buttons
      isOwnPage: () => isLauncherPageUrl(win.webContents.getURL()),
    });
    // A destroyed parent only detaches its children on macOS: close it here.
    const closeWithParent = () => {
      if (!win.isDestroyed()) win.destroy();
    };
    parent.once('closed', closeWithParent);
    win.on('closed', () => {
      parent.removeListener('closed', closeWithParent);
      if (serverLogWindow === win) serverLogWindow = null;
    });
  };

  // -------------------------------------------------------------------------
  // Menu and About panel.

  const setupStripper = createSetupStripper({
    session: () => session.defaultSession,
    log,
  });

  const menuActions = createMenuActions({
    e2e: E2E,
    log,
    appOrigin,
    targetWindow,
    openTextSheet: sheet,
    openExternal,
    openPath,
    readClipboardText: () => clipboard.readText(),
    session: () => session.defaultSession,
    logsPath: () => app.getPath('logs'),
    projectRoot: () =>
      state.result?.projectRoot ?? state.settings?.projectRoot ?? null,
    notice: () => state.result?.notice ?? null,
    restartServer: () =>
      restart().catch((error) =>
        log(`action-error restart ${error?.message ?? error}`),
      ),
    showMessage,
    setupStripper,
    showServerLog: () => showServerLog(),
    copyDiagnostics: (win) => copyDiagnosticsNow(win),
  });

  // The opening's three menu items (only in the menu while it is on).
  const saveIntroPrefs = () => {
    // A file the start could not read is not written over: the click holds
    // for this run only (SPEC 15 point 10).
    if (!state.introPrefsWritable) {
      log('intro-settings not-saved reason=unreadable-at-start');
      return false;
    }
    return writeText(
      userFile(INTRO_SETTINGS_FILE),
      serializeIntroPrefs(state.introPrefs),
    );
  };
  Object.assign(menuActions, {
    'opening-video'() {
      const on = !state.introPrefs.openingVideo;
      state.introPrefs = { ...state.introPrefs, openingVideo: on };
      saveIntroPrefs();
      log(`intro-settings openingVideo=${on}`);
      rebuildMenu();
    },
    'opening-sound'() {
      const on = !state.introPrefs.openingSound;
      state.introPrefs = { ...state.introPrefs, openingSound: on };
      saveIntroPrefs();
      log(`intro-settings openingSound=${on}`);
      state.intro?.setSound(on);
      state.song?.setSound(on);
      rebuildMenu();
    },
    'skip-opening'() {
      state.intro?.skip();
    },
    // Over until the next load (SPEC 17.2 point 8).
    'stop-music'() {
      state.song?.stopMusic();
    },
  });

  let lastIntroMenuLine = null;
  let lastViewMenuLine = null;
  let lastMusicMenuLine = null;

  /** The page waits for the end of the video: no menu item may load one. */
  const pageHeld = () =>
    Boolean(state.intro && !state.intro.isOver() && state.intro.isPageHeld());

  const rebuildMenu = () => {
    const mode =
      state.phase === 'running' && state.result && !pageHeld()
        ? state.result.mode
        : 'starting';
    try {
      const menu = installApplicationMenu({
        mode,
        fallbackPort: mode === 'starting' ? null : state.fallbackPort,
        projectRootKnown: Boolean(
          state.result?.projectRoot ?? state.settings?.projectRoot,
        ),
        intro: INTRO
          ? {
              video: state.introPrefs.openingVideo,
              sound: state.introPrefs.openingSound,
              skip: Boolean(state.intro?.canSkip()),
              // The View items that would act on the overlay are disabled
              // while it covers the window (SPEC 13.3 point 18).
              covering: Boolean(state.intro?.isActive()),
              // Stop Music while a song sounds (SPEC 17.2 point 8).
              music: Boolean(state.song?.isSounding()),
            }
          : null,
        actions: menuActions,
      });
      // A test run writes the opening's items as the real menu shows them
      // (the end-to-end checks read the check marks from the log).
      if (E2E && INTRO) {
        const line = describeIntroMenu(menu);
        if (line && line !== lastIntroMenuLine) {
          lastIntroMenuLine = line;
          log(line);
        }
        const view = describeViewMenu(menu);
        if (view && view !== lastViewMenuLine) {
          lastViewMenuLine = view;
          log(view);
        }
        const music = describeMusicMenu(menu);
        if (music && music !== lastMusicMenuLine) {
          lastMusicMenuLine = music;
          log(music);
        }
      }
    } catch (error) {
      log(`menu-error ${error?.message ?? error}`);
    }
  };

  const setAbout = () => {
    const result = state.result;
    let version = `Electron ${process.versions.electron}`;
    if (result) {
      const server =
        result.mode === 'attached'
          ? 'server started elsewhere'
          : `server on Node ${result.node ?? state.runtime?.version ?? '?'} (${state.runtime?.kind === 'system' ? 'system' : 'built-in'})`;
      version = `web ${result.version ?? '?'} · Electron ${process.versions.electron} · ${server}`;
    }
    app.setAboutPanelOptions({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      version,
      copyright: COPYRIGHT,
    });
  };

  const runAction = (id) => {
    const action = menuActions[id];
    if (typeof action !== 'function') return;
    try {
      const result = action(undefined, undefined, undefined);
      if (result && typeof result.catch === 'function') {
        result.catch((error) => log(`action-error ${id} ${error?.message}`));
      }
    } catch (error) {
      log(`action-error ${id} ${error?.message ?? error}`);
    }
  };

  // -------------------------------------------------------------------------
  // Window state (R13).

  const readWindowState = () =>
    parseWindowState(readText(userFile('window-state.json')) ?? '');

  const saveWindowState = () => {
    if (!state.windowState) return;
    writeText(
      userFile('window-state.json'),
      serializeWindowState(state.windowState),
    );
  };

  // -------------------------------------------------------------------------
  // App windows.

  const closeAppWindows = () => {
    // The log window goes with its app window (closeWithParent).
    if (serverLogWindow && !serverLogWindow.isDestroyed())
      reopenServerLog = true;
    for (const win of liveAppWindows()) {
      if (win === state.mainWindow) captureMainWindowState(win);
      win.destroy();
    }
    saveWindowState();
  };

  let htmlFullScreen = false;
  let leavingHtmlFullScreen = false;
  const captureMainWindowState = (win) => {
    if (!win || win.isDestroyed()) return;
    try {
      const captured = captureWindowState({
        normalBounds: win.getNormalBounds(),
        maximized: win.isMaximized(),
        fullScreen: win.isFullScreen(),
        htmlFullScreen:
          htmlFullScreen || (leavingHtmlFullScreen && win.isFullScreen()),
      });
      if (captured) state.windowState = captured;
    } catch {
      // the window is closing
    }
  };

  const failPage = (kind) => {
    if (quitting || state.phase !== 'running') return;
    showFailure({ kind });
    closeAppWindows();
  };

  // The song after the opening (SPEC 17.2 points 6 to 10). Help → Restart
  // Server closes the windows and opens a new one: the song plays on
  // through it (songWindowsHeld), and the new window's load finds it
  // playing.
  let songWindowsHeld = false;
  // The last seen state told to the session, for one log line per change
  // (`song seen=on|off windows=<n>`): a song that pauses or goes on can be
  // read in the log.
  let songSeenLogged = null;
  // The app windows that have been shown at least once (seenFromWindows).
  const songShownWindows = new WeakSet();
  const songWindowsChanged = () => {
    if (!state.song || quitting) return;
    const live = liveAppWindows();
    if (live.length === 0) {
      if (!songWindowsHeld) state.song.windowsGone();
      return;
    }
    const seen = seenFromWindows(
      live.map((win) => ({
        visible: win.isVisible(),
        minimized: win.isMinimized(),
        shown: songShownWindows.has(win),
      })),
    );
    // Only windows not shown yet (Restart Server's new one before its first
    // paint): nothing changes until it is shown.
    if (seen === null) return;
    if (seen !== songSeenLogged) {
      songSeenLogged = seen;
      log(`song seen=${seen ? 'on' : 'off'} windows=${live.length}`);
    }
    state.song.setSeen(seen);
  };
  /** The app's page starts to load again after the opening. */
  const songLoadStarted = (url) => {
    if (!state.song || quitting || state.phase !== 'running') return;
    // The opening's own load of its page is not "again".
    if (state.intro && !state.intro.isOver()) return;
    if (classifyNavigation(url, appOrigin()) !== 'app') return;
    if (!state.introPrefs.openingSound) return;
    state.song.loadStarted();
  };

  /** Behaviour shared by every app window (D29). */
  const adoptAppWindow = (win, { primary = false } = {}) => {
    state.appWindows.add(win);
    const contents = win.webContents;
    // No page's beforeunload may hold back closing or quitting: a cancelled
    // quit would leave `quitting` set and switch recovery off.
    contents.on('will-prevent-unload', (event) => event.preventDefault());
    let retries = 0;
    let hangTimer = null;
    let unresponsive = false;
    let deliberateCrash = false;
    let lastTitle = null;

    win.on('closed', () => {
      state.appWindows.delete(win);
      state.promptOpen.delete(win);
      clearTimeout(hangTimer);
      if (state.mainWindow === win)
        state.mainWindow = liveAppWindows()[0] ?? null;
      songWindowsChanged();
    });

    // The song after the opening (SPEC 17.2 points 7, 9, 10): a new load of
    // the app's page brings it back, the page's own sound ends it, and a
    // window that cannot be seen pauses it.
    contents.on('did-start-navigation', (event) => {
      if (!event?.isMainFrame || event.isSameDocument) return;
      songLoadStarted(event.url);
    });
    contents.on('audio-state-changed', (event) => {
      if (event?.audible === true) state.song?.ownSound();
    });
    if (win.isVisible()) songShownWindows.add(win);
    win.on('show', () => songShownWindows.add(win));
    for (const name of ['show', 'hide', 'minimize', 'restore'])
      win.on(name, songWindowsChanged);

    // One parameter only: Electron 45 warns about listeners that take the
    // deprecated positional arguments.
    contents.on('console-message', (event) => {
      const level = event?.level;
      if (level !== 'error' && level !== 'warning') return;
      if (state.pageLines >= MAX_PAGE_LINES) return;
      state.pageLines += 1;
      const text = String(event?.message ?? '')
        .replace(/\s+/g, ' ')
        .slice(0, PAGE_LINE_LENGTH);
      log(`${level === 'error' ? 'page-error' : 'page-warning'} ${text}`);
    });

    contents.on(
      'did-fail-load',
      (_event, code, description, validatedURL, isMainFrame) => {
        if (!isMainFrame || code === -3) return;
        log(`page-error load failed ${code} ${description}`);
        if (quitting || state.phase !== 'running') return;
        const alive =
          state.result?.mode === 'attached' || state.supervisor?.isRunning();
        if (!alive) return; // the exit handler reports it
        if (retries >= LOAD_RETRIES) {
          failPage('page-load-failed');
          return;
        }
        retries += 1;
        const origin = appOrigin();
        const target =
          classifyNavigation(validatedURL, origin) === 'app'
            ? validatedURL
            : `${origin}/`;
        setTimeout(() => {
          if (win.isDestroyed() || quitting || state.phase !== 'running')
            return;
          win.loadURL(target).catch(() => {});
        }, LOAD_RETRY_MS);
      },
    );
    contents.on('did-navigate', (_event, url, httpResponseCode) => {
      if (httpResponseCode > 0) retries = 0;
      if (
        win === state.mainWindow &&
        classifyNavigation(url, appOrigin()) === 'app'
      )
        state.lastAppUrl = url;
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (
        isMainFrame &&
        win === state.mainWindow &&
        classifyNavigation(url, appOrigin()) === 'app'
      )
        state.lastAppUrl = url;
    });

    // Fallback-port mode (D8): the native title says which port is in use.
    // Preventing the event changes only the native title; the page's own
    // document.title stays, which is why the tests read the log.
    const setFallbackTitle = (pageTitle) => {
      const text = `${pageTitle || APP_NAME} — port ${state.fallbackPort}`;
      win.setTitle(text);
      if (text !== lastTitle) {
        lastTitle = text;
        log(`window-title ${text}`);
      }
    };
    if (state.fallbackPort) setFallbackTitle(APP_NAME);
    win.on('page-title-updated', (event, title) => {
      if (!state.fallbackPort) return;
      event.preventDefault();
      setFallbackTitle(title);
    });

    contents.on('render-process-gone', (_event, details) => {
      const reason = details?.reason ?? 'unknown';
      if (reason === 'clean-exit') return;
      log(`renderer-gone ${reason}`);
      if (deliberateCrash) {
        deliberateCrash = false;
        return;
      }
      if (quitting || state.phase !== 'running') return;
      const now = Date.now();
      state.crashes = [
        ...state.crashes.filter((t) => now - t < CRASH_WINDOW_MS),
        now,
      ];
      if (state.crashes.length >= CRASH_LIMIT) {
        state.crashes = [];
        failPage('page-crashed');
        return;
      }
      setTimeout(() => {
        if (!win.isDestroyed() && !quitting) contents.reload();
      }, CRASH_RELOAD_MS);
    });

    const armHang = () => {
      clearTimeout(hangTimer);
      hangTimer = setTimeout(async () => {
        hangTimer = null;
        if (!unresponsive || win.isDestroyed() || quitting || E2E) return;
        // A page blocked on prompt() is waiting for the sheet, not hung.
        if (state.promptOpen.has(win)) {
          armHang();
          return;
        }
        let response = 0;
        try {
          ({ response } = await showMessage(win, {
            type: 'warning',
            message: 'Mixantir is not responding',
            buttons: ['Wait', 'Reload'],
            defaultId: 0,
            cancelId: 0,
          }));
        } catch {
          response = 0;
        }
        if (win.isDestroyed()) return;
        if (response === 1) {
          deliberateCrash = true;
          contents.forcefullyCrashRenderer();
          contents.reload();
        } else if (unresponsive) {
          armHang();
        }
      }, HANG_LIMIT_MS);
    };
    win.on('unresponsive', () => {
      log('unresponsive');
      unresponsive = true;
      armHang();
    });
    win.on('responsive', () => {
      unresponsive = false;
      clearTimeout(hangTimer);
      hangTimer = null;
    });

    if (primary) {
      let saveTimer = null;
      const saveSoon = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          captureMainWindowState(win);
          saveWindowState();
        }, WINDOW_SAVE_MS);
      };
      win.on('enter-html-full-screen', () => {
        htmlFullScreen = true;
        leavingHtmlFullScreen = false;
      });
      win.on('leave-html-full-screen', () => {
        htmlFullScreen = false;
        leavingHtmlFullScreen = true;
        saveSoon();
      });
      win.on('leave-full-screen', () => {
        leavingHtmlFullScreen = false;
        saveSoon();
      });
      win.on('enter-full-screen', saveSoon);
      win.on('resize', saveSoon);
      win.on('move', saveSoon);
      win.on('close', () => {
        clearTimeout(saveTimer);
        captureMainWindowState(win);
        saveWindowState();
      });
      win.on('closed', () => clearTimeout(saveTimer));
    }
  };

  const openMainWindow = (url) => {
    // The opening's launch window waits for the server: the overlay gets
    // the address and loads the page when the video is over (beginLoad).
    const held = state.heldWindow;
    if (held && !held.isDestroyed() && state.intro) {
      state.heldWindow = null;
      state.intro.serverReady(url);
      return held;
    }
    const bounds = resolveWindowBounds(
      readWindowState(),
      screen.getAllDisplays(),
    );
    // Later windows have no overlay: the page shows its own short loading
    // page (data-mx-shell="page") while the opening is on.
    const win = createAppWindow({
      appPath,
      bounds,
      shell: INTRO ? 'page' : null,
    });
    state.mainWindow = win;
    state.lastAppUrl = null;
    htmlFullScreen = false;
    leavingHtmlFullScreen = false;
    adoptAppWindow(win, { primary: true });
    const generation = state.generation;
    let painted = false;
    const paintTimer = setTimeout(() => {
      if (!painted && generation === state.generation)
        failPage('page-load-failed');
    }, FIRST_PAINT_LIMIT_MS);
    win.on('closed', () => clearTimeout(paintTimer));
    win.once('ready-to-show', () => {
      painted = true;
      clearTimeout(paintTimer);
      if (win.isDestroyed() || quitting) return;
      if (bounds.maximized) win.maximize();
      else showWindow(win, E2E);
      if (bounds.fullScreen) win.setFullScreen(true);
      closeLauncher();
      startPolling();
      if (reopenServerLog) {
        reopenServerLog = false;
        if (state.result?.mode === 'owned') showServerLog();
      }
    });
    win.loadURL(url).catch(() => {});
    return win;
  };

  // -------------------------------------------------------------------------
  // Liveness polling (D29, F22).

  let pollTimer = null;
  let polling = false;
  let pollFailures = 0;

  const stopPolling = () => {
    clearInterval(pollTimer);
    pollTimer = null;
    pollFailures = 0;
  };

  const pollOnce = async () => {
    if (polling || quitting || state.busy || state.phase !== 'running') return;
    if (!liveAppWindows().some((win) => win.isVisible())) return;
    const result = state.result;
    const generation = state.generation;
    polling = true;
    let outcome = 'alive';
    try {
      const response = await net.fetch(
        `${result.origin}/manifest.webmanifest`,
        {
          signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
          cache: 'no-store',
        },
      );
      response.body?.cancel().catch(() => {});
    } catch (error) {
      outcome = /ERR_CONNECTION_REFUSED/.test(String(error?.message ?? error))
        ? 'refused'
        : 'failed';
    } finally {
      polling = false;
    }
    if (
      quitting ||
      generation !== state.generation ||
      state.phase !== 'running'
    )
      return;
    if (result.mode === 'attached') {
      pollFailures = outcome === 'alive' ? 0 : pollFailures + 1;
      if (pollFailures >= POLL_FAILURES) {
        showFailure({ kind: 'attached-server-gone' });
        closeAppWindows();
      }
      return;
    }
    // Owned: only refused connections while the child lives count; a slow
    // answer is a busy server, not a dead one.
    pollFailures =
      outcome === 'refused' && state.supervisor?.isRunning()
        ? pollFailures + 1
        : 0;
    if (pollFailures >= POLL_FAILURES) {
      showFailure({ kind: 'server-exited' }, 'reason=not-listening');
      closeAppWindows();
    }
  };

  const startPolling = () => {
    if (pollTimer) return;
    pollFailures = 0;
    pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, POLL_EVERY_MS);
  };

  // -------------------------------------------------------------------------
  // The opening's launch window (SPEC 6). Where today's launcher is shown at
  // the start, the real app window is made at its saved place, black and at
  // opacity 0, with the launch overlay above it (src/shell/intro.js). The
  // start sequence runs as today; openMainWindow hands the server's address
  // to the overlay, which loads the page when the video is over.

  // Clears the first-paint limit of the launch window's page (beginLoad).
  let markIntroPagePainted = null;

  /**
   * Loads the app page into the launch window. The first-paint limit counts
   * from here, the real load, not from the window's creation (the video's
   * start); the first stage message or did-finish-load clears it.
   */
  const beginLoad = (win, url) => {
    if (win.isDestroyed() || quitting) return;
    const generation = state.generation;
    let painted = false;
    const paintTimer = setTimeout(() => {
      if (!painted && generation === state.generation)
        failPage('page-load-failed');
    }, FIRST_PAINT_LIMIT_MS);
    const markPainted = () => {
      painted = true;
      clearTimeout(paintTimer);
    };
    markIntroPagePainted = markPainted;
    win.webContents.once('did-finish-load', markPainted);
    win.on('closed', () => clearTimeout(paintTimer));
    rebuildMenu();
    startPolling();
    win.loadURL(url).catch(() => {});
  };

  /** The launch window goes when the start fails before its page loaded. */
  const discardHeldWindow = () => {
    const win = state.heldWindow;
    state.heldWindow = null;
    if (!win || win.isDestroyed()) return;
    captureMainWindowState(win);
    win.destroy();
    saveWindowState();
  };

  /**
   * Reads intro-settings.json (a missing or broken file gives the defaults;
   * a broken one is logged and left as it is, and so is one that cannot be
   * read). At `ready`, before the first menu, so that the menu's check
   * marks are right from the start.
   */
  const loadIntroPrefs = () => {
    const start = introSettingsAtStart(
      readSettingsFile(userFile(INTRO_SETTINGS_FILE)),
    );
    state.introPrefs = start.prefs;
    state.introPrefsWritable = start.writable;
    if (start.error) log(`intro-settings-error ${start.error}`);
    // The first start writes the file with every switch in it, so that the
    // owner finds them (SPEC 13.3 point 17); only a file that is really
    // missing: one that is there stays, readable or not (SPEC 15 point 10).
    if (start.write !== null) {
      if (writeText(userFile(INTRO_SETTINGS_FILE), start.write))
        log('intro-settings created');
    }
  };

  const prepareIntroWindow = () => {
    const prefs = state.introPrefs;
    // The song after the opening (SPEC 17.2 points 6 to 10), for the run.
    state.song ??= createAppSong({
      appPath,
      WebContentsView,
      hardenedWebPreferences,
      sound: prefs.openingSound,
      songContinues: introSongFor(prefs).songContinues,
      e2e: E2E,
      callbacks: { log, onChange: () => rebuildMenu() },
    });
    const bounds = resolveWindowBounds(
      readWindowState(),
      screen.getAllDisplays(),
    );
    const win = createAppWindow({
      appPath,
      bounds,
      backgroundColor: INTRO_BACKGROUND,
      shell: 'overlay',
    });
    state.mainWindow = win;
    state.lastAppUrl = null;
    htmlFullScreen = false;
    leavingHtmlFullScreen = false;
    adoptAppWindow(win, { primary: true });
    state.heldWindow = win;
    let intro = null;
    try {
      intro = createLaunchIntro({
        win,
        appPath,
        WebContentsView,
        hardenedWebPreferences,
        mode: introModeFor(prefs),
        sound: prefs.openingSound,
        finale: introFinaleFor(prefs),
        // The song's switches (SPEC 12.7), no menu items: they travel in init.
        ...introSongFor(prefs),
        // A song that plays on after the picture goes to the app's song
        // session (SPEC 17.2 point 6).
        songSession: state.song,
        // `play` waits for the project folder's macOS question, and for a
        // saved full screen (SPEC 11 points 15 and 16).
        holds: bounds.fullScreen ? ['folder', 'screen'] : ['folder'],
        e2e: E2E,
        // A window shown in the very instant the app finishes starting
        // makes macOS bring the app to the front, even shown inactive
        // (measured: every such test launch did; none with a short wait).
        // A normal launch is meant to come to the front; a test run must
        // never, so it shows the window a moment later, and not at all
        // when the opening has meanwhile decided to keep it hidden.
        presentDelayMs: E2E ? E2E_PRESENT_DELAY_MS : 0,
        normalBackground: BACKGROUND_COLOR,
        callbacks: {
          // Still at opacity 0: the saved shape is taken before the first
          // frame (no full-screen zoom while the video plays).
          present: () => {
            if (win.isDestroyed()) return;
            if (bounds.maximized && !E2E) win.maximize();
            else win.showInactive();
            if (bounds.fullScreen) win.setFullScreen(true);
          },
          // A window that waited hidden is shown for its page: the
          // launcher that stood in for it goes.
          showWindow: () => {
            if (state.intro?.isOver() && state.phase === 'running')
              closeLauncher();
          },
          loadPage: (url) => beginLoad(win, url),
          launcherFallback: () => {
            if (state.phase !== 'failed') showLauncher();
          },
          // The launcher that stood in for the start (after an overlay
          // failure or a limit) goes when the page is alive in the shown
          // window; a failure screen stays (its phase is 'failed').
          launcherDone: () => {
            if (!quitting && state.phase === 'running') closeLauncher();
          },
          log,
          onPageStage: () => markIntroPagePainted?.(),
          onChange: () => rebuildMenu(),
          // Never when the window went away: Restart Server shows the
          // launcher and then closes the window, and that launcher is all
          // that is left (else the app quits).
          onEnd: (ended) => {
            if (endClosesLauncher(ended, state.phase)) closeLauncher();
            rebuildMenu();
          },
        },
      });
    } catch (error) {
      // Today's start instead; a window is left before this one goes.
      // (createLaunchIntro closes the view it made before it throws.)
      log(`intro error ${error?.message ?? error}`);
      showLauncher();
      state.heldWindow = null;
      win.destroy();
      return;
    }
    state.intro = intro;
    // The menu as the opening wants it from its first moment (the View items
    // that would act on the overlay are disabled while it covers the window).
    rebuildMenu();
    win.on('closed', () => {
      if (state.heldWindow === win) state.heldWindow = null;
      if (state.intro === intro) state.intro = null;
    });
  };

  // -------------------------------------------------------------------------
  // Failure screen.

  const showFailure = (failure, suffix = '') => {
    if (quitting) return;
    state.phase = 'failed';
    state.lastFailure = { kind: failure.kind, at: new Date().toISOString() };
    stopPolling();
    log(`failure ${failure.kind}${suffix ? ` ${suffix}` : ''}`);
    const text = describeFailure(failure);
    const tail =
      Array.isArray(failure.tail) && failure.tail.length > 0
        ? failure.tail
        : (state.supervisor?.tail(LAUNCHER_TAIL) ?? []);
    showLauncher();
    // The opening ends at once (its sound stops) and a launch window that
    // never got its page goes: after showLauncher, so a window is left.
    if (state.intro && !state.intro.isOver()) {
      if (failure.kind === 'page-load-failed') state.intro.pageLoadFailed();
      else state.intro.serverFailed(failure.kind);
    }
    discardHeldWindow();
    setLauncher({
      view: 'error',
      status: text.title,
      hint: null,
      failure: { kind: failure.kind, ...text },
      logTail: tail.slice(-LAUNCHER_TAIL),
    });
    rebuildMenu();
  };

  // -------------------------------------------------------------------------
  // The start sequence (step 4 to 6).

  const readUserConfig = () => {
    const text = readText(userFile('config.json'));
    if (text === null) return {};
    const { config, error } = parseUserConfig(text);
    if (error) log(`config-error ${error}`);
    return config;
  };

  const readBuildInfo = () => {
    const text = readText(path.join(appPath, 'generated/build-info.json'));
    if (text === null) return {};
    try {
      const info = JSON.parse(text);
      return info && typeof info === 'object' ? info : {};
    } catch {
      log('build-info-error not valid JSON');
      return {};
    }
  };

  const makeSupervisor = (execPath, generation) =>
    createServerSupervisor({
      childScript: unpacked(path.join(appPath, 'src/server/serverChild.mjs')),
      env: buildServerEnv(process.env, { home: os.homedir() }),
      cwd: os.homedir(),
      execPath,
      redact,
      onLine: (_stream, line) => {
        serverLog?.write(line);
        if (generation === state.generation) {
          refreshLauncherTail();
          refreshServerLog();
        }
      },
      onExit: ({ code, signal, expected }) => {
        if (expected || quitting || generation !== state.generation) return;
        if (state.busy) return; // the start sequence reports it
        if (state.phase === 'failed') return;
        showFailure({ kind: 'server-exited', exitCode: code, signal });
        closeAppWindows();
      },
      // The project folder is open (macOS has had its say): the opening's
      // video may play now (SPEC 11 point 15). The child's boot is logged
      // too, so that a start's log shows where the wait for the folder goes:
      // before the boot (the runtime check, the port plan's questions to
      // other servers, starting Node) or between the boot and the folder's
      // opening (macOS's check of the folder) (SPEC 17.2 point 11).
      onStatus: (message) => {
        if (generation !== state.generation) return;
        if (message?.phase === 'boot')
          log(`server boot ms=${Math.round(performance.now())}`);
        if (message?.phase === 'project-open')
          state.intro?.releaseHold('folder');
      },
    });

  // A question to a port that takes this long is written to the log: the
  // port plan asks the ports from the preferred one up, one after the other,
  // each with a limit of 1.5 s, and a program that takes the connection but
  // never answers costs the whole limit (SPEC 17.2 point 11).
  const SLOW_PROBE_MS = 250;
  const startupOptions = (settings, supervisor) => ({
    settings,
    probeServer: async (options) => {
      const began = performance.now();
      const answer = await probeServer({
        ...options,
        // Never an answer from the HTTP cache: the server itself must reply.
        fetchImpl: (url, init) =>
          net.fetch(url, { ...init, cache: 'no-store' }),
      });
      const took = Math.round(performance.now() - began);
      if (took >= SLOW_PROBE_MS)
        log(
          `start probe-slow port=${options?.port} ms=${took} answer=${answer?.kind ?? 'none'}${answer?.reason ? ` reason=${answer.reason}` : ''}`,
        );
      return answer;
    },
    isPortFree: (port) => isPortFree(port),
    supervisor,
    setStatus: (text) => setLauncher({ status: text }),
    setHint: (text) => {
      setLauncher({ hint: text });
      // Under the opening the launcher is not shown: the macOS folder
      // question's hint and its Quit button come up above the video, and go
      // when the folder has opened.
      if (state.intro?.isActive()) {
        if (text) showLauncher();
        else if (state.phase === 'starting') closeLauncher();
      }
    },
  });

  const startSequence = async ({ folder = null, reopenFrom = null } = {}) => {
    if (state.busy || quitting) return;
    state.busy = true;
    const generation = (state.generation += 1);
    state.phase = 'starting';
    state.result = null;
    state.fallbackPort = null;
    stopPolling();
    setLauncher({
      view: 'starting',
      status: '',
      hint: null,
      notice: null,
      failure: null,
      logTail: [],
      startedAt: Date.now(),
    });
    // The opening covers the start: no launcher above it.
    if (!state.intro?.isActive()) showLauncher();
    rebuildMenu();
    try {
      const userConfig = readUserConfig();
      const settings = resolveSettings({
        env: process.env,
        userConfig,
        buildInfo: readBuildInfo(),
        devFallbackRoot: app.isPackaged
          ? null
          : path.resolve(app.getAppPath(), '..'),
      });
      const chosen = folder ?? state.chosenFolder;
      if (chosen) {
        settings.projectRoot = chosen;
        settings.projectRootSource = 'chosen';
      }
      state.settings = settings;

      const runtime = await resolveRuntime(settings);
      if (runtime.kind === 'system') {
        state.runtime = { kind: 'system', version: runtime.version };
        log(`runtime=system node=${runtime.version}`);
      } else {
        state.runtime = {
          kind: 'builtin',
          version: process.versions.node,
          reason: runtime.reason,
        };
        log(
          `runtime=builtin node=${process.versions.node} reason=${runtime.reason}`,
        );
      }

      let supervisor = makeSupervisor(
        runtime.kind === 'system' ? runtime.execPath : undefined,
        generation,
      );
      state.supervisor = supervisor;
      let outcome = await runStartup(startupOptions(settings, supervisor));
      if (
        !outcome.ok &&
        outcome.failure?.kind === 'server-start-failed' &&
        outcome.failure?.cause === 'spawn-failed' &&
        runtime.kind === 'system' &&
        !quitting
      ) {
        // D24: a Node that answered --version but could not be started.
        log(
          `runtime=builtin node=${process.versions.node} reason=spawn-failed`,
        );
        state.runtime = {
          kind: 'builtin',
          version: process.versions.node,
          reason: 'spawn-failed',
        };
        supervisor = makeSupervisor(undefined, generation);
        state.supervisor = supervisor;
        outcome = await runStartup(startupOptions(settings, supervisor));
      }
      if (quitting || generation !== state.generation) return;
      if (!outcome.ok) {
        state.busy = false;
        showFailure(outcome.failure);
        return;
      }
      if (outcome.mode === 'owned' && !supervisor.isRunning()) {
        state.busy = false;
        showFailure({ kind: 'server-exited' });
        return;
      }

      // 5. Success.
      log(
        `start mode=${outcome.mode} port=${outcome.port} project=${outcome.projectRoot}`,
      );
      if (outcome.mode === 'owned') log(`server pid=${supervisor.pid()}`);
      if (outcome.notice) log(`notice ${outcome.notice}`);
      if (chosen) {
        // Kept for this session when config.json cannot be written.
        if (
          writeText(
            userFile('config.json'),
            serializeUserConfig({
              ...userConfig,
              projectRoot: outcome.projectRoot,
            }),
          )
        )
          state.chosenFolder = null;
      }
      state.result = outcome;
      state.fallbackPort = outcome.port !== settings.port ? outcome.port : null;
      state.phase = 'running';
      state.crashes = [];
      rebuildMenu();
      setAbout();
      setLauncher({ notice: outcome.notice });
      const target = reopenTarget(reopenFrom, outcome.origin, outcome.url);
      const mainWindow = openMainWindow(target.url);
      // A restart right after Settings… reopens with setup=1: remove it
      // again once the new page has read it (F23).
      if (target.stripSetup)
        setupStripper.stripSetupLater(mainWindow, outcome.origin);
    } catch (error) {
      log(`start-error ${error?.message ?? error}`);
      if (!quitting && generation === state.generation) {
        state.busy = false;
        showFailure({
          kind: 'server-start-failed',
          cause: 'internal',
          tail: state.supervisor?.tail(LAUNCHER_TAIL) ?? [],
        });
      }
    } finally {
      if (generation === state.generation) state.busy = false;
    }
  };

  /** Retry, Choose Folder… and Help → Restart Server (step 7). */
  const restart = async ({ folder = null } = {}) => {
    if (state.busy || quitting) return;
    if (folder) state.chosenFolder = folder;
    const reopenFrom = state.lastAppUrl;
    showLauncher();
    setLauncher({
      view: 'starting',
      status: 'Stopping the server…',
      hint: null,
      failure: null,
      startedAt: Date.now(),
    });
    // An opening that still runs fades its picture and song out instead of
    // being cut, and its end says `restart` (SPEC 13.3 point 20b).
    state.intro?.restart();
    // A song after the opening plays on while the window goes and the new
    // one comes (SPEC 17.2 point 13: Restart Server like a reload).
    songWindowsHeld = true;
    closeAppWindows();
    state.busy = true;
    try {
      await state.supervisor?.stop();
    } catch {
      // the new start reports what is wrong
    }
    state.busy = false;
    try {
      await startSequence({ folder, reopenFrom });
    } finally {
      // No window came back (the start failed): the song ends now.
      songWindowsHeld = false;
      songWindowsChanged();
    }
  };

  const launcherAction = (name) => {
    switch (name) {
      case 'retry':
        restart().catch(() => {});
        break;
      case 'choose-folder':
        if (E2E) {
          log('note choose-folder');
          break;
        }
        dialog
          .showOpenDialog(state.launcher ?? undefined, {
            properties: ['openDirectory'],
          })
          .then(({ canceled, filePaths }) => {
            if (!canceled && filePaths?.[0])
              restart({ folder: filePaths[0] }).catch((error) =>
                log(`action-error restart ${error?.message ?? error}`),
              );
          })
          .catch(() => {});
        break;
      case 'open-logs':
        openPath(app.getPath('logs'), 'open-logs');
        break;
      case 'open-project': {
        const root = state.result?.projectRoot ?? state.settings?.projectRoot;
        if (root) openPath(root, 'open-project');
        break;
      }
      case 'open-privacy-settings':
        openSystemUrl(FILES_PRIVACY_URL);
        break;
      case 'open-in-browser': {
        const port = state.result?.port;
        if (port) openExternal(browserUrlFor(`http://localhost:${port}`));
        break;
      }
      case 'quit':
        app.quit();
        break;
      default:
        break;
    }
  };

  // -------------------------------------------------------------------------
  // App events.

  app.on('second-instance', (_event, _argv, _cwd, data) => {
    const action = data && typeof data === 'object' ? data.action : null;
    if (E2E && EXTERNAL_ACTIONS.includes(action)) {
      log(`e2e-action ${action}`);
      runAction(action);
      return;
    }
    let win = targetWindow();
    // The launch window the opening has not shown yet (opacity 0 before the
    // first frame, or hidden after an early overlay failure) stays unseen:
    // the launcher, if one is up, comes forward instead.
    if (
      win &&
      win === state.mainWindow &&
      state.intro &&
      !state.intro.isWindowShown()
    )
      win = null;
    win ??=
      state.launcher && !state.launcher.isDestroyed() ? state.launcher : null;
    if (win) {
      if (win.isMinimized()) win.restore();
      showWindow(win, E2E);
      if (!E2E) win.focus();
    }
  });

  app.on('window-all-closed', () => app.quit());
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => app.quit());
  app.on('before-quit', () => {
    // The song ends at once with the app (SPEC 17.2 point 10).
    state.song?.quit();
    quitting = true;
  });

  let quitStarted = false;
  app.on('will-quit', (event) => {
    if (quitStarted) return;
    quitStarted = true;
    quitting = true;
    event.preventDefault();
    // Never cleared (D10): if app.exit stalls on a blocked file call (S32),
    // this SIGKILL still ends the app; after a clean exit it dies with it.
    setTimeout(() => {
      log('quit forced');
      process.kill(process.pid, 'SIGKILL');
    }, QUIT_LIMIT_MS);
    (async () => {
      stopPolling();
      try {
        session.defaultSession.flushStorageData();
      } catch {
        // nothing to flush
      }
      saveWindowState();
      try {
        await state.supervisor?.stop();
      } catch {
        // the supervisor has sent its SIGKILL
      }
      log('quit');
      app.exit(0);
    })();
  });

  // -------------------------------------------------------------------------
  // 3. On `ready`.

  app
    .whenReady()
    .then(async () => {
      // The app is dark everywhere: its window frames, menus and sheets ask
      // macOS for the dark appearance too, before the first window (SPEC 13.3
      // point 16). The page has no rule that follows the system's appearance
      // (it declares no colour scheme: src/ui/styles/kit.css), so only the
      // window frame, the app's own menus and its sheets change.
      nativeTheme.themeSource = 'dark';
      const secretNames = unpacked(
        path.join(appPath, 'src/server/secretNames.mjs'),
      );
      const { isSecretName } = await import(pathToFileURL(secretNames).href);
      redact = createRedactor(isSecretName);
      try {
        const outputMask = unpacked(
          path.join(appPath, 'src/server/outputMask.mjs'),
        );
        const { collectSecretValues, maskValues } = await import(
          pathToFileURL(outputMask).href
        );
        diagnosticsRedact = (line) =>
          redact(maskValues(String(line), collectSecretValues(process.env)));
      } catch {
        // An extra must not stop the app: Copy Diagnostics copies nothing
        // and says so (noted below, once the log is open).
        diagnosticsRedact = null;
      }
      const logsDir = app.getPath('logs');
      desktopLog = createRotatingLog({
        file: path.join(logsDir, 'desktop.log'),
        maxBytes: 1024 * 1024,
        keep: 3,
      });
      serverLog = createRotatingLog({ file: path.join(logsDir, 'server.log') });
      log(
        `app pid=${process.pid} version=${app.getVersion()} packaged=${app.isPackaged}`,
      );
      const settingsCopyLine = describeSettingsCopy(settingsCopy);
      if (settingsCopyLine) log(settingsCopyLine);
      if (!diagnosticsRedact)
        log('note diagnostics-unavailable reason=mask-not-loaded');

      const grants = createUsbGrantStore({
        load: () => readText(userFile('usb-grants.json')),
        save: (text) => {
          writeText(userFile('usb-grants.json'), text);
        },
        onError: (error) => log(`usb-grants-error ${error?.message ?? error}`),
      });

      if (INTRO) loadIntroPrefs();
      rebuildMenu();
      setAbout();
      installContentsHandlers(app, {
        getAppOrigin: appOrigin,
        openExternal,
        // A window the page opens itself (window.open of the app's own
        // address) runs in the opener's renderer process: Electron does not
        // start a new one, so these options' arguments (`page` below) do not
        // reach its preload, and it keeps the opener's data-mx-shell value,
        // `overlay` in the launch window. It still shows only the short
        // loading page: the session storage it gets from its opener says
        // that the opening has already played in this session (the e2e
        // check intro.second-window pins it; the breaker, SPEC 15 point 15).
        newWindowOptions: () => ({
          backgroundColor: BACKGROUND_COLOR,
          // While the opening is on the page's own windows say 'page'.
          webPreferences: appWebPreferences(appPath, INTRO ? 'page' : null),
          // A test run shows the page's own windows inactive (showWindow).
          ...(E2E ? { show: false } : {}),
        }),
        onAppWindowCreated: (win) => {
          if (E2E) showWindow(win, E2E);
          if (!appOrigin()) return;
          win.webContents.setVisualZoomLevelLimits(1, 3).catch(() => {});
          adoptAppWindow(win);
        },
        contextActions: (contents) => ({
          // A link of the app itself opens the short loading page in the
          // browser, like Help → Open in Browser (SPEC 13.3 point 19).
          'open-link-in-browser': (url) =>
            openExternal(browserLinkFor(url, appOrigin())),
          'copy-link': (url) => {
            if (E2E) log('note copy-link');
            else clipboard.writeText(String(url));
          },
          'inspect-element': (x, y) => {
            if (!contents.isDestroyed()) contents.inspectElement(x, y);
          },
        }),
        log,
      });
      installSessionHandlers(session.defaultSession, {
        getAppOrigin: appOrigin,
        grants,
        e2e: E2E,
        fakeMedia: app.commandLine.hasSwitch(
          'use-fake-device-for-media-stream',
        ),
        log,
        showMessage,
        openSystemUrl,
        downloadFolder: () => {
          const override = process.env.GEV_DESKTOP_DOWNLOAD_DIR;
          if (typeof override === 'string' && path.isAbsolute(override))
            return { dir: override, dialogDefault: override };
          if (E2E)
            return {
              dir: path.join(userDataDir(), 'downloads'),
              dialogDefault: '',
            };
          return { dir: null, dialogDefault: app.getPath('downloads') };
        },
      });
      installPromptIpc(ipcMain, {
        getAppOrigin: appOrigin,
        openSheet: sheet,
        log,
      });

      // The opening's launch window, else today's launcher (SPEC 6).
      if (INTRO) prepareIntroWindow();
      else showLauncher();
      await startSequence();
    })
    .catch((error) => {
      log(`fatal ${error?.message ?? error}`);
      try {
        dialog.showErrorBox(
          APP_NAME,
          'Mixantir could not start. The details are in its log folder.',
        );
      } catch {
        // no screen to show it on
      }
      app.exit(1);
    });
}
