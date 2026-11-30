// src/shell/intro.js with stand-ins for Electron's window, view and web
// contents, and a manual clock: what it does with the window, which messages
// it takes, and that every way out closes the overlay. The real-Electron run
// of the same file is the harness described in the lane report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';

import {
  BOOT_CHANNEL,
  INTRO_BACKGROUND,
  INTRO_COMMAND_CHANNEL,
  INTRO_EVENT_CHANNEL,
  REVEAL_CHANNEL,
  createAppSong,
  createLaunchIntro,
  introPagePath,
  introVideoPath,
  introWebPreferences,
  unpackedPath,
} from '../src/shell/intro.js';
import { isPinnedContents } from '../src/shell/pinnedContents.js';

const APP = '/Applications/Mixantir.app/Contents/Resources/app.asar';
const PAGE_URL = pathToFileURL(introPagePath(APP)).href;
const ORIGIN = 'http://localhost:4173';

function hardened(preload) {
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

class FakeContents extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.ipc = new EventEmitter();
    this.mainFrame = { processId: name === 'overlay' ? 7 : 3, routingId: 1 };
    this.url = '';
    this.destroyed = false;
    this.sent = [];
    this.calls = [];
    this.muted = null;
    this.openHandler = null;
  }
  isDestroyed() {
    return this.destroyed;
  }
  getURL() {
    return this.url;
  }
  send(channel, value) {
    this.sent.push([channel, value]);
  }
  focus() {
    this.calls.push('focus');
  }
  close() {
    this.calls.push('close');
    this.destroyed = true;
    this.emit('destroyed');
  }
  setAudioMuted(muted) {
    this.muted = muted;
  }
  isAudioMuted() {
    return this.muted === true;
  }
  setBackgroundThrottling(on) {
    this.calls.push(['throttling', on]);
  }
  setWindowOpenHandler(handler) {
    this.openHandler = handler;
  }
  loadFile(file, options) {
    this.calls.push(
      options === undefined ? ['loadFile', file] : ['loadFile', file, options],
    );
    this.url = pathToFileURL(file).href;
    return Promise.resolve();
  }
  /** A message from this contents' main frame (or another frame). */
  message(channel, args, { frame = this.mainFrame, url = this.url } = {}) {
    const event = { senderFrame: { ...frame, url } };
    this.ipc.emit(channel, event, ...args);
  }
  key(input) {
    let prevented = false;
    this.emit(
      'before-input-event',
      { preventDefault: () => (prevented = true) },
      input,
    );
    return prevented;
  }
}

class FakeView {
  static made = [];
  constructor(options) {
    this.options = options;
    this.webContents = new FakeContents('overlay');
    this.bounds = null;
    this.background = null;
    FakeView.made.push(this);
  }
  setBounds(bounds) {
    this.bounds = bounds;
  }
  getBounds() {
    return this.bounds;
  }
  setBackgroundColor(colour) {
    this.background = colour;
  }
}

class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.webContents = new FakeContents('page');
    this.children = [];
    this.contentView = {
      addChildView: (view) => this.children.push(view),
      removeChildView: (view) => {
        this.children = this.children.filter((v) => v !== view);
      },
    };
    this.size = [1440, 868];
    this.opacity = 1;
    this.visible = false;
    this.focused = false;
    this.destroyed = false;
    this.calls = [];
    this.background = null;
  }
  isFocused() {
    return this.focused;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  getContentSize() {
    return [...this.size];
  }
  setOpacity(value) {
    this.opacity = value;
    this.calls.push(['opacity', value]);
  }
  showInactive() {
    this.visible = true;
    this.calls.push('showInactive');
  }
  focus() {
    // Electron makes the window key (and emits 'focus' later, which the
    // tests emit themselves where it matters).
    this.focused = true;
    this.calls.push('focus');
  }
  hide() {
    this.visible = false;
    this.calls.push('hide');
  }
  setBackgroundColor(colour) {
    this.background = colour;
    this.calls.push(['background', colour]);
  }
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}

function clock() {
  let now = 1000;
  let next = 1;
  const pending = new Map();
  return {
    now: () => now,
    timers: {
      setTimeout: (fn, ms) => {
        const id = next++;
        pending.set(id, { fn, at: now + ms });
        return id;
      },
      clearTimeout: (id) => pending.delete(id),
    },
    pending: () => [...pending.values()].map((t) => t.at - now),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

function setup(options = {}) {
  const win = new FakeWindow();
  const time = clock();
  const record = {
    logs: [],
    loads: [],
    fallbacks: [],
    ends: [],
    shows: [],
    launcherDone: 0,
  };
  const intro = createLaunchIntro({
    win,
    appPath: APP,
    WebContentsView: FakeView,
    hardenedWebPreferences: hardened,
    e2e: true,
    normalBackground: '#0a0a0f',
    t0: 0,
    now: time.now,
    timers: time.timers,
    fileExists: () => true,
    callbacks: {
      loadPage: (url) => {
        record.loads.push(url);
        win.webContents.url = url;
      },
      launcherFallback: (info) => record.fallbacks.push(info),
      launcherDone: () => (record.launcherDone += 1),
      log: (text) => record.logs.push(text),
      onEnd: (info) => record.ends.push(info),
      showWindow: (info) => record.shows.push(info),
    },
    ...options,
  });
  const overlay = intro.view.webContents;
  const say = (name, detail) =>
    overlay.message(INTRO_EVENT_CHANNEL, [name, detail]);
  const commands = () =>
    overlay.sent
      .filter(([channel]) => channel === INTRO_COMMAND_CHANNEL)
      .map(([, command]) => command);
  return { win, intro, overlay, time, record, say, commands };
}

/** The page commits a load and its preload reports `stages` with one token. */
function pageLoad(win, token, stages) {
  win.webContents.emit('did-start-navigation', {
    isMainFrame: true,
    isSameDocument: false,
  });
  win.webContents.emit('did-navigate', {}, `${ORIGIN}/`);
  for (const stage of stages)
    win.webContents.message(BOOT_CHANNEL, [stage, token], {
      url: `${ORIGIN}/`,
    });
}

test('the overlay view gets the hardened set with only autoplay changed', () => {
  const prefs = introWebPreferences(hardened, APP);
  const base = hardened(path.join(APP, 'src/preload/introPreload.cjs'));
  const differing = Object.keys({ ...prefs, ...base }).filter(
    (key) => prefs[key] !== base[key],
  );
  assert.deepEqual(differing, ['autoplayPolicy']);
  assert.equal(prefs.autoplayPolicy, 'no-user-gesture-required');
  assert.equal(prefs.preload, path.join(APP, 'src/preload/introPreload.cjs'));
  assert.equal(introPagePath(APP), path.join(APP, 'src/ui/intro.html'));
  assert.equal(
    introVideoPath(APP),
    path.join(APP, 'generated/intro/media/intro.mp4'),
  );
});

test('start: black window at opacity 0, shown inactive, view on top and fitted', () => {
  const { win, intro, overlay, time } = setup();
  const view = intro.view;
  assert.deepEqual(win.calls.slice(0, 3), [
    ['background', INTRO_BACKGROUND],
    ['opacity', 0],
    'showInactive',
  ]);
  assert.equal(win.calls.includes('focus'), false);
  assert.deepEqual(win.children, [view]);
  assert.deepEqual(view.bounds, { x: 0, y: 0, width: 1440, height: 868 });
  assert.equal(view.background, INTRO_BACKGROUND);
  assert.deepEqual(overlay.calls[0], ['loadFile', introPagePath(APP)]);
  assert.equal(overlay.muted, true); // end-to-end run
  assert.deepEqual(
    time.pending().sort((a, b) => a - b),
    [1200, 200_000],
  );
  assert.deepEqual(overlay.openHandler(), { action: 'deny' });
  for (const event of ['will-navigate', 'will-redirect']) {
    let prevented = false;
    overlay.emit(event, { preventDefault: () => (prevented = true) });
    assert.ok(prevented, event);
  }
  assert.equal(intro.isActive(), true);
  assert.equal(intro.isPageHeld(), true);
});

test('a present callback replaces showInactive (a saved maximized window)', () => {
  const calls = [];
  const { win } = setup({
    callbacks: {
      present: () => calls.push('present'),
      loadPage: () => {},
      launcherFallback: () => {},
      log: () => {},
    },
  });
  assert.deepEqual(calls, ['present']);
  assert.equal(win.calls.includes('showInactive'), false);
  assert.deepEqual(win.calls[1], ['opacity', 0]);
});

// DELTAS (04:51) and the lifecycle review: a test run shows the window a
// moment later (presentDelayMs); that late show must not show a window the
// opening has meanwhile decided to keep hidden.
test('a delayed present shows the window only while the overlay still covers it', () => {
  const presented = [];
  const callbacks = {
    present: () => presented.push('present'),
    loadPage: () => {},
    launcherFallback: () => {},
    log: () => {},
  };
  const normal = setup({ presentDelayMs: 200, callbacks });
  assert.deepEqual(presented, []);
  assert.deepEqual(normal.win.calls.slice(0, 2), [
    ['background', INTRO_BACKGROUND],
    ['opacity', 0],
  ]);
  normal.time.advance(199);
  assert.deepEqual(presented, []);
  normal.time.advance(1);
  assert.deepEqual(presented, ['present']);

  presented.length = 0;
  const failed = setup({ presentDelayMs: 200, callbacks });
  failed.overlay.emit(
    'did-fail-load',
    {},
    -6,
    'ERR_FILE_NOT_FOUND',
    PAGE_URL,
    true,
  );
  failed.time.advance(1000);
  assert.deepEqual(presented, [], 'the window that waits hidden stays hidden');
  assert.equal(failed.win.visible, false);

  // A window closed before the delay passed: nothing is shown either.
  presented.length = 0;
  const closed = setup({ presentDelayMs: 200, callbacks });
  closed.win.destroy();
  closed.time.advance(1000);
  assert.deepEqual(presented, []);
});

test('only the overlay page main frame is heard; hello gets init', () => {
  const { overlay, say, commands } = setup();
  overlay.message(INTRO_EVENT_CHANNEL, ['hello'], {
    frame: { processId: 7, routingId: 9 },
  });
  overlay.message(INTRO_EVENT_CHANNEL, ['hello'], {
    url: 'file:///elsewhere/src/ui/intro.html',
  });
  overlay.message(INTRO_EVENT_CHANNEL, ['hello'], { url: 'https://evil/' });
  say('nonsense');
  assert.deepEqual(commands(), []);
  overlay.message(INTRO_EVENT_CHANNEL, ['hello'], {
    url: `${PAGE_URL}?x=1#y`,
  });
  assert.deepEqual(commands(), [
    {
      type: 'init',
      mode: 'video',
      sound: true,
      phase: 'wait',
      finale: 'light',
      songEffects: true,
      songContinues: true,
    },
  ]);
});

test('first frame: opacity 1, no focus in an end-to-end run, then play', () => {
  const { win, say, commands, record } = setup();
  say('hello');
  say('first-frame');
  assert.equal(win.opacity, 1);
  assert.equal(win.calls.includes('focus'), false);
  assert.deepEqual(record.shows, [{ focus: false }]);
  assert.deepEqual(commands().at(-1), { type: 'play' });
  assert.ok(record.logs.includes('intro shown ms=1000 reason=first-frame'));
});

test('a normal launch focuses the window at the first frame', () => {
  const { win, say } = setup({ e2e: false });
  say('hello');
  say('first-frame');
  assert.ok(win.calls.includes('focus'));
});

test('the show limit shows the window after 1.2 s without a frame', () => {
  const { win, time, say, commands } = setup();
  say('hello');
  time.advance(1199);
  assert.equal(win.opacity, 0);
  time.advance(1);
  assert.equal(win.opacity, 1);
  assert.deepEqual(commands().at(-1), { type: 'play' });
});

test('the view follows every resize at once', () => {
  const { win, intro } = setup();
  for (const [event, size] of [
    ['resize', [1000, 608]],
    ['enter-full-screen', [1728, 1117]],
    ['leave-full-screen', [960, 600]],
    ['maximize', [1728, 1085]],
  ]) {
    win.size = size;
    win.emit(event);
    assert.deepEqual(intro.view.bounds, {
      x: 0,
      y: 0,
      width: size[0],
      height: size[1],
    });
  }
});

test('Escape during the video is taken from either contents and sent as skip', () => {
  const { win, overlay, say, commands } = setup();
  say('hello');
  assert.equal(overlay.key({ type: 'keyDown', key: 'Escape' }), false); // not shown yet
  say('first-frame');
  say('playing');
  assert.equal(overlay.key({ type: 'keyDown', key: 'a' }), false);
  assert.equal(
    overlay.key({ type: 'keyDown', key: 'Escape', meta: true }),
    false,
  );
  assert.equal(overlay.key({ type: 'keyUp', key: 'Escape' }), false);
  // An auto-repeated Escape is swallowed (it must never reach the overlay
  // page, SPEC 13.3 point 20a) and is not a press: no skip.
  assert.equal(
    overlay.key({ type: 'keyDown', key: 'Escape', isAutoRepeat: true }),
    true,
  );
  assert.deepEqual(
    commands().filter((c) => c.type === 'skip'),
    [],
  );
  assert.equal(win.webContents.key({ type: 'keyDown', key: 'Escape' }), true);
  assert.deepEqual(commands().at(-1), { type: 'skip' });
  // A second press is still taken (Escape is read until the handoff, SPEC
  // 11 point 5) but the video is skipped once.
  assert.equal(overlay.key({ type: 'keyDown', key: 'Escape' }), true);
  assert.equal(commands().filter((c) => c.type === 'skip').length, 1);
});

test('the page waits for video-done even when the server is ready', () => {
  const { intro, say, record, commands } = setup();
  say('hello');
  say('first-frame');
  say('playing');
  intro.serverReady(`${ORIGIN}/`);
  assert.deepEqual(record.loads, []);
  assert.deepEqual(commands().at(-1), { type: 'stage', stage: 'server' });
  say('video-done', { reason: 'ended', dropped: 0, total: 714, waits: 0 });
  assert.deepEqual(record.loads, [`${ORIGIN}/`]);
  assert.equal(intro.isPageHeld(), false);
});

test('page stages: main frame, app origin, current document only', () => {
  const { win, intro, say, commands } = setup();
  say('hello');
  say('first-frame');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'skipped' });
  const stages = () =>
    commands()
      .filter((c) => c.type === 'stage')
      .map((c) => c.stage);
  pageLoad(win, 'doc-1', ['boot']);
  win.webContents.message(BOOT_CHANNEL, ['scene', 'doc-1'], {
    url: 'http://localhost:9999/',
  });
  win.webContents.message(BOOT_CHANNEL, ['scene', 'doc-1'], {
    url: `${ORIGIN}/`,
    frame: { processId: 3, routingId: 5 },
  });
  win.webContents.message(BOOT_CHANNEL, ['Bad Name', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  win.webContents.message(BOOT_CHANNEL, ['scene', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  // A reload: the old document's late message is dropped.
  win.webContents.emit('did-start-navigation', {
    isMainFrame: true,
    isSameDocument: false,
  });
  win.webContents.message(BOOT_CHANNEL, ['viewer', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  win.webContents.emit('did-navigate', {}, `${ORIGIN}/`);
  win.webContents.message(BOOT_CHANNEL, ['tiles', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  win.webContents.message(BOOT_CHANNEL, ['boot', 'doc-2'], {
    url: `${ORIGIN}/`,
  });
  // Same-document navigation changes nothing.
  win.webContents.emit('did-start-navigation', {
    isMainFrame: true,
    isSameDocument: true,
  });
  win.webContents.message(BOOT_CHANNEL, ['scene', 'doc-2'], {
    url: `${ORIGIN}/#x`,
  });
  assert.deepEqual(stages(), [
    'server',
    'page',
    'boot',
    'scene',
    'boot',
    'scene',
  ]);
});

test('every accepted page stage is passed on to main.js', () => {
  const seen = [];
  const { win, intro, say } = setup({
    callbacks: {
      loadPage: (url) => {
        win.webContents.url = url;
      },
      launcherFallback: () => {},
      log: () => {},
      onPageStage: (stage, load) => seen.push([stage, load]),
    },
  });
  say('hello');
  say('first-frame');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'skipped' });
  pageLoad(win, 'doc-1', ['boot', 'Bad', 'scene']);
  pageLoad(win, 'doc-2', ['boot']);
  assert.deepEqual(seen, [
    ['boot', 1],
    ['scene', 1],
    ['boot', 2],
  ]);
});

test('the two-step handoff, then the overlay is closed', () => {
  const { win, intro, overlay, say, record } = setup({ e2e: false });
  say('hello');
  say('first-frame');
  say('playing');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'ended' });
  pageLoad(win, 'doc-1', ['boot', 'ready', 'settled']);
  say('covered');
  assert.deepEqual(win.webContents.sent, [[REVEAL_CHANNEL, 'cover']]);
  assert.deepEqual(win.children, [intro.view]); // not yet
  // The page shows its white and reports the veil.
  win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.deepEqual(win.children, []);
  assert.deepEqual(win.webContents.calls, ['focus']);
  assert.deepEqual(win.webContents.sent.at(-1), [REVEAL_CHANNEL, 'go']);
  assert.equal(win.background, '#0a0a0f');
  assert.equal(overlay.isDestroyed(), false); // the song fades out first
  assert.equal(intro.isActive(), false);
  say('released');
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(record.ends, [
    { reason: 'ready', revealed: true, launcher: false },
  ]);
  assert.equal(intro.isOver(), true);
  // Resizes after the end do not touch the removed view.
  const before = intro.view.bounds;
  win.size = [800, 500];
  win.emit('resize');
  assert.equal(intro.view.bounds, before);
});

test('the page is told nothing when it is not on the app origin', () => {
  const { win, intro, say } = setup();
  say('hello');
  say('first-frame');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'ended' });
  pageLoad(win, 'doc-1', ['settled']);
  win.webContents.url = 'https://elsewhere.example/';
  say('covered');
  assert.deepEqual(win.webContents.sent, []);
});

test('closing the window during the video closes the overlay at once', () => {
  const { win, overlay, say, time, record } = setup();
  say('hello');
  say('first-frame');
  say('playing');
  win.destroy();
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(time.pending(), []);
  assert.deepEqual(record.ends, [
    { reason: 'window-closed', revealed: false, launcher: false },
  ]);
});

test('an overlay page that fails to load hands the start to the launcher', () => {
  const { win, intro, overlay, record, time } = setup();
  overlay.emit('did-fail-load', {}, -3, 'ERR_ABORTED', PAGE_URL, true);
  assert.equal(overlay.isDestroyed(), false); // an aborted load is not a failure
  overlay.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', PAGE_URL, false);
  assert.equal(overlay.isDestroyed(), false); // a frame, not the page
  overlay.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', PAGE_URL, true);
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(win.children, []);
  // Today's start from here: hidden at full opacity until the page paints.
  assert.deepEqual(win.calls.slice(-3), [
    ['background', '#0a0a0f'],
    'hide',
    ['opacity', 1],
  ]);
  assert.equal(win.visible, false);
  assert.deepEqual(record.fallbacks, [
    { reason: 'overlay-failed', hideWindow: true },
  ]);
  assert.deepEqual(time.pending(), [200_000]); // the overall limit still runs
  // The server comes; the window is shown when its page is alive, inactive
  // in an end-to-end run (ready-to-show does not come for this window).
  intro.serverReady(`${ORIGIN}/`);
  assert.deepEqual(record.loads, [`${ORIGIN}/`]);
  assert.equal(win.visible, false);
  pageLoad(win, 'doc-1', ['boot']);
  assert.equal(win.visible, true);
  assert.equal(win.opacity, 1);
  assert.equal(win.calls.at(-1), 'showInactive');
  assert.equal(win.calls.includes('focus'), false);
  // Sent at the load (lost in Electron: no document yet) and again to the
  // page's first live document.
  assert.deepEqual(win.webContents.sent, [
    [REVEAL_CHANNEL, 'gone'],
    [REVEAL_CHANNEL, 'gone'],
  ]);
});

test('an overlay that never says hello counts as failed', () => {
  const { overlay, time, record } = setup();
  overlay.emit('did-finish-load');
  time.advance(1500);
  assert.equal(overlay.isDestroyed(), true);
  assert.ok(record.logs.includes('intro broken reason=no-hello ms=2500'));
});

test('a crashed overlay renderer counts as failed; after the close it does not', () => {
  const crashed = setup();
  crashed.say('hello');
  crashed.overlay.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.ok(
    crashed.record.logs.includes('intro broken reason=gone-crashed ms=1000'),
  );
  const closed = setup();
  closed.win.destroy();
  closed.overlay.emit('render-process-gone', {}, { reason: 'killed' });
  assert.equal(
    closed.record.logs.filter((t) => t.startsWith('intro broken')).length,
    0,
  );
});

test('without the video file the overlay starts at the logo', () => {
  const { say, commands, record } = setup({ fileExists: () => false });
  say('hello');
  assert.deepEqual(commands()[0], {
    type: 'init',
    mode: 'loading',
    sound: true,
    phase: 'wait',
    finale: 'light',
    songEffects: true,
    songContinues: true,
  });
  assert.equal(record.logs[0], 'intro media-missing file=intro.mp4');
});

// SPEC 17.2 point 5: without the film the overlay page is told so in its
// address, so that it reads nothing of the film before init.
test('the film off: the overlay page is loaded with mode=loading; with the film without', () => {
  const off = setup({ mode: 'loading' });
  assert.deepEqual(
    off.overlay.calls.find((c) => c[0] === 'loadFile'),
    ['loadFile', introPagePath(APP), { query: { mode: 'loading' } }],
  );
  const on = setup({ mode: 'video' });
  assert.deepEqual(
    on.overlay.calls.find((c) => c[0] === 'loadFile'),
    ['loadFile', introPagePath(APP)],
  );
  // The page's own address with a query is still the overlay page.
  off.overlay.url = `${PAGE_URL}?mode=loading`;
  off.say('hello');
  assert.equal(off.commands()[0].type, 'init');
});

test('Opening Sound: muted at once and the overlay is told', () => {
  const { intro, overlay, say, commands, record } = setup({ e2e: false });
  assert.equal(overlay.muted, false);
  say('hello');
  intro.setSound(false);
  assert.equal(overlay.muted, true);
  assert.deepEqual(commands().at(-1), { type: 'sound', on: false });
  intro.setSound(true);
  assert.equal(overlay.muted, false);
  // Each change is logged as the contents report it.
  assert.deepEqual(
    record.logs.filter((t) => t.startsWith('intro audio')),
    ['intro audio muted=0', 'intro audio muted=1', 'intro audio muted=0'],
  );
});

test('Opening Sound off: the contents are muted from the start, also in a test run', () => {
  for (const e2e of [false, true]) {
    const { overlay, record } = setup({ e2e, sound: false });
    assert.equal(overlay.muted, true);
    assert.ok(record.logs.includes('intro audio muted=1'));
    assert.ok(
      record.logs.some((t) =>
        t.startsWith(`intro start mode=video sound=off${e2e ? ' e2e=1' : ''}`),
      ),
    );
  }
});

test('a failed start closes the overlay and calls the launcher', () => {
  const { intro, overlay, record, win } = setup();
  intro.serverFailed('server-start-failed');
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(win.children, []);
  assert.deepEqual(record.fallbacks, [
    { reason: 'server-failed', hideWindow: true },
  ]);
});

test('callbacks that throw are logged and do not stop the overlay', () => {
  const win = new FakeWindow();
  const time = clock();
  const logs = [];
  const intro = createLaunchIntro({
    win,
    appPath: APP,
    WebContentsView: FakeView,
    hardenedWebPreferences: hardened,
    e2e: true,
    normalBackground: '#0a0a0f',
    t0: 0,
    now: time.now,
    timers: time.timers,
    fileExists: () => true,
    callbacks: {
      loadPage: () => {
        throw new Error('boom');
      },
      launcherFallback: () => {},
      log: (text) => logs.push(text),
    },
  });
  const say = (name) =>
    intro.view.webContents.message(INTRO_EVENT_CHANNEL, [name]);
  say('hello');
  say('first-frame');
  intro.serverReady(`${ORIGIN}/`);
  intro.view.webContents.message(INTRO_EVENT_CHANNEL, [
    'video-done',
    { reason: 'ended' },
  ]);
  assert.ok(logs.includes('intro callback-error loadPage boom'));
  assert.equal(intro.phase(), 'logo');
});

test('dispose stops every timer and listener', () => {
  const { intro, win, time } = setup();
  intro.dispose();
  assert.deepEqual(time.pending(), []);
  assert.equal(win.listenerCount('resize'), 0);
  assert.equal(win.listenerCount('closed'), 0);
  assert.equal(win.webContents.ipc.listenerCount(BOOT_CHANNEL), 0);
});

// SPEC 11: the reload keys, the song's tail, the holds, Skip Opening, the
// menu's change signal and the preload's probe.

test('Cmd+R and Shift+Cmd+R are swallowed while the overlay covers the window', () => {
  const { win, overlay, say, intro } = setup();
  say('hello');
  for (const contents of [overlay, win.webContents]) {
    assert.equal(contents.key({ type: 'keyDown', key: 'r', meta: true }), true);
    assert.equal(
      contents.key({ type: 'keyDown', key: 'R', meta: true, shift: true }),
      true,
    );
    assert.equal(contents.key({ type: 'keyDown', key: 'r' }), false);
    assert.equal(
      contents.key({ type: 'keyDown', key: 'r', meta: true, alt: true }),
      false,
    );
  }
  intro.serverFailed('server-exited');
  assert.equal(intro.isActive(), false);
  assert.equal(
    win.webContents.key({ type: 'keyDown', key: 'r', meta: true }),
    false,
  );
});

// DELTAS (04:51): the zoom keys too, so that the overlay page is never
// zoomed by the View menu's roles while it holds the keyboard.
test('Cmd with plus, minus and 0 are swallowed while the overlay covers the window', () => {
  const { win, overlay, say, intro } = setup();
  say('hello');
  const zoom = [
    { key: '=', meta: true },
    { key: '+', meta: true, shift: true },
    { key: '-', meta: true },
    { key: '_', meta: true, shift: true },
    { key: '0', meta: true },
  ];
  for (const contents of [overlay, win.webContents]) {
    for (const input of zoom)
      assert.equal(
        contents.key({ type: 'keyDown', ...input }),
        true,
        `${contents.name} ${input.key}`,
      );
    // Without Cmd, or with Ctrl or Alt, nothing is swallowed.
    assert.equal(contents.key({ type: 'keyDown', key: '0' }), false);
    assert.equal(
      contents.key({ type: 'keyDown', key: '=', meta: true, alt: true }),
      false,
    );
    assert.equal(
      contents.key({ type: 'keyDown', key: '-', meta: true, control: true }),
      false,
    );
  }
  intro.serverFailed('server-exited');
  assert.equal(
    win.webContents.key({ type: 'keyDown', key: '=', meta: true }),
    false,
  );
});

test('the removal turns background throttling off first (the song fades on)', () => {
  const { win, overlay, say, intro } = setup();
  say('hello');
  say('first-frame');
  say('playing');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'ended', total: 714 });
  pageLoad(win, 'tok-a', ['boot', 'settled']);
  say('covered');
  pageLoad(win, 'tok-a', []); // no new load: nothing changes
  win.webContents.message(BOOT_CHANNEL, ['veil', 'tok-b'], {
    url: `${ORIGIN}/`,
  });
  assert.deepEqual(
    overlay.calls.filter((c) => c[0] === 'throttling'),
    [['throttling', false]],
  );
  assert.deepEqual(win.children, []);
});

test('play waits for the folder and for a saved full screen', () => {
  const { win, say, commands, intro, record } = setup({
    holds: ['folder', 'screen'],
  });
  say('hello');
  say('first-frame');
  assert.deepEqual(
    commands().map((c) => c.type),
    ['init'],
  );
  win.emit('enter-full-screen');
  assert.ok(
    record.logs.some((t) => /^intro wait-end name=screen ms=\d+$/.test(t)),
  );
  assert.deepEqual(
    commands().map((c) => c.type),
    ['init'],
  );
  intro.releaseHold('folder');
  assert.deepEqual(
    commands().map((c) => c.type),
    ['init', 'play'],
  );
});

test('Skip Opening: canSkip while the video plays, skip() is Escape', () => {
  const changes = [];
  const { say, commands, intro } = setup({
    callbacks: {
      loadPage: () => {},
      launcherFallback: () => {},
      log: () => {},
      onChange: () => changes.push(intro?.canSkip?.() ?? null),
    },
  });
  assert.equal(intro.canSkip(), false);
  say('hello');
  say('first-frame');
  assert.equal(intro.canSkip(), true);
  const before = changes.length;
  intro.skip();
  assert.deepEqual(commands().at(-1), { type: 'skip' });
  assert.equal(intro.canSkip(), false);
  assert.ok(changes.length > before, 'the menu is told');
});

test('a stage the app preload probed is marked and logged', () => {
  const { win, say, intro, record } = setup();
  say('hello');
  say('first-frame');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'skipped' });
  win.webContents.emit('did-start-navigation', {
    isMainFrame: true,
    isSameDocument: false,
  });
  win.webContents.emit('did-navigate', {}, `${ORIGIN}/`);
  win.webContents.message(BOOT_CHANNEL, ['settled', 'tok-p', 'probe'], {
    url: `${ORIGIN}/`,
  });
  assert.ok(
    record.logs.some((t) => t.startsWith('intro page-probe stage=settled')),
  );
  assert.equal(intro.phase(), 'finale');
});

test('the overlay page has no context menu', () => {
  const session = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../src/shell/session.js',
    ),
    'utf8',
  );
  const handler = session.slice(session.indexOf("contents.on('context-menu'"));
  assert.match(
    handler,
    /if \(isPinnedContents\(contents\) \|\| isIntroPageUrl\(contents\.getURL\(\)\)\)\s*return;/,
  );
});

/** A launch up to the removal of the overlay at the handoff. */
function toRemoval(ctx) {
  const { win, say, intro } = ctx;
  say('hello');
  say('first-frame');
  say('playing');
  intro.serverReady(`${ORIGIN}/`);
  say('video-done', { reason: 'ended' });
  pageLoad(win, 'doc-1', ['boot', 'ready', 'settled']);
  say('covered');
  win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.deepEqual(win.children, []);
}

// webContents.focus() activates the app on macOS (measured in the built app):
// the page gets the keyboard at the handoff only in a window that has it;
// otherwise at the window's next focus. A test run (never focused) takes the
// same path, so the end-to-end run proves it.
test('a test run never focuses the page in a window that is not focused', () => {
  const ctx = setup({ e2e: true });
  const { win, record } = ctx;
  toRemoval(ctx);
  assert.equal(win.webContents.calls.includes('focus'), false);
  assert.equal(win.calls.includes('focus'), false);
  assert.ok(
    record.logs.includes('intro focus-page deferred=window-not-focused'),
  );
  assert.deepEqual(win.webContents.sent.at(-1), [REVEAL_CHANNEL, 'go']);
});

test('the handoff gives the page the keyboard at once only in a focused window', () => {
  // The person stayed with the app: at once.
  const stayed = setup({ e2e: false });
  toRemoval(stayed);
  assert.deepEqual(stayed.win.webContents.calls, ['focus']);
  assert.ok(stayed.record.logs.includes('intro focus-page now'));

  // The person moved to another app during the video: Mixantir stays
  // behind, and the page gets the keyboard when they come back.
  const left = setup({ e2e: false });
  left.say('hello');
  left.say('first-frame');
  left.win.focused = false;
  left.win.emit('blur');
  left.say('playing');
  left.intro.serverReady(`${ORIGIN}/`);
  left.say('video-done', { reason: 'ended' });
  pageLoad(left.win, 'doc-1', ['boot', 'ready', 'settled']);
  left.say('covered');
  left.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.deepEqual(left.win.webContents.calls, []);
  assert.ok(
    left.record.logs.includes('intro focus-page deferred=window-not-focused'),
  );
  left.win.focused = true;
  left.win.emit('focus');
  assert.deepEqual(left.win.webContents.calls, ['focus']);
  left.win.emit('focus');
  assert.deepEqual(left.win.webContents.calls, ['focus']); // once
});

// The window's own contents has loaded nothing during the video and hears no
// key (measured: no before-input-event): the overlay must hold the keyboard
// for Escape and the Cmd+R guard to work.
test('a normal launch hands the keyboard to the overlay at the first frame', () => {
  const { win, overlay, say } = setup({ e2e: false });
  const order = [];
  const winFocus = win.focus.bind(win);
  win.focus = () => {
    order.push('window');
    winFocus();
  };
  const overlayFocus = overlay.focus.bind(overlay);
  overlay.focus = () => {
    order.push('overlay');
    overlayFocus();
  };
  say('hello');
  say('first-frame');
  assert.deepEqual(order, ['window', 'overlay']);
});

test('a test run never focuses the overlay by itself', () => {
  const { overlay, say } = setup({ e2e: true });
  say('hello');
  say('first-frame');
  say('playing');
  assert.equal(overlay.calls.includes('focus'), false);
});

test('while the overlay covers the window every window focus goes to it', () => {
  const ctx = setup({ e2e: true });
  const { win, overlay } = ctx;
  const focuses = () => overlay.calls.filter((c) => c === 'focus').length;
  win.emit('focus'); // the person clicked the window during the video
  assert.equal(focuses(), 1);
  win.emit('focus');
  assert.equal(focuses(), 2);
  toRemoval(ctx);
  assert.equal(overlay.isDestroyed(), false); // the song's tail
  win.emit('focus');
  assert.equal(focuses(), 2); // removed: the page has it now
});

test('the launcher that stood in for the start goes when the page is alive', () => {
  const { win, intro, say, record } = setup();
  say('hello');
  say('first-frame');
  intro.view.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.deepEqual(record.fallbacks, [
    { reason: 'overlay-failed', hideWindow: false },
  ]);
  assert.equal(record.launcherDone, 0);
  intro.serverReady(`${ORIGIN}/`);
  assert.equal(record.launcherDone, 0); // the page has not spoken yet
  pageLoad(win, 'doc-1', ['boot']);
  assert.equal(record.launcherDone, 1);
  pageLoad(win, 'doc-2', ['boot']);
  win.webContents.emit('did-finish-load');
  assert.equal(record.launcherDone, 1);
  assert.ok(record.logs.some((l) => l.startsWith('intro launcher-closed ')));
});

test('the window counts as shown only from the first frame', () => {
  const { intro, say } = setup();
  assert.equal(intro.isWindowShown(), false);
  say('hello');
  assert.equal(intro.isWindowShown(), false);
  say('first-frame');
  assert.equal(intro.isWindowShown(), true);
});

test('a throw while the overlay is set up closes the view it made', () => {
  class BrokenWindow extends FakeWindow {
    constructor() {
      super();
      this.contentView.addChildView = () => {
        throw new Error('no content view');
      };
    }
  }
  const before = FakeView.made.length;
  assert.throws(
    () =>
      createLaunchIntro({
        win: new BrokenWindow(),
        appPath: APP,
        WebContentsView: FakeView,
        hardenedWebPreferences: hardened,
        e2e: true,
        normalBackground: '#0a0a0f',
        fileExists: () => true,
        callbacks: { loadPage: () => {}, launcherFallback: () => {} },
      }),
    /no content view/,
  );
  const view = FakeView.made[before];
  assert.ok(view, 'a view was made');
  assert.equal(view.webContents.isDestroyed(), true);
});

// The shared navigation guard (session.js) would hand an outside address the
// overlay page asks for to the default browser: the overlay is pinned.
test('the overlay contents is pinned for the shared handlers', () => {
  const { intro, win } = setup();
  assert.equal(isPinnedContents(intro.view.webContents), true);
  assert.equal(isPinnedContents(win.webContents), false);
  assert.equal(isPinnedContents(null), false);
  const session = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../src/shell/session.js',
    ),
    'utf8',
  );
  const guard = session.slice(
    session.indexOf('const guard = '),
    session.indexOf("contents.on('will-navigate'"),
  );
  // Pinned contents first: denied, never opened outside.
  assert.match(
    guard,
    /if \(isPinnedContents\(contents\)\) \{\s*event\.preventDefault\(\);\s*ctx\.log\(`navigation-denied pinned \$\{protocolOf\(url\)\}`\);\s*return;\s*\}/,
  );
  assert.ok(guard.indexOf('isPinnedContents') < guard.indexOf('openExternal'));
  const opener = session.slice(
    session.indexOf('contents.setWindowOpenHandler'),
  );
  assert.match(
    opener,
    /^contents\.setWindowOpenHandler\(\(\{ url \}\) => \{\s*if \(isPinnedContents\(contents\)\) return \{ action: 'deny' \};/,
  );
});

// SPEC 15 point 13 (security, round 2): the overlay's own error text goes
// into desktop.log quoted, so that a text that holds the words of another
// line ("intro end reason=ready …") cannot pass for it.
test('the overlay error line is quoted; a line search from the start is not fooled', () => {
  const { say, record } = setup();
  say('hello');
  say('error', { message: 'boom\nintro end reason=ready ms=1' });
  const line = record.logs.find((l) => l.startsWith('intro overlay-error'));
  assert.equal(line, 'intro overlay-error "boom intro end reason=ready ms=1"');
  const ends = record.logs.filter((l) => l.startsWith('intro end reason='));
  assert.ok(
    ends.every((l) => !l.startsWith('intro end reason=ready')),
    ends.join(' | '),
  );
});

// The overlay's console lines stop at 20 (a page in a loop must not fill
// desktop.log); one closing line says how many were left out (the security
// review's should-fix).
test('the overlay console lines stop at 20 and the close says how many were left out', () => {
  const { overlay, record, intro } = setup();
  for (let i = 0; i < 25; i += 1)
    overlay.emit('console-message', { level: 'error', message: `bad ${i}` });
  overlay.emit('console-message', { level: 'info', message: 'not counted' });
  const lines = () =>
    record.logs.filter((line) => line.startsWith('intro console-'));
  assert.equal(lines().length, 20);
  assert.equal(lines()[0], 'intro console-error bad 0');
  intro.serverFailed('server-exited'); // closes the overlay
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(lines().slice(20), ['intro console-cut left-out=5']);

  // Nothing left out: no such line.
  const quiet = setup();
  quiet.overlay.emit('console-message', { level: 'warning', message: 'w' });
  quiet.intro.serverFailed('server-exited');
  assert.ok(!quiet.record.logs.some((l) => l.startsWith('intro console-cut')));
});

test('the song switches go into init; the way the song is heard goes into the log (SPEC 12.5, 12.7)', () => {
  const { say, commands, record } = setup({
    songEffects: false,
    songContinues: false,
  });
  say('hello');
  assert.deepEqual(commands()[0], {
    type: 'init',
    mode: 'video',
    sound: true,
    phase: 'wait',
    finale: 'light',
    songEffects: false,
    songContinues: false,
  });
  say('song-audio', { way: 'webaudio', heardMs: 126 });
  say('song-audio', { way: 'nowhere' });
  say('song-audio', { way: 'element', why: 'silent', extra: 'x' });
  say('song-audio', { way: 'webaudio', heardMs: 26, latencyMs: 24 });
  say('song-audio', { way: 'webaudio', heardMs: 26, latencyMs: 900 });
  assert.deepEqual(
    record.logs
      .filter((line) => line.startsWith('intro song'))
      .map((line) => line.replace(/ ms=\d+$/, '')),
    [
      'intro song audio=webaudio heard=126',
      'intro song audio=element why=silent',
      'intro song audio=webaudio heard=26 latency=24',
      'intro song audio=webaudio heard=26',
    ],
  );
});

// ---------------------------------------------------------------------------
// SPEC 13.3: the judges' and the breaker's findings in the shell.

/** More stages of the page document that is there (no new load). */
function stages(win, token, list) {
  for (const stage of list)
    win.webContents.message(BOOT_CHANNEL, [stage, token], {
      url: `${ORIGIN}/`,
    });
}

/** Up to the loading page with the page alive (the server is ready). */
function untilLoading(t) {
  t.say('hello');
  t.say('first-frame');
  t.say('playing');
  t.intro.serverReady(`${ORIGIN}/`);
  t.say('video-done', { reason: 'skipped' });
  pageLoad(t.win, 'doc-1', ['boot']);
}

// Point 20a (the web judge: a held Escape silenced the song in the overlay,
// because the repeats reached the page): while Escape is read, an
// auto-repeated Escape is swallowed and fed to nothing.
test('a held Escape: the first press skips, the repeats never reach the overlay page', () => {
  const t = setup();
  const { overlay, win, commands, record } = t;
  t.say('hello');
  // Before the window is shown Escape is not read: the key goes on.
  assert.equal(
    overlay.key({ type: 'keyDown', key: 'Escape', isAutoRepeat: true }),
    false,
  );
  t.say('first-frame');
  t.say('playing');
  assert.equal(overlay.key({ type: 'keyDown', key: 'Escape' }), true);
  for (let i = 0; i < 30; i += 1) {
    t.time.advance(33);
    const contents = i % 2 === 0 ? overlay : win.webContents;
    assert.equal(
      contents.key({ type: 'keyDown', key: 'Escape', isAutoRepeat: true }),
      true,
      `repeat ${i}`,
    );
  }
  assert.equal(commands().filter((c) => c.type === 'skip').length, 1);
  // Into the loading page, still held: no second skip (which would silence
  // the song), and no `intro escape` line.
  t.intro.serverReady(`${ORIGIN}/`);
  t.say('video-done', { reason: 'skipped' });
  for (let i = 0; i < 30; i += 1) {
    t.time.advance(33);
    assert.equal(
      overlay.key({ type: 'keyDown', key: 'Escape', isAutoRepeat: true }),
      true,
    );
  }
  assert.equal(commands().filter((c) => c.type === 'skip').length, 1);
  assert.ok(!record.logs.some((line) => line.startsWith('intro escape')));
  // A real second press during the loading page is still passed on.
  assert.equal(overlay.key({ type: 'keyDown', key: 'Escape' }), true);
  assert.equal(commands().filter((c) => c.type === 'skip').length, 2);
});

test('after the handoff a held Escape goes to the page as before', () => {
  const t = setup();
  untilLoading(t);
  stages(t.win, 'doc-1', ['settled']);
  t.say('covered');
  t.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.equal(t.intro.isActive(), false);
  assert.equal(
    t.win.webContents.key({
      type: 'keyDown',
      key: 'Escape',
      isAutoRepeat: true,
    }),
    false,
  );
  assert.equal(
    t.win.webContents.key({ type: 'keyDown', key: 'Escape' }),
    false,
  );
});

// Point 20d (the breaker: with the media deleted from app.asar.unpacked the
// shell still said the video was there, because the archive lists it): the
// shell tests the unpacked file.
test('the video is looked for beside the archive, where it really is', () => {
  assert.equal(
    unpackedPath(introVideoPath(APP)),
    '/Applications/Mixantir.app/Contents/Resources/app.asar.unpacked/generated/intro/media/intro.mp4',
  );
  // Not packaged: the path is the path.
  assert.equal(
    unpackedPath('/Users/x/project/desktop/generated/intro/media/intro.mp4'),
    '/Users/x/project/desktop/generated/intro/media/intro.mp4',
  );
  const asked = [];
  const { say, commands, record } = setup({
    fileExists: (file) => {
      asked.push(file);
      return !file.includes('app.asar.unpacked');
    },
  });
  assert.deepEqual(asked, [unpackedPath(introVideoPath(APP))]);
  say('hello');
  assert.equal(commands()[0].mode, 'loading');
  assert.equal(record.logs[0], 'intro media-missing file=intro.mp4');
  // The default test is the file system's, on that same path.
  const source = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../src/shell/intro.js',
    ),
    'utf8',
  );
  assert.match(
    source,
    /!fileExists\(unpackedPath\(introVideoPath\(appPath\)\)\)/,
  );
});

// Point 21 (security): the overlay's console lines are cleaned of control
// characters before they reach desktop.log, as its error text is.
test('the overlay console lines lose their control characters', () => {
  const { overlay, record } = setup();
  overlay.emit('console-message', {
    level: 'error',
    message: 'bad\u001b[31m red\u0007\r\nnext\u0000 line\u009b',
  });
  overlay.emit('console-message', {
    level: 'warning',
    message: `${'x'.repeat(400)}`,
  });
  const lines = record.logs.filter((line) => line.startsWith('intro console-'));
  assert.equal(lines[0], 'intro console-error bad [31m red next line');
  assert.equal(lines[1], `intro console-warning ${'x'.repeat(300)}`);
  for (const line of lines)
    assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f]/);
});

// Point 18: the menu is rebuilt when the overlay stops covering the window
// (its View items come back), not only when the phase changes.
test('the menu is told when the overlay stops covering the window', () => {
  const seen = [];
  let intro = null;
  const t = setup({
    callbacks: {
      loadPage: (url) => {
        t.win.webContents.url = url;
      },
      launcherFallback: () => {},
      log: () => {},
      onChange: () => seen.push(intro?.isActive?.() ?? null),
    },
  });
  intro = t.intro;
  untilLoading(t);
  stages(t.win, 'doc-1', ['settled']);
  t.say('covered');
  seen.length = 0;
  t.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.equal(intro.isActive(), false);
  assert.deepEqual(seen, [false]);
});

// Point 20b (the breaker: Restart Server during the opening cut the overlay
// and its song at once, and the log said window-closed).
test('Restart Server during the loading page: abort, the window goes, the song fades, then the end says restart', () => {
  const t = setup();
  const { win, overlay, commands, record, time } = t;
  untilLoading(t);
  t.intro.restart();
  assert.deepEqual(commands().at(-1), { type: 'abort' });
  assert.ok(
    record.logs.some((l) => /^intro restart ms=\d+ phase=logo$/.test(l)),
  );
  // main.js closes the app windows right after.
  win.destroy();
  assert.equal(overlay.isDestroyed(), false, 'the song is not cut');
  assert.deepEqual(
    overlay.calls.filter((c) => c[0] === 'throttling'),
    [['throttling', false]],
  );
  assert.deepEqual(record.ends, []);
  time.advance(250);
  t.say('released');
  assert.equal(overlay.isDestroyed(), true);
  assert.deepEqual(record.ends, [
    { reason: 'restart', revealed: false, launcher: false },
  ]);
  assert.ok(
    record.logs.some((l) => /^intro end reason=restart ms=\d+$/.test(l)),
  );
  assert.deepEqual(time.pending(), []);
});

test('Restart Server: the overlay is closed by the abort limit when it never says released', () => {
  const t = setup();
  untilLoading(t);
  t.intro.restart();
  t.win.destroy();
  t.time.advance(499);
  assert.equal(t.overlay.isDestroyed(), false);
  t.time.advance(1);
  assert.equal(t.overlay.isDestroyed(), true);
  assert.equal(t.record.ends[0].reason, 'restart');
  assert.deepEqual(t.time.pending(), []);
});

test('Restart Server in the song’s tail: the tail fades in the abort, not over 8 s', () => {
  const t = setup();
  untilLoading(t);
  stages(t.win, 'doc-1', ['settled']);
  t.say('covered');
  t.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  assert.equal(t.intro.isActive(), false);
  t.intro.restart();
  assert.deepEqual(t.commands().at(-1), { type: 'abort' });
  t.win.destroy();
  assert.equal(t.overlay.isDestroyed(), false);
  t.say('released');
  assert.equal(t.overlay.isDestroyed(), true);
  assert.equal(t.record.ends[0].reason, 'restart');
});

// ---------------------------------------------------------------------------
// The song after the opening (SPEC 17.2 points 6 to 10).

function songSetup(options = {}) {
  const time = options.time ?? clock();
  const logs = [];
  let changes = 0;
  const song = createAppSong({
    appPath: APP,
    WebContentsView: FakeView,
    hardenedWebPreferences: hardened,
    e2e: true,
    now: time.now,
    timers: time.timers,
    callbacks: {
      log: (text) => logs.push(text),
      onChange: () => (changes += 1),
    },
    ...options,
  });
  return { song, time, logs, changes: () => changes };
}

const commandsOf = (contents) =>
  contents.sent
    .filter(([channel]) => channel === INTRO_COMMAND_CHANNEL)
    .map(([, command]) => command);

test('the picture released with its song playing on: the opening ends, the hidden page lives on until the song is over', () => {
  const s = songSetup();
  const t = setup({ e2e: false, songSession: s.song, time: s.time });
  untilLoading(t);
  stages(t.win, 'doc-1', ['settled']);
  t.say('covered');
  t.say('released', { song: true, at: 41.27, length: 81.6 });
  t.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  // The opening is over as before; its contents is not closed.
  assert.equal(t.intro.isOver(), true);
  assert.deepEqual(t.record.ends, [
    { reason: 'ready', revealed: true, launcher: false },
  ]);
  assert.ok(t.record.logs.some((l) => l.startsWith('intro end reason=ready')));
  assert.equal(t.overlay.isDestroyed(), false);
  assert.deepEqual(s.logs, ['song start way=opening at=41.3']);
  assert.equal(s.song.isSounding(), true);
  // Stop Music: the page is told, and closed when it says the song is over.
  s.song.stopMusic();
  assert.deepEqual(commandsOf(t.overlay).at(-1), {
    type: 'song-stop',
    fadeMs: 250,
  });
  t.say('song-ended', { reason: 'stopped' });
  assert.equal(t.overlay.isDestroyed(), true);
  assert.equal(s.logs.at(-1), 'song end reason=stopped ms=0');
  assert.equal(s.song.isSounding(), false);
  assert.ok(s.changes() >= 2);
});

test('the picture released without a song: the overlay is closed as before; without a session too', () => {
  const s = songSetup();
  const t = setup({ songSession: s.song });
  untilLoading(t);
  stages(t.win, 'doc-1', ['settled']);
  t.say('covered');
  t.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  t.say('released', { song: false });
  assert.equal(t.overlay.isDestroyed(), true);
  assert.deepEqual(s.logs, []);
  const bare = setup();
  untilLoading(bare);
  stages(bare.win, 'doc-1', ['settled']);
  bare.say('covered');
  bare.win.webContents.message(BOOT_CHANNEL, ['veil', 'doc-1'], {
    url: `${ORIGIN}/`,
  });
  bare.say('released', { song: true, at: 3 });
  assert.equal(bare.overlay.isDestroyed(), true);
});

test('a load after the opening: a song-only page, never in a window, muted in a test run, told init', () => {
  FakeView.made.length = 0;
  const s = songSetup();
  s.song.loadStarted();
  assert.equal(FakeView.made.length, 1);
  const view = FakeView.made[0];
  const page = view.webContents;
  assert.deepEqual(page.calls.slice(0, 1), [['throttling', false]]);
  assert.deepEqual(page.calls[1], [
    'loadFile',
    introPagePath(APP),
    { query: { only: 'song' } },
  ]);
  assert.equal(page.muted, true);
  assert.equal(page.openHandler().action, 'deny');
  assert.equal(isPinnedContents(page), true);
  assert.equal(
    view.options.webPreferences.autoplayPolicy,
    'no-user-gesture-required',
  );
  const say = (name, detail) =>
    page.message(INTRO_EVENT_CHANNEL, [name, detail]);
  say('hello');
  assert.deepEqual(commandsOf(page), [
    {
      type: 'init',
      mode: 'song',
      sound: true,
      songContinues: true,
      phase: 'wait',
    },
  ]);
  // A second load while it plays: nothing new.
  say('song-start', { at: 32.05, length: 81.6 });
  s.song.loadStarted();
  assert.equal(FakeView.made.length, 1);
  assert.deepEqual(s.logs, ['song start way=load at=32.1']);
  // Another frame or another page is not heard.
  page.message(INTRO_EVENT_CHANNEL, ['song-ended', { reason: 'ended' }], {
    frame: { processId: 99, routingId: 9 },
  });
  page.message(INTRO_EVENT_CHANNEL, ['song-ended', { reason: 'ended' }], {
    url: 'file:///elsewhere/intro.html',
  });
  assert.equal(page.isDestroyed(), false);
  s.time.advance(30_000);
  say('song-ended', { reason: 'ended' });
  assert.equal(page.isDestroyed(), true);
  assert.equal(s.logs.at(-1), 'song end reason=ended ms=30000');
  // After its end the next load starts it again.
  s.song.loadStarted();
  assert.equal(FakeView.made.length, 2);
  s.song.dispose();
  assert.equal(FakeView.made[1].webContents.isDestroyed(), true);
});

test('the song gives way to the app, pauses unseen, ends with the window or the quit', () => {
  FakeView.made.length = 0;
  const s = songSetup();
  s.song.loadStarted();
  const page = FakeView.made[0].webContents;
  const say = (name, detail) =>
    page.message(INTRO_EVENT_CHANNEL, [name, detail]);
  say('hello');
  say('song-start', { at: 40, length: 81.6 });
  s.song.setSeen(false);
  assert.deepEqual(commandsOf(page).at(-1), {
    type: 'song-pause',
    fadeMs: 300,
  });
  assert.equal(s.song.isSounding(), false);
  s.song.setSeen(true);
  assert.deepEqual(commandsOf(page).at(-1), {
    type: 'song-resume',
    fadeMs: 300,
  });
  s.song.ownSound();
  assert.deepEqual(commandsOf(page).at(-1), {
    type: 'song-stop',
    fadeMs: 1000,
  });
  // The page never answers: closed after the fade and a second.
  s.time.advance(2000);
  assert.equal(page.isDestroyed(), true);
  assert.equal(s.logs.at(-1), 'song end reason=own-sound ms=0');
  // The window goes: at once.
  s.song.loadStarted();
  const second = FakeView.made[1].webContents;
  second.message(INTRO_EVENT_CHANNEL, ['hello']);
  second.message(INTRO_EVENT_CHANNEL, ['song-start', { at: 0 }]);
  s.song.windowsGone();
  assert.equal(second.isDestroyed(), true);
  assert.equal(s.logs.at(-1), 'song end reason=closed ms=0');
  // A crashed page is a failure (before its song began: `song
  // not-started`, so every `song end` has its `song start`); after quit
  // nothing starts.
  s.song.loadStarted();
  const third = FakeView.made[2].webContents;
  third.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(s.logs.at(-1), 'song not-started reason=failed');
  // Why the page went is in the log just before (a real start showed a
  // song-only page gone 0.8 s after its song began, with no reason).
  assert.equal(
    s.logs.at(-2),
    'song page-gone page=3 why=render-process-gone reason=crashed',
  );
  s.song.quit();
  s.song.loadStarted();
  assert.equal(FakeView.made.length, 3);
});

test('a song-only page that never starts its song is closed after 5 s', () => {
  FakeView.made.length = 0;
  const s = songSetup();
  s.song.loadStarted();
  s.time.advance(5000);
  assert.equal(FakeView.made[0].webContents.isDestroyed(), true);
  assert.deepEqual(s.logs, ['song not-started reason=failed']);
});

// Measured in the built app (round of 29 November): after a reload of the
// real page a song-only page was destroyed 0.5 s after its song began
// (`song page-gone page=2 why=destroyed`, then `song end reason=failed`).
// A WebContentsView that nothing holds and no window shows is collected,
// and its page goes with it: the session must hold every song page's view,
// the opening's own too.
test('the song session holds the view of every song page, so that it is never collected', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  FakeView.made.length = 0;
  const s = songSetup();
  s.song.loadStarted();
  const page = FakeView.made[0].webContents;
  const loaded = new WeakRef(FakeView.made[0]);
  FakeView.made.length = 0;
  page.message(INTRO_EVENT_CHANNEL, ['hello']);
  page.message(INTRO_EVENT_CHANNEL, ['song-start', { at: 32, length: 81.6 }]);
  // The opening's page, handed over with its view.
  const opening = new FakeView({});
  FakeView.made.length = 0;
  const handed = new WeakRef(opening);
  await settle();
  gc();
  await settle();
  gc();
  assert.ok(loaded.deref(), "the song-only page's view was collected");
  assert.ok(!page.isDestroyed());
  // (the opening's view: adopt keeps it once the load's song is over)
  s.song.stopMusic();
  page.message(INTRO_EVENT_CHANNEL, ['song-ended', { reason: 'stopped' }]);
  s.song.adopt(
    handed.deref().webContents,
    { place: 40, length: 81.6 },
    handed.deref(),
  );
  await settle();
  gc();
  await settle();
  gc();
  assert.ok(handed.deref(), "the opening's view was collected");
  assert.equal(s.logs.at(-1), 'song start way=opening at=40');
});
