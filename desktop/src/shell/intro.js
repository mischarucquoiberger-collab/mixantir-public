// The launch overlay on the launch window (SPEC 6 and 10): a WebContentsView
// above the window's own page that plays the opening and the loading page
// while the server and the app page start. src/core/introState.js decides;
// this file carries out its effects for one window and turns what Electron
// reports into its events.
//
// The Electron classes and the hardened web preferences come in as
// parameters (WebContentsView, hardenedWebPreferences), so that windows.js
// stays the one place that defines the preferences and this file can be
// tested without Electron.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createStageGate,
  isMainFrameSender,
  isOnOrigin,
  oneLine,
  originOf,
  overlayErrorLine,
  parseOverlayEvent,
} from '../core/introMessages.js';
import {
  acceptsEscape,
  canSkipVideo,
  createIntroState,
  holdsWindow,
  isIntroOver,
  isPageHeld,
  step,
} from '../core/introState.js';
import {
  createSongSession,
  hasSong,
  isSongSounding,
  step as songStep,
} from '../core/songSession.js';
import { pinContents } from './pinnedContents.js';

export const INTRO_EVENT_CHANNEL = 'gev-desktop:intro-event';
export const INTRO_COMMAND_CHANNEL = 'gev-desktop:intro-command';
export const BOOT_CHANNEL = 'gev-desktop:boot';
export const REVEAL_CHANNEL = 'gev-desktop:reveal';

/** The colour of the launch window and the overlay until the handoff. */
export const INTRO_BACKGROUND = '#000000';

const MAX_CONSOLE_LINES = 20;
const CONSOLE_LINE_LENGTH = 300;

/**
 * The relaxed autoplay rule: a page may play sound without a press or a key
 * first. Written here once, the only place in the shell: the overlay and its
 * song pages use it (below), and so do the app's own windows (windows.js
 * appWebPreferences: Jarvis greets by voice at every start, SPEC 24.3
 * decision 6). It lives in this file because this file runs without
 * Electron (the node tests load it); windows.js imports Electron.
 */
export const AUTOPLAY_WITHOUT_GESTURE = 'no-user-gesture-required';

/**
 * The overlay's web preferences: the hardened set with exactly one
 * difference, autoplay without a gesture (the video and the song must start
 * by themselves), and its own preload.
 * @param {(preload: string) => object} hardenedWebPreferences windows.js
 * @param {string} appPath
 * @returns {object}
 */
export function introWebPreferences(hardenedWebPreferences, appPath) {
  return {
    ...hardenedWebPreferences(
      path.join(appPath, 'src/preload/introPreload.cjs'),
    ),
    autoplayPolicy: AUTOPLAY_WITHOUT_GESTURE,
  };
}

/** The overlay page in the app bundle. */
export function introPagePath(appPath) {
  return path.join(appPath, 'src/ui/intro.html');
}

/** The opening video in the app bundle (unpacked in a packaged app). */
export function introVideoPath(appPath) {
  return path.join(appPath, 'generated/intro/media/intro.mp4');
}

/**
 * Where a file of the archive that is kept beside it really lies
 * (asarUnpack): `…/app.asar/x` is `…/app.asar.unpacked/x`. A path outside an
 * archive (the app run from its folder) stays as it is. Electron's file
 * functions answer for `…/app.asar/x` from the archive's listing even when
 * the unpacked file is gone, so a build without its media is recognised
 * only here (SPEC 13.3 point 20d).
 * @param {string} file
 * @returns {string}
 */
export function unpackedPath(file) {
  return String(file).replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`,
  );
}

function defaultNow() {
  return performance.timeOrigin + performance.now();
}

function isEscapeKey(input) {
  return (
    input?.type === 'keyDown' &&
    input.key === 'Escape' &&
    !input.isAutoRepeat &&
    !input.meta &&
    !input.control &&
    !input.alt &&
    !input.shift
  );
}

/**
 * An Escape that the keyboard repeats because it is held down: never a
 * press (SPEC 11 point 58). While Escape is read it is swallowed, so that
 * the overlay page never takes a repeat for a second press that silences
 * the song (SPEC 13.3 point 20a).
 */
function isEscapeRepeat(input) {
  return (
    input?.type === 'keyDown' &&
    input.key === 'Escape' &&
    input.isAutoRepeat === true
  );
}

/**
 * Cmd+R and Shift+Cmd+R (View → Reload and Force Reload): swallowed while
 * the overlay covers the window, so that neither the overlay nor the page
 * under it is reloaded by accident (SPEC 11 point 37).
 */
export function isReloadKey(input) {
  return (
    input?.type === 'keyDown' &&
    typeof input.key === 'string' &&
    input.key.toLowerCase() === 'r' &&
    input.meta === true &&
    !input.control &&
    !input.alt
  );
}

const ZOOM_KEYS = new Set(['=', '+', '-', '_', '0']);

/**
 * Cmd with plus, minus or 0 (View → Zoom In, Zoom Out, Actual Size):
 * swallowed while the overlay covers the window, so that the overlay page
 * is never zoomed by a menu role while it holds the keyboard (DELTAS,
 * 04:51); Chromium would remember that zoom for the page.
 */
export function isZoomKey(input) {
  return (
    input?.type === 'keyDown' &&
    typeof input.key === 'string' &&
    ZOOM_KEYS.has(input.key) &&
    input.meta === true &&
    !input.control &&
    !input.alt
  );
}

/**
 * Puts the launch overlay on `win` and runs it to its end.
 *
 * @param {object} options
 * @param {import('electron').BrowserWindow} options.win the launch window,
 *   created hidden with background INTRO_BACKGROUND and the app preload
 *   argument `--mx-shell=overlay`; nothing loaded in it yet
 * @param {string} options.appPath `app.getAppPath()`
 * @param {typeof import('electron').WebContentsView} options.WebContentsView
 * @param {(preload: string) => object} options.hardenedWebPreferences
 * @param {'video'|'loading'} [options.mode] from Opening Video
 * @param {boolean} [options.sound] from Opening Sound
 * @param {'light'|'dark'} [options.finale] from finaleLight
 * @param {boolean} [options.songEffects] from songEffects (SPEC 12.7)
 * @param {boolean} [options.songContinues] from songContinues
 * @param {string[]} [options.holds] what `play` waits for besides the first
 *   frame: 'folder' (the start's project folder step has answered; the
 *   caller reports it with releaseHold) and 'screen' (a saved full screen
 *   was entered; reported here by `enter-full-screen`)
 * @param {boolean} [options.e2e] an end-to-end run: muted, never focused
 * @param {number} [options.presentDelayMs] show the window this much later
 *   (a test run: a window shown in the very instant the app finishes
 *   starting brings the app to the front); a window the opening has
 *   meanwhile decided to keep hidden is not shown then
 * @param {string} options.normalBackground the window's colour after the handoff
 * @param {number} [options.t0] what `ms=` counts from (default: process start)
 * @param {() => number} [options.now] the clock, same scale as t0
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
 * @param {Partial<import('../core/introState.js').INTRO_LIMITS>} [options.limits]
 * @param {string} [options.introFile] the overlay page (default: the bundled one)
 * @param {(file: string) => boolean} [options.fileExists]
 * @param {ReturnType<typeof createAppSong>|null} [options.songSession] the
 *   app's song after the opening (createAppSong): a song that plays on when
 *   the picture is released goes to it with the overlay's contents (SPEC
 *   17.2 point 6); without one the contents is closed as before
 * @param {{
 *   present?: () => void,
 *   showWindow?: (info: { focus: boolean }) => void,
 *   loadPage: (url: string) => void,
 *   sendToPage?: (value: 'cover'|'go'|'gone') => void,
 *   launcherFallback: (info: { reason: string, hideWindow: boolean }) => void,
 *   launcherDone?: () => void,
 *   log: (text: string) => void,
 *   onEnd?: (info: { reason: string, revealed: boolean, launcher: boolean }) => void,
 *   onPageStage?: (stage: string, load: number) => void,
 *   onChange?: () => void,
 *   onEffect?: (effect: object) => void,
 * }} options.callbacks
 *   onChange: the phase, canSkip() or isPageHeld() changed (the menu);
 *   launcherDone: the page is alive in the shown window, so the launcher
 *   that stood in for the start since launcherFallback goes
 * @returns {{
 *   serverReady: (url: string) => void,
 *   serverFailed: (kind?: string) => void,
 *   pageLoadFailed: () => void,
 *   setSound: (on: boolean) => void,
 *   releaseHold: (name: string) => void,
 *   skip: () => void,
 *   restart: () => void,
 *   canSkip: () => boolean,
 *   isActive: () => boolean,
 *   isOver: () => boolean,
 *   isPageHeld: () => boolean,
 *   isWindowShown: () => boolean,
 *   phase: () => string,
 *   snapshot: () => object,
 *   view: import('electron').WebContentsView,
 *   dispose: () => void,
 * }}
 */
export function createLaunchIntro({
  win,
  appPath,
  WebContentsView,
  hardenedWebPreferences,
  mode = 'video',
  sound = true,
  finale = 'light',
  songEffects = true,
  songContinues = true,
  holds = [],
  e2e = false,
  presentDelayMs = 0,
  normalBackground,
  t0 = performance.timeOrigin,
  now = defaultNow,
  timers = { setTimeout, clearTimeout },
  limits = null,
  introFile = null,
  fileExists = (file) => fs.existsSync(file),
  songSession = null,
  callbacks,
}) {
  const cb = callbacks ?? {};
  const log = (text) => {
    try {
      cb.log?.(text);
    } catch {
      // logging must never stop the overlay
    }
  };
  const call = (name, ...args) => {
    try {
      cb[name]?.(...args);
    } catch (error) {
      log(`intro callback-error ${name} ${error?.message ?? error}`);
    }
  };

  // Without the video file the overlay starts at the logo (SPEC 6). The
  // file beside the archive is the one that counts (SPEC 13.3 point 20d).
  let startMode = mode === 'loading' ? 'loading' : 'video';
  if (
    startMode === 'video' &&
    !fileExists(unpackedPath(introVideoPath(appPath)))
  ) {
    log('intro media-missing file=intro.mp4');
    startMode = 'loading';
  }

  let state = createIntroState({
    mode: startMode,
    sound,
    finale,
    songEffects,
    songContinues,
    e2e,
    t0,
    holds,
    limits,
  });
  const handles = new Map();
  const queue = [];
  let running = false;
  let disposed = false;
  let consoleLines = 0;
  let consoleLeftOut = 0;
  const gate = createStageGate();
  const pageFile = path.resolve(introFile ?? introPagePath(appPath));
  /** True when `url` is this overlay page (query and hash aside). */
  const isOwnPage = (url) => {
    try {
      const parsed = new URL(String(url ?? ''));
      if (parsed.protocol !== 'file:') return false;
      parsed.search = '';
      parsed.hash = '';
      return path.resolve(fileURLToPath(parsed)) === pageFile;
    } catch {
      return false;
    }
  };
  const pageOrigin = () => originOf(state.serverUrl);
  const contents = win.webContents;
  const fitListeners = [];
  const contentsListeners = [];
  let onClosed = null;

  const view = new WebContentsView({
    webPreferences: introWebPreferences(hardenedWebPreferences, appPath),
  });
  const overlay = view.webContents;
  // The shared handlers of session.js deny its navigations without opening
  // anything in the default browser.
  pinContents(overlay);
  const overlayAlive = () => !overlay.isDestroyed();
  const windowAlive = () => !win.isDestroyed();

  // -- effects ---------------------------------------------------------------

  const fit = () => {
    if (!windowAlive() || state.removed) return;
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };

  const removeView = () => {
    // The song fades out after the removal: a hidden page's timers are
    // slowed, which would make its volume ramp step (SPEC 11 point 39).
    if (overlayAlive()) overlay.setBackgroundThrottling(false);
    if (!windowAlive()) return;
    for (const [event, listener] of fitListeners.splice(0))
      win.removeListener(event, listener);
    try {
      win.contentView.removeChildView(view);
    } catch {
      // already gone
    }
  };

  // The keyboard for the page (the `focus-page` effect). webContents.focus()
  // activates the app on macOS (measured in the built app), so the page gets
  // it at once only in a window that is focused; otherwise when the window
  // is next focused, so that Mixantir never jumps in front of the app the
  // person moved to during the opening.
  let pageFocusWaiting = null;
  const focusPage = () => {
    if (!windowAlive() || contents.isDestroyed()) return;
    if (win.isFocused()) {
      contents.focus();
      log('intro focus-page now');
      return;
    }
    if (pageFocusWaiting) return;
    pageFocusWaiting = () => {
      pageFocusWaiting = null;
      if (windowAlive() && !contents.isDestroyed()) contents.focus();
    };
    win.once('focus', pageFocusWaiting);
    log('intro focus-page deferred=window-not-focused');
  };

  // The keyboard for the overlay while it covers the window: the window's
  // own contents has loaded nothing during the video and hears no key
  // (measured: no before-input-event), and a window that becomes key gives
  // the keyboard to that contents. So the overlay takes it, for Escape and
  // the Cmd+R guard. Only in a window that is focused (never activates).
  const focusOverlay = () => {
    if (state.removed || !overlayAlive() || !windowAlive()) return;
    overlay.focus();
  };

  const sendToPage = (value) => {
    if (cb.sendToPage) {
      call('sendToPage', value);
      return;
    }
    if (!windowAlive() || contents.isDestroyed()) return;
    if (!isOnOrigin(contents.getURL(), pageOrigin())) return;
    contents.send(REVEAL_CHANNEL, value);
  };

  const run = (effect) => {
    if (cb.onEffect) call('onEffect', effect);
    switch (effect.type) {
      case 'arm': {
        const old = handles.get(effect.name);
        if (old) timers.clearTimeout(old);
        const { name, id } = effect;
        handles.set(
          name,
          timers.setTimeout(() => {
            handles.delete(name);
            feed({ type: 'timer', name, id });
          }, effect.ms),
        );
        break;
      }
      case 'clear': {
        const old = handles.get(effect.name);
        if (old) timers.clearTimeout(old);
        handles.delete(effect.name);
        break;
      }
      case 'send':
        if (overlayAlive() && isOwnPage(overlay.getURL()))
          overlay.send(INTRO_COMMAND_CHANNEL, effect.command);
        break;
      case 'show-window':
        if (!windowAlive()) break;
        win.setOpacity(1);
        // Hidden by a fallback before it was ever shown: show it now.
        if (!win.isVisible()) {
          if (effect.focus) win.show();
          else win.showInactive();
        }
        if (effect.focus) {
          win.focus();
          focusOverlay();
        }
        call('showWindow', { focus: effect.focus });
        break;
      case 'load-page':
        call('loadPage', effect.url);
        break;
      case 'page-attr':
        sendToPage(effect.value);
        break;
      case 'remove-overlay':
        removeView();
        break;
      case 'focus-page':
        focusPage();
        break;
      case 'close-overlay':
        if (overlayAlive()) overlay.close();
        if (consoleLeftOut > 0) {
          log(`intro console-cut left-out=${consoleLeftOut}`);
          consoleLeftOut = 0;
        }
        break;
      case 'hand-song':
        // The picture is released and the song plays on (SPEC 17.2 point
        // 6): the song session keeps the hidden page alive until its song is
        // over. Without a session the contents is closed as before.
        if (consoleLeftOut > 0) {
          log(`intro console-cut left-out=${consoleLeftOut}`);
          consoleLeftOut = 0;
        }
        if (!overlayAlive()) break;
        if (songSession) songSession.adopt(overlay, effect.song, view);
        else overlay.close();
        break;
      case 'restore-background':
        if (windowAlive()) win.setBackgroundColor(normalBackground);
        break;
      case 'fallback-launcher':
        if (effect.hideWindow && windowAlive()) {
          // Never shown: it waits hidden (not for ready-to-show, which does
          // not come for it) until the page is alive (show-window).
          win.hide();
          win.setOpacity(1);
        }
        call('launcherFallback', {
          reason: effect.reason,
          hideWindow: effect.hideWindow,
        });
        break;
      case 'close-launcher':
        call('launcherDone');
        break;
      case 'set-muted':
        if (overlayAlive()) {
          overlay.setAudioMuted(effect.muted);
          // What Electron now says, so that the log (and the end-to-end
          // check of Opening Sound) shows the contents' own state.
          const now =
            typeof overlay.isAudioMuted === 'function'
              ? overlay.isAudioMuted()
              : effect.muted;
          log(`intro audio muted=${now ? 1 : 0}`);
        }
        break;
      case 'log':
        log(effect.text);
        break;
      case 'ended':
        call('onEnd', {
          reason: effect.reason,
          revealed: effect.revealed,
          launcher: effect.launcher,
        });
        break;
      default:
        break;
    }
  };

  // What the menu shows: Skip Opening, the items that load a page, and the
  // View items that would act on the overlay while it covers the window.
  const signature = () =>
    `${state.phase} ${canSkipVideo(state)} ${isPageHeld(state)} ${holdsWindow(state)}`;
  let lastSignature = null;

  function feed(event) {
    if (disposed) return;
    queue.push({ ...event, at: now() });
    if (running) return; // an effect fed an event: it runs after this one
    running = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift();
        const out = step(state, next);
        state = out.state;
        for (const effect of out.effects) {
          try {
            run(effect);
          } catch (error) {
            log(`intro effect-error ${effect.type} ${error?.message ?? error}`);
          }
        }
      }
    } finally {
      running = false;
    }
    const current = signature();
    if (current !== lastSignature) {
      lastSignature = current;
      call('onChange');
    }
  }

  /** Escape, and the reload and zoom keys while the overlay covers the window. */
  const onKey = (event, input) => {
    if ((isReloadKey(input) || isZoomKey(input)) && holdsWindow(state)) {
      event.preventDefault();
      return;
    }
    if (!acceptsEscape(state)) return;
    // A held Escape: swallowed, and no press (SPEC 13.3 point 20a).
    if (isEscapeRepeat(input)) {
      event.preventDefault();
      return;
    }
    if (!isEscapeKey(input)) return;
    event.preventDefault();
    feed({ type: 'escape' });
  };

  function clearAllHandles() {
    for (const handle of handles.values()) timers.clearTimeout(handle);
    handles.clear();
  }

  let onBoot = null;
  let presentTimer = null;
  /** Every timer and listener of this overlay goes (dispose, a failed setup). */
  const teardown = () => {
    disposed = true;
    clearAllHandles();
    if (presentTimer !== null) timers.clearTimeout(presentTimer);
    presentTimer = null;
    if (windowAlive()) {
      for (const [event, listener] of fitListeners.splice(0))
        win.removeListener(event, listener);
      if (onClosed) win.removeListener('closed', onClosed);
      if (pageFocusWaiting) win.removeListener('focus', pageFocusWaiting);
    }
    pageFocusWaiting = null;
    if (!contents.isDestroyed()) {
      for (const [event, listener] of contentsListeners.splice(0))
        contents.removeListener(event, listener);
      if (onBoot) contents.ipc.removeListener(BOOT_CHANNEL, onBoot);
    }
  };

  // Everything below can throw only on a broken Electron object; the view
  // made above must not be left behind then (its contents would live on).
  try {
    // -- the overlay's web contents -------------------------------------------

    view.setBackgroundColor(INTRO_BACKGROUND);
    // Pinned to its page: no navigation, no new window.
    overlay.on('will-navigate', (event) => event.preventDefault());
    overlay.on('will-redirect', (event) => event.preventDefault());
    overlay.setWindowOpenHandler(() => ({ action: 'deny' }));
    overlay.on('did-finish-load', () => feed({ type: 'overlay-loaded' }));
    overlay.on(
      'did-fail-load',
      (_event, code, _description, _url, isMainFrame) => {
        if (isMainFrame && code !== -3)
          feed({ type: 'overlay-failed', reason: 'load-failed' });
      },
    );
    overlay.on('render-process-gone', (_event, details) => {
      if (state.closed) return;
      feed({
        type: 'overlay-failed',
        reason: `gone-${details?.reason ?? 'unknown'}`,
      });
    });
    overlay.on('preload-error', () =>
      feed({ type: 'overlay-failed', reason: 'preload-error' }),
    );
    overlay.on('console-message', (event) => {
      const level = event?.level;
      if (level !== 'error' && level !== 'warning') return;
      if (consoleLines >= MAX_CONSOLE_LINES) {
        consoleLeftOut += 1; // said once, when the overlay closes
        return;
      }
      consoleLines += 1;
      // One line without control characters (an escape sequence must not
      // reach desktop.log), as the overlay's error text.
      const text = oneLine(event?.message, CONSOLE_LINE_LENGTH);
      log(`intro console-${level} ${text}`);
    });
    overlay.on('before-input-event', onKey);
    overlay.ipc.on(INTRO_EVENT_CHANNEL, (event, name, detail) => {
      if (!isMainFrameSender(event, overlay)) return;
      let frameUrl = null;
      try {
        frameUrl = event.senderFrame?.url;
      } catch {
        frameUrl = null;
      }
      if (!isOwnPage(frameUrl)) return;
      const parsed = parseOverlayEvent(name, detail);
      if (!parsed) return;
      if (parsed.type === 'overlay-error')
        log(overlayErrorLine(parsed.message));
      feed(parsed);
    });

    // -- the window and its own page ------------------------------------------

    const onContents = (event, listener) => {
      contents.on(event, listener);
      contentsListeners.push([event, listener]);
    };

    for (const event of [
      'resize',
      'maximize',
      'unmaximize',
      'enter-full-screen',
      'leave-full-screen',
      'restore',
    ]) {
      win.on(event, fit);
      fitListeners.push([event, fit]);
    }
    // A saved full screen is entered before `play` (SPEC 11 point 16).
    const onFullScreen = () => feed({ type: 'hold-released', name: 'screen' });
    win.on('enter-full-screen', onFullScreen);
    fitListeners.push(['enter-full-screen', onFullScreen]);
    // While the overlay covers the window, a window that becomes key gives the
    // keyboard to the overlay (focusOverlay); it goes at the removal.
    win.on('focus', focusOverlay);
    fitListeners.push(['focus', focusOverlay]);
    onClosed = () => {
      feed({ type: 'window-closed' });
      // After Restart Server the overlay's contents outlives its window
      // until its song has faded (the abort limit runs on): its timers stay.
      if (isIntroOver(state)) clearAllHandles();
      if (presentTimer !== null) timers.clearTimeout(presentTimer);
      presentTimer = null;
    };
    win.on('closed', onClosed);

    onContents('before-input-event', onKey);
    // One parameter only: Electron 45 puts the details on the event.
    onContents('did-start-navigation', (event) => {
      if (event?.isMainFrame && !event.isSameDocument) gate.navigationStarted();
    });
    onContents('did-navigate', () => gate.navigationCommitted());
    onContents('did-fail-load', (_event, code, _d, _url, isMainFrame) => {
      if (isMainFrame) gate.navigationAborted();
    });
    onContents('did-finish-load', () => feed({ type: 'page-loaded' }));
    onContents('render-process-gone', (_event, details) => {
      if (details?.reason === 'clean-exit') return;
      feed({ type: 'page-crashed' });
    });
    onBoot = (event, stage, token, kind) => {
      if (!isMainFrameSender(event, contents)) return;
      let frameUrl = null;
      try {
        frameUrl = event.senderFrame?.url;
      } catch {
        frameUrl = null;
      }
      if (!isOnOrigin(frameUrl, pageOrigin())) return;
      const accepted = gate.accept(stage, token);
      if (!accepted.ok) return;
      // The page is alive (main.js clears its first-paint limit on this).
      call('onPageStage', accepted.stage, accepted.load);
      feed({
        type: 'page-stage',
        stage: accepted.stage,
        load: accepted.load,
        // The app preload saw a page that does not speak the protocol ready.
        probe: kind === 'probe',
      });
    };
    contents.ipc.on(BOOT_CHANNEL, onBoot);

    // -- start: the spike's first-frame recipe --------------------------------
    // The window is on screen at opacity 0 (a hidden window paints nothing and
    // gets no video frame callbacks), the overlay loads with the video paused,
    // and the window gets opacity 1 when the overlay reports its first frame.

    win.setBackgroundColor(INTRO_BACKGROUND);
    if (!win.isVisible()) {
      win.setOpacity(0);
      const present = () => {
        if (cb.present) call('present');
        else win.showInactive();
      };
      if (presentDelayMs > 0)
        presentTimer = timers.setTimeout(() => {
          presentTimer = null;
          // Not a window the opening has meanwhile decided to keep hidden
          // (an overlay that failed before its first show waits hidden for
          // its page), nor one that went.
          if (disposed || !windowAlive() || !holdsWindow(state)) return;
          present();
        }, presentDelayMs);
      else present();
    }
    win.contentView.addChildView(view);
    fit();
    feed({ type: 'start' });
    // Without the film the page is told so in its address too, so that it
    // reads nothing of the film before init (SPEC 17.2 point 5).
    const loading = state.mode === 'loading';
    (loading
      ? overlay.loadFile(pageFile, { query: { mode: 'loading' } })
      : overlay.loadFile(pageFile)
    ).catch(() => {
      // did-fail-load reports it (an aborted load is not a failure)
    });
  } catch (error) {
    teardown();
    try {
      if (windowAlive()) win.contentView.removeChildView(view);
    } catch {
      // never added
    }
    try {
      if (overlayAlive()) overlay.close();
    } catch {
      // already gone
    }
    throw error;
  }

  return {
    /** The server answers at `url`: the page loads when the video is over. */
    serverReady: (url) => feed({ type: 'server-ready', url }),
    /** The start failed: today's launcher error screen takes over. */
    serverFailed: (kind = 'failed') => feed({ type: 'server-failed', kind }),
    /** The app page could not be loaded (after the shell's retries). */
    pageLoadFailed: () => feed({ type: 'page-load-failed' }),
    /** The menu's Opening Sound changed. */
    setSound: (on) => feed({ type: 'sound', on: on === true }),
    /** Something `play` waits for is there now ('folder'). */
    releaseHold: (name) => feed({ type: 'hold-released', name }),
    /** The menu's Skip Opening: the same as Escape. */
    skip: () => feed({ type: 'escape' }),
    /**
     * Help → Restart Server, right before main.js closes the window: the
     * overlay fades its picture and song out (its abort) and its contents
     * is closed when it says released, or by the abort limit; the end says
     * `restart` (SPEC 13.3 point 20b).
     */
    restart: () => feed({ type: 'restart' }),
    /** True while the video plays and can be skipped. */
    canSkip: () => canSkipVideo(state),
    /** True while the overlay view covers the window. */
    isActive: () => holdsWindow(state),
    /** True once the overlay is over. */
    isOver: () => isIntroOver(state),
    /** True while the app page has not been asked to load. */
    isPageHeld: () => isPageHeld(state),
    /** True once the opening has shown the window (first frame or a limit). */
    isWindowShown: () => state.shown === true,
    phase: () => state.phase,
    snapshot: () => ({ ...state, timers: { ...state.timers } }),
    view,
    /** Stops everything at once (for tests; the window's end does this too). */
    dispose: teardown,
  };
}

/**
 * The app's song after the opening (SPEC 17.2 points 6 to 10): carries out
 * the effects of src/core/songSession.js. One per app run (main.js makes it
 * when the opening is on). A song-only page is the overlay page loaded
 * with `?only=song` in a WebContentsView that is never put into a window
 * (it may sound without a gesture, like the overlay); the overlay's own
 * page comes here after its picture when its song plays on (adopt).
 *
 * @param {object} options
 * @param {string} options.appPath `app.getAppPath()`
 * @param {typeof import('electron').WebContentsView} options.WebContentsView
 * @param {(preload: string) => object} options.hardenedWebPreferences
 * @param {boolean} [options.sound] Opening Sound
 * @param {boolean} [options.songContinues] the continuing rule (init)
 * @param {boolean} [options.e2e] an end-to-end run: every page muted
 * @param {() => number} [options.now]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
 * @param {Partial<import('../core/songSession.js').SONG_LIMITS>} [options.limits]
 * @param {string} [options.introFile] the overlay page (default: the bundled one)
 * @param {{ log: (text: string) => void, onChange?: () => void }} options.callbacks
 *   onChange: whether a song sounds changed (the menu's Stop Music)
 */
export function createAppSong({
  appPath,
  WebContentsView,
  hardenedWebPreferences,
  sound = true,
  songContinues = true,
  e2e = false,
  now = defaultNow,
  timers = { setTimeout, clearTimeout },
  limits = null,
  introFile = null,
  callbacks,
}) {
  const cb = callbacks ?? {};
  const log = (text) => {
    try {
      cb.log?.(text);
    } catch {
      // logging must never stop the song
    }
  };
  let state = createSongSession({ sound, songContinues, limits });
  const pages = new Map();
  const handles = new Map();
  const queue = [];
  let running = false;
  let lastSounding = false;
  const pageFile = path.resolve(introFile ?? introPagePath(appPath));
  const isOwnPage = (url) => {
    try {
      const parsed = new URL(String(url ?? ''));
      if (parsed.protocol !== 'file:') return false;
      parsed.search = '';
      parsed.hash = '';
      return path.resolve(fileURLToPath(parsed)) === pageFile;
    } catch {
      return false;
    }
  };

  /** What a page says, for the reducer (only the song's words count here). */
  function listenTo(page, contents) {
    const offs = [];
    const on = (target, name, listener) => {
      target.on(name, listener);
      offs.push(() => target.removeListener(name, listener));
    };
    on(contents.ipc, INTRO_EVENT_CHANNEL, (event, name, detail) => {
      if (!isMainFrameSender(event, contents)) return;
      let frameUrl = null;
      try {
        frameUrl = event.senderFrame?.url;
      } catch {
        frameUrl = null;
      }
      if (!isOwnPage(frameUrl)) return;
      const parsed = parseOverlayEvent(name, detail);
      if (!parsed) return;
      if (parsed.type === 'hello') feed({ type: 'hello', page });
      else if (parsed.type === 'song-start')
        feed({ ...parsed, type: 'song-start', page });
      else if (parsed.type === 'song-ended')
        feed({ type: 'song-ended', page, reason: parsed.reason });
      else if (parsed.type === 'overlay-error') {
        log(overlayErrorLine(parsed.message));
        feed({ type: 'page-gone', page });
      }
    });
    // Why a page went is logged before its end (`song page-gone page=<n>
    // why=…`), so that a song that ends with `failed` can be explained.
    const gone = (why) => {
      log(`song page-gone page=${page} why=${why}`);
      feed({ type: 'page-gone', page });
    };
    on(contents, 'render-process-gone', (_event, details) =>
      gone(
        `render-process-gone reason=${String(details?.reason ?? 'unknown').replace(/\s+/g, '-')}`,
      ),
    );
    on(contents, 'did-fail-load', (_event, code, _d, _u, isMainFrame) => {
      if (isMainFrame && code !== -3) gone(`did-fail-load code=${code}`);
    });
    on(contents, 'destroyed', () => gone('destroyed'));
    return () => {
      for (const off of offs.splice(0)) off();
    };
  }

  function openPage(page) {
    const view = new WebContentsView({
      webPreferences: introWebPreferences(hardenedWebPreferences, appPath),
    });
    const contents = view.webContents;
    pinContents(contents);
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Never in a window: a hidden page's timers would be slowed (its fades).
    contents.setBackgroundThrottling(false);
    contents.setAudioMuted(e2e);
    // The view is held with its page: a WebContentsView that nothing holds
    // and no window shows is collected, and its page is destroyed with it
    // (measured in the built app: a song-only page gone 0.5 s after its
    // song began, after the app's page reloaded).
    pages.set(page, { view, contents, off: listenTo(page, contents) });
    contents.loadFile(pageFile, { query: { only: 'song' } }).catch(() => {
      // did-fail-load reports it (an aborted load is not a failure)
    });
  }

  function closePage(page) {
    const entry = pages.get(page);
    if (!entry) return;
    pages.delete(page);
    entry.off();
    try {
      if (!entry.contents.isDestroyed()) entry.contents.close();
    } catch {
      // gone already
    }
  }

  function run(effect) {
    switch (effect.type) {
      case 'arm': {
        const old = handles.get(effect.name);
        if (old) timers.clearTimeout(old);
        const { name, id } = effect;
        handles.set(
          name,
          timers.setTimeout(() => {
            handles.delete(name);
            feed({ type: 'timer', name, id });
          }, effect.ms),
        );
        break;
      }
      case 'clear': {
        const old = handles.get(effect.name);
        if (old) timers.clearTimeout(old);
        handles.delete(effect.name);
        break;
      }
      case 'open-page':
        openPage(effect.page);
        break;
      case 'send': {
        const entry = pages.get(effect.page);
        if (entry && !entry.contents.isDestroyed())
          entry.contents.send(INTRO_COMMAND_CHANNEL, effect.command);
        break;
      }
      case 'close-page':
        closePage(effect.page);
        break;
      case 'log':
        log(effect.text);
        break;
      default:
        break;
    }
  }

  function feed(event) {
    queue.push({ ...event, at: now() });
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const out = songStep(state, queue.shift());
        state = out.state;
        for (const effect of out.effects) {
          try {
            run(effect);
          } catch (error) {
            log(`song effect-error ${effect.type} ${error?.message ?? error}`);
          }
        }
      }
    } finally {
      running = false;
    }
    const sounding = isSongSounding(state);
    if (sounding !== lastSounding) {
      lastSounding = sounding;
      try {
        cb.onChange?.();
      } catch {
        // the menu's business
      }
    }
  }

  return {
    /**
     * The overlay's page plays its song on after the picture: this session
     * keeps it until the song is over (SPEC 17.2 point 6).
     * @param {import('electron').WebContents} contents
     * @param {{ place?: number|null, length?: number|null }} song
     * @param {object|null} [view] its WebContentsView, held with it
     */
    adopt(contents, song, view = null) {
      const page = state.page + 1;
      // The opening's view is held as well, for the reason in openPage.
      pages.set(page, { view, contents, off: listenTo(page, contents) });
      feed({ type: 'adopt', page, song: song ?? {} });
    },
    /** The app's page starts to load again in one of its windows (point 7). */
    loadStarted: () => feed({ type: 'load-start' }),
    /** App menu → Stop Music (point 8). */
    stopMusic: () => feed({ type: 'stop-music' }),
    /** The app's page itself became audible (point 9). */
    ownSound: () => feed({ type: 'own-sound' }),
    /** Whether one of the app's windows can be seen (point 10). */
    setSeen: (on) => feed({ type: 'seen', on: on !== false }),
    /** The menu's Opening Sound. */
    setSound: (on) => feed({ type: 'sound', on: on === true }),
    /** The app's last window closed (not for Restart Server): at once. */
    windowsGone: () => feed({ type: 'windows-gone' }),
    /** The app quits: at once, and nothing starts again. */
    quit: () => feed({ type: 'quit' }),
    /** True while a song is heard (Stop Music is enabled then). */
    isSounding: () => isSongSounding(state),
    /** True while a song is under way. */
    hasSong: () => hasSong(state),
    snapshot: () => ({ ...state, timers: { ...state.timers } }),
    /** Stops everything at once (tests; quit does it in the app). */
    dispose() {
      for (const handle of handles.values()) timers.clearTimeout(handle);
      handles.clear();
      for (const page of [...pages.keys()]) closePage(page);
    },
  };
}
