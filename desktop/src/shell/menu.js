// Builds the Electron menus from the templates of src/core and holds the menu
// actions (D25, T12). The same functions run for an action an end-to-end test
// requests from outside (`--gev-desktop-action=<id>`).
import { Menu } from 'electron';

import { buildMenuTemplate } from '../core/menuTemplate.js';
import {
  browserUrlFor,
  resolveAppLink,
  withSetupParam,
} from '../core/navigation.js';
import { createSetupStripper } from '../core/setupStrip.js';

export const OPEN_LINK_MESSAGE =
  'Paste a Mixantir link, for example one copied with the Share button.';
export const NOT_A_LINK = 'That is not a Mixantir link.';

const APP_NAME = 'Mixantir';

function setEnabled(template, id, enabled) {
  for (const entry of template) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.id === id) entry.enabled = enabled;
    if (Array.isArray(entry.submenu)) setEnabled(entry.submenu, id, enabled);
  }
}

/**
 * Builds and installs the application menu. Open Project Folder is disabled
 * while the folder is unknown. `intro` (only while the opening is on) adds
 * the opening's items below Settings….
 * @param {{ mode: 'starting'|'owned'|'attached', fallbackPort: number|null,
 *   projectRootKnown: boolean, intro?: { video: boolean, sound: boolean, skip: boolean }|null,
 *   actions: Record<string, Function> }} options
 * @returns {import('electron').Menu} the menu now installed
 */
export function installApplicationMenu({
  mode,
  fallbackPort,
  projectRootKnown,
  intro = null,
  actions,
}) {
  const template = buildMenuTemplate({
    appName: APP_NAME,
    mode,
    fallbackPort,
    extras: true,
    ...(intro ? { intro } : {}),
    actions,
  });
  setEnabled(template, 'open-project-folder', projectRootKnown === true);
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return menu;
}

/**
 * The menu actions.
 * @param {{
 *   e2e: boolean,
 *   log: (text: string) => void,
 *   appOrigin: () => string|null,
 *   targetWindow: (win?: import('electron').BrowserWindow) => import('electron').BrowserWindow|null,
 *   openTextSheet: (parent: import('electron').BrowserWindow, options: object) => Promise<string|null>,
 *   openExternal: (url: string) => void,
 *   openPath: (target: string, note: string) => void,
 *   readClipboardText: () => string,
 *   session: () => import('electron').Session,
 *   logsPath: () => string,
 *   projectRoot: () => string|null,
 *   notice: () => string|null,
 *   restartServer: () => void,
 *   showMessage: (win: import('electron').BrowserWindow|null, options: object) => Promise<unknown>,
 *   setupStripper?: ReturnType<typeof createSetupStripper>,
 *   showServerLog: (win?: import('electron').BrowserWindow) => void,
 *   copyDiagnostics: (win?: import('electron').BrowserWindow) => Promise<unknown>|void,
 * }} ctx
 * @returns {Record<string, Function>}
 */
export function createMenuActions(ctx) {
  // D25 and F23: the one stripper of the session, shared with the reopen
  // after a server restart (main.js) so only one removal is pending.
  const { stripSetupLater } =
    ctx.setupStripper ??
    createSetupStripper({ session: ctx.session, log: ctx.log });

  return {
    settings(_item, win) {
      const target = ctx.targetWindow(win);
      const origin = ctx.appOrigin();
      if (!target || !origin) return;
      const url = withSetupParam(target.webContents.getURL());
      if (url === null) return;
      stripSetupLater(target, origin);
      target.loadURL(url).catch(() => {});
    },

    async 'open-link'(_item, win) {
      const parent = ctx.targetWindow(win);
      const origin = ctx.appOrigin();
      if (!parent || !origin) return;
      let defaultValue = '';
      if (!ctx.e2e) {
        try {
          const text = String(ctx.readClipboardText() ?? '').trim();
          if (resolveAppLink(text, { appOrigin: origin }).ok)
            defaultValue = text;
        } catch {
          defaultValue = '';
        }
      }
      const text = await ctx.openTextSheet(parent, {
        title: 'Open Link',
        message: OPEN_LINK_MESSAGE,
        okLabel: 'Open',
        defaultValue,
        validate: (value) =>
          resolveAppLink(value, { appOrigin: ctx.appOrigin() ?? origin }).ok
            ? null
            : NOT_A_LINK,
      });
      if (text === null || parent.isDestroyed()) return;
      const link = resolveAppLink(text, {
        appOrigin: ctx.appOrigin() ?? origin,
      });
      if (!link.ok) return;
      ctx.log(`open-link ${link.url}`);
      parent.loadURL(link.url).catch(() => {});
    },

    home(_item, win) {
      const target = ctx.targetWindow(win);
      const origin = ctx.appOrigin();
      if (!target || !origin) return;
      target.loadURL(`${origin}/`).catch(() => {});
    },

    back(_item, win) {
      const history = ctx.targetWindow(win)?.webContents?.navigationHistory;
      if (history?.canGoBack()) history.goBack();
    },

    forward(_item, win) {
      const history = ctx.targetWindow(win)?.webContents?.navigationHistory;
      if (history?.canGoForward()) history.goForward();
    },

    'open-logs-folder'() {
      ctx.openPath(ctx.logsPath(), 'open-logs-folder');
    },

    'open-project-folder'() {
      const root = ctx.projectRoot();
      if (root) ctx.openPath(root, 'open-project-folder');
    },

    'open-in-browser'() {
      const origin = ctx.appOrigin();
      // The short loading page in the browser (SPEC 11 point 17).
      if (origin) ctx.openExternal(browserUrlFor(origin));
    },

    'restart-server'() {
      ctx.restartServer();
    },

    // T16: the server's log in a window that follows it.
    'show-server-log'(_item, win) {
      ctx.showServerLog(win);
    },

    // T16: a short, key-free description of the app on the clipboard.
    'copy-diagnostics'(_item, win) {
      return ctx.copyDiagnostics(win);
    },

    'why-port'(_item, win) {
      const notice = ctx.notice();
      if (!notice) return;
      if (ctx.e2e) {
        ctx.log('note why-port');
        return;
      }
      ctx
        .showMessage(ctx.targetWindow(win), {
          type: 'info',
          message: notice,
          buttons: ['OK'],
        })
        .catch(() => {});
    },
  };
}
