// The kinds of window (D11, T12): the app window on the server's origin, the
// launcher window (splash and error screen), the server log window (the
// launcher page in its log view, T16), and the small text sheet that stands
// in for the page's prompt() and for Open Link… (D12, D25). All of them use
// the same hardened web preferences; the app window alone differs in one
// thing, its page may play sound without a click (appWebPreferences).
import path from 'node:path';

import { BrowserWindow } from 'electron';

import { shellArgument } from '../core/introMessages.js';
import { AUTOPLAY_WITHOUT_GESTURE } from './intro.js';

/** The page's own background colour (the project's index.html). */
export const BACKGROUND_COLOR = '#0a0a0f';

const APP_NAME = 'Mixantir';
const LOG_SHOW_DELAY_MS = 80;
const LOG_SHOW_FALLBACK_MS = 3000;

/**
 * Shows a window. A quiet window (a test run, GEV_DESKTOP_E2E=1) appears
 * without taking the keyboard focus and without bringing the app to the
 * front: the Mac may be in use while the tests run.
 * @param {import('electron').BrowserWindow} win
 * @param {boolean} [quiet]
 */
export function showWindow(win, quiet = false) {
  if (quiet) win.showInactive();
  else win.show();
}

/**
 * The hardened web preferences every window uses (T12), with its preload.
 * A new object each time, so no window can change another's.
 * @param {string} preload absolute path of the preload script
 * @returns {object}
 */
export function hardenedWebPreferences(preload) {
  return {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
    navigateOnDragDrop: false,
    autoplayPolicy: 'document-user-activation-required',
    preload,
  };
}

/**
 * The web preferences of an app window: the hardened set with the preload
 * that gives the page `window.prompt` (D12), and one difference: autoplay
 * without a gesture, so the page may sound before the first click (Jarvis
 * greets by voice at every start, SPEC 24.3 decision 6). The launcher, the
 * server log window and the text sheet keep the hardened rule. With `shell`
 * (only while the opening is on, SPEC 6) the preload also gets
 * `--mx-shell=<shell>`, which it writes into the page's data-mx-shell;
 * without it the result is exactly the one-argument set.
 * @param {string} appPath `app.getAppPath()`
 * @param {'overlay'|'page'|'off'|null} [shell]
 * @returns {object}
 */
export function appWebPreferences(appPath, shell = null) {
  const preferences = {
    ...hardenedWebPreferences(path.join(appPath, 'src/preload/appPreload.cjs')),
    autoplayPolicy: AUTOPLAY_WITHOUT_GESTURE,
  };
  if (shell === null || shell === undefined) return preferences;
  return { ...preferences, additionalArguments: [shellArgument(shell)] };
}

/**
 * Creates the app window, hidden; the caller loads the address and shows it
 * on `ready-to-show`. The launch window of the opening has a black
 * background and the shell value 'overlay' (src/shell/intro.js shows it).
 * @param {{ appPath: string, bounds: { x?: number, y?: number, width: number, height: number },
 *   backgroundColor?: string, shell?: 'overlay'|'page'|'off'|null }} options
 * @returns {import('electron').BrowserWindow}
 */
export function createAppWindow({
  appPath,
  bounds,
  backgroundColor = BACKGROUND_COLOR,
  shell = null,
}) {
  const position =
    Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y)
      ? { x: bounds.x, y: bounds.y }
      : {};
  const win = new BrowserWindow({
    ...position,
    width: bounds?.width ?? 1440,
    height: bounds?.height ?? 900,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: APP_NAME,
    backgroundColor,
    webPreferences: appWebPreferences(appPath, shell),
  });
  win.webContents.setVisualZoomLevelLimits(1, 3).catch(() => {});
  return win;
}

/**
 * Creates the launcher window and loads its page. It shows itself once the
 * page has painted (inactive when `quiet`, see showWindow).
 * @param {{ appPath: string, quiet?: boolean }} options
 * @returns {import('electron').BrowserWindow}
 */
export function createLauncherWindow({ appPath, quiet = false }) {
  const win = new BrowserWindow({
    width: 560,
    height: 420,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: APP_NAME,
    backgroundColor: BACKGROUND_COLOR,
    webPreferences: hardenedWebPreferences(
      path.join(appPath, 'src/preload/launcherPreload.cjs'),
    ),
  });
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) showWindow(win, quiet);
  });
  win.loadFile(path.join(appPath, 'src/ui/launcher.html')).catch(() => {});
  return win;
}

/**
 * Creates the server log window (T16): a child of the app window that loads
 * the launcher page, which the caller puts in the view `log`. It shows
 * itself once the page has painted (inactive when `quiet`, see showWindow).
 * @param {{ appPath: string, parent: import('electron').BrowserWindow|null, quiet?: boolean }} options
 * @returns {import('electron').BrowserWindow}
 */
export function createServerLogWindow({ appPath, parent, quiet = false }) {
  const win = new BrowserWindow({
    ...(parent && !parent.isDestroyed() ? { parent } : {}),
    width: 760,
    height: 520,
    minWidth: 420,
    minHeight: 240,
    fullscreenable: false,
    show: false,
    title: `${APP_NAME} Server Log`,
    backgroundColor: BACKGROUND_COLOR,
    webPreferences: hardenedWebPreferences(
      path.join(appPath, 'src/preload/launcherPreload.cjs'),
    ),
  });
  // Pinned to its own page: it lives beside the web app for the whole
  // session and is sent the log, so it may hold nothing else (the shared
  // guard would let it navigate to the app's origin).
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The page starts as the splash and becomes the log view when its state
  // arrives, which is sent on did-finish-load: show the window only after
  // that and its first paint, so the splash never flashes in it.
  let painted = false;
  let loaded = false;
  const showWhenReady = () => {
    if (!painted || !loaded) return;
    setTimeout(() => {
      if (!win.isDestroyed() && !win.isVisible()) showWindow(win, quiet);
    }, LOG_SHOW_DELAY_MS);
  };
  win.once('ready-to-show', () => {
    painted = true;
    showWhenReady();
  });
  win.webContents.once('did-finish-load', () => {
    loaded = true;
    showWhenReady();
  });
  // A page that never loads still gets its window, after a moment.
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) showWindow(win, quiet);
  }, LOG_SHOW_FALLBACK_MS);
  win.loadFile(path.join(appPath, 'src/ui/launcher.html')).catch(() => {});
  return win;
}

/**
 * True when an IPC event came from the main frame of `contents`.
 * @param {import('electron').IpcMainEvent} event
 * @param {import('electron').WebContents} contents
 * @returns {boolean}
 */
export function fromMainFrame(event, contents) {
  try {
    const frame = event.senderFrame;
    const main = contents.mainFrame;
    if (!frame || !main) return false;
    return (
      frame === main ||
      (frame.processId === main.processId && frame.routingId === main.routingId)
    );
  } catch {
    return false;
  }
}

const VALIDATE_FAILED = 'That text could not be checked. Try again.';

/**
 * Opens the one-field text sheet as a modal child of `parentWindow`.
 * The promise settles exactly once: with the text on a valid submit; with
 * null on Cancel, Escape or close of the sheet, when its page fails to load,
 * when its renderer is gone, and when the parent window closes (D29).
 * @param {import('electron').BrowserWindow|null} parentWindow
 * @param {{ title?: string, message?: string, defaultValue?: string, okLabel?: string,
 *   validate?: ((text: string) => string|null)|null }} options
 * @param {{ appPath: string, onOpen?: () => void, onSettle?: () => void }} context
 * @returns {Promise<string|null>}
 */
export function openTextSheet(
  parentWindow,
  {
    title = APP_NAME,
    message = '',
    defaultValue = '',
    okLabel = 'OK',
    validate = null,
  } = {},
  { appPath, onOpen = null, onSettle = null } = {},
) {
  return new Promise((resolve) => {
    if (!parentWindow || parentWindow.isDestroyed()) {
      resolve(null);
      return;
    }
    let settled = false;
    let sheet = null;
    const cleanups = [];

    const settle = (value) => {
      if (settled) return;
      settled = true;
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          // best effort
        }
      }
      try {
        if (sheet && !sheet.isDestroyed()) sheet.destroy();
      } catch {
        // already gone
      }
      try {
        onSettle?.();
      } catch {
        // a faulty listener must not keep the page blocked
      }
      resolve(value);
    };

    try {
      sheet = new BrowserWindow({
        parent: parentWindow,
        modal: true,
        width: 420,
        height: 190,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        title: String(title),
        backgroundColor: BACKGROUND_COLOR,
        webPreferences: hardenedWebPreferences(
          path.join(appPath, 'src/preload/promptPreload.cjs'),
        ),
      });
    } catch {
      resolve(null);
      return;
    }
    try {
      onOpen?.();
    } catch {
      // ignored
    }

    const onParentClosed = () => settle(null);
    parentWindow.once('closed', onParentClosed);
    cleanups.push(() => parentWindow.removeListener('closed', onParentClosed));

    const contents = sheet.webContents;
    const init = {
      title: String(title),
      message: String(message ?? ''),
      defaultValue: String(defaultValue ?? ''),
      okLabel: String(okLabel ?? 'OK'),
    };
    const show = () => {
      if (!settled && sheet && !sheet.isDestroyed() && !sheet.isVisible()) {
        sheet.show();
      }
    };

    contents.on('did-finish-load', () => {
      if (settled) return;
      contents.send('gev-desktop:sheet-init', init);
      show();
    });
    contents.on(
      'did-fail-load',
      (_event, errorCode, _description, _url, isMainFrame) => {
        if (isMainFrame && errorCode !== -3) settle(null);
      },
    );
    contents.on('render-process-gone', () => settle(null));
    contents.on('destroyed', () => settle(null));
    sheet.once('ready-to-show', show);
    sheet.on('closed', () => settle(null));

    contents.ipc.on('gev-desktop:sheet-submit', (event, text) => {
      if (settled || !fromMainFrame(event, contents)) return;
      const value = typeof text === 'string' ? text : '';
      let problem = null;
      if (typeof validate === 'function') {
        try {
          problem = validate(value);
        } catch {
          problem = VALIDATE_FAILED;
        }
      }
      if (typeof problem === 'string' && problem !== '') {
        contents.send('gev-desktop:sheet-error', problem);
        return;
      }
      settle(value);
    });
    contents.ipc.on('gev-desktop:sheet-cancel', (event) => {
      if (fromMainFrame(event, contents)) settle(null);
    });

    sheet
      .loadFile(path.join(appPath, 'src/ui/prompt.html'))
      .catch(() => settle(null));
  });
}
