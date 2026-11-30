// The log view of src/ui/launcher.js (T16, Help → Show Server Log), run on
// the real launcher.html in happy-dom (the project's own copy). happy-dom has
// no layout, so the log element gets a small model of one: a fixed height per
// line, a window height the test can change, and scrollTop clamped as in a
// browser (a clamp or a scroll fires `scroll`, as in Chromium).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = path.resolve(DESK, '..');
const { Window } = createRequire(path.join(PROJECT, 'package.json'))(
  'happy-dom',
);

const HTML = fs.readFileSync(path.join(DESK, 'src/ui/launcher.html'), 'utf8');
const SCRIPT = fs.readFileSync(path.join(DESK, 'src/ui/launcher.js'), 'utf8');
const LINE_PX = 15;
// The log's height inside a 760 × 520 window, and after the reader made the
// window 120 px shorter.
const TALL_PX = 420;
const SHORT_PX = 300;

const lines = (count, from = 0) =>
  Array.from({ length: count }, (_, i) => `line ${from + i} ${'x'.repeat(40)}`);

function logState(logTail) {
  return {
    view: 'log',
    status: '',
    hint: null,
    notice: 'Also saved in /tmp/server.log',
    startedAt: Date.now(),
    logTail,
    failure: null,
    app: { name: 'Mixantir', version: '0.1.0' },
  };
}

/** Loads the page with a stub `gevLauncher` and a layout model on the log. */
function openPage(t) {
  const window = new Window({ url: `file://${DESK}/src/ui/launcher.html` });
  t.after(() => window.happyDOM.close());
  const { document } = window;
  const main = /<main[\s\S]*<\/main>/.exec(HTML);
  assert.ok(main, 'launcher.html has no <main>');
  document.body.innerHTML = main[0];

  const log = document.querySelector('[data-role="log"]');
  const geometry = { client: TALL_PX, top: 0 };
  const contentHeight = () => {
    const text = log.textContent;
    return text === '' ? 0 : text.split('\n').length * LINE_PX;
  };
  const maxTop = () => Math.max(0, contentHeight() - geometry.client);
  const fireScroll = () => log.dispatchEvent(new window.Event('scroll'));
  const clamp = () => {
    const clamped = Math.min(geometry.top, maxTop());
    if (clamped !== geometry.top) {
      geometry.top = clamped;
      fireScroll();
    }
  };
  Object.defineProperty(log, 'clientHeight', {
    configurable: true,
    get: () => geometry.client,
  });
  Object.defineProperty(log, 'scrollHeight', {
    configurable: true,
    get: () => Math.max(geometry.client, contentHeight()),
  });
  Object.defineProperty(log, 'scrollTop', {
    configurable: true,
    get: () => Math.min(geometry.top, maxTop()),
    set: (value) => {
      const next = Math.max(0, Math.min(Number(value) || 0, maxTop()));
      if (next === geometry.top) return;
      geometry.top = next;
      fireScroll();
    },
  });

  let push = null;
  window.gevLauncher = {
    onState: (callback) => {
      push = callback;
    },
    action: () => {},
  };
  // The page's own timer (seconds elapsed) is not needed here and would keep
  // the test process alive.
  new Function('window', 'document', 'setInterval', 'clearInterval', SCRIPT)(
    window,
    document,
    () => 0,
    () => {},
  );
  assert.equal(typeof push, 'function', 'the page did not ask for its state');

  return {
    window,
    document,
    log,
    push: (logTail) => {
      push(logState(logTail));
      clamp();
    },
    /** Distance from the bottom of the view to the end of the log. */
    distance: () => log.scrollHeight - log.scrollTop - log.clientHeight,
    /** The reader scrolls to `top`. */
    scrollTo: (top) => {
      log.scrollTop = top;
    },
    /** The reader resizes the window: the log gets `px` high. */
    resize: (px) => {
      geometry.client = px;
      clamp();
      window.dispatchEvent(new window.Event('resize'));
    },
  };
}

test('the log view shows the lines it is given, as text', (t) => {
  const page = openPage(t);
  page.push([]);
  const root = page.document.getElementById('launcher');
  assert.equal(root.dataset.view, 'log');
  assert.equal(
    page.document.querySelector('[data-role="title"]').textContent,
    'Server Log',
  );
  assert.equal(
    page.document.querySelector('[data-role="status"]').textContent,
    'The server has not printed anything yet.',
  );
  assert.equal(page.log.hidden, true);

  page.push([
    '[desktop-server] ready on http://localhost:4345/',
    '<img src=x onerror="window.hit=1"><a href="https://example.com">x</a>',
  ]);
  assert.equal(page.log.hidden, false);
  assert.equal(
    page.log.textContent,
    '[desktop-server] ready on http://localhost:4345/\n' +
      '<img src=x onerror="window.hit=1"><a href="https://example.com">x</a>',
  );
  assert.equal(page.log.children.length, 0, 'a line became markup');
  assert.equal(
    page.document.querySelector('[data-role="notice"]').textContent,
    'Also saved in /tmp/server.log',
  );
});

test('the log view follows new lines while it is at the end', (t) => {
  const page = openPage(t);
  page.push(lines(200));
  assert.equal(page.distance(), 0);
  page.push(lines(200, 1));
  assert.equal(page.distance(), 0);
  page.push(lines(200, 2));
  assert.equal(page.distance(), 0);
});

test('a reader who scrolled up keeps their place', (t) => {
  const page = openPage(t);
  page.push(lines(200));
  page.scrollTo(100);
  page.push(lines(200, 1));
  assert.equal(page.log.scrollTop, 100);
  page.push(lines(200, 2));
  assert.equal(page.log.scrollTop, 100);
  // Back at the end, it follows again.
  page.scrollTo(page.log.scrollHeight);
  page.push(lines(200, 3));
  assert.equal(page.distance(), 0);
});

test('a smaller window does not stop the view from following', (t) => {
  const page = openPage(t);
  page.push(lines(200));
  assert.equal(page.distance(), 0);
  page.resize(SHORT_PX);
  assert.equal(page.distance(), 0, 'not at the end after the resize');
  page.push(lines(200, 1));
  assert.equal(page.distance(), 0, 'not following after the resize');
  page.push(lines(200, 2));
  assert.equal(page.distance(), 0);
  page.resize(TALL_PX);
  page.push(lines(200, 3));
  assert.equal(page.distance(), 0);
});

test('a resize leaves a reader who scrolled up where they are', (t) => {
  const page = openPage(t);
  page.push(lines(200));
  page.scrollTo(100);
  page.resize(SHORT_PX);
  assert.equal(page.log.scrollTop, 100);
  page.push(lines(200, 1));
  assert.equal(page.log.scrollTop, 100);
});

test('the same lines again leave the text node alone', (t) => {
  const page = openPage(t);
  const tail = lines(50);
  page.push(tail);
  const node = page.log.firstChild;
  page.push([...tail]);
  // assert.ok, not assert.equal: a failing equal would print a whole DOM.
  assert.ok(page.log.firstChild === node, 'the log text was replaced');
});

test('a selection inside the log survives new lines until it is cleared', (t) => {
  const page = openPage(t);
  page.push(lines(200));
  const selection = page.window.getSelection();
  const range = page.document.createRange();
  range.setStart(page.log.firstChild, 10);
  range.setEnd(page.log.firstChild, 500);
  selection.removeAllRanges();
  selection.addRange(range);
  assert.equal(String(selection).length, 490);

  page.push(lines(200, 1));
  assert.equal(String(selection).length, 490, 'the selection was cleared');
  assert.ok(page.log.textContent.startsWith('line 0 '));

  // Once the reader clicks elsewhere, the newest lines appear.
  selection.removeAllRanges();
  page.document.dispatchEvent(new page.window.Event('selectionchange'));
  assert.ok(page.log.textContent.startsWith('line 1 '));
  assert.equal(page.distance(), 0);
});
