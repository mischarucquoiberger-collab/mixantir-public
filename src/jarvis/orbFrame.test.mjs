// The owner's orb in the app (src/jarvis/orbFrame.js): the pure geometry of
// the stage, the talk place and the column; the host page under the app's
// content security policy, on his native calls only; and the frame's DOM
// and its places with a fake host.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COLUMN_PAD_PX,
  FIELD_END_S,
  FIELD_LIGHT,
  LIGHT_BACK_MS,
  ORB_Z_INDEX,
  SKIP_LAND_MS,
  STAGE_SLOT_FRACTION,
  TALK_LIFT_PX,
  TALK_MS,
  columnBox,
  createOrbFrame,
  defaultTalkPlace,
  hostDocument,
  stageOrb,
} from './orbFrame.js';

// The frame's srcdoc must never load or run anything in the test.
Object.assign(globalThis.happyDOM.settings, {
  disableJavaScriptFileLoading: true,
  disableJavaScriptEvaluation: true,
  disableCSSFileLoading: true,
  handleDisabledFileLoadingAsSuccess: true,
});

const HOST = new URL('../../public/jarvis/host/', import.meta.url);
const hostHtml = readFileSync(new URL('index.html', HOST), 'utf8');
const hostCss = readFileSync(new URL('host.css', HOST), 'utf8');
const hostJs = readFileSync(new URL('host.js', HOST), 'utf8');
const close = (a, b, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('the stage: his region is the top 84%, the orb centred in it with 8 px to spare', () => {
  const at = stageOrb({ width: 1728, height: 1117 });
  close(at.x, 864);
  close(at.y, (1117 * 0.84) / 2);
  close(at.radius, (1117 * 0.84) / 2 - 8);
  // A narrow window: the width decides.
  const narrow = stageOrb({ width: 400, height: 1000 });
  close(narrow.radius, 192);
  // The host's style sheet holds the same region.
  assert.match(
    hostCss,
    new RegExp(
      String.raw`\.orb-slot \{[^}]*height: ${Math.round(STAGE_SLOT_FRACTION * 100)}%;`,
    ),
  );
  assert.match(
    hostJs,
    new RegExp(
      String.raw`width: '100%', height: '${Math.round(STAGE_SLOT_FRACTION * 100)}%'`,
    ),
  );
});

test('the talk place: his talk orb, TALK_LIFT_PX above the dock, inside the window; the column holds both places', () => {
  const dock = { x: 720, y: 840, size: 64 };
  // clamp(132px, 19vmin, 184px): 171 px at 1440x900, 143.64 at 1220x756.
  const big = defaultTalkPlace(dock, { width: 1440, height: 900 });
  assert.deepEqual(big, { x: 720, y: 840 - TALK_LIFT_PX, size: 171 });
  close(defaultTalkPlace(dock, { width: 1220, height: 756 }).size, 143.64);
  assert.equal(defaultTalkPlace(dock, { width: 400, height: 300 }).size, 132);
  assert.equal(defaultTalkPlace(dock, { width: 4000, height: 3000 }).size, 184);
  // A low window keeps the talk orb inside it.
  assert.equal(
    defaultTalkPlace({ x: 100, y: 120, size: 64 }, { width: 800, height: 200 })
      .y,
    132 / 2 + 8,
  );
  // The column: both places, the pad around them, whole px, in the window.
  const col = columnBox([dock, big], { width: 1440, height: 900 });
  const half = 171 / 2 + COLUMN_PAD_PX;
  assert.deepEqual(col, {
    left: Math.floor(720 - half),
    top: Math.floor(540 - half),
    width: Math.ceil(720 + half) - Math.floor(720 - half),
    height:
      Math.min(900, Math.ceil(840 + 32 + COLUMN_PAD_PX)) -
      Math.floor(540 - half),
  });
  assert.equal(
    columnBox([{ x: 5, y: 895, size: 64 }], { width: 1440, height: 900 }).left,
    0,
  );
});

test('the host page: no inline script, style or import map; his ids are all there', () => {
  const scripts = [
    ...hostHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
  ];
  assert.equal(scripts.length, 1);
  for (const [, attrs, body] of scripts) {
    assert.match(attrs, /type="module" src="host\.js"/);
    assert.equal(body.trim(), '');
  }
  assert.doesNotMatch(hostHtml, /<style\b|\sstyle=|importmap|\son[a-z]+=/i);
  // Only what his core uses.
  const ids = [...hostHtml.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.sort(), ['orb-slot', 'poster', 'scene']);
  // Built on his native calls only: nothing of his is wrapped or cut.
  assert.doesNotMatch(
    hostJs,
    /\.prototype\b|setDrawRange\(|setMini|fraction\)/,
  );
  for (const name of [
    'ready',
    'hold',
    'play',
    'skip',
    'time',
    'setMood',
    'setLevel',
    'keystroke',
    'pulse',
    'flashError',
    'info',
  ])
    assert.match(hostJs, new RegExp(`'${name}'`), name);
  assert.match(hostJs, /cubic-bezier\(\.65, 0, \.25, 1\)/);
  const based = hostDocument(
    hostHtml,
    'http://localhost:5173/jarvis/host/index.html',
  );
  assert.match(
    based,
    /<head><base href="http:\/\/localhost:5173\/jarvis\/host\/index\.html">/,
  );
});

function fakeHost() {
  const calls = [];
  let frames = 0;
  let resolve;
  const host = {
    calls,
    ready: new Promise((r) => {
      resolve = r;
    }),
    open: (result = { ok: true, reason: 'ok' }) => resolve(result),
    play: () => calls.push(['play']),
    skip: () => calls.push(['skip']),
    time: () => 1.25,
    setMood: (name) => calls.push(['setMood', name]),
    setLevel: (level, bands) => calls.push(['setLevel', level, bands]),
    keystroke: () => calls.push(['keystroke']),
    pulse: (...args) => calls.push(['pulse', ...args]),
    flashError: () => calls.push(['flashError']),
    place: (target, ms) => {
      calls.push(['place', target, ms]);
      return ms > 0 ? new Promise((r) => setTimeout(() => r(true), ms)) : true;
    },
    info: () => ({
      ok: true,
      tier: 'high',
      hooks: { level: true },
      frames: (frames += 1),
    }),
  };
  return host;
}

function frameWith(host, options = {}) {
  const fetched = [];
  const orb = createOrbFrame({
    document,
    window,
    fetch: async (url, init) => {
      fetched.push([url, init]);
      return { ok: true, status: 200, text: async () => hostHtml };
    },
    webgl2: () => true,
    hostOf: () => host,
    ...options,
  });
  return { orb, fetched };
}

test('the frame: inert, never focused, screen-blended above the app; held hidden until staged', async () => {
  const host = fakeHost();
  const { orb, fetched } = frameWith(host);
  try {
    const el = orb.element;
    const frame = el.querySelector('iframe');
    assert.equal(el.parentNode, document.body);
    assert.equal(el.style.zIndex, String(ORB_Z_INDEX));
    assert.equal(el.style.pointerEvents, 'none');
    assert.equal(el.style.mixBlendMode, 'screen');
    assert.equal(el.getAttribute('aria-hidden'), 'true');
    assert.equal(frame.getAttribute('tabindex'), '-1');
    assert.ok(frame.hasAttribute('inert'));
    assert.equal(frame.style.pointerEvents, 'none');
    assert.equal(orb.time(), -1);
    host.open();
    assert.deepEqual(await orb.ready(), { ok: true, reason: 'ok' });
    assert.equal(fetched[0][0], 'http://localhost/jarvis/host/index.html');
    assert.equal(fetched[0][1].credentials, 'same-origin');
    // Never a transform on the frame: the slot moves inside it.
    assert.equal(frame.style.transform, '');
    assert.match(
      frame.getAttribute('srcdoc'),
      /<base href="http:\/\/localhost\/jarvis\/host\/index\.html">/,
    );
    assert.equal(frame.hasAttribute('src'), false);
    // Ready but not staged: nothing shows.
    assert.equal(el.style.opacity, '0');
    orb.stage();
    assert.equal(el.style.opacity, '1');
    assert.equal(el.dataset.jarvisOrb, 'stage');
    assert.equal(frame.style.width, '100%');
    orb.play();
    orb.skip();
    orb.setMood('speaking');
    const bands = new Float32Array(12).fill(0.5);
    orb.setLevel(0.7, bands);
    orb.setLevel(null);
    orb.keystroke();
    orb.pulse();
    orb.pulse(0.4);
    orb.flashError();
    assert.equal(orb.time(), 1.25);
    assert.deepEqual(host.calls, [
      ['place', 'stage', 0],
      ['play'],
      ['skip'],
      ['setMood', 'speaking'],
      ['setLevel', 0.7, bands],
      ['setLevel', null, undefined],
      ['keystroke'],
      ['pulse'],
      ['pulse', 0.4],
      ['flashError'],
    ]);
    orb.hide();
    assert.equal(el.style.visibility, 'hidden');
    orb.show();
    assert.equal(el.style.visibility, 'visible');
    assert.equal(orb.info().tier, 'high');
    assert.equal(orb.info().frame.mode, 'stage');
  } finally {
    orb.dispose();
  }
});

const places = (host) => host.calls.filter(([name]) => name === 'place');

test('the flight: the slot flies in the whole-window frame, then one swap at rest to the column, the orb where it was', async () => {
  const host = fakeHost();
  const { orb } = frameWith(host, { technique: 'column' });
  try {
    host.open();
    await orb.ready();
    orb.stage();
    const el = orb.element;
    const frame = el.querySelector('iframe');
    const dock = { x: 500, y: 700, size: 64 };
    const flight = orb.dock(dock, 40);
    assert.equal(el.dataset.jarvisOrb, 'flying');
    assert.equal(el.style.width, '100%');
    assert.deepEqual(places(host).at(-1), ['place', dock, 40]);
    // The orb keeps its full light all the way (his core draws the same orb).
    assert.equal(el.style.opacity, '1');
    await flight;
    assert.equal(el.dataset.jarvisOrb, 'docked');
    const talk = defaultTalkPlace(dock, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    const col = columnBox([dock, talk], {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    assert.equal(el.style.left, `${col.left}px`);
    assert.equal(el.style.top, `${col.top}px`);
    assert.equal(el.style.width, `${col.width}px`);
    assert.equal(el.style.height, `${col.height}px`);
    assert.equal(frame.style.width, '100%');
    assert.equal(frame.style.transform, '');
    // The slot at the same place on the screen, in the column's own px.
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: dock.x - col.left, y: dock.y - col.top, size: 64 },
      0,
    ]);
    assert.equal(el.style.opacity, '1');
    assert.equal(el.style.mixBlendMode, 'screen');
    assert.equal(el.style.pointerEvents, 'none');
    // Called again (a resize): the dock moves at once, the column with it.
    await orb.dock({ x: 600, y: 650, size: 64 }, 0);
    const col2 = columnBox(
      [
        { x: 600, y: 650, size: 64 },
        defaultTalkPlace(
          { x: 600, y: 650, size: 64 },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      ],
      { width: window.innerWidth, height: window.innerHeight },
    );
    assert.equal(el.style.left, `${col2.left}px`);
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: 600 - col2.left, y: 650 - col2.top, size: 64 },
      0,
    ]);
    // Back to the stage: the whole window, the stage region.
    orb.stage();
    assert.equal(el.style.width, '100%');
    assert.equal(el.style.left, '0px');
    assert.deepEqual(places(host).at(-1), ['place', 'stage', 0]);
  } finally {
    orb.dispose();
  }
});

test('the talk place: talk(open, ms) moves the slot inside the same box, a second call turns around, setTalkPlace follows', async () => {
  const host = fakeHost();
  const { orb } = frameWith(host, { technique: 'column' });
  try {
    host.open();
    await orb.ready();
    orb.stage();
    const el = orb.element;
    const dock = { x: 400, y: 600, size: 64 };
    // Asked before the orb rests: recorded, nothing moves yet.
    await orb.talk(false);
    await orb.dock(dock, 0);
    const vp = { width: window.innerWidth, height: window.innerHeight };
    const talk = { x: 400, y: 300, size: 171 };
    orb.setTalkPlace(talk);
    const col = columnBox([dock, talk], vp);
    assert.equal(el.style.left, `${col.left}px`);
    const boxBefore = [
      el.style.left,
      el.style.top,
      el.style.width,
      el.style.height,
    ];
    const opening = orb.talk(true);
    assert.equal(el.dataset.jarvisOrb, 'moving');
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: 400 - col.left, y: 300 - col.top, size: 171 },
      TALK_MS,
    ]);
    // No swap for the move: the same box.
    assert.deepEqual(
      [el.style.left, el.style.top, el.style.width, el.style.height],
      boxBefore,
    );
    // A second call in the middle turns around (the host's transition starts
    // where the slot is); the first move's end changes nothing.
    const closing = orb.talk(false, 200);
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: 400 - col.left, y: 600 - col.top, size: 64 },
      200,
    ]);
    await closing;
    assert.equal(el.dataset.jarvisOrb, 'docked');
    await opening;
    assert.equal(
      el.dataset.jarvisOrb,
      'docked',
      'the first move ends as nothing',
    );
    await orb.talk(true, 0);
    assert.equal(el.dataset.jarvisOrb, 'talk');
    assert.equal(orb.info().frame.talk.open, true);
    // A new talk place while open (a resize): the orb follows at once.
    await orb.setTalkPlace({ x: 420, y: 320, size: 150 });
    const col3 = columnBox([dock, { x: 420, y: 320, size: 150 }], vp);
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: 420 - col3.left, y: 320 - col3.top, size: 150 },
      0,
    ]);
    // The dock moves while the talk is open: the orb stays at the talk place.
    await orb.dock({ x: 410, y: 610, size: 64 }, 0);
    assert.equal(places(host).at(-1)[1].size, 150);
    assert.equal(el.dataset.jarvisOrb, 'talk');
  } finally {
    orb.dispose();
  }
});

test('the window technique: the frame stays the whole window, only the slot moves', async () => {
  const host = fakeHost();
  const { orb } = frameWith(host, { technique: 'window' });
  try {
    host.open();
    await orb.ready();
    orb.stage();
    await orb.dock({ x: 300, y: 500, size: 64 }, 20);
    assert.equal(orb.element.style.width, '100%');
    assert.deepEqual(places(host).at(-1), [
      'place',
      { x: 300, y: 500, size: 64 },
      20,
    ]);
    await orb.talk(true, 0);
    assert.equal(orb.element.style.width, '100%');
    assert.deepEqual(places(host).at(-1)[1], {
      x: 300,
      y: 500 - TALK_LIFT_PX,
      size: defaultTalkPlace(
        { x: 300, y: 500, size: 64 },
        { width: window.innerWidth, height: window.innerHeight },
      ).size,
    });
  } finally {
    orb.dispose();
  }
});

test('a skip mid-flight: the orb finishes its flight from where it is in SKIP_LAND_MS, at its full light, the frame never dark', async () => {
  const host = fakeHost();
  const { orb } = frameWith(host, { technique: 'column' });
  const el = orb.element;
  const opacities = [];
  const seen = new MutationObserver(() => opacities.push(el.style.opacity));
  try {
    host.open();
    await orb.ready();
    orb.stage();
    seen.observe(el, { attributes: true, attributeFilter: ['style'] });
    const flight = orb.dock({ x: 500, y: 700, size: 64 }, 60_000);
    assert.equal(el.dataset.jarvisOrb, 'flying');
    const before = places(host).length;
    // A press during the flight (start.js: entrance.skip(), dockMs 0).
    const skip = orb.dock({ x: 500, y: 700, size: 64 }, 0);
    // One move from where the slot is, never a jump: no place() at 0 ms, and
    // the box stays the whole window until the orb rests.
    const during = places(host).slice(before);
    assert.deepEqual(
      during.map(([, target, ms]) => [target, ms]),
      [[{ x: 500, y: 700, size: 64 }, SKIP_LAND_MS]],
    );
    assert.equal(el.dataset.jarvisOrb, 'flying');
    assert.equal(orb.info().frame.box, null);
    assert.ok(SKIP_LAND_MS > 0 && SKIP_LAND_MS <= 120, String(SKIP_LAND_MS));
    await skip;
    assert.equal(el.dataset.jarvisOrb, 'docked');
    assert.equal(el.style.opacity, '1');
    void flight;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(opacities.length > 0);
    assert.ok(
      opacities.every((value) => value !== '0' && value !== ''),
      `the frame was never dark: ${[...new Set(opacities)].join(' ')}`,
    );
    // At rest, a dock at 0 ms (a resize) is still at once.
    orb.dock({ x: 520, y: 690, size: 64 }, 0);
    assert.equal(places(host).at(-1)[2], 0);
    assert.equal(el.dataset.jarvisOrb, 'docked');
  } finally {
    seen.disconnect();
    orb.dispose();
  }
});

test('a skip before the flight (the big orb playing or greeting): the same short move from the stage, never a jump', async () => {
  const host = fakeHost();
  const { orb } = frameWith(host, { technique: 'column' });
  const el = orb.element;
  try {
    host.open();
    await orb.ready();
    orb.stage();
    orb.play();
    assert.equal(el.dataset.jarvisOrb, 'stage');
    const before = places(host).length;
    // A press or key while the big orb plays: start.js skips and docks at 0 ms.
    orb.skip();
    const skip = orb.dock({ x: 500, y: 700, size: 64 }, 0);
    const during = places(host).slice(before);
    assert.deepEqual(
      during.map(([, target, ms]) => [target, ms]),
      [[{ x: 500, y: 700, size: 64 }, SKIP_LAND_MS]],
      'one move of SKIP_LAND_MS from the stage, no place() at 0 ms',
    );
    assert.equal(
      orb.info().frame.box,
      null,
      'the whole window until the orb rests',
    );
    assert.equal(el.style.opacity, '1');
    await skip;
    assert.equal(el.dataset.jarvisOrb, 'docked');
  } finally {
    orb.dispose();
  }
});

test('ready never rejects: no WebGL2, a missing host page, a host that fails, disposal', async () => {
  const none = frameWith(fakeHost(), { webgl2: () => false });
  assert.deepEqual(await none.orb.ready(), { ok: false, reason: 'no-webgl2' });
  none.orb.stage();
  assert.equal(none.orb.element.style.opacity, '0');
  none.orb.dispose();

  const missing = frameWith(fakeHost(), {
    fetch: async () => ({ ok: false, status: 404, text: async () => '' }),
  });
  assert.deepEqual(await missing.orb.ready(), {
    ok: false,
    reason: 'host page: HTTP 404',
  });
  missing.orb.dispose();

  const thrown = frameWith(fakeHost(), {
    fetch: async () => {
      throw new Error('offline');
    },
  });
  assert.deepEqual(await thrown.orb.ready(), {
    ok: false,
    reason: 'error: offline',
  });
  thrown.orb.dispose();

  const failing = fakeHost();
  const failed = frameWith(failing);
  failing.open({ ok: false, reason: 'poster' });
  assert.deepEqual(await failed.orb.ready(), { ok: false, reason: 'poster' });
  failed.orb.dispose();

  // A host that is never ready: disposing ends the wait and removes everything.
  const pending = frameWith(fakeHost());
  const result = pending.orb.ready();
  pending.orb.dispose();
  assert.deepEqual(await result, { ok: false, reason: 'disposed' });
  assert.equal(document.querySelector('.jarvis-orb-frame'), null);
  assert.equal(document.querySelector('iframe'), null);
  assert.equal(pending.orb.time(), -1);
  assert.equal(pending.orb.info().reason, 'disposed');
});

test('a host without a hook degrades instead of throwing', async () => {
  const host = fakeHost();
  delete host.place;
  delete host.keystroke;
  host.setMood = () => {
    throw new Error('his setState is gone');
  };
  const { orb } = frameWith(host);
  try {
    host.open();
    await orb.ready();
    orb.stage();
    orb.setMood('thinking');
    orb.keystroke();
    await orb.dock({ x: 100, y: 100, size: 60 }, 30);
    assert.equal(orb.element.dataset.jarvisOrb, 'docked');
    await orb.talk(true, 20);
    assert.equal(orb.element.dataset.jarvisOrb, 'talk');
  } finally {
    orb.dispose();
  }
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 1500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await pause(10);
  }
  return check();
}

test('the light: held at FIELD_LIGHT while his field swirls, his full light from the implosion on', async () => {
  const host = fakeHost();
  let t = 0;
  host.time = () => t;
  const { orb } = frameWith(host);
  try {
    host.open();
    await orb.ready();
    orb.stage();
    const el = orb.element;
    assert.equal(el.style.opacity, '1', 'staged, held at his first frame');
    orb.play();
    assert.equal(el.style.opacity, String(FIELD_LIGHT), 'capped from play()');
    t = 1.4;
    await pause(120);
    assert.equal(
      el.style.opacity,
      String(FIELD_LIGHT),
      'still capped at 1.4 s',
    );
    orb.hide();
    assert.equal(el.style.opacity, '0');
    orb.show();
    assert.equal(
      el.style.opacity,
      String(FIELD_LIGHT),
      'shown again: still capped',
    );
    t = FIELD_END_S;
    assert.ok(
      await until(() => el.style.opacity === '1'),
      'back at the implosion',
    );
    assert.equal(el.style.transition, `opacity ${LIGHT_BACK_MS}ms linear`);
    // The ignition and the orb keep it.
    t = 5;
    await pause(80);
    assert.equal(el.style.opacity, '1');
  } finally {
    orb.dispose();
  }
});

test('the light: skip() and a dock give the full light at once', async () => {
  for (const end of ['skip', 'dock']) {
    const host = fakeHost();
    host.time = () => 0.5;
    const { orb } = frameWith(host);
    try {
      host.open();
      await orb.ready();
      orb.stage();
      orb.play();
      const el = orb.element;
      assert.equal(el.style.opacity, String(FIELD_LIGHT), end);
      if (end === 'skip') orb.skip();
      else orb.dock({ x: 100, y: 100, size: 80 }, 0);
      assert.equal(el.style.opacity, '1', `${end}: at once`);
      assert.doesNotMatch(el.style.transition, /opacity/, `${end}: no fade`);
      await pause(80);
      assert.equal(el.style.opacity, '1', `${end}: the cap is over`);
    } finally {
      orb.dispose();
    }
  }
});

function setHidden(hidden) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
}

test('ready() waits only while the page is shown: a hidden page does not use up the wait', async () => {
  // Hidden from the start, longer than the wait: still waiting.
  setHidden(true);
  try {
    const host = fakeHost();
    const { orb } = frameWith(host, { readyTimeoutMs: 150 });
    let answer = null;
    orb.ready().then((value) => (answer = value));
    await pause(450);
    assert.equal(answer, null, 'not given up while hidden');
    setHidden(false);
    host.open();
    assert.deepEqual(await orb.ready(), { ok: true, reason: 'ok' });
    orb.stage();
    assert.equal(orb.element.style.opacity, '1');
    orb.dispose();
  } finally {
    delete document.visibilityState;
  }
  // Shown: given up after the wait, as before.
  const shown = frameWith(fakeHost(), { readyTimeoutMs: 150 });
  const started = Date.now();
  assert.deepEqual(await shown.orb.ready(), { ok: false, reason: 'timeout' });
  assert.ok(Date.now() - started < 1000);
  shown.orb.dispose();
});

test('a skip asked before his host is found is passed on when it is', async () => {
  const host = fakeHost();
  let found = null;
  const { orb } = frameWith(host, { hostOf: () => found });
  try {
    orb.skip();
    await pause(60);
    found = host;
    assert.ok(await until(() => host.calls.some(([name]) => name === 'skip')));
  } finally {
    orb.dispose();
  }
});
