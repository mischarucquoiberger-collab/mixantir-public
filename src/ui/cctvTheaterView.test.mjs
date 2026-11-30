// src/ui/cctvTheaterView.test.mjs — the camera theater as the camera panel
// renders it: the button and a double click open a modal dialog; the panel's
// own frame box (caption, <img>, live canvas, tools) moves into it with its
// ids and comes back on closing, the same nodes; the head says the panel's
// words; PREV and NEXT are the panel's buttons; the keys stay in it; a new
// camera puts the zoom back to 1x; Cameras off, Escape, CLOSE and the
// backdrop close it, and the focus goes back to the button.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { presentCctvPanel } from './cctvPresentation.js';
import { useCctvStore } from './stores/cctv.js';
import { useCctvTheaterStore } from './stores/cctvTheater.js';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import CctvPanel from './views/panels/CctvPanel.vue';

const CAMERA = Object.freeze({
  id: 'de-1',
  name: 'I-95 @ SR 141',
  city: 'Wilmington',
  sourceLabel: 'DelDOT',
  feedType: 'hls',
  headingDeg: 0,
  fovDeg: 60,
  rangeM: 100,
});
const state = (camera = CAMERA) => ({
  count: 2,
  cameraIndex: [],
  activeCameraId: camera.id,
  activeCamera: camera,
});
const LIVE_FEED = Object.freeze({
  cameraId: 'de-1',
  state: 'live',
  tone: 'live',
  label: 'LIVE VIDEO',
  placeholder: '',
  note: 'shown 15 s behind',
  preview: 'LIVE',
});
const STILL = Object.freeze({
  cameraId: 'de-1',
  src: '/api/cctv/frame/de-1?label=I-95&ts=1',
  currentSrc: '/api/cctv/frame/de-1?label=I-95&ts=1',
  loading: false,
  error: false,
  hasFrame: true,
  wrapLoading: false,
  loadedAt: 1,
  shownAt: 1,
});

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const byId = (id) => document.getElementById(id);
const dialog = () => byId('cctv-theater');
const stage = () => dialog()?.querySelector('.cctv-theater__stage') ?? null;
const reader = () => globalThis.window.__mixantirTheater;

/** The panel on its store, open, showing camera `de-1` as live video. */
async function mount(t, { live = true, feed = LIVE_FEED, frame = null } = {}) {
  document.body.replaceChildren();
  document.body.className = '';
  globalThis.matchMedia = () => ({ matches: true }); // reduced motion: no fade wait
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPanel).use(pinia);
  app.mount(host);
  let mounted = true;
  const unmount = () => {
    if (mounted) app.unmount();
    mounted = false;
  };
  const store = useCctvStore(pinia);
  const theater = useCctvTheaterStore(pinia);
  byId('cctv-panel').classList.remove('collapsed');
  t.after(() => {
    unmount();
    document.body.className = '';
    delete globalThis.matchMedia;
  });
  store.publish(presentCctvPanel(state(), true));
  store.setLive(live);
  store.setFeed(feed);
  store.setSourceBadge({ label: feed.label, state: 'ready', tone: feed.tone });
  if (frame) store.setFrame(frame);
  await nextTick();
  return { unmount, store, theater, pinia };
}

/**
 * Wait until the clock has passed the millisecond it reads now. Vue's event
 * handlers ignore an event dispatched no later than the millisecond the
 * handler was attached (runtime-dom's invoker guard), so an event sent in
 * the same millisecond as the theater's opening would be dropped; a
 * person's next click always comes later. Deterministic: it ends as soon as
 * the clock moves on, however loaded the machine is.
 */
async function nextMillisecond() {
  const now = Date.now();
  while (Date.now() <= now) await settle(1);
}

/** Open through the panel's button and let the two opening ticks pass. */
async function openByButton() {
  byId('cctv-frame-big-btn').focus();
  byId('cctv-frame-big-btn').click();
  await settle();
  await nextTick();
  await nextTick();
  await nextMillisecond();
}

const key = (target, k, extra = {}) => {
  const event = new KeyboardEvent('keydown', {
    key: k,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
};

test('the button opens a modal dialog with the panel’s own frame box', async (t) => {
  await mount(t);
  const nodes = ['cctv-frame-wrap', 'cctv-frame', 'cctv-video'].map(byId);
  const tools = byId('cctv-frame-wrap').querySelector('.cctv-frame-tools');
  const panelBody = byId('cctv-panel').querySelector('[data-rail-scroller]');
  assert.equal(panelBody.contains(nodes[0]), true, 'in the panel at first');
  assertSameNode(dialog(), null);
  await openByButton();
  const box = dialog();
  assert.equal(box?.tagName, 'DIALOG');
  assert.equal(box.open, true, 'shown modal');
  assert.equal(box.parentElement === document.body, true, 'teleported');
  assert.equal(box.getAttribute('aria-labelledby'), 'cctv-theater-title');
  // The very same nodes, by the same ids, now in the stage.
  for (const [index, id] of [
    'cctv-frame-wrap',
    'cctv-frame',
    'cctv-video',
  ].entries())
    assertSameNode(byId(id), nodes[index], id);
  assert.equal(stage().contains(nodes[0]), true, 'moved into the stage');
  assert.equal(panelBody.contains(nodes[0]), false);
  assertSameNode(nodes[0].querySelector('.cctv-frame-tools'), tools);
  assert.equal(document.querySelectorAll('#cctv-video').length, 1, 'no copy');
  assert.equal(
    document.querySelectorAll('canvas').length,
    1,
    'no second canvas',
  );
  // The panel knows (its video surface keeps painting while it is folded).
  assert.equal(byId('cctv-panel').hasAttribute('data-cctv-theater'), true);
  // The focus starts on CLOSE (the sheet is no control: no ring all round).
  assert.equal(document.activeElement === byId('cctv-theater-close'), true);
  assert.equal(box.hasAttribute('tabindex'), false);
  assert.deepEqual(reader().state(), {
    open: true,
    cameraId: 'de-1',
    kind: 'video',
    zoom: 1,
    panX: 0,
    panY: 0,
    fullscreen: false,
  });
});

test('the head says the panel’s words: LIVE VIDEO and shown n s behind', async (t) => {
  const { store } = await mount(t);
  await openByButton();
  assert.equal(byId('cctv-theater-title').textContent, 'I-95 @ SR 141');
  assert.equal(
    dialog().querySelector('.cctv-theater__place').textContent,
    'Wilmington · DelDOT',
  );
  const badge = byId('cctv-theater-badge');
  assert.equal(badge.textContent, byId('cctv-source-badge').textContent);
  assert.equal(badge.textContent, 'LIVE VIDEO');
  assert.equal(badge.dataset.feedTone, 'live');
  assert.equal(byId('cctv-theater-note').textContent, 'shown 15 s behind');
  assert.equal(byId('cctv-feed-note').textContent, 'shown 15 s behind');
  // The panel's words change: so do the theater's.
  store.setFeed({ ...LIVE_FEED, note: 'shown 16 s behind' });
  await nextTick();
  assert.equal(byId('cctv-theater-note').textContent, 'shown 16 s behind');
});

test('a still is a SNAPSHOT with its age, never LIVE; a broken one says so', async (t) => {
  const feed = {
    ...LIVE_FEED,
    tone: '',
    label: 'SNAPSHOT · 12 s ago',
    note: '',
  };
  const { store } = await mount(t, { live: false, feed, frame: STILL });
  await openByButton();
  assert.equal(byId('cctv-theater-badge').textContent, 'SNAPSHOT · 12 s ago');
  assert.equal(
    /LIVE/.test(dialog().querySelector('header').textContent),
    false,
  );
  assert.equal(reader().state().kind, 'still');
  assertSameNode(byId('cctv-theater-note'), null);
  // The picture fails in the page: FRAME · UNAVAILABLE in both places.
  byId('cctv-frame').dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(byId('cctv-theater-badge').textContent, 'FRAME · UNAVAILABLE');
  assert.equal(byId('cctv-source-badge').textContent, 'FRAME · UNAVAILABLE');
  assert.equal(reader().state().kind, 'none');
  // A new still settles: the panel and the theater show it again.
  store.setFrame({ ...STILL, loadedAt: 2 });
  await nextTick();
  assert.equal(reader().state().kind, 'still');
});

test('MJPEG plays on the same canvas and reads as mjpeg', async (t) => {
  const { store } = await mount(t);
  await openByButton();
  const camera = { ...CAMERA, id: 'tw-1', feedType: 'mjpeg' };
  store.publish(presentCctvPanel(state(camera), true));
  await nextTick();
  assert.equal(reader().state().kind, 'mjpeg');
  assert.equal(reader().state().cameraId, 'tw-1');
});

test('Escape, CLOSE and the backdrop close it; the box and the focus come back', async (t) => {
  await mount(t);
  const wrap = byId('cctv-frame-wrap');
  const panelBody = byId('cctv-panel').querySelector('[data-rail-scroller]');
  const ways = {
    Escape: () => key(dialog(), 'Escape'),
    CLOSE: () => byId('cctv-theater-close').click(),
    backdrop: () => dialog().click(),
  };
  for (const [name, close] of Object.entries(ways)) {
    await openByButton();
    assert.equal(dialog()?.open, true, name);
    // A click inside does not close it.
    stage().click();
    await nextTick();
    assert.equal(dialog()?.open, true, `${name}: a click on the picture`);
    close();
    await settle();
    await nextTick();
    assertSameNode(dialog(), null, name);
    assert.equal(panelBody.contains(wrap), true, `${name}: back in the panel`);
    assertSameNode(byId('cctv-frame-wrap'), wrap, name);
    assert.equal(byId('cctv-panel').hasAttribute('data-cctv-theater'), false);
    assert.equal(
      document.activeElement === byId('cctv-frame-big-btn'),
      true,
      `${name}: focus back on the button`,
    );
    assert.equal(reader().state().open, false);
  }
});

test('an Escape just after the ask or in the fade is the theater’s, never the panel’s', async (t) => {
  const { theater } = await mount(t);
  globalThis.matchMedia = () => ({ matches: false }); // the fade runs
  const panel = byId('cctv-panel');
  const heard = [];
  const listener = (event) => {
    if (event.key === 'Escape')
      heard.push(event.target.id || event.target.tagName);
  };
  panel.addEventListener('keydown', listener);
  t.after(() => panel.removeEventListener('keydown', listener));
  const button = () => byId('cctv-frame-big-btn');
  // The ask has started the opening (its first tick is still to come), the
  // focus is still on the button in the panel: Escape there, 1 to 4
  // microtasks after the press.
  for (const waits of [1, 2, 3, 4]) {
    button().focus();
    button().click();
    for (let i = 0; i < waits; i += 1) await Promise.resolve();
    const target = panel.contains(button()) ? button() : document.body;
    key(target, 'Escape');
    await settle(220);
    await nextTick();
    assert.deepEqual(heard, [], `${waits}: the panel heard no Escape`);
    assertSameNode(dialog(), null, `${waits}: closed`);
    assert.equal(document.activeElement === button(), true, `${waits}: focus`);
    assert.equal(panel.contains(button()), true, `${waits}: back in the panel`);
  }
  // In the fade an Escape from outside the dialog is the theater’s too.
  await openByButton();
  key(dialog(), 'Escape');
  await nextTick();
  assert.equal(dialog()?.dataset.phase, 'closing');
  key(document.body, 'Escape');
  await settle(220);
  await nextTick();
  assert.deepEqual(heard, [], 'nothing in the fade either');
  // Escape before it was shown, then asked again in the fade: it opens fully.
  button().focus();
  button().click();
  await Promise.resolve();
  key(button(), 'Escape');
  theater.ask({ returnFocus: 'cctv-frame-big-btn' });
  await settle();
  await nextTick();
  await nextTick();
  assert.equal(dialog()?.open, true, 'shown after the second ask');
  assert.equal(reader().state().open, true);
  assert.equal(
    document.querySelectorAll('dialog[open]').length,
    1,
    'one dialog',
  );
  key(dialog(), 'Escape');
  await settle(200);
  await nextTick();
  assertSameNode(dialog(), null);
  assert.equal(document.activeElement === button(), true);
  // The rest of a quick burst, just after the close: no new Escape.
  key(button(), 'Escape');
  assert.deepEqual(heard, [], 'an Escape a moment after the close');
  // A moment later the panel hears its Escape again (no listener left).
  await settle(320);
  key(button(), 'Escape');
  assert.deepEqual(heard, ['cctv-frame-big-btn']);
});

test('a double click on the picture opens it; a single click does not', async (t) => {
  await mount(t);
  byId('cctv-frame-wrap').click();
  await settle();
  await nextTick();
  assertSameNode(dialog(), null, 'a single click');
  byId('cctv-video').dispatchEvent(
    new MouseEvent('dblclick', { bubbles: true }),
  );
  await settle();
  await nextTick();
  await nextTick();
  assert.equal(dialog()?.open, true);
  // In the theater a double click zooms, it does not open again. It is a
  // second double click, after the one that opened the theater.
  await nextMillisecond();
  const asks = useCctvTheaterStore().request.id;
  byId('cctv-video').dispatchEvent(
    new MouseEvent('dblclick', { bubbles: true }),
  );
  await nextTick();
  assert.equal(useCctvTheaterStore().request.id, asks);
  assert.equal(reader().state().zoom, 2.5);
  byId('cctv-video').dispatchEvent(
    new MouseEvent('dblclick', { bubbles: true }),
  );
  await nextTick();
  assert.equal(reader().state().zoom, 1);
});

test('PREV and NEXT are the panel’s buttons, with the panel’s rule', async (t) => {
  const { store } = await mount(t);
  const clicks = [];
  byId('cctv-prev-btn').addEventListener('click', () => clicks.push('prev'));
  byId('cctv-next-btn').addEventListener('click', () => clicks.push('next'));
  await openByButton();
  byId('cctv-theater-next').click();
  byId('cctv-theater-prev').click();
  key(dialog(), 'ArrowRight');
  key(dialog(), 'ArrowLeft');
  assert.deepEqual(clicks, ['next', 'prev', 'next', 'prev']);
  // Right to left: the arrows follow the mirrored row.
  document.documentElement.dir = 'rtl';
  t.after(() => document.documentElement.removeAttribute('dir'));
  key(dialog(), 'ArrowLeft');
  assert.deepEqual(clicks.at(-1), 'next');
  document.documentElement.removeAttribute('dir');
  // No camera to step to: both disabled, as the panel's.
  store.publish(presentCctvPanel({ ...state(), count: 0 }, true));
  await nextTick();
  assert.equal(byId('cctv-theater-next').disabled, true);
  assert.equal(byId('cctv-next-btn').disabled, true);
  key(dialog(), 'ArrowRight');
  assert.equal(clicks.length, 5);
});

test('keys stay in the theater; + - 0 zoom; the zoom buttons keep the focus', async (t) => {
  await mount(t);
  const heard = [];
  const listener = (event) => heard.push(event.key);
  document.addEventListener('keydown', listener);
  t.after(() => document.removeEventListener('keydown', listener));
  await openByButton();
  for (const k of ['h', 'c', '/', 'k', '1', 'ArrowUp', ' ']) key(dialog(), k);
  key(dialog(), 'k', { metaKey: true });
  assert.deepEqual(heard, [], 'nothing reaches the app');
  const label = () => dialog().querySelector('.cctv-theater__zoom').textContent;
  key(dialog(), '+');
  assert.equal(reader().state().zoom, 1.5);
  await nextTick();
  assert.equal(label(), 'ZOOM 1.5×');
  key(dialog(), '+');
  key(dialog(), '+');
  assert.equal(reader().state().zoom, 3, 'three presses: 3x, a tidy rung');
  await nextTick();
  assert.equal(label(), 'ZOOM 3×', 'no decimal where there is none');
  key(dialog(), '+');
  key(dialog(), '+');
  assert.equal(reader().state().zoom, 5);
  await nextTick();
  const zoomIn = byId('cctv-theater-zoom-in');
  assert.equal(zoomIn.getAttribute('aria-disabled'), 'true');
  assert.equal(zoomIn.disabled, false, 'never disabled: it keeps the focus');
  zoomIn.focus();
  zoomIn.click();
  assert.equal(document.activeElement === zoomIn, true);
  assert.equal(reader().state().zoom, 5);
  key(dialog(), '-');
  assert.ok(reader().state().zoom < 5);
  key(dialog(), '0');
  assert.equal(reader().state().zoom, 1);
  await nextTick();
  assert.equal(
    byId('cctv-theater-zoom-out').getAttribute('aria-disabled'),
    'true',
  );
  // A key whose focus fell out onto the page is still the theater's.
  document.body.focus();
  key(document.body, 'h');
  key(document.body, '+');
  assert.deepEqual(heard, []);
  assert.equal(reader().state().zoom, 1.5);
  // Closed, the page hears its keys again.
  key(dialog(), 'Escape');
  await settle();
  await nextTick();
  key(document.body, 'h');
  assert.deepEqual(heard, ['h']);
});

test('the wheel over the picture zooms and goes nowhere else', async (t) => {
  await mount(t);
  await openByButton();
  const heard = [];
  const listener = () => heard.push('wheel');
  document.addEventListener('wheel', listener);
  t.after(() => document.removeEventListener('wheel', listener));
  const wheel = new WheelEvent('wheel', {
    deltaY: -200,
    bubbles: true,
    cancelable: true,
  });
  stage().dispatchEvent(wheel);
  await nextTick();
  assert.equal(wheel.defaultPrevented, true);
  assert.ok(reader().state().zoom > 1);
});

test('Tab goes round the theater’s own controls', async (t) => {
  await mount(t);
  await openByButton();
  const buttons = [...dialog().querySelectorAll('button')];
  assert.ok(buttons.length >= 6);
  const tab = (target, shiftKey = false) =>
    key(target, 'Tab', { shiftKey }).defaultPrevented;
  const last = buttons.at(-1);
  last.focus();
  // happy-dom lays nothing out, so every button counts as shown here.
  if (last.getClientRects().length) {
    assert.equal(tab(last), true);
    assert.equal(document.activeElement === buttons[0], true);
  }
  // Focus out on the page: Tab brings it in.
  document.body.focus();
  key(document.body, 'Tab');
  assert.equal(
    dialog().contains(document.activeElement) || !last.getClientRects().length,
    true,
  );
});

test('a new camera puts the zoom back to 1x and the words follow', async (t) => {
  const { store } = await mount(t);
  await openByButton();
  key(dialog(), '+');
  key(dialog(), '+');
  assert.equal(reader().state().zoom, 2);
  const next = { ...CAMERA, id: 'de-2', name: 'I-495 @ US 13' };
  store.publish(presentCctvPanel(state(next), true));
  store.setFeed({
    ...LIVE_FEED,
    cameraId: 'de-2',
    state: 'connecting',
    tone: 'warn',
    label: 'LIVE · CONNECTING',
    placeholder: 'CONNECTING',
    note: '',
  });
  store.setSourceBadge({
    label: 'LIVE · CONNECTING',
    state: 'loading',
    tone: 'warn',
  });
  await nextTick();
  assert.equal(reader().state().zoom, 1);
  assert.equal(reader().state().cameraId, 'de-2');
  assert.equal(byId('cctv-theater-title').textContent, 'I-495 @ US 13');
  assert.equal(byId('cctv-theater-badge').textContent, 'LIVE · CONNECTING');
  assert.equal(dialog()?.open, true, 'it stays open');
});

test('Cameras off, a Québec camera or a surface that owns the screen close it', async (t) => {
  const cases = {
    'Cameras off': ({ store }) =>
      store.publish(presentCctvPanel(state(), false)),
    Québec: ({ store }) =>
      store.setFeed({ ...LIVE_FEED, state: 'idle', preview: 'Camera view' }),
    cockpit: () => document.body.classList.add('cockpit-mode'),
    Stories: () => document.body.classList.add('stories-mode'),
  };
  for (const [name, change] of Object.entries(cases)) {
    const mounted = await mount(t);
    const wrap = byId('cctv-frame-wrap');
    await openByButton();
    assert.equal(dialog()?.open, true, name);
    change(mounted);
    await settle();
    await nextTick();
    assertSameNode(dialog(), null, name);
    assert.equal(byId('cctv-panel').contains(wrap), true, `${name}: box back`);
    document.body.className = '';
  }
});

test('it refuses to open with Cameras off or while another surface owns the screen', async (t) => {
  const { store, theater } = await mount(t);
  document.body.classList.add('ui-clean-view');
  theater.ask();
  await settle();
  await nextTick();
  assertSameNode(dialog(), null, 'clean view');
  document.body.className = '';
  store.publish(presentCctvPanel(state(), false));
  await nextTick();
  theater.ask();
  await settle();
  await nextTick();
  assertSameNode(dialog(), null, 'Cameras off');
});

test('unmounting while open leaves nothing behind', async (t) => {
  const { unmount } = await mount(t);
  await openByButton();
  unmount();
  assertSameNode(dialog(), null);
  assert.equal(reader(), undefined, 'the read-out goes with it');
  const heard = [];
  const listener = (event) => heard.push(event.key);
  document.addEventListener('keydown', listener);
  key(document.body, 'h');
  document.removeEventListener('keydown', listener);
  assert.deepEqual(heard, ['h'], 'no listener left to swallow keys');
});

test('the theater is a kit dialog of kit buttons, the camera wall’s look', () => {
  const source = readFileSync(
    new URL('./cctv/CctvTheater.vue', import.meta.url),
    'utf8',
  );
  const template = source.replace(/<script\b[\s\S]*?<\/script>/g, '');
  assert.match(template, /<UiDialog\b/);
  assert.deepEqual(template.match(/<button\b/gi) ?? [], []);
  assert.deepEqual(template.match(/<dialog\b/gi) ?? [], []);
  assert.deepEqual(
    template.match(/<(img|canvas|video)\b/gi) ?? [],
    [],
    'no picture of its own',
  );
  assert.match(template, /data-panel-surface/);
  const css = readFileSync(
    new URL('./styles/camera-wall.css', import.meta.url),
    'utf8',
  );
  // The fade and slight scale, none under reduced motion.
  assert.match(css, /@keyframes cctv-theater-in/);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/,
  );
  // Found on the real page: the CCTV panel's foot showed half cut through
  // the light strip under the sheet. The strip is light only round the
  // credit line (bottom left); from 440px on it is as dark as the sides.
  const backdrop = /\n\.cctv-theater::backdrop \{([^}]*)\}/.exec(css)?.[1];
  assert.match(
    backdrop ?? '',
    /0\.2\) 58px, rgba\(2, 4, 8, 0\.74\) 72px\)\s+left top \/ 400px 100%/,
  );
  assert.match(
    backdrop ?? '',
    /linear-gradient\(rgba\(2, 4, 8, 0\.74\) 0 0\) left 440px top \/ 100% 100%/,
  );
});

test('from a wall tile it waits for the picked camera and opens on it', async (t) => {
  const { store, theater } = await mount(t);
  const pill = document.body.appendChild(document.createElement('button'));
  pill.id = 'camera-wall-open';
  theater.ask({ cameraId: 'de-2', returnFocus: 'camera-wall-open' });
  await settle();
  await nextTick();
  assertSameNode(dialog(), null, 'never on the camera shown before');
  const next = { ...CAMERA, id: 'de-2', name: 'I-495 @ US 13' };
  store.publish(presentCctvPanel(state(next), true));
  store.setFeed({ ...LIVE_FEED, cameraId: 'de-2' });
  await settle();
  await nextTick();
  await nextTick();
  assert.equal(dialog()?.open, true);
  assert.equal(reader().state().cameraId, 'de-2');
  byId('cctv-theater-close').click();
  await settle();
  await nextTick();
  assert.equal(document.activeElement === pill, true, 'focus on the LIVE pill');
});

// Found on the real page: a <dialog> may not go full screen ("Dialog
// elements are invalid"), so FULL SCREEN takes the dialog's sheet.
test('FULL SCREEN takes the sheet; Escape leaves full screen first', async (t) => {
  const calls = [];
  let fullscreenElement = null;
  const saved = {
    request: HTMLElement.prototype.requestFullscreen,
    exit: document.exitFullscreen,
    enabled: Object.getOwnPropertyDescriptor(
      Document.prototype,
      'fullscreenEnabled',
    ),
    element: Object.getOwnPropertyDescriptor(
      Document.prototype,
      'fullscreenElement',
    ),
  };
  HTMLElement.prototype.requestFullscreen = async function request() {
    calls.push(`request ${this.className}`);
    fullscreenElement = this;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  document.exitFullscreen = async () => {
    calls.push('exit');
    fullscreenElement = null;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  Object.defineProperty(document, 'fullscreenEnabled', {
    configurable: true,
    get: () => true,
  });
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => fullscreenElement,
  });
  t.after(() => {
    HTMLElement.prototype.requestFullscreen = saved.request;
    document.exitFullscreen = saved.exit;
    delete document.fullscreenEnabled;
    delete document.fullscreenElement;
  });
  await mount(t);
  await openByButton();
  const button = byId('cctv-theater-fullscreen');
  assert.equal(button !== null, true, 'offered where the browser can');
  assert.equal(button.textContent.trim().endsWith('FULL SCREEN'), true);
  button.click();
  await settle();
  await nextTick();
  assert.deepEqual(calls, ['request cctv-theater__sheet']);
  assert.equal(reader().state().fullscreen, true);
  assert.equal(
    byId('cctv-theater-fullscreen')
      .textContent.trim()
      .endsWith('EXIT FULL SCREEN'),
    true,
  );
  // Escape: out of full screen, the theater stays.
  key(dialog(), 'Escape');
  await settle();
  await nextTick();
  assert.deepEqual(calls, ['request cctv-theater__sheet', 'exit']);
  assert.equal(dialog()?.open, true, 'still open');
  assert.equal(reader().state().fullscreen, false);
  // F goes in again; CLOSE leaves full screen and closes.
  key(dialog(), 'f');
  await settle();
  byId('cctv-theater-close').click();
  await settle();
  await nextTick();
  assert.deepEqual(calls.slice(2), ['request cctv-theater__sheet', 'exit']);
  assertSameNode(dialog(), null);
});

test('no FULL SCREEN button where the browser has none', async (t) => {
  await mount(t);
  await openByButton();
  if (typeof HTMLElement.prototype.requestFullscreen === 'function') return;
  assertSameNode(byId('cctv-theater-fullscreen'), null);
  assert.equal(
    byId('cctv-theater-hints').textContent.includes('F full screen'),
    false,
  );
  key(dialog(), 'f');
  assert.equal(reader().state().fullscreen, false);
});

test('the focus goes back to the button even when the press did not focus it', async (t) => {
  // Safari and a click by code do not focus a pressed button.
  await mount(t);
  byId('cctv-enable-btn').focus();
  byId('cctv-frame-big-btn').click();
  await settle();
  await nextTick();
  await nextTick();
  assert.equal(dialog()?.open, true);
  byId('cctv-theater-close').click();
  await settle();
  await nextTick();
  assert.equal(document.activeElement === byId('cctv-frame-big-btn'), true);
});
