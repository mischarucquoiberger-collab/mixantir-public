// public/intro/flags.js decides the opening's mode before the first paint.
// Its text runs here in a fresh DOM (happy-dom) for every combination that
// matters: address switches, automation, embedding, the Mac app's
// data-mx-shell, first and later loads, storage that throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const SOURCE = readFileSync(
  new URL('../../public/intro/flags.js', import.meta.url),
  'utf8',
);
const LOOK = JSON.parse(
  readFileSync(new URL('./data/look.json', import.meta.url), 'utf8'),
);

function run({
  search = '',
  webdriver = false,
  shell = null,
  played = false,
  shellSeen = false,
  storage = 'ok',
  embedInline = false,
  userAgent = 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36',
  scriptSrc = 'http://localhost:5311/intro/flags.js',
  connection = undefined,
  hash = '',
  readyState = null,
  name = '',
} = {}) {
  const win = new Window({ url: `http://localhost:5311/${search}${hash}` });
  const document = win.document;
  if (readyState)
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: typeof readyState === 'function' ? readyState : () => readyState,
    });
  if (shell !== null)
    document.documentElement.setAttribute('data-mx-shell', shell);
  if (played) win.sessionStorage.setItem('gev:intro-played:v1', '1');
  if (shellSeen) win.sessionStorage.setItem('gev:intro-shell-seen:v1', '1');
  if (scriptSrc)
    Object.defineProperty(document, 'currentScript', {
      configurable: true,
      value: { src: scriptSrc },
    });
  const timers = [];
  const listeners = [];
  const fakeWindow = {
    name,
    location: win.location,
    navigator: { webdriver, userAgent, connection },
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    get sessionStorage() {
      if (storage === 'missing') throw new Error('SecurityError');
      if (storage === 'throws')
        return {
          getItem() {
            throw new Error('SecurityError');
          },
          setItem() {
            throw new Error('QuotaExceededError');
          },
        };
      return win.sessionStorage;
    },
    setTimeout(fn, ms) {
      timers.push({ fn, ms });
      return timers.length;
    },
  };
  if (embedInline) fakeWindow.GEV_EMBED_INLINE = true;
  const before = new Set(Object.keys(fakeWindow));
  new Function('window', 'document', SOURCE)(fakeWindow, document);
  const html = document.documentElement;
  const root = document.getElementById('mx-intro');
  return {
    win,
    html,
    root,
    video: root?.querySelector('video') ?? null,
    timers,
    listeners,
    /** A key press as the window's capture listeners would see it. */
    key(key) {
      const event = {
        key,
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      for (const l of [...listeners]) if (l.type === 'keydown') l.fn(event);
      return event;
    },
    mode: html.getAttribute('data-mx-intro'),
    gate: html.getAttribute('data-mx-gate'),
    newGlobals: Object.keys(fakeWindow).filter((key) => !before.has(key)),
    session: (key) => win.sessionStorage.getItem(key),
    close: () => win.close(),
  };
}

const cases = [
  // [label, options, expected mode]
  ['a first load in a browser', {}, 'full'],
  ['a later load in the same tab', { played: true }, 'loading'],
  ['?intro=0', { search: '?intro=0' }, 'off'],
  ['?intro=0 on a later load', { search: '?intro=0', played: true }, 'off'],
  ['automation (navigator.webdriver)', { webdriver: true }, 'off'],
  ['automation with ?intro=1', { webdriver: true, search: '?intro=1' }, 'full'],
  [
    'automation with ?intro=1, later load',
    { webdriver: true, search: '?intro=1', played: true },
    'loading',
  ],
  ['?welcome=0 (the check scripts)', { search: '?welcome=0' }, 'off'],
  ['?welcome=0&intro=1', { search: '?welcome=0&intro=1' }, 'full'],
  [
    '?intro=full on a later load',
    { search: '?intro=full', played: true },
    'full',
  ],
  [
    '?intro=full under automation',
    { webdriver: true, search: '?intro=full' },
    'full',
  ],
  ['?intro=loading on a first load', { search: '?intro=loading' }, 'loading'],
  [
    '?intro=loading under automation',
    { webdriver: true, search: '?intro=loading' },
    'loading',
  ],
  ['?embed=1', { search: '?embed=1' }, 'off'],
  ['?embed=1&intro=full', { search: '?embed=1&intro=full' }, 'off'],
  ['the MCP panel (GEV_EMBED_INLINE)', { embedInline: true }, 'off'],
  [
    'the MCP panel with ?intro=1',
    { embedInline: true, search: '?intro=1' },
    'off',
  ],
  ['Mac app launch window, first load', { shell: 'overlay' }, 'shell'],
  [
    'Mac app launch window, later load',
    { shell: 'overlay', shellSeen: true },
    'loading',
  ],
  [
    'Mac app launch window ignores ?intro=full',
    { shell: 'overlay', search: '?intro=full' },
    'shell',
  ],
  [
    'Mac app launch window ignores ?intro=0 (only the shell counts there)',
    { shell: 'overlay', search: '?intro=0' },
    'shell',
  ],
  [
    "Electron without the Mac app's word (a failed preload)",
    { userAgent: 'Mozilla/5.0 Chrome/140 Electron/39.2.0 Safari/537.36' },
    'off',
  ],
  [
    'Electron without the word, even with ?intro=full',
    {
      userAgent: 'Mozilla/5.0 Chrome/140 Electron/39.2.0 Safari/537.36',
      search: '?intro=full',
    },
    'off',
  ],
  [
    "Electron with the Mac app's word",
    {
      userAgent: 'Mozilla/5.0 Chrome/140 Electron/39.2.0 Safari/537.36',
      shell: 'overlay',
    },
    'shell',
  ],
  ['Mac app, another window', { shell: 'page' }, 'loading'],
  ['Mac app says off', { shell: 'off' }, 'off'],
  [
    'Mac app says off, even with ?intro=full',
    { shell: 'off', search: '?intro=full' },
    'off',
  ],
  ['Mac app overlay gone', { shell: 'gone' }, 'off'],
  ['Mac app with an empty value', { shell: '' }, 'off'],
  ['Mac app under automation', { shell: 'overlay', webdriver: true }, 'shell'],
  ['storage that throws', { storage: 'throws' }, 'full'],
  ['storage that is missing', { storage: 'missing' }, 'full'],
  [
    'storage that throws, Mac launch window',
    { storage: 'throws', shell: 'overlay' },
    'shell',
  ],
  [
    'storage that throws, ?intro=0',
    { storage: 'throws', search: '?intro=0' },
    'off',
  ],
  // SPEC 11.9 point 50: a link that carries a view gets the short page.
  ['a shared view (a hash)', { hash: '#lat=35.68&lon=139.77' }, 'loading'],
  ['a story link', { search: '?story=tokyo' }, 'loading'],
  // The Stories landing (src/stories/boot.js counts ?stories as a link too).
  ['a link to the Stories landing', { search: '?stories' }, 'loading'],
  ['a search link', { search: '?q=tokyo' }, 'loading'],
  ['a view link (?v=)', { search: '?v=abc' }, 'loading'],
  ['a layers link (?l=)', { search: '?l=flights' }, 'loading'],
  ['?lo= and ?sl=', { search: '?lo=1&sl=2' }, 'loading'],
  ['an empty hash is no view', { hash: '#' }, 'full'],
  // A share link carries its view in the path (src/share/shareLinkPath.js).
  ['a share link (/share/<code>)', { search: 'share/AQcXyZ' }, 'loading'],
  [
    'a share link under a base path',
    { search: 'gev/share/AQcXyZ/' },
    'loading',
  ],
  ['a folder named share without a code', { search: 'share/' }, 'full'],
  [
    '?intro=full with a shared view',
    { search: '?intro=full', hash: '#lat=1' },
    'full',
  ],
  [
    'a shared view under automation stays off',
    { webdriver: true, hash: '#lat=1' },
    'off',
  ],
  [
    'a shared view inside the Mac app: only the shell counts',
    { shell: 'overlay', hash: '#lat=1' },
    'shell',
  ],
  [
    'a browser asking to save data',
    { connection: { saveData: true } },
    'loading',
  ],
  ['a browser not saving data', { connection: { saveData: false } }, 'full'],
  // SPEC 17.2 point 5: the film only with ?intro=film, always.
  ['?intro=film', { search: '?intro=film' }, 'full'],
  [
    '?intro=film on a later load',
    { search: '?intro=film', played: true },
    'full',
  ],
  [
    '?intro=film under automation',
    { webdriver: true, search: '?intro=film' },
    'full',
  ],
  ['?embed=1&intro=film', { search: '?embed=1&intro=film' }, 'off'],
  [
    'Mac app launch window ignores ?intro=film',
    { shell: 'overlay', search: '?intro=film' },
    'shell',
  ],
];

/** Whether a case asks for the film (only ?intro=film does). */
const filmAsked = (options, expected) =>
  expected === 'full' && /(^|[?&])intro=film(&|$)/.test(options.search ?? '');

for (const [label, options, expected] of cases) {
  test(`flags.js: ${label} -> ${expected}`, () => {
    const r = run(options);
    try {
      assert.equal(r.mode, expected);
      assert.deepEqual(r.newGlobals, [], 'no global is added');
      if (expected === 'off') {
        assert.equal(r.root, null, 'no element when off');
        assert.equal(r.html.querySelectorAll('video, audio, img').length, 0);
        assert.equal(r.gate, null);
        assert.equal(r.timers.length, 0, 'not even a timer');
        assert.equal(r.listeners.length, 0, 'not even a listener');
        assert.deepEqual(
          [...r.html.children].map((el) => el.localName),
          ['head', 'body'],
          "the DOM is exactly today's",
        );
        return;
      }
      assert.ok(r.root, 'the root exists');
      assert.equal(r.root.parentNode, r.html, 'appended to <html>');
      assert.equal(r.root.getAttribute('aria-hidden'), 'true');
      const style = r.root.getAttribute('style');
      for (const rule of ['position:fixed', 'z-index:9000'])
        assert.ok(style.replace(/\s/g, '').includes(rule), rule);
      assert.doesNotMatch(
        style,
        /pointer-events/,
        'intro.css decides (an inline value would beat mx-passive)',
      );
      assert.match(style, /background[^;]*(#000|rgb\(0, 0, 0\))/);
      assert.equal(r.timers.length, 1);
      assert.equal(r.timers[0].ms, 4000);
      if (filmAsked(options, expected)) {
        assert.equal(r.gate, 'closed');
        assert.ok(r.video, 'full mode makes the video');
        assert.equal(
          r.video.getAttribute('src'),
          'http://localhost:5311/intro/media/intro.mp4',
        );
        assert.equal(
          r.video.getAttribute('poster'),
          'http://localhost:5311/intro/poster.webp',
        );
        assert.equal(r.video.preload, 'auto');
        assert.ok(r.video.hasAttribute('playsinline'));
        assert.ok(
          !r.video.hasAttribute('autoplay'),
          'paused: it starts nothing',
        );
        assert.equal(r.video.parentNode.className, 'mx-frame');
        assert.equal(
          r.video.getAttribute('controlslist'),
          'nodownload nofullscreen noremoteplayback',
        );
        assert.ok(r.video.hasAttribute('disablepictureinpicture'));
        assert.match(
          r.video.getAttribute('data-mx-at') ?? '0',
          /^\d+$/,
          'when the request began',
        );
        assert.ok(r.video.hasAttribute('disableremoteplayback'));
        const frame = r.video.parentNode.getAttribute('style');
        assert.match(
          frame,
          /url\("http:\/\/localhost:5311\/intro\/poster\.webp"\)/,
          'frame 0 lies under the video as a picture',
        );
        // (happy-dom cannot parse max(min()) sizes; the text says it, and
        // scripts/qa-intro.mjs measures the box in Chrome.)
        assert.ok(
          SOURCE.includes(
            'width:max(100vw, min(100vh * 1276 / 720, 100vw * 1276 / 640));',
          ),
          'narrow windows keep 640 frame pixels',
        );
        assert.equal(r.listeners.length, 1, 'Escape is caught at once');
      } else {
        // Without the film (the splash, the short page, the stand-by):
        // nothing of it is asked for, and the app's start is not held.
        assert.equal(r.gate, null, 'only the film closes the gate');
        assert.equal(r.video, null);
        assert.equal(r.html.querySelectorAll('video, img').length, 0);
        assert.doesNotMatch(
          r.root.getAttribute('style'),
          /poster|intro\.mp4/,
          'no poster, no film',
        );
        assert.ok(SOURCE.includes('PLATE +'), 'the plate as the background');
        assert.ok(
          SOURCE.includes(
            "'\") 50% 50% / max(100vw, min(100vh * 1276 / 720, 100vw * 1276 / 640)) auto no-repeat'",
          ),
          "the plate has the frame's mapping",
        );
        assert.equal(r.listeners.length, 0);
      }
    } finally {
      r.close();
    }
  });
}

test('flags.js catches Escape at once when the film is to play and notes an early press for the host', () => {
  const r = run({ search: '?intro=film' });
  const early = r.key('Escape');
  assert.equal(early.prevented, true, "not the browser's Stop");
  assert.equal(r.html.getAttribute('data-mx-skip'), '1');
  r.html.removeAttribute('data-mx-skip');
  assert.equal(r.key('a').prevented, false, 'other keys pass');
  r.html.setAttribute('data-mx-alive', '1');
  const late = r.key('Escape');
  assert.equal(late.prevented, true);
  assert.equal(
    r.html.getAttribute('data-mx-skip'),
    null,
    'the host has it from now on',
  );
  r.root.remove();
  r.key('Escape');
  assert.equal(r.listeners.length, 0, 'gone with the root');
  r.close();
});

test('flags.js remembers the Mac launch window only on its first load', () => {
  const first = run({ shell: 'overlay' });
  assert.equal(first.session('gev:intro-shell-seen:v1'), '1');
  first.close();
  const page = run({ shell: 'page' });
  assert.equal(page.session('gev:intro-shell-seen:v1'), null);
  page.close();
});

test('flags.js never writes the played mark itself (the host does, at the end of the video)', () => {
  const r = run();
  assert.equal(r.session('gev:intro-played:v1'), null);
  r.close();
  const link = run({ hash: '#lat=1' });
  assert.equal(link.session('gev:intro-played:v1'), null, 'nor for a link');
  link.close();
});

test('flags.js lets go of its Escape listener once the host is alive or the failsafe ends it', () => {
  const alive = run({ search: '?intro=film' });
  alive.html.setAttribute('data-mx-alive', '1');
  alive.timers[0].fn();
  assert.equal(alive.listeners.length, 0, 'the host has the keys');
  alive.close();
  const dead = run({ search: '?intro=film' });
  dead.timers[0].fn();
  assert.equal(dead.listeners.length, 0);
  dead.close();
});

test('flags.js: the first load is the splash without the film (SPEC 17.2 point 5)', () => {
  const r = run();
  assert.equal(r.mode, 'full');
  assert.equal(r.video, null, 'no video element');
  assert.equal(r.html.querySelectorAll('video, img').length, 0, 'no poster');
  assert.equal(r.gate, null, "the app's start is not held back");
  assert.equal(r.listeners.length, 0, 'Escape belongs to the host (the song)');
  // The plate is the root's background, as on the short page (happy-dom
  // cannot parse its max(min()) size; the case table checks the source).
  r.close();
});

test('flags.js failsafe: without data-mx-alive within 4 s the gate opens and the root goes', () => {
  const dead = run({ search: '?intro=film' });
  dead.timers[0].fn();
  assert.equal(
    dead.mode === 'full' && dead.html.getAttribute('data-mx-intro'),
    'off',
  );
  assert.equal(dead.html.getAttribute('data-mx-gate'), 'open');
  assert.equal(dead.win.document.getElementById('mx-intro'), null);
  assert.equal(dead.video.getAttribute('src'), null, 'the video is let go');
  dead.close();
  const alive = run({ search: '?intro=film' });
  alive.html.setAttribute('data-mx-alive', '1');
  alive.timers[0].fn();
  assert.equal(alive.html.getAttribute('data-mx-intro'), 'full');
  assert.equal(alive.html.getAttribute('data-mx-gate'), 'closed');
  assert.ok(alive.win.document.getElementById('mx-intro'));
  alive.close();
  const short = run({ played: true });
  short.timers[0].fn();
  assert.equal(
    short.html.getAttribute('data-mx-gate'),
    null,
    'no gate to open',
  );
  assert.equal(short.html.getAttribute('data-mx-intro'), 'off');
  short.close();
});

test('flags.js failsafe waits while a stylesheet is still loading (the host cannot run before it), up to a limit', () => {
  const r = run();
  const link = r.win.document.createElement('link');
  link.rel = 'stylesheet';
  r.win.document.head.appendChild(link);
  Object.defineProperty(link, 'sheet', { configurable: true, value: null });
  r.timers.shift().fn();
  assert.equal(r.html.getAttribute('data-mx-intro'), 'full', 'still waiting');
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, 500);
  Object.defineProperty(link, 'sheet', { configurable: true, value: {} });
  r.timers.shift().fn();
  assert.equal(
    r.html.getAttribute('data-mx-intro'),
    'off',
    'loaded: the host had its chance',
  );
  r.close();
  const slow = run();
  const pending = slow.win.document.createElement('link');
  pending.rel = 'stylesheet';
  slow.win.document.head.appendChild(pending);
  Object.defineProperty(pending, 'sheet', { configurable: true, value: null });
  let fired = 0;
  while (slow.timers.length) {
    slow.timers.shift().fn();
    fired += 1;
  }
  assert.equal(fired, 1 + 12000 / 500, 'gives up after 4 s + 12 s');
  assert.equal(slow.html.getAttribute('data-mx-intro'), 'off');
  slow.close();
});

test('flags.js takes its folder from its own address (another base works)', () => {
  const r = run({
    scriptSrc: 'http://localhost:5311/app/intro/flags.js',
    search: '?intro=film',
  });
  assert.equal(
    r.root.getAttribute('data-mx-assets'),
    'http://localhost:5311/app/intro/',
  );
  assert.equal(
    r.video.getAttribute('src'),
    'http://localhost:5311/app/intro/media/intro.mp4',
  );
  r.close();
  const none = run({ scriptSrc: '' });
  assert.equal(
    none.root.getAttribute('data-mx-assets'),
    'http://localhost:5311/intro/',
  );
  none.close();
});

test('flags.js uses the file names of the look table', () => {
  const plate = LOOK.layers.find((layer) => layer.id === 'plate');
  assert.equal(LOOK.video.src, 'media/intro.mp4');
  assert.equal(LOOK.video.poster, 'poster.webp');
  assert.equal(plate.src, 'plate.png');
  for (const name of [LOOK.video.src, LOOK.video.poster, plate.src])
    assert.ok(SOURCE.includes(`'${name}'`), name);
});

test('flags.js is a classic script: no module syntax, no arrow functions, nothing left global', () => {
  assert.doesNotMatch(SOURCE, /^\s*(import|export)\s/m);
  assert.doesNotMatch(SOURCE, /=>/);
  assert.match(
    SOURCE.trim(),
    /^\/\*[\s\S]*\*\/\s*\(function \(\) \{[\s\S]*\}\)\(\);$/,
  );
});

test("flags.js failsafe waits for the page's deferred scripts (the built page's 3D engine, the first module) and gives the host 4 s from then (SPEC 11.10 point 61)", () => {
  const realNow = Date.now;
  let clock = 1000;
  Date.now = () => clock;
  try {
    let state = 'loading';
    const r = run({ readyState: () => state });
    clock += 4000;
    r.timers.shift().fn();
    assert.equal(
      r.html.getAttribute('data-mx-intro'),
      'full',
      'parsing: waiting',
    );
    assert.equal(r.timers[0].ms, 500);
    // Parsed; the deferred scripts are still loading (5.7 MB of 3D engine).
    state = 'interactive';
    clock += 2000;
    r.timers.shift().fn();
    assert.equal(
      r.html.getAttribute('data-mx-intro'),
      'full',
      'scripts: waiting',
    );
    // They have run: the host gets its 4 s from now.
    r.win.document.dispatchEvent(new r.win.Event('DOMContentLoaded'));
    clock += 3500;
    r.timers.shift().fn();
    assert.equal(r.html.getAttribute('data-mx-intro'), 'full', 'within 4 s');
    clock += 600;
    r.timers.shift().fn();
    assert.equal(
      r.html.getAttribute('data-mx-intro'),
      'off',
      'the host had its 4 s after the scripts ran',
    );
    r.close();
    // A host that comes alive meanwhile keeps its root.
    let aliveState = 'loading';
    const alive = run({ readyState: () => aliveState });
    aliveState = 'interactive';
    clock += 4000;
    alive.timers.shift().fn();
    alive.html.setAttribute('data-mx-alive', '1');
    alive.timers.shift().fn();
    assert.equal(alive.html.getAttribute('data-mx-intro'), 'full');
    assert.ok(alive.win.document.getElementById('mx-intro'));
    alive.close();
    // Still a limit: scripts that never run end it after 4 s + 12 s.
    let stuckState = 'loading';
    const stuck = run({ readyState: () => stuckState });
    stuckState = 'interactive';
    let fired = 0;
    while (stuck.timers.length) {
      clock += 500;
      stuck.timers.shift().fn();
      fired += 1;
    }
    assert.equal(fired, 1 + 12000 / 500);
    assert.equal(stuck.html.getAttribute('data-mx-intro'), 'off');
    stuck.close();
  } finally {
    Date.now = realNow;
  }
});

test("flags.js: when storage throws, the tab's name keeps the once-per-tab mark (a reload is the short page)", () => {
  const first = run({ storage: 'throws' });
  assert.equal(first.mode, 'full', 'the first load plays the film');
  first.close();
  const reload = run({ storage: 'throws', name: 'mx-intro-played' });
  assert.equal(reload.mode, 'loading', 'the mark from the first load counts');
  reload.close();
  const other = run({ storage: 'throws', name: 'something else' });
  assert.equal(other.mode, 'full', 'a name without the mark does not');
  other.close();
  const ok = run({ name: 'mx-intro-played' });
  assert.equal(ok.mode, 'full', 'with working storage only storage counts');
  ok.close();
});
