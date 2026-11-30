// Removes `setup=1` from a window's address once the page has read it (D25,
// F23). Shared by Mixantir → Settings… and the reopen after a server
// restart. No Electron import: the session and timers are passed in.
import { STRIP_SETUP_SCRIPT } from './navigation.js';

export const SETUP_SETTLE_MS = 1000;
export const SETUP_FALLBACK_MS = 20_000;

/**
 * @param {{
 *   session: () => { webRequest: { onCompleted: Function } },
 *   log: (text: string) => void,
 *   setTimeout?: typeof setTimeout,
 *   clearTimeout?: typeof clearTimeout,
 *   now?: () => number,
 * }} deps
 * @returns {{ stripSetupLater: (win: { webContents: any }, origin: string) => void, cancel: () => void }}
 */
export function createSetupStripper({
  session,
  log,
  setTimeout: setTimer = setTimeout,
  clearTimeout: clearTimer = clearTimeout,
  now = Date.now,
}) {
  /** The one pending removal of `setup=1` (the session has one listener at most). */
  let pendingSetup = null;

  const cancelPendingSetup = () => {
    if (!pendingSetup) return;
    pendingSetup.cancel();
    pendingSetup = null;
  };

  /**
   * Once the page has read `setup=1` (its own request to /api/setup/status
   * has completed), remove the parameter from its address.
   */
  const stripSetupLater = (win, origin) => {
    cancelPendingSetup();
    const contents = win.webContents;
    const ses = session();
    const startedAt = now();
    const prefix = `${origin}/api/setup/status`;
    let settleTimer = null;
    let fallbackTimer = null;
    let done = false;
    // R23: only the new document's status request counts, not one the old
    // page still had in flight when the new address started loading.
    let committed = false;

    const stopWatching = () => {
      clearTimer(settleTimer);
      clearTimer(fallbackTimer);
      contents.removeListener('did-finish-load', onLoaded);
      contents.removeListener('did-navigate', onNavigated);
      contents.removeListener('destroyed', cancel);
      try {
        ses.webRequest.onCompleted(null);
      } catch {
        // nothing to remove
      }
    };
    const cancel = () => {
      if (done) return;
      done = true;
      stopWatching();
      if (pendingSetup?.cancel === cancel) pendingSetup = null;
    };
    const strip = () => {
      if (done) return;
      cancel();
      if (contents.isDestroyed()) return;
      contents.executeJavaScript(STRIP_SETUP_SCRIPT).catch((error) => {
        log(`setup-strip-error ${error?.message ?? error}`);
      });
    };
    const onNavigated = () => {
      committed = true;
    };
    const onLoaded = () => {
      clearTimer(fallbackTimer);
      fallbackTimer = setTimer(strip, SETUP_FALLBACK_MS);
    };

    try {
      ses.webRequest.onCompleted({ urls: [`${prefix}*`] }, (details) => {
        if (done || !committed || settleTimer !== null) return;
        if (details?.webContentsId !== contents.id) return;
        if (!String(details?.url ?? '').startsWith(prefix)) return;
        if (Number(details?.timestamp) < startedAt) return;
        settleTimer = setTimer(strip, SETUP_SETTLE_MS);
      });
    } catch (error) {
      // Without the listener the 20 s fallback still removes the parameter.
      log(`setup-watch-error ${error?.message ?? error}`);
    }
    contents.once('did-navigate', onNavigated);
    contents.on('did-finish-load', onLoaded);
    contents.once('destroyed', cancel);
    pendingSetup = { cancel };
  };

  return { stripSetupLater, cancel: cancelPendingSetup };
}
