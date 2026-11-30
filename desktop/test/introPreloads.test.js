// The two preloads of the launch overlay, run in a VM context with a fake
// `electron`, a fake <html> and a fake MutationObserver: the overlay's
// window.mxIntroHost (SPEC 10) and the app preload's attributes (SPEC 6).
// The real order in Electron (the attribute is there before the page's
// first script) is shown by the harness in the lane report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  STAGE_PATTERN,
  parseShellArgument,
} from '../src/core/introMessages.js';
import { SHELL_ARGUMENT_CASES } from './helpers/introCases.js';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INTRO_PRELOAD = fs.readFileSync(
  path.join(DESK, 'src/preload/introPreload.cjs'),
  'utf8',
);
const APP_PRELOAD = fs.readFileSync(
  path.join(DESK, 'src/preload/appPreload.cjs'),
  'utf8',
);

const plain = (value) => JSON.parse(JSON.stringify(value));

function fakeElectron() {
  const sent = [];
  const listeners = new Map();
  const exposed = [];
  const executed = [];
  return {
    sent,
    exposed,
    executed,
    emit(channel, ...args) {
      for (const fn of listeners.get(channel) ?? []) fn({}, ...args);
    },
    module: {
      contextBridge: {
        exposeInMainWorld: (name, api) => exposed.push([name, api]),
        executeInMainWorld: (spec) => executed.push(spec),
      },
      ipcRenderer: {
        send: (...args) => sent.push(args),
        sendSync: (...args) => {
          sent.push(['sync', ...args]);
          return null;
        },
        on: (channel, fn) => {
          if (!listeners.has(channel)) listeners.set(channel, []);
          listeners.get(channel).push(fn);
        },
      },
    },
  };
}

function runPreload(source, globals) {
  const electron = globals.electron;
  const context = vm.createContext({
    require: (name) => {
      if (name !== 'electron') throw new Error(`require(${name}) refused`);
      return electron.module;
    },
    module: { exports: {} },
    console,
    ...globals.extra,
  });
  vm.runInContext(source, context, { filename: 'preload.cjs' });
  return context;
}

// ---------------------------------------------------------------------------
// The overlay preload.

function overlayPreload() {
  const electron = fakeElectron();
  const timers = [];
  runPreload(INTRO_PRELOAD, {
    electron,
    extra: { setTimeout: (fn) => timers.push(fn) },
  });
  assert.equal(electron.exposed.length, 1);
  const [name, host] = electron.exposed[0];
  return {
    electron,
    name,
    host,
    runTimers: () => {
      while (timers.length) timers.shift()();
    },
  };
}

test('the overlay preload exposes exactly mxIntroHost { send, onCommand }', () => {
  const { name, host, electron } = overlayPreload();
  assert.equal(name, 'mxIntroHost');
  assert.deepEqual(Object.keys(host).sort(), ['onCommand', 'send']);
  assert.deepEqual(electron.executed, []);
});

test('send carries a name and plain data on gev-desktop:intro-event', () => {
  const { host, electron } = overlayPreload();
  host.send('hello');
  host.send('video-done', { reason: 'ended', total: 746, fn: () => 1 });
  host.send('covered', null);
  host.send(42, {});
  const circular = {};
  circular.self = circular;
  host.send('error', circular);
  // Objects made inside the VM have its own prototypes: compare as data.
  assert.deepEqual(plain(electron.sent), [
    ['gev-desktop:intro-event', 'hello', null],
    ['gev-desktop:intro-event', 'video-done', { reason: 'ended', total: 746 }],
    ['gev-desktop:intro-event', 'covered', null],
    ['gev-desktop:intro-event', 'error', null],
  ]);
});

test('commands before onCommand are kept and delivered in order', () => {
  const { host, electron, runTimers } = overlayPreload();
  const got = [];
  electron.emit('gev-desktop:intro-command', { type: 'init', mode: 'video' });
  electron.emit('gev-desktop:intro-command', {
    type: 'stage',
    stage: 'server',
  });
  electron.emit('gev-desktop:intro-command', 'junk');
  electron.emit('gev-desktop:intro-command', { notype: true });
  host.onCommand((command) => got.push(command.type));
  assert.deepEqual(got, []); // after the page's current script
  electron.emit('gev-desktop:intro-command', { type: 'play' }); // queued behind
  runTimers();
  assert.deepEqual(got, ['init', 'stage', 'play']);
  electron.emit('gev-desktop:intro-command', { type: 'skip' });
  assert.deepEqual(got, ['init', 'stage', 'play', 'skip']);
});

test('a throwing page callback does not stop the next command', () => {
  const { host, electron } = overlayPreload();
  const got = [];
  host.onCommand((command) => {
    got.push(command.type);
    if (command.type === 'play') throw new Error('page bug');
  });
  electron.emit('gev-desktop:intro-command', { type: 'play' });
  electron.emit('gev-desktop:intro-command', { type: 'stage', stage: 'page' });
  assert.deepEqual(got, ['play', 'stage']);
  host.onCommand('not a function');
  electron.emit('gev-desktop:intro-command', { type: 'finale' });
  assert.deepEqual(got, ['play', 'stage', 'finale']);
});

test('at most 256 commands are kept for a page that never listens', () => {
  const { host, electron, runTimers } = overlayPreload();
  for (let i = 0; i < 300; i += 1)
    electron.emit('gev-desktop:intro-command', {
      type: 'stage',
      stage: `s${i}`,
    });
  const got = [];
  host.onCommand((command) => got.push(command.stage));
  runTimers();
  assert.equal(got.length, 256);
  assert.equal(got[0], 's0');
});

// ---------------------------------------------------------------------------
// The app preload.

class FakeElement {
  constructor(dom) {
    this.dom = dom;
    this.attrs = new Map();
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    const oldValue = this.getAttribute(name);
    this.attrs.set(name, String(value));
    this.dom.record(this, {
      type: 'attributes',
      attributeName: name,
      oldValue,
    });
  }
}

function fakeDom({ withHtml }) {
  const observers = [];
  const dom = {
    pending: [],
    record(target, record) {
      for (const o of observers) {
        if (o.target !== target || !o.options.attributes) continue;
        if (!o.options.attributeFilter.includes(record.attributeName)) continue;
        o.queue.push({
          ...record,
          oldValue: o.options.attributeOldValue ? record.oldValue : null,
        });
      }
    },
    /** The microtask checkpoint: every observer gets its batch. */
    flush() {
      for (const o of observers) {
        if (o.queue.length === 0 || o.disconnected) continue;
        const batch = o.queue.splice(0);
        o.callback(batch);
      }
    },
  };
  const document = { documentElement: withHtml ? new FakeElement(dom) : null };
  class MutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.queue = [];
      this.disconnected = false;
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      observers.push(this);
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  const addHtml = () => {
    document.documentElement = new FakeElement(dom);
    for (const o of observers)
      if (o.target === document && o.options.childList)
        o.queue.push({ type: 'childList' });
    dom.flush();
    return document.documentElement;
  };
  return { dom, document, MutationObserver, addHtml, observers };
}

function appPreload({ argv = [], withHtml = true, timers = null } = {}) {
  const electron = fakeElectron();
  const fake = fakeDom({ withHtml });
  runPreload(APP_PRELOAD, {
    electron,
    extra: {
      process: { argv },
      document: fake.document,
      MutationObserver: fake.MutationObserver,
      ...(timers ? { setTimeout: timers.setTimeout, Date: timers.Date } : {}),
    },
  });
  const boots = () =>
    electron.sent
      .filter(([channel]) => channel === 'gev-desktop:boot')
      .map(([, stage]) => stage);
  return { electron, ...fake, boots };
}

test('the app preload keeps the prompt bridge and adds no global', () => {
  const { electron } = appPreload();
  assert.equal(electron.exposed.length, 0);
  assert.equal(electron.executed.length, 1);
  assert.equal(typeof electron.executed[0].func, 'function');
  assert.equal(electron.executed[0].args.length, 1);
  electron.executed[0].args[0]('Question?', 'default');
  assert.deepEqual(plain(electron.sent.at(-1)), [
    'sync',
    'gev-desktop:prompt',
    { message: 'Question?', defaultValue: 'default' },
  ]);
});

test('data-mx-shell follows the window argument, the same rule as core', () => {
  for (const [argv, expected] of SHELL_ARGUMENT_CASES) {
    const { document } = appPreload({ argv });
    assert.equal(
      document.documentElement.getAttribute('data-mx-shell'),
      expected,
      JSON.stringify(argv),
    );
    assert.equal(parseShellArgument(argv), expected);
  }
});

test('data-mx-shell is written as soon as <html> appears', () => {
  const { document, addHtml, boots } = appPreload({
    argv: ['--mx-shell=overlay'],
    withHtml: false,
  });
  assert.equal(document.documentElement, null);
  const html = addHtml();
  assert.equal(html.getAttribute('data-mx-shell'), 'overlay');
  assert.deepEqual(boots(), []);
});

test('every new data-mx-boot value is sent once, batches included', () => {
  const { document, dom, boots, electron } = appPreload();
  const html = document.documentElement;
  html.setAttribute('data-mx-boot', 'boot');
  dom.flush();
  html.setAttribute('data-mx-boot', 'scene');
  html.setAttribute('data-mx-boot', 'viewer');
  html.setAttribute('data-mx-boot', 'viewer');
  html.setAttribute('data-mx-boot', 'tiles');
  dom.flush();
  html.setAttribute('data-mx-boot', 'Not A Stage');
  html.setAttribute('data-mx-boot', 'ready');
  dom.flush();
  html.setAttribute('data-other', 'x');
  dom.flush();
  assert.deepEqual(boots(), ['boot', 'scene', 'viewer', 'tiles', 'ready']);
  // One token for the whole document.
  const tokens = new Set(
    electron.sent
      .filter(([channel]) => channel === 'gev-desktop:boot')
      .map(([, , token]) => token),
  );
  assert.equal(tokens.size, 1);
  const [token] = tokens;
  assert.match(token, /^[a-z0-9]+-[a-z0-9]+$/);
  assert.ok(token.length <= 64);
});

test('a boot value set before the observer started is sent', () => {
  const fake = fakeDom({ withHtml: true });
  fake.document.documentElement.attrs.set('data-mx-boot', 'boot');
  const electron = fakeElectron();
  runPreload(APP_PRELOAD, {
    electron,
    extra: {
      process: { argv: [] },
      document: fake.document,
      MutationObserver: fake.MutationObserver,
    },
  });
  assert.deepEqual(
    electron.sent.filter(([c]) => c === 'gev-desktop:boot').map(([, s]) => s),
    ['boot'],
  );
});

test('the veil is sent as the stage veil, again only after it went away', () => {
  const { document, dom, boots } = appPreload();
  const html = document.documentElement;
  html.setAttribute('data-mx-veil', 'up');
  dom.flush();
  html.setAttribute('data-mx-veil', 'up');
  dom.flush();
  html.setAttribute('data-mx-veil', 'down');
  dom.flush();
  html.setAttribute('data-mx-veil', 'up');
  dom.flush();
  assert.deepEqual(boots(), ['veil', 'veil']);
});

test('at most 64 stage messages per document', () => {
  const { document, dom, boots } = appPreload();
  const html = document.documentElement;
  for (let i = 0; i < 100; i += 1) {
    html.setAttribute('data-mx-boot', `s${i}`);
    dom.flush();
  }
  assert.equal(boots().length, 64);
  assert.ok(boots().every((stage) => STAGE_PATTERN.test(stage)));
});

test('reveal: cover and go set data-mx-handoff, gone sets data-mx-shell', () => {
  const { document, electron } = appPreload({ argv: ['--mx-shell=overlay'] });
  const html = document.documentElement;
  electron.emit('gev-desktop:reveal', 'cover');
  assert.equal(html.getAttribute('data-mx-handoff'), 'cover');
  electron.emit('gev-desktop:reveal', 'go');
  assert.equal(html.getAttribute('data-mx-handoff'), 'go');
  electron.emit('gev-desktop:reveal', 'nonsense');
  electron.emit('gev-desktop:reveal', { value: 'gone' });
  assert.equal(html.getAttribute('data-mx-shell'), 'overlay');
  electron.emit('gev-desktop:reveal', 'gone');
  assert.equal(html.getAttribute('data-mx-shell'), 'gone');
  assert.equal(html.getAttribute('data-mx-handoff'), 'go');
});

test('a reveal before <html> exists is applied when it appears', () => {
  const { electron, addHtml } = appPreload({
    argv: ['--mx-shell=overlay'],
    withHtml: false,
  });
  electron.emit('gev-desktop:reveal', 'gone');
  const html = addHtml();
  assert.equal(html.getAttribute('data-mx-shell'), 'gone');
});

test('reveal: cover-dark is the black cover (SPEC 11 point 11)', () => {
  const { document, electron } = appPreload({ argv: ['--mx-shell=overlay'] });
  electron.emit('gev-desktop:reveal', 'cover-dark');
  assert.equal(
    document.documentElement.getAttribute('data-mx-handoff'),
    'cover-dark',
  );
});

/** Manual timers for the probe: run() fires what is due. */
function probeTimers() {
  let now = 0;
  const queue = [];
  return {
    setTimeout: (fn, ms) => queue.push({ fn, at: now + ms }),
    Date: { now: () => now },
    advance(ms) {
      now += ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        if (!queue[0] || queue[0].at > now) break;
        queue.shift().fn();
      }
    },
    pending: () => queue.length,
  };
}

function withLoadingScreen(fake, hidden) {
  const classes = new Set(hidden ? ['hidden'] : []);
  const screen = { classList: { contains: (name) => classes.has(name) } };
  fake.document.getElementById = (id) =>
    id === 'loading-screen' ? screen : null;
  return classes;
}

test('the probe: a silent page in the launch window is reported settled once', () => {
  const timers = probeTimers();
  const run = appPreload({ argv: ['--mx-shell=overlay'], timers });
  const classes = withLoadingScreen(run, false);
  timers.advance(500);
  timers.advance(500);
  assert.deepEqual(run.boots(), []);
  classes.add('hidden');
  timers.advance(500);
  const sent = run.electron.sent.filter(([c]) => c === 'gev-desktop:boot');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], 'settled');
  assert.equal(sent[0][3], 'probe');
  timers.advance(5000);
  assert.equal(run.boots().length, 1);
  assert.equal(timers.pending(), 0);
});

test('the probe stops when the page speaks, and runs only in the launch window', () => {
  const timers = probeTimers();
  const speaking = appPreload({ argv: ['--mx-shell=overlay'], timers });
  withLoadingScreen(speaking, true);
  speaking.document.documentElement.setAttribute('data-mx-boot', 'boot');
  speaking.dom.flush();
  timers.advance(500);
  assert.deepEqual(speaking.boots(), ['boot']);

  for (const argv of [['--mx-shell=page'], ['--mx-shell=off'], []]) {
    const other = probeTimers();
    const page = appPreload({ argv, timers: other });
    withLoadingScreen(page, true);
    other.advance(1000);
    assert.deepEqual(page.boots(), [], JSON.stringify(argv));
    assert.equal(other.pending(), 0, JSON.stringify(argv));
  }
});

test('the probe gives up after 180 s', () => {
  const timers = probeTimers();
  const run = appPreload({ argv: ['--mx-shell=overlay'], timers });
  withLoadingScreen(run, false);
  for (let i = 0; i < 400; i += 1) timers.advance(500);
  assert.equal(timers.pending(), 0);
  assert.deepEqual(run.boots(), []);
});
