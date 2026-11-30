// src/ui/cameraWallView.test.mjs — the LIVE pill and the camera wall as
// their views render the camera wall store, over happy-dom: nothing renders
// before the shell connects; the pill opens the wall and, while a patrol
// runs, reads STOP and stops it; the wall is a kit dialog of kit buttons
// with no <img>, keeps app shortcuts from acting behind it, words every tile
// state with the existing catalog phrases and paints each tile's picture
// only when a new one arrives.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCameraWallStore } from './stores/cameraWall.js';
import CameraWall from './views/panels/CameraWall.vue';
import CameraWallButton from './views/panels/CameraWallButton.vue';
import GlobeActions from './views/panels/GlobeActions.vue';
import { useGlobeActionsStore } from './stores/globeActions.js';
import { useCctvStore } from './stores/cctv.js';

const read = (file) =>
  readFileSync(new URL(`./views/panels/${file}`, import.meta.url), 'utf8');
/** The template block: everything outside script, style and comments. */
const template = (source) =>
  source
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');

function mount(t, component) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useCameraWallStore(pinia);
  const app = createApp(component).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  return { host, store, pinia };
}

/** Commands that record their calls, in order. */
function recorder() {
  const calls = [];
  return {
    calls,
    controls: {
      open: () => calls.push('open'),
      close: () => calls.push('close'),
      pick: (id) => calls.push(`pick ${id}`),
    },
    patrol: {
      start: () => calls.push('patrol start'),
      stop: () => calls.push('patrol stop'),
    },
  };
}

const STATES = ['live', 'slow', 'stale', 'offline', 'failed', 'loading'];
// One picture per tile, kept across changes as the wall session keeps its
// canvases; a new picture is a new stamp.
const FRAMES = Array.from({ length: 12 }, (_, slot) => ({
  width: 480,
  height: 270,
  slot,
}));
/**
 * Twelve tiles of twelve operators; the first eight in daylight (the sun at
 * least 8 degrees up), the next two in low sun (above the horizon, under 8
 * degrees), the last two at night.
 */
function tiles({ frames = false, stamp = 1, now = Date.now() } = {}) {
  return Array.from({ length: 12 }, (_, slot) => ({
    slot,
    id: `cam-${slot}`,
    name: `Camera ${slot}`,
    city: `City ${slot}`,
    operator: `Operator ${slot}`,
    daylight: slot < 8,
    sunUp: slot < 10,
    state: STATES[slot % STATES.length],
    frame: frames ? FRAMES[slot] : null,
    stamp: frames ? stamp : 0,
    frameAt: now - 120_000,
  }));
}

const wall = () => document.getElementById('camera-wall');
const tileButtons = () => [
  ...document.querySelectorAll(
    '#camera-wall .camera-wall-tile[data-camera-id]',
  ),
];

test('nothing renders before the shell connects the store', (t) => {
  const button = mount(t, CameraWallButton);
  assert.equal(button.host.querySelector('#camera-wall-open') === null, true);
  const sheet = mount(t, CameraWall);
  assert.equal(wall() === null, true);
  assert.equal(document.querySelector('dialog') === null, true);
  // Connected but closed: still nothing.
  sheet.store.connect(recorder().controls);
  assert.equal(document.querySelector('dialog') === null, true);
});

test('the pill appears on connect, says LIVE and opens the wall', async (t) => {
  const { host, store } = mount(t, CameraWallButton);
  const { calls, controls } = recorder();
  store.connect(controls);
  await nextTick();
  const pill = host.querySelector('#camera-wall-open');
  assert.equal(pill?.tagName, 'BUTTON');
  assert.equal(pill.getAttribute('aria-label'), 'LIVE CAMERAS');
  assert.equal(pill.getAttribute('title'), 'LIVE CAMERAS');
  assert.equal(pill.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(
    pill.querySelector('.camera-wall-pill__word').textContent,
    'LIVE',
  );
  assert.equal(pill.querySelector('.camera-wall-pill__dot') !== null, true);
  pill.click();
  assert.deepEqual(calls, ['open']);
  store.connect(null);
  await nextTick();
  assert.equal(host.querySelector('#camera-wall-open') === null, true);
});

test('SPEC 22.9: the green dot and rim only with LIVE ONLY on; off, the pill says CCTV with neither', async (t) => {
  const { host, store, pinia } = mount(t, CameraWallButton);
  store.connect(recorder().controls);
  const cctv = useCctvStore(pinia);
  const pill = () => host.querySelector('#camera-wall-open');
  const dot = () => pill().querySelector('.camera-wall-pill__dot');
  const word = () =>
    pill().querySelector('.camera-wall-pill__word').textContent;
  cctv.publish({ liveOnly: { active: true } });
  await nextTick();
  assert.equal(word(), 'LIVE');
  assert.equal(dot() !== null, true);
  assert.equal(pill().dataset.live, 'true');
  cctv.publish({ liveOnly: { active: false } });
  await nextTick();
  assert.equal(word(), 'CCTV');
  assert.equal(pill().getAttribute('aria-label'), 'WORLD CAMERAS');
  assert.equal(dot(), null);
  assert.equal(pill().hasAttribute('data-live'), false);
  // The open wall's own mode wins over the panel's option.
  store.publish({ open: true, phase: 'ready', mode: 'live', tiles: [] });
  await nextTick();
  assert.equal(word(), 'LIVE');
  assert.equal(dot() !== null, true);
  store.publish({ open: true, phase: 'ready', mode: 'world', tiles: [] });
  await nextTick();
  assert.equal(dot(), null);
  // The patrol's stop square stays in either mode.
  store.connectPatrol(recorder().patrol);
  store.publishPatrol({ running: true });
  await nextTick();
  assert.equal(word(), 'STOP');
  assert.equal(dot() !== null, true);
  const css = readFileSync(
    new URL('./styles/camera-wall.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /#camera-wall-open:not\(\[data-live\]\):not\(\[data-running\]\) \{\s*border-color: var\(--glass-border\);/,
  );
});

test('while a patrol runs the pill reads STOP and stops it', async (t) => {
  const { host, store } = mount(t, CameraWallButton);
  const { calls, controls, patrol } = recorder();
  store.connect(controls);
  store.connectPatrol(patrol);
  store.publishPatrol({ running: true });
  await nextTick();
  const pill = host.querySelector('#camera-wall-open');
  assert.equal(pill.dataset.running, 'true');
  assert.equal(
    pill.querySelector('.camera-wall-pill__word').textContent,
    'STOP',
  );
  assert.equal(pill.getAttribute('aria-label'), 'STOP');
  assert.equal(pill.hasAttribute('aria-haspopup'), false);
  pill.click();
  assert.deepEqual(calls, ['patrol stop']);
  store.publishPatrol({ running: false });
  await nextTick();
  assert.equal(
    pill.querySelector('.camera-wall-pill__word').textContent,
    'LIVE',
  );
  assert.equal(pill.hasAttribute('data-running'), false);
  pill.click();
  assert.deepEqual(calls, ['patrol stop', 'open']);
});

test('the pill sits after Reset in the globe actions', async (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  useGlobeActionsStore(pinia).connect({});
  const app = createApp(GlobeActions).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const nav = document.getElementById('top-center-actions');
  assert.equal(nav.querySelector('#camera-wall-open') === null, true);
  useCameraWallStore(pinia).connect(recorder().controls);
  await nextTick();
  const ids = [...nav.children].map((child) => child.id).filter(Boolean);
  assert.deepEqual(ids, [
    'clear-selected-layers',
    'share-btn',
    'tilt-map-view',
    'north-up-view',
    'reset-globe-view',
    'camera-wall-open',
  ]);
});

test('LOADING shows twelve placeholders in a kit dialog teleported to body', async (t) => {
  const { host, store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({ open: true, phase: 'loading', count: null, tiles: [] });
  await nextTick();
  const dialog = wall();
  assert.equal(dialog?.tagName, 'DIALOG');
  assert.equal(dialog.parentElement === document.body, true);
  assert.equal(host.contains(dialog), false);
  assert.equal(dialog.dataset.phase, 'loading');
  assert.equal(
    document.getElementById('camera-wall-title').textContent.trim(),
    'WORLD CAMERAS', // SPEC 22.5: the still wall's title
  );
  assert.equal(dialog.getAttribute('aria-labelledby'), 'camera-wall-title');
  assert.equal(
    document.getElementById('camera-wall-subtitle').textContent.trim(),
    'Around the world, daylight first',
  );
  assert.equal(
    dialog.querySelectorAll('.camera-wall-tile--placeholder').length,
    12,
  );
  assert.equal(tileButtons().length, 0);
  assert.equal(
    dialog.querySelector('.camera-wall__notice').textContent.trim(),
    'LOADING',
  );
  store.publish(null);
  await nextTick();
  assert.equal(wall() === null, true);
});

test('CAMERA LIST UNAVAILABLE when the wall could not start', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({ open: true, phase: 'unavailable', count: null, tiles: [] });
  await nextTick();
  assert.equal(wall().dataset.phase, 'unavailable');
  assert.equal(
    wall().querySelector('.camera-wall__notice').textContent.trim(),
    'CAMERA LIST UNAVAILABLE',
  );
  assert.equal(tileButtons().length, 0);
});

test('twelve tile buttons with place, operator, sky and state words', async (t) => {
  const { store } = mount(t, CameraWall);
  const { calls, controls } = recorder();
  store.connect(controls);
  store.publish({
    open: true,
    phase: 'ready',
    count: 13348,
    tiles: tiles({ frames: true }),
  });
  await nextTick();
  const buttons = tileButtons();
  assert.equal(buttons.length, 12);
  for (const button of buttons) assert.equal(button.tagName, 'BUTTON');
  assert.equal(
    wall().querySelector('.camera-wall__count').textContent.trim(),
    '13,348 cameras loaded · click a camera to activate',
  );
  assert.equal(wall().querySelector('.camera-wall__notice') === null, true);
  const first = buttons[0];
  assert.equal(first.dataset.cameraId, 'cam-0');
  for (const [part, text] of [
    ['.camera-wall-tile__name', 'Camera 0'],
    ['.camera-wall-tile__place', 'City 0 · Operator 0'],
  ]) {
    const node = first.querySelector(part);
    assert.equal(node.textContent.trim(), text, part);
    assert.equal(node.getAttribute('translate'), 'no', part);
  }
  const sky = (button) =>
    button.querySelector('.camera-wall-tile__sky-word').textContent.trim();
  // Fix round (M10): "Day", the state word, not "Daylight", which several
  // catalogs translate as a measure (illuminance).
  assert.equal(sky(buttons[0]), 'Day');
  assert.equal(sky(buttons[11]), 'Night');
  // With a picture, the state is a badge over it.
  const state = (button) =>
    button.querySelector('.camera-wall-tile__state')?.textContent.trim();
  assert.deepEqual(buttons.slice(0, 6).map(state), [
    'SNAPSHOT',
    'SLOW',
    'LAST FRAME · 2 min ago',
    'CAMERA · OFFLINE',
    'FRAME · UNAVAILABLE',
    'ACQUIRING FRAME',
  ]);
  assert.deepEqual(
    buttons.slice(0, 6).map((button) => button.dataset.tone),
    ['snapshot', 'warn', 'warn', 'bad', 'bad', 'warn'],
  );
  buttons[2].click();
  assert.deepEqual(calls, ['pick cam-2']);
});

/** A node's text as a screen reader names it: aria-hidden parts left out. */
function accessibleText(node) {
  return [...node.childNodes]
    .map((child) => {
      if (child.nodeType === 3) return child.textContent;
      if (child.getAttribute?.('aria-hidden') === 'true') return '';
      return accessibleText(child);
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Second polish pass (N1): a camera in low sun (in late November every
// camera in Iceland all day, and the cameras in Norway, Finland and Estonia
// for most of their short day) read NIGHT over a sunlit picture: the tag
// was the order's flag, the sun at least 8 degrees up. The tag now says
// whether the sun is above the horizon (sunUp), and so does the tile's
// name; the order's flag stays on the tile as data-daylight.
test('a tile is tagged Day when its sun is above the horizon, whatever its place in the order', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ frames: true }),
  });
  await nextTick();
  const buttons = tileButtons();
  const tag = (button) => {
    const sky = button.querySelector('.camera-wall-tile__sky');
    return [
      sky.dataset.sky,
      sky.querySelector('.camera-wall-tile__sky-word').textContent.trim(),
      sky.querySelector('.ui-icon').textContent.trim(),
    ];
  };
  const day = ['day', 'Day', 'light_mode'];
  const night = ['night', 'Night', 'dark_mode'];
  assert.deepEqual(buttons.map(tag), [
    ...Array(10).fill(day),
    ...Array(2).fill(night),
  ]);
  // The name a screen reader gives the tile says the same.
  const named = buttons.map(accessibleText);
  assert.match(named[9], /\bDay\b/);
  assert.doesNotMatch(named[9], /\bNight\b/);
  assert.match(named[10], /\bNight\b/);
  assert.doesNotMatch(named[10], /\bDay\b/);
  // The order's flag: daylight first by the 8-degree rule, as before.
  assert.deepEqual(
    buttons.map((button) => button.hasAttribute('data-daylight')),
    Array.from({ length: 12 }, (_, slot) => slot < 8),
  );
  // A tile that does not say whether its sun is up reads its daylight flag,
  // which means the sun is up.
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles().map(({ sunUp, ...tile }) => tile),
  });
  await nextTick();
  assert.deepEqual(tileButtons().map(tag), [
    ...Array(8).fill(day),
    ...Array(4).fill(night),
  ]);
});

test('a tile never shows the camera name twice: a place that repeats it gives way to the operator', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  const base = tiles({ frames: true });
  // As the saved lists have them (Ontario 511, Caltrans, Tarktee, TxDOT).
  const cases = [
    [
      'Highway 401 in Villa Borghese Tunnel (East)',
      'Highway 401 in Villa Borghese Tunnel (East)',
      'Ontario 511',
      'Ontario 511',
    ],
    [
      'Highway 401 in Villa Borghese Tunnel (East) - Eastbound',
      '  highway 401 in villa borghese tunnel (east) ',
      'Ontario 511',
      'Ontario 511',
    ],
    [
      '(C014) I-5 : First Avenue (San Diego)',
      'San Diego',
      'Caltrans',
      'Caltrans',
    ],
    ['Papiniidu', 'PAPINIIDU', 'Transpordiamet', 'Transpordiamet'],
    ['IH-35 @ 6th', 'IH-35', 'TxDOT', 'TxDOT'],
    // The name inside the place counts too.
    ['Main St', 'Main St and 5th, Austin', 'Austin TPW', 'Austin TPW'],
    // A place that does not repeat the name stays.
    ['Shibuya Crossing', 'Tokyo', 'QA Tokyo Roads', 'Tokyo · QA Tokyo Roads'],
    // No operator: the repeated place is still not shown.
    ['Papiniidu', 'Papiniidu', '', ''],
    // No name: nothing to repeat.
    ['', 'Tokyo', 'QA Tokyo Roads', 'Tokyo · QA Tokyo Roads'],
  ];
  store.publish({
    open: true,
    phase: 'ready',
    count: 30,
    tiles: base.map((tile, slot) => {
      const [name, city, operator] = cases[slot] ?? [];
      return cases[slot] ? { ...tile, name, city, operator } : tile;
    }),
  });
  await nextTick();
  const buttons = tileButtons();
  cases.forEach(([name, , , place], slot) => {
    const button = buttons[slot];
    assert.equal(
      button.querySelector('.camera-wall-tile__name').textContent.trim(),
      name,
      `name ${slot}`,
    );
    assert.equal(
      button.querySelector('.camera-wall-tile__place').textContent.trim(),
      place,
      `place ${slot}`,
    );
  });
  // The other tiles keep their place line.
  assert.equal(
    buttons[11].querySelector('.camera-wall-tile__place').textContent.trim(),
    'City 11 · Operator 11',
  );
});

// Truly live (owner, 2026-11-25): every healthy still tile read LIVE in the
// green live tone, under an age that was the time since the app fetched the
// picture. A still is never LIVE: the tile reads SNAPSHOT and the picture's
// own age, as the big viewer does, or SNAPSHOT alone when the server cannot
// say how old the picture is (never the fetch age in its place); the last
// frame of a stale tile is aged by the picture too when its age is known.
test("a healthy still tile reads SNAPSHOT and the picture's own age, never LIVE", async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  const now = Date.now();
  const all = tiles({ frames: true, now });
  all[0] = { ...all[0], frameAt: now - 4_000, pictureAt: now - 326_000 };
  all[6] = { ...all[6], state: 'live', frameAt: now - 4_000, pictureAt: null };
  all[2] = { ...all[2], frameAt: now - 4_000, pictureAt: now - 400_000 };
  store.publish({ open: true, phase: 'ready', count: 12, tiles: all });
  await nextTick();
  const buttons = tileButtons();
  const state = (button) =>
    button.querySelector('.camera-wall-tile__state')?.textContent.trim();
  assert.equal(state(buttons[0]), 'SNAPSHOT · 5 min ago');
  assert.equal(state(buttons[6]), 'SNAPSHOT');
  assert.equal(state(buttons[2]), 'LAST FRAME · 6 min ago');
  for (const button of buttons) {
    assert.equal(/\bLIVE\b/.test(state(button) ?? ''), false, state(button));
  }
  assert.equal(buttons[0].dataset.tone, 'snapshot');
  assert.equal(buttons[0].dataset.state, 'live');
});

test('a tile without a picture shows its state word in the box', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({ open: true, phase: 'ready', count: 3, tiles: tiles() });
  await nextTick();
  const buttons = tileButtons();
  const wait = (button) =>
    button.querySelector('.camera-wall-tile__wait')?.textContent.trim();
  // A live or stale tile whose picture is not painted yet is still acquiring.
  assert.deepEqual(buttons.slice(0, 6).map(wait), [
    'ACQUIRING FRAME',
    'ACQUIRING FRAME · SLOW',
    'ACQUIRING FRAME',
    'CAMERA · OFFLINE',
    'FRAME · UNAVAILABLE',
    'ACQUIRING FRAME',
  ]);
  for (const button of buttons) {
    assert.equal(button.hasAttribute('data-has-frame'), false);
    // Compared as a boolean: a failing message would print a whole DOM node.
    assert.equal(
      button.querySelector('.camera-wall-tile__state') === null,
      true,
      'no state badge without a picture',
    );
  }
  assert.equal(
    wall().querySelector('.camera-wall__count').textContent.trim(),
    '3 cameras loaded · click a camera to activate',
  );
});

test('the wall shows no <img> and hand-writes no button or dialog', async (t) => {
  for (const file of ['CameraWall.vue', 'CameraWallButton.vue']) {
    const markup = template(read(file));
    assert.deepEqual(markup.match(/<img\b/gi) ?? [], [], file);
    assert.deepEqual(markup.match(/<button\b/gi) ?? [], [], file);
    assert.deepEqual(markup.match(/<dialog\b/gi) ?? [], [], file);
  }
  assert.match(template(read('CameraWall.vue')), /<UiDialog\b/);
  assert.match(template(read('CameraWall.vue')), /<UiCloseButton\b/);
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ frames: true }),
  });
  await nextTick();
  assert.equal(document.querySelectorAll('img').length, 0);
  assert.equal(wall().querySelectorAll('canvas').length, 12);
});

test('a key pressed inside the wall does not reach the app shortcuts', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  const heard = [];
  const listener = (event) => heard.push(event.key);
  document.addEventListener('keydown', listener);
  t.after(() => document.removeEventListener('keydown', listener));
  for (const key of ['h', 'c', '1', 'v'])
    tileButtons()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true }),
    );
  wall().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'h', bubbles: true }),
  );
  assert.deepEqual(heard, []);
  // Outside the wall the shortcuts still hear their keys.
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'h', bubbles: true }),
  );
  assert.deepEqual(heard, ['h']);
});

// Fix round (M5): a click on an empty part of the sheet (its title, a gap
// between tiles) must keep the focus inside the dialog, or keys pressed
// next reach the app's shortcuts behind it (C would switch Cameras off).
// The dialog takes focus itself (tabindex -1), and a key pressed while it
// has the focus stays in it.
test('the sheet itself takes the focus, so keys after a click on it stay in it', async (t) => {
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  assert.equal(wall().getAttribute('tabindex'), '-1');
  const heard = [];
  const listener = (event) => heard.push(event.key);
  document.addEventListener('keydown', listener);
  t.after(() => document.removeEventListener('keydown', listener));
  wall().focus();
  assert.equal(document.activeElement === wall(), true, 'the sheet has focus');
  for (const key of ['c', 'h', '1', '2'])
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true }),
    );
  assert.deepEqual(heard, []);
});

test('Close, Escape and the backdrop close the wall', async (t) => {
  const { store } = mount(t, CameraWall);
  const { calls, controls } = recorder();
  store.connect(controls);
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  const close = wall().querySelector('.camera-wall__close');
  assert.equal(close.tagName, 'BUTTON');
  assert.equal(close.getAttribute('aria-label'), 'Close');
  close.click();
  assert.deepEqual(calls, ['close']);
  // Escape is the dialog's cancel; UiDialog turns it into a dismiss.
  wall().dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.deepEqual(calls, ['close', 'close']);
  // A click on the dialog itself (its backdrop), not on its content.
  wall().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.deepEqual(calls, ['close', 'close', 'close']);
});

test('FOLLOW THE SUN shows only with patrol controls; it closes the wall, then starts', async (t) => {
  const { store } = mount(t, CameraWall);
  const { calls, controls, patrol } = recorder();
  store.connect(controls);
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  const follow = () => wall().querySelector('#camera-wall-follow');
  assert.equal(follow() === null, true);
  store.connectPatrol(patrol);
  await nextTick();
  assert.equal(follow().tagName, 'BUTTON');
  assert.equal(
    follow().querySelector('.camera-wall__follow-word').textContent.trim(),
    'FOLLOW THE SUN',
  );
  follow().click();
  assert.deepEqual(calls, ['close', 'patrol start']);
  store.connectPatrol(null);
  await nextTick();
  assert.equal(follow() === null, true);
});

// Bring-up: with no still camera (CAMERA LIST UNAVAILABLE) FOLLOW THE SUN
// was still offered, and its click only closed the sheet (the patrol needs
// two cameras and refuses quietly). Fix round (M1): while the list loads its
// click closed the sheet and nothing was seen for the seconds the list
// needs, so it is offered only once the sheet shows its tiles.
test('FOLLOW THE SUN is not offered while the list loads or when the wall could not start', async (t) => {
  const { store } = mount(t, CameraWall);
  const { controls, patrol } = recorder();
  store.connect(controls);
  store.connectPatrol(patrol);
  const follow = () => wall()?.querySelector('#camera-wall-follow') ?? null;
  store.publish({ open: true, phase: 'loading', count: null, tiles: [] });
  await nextTick();
  assert.equal(wall() === null, false, 'the wall is open');
  assert.equal(follow() === null, true, 'not offered while the list loads');
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  assert.equal(follow()?.tagName, 'BUTTON', 'offered once the tiles are there');
  store.publish({ open: true, phase: 'unavailable', count: null, tiles: [] });
  await nextTick();
  // Compared as a boolean: a failing message would print a whole DOM node.
  assert.equal(follow() === null, true, 'no FOLLOW THE SUN');
  assert.equal(
    wall().querySelector('.camera-wall__close')?.tagName,
    'BUTTON',
    'Close stays',
  );
});

// Second polish pass (N2): a wall of one tile (the built-in sample cameras
// after a failed camera list) offered FOLLOW THE SUN, and its click closed
// the sheet and started nothing: the tour needs at least two stops.
test('FOLLOW THE SUN is not offered on a wall of fewer than two tiles', async (t) => {
  const { store } = mount(t, CameraWall);
  const { controls, patrol } = recorder();
  store.connect(controls);
  store.connectPatrol(patrol);
  const follow = () => wall()?.querySelector('#camera-wall-follow') ?? null;
  store.publish({
    open: true,
    phase: 'ready',
    count: 18,
    tiles: tiles().slice(0, 1),
  });
  await nextTick();
  assert.equal(tileButtons().length, 1);
  // Compared as a boolean: a failing message would print a whole DOM node.
  assert.equal(follow() === null, true, 'not offered for one tile');
  assert.equal(
    wall().querySelector('.camera-wall__close')?.tagName,
    'BUTTON',
    'Close stays',
  );
  store.publish({
    open: true,
    phase: 'ready',
    count: 18,
    tiles: tiles().slice(0, 2),
  });
  await nextTick();
  assert.equal(follow()?.tagName, 'BUTTON', 'offered for two tiles');
});

// Bring-up: under reduced motion the patrol refuses to start
// (src/ui/cameraPatrol.js), so FOLLOW THE SUN's click only closed the sheet
// and nothing else happened (seen in a headless browser with
// prefers-reduced-motion: reduce).
test('FOLLOW THE SUN is not offered under reduced motion', async (t) => {
  const real = globalThis.matchMedia;
  let reduce = true;
  globalThis.matchMedia = (query) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  t.after(() => {
    globalThis.matchMedia = real;
  });
  const { store } = mount(t, CameraWall);
  const { controls, patrol } = recorder();
  store.connect(controls);
  store.connectPatrol(patrol);
  const follow = () => wall()?.querySelector('#camera-wall-follow') ?? null;
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  assert.equal(wall() === null, false, 'the wall is open');
  assert.equal(follow() === null, true, 'no FOLLOW THE SUN');
  // The setting is read again at the next opening.
  store.publish(null);
  await nextTick();
  reduce = false;
  store.publish({ open: true, phase: 'ready', count: 12, tiles: tiles() });
  await nextTick();
  assert.equal(follow()?.tagName, 'BUTTON', 'offered with motion allowed');
});

test('each tile paints its picture once per new frame, and only then', async (t) => {
  const painted = [];
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContext() {
    const canvas = this;
    return {
      drawImage: (source) =>
        painted.push(['draw', canvas.dataset.slot, source.slot]),
      clearRect: () => painted.push(['clear', canvas.dataset.slot]),
    };
  };
  t.after(() => {
    HTMLCanvasElement.prototype.getContext = original;
  });
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  const now = Date.now();
  // Mounting without pictures touches no canvas context.
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ now }),
  });
  await nextTick();
  assert.deepEqual(painted, []);
  // The first pictures: one paint per tile, and the tile fades in.
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ frames: true, stamp: 1, now }),
  });
  await nextTick();
  assert.equal(painted.filter(([kind]) => kind === 'draw').length, 12);
  assert.deepEqual(painted[0], ['draw', '0', 0]);
  for (const button of tileButtons())
    assert.equal(button.hasAttribute('data-has-frame'), true);
  // The same pictures again (another tile's change): no paint.
  painted.length = 0;
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ frames: true, stamp: 1, now }),
  });
  await nextTick();
  assert.deepEqual(painted, []);
  // One tile's new picture: that tile alone is painted again.
  const next = tiles({ frames: true, stamp: 1, now });
  next[4] = { ...next[4], stamp: 2 };
  store.publish({ open: true, phase: 'ready', count: 12, tiles: next });
  await nextTick();
  assert.deepEqual(painted, [['draw', '4', 4]]);
  // A tile swapped for one without a picture yet is cleared.
  painted.length = 0;
  const swapped = next.slice();
  swapped[5] = { ...swapped[5], id: 'bench-0', frame: null, stamp: 0 };
  store.publish({ open: true, phase: 'ready', count: 12, tiles: swapped });
  await nextTick();
  assert.deepEqual(painted, [['clear', '5']]);
  assert.equal(tileButtons()[5].hasAttribute('data-has-frame'), false);
  assert.equal(tileButtons()[5].dataset.cameraId, 'bench-0');
});

test('a canvas that cannot draw leaves the tile without a picture, not broken', async (t) => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return {
      drawImage: () => {
        throw new Error('decode failed');
      },
      clearRect: () => {},
    };
  };
  t.after(() => {
    HTMLCanvasElement.prototype.getContext = original;
  });
  const { store } = mount(t, CameraWall);
  store.connect(recorder().controls);
  store.publish({
    open: true,
    phase: 'ready',
    count: 12,
    tiles: tiles({ frames: true }),
  });
  await nextTick();
  assert.equal(tileButtons().length, 12);
});

// ── The look, as camera-wall.css draws it (found in the browser bring-up) ──

/** camera-wall.css without comments and without any @media or @keyframes block. */
function topLevelCss() {
  const text = readFileSync(
    new URL('./styles/camera-wall.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '@') {
      out += text[i];
      i += 1;
      continue;
    }
    let j = text.indexOf('{', i) + 1;
    for (let depth = 1; depth > 0 && j < text.length; j += 1) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') depth -= 1;
    }
    i = j;
  }
  return out;
}

/** The declarations of every top-level rule whose selector list is `selector`. */
function declarations(selector) {
  const found = {};
  for (const [, head, body] of topLevelCss().matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    if (head.replace(/\s+/g, ' ').trim() !== selector) continue;
    for (const line of body.split(';')) {
      const at = line.indexOf(':');
      if (at > 0)
        found[line.slice(0, at).trim()] = line
          .slice(at + 1)
          .replace(/\s+/g, ' ')
          .trim();
    }
  }
  return found;
}

/** A length of px numbers, or a calc() of them, in px. */
function px(value) {
  const expression = String(value).replace(/^calc/, '').replace(/px/g, '');
  assert.match(expression, /^[\d\s.*+()/-]+$/, `a px length: ${value}`);
  return Function(`return (${expression});`)();
}

/** Line height in px of a `font` shorthand such as `600 12px/1.3 var(--font-mono)`. */
function lineOf(font) {
  const [, size, height] = /(\d+(?:\.\d+)?)px\/(\d+(?:\.\d+)?)/.exec(font);
  return Number(size) * Number(height);
}

// Bring-up: on a phone the pill is a 36 px circle without its word, so
// while the patrol ran it showed the camera glyph with a small corner dot,
// which did not read as STOP. Now the stop square stands alone, centred.
test('on a phone a running pill shows the stop square alone, centred', () => {
  const running = 'body.mobile-shell #camera-wall-open[data-running]';
  assert.equal(
    declarations(`${running} .camera-wall-pill__icon`).display,
    'none',
  );
  const dot = declarations(`${running} .camera-wall-pill__dot`);
  assert.equal(dot.position, 'static');
  assert.ok(px(dot.width) >= 10 && px(dot.width) === px(dot.height));
  // The square shape and colour of the running dot are the desktop rule's.
  assert.equal(
    declarations('#camera-wall-open[data-running] .camera-wall-pill__dot')[
      'border-radius'
    ],
    '2px',
  );
});

// The HUD text and the Stories note behind the sheet showed through its
// 94 % surface ("GEV Stories" readable behind FOLLOW THE SUN).
test('the sheet blurs what lies behind it, so no text shows through', () => {
  const sheet = declarations('.camera-wall');
  assert.match(sheet['backdrop-filter'] ?? '', /blur\(\s*\d+px\s*\)/);
  assert.match(sheet['-webkit-backdrop-filter'] ?? '', /blur\(\s*\d+px\s*\)/);
});

// The count line arrives with the list, so the header grew by a line when
// the boxes got their cameras and the whole sheet moved by 8 px.
test('the header keeps room for its count line while the list loads', () => {
  const titles = declarations('.camera-wall__titles');
  const gap = px(titles.gap);
  const needed =
    lineOf(declarations('.camera-wall__title').font) +
    lineOf(declarations('.camera-wall__subtitle').font) +
    lineOf(declarations('.camera-wall__count').font) +
    2 * gap;
  assert.ok(
    Math.abs(px(titles['min-height']) - needed) < 0.01,
    titles['min-height'],
  );
});

// A still tile wears no green live tone and no live dot (truly live, 2026-11-25).
test('a snapshot badge is neutral: no green and no live dot', () => {
  const still = declarations(
    ".camera-wall-tile[data-tone='snapshot'] .camera-wall-tile__state",
  );
  const live = declarations('.camera-wall-tile__state');
  assert.ok(still['--status-badge-color'], 'a colour of its own');
  assert.notEqual(still['--status-badge-color'], live['--status-badge-color']);
  assert.notEqual(
    still['--status-badge-border'],
    live['--status-badge-border'],
  );
  assert.equal(
    declarations(
      ".camera-wall-tile[data-tone='snapshot'] .camera-wall-tile__state::before",
    ).display,
    'none',
  );
});

// The live dot stood beside the subtitle, in the middle of three lines.
test('the live dot stands beside the title line', () => {
  const dot = declarations('.camera-wall__dot');
  const size = px(
    declarations('.camera-wall-pill__dot, .camera-wall__dot').height,
  );
  const title = lineOf(declarations('.camera-wall__title').font);
  assert.equal(dot['align-self'], 'flex-start');
  assert.ok(
    Math.abs(px(dot['margin-block-start']) - (title - size) / 2) < 0.01,
  );
});

// On a phone tile the state words ran into the Daylight tag above them.
test('the state words in a box sit between the top tags and the caption', () => {
  const [top, , bottom] = declarations('.camera-wall-tile__wait')
    .inset.split(' ')
    .map(px);
  const sky = declarations('.camera-wall-tile__sky');
  const icon = px(declarations('.camera-wall-tile__sky .ui-icon')['font-size']);
  const tagBottom =
    px(sky.top) +
    Math.max(icon, lineOf(sky.font)) +
    2 * px(sky['padding-block']) +
    2; // its 1px border, top and bottom
  const caption = declarations('.camera-wall-tile__caption');
  const captionHeight =
    px(caption.padding.split(' ').at(-1)) +
    lineOf(declarations('.camera-wall-tile__name').font) +
    px(caption.gap) +
    lineOf(declarations('.camera-wall-tile__place').font);
  assert.ok(top >= tagBottom, `top ${top} >= tags ${tagBottom}`);
  assert.ok(
    bottom >= captionHeight,
    `bottom ${bottom} >= caption ${captionHeight}`,
  );
});

// ── Second polish pass: the look of the wall and of STOP ──

/** A stylesheet of src/ui/styles, as text. */
const stylesheet = (file) =>
  readFileSync(new URL(`./styles/${file}`, import.meta.url), 'utf8');

// X1 (break-it verdict): up to 1100 px wide and under about 500 px high the
// sheet was 263 px wide (844x390), its title stood one letter per line and
// FOLLOW THE SUN and Close fell below the window. The width now has a floor
// of one row of tiles 160 px wide (a phone's tile), or the window width if
// that is less; the body scrolls the rows a short window cannot hold.
test('a short window keeps the sheet at least one row of 160 px tiles wide', () => {
  const sheet = declarations('.camera-wall');
  assert.ok(px(sheet['--camera-wall-tile-min']) >= 160);
  const width = sheet.width ?? '';
  assert.ok(width.startsWith('max('), width);
  for (const part of [
    'var(--camera-wall-columns) * var(--camera-wall-tile-min)',
    '100dvh',
    '1240px',
  ])
    assert.ok(width.includes(part), part);
});

// W1 (design judge): the one button that starts the tour was grey on grey
// and read as switched off. It wears the app's primary button's colours.
test('FOLLOW THE SUN wears the main-action colours', () => {
  const follow = declarations('.camera-wall__follow');
  assert.equal(follow.color, 'var(--accent)');
  assert.equal(
    follow['border-color'],
    'color-mix(in srgb, var(--accent) 55%, transparent)',
  );
  assert.equal(
    follow.background,
    'color-mix(in srgb, var(--accent) 10%, transparent)',
  );
  // Value for value the primary button's (action-button.css).
  const kit = stylesheet('action-button.css').replace(/\s+/g, ' ');
  for (const value of [follow.color, follow['border-color'], follow.background])
    assert.ok(kit.includes(value), value);
});

// W2: the cameras' own printed name and date showed through the tile's name
// and place lines. A denser shade under the caption, in percent stops so it
// behaves the same on a phone tile; the top shade is unchanged.
test('the caption shade is dense under the words and clear above half the tile', () => {
  const background = declarations('.camera-wall-tile::after').background ?? '';
  const [bottom, top] = background.split('linear-gradient(').slice(1);
  const stops = [...bottom.matchAll(/rgba\(3, 5, 9, ([\d.]+)\) (\d+)%/g)].map(
    ([, alpha, at]) => [Number(alpha), Number(at)],
  );
  assert.deepEqual(stops, [
    [0.96, 0],
    [0.9, 24],
    [0.3, 38],
    [0, 52],
  ]);
  assert.ok(bottom.trim().startsWith('to top,'), bottom);
  assert.equal(
    top.trim(),
    'to bottom, rgba(3, 5, 9, 0.5), rgba(3, 5, 9, 0) 32%)',
  );
});

// W3: the camera count, the wall's one instruction, was the faintest text
// on the sheet (2.3:1). It reads as strong as the subtitle.
test('the count line uses the secondary text colour, as the subtitle', () => {
  assert.equal(
    declarations('.camera-wall__count').color,
    'var(--text-secondary)',
  );
  assert.equal(
    declarations('.camera-wall__count').color,
    declarations('.camera-wall__subtitle').color,
  );
});

// W4: once the start toast is gone the pill is the only sign that a tour
// runs and the only visible way to end it, and it was the quietest control
// of the row. While running it wears the row's "on" look, the pressed tilt
// button's (status.css), with a cyan tint under the pointer.
test('while the patrol runs the pill wears the row\'s "on" look', () => {
  const running = '#top-center-actions button#camera-wall-open[data-running]';
  const on = declarations(running);
  assert.equal(on['border-color'], 'var(--accent)');
  assert.equal(on.color, 'var(--accent)');
  assert.equal(on['box-shadow'], '0 0 14px rgba(0, 212, 255, 0.18)');
  const pressed = /#tilt-map-view\[aria-pressed='true'\]\s*\{([^}]*)\}/.exec(
    stylesheet('status.css'),
  )[1];
  for (const [property, value] of Object.entries(on))
    assert.ok(
      pressed.replace(/\s+/g, ' ').includes(`${property}: ${value};`),
      property,
    );
  assert.equal(
    declarations(`${running}:hover, ${running}:focus-visible`).background,
    'rgba(0, 212, 255, 0.14)',
  );
  // The stop square takes the word's colour.
  assert.equal(
    declarations('#camera-wall-open[data-running] .camera-wall-pill__dot')
      .background,
    'currentColor',
  );
  // It stands after the green hover rule of the same weight, so its ring
  // stays cyan under the pointer.
  const css = topLevelCss().replace(/\s+/g, ' ');
  assert.ok(
    css.indexOf(`${running} {`) >
      css.indexOf(
        '#top-center-actions button#camera-wall-open:focus-visible {',
      ),
  );
});

// W5: at a tour stop the round buttons of the row stood on the name of the
// place the globe had flown to. While the tour runs they step back, on a
// desktop only (a phone has no pointer to bring them back); the pointer on
// the row or the keyboard focus brings them back, and STOP stays solid.
test('while the patrol runs the other globe actions step back, on a desktop only', () => {
  const back = declarations(
    'body:not(.mobile-shell) #top-center-actions:has(#camera-wall-open[data-running]):not(:hover) > :not(#camera-wall-open):not(:focus-visible)',
  );
  assert.equal(back.opacity, '0.28');
  assert.equal(back['backdrop-filter'], 'none');
  assert.equal(back['-webkit-backdrop-filter'], 'none');
});
