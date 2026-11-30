import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { STRIP_SETUP_SCRIPT } from '../src/core/navigation.js';
import {
  SETUP_FALLBACK_MS,
  SETUP_SETTLE_MS,
  createSetupStripper,
} from '../src/core/setupStrip.js';

const ORIGIN = 'http://localhost:4174';

function fakeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
    pendingCount: () => pending.size,
  };
}

function fakeSession() {
  const calls = [];
  const ses = {
    listener: null,
    calls,
    webRequest: {
      onCompleted(filter, listener) {
        calls.push(filter);
        ses.listener = filter === null ? null : listener;
      },
    },
  };
  return ses;
}

function fakeWindow(id = 7) {
  const contents = new EventEmitter();
  contents.id = id;
  contents.destroyed = false;
  contents.scripts = [];
  contents.isDestroyed = () => contents.destroyed;
  contents.executeJavaScript = (code) => {
    contents.scripts.push(code);
    return Promise.resolve();
  };
  contents.destroy = () => {
    contents.destroyed = true;
    contents.emit('destroyed');
  };
  return { webContents: contents };
}

function setup() {
  const clock = fakeClock();
  const ses = fakeSession();
  const logs = [];
  const stripper = createSetupStripper({
    session: () => ses,
    log: (line) => logs.push(line),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });
  return { clock, ses, logs, stripper };
}

test('the delays are those of D25', () => {
  assert.equal(SETUP_SETTLE_MS, 1000);
  assert.equal(SETUP_FALLBACK_MS, 20_000);
});

test('strips 1 s after the page’s own status request completed', () => {
  const { clock, ses, stripper } = setup();
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  assert.deepEqual(ses.calls[0], { urls: [`${ORIGIN}/api/setup/status*`] });
  clock.advance(10);
  win.webContents.emit('did-navigate');
  ses.listener({
    webContentsId: 7,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now(),
  });
  clock.advance(SETUP_SETTLE_MS - 1);
  assert.deepEqual(win.webContents.scripts, []);
  clock.advance(1);
  assert.deepEqual(win.webContents.scripts, [STRIP_SETUP_SCRIPT]);
  assert.equal(ses.calls.at(-1), null, 'listener removed');
  assert.equal(clock.pendingCount(), 0);
  assert.equal(win.webContents.listenerCount('did-finish-load'), 0);
  assert.equal(win.webContents.listenerCount('did-navigate'), 0);
  assert.equal(win.webContents.listenerCount('destroyed'), 0);
});

test('a status request completing before the new page committed is ignored (R23)', () => {
  // The old page may still have its own status request in flight when
  // Settings… starts loading the new address.
  const { clock, ses, stripper } = setup();
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  clock.advance(5);
  ses.listener({
    webContentsId: 7,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now(),
  });
  clock.advance(SETUP_SETTLE_MS * 3);
  assert.deepEqual(win.webContents.scripts, [], 'old page request ignored');
  win.webContents.emit('did-navigate');
  clock.advance(5);
  ses.listener({
    webContentsId: 7,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now(),
  });
  clock.advance(SETUP_SETTLE_MS);
  assert.deepEqual(win.webContents.scripts, [STRIP_SETUP_SCRIPT]);
});

test('ignores other windows, other addresses and earlier requests', () => {
  const { clock, ses, stripper } = setup();
  const win = fakeWindow(7);
  stripper.stripSetupLater(win, ORIGIN);
  ses.listener({
    webContentsId: 8,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now(),
  });
  ses.listener({
    webContentsId: 7,
    url: 'http://localhost:4175/api/setup/status',
    timestamp: clock.now(),
  });
  ses.listener({
    webContentsId: 7,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now() - 1,
  });
  clock.advance(SETUP_SETTLE_MS * 5);
  assert.deepEqual(win.webContents.scripts, []);
});

test('falls back to 20 s after the page finished loading', () => {
  const { clock, stripper } = setup();
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  win.webContents.emit('did-finish-load');
  clock.advance(SETUP_FALLBACK_MS - 1);
  assert.deepEqual(win.webContents.scripts, []);
  clock.advance(1);
  assert.deepEqual(win.webContents.scripts, [STRIP_SETUP_SCRIPT]);
});

test('a closed window cancels the strip and runs nothing', () => {
  const { clock, ses, stripper } = setup();
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  win.webContents.emit('did-finish-load');
  win.webContents.destroy();
  assert.equal(ses.calls.at(-1), null);
  assert.equal(win.webContents.listenerCount('did-navigate'), 0);
  clock.advance(SETUP_FALLBACK_MS * 2);
  assert.deepEqual(win.webContents.scripts, []);
  assert.equal(clock.pendingCount(), 0);
});

test('a strip for a new window replaces the pending one (restart case)', () => {
  const { clock, ses, stripper } = setup();
  const oldWin = fakeWindow(7);
  stripper.stripSetupLater(oldWin, 'http://localhost:4173');
  oldWin.webContents.destroy();
  const newWin = fakeWindow(9);
  stripper.stripSetupLater(newWin, ORIGIN);
  assert.deepEqual(ses.calls.at(-1), {
    urls: [`${ORIGIN}/api/setup/status*`],
  });
  newWin.webContents.emit('did-navigate');
  ses.listener({
    webContentsId: 9,
    url: `${ORIGIN}/api/setup/status`,
    timestamp: clock.now(),
  });
  clock.advance(SETUP_SETTLE_MS);
  assert.deepEqual(oldWin.webContents.scripts, []);
  assert.deepEqual(newWin.webContents.scripts, [STRIP_SETUP_SCRIPT]);
});

test('a second strip while one is pending cancels the first', () => {
  const { clock, stripper } = setup();
  const first = fakeWindow(7);
  const second = fakeWindow(9);
  stripper.stripSetupLater(first, ORIGIN);
  first.webContents.emit('did-finish-load');
  stripper.stripSetupLater(second, ORIGIN);
  second.webContents.emit('did-finish-load');
  clock.advance(SETUP_FALLBACK_MS);
  assert.deepEqual(first.webContents.scripts, []);
  assert.deepEqual(second.webContents.scripts, [STRIP_SETUP_SCRIPT]);
  assert.equal(first.webContents.listenerCount('did-finish-load'), 0);
});

test('a failing listener install leaves the 20 s fallback and logs', () => {
  const clock = fakeClock();
  const logs = [];
  const stripper = createSetupStripper({
    session: () => ({
      webRequest: {
        onCompleted(filter) {
          if (filter !== null) throw new Error('boom');
        },
      },
    }),
    log: (line) => logs.push(line),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  assert.deepEqual(logs, ['setup-watch-error boom']);
  win.webContents.emit('did-finish-load');
  clock.advance(SETUP_FALLBACK_MS);
  assert.deepEqual(win.webContents.scripts, [STRIP_SETUP_SCRIPT]);
});

test('a failing script is logged, not thrown', async () => {
  const { clock, logs, stripper } = setup();
  const win = fakeWindow();
  win.webContents.executeJavaScript = () => Promise.reject(new Error('gone'));
  stripper.stripSetupLater(win, ORIGIN);
  win.webContents.emit('did-finish-load');
  clock.advance(SETUP_FALLBACK_MS);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(logs, ['setup-strip-error gone']);
});

test('an already destroyed window gets no script', () => {
  const { clock, stripper } = setup();
  const win = fakeWindow();
  stripper.stripSetupLater(win, ORIGIN);
  win.webContents.emit('did-finish-load');
  win.webContents.destroyed = true; // destroyed without the event
  clock.advance(SETUP_FALLBACK_MS);
  assert.deepEqual(win.webContents.scripts, []);
});
