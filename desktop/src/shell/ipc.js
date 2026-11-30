// The page's prompt() request and the launcher's actions (D12, T12).
import { BrowserWindow } from 'electron';

import {
  isTrustedPromptSender,
  normalizePromptRequest,
} from '../core/promptRequest.js';
import { fromMainFrame } from './windows.js';

/** The only actions the launcher page may send; anything else is ignored. */
export const LAUNCHER_ACTIONS = Object.freeze([
  'retry',
  'choose-folder',
  'open-logs',
  'open-project',
  'open-privacy-settings',
  'open-in-browser',
  'quit',
]);

/**
 * Answers the app page's synchronous `gev-desktop:prompt` request with the
 * text sheet. The page is always released: every path sets a return value
 * exactly once.
 * @param {import('electron').IpcMain} ipcMain
 * @param {{ getAppOrigin: () => string|null,
 *   openSheet: (parent: import('electron').BrowserWindow, options: object) => Promise<string|null>,
 *   log: (text: string) => void }} ctx
 */
export function installPromptIpc(ipcMain, ctx) {
  ipcMain.on('gev-desktop:prompt', async (event, payload) => {
    let answered = false;
    const answer = (value) => {
      if (answered) return;
      answered = true;
      try {
        event.returnValue = typeof value === 'string' ? value : null;
      } catch {
        // the page is gone
      }
    };
    try {
      let frame = null;
      try {
        frame = event.senderFrame;
      } catch {
        frame = null;
      }
      if (!frame) {
        answer(null);
        return;
      }
      const trusted = isTrustedPromptSender(
        {
          frameUrl: frame.url,
          isMainFrame: fromMainFrame(event, event.sender),
        },
        ctx.getAppOrigin(),
      );
      const parent = trusted
        ? BrowserWindow.fromWebContents(event.sender)
        : null;
      if (!parent) {
        answer(null);
        return;
      }
      answer(
        await ctx.openSheet(parent, {
          title: 'Mixantir',
          ...normalizePromptRequest(payload),
        }),
      );
    } catch (error) {
      ctx.log(`prompt-error ${error?.message ?? error}`);
      answer(null);
    }
  });
}

/**
 * Listens to the launcher window's main frame: its first request for the
 * state, and its button actions.
 * @param {import('electron').BrowserWindow} launcher
 * `isOwnPage`, when given, must be true before the state is sent (T16: the
 * server log window sends it only to the launcher page).
 * @param {{ getState: () => object, onAction: (name: string) => void, isOwnPage?: () => boolean }} ctx
 */
export function wireLauncherIpc(launcher, ctx) {
  const contents = launcher.webContents;
  contents.ipc.on('gev-desktop:launcher-hello', (event) => {
    if (!fromMainFrame(event, contents)) return;
    if (ctx.isOwnPage && !ctx.isOwnPage()) return;
    contents.send('gev-desktop:launcher-state', ctx.getState());
  });
  contents.ipc.on('gev-desktop:launcher-action', (event, name) => {
    if (!fromMainFrame(event, contents)) return;
    if (typeof name !== 'string' || !LAUNCHER_ACTIONS.includes(name)) return;
    ctx.onAction(name);
  });
  contents.on('did-finish-load', () => {
    if (ctx.isOwnPage && !ctx.isOwnPage()) return;
    contents.send('gev-desktop:launcher-state', ctx.getState());
  });
}
