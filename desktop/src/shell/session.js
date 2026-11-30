// Installs the navigation, window-open, permission, USB and download handlers
// (D13, D14, D15, D18, T12). Every decision is a call into src/core; this file
// only connects those decisions to Electron.
import fs from 'node:fs';
import path from 'node:path';

import { BrowserWindow, Menu, systemPreferences, webContents } from 'electron';

import { buildContextMenuTemplate } from '../core/contextMenu.js';
import { isIntroPageUrl } from '../core/introMessages.js';
import { classifyNavigation, classifyWindowOpen } from '../core/navigation.js';
import {
  decideDevicePermission,
  decidePermissionCheck,
  decidePermissionRequest,
} from '../core/permissions.js';
import { chooserItems } from '../core/usbGrants.js';
import { isPinnedContents } from './pinnedContents.js';

export const LOCATION_NOTE =
  'Location in this app needs a Google location key (GOOGLE_API_KEY), which is not set. If no position arrives, use Help → Open in Browser for this button.';
export const MICROPHONE_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

const MAX_USB_CHOICES = 6;

function protocolOf(url) {
  try {
    return new URL(url).protocol;
  } catch {
    return 'invalid';
  }
}

function windowOf(contents) {
  try {
    return contents ? BrowserWindow.fromWebContents(contents) : null;
  } catch {
    return null;
  }
}

/** A download's file name without any folder part. */
export function safeFileName(name) {
  const base = path.basename(String(name ?? ''));
  return base === '' || base === '.' || base === '..' ? 'download' : base;
}

/**
 * Handlers for every web contents (`app.on('web-contents-created')`).
 * @param {import('electron').App} app
 * @param {{
 *   getAppOrigin: () => string|null,
 *   openExternal: (url: string) => void,
 *   newWindowOptions: () => object,
 *   onAppWindowCreated: (win: import('electron').BrowserWindow) => void,
 *   contextActions: (contents: import('electron').WebContents) => Record<string, Function>,
 *   log: (text: string) => void,
 * }} ctx
 */
export function installContentsHandlers(app, ctx) {
  app.on('web-contents-created', (_event, contents) => {
    const guard = (event, legacyUrl, legacyMainFrame) => {
      const url = event?.url ?? legacyUrl;
      // The launch overlay stays on its page: denied, and never handed to
      // the default browser (src/shell/pinnedContents.js).
      if (isPinnedContents(contents)) {
        event.preventDefault();
        ctx.log(`navigation-denied pinned ${protocolOf(url)}`);
        return;
      }
      const isMainFrame = event?.isMainFrame ?? legacyMainFrame;
      if (isMainFrame === false) return; // frames are the web app's own (D13)
      const kind = classifyNavigation(url, ctx.getAppOrigin());
      if (kind === 'app') return;
      event.preventDefault();
      if (kind === 'external') ctx.openExternal(url);
      else ctx.log(`navigation-denied ${protocolOf(url)}`);
    };
    contents.on('will-navigate', (event, url, _inPlace, isMainFrame) =>
      guard(event, url, isMainFrame),
    );
    contents.on('will-redirect', (event, url, _inPlace, isMainFrame) =>
      guard(event, url, isMainFrame),
    );

    contents.setWindowOpenHandler(({ url }) => {
      if (isPinnedContents(contents)) return { action: 'deny' };
      const kind = classifyWindowOpen(url, ctx.getAppOrigin());
      if (kind === 'app-window') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: ctx.newWindowOptions(),
        };
      }
      if (kind === 'external') ctx.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('did-create-window', (win) => {
      try {
        ctx.onAppWindowCreated(win);
      } catch (error) {
        ctx.log(`window-error ${error?.message ?? error}`);
      }
    });

    contents.on('will-attach-webview', (event) => event.preventDefault());

    contents.on('context-menu', (_event, params) => {
      // The launch overlay has no context menu (SPEC 11 point 20).
      if (isPinnedContents(contents) || isIntroPageUrl(contents.getURL()))
        return;
      try {
        const template = buildContextMenuTemplate(
          params,
          ctx.contextActions(contents),
        );
        const win = windowOf(contents);
        Menu.buildFromTemplate(template).popup(win ? { window: win } : {});
      } catch (error) {
        ctx.log(`context-menu-error ${error?.message ?? error}`);
      }
    });
  });
}

/**
 * Permission, USB and download handlers on a session (D14, D15, D18, C2).
 * @param {import('electron').Session} ses
 * @param {{
 *   getAppOrigin: () => string|null,
 *   grants: { has: Function, add: Function },
 *   e2e: boolean,
 *   fakeMedia: boolean,
 *   log: (text: string) => void,
 *   showMessage: (win: import('electron').BrowserWindow|null, options: object) => Promise<{ response: number }>,
 *   openSystemUrl: (url: string) => void,
 *   downloadFolder: () => { dir: string|null, dialogDefault: string },
 *   env?: Record<string, string|undefined>,
 * }} ctx
 */
export function installSessionHandlers(ses, ctx) {
  const env = ctx.env ?? process.env;
  let microphoneNoteShown = false;
  let locationNoteShown = false;

  const microphoneOff = (win) => {
    if (microphoneNoteShown) return;
    microphoneNoteShown = true;
    if (ctx.e2e) {
      ctx.log('note microphone-off');
      return;
    }
    ctx
      .showMessage(win, {
        type: 'info',
        message: 'Microphone access is switched off for Mixantir',
        detail:
          'Voice needs the microphone. Switch on Mixantir in System Settings → Privacy & Security → Microphone.',
        buttons: ['Open Privacy Settings', 'Close'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) ctx.openSystemUrl(MICROPHONE_PRIVACY_URL);
      })
      .catch(() => {});
  };

  const locationNote = (win) => {
    if (locationNoteShown) return;
    locationNoteShown = true;
    if (ctx.e2e) {
      ctx.log('note location-key-not-set');
      return;
    }
    ctx
      .showMessage(win, {
        type: 'info',
        message: LOCATION_NOTE,
        buttons: ['OK'],
      })
      .catch(() => {});
  };

  const askMicrophone = (win, answer) => {
    let status;
    try {
      status = systemPreferences.getMediaAccessStatus('microphone');
    } catch {
      status = 'not-determined';
    }
    if (status === 'granted') {
      answer(true);
    } else if (status === 'not-determined') {
      systemPreferences
        .askForMediaAccess('microphone')
        .then((granted) => {
          if (granted !== true) ctx.log('note microphone-refused');
          answer(granted === true);
        })
        .catch(() => answer(false));
    } else {
      answer(false);
      microphoneOff(win);
    }
  };

  ses.setPermissionRequestHandler(
    (contents, permission, callback, details = {}) => {
      let answered = false;
      const answer = (value) => {
        if (answered) return;
        answered = true;
        try {
          callback(value === true);
        } catch {
          // the request is gone
        }
      };
      try {
        const allowed = decidePermissionRequest(
          {
            permission,
            requestingUrl: details?.requestingUrl,
            mediaTypes: details?.mediaTypes,
            externalURL: details?.externalURL,
          },
          { appOrigin: ctx.getAppOrigin() },
        );
        if (!allowed) {
          answer(false);
          return;
        }
        const win = windowOf(contents);
        if (
          permission === 'media' &&
          process.platform === 'darwin' &&
          !ctx.fakeMedia
        ) {
          askMicrophone(win, answer);
          return;
        }
        if (permission === 'geolocation' && !env.GOOGLE_API_KEY) {
          locationNote(win);
        }
        answer(true);
      } catch {
        answer(false);
      }
    },
  );

  ses.setPermissionCheckHandler(
    (_contents, permission, requestingOrigin, details = {}) => {
      try {
        return decidePermissionCheck(
          { permission, requestingOrigin, mediaType: details?.mediaType },
          { appOrigin: ctx.getAppOrigin() },
        );
      } catch {
        return false;
      }
    },
  );

  ses.setDevicePermissionHandler((details) => {
    try {
      return decideDevicePermission(details, {
        appOrigin: ctx.getAppOrigin(),
        grants: ctx.grants,
      });
    } catch {
      return false;
    }
  });

  ses.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    let done = false;
    const answer = (deviceId) => {
      if (done) return;
      done = true;
      try {
        if (deviceId) callback(deviceId);
        else callback();
      } catch {
        // the request is gone
      }
    };
    const list = Array.isArray(details?.deviceList) ? details.deviceList : [];
    const items = chooserItems(list).slice(0, MAX_USB_CHOICES);
    if (ctx.e2e) {
      ctx.log(`note usb-chooser devices=${items.length}`);
      answer();
      return;
    }
    let win = null;
    try {
      win = details?.frame
        ? windowOf(webContents.fromFrame(details.frame))
        : null;
    } catch {
      win = null;
    }
    win ??= BrowserWindow.getFocusedWindow();
    if (items.length === 0) {
      ctx
        .showMessage(win, {
          type: 'info',
          message:
            'No compatible USB device was found. Plug in your radio receiver and try again.',
          buttons: ['OK'],
        })
        .catch(() => {})
        .finally(() => answer());
      return;
    }
    ctx
      .showMessage(win, {
        type: 'question',
        message: 'Mixantir wants to connect to a USB device',
        buttons: [...items.map((item) => item.label), 'Cancel'],
        cancelId: items.length,
        defaultId: items.length,
      })
      .then(({ response }) => {
        const item = items[response];
        if (!item) {
          answer();
          return;
        }
        const device = list.find((entry) => entry?.deviceId === item.deviceId);
        const origin = ctx.getAppOrigin();
        if (device && origin) ctx.grants.add(origin, device);
        answer(item.deviceId);
      })
      .catch(() => answer());
  });

  ses.on('will-download', (_event, item) => {
    try {
      const name = safeFileName(item.getFilename());
      const { dir, dialogDefault } = ctx.downloadFolder();
      if (dir) {
        try {
          fs.mkdirSync(dir, { recursive: true });
        } catch {
          // setSavePath reports the failure through the item
        }
        item.setSavePath(path.join(dir, name));
        ctx.log(`download ${name}`);
      } else {
        item.setSaveDialogOptions({
          defaultPath: path.join(dialogDefault, name),
        });
      }
    } catch (error) {
      ctx.log(`download-error ${error?.message ?? error}`);
    }
  });
}
