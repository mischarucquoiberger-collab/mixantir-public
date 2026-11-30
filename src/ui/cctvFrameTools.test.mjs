// src/ui/cctvFrameTools.test.mjs — T4: the picture tools in the camera
// panel's frame box. The save copies the still already on screen: no
// request, no new <img>, no moved node, and a canvas context only once the
// reader asks for one. The bigger view opens the camera theater for any
// camera the panel shows (its own tests: cctvTheaterView.test.mjs).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { presentCctvPanel } from './cctvPresentation.js';
import { collapsePanelOnEscape } from './panelDisclosure.js';
import { useCctvStore } from './stores/cctv.js';
import { useCctvTheaterStore } from './stores/cctvTheater.js';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import CctvPanel from './views/panels/CctvPanel.vue';

const SRC = (ts) =>
  `/api/cctv/frame/a?label=Main+St&city=Austin&lat=1&ts=${ts}&lastGood=1`;
const LOADED_AT = new Date(2026, 10, 23, 7, 41, 12).getTime();
const FRAME = Object.freeze({
  cameraId: 'a',
  src: SRC(1),
  currentSrc: SRC(1),
  loading: false,
  error: false,
  hasFrame: true,
  wrapLoading: false,
  slow: false,
  loadedAt: LOADED_AT,
  shownAt: LOADED_AT,
});
// The panel's camera "a", as the layer's state names it.
const CAMERA = Object.freeze({
  id: 'a',
  name: 'Main St',
  city: 'Austin',
  sourceLabel: 'Austin DOT',
  feedType: 'image',
  headingDeg: 0,
  fovDeg: 60,
  rangeM: 100,
});
const STATE = Object.freeze({
  count: 1,
  cameraIndex: [],
  activeCameraId: 'a',
  activeCamera: CAMERA,
});
const FEED = Object.freeze({
  cameraId: 'a',
  state: 'live',
  tone: 'live',
  label: 'SNAPSHOT · LIVE',
  placeholder: '',
  note: '12 s ago',
  preview: '',
});

/**
 * Everything a copy could reach for, counted: fetch, XHR, new Image(), canvas
 * contexts and their drawing, PNG blobs and anchor clicks.
 */
function instrument(t) {
  const counts = {
    fetch: 0,
    xhr: 0,
    image: 0,
    contexts: 0,
    drawn: [],
    blobs: [],
    clicks: [],
    revoked: [],
  };
  const saved = {
    fetch: globalThis.fetch,
    XMLHttpRequest: globalThis.XMLHttpRequest,
    Image: globalThis.Image,
    getContext: HTMLCanvasElement.prototype.getContext,
    toBlob: HTMLCanvasElement.prototype.toBlob,
    click: HTMLAnchorElement.prototype.click,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  globalThis.fetch = async () => {
    counts.fetch += 1;
    throw new Error('no request may be made');
  };
  globalThis.XMLHttpRequest = class {
    constructor() {
      counts.xhr += 1;
    }
  };
  const RealImage = saved.Image;
  globalThis.Image = function CountedImage(...args) {
    counts.image += 1;
    return new RealImage(...args);
  };
  HTMLCanvasElement.prototype.getContext = function getContext(kind) {
    counts.contexts += 1;
    const canvas = this;
    return {
      kind,
      drawImage: (image, ...rest) => counts.drawn.push({ canvas, image, rest }),
    };
  };
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback, type) {
    counts.blobs.push({ width: this.width, height: this.height, type });
    callback(new Blob(['png'], { type }));
  };
  HTMLAnchorElement.prototype.click = function click() {
    counts.clicks.push({
      href: this.getAttribute('href'),
      download: this.download,
      connected: this.isConnected,
    });
  };
  URL.createObjectURL = () => 'blob:http://localhost/1';
  URL.revokeObjectURL = (url) => counts.revoked.push(url);
  t.after(() => {
    globalThis.fetch = saved.fetch;
    globalThis.XMLHttpRequest = saved.XMLHttpRequest;
    globalThis.Image = saved.Image;
    HTMLCanvasElement.prototype.getContext = saved.getContext;
    HTMLCanvasElement.prototype.toBlob = saved.toBlob;
    HTMLAnchorElement.prototype.click = saved.click;
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  });
  return counts;
}

/** Make the panel's picture read as decoded at a size. */
function decode(image, width = 1280, height = 720) {
  Object.defineProperty(image, 'complete', {
    configurable: true,
    get: () => true,
  });
  Object.defineProperty(image, 'naturalWidth', {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(image, 'naturalHeight', {
    configurable: true,
    get: () => height,
  });
}

/**
 * The panel mounted on its store, open (not collapsed), with a decoded still
 * of camera "a" on screen, and the panel's own Escape fold wired as the shell
 * wires it.
 */
async function mount(t, { frame = FRAME, feed = FEED, live = false } = {}) {
  document.body.replaceChildren();
  document.body.className = '';
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPanel).use(pinia);
  app.mount(host);
  const store = useCctvStore(pinia);
  const panel = document.getElementById('cctv-panel');
  panel.classList.remove('collapsed');
  const folds = [];
  const onKey = (event) =>
    collapsePanelOnEscape(event, {
      panel,
      onChange: (collapsed) => folds.push(collapsed),
    });
  panel.addEventListener('keydown', onKey);
  t.after(() => {
    panel.removeEventListener('keydown', onKey);
    app.unmount();
    document.body.className = '';
  });
  store.publish(presentCctvPanel(STATE, true));
  store.setLive(live);
  store.setFeed(feed);
  store.setSourceBadge({ label: FEED.label, state: 'ready', tone: 'live' });
  store.setFrame(frame);
  await nextTick();
  const image = document.getElementById('cctv-frame');
  decode(image);
  return { app, store, panel, image, folds, pinia };
}

const bigButton = () => document.getElementById('cctv-frame-big-btn');
const saveButton = () => document.getElementById('cctv-frame-save-btn');
const popup = () => document.getElementById('cctv-theater');
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a shown still gets both tools inside the frame box', async (t) => {
  instrument(t);
  await mount(t);
  const wrap = document.getElementById('cctv-frame-wrap');
  // Booleans only: a failing assert would try to print a whole DOM node.
  assert.equal(wrap.contains(bigButton()), true);
  assert.equal(wrap.contains(saveButton()), true);
  assert.equal(bigButton().getAttribute('aria-label'), 'Show a bigger view');
  assert.equal(
    saveButton().getAttribute('aria-label'),
    'Download the image as a PNG',
  );
  assert.equal(bigButton().textContent, 'open_in_full');
  assert.equal(saveButton().textContent, 'photo_camera');
  assert.equal(bigButton().tagName, 'BUTTON');
  assert.equal(bigButton().getAttribute('type'), 'button');
  assert.equal(bigButton().getAttribute('aria-haspopup'), 'dialog');
});

test('the bigger view asks the camera theater to open', async (t) => {
  instrument(t);
  const { pinia } = await mount(t);
  const theater = useCctvTheaterStore(pinia);
  assert.equal(theater.request, null);
  bigButton().click();
  assert.equal(theater.request?.id, 1);
  bigButton().click();
  assert.equal(theater.request?.id, 2, 'each press is its own ask');
});

test('mounting never touches a canvas context', async (t) => {
  const counts = instrument(t);
  await mount(t);
  assert.equal(counts.contexts, 0);
  assert.equal(counts.drawn.length, 0);
  assertSameNode(popup(), null);
});

test('no save without a shown still; the bigger view for any camera shown', async (t) => {
  instrument(t);
  const cases = {
    'no picture': [{ frame: { ...FRAME, hasFrame: false, src: '' } }, true],
    offline: [{ feed: { ...FEED, state: 'offline', tone: 'bad' } }, true],
    'live video': [{ live: true }, true],
    // Québec's cameras show in their own overlay, not in the frame box.
    Québec: [
      { feed: { ...FEED, state: 'idle', preview: 'Camera view' } },
      false,
    ],
  };
  for (const [name, [options, big]] of Object.entries(cases)) {
    await mount(t, options);
    assert.equal(bigButton() !== null, big, name);
    assertSameNode(saveButton(), null, name);
  }
});

test('a picture taken out as broken takes the save with it', async (t) => {
  instrument(t);
  const { image } = await mount(t);
  assert.equal(saveButton() === null, false);
  image.dispatchEvent(new Event('error'));
  await nextTick();
  assertSameNode(saveButton(), null);
  // The theater shows the same FRAME · UNAVAILABLE as the panel.
  assert.equal(bigButton() !== null, true);
});

test('the layer switched off takes the tools away', async (t) => {
  instrument(t);
  const { store } = await mount(t);
  store.publish(presentCctvPanel(STATE, false));
  await nextTick();
  assertSameNode(bigButton(), null);
  assertSameNode(saveButton(), null);
});

test('the kill switch is the rule the view renders by', () => {
  const source = readFileSync(
    new URL('./cctv/CctvFrameTools.vue', import.meta.url),
    'utf8',
  );
  assert.match(source, /cctvFrameToolsShown\(/);
  assert.match(source, /v-if="toolsShown"/);
});

test('save hands over one PNG of the picture at its own size', async (t) => {
  const counts = instrument(t);
  await mount(t);
  saveButton().click();
  await settle();
  assert.deepEqual(counts.blobs, [
    { width: 1280, height: 720, type: 'image/png' },
  ]);
  assert.deepEqual(counts.clicks, [
    {
      href: 'blob:http://localhost/1',
      download: 'Austin - Main St - 2026-11-23 07.41.12.png',
      connected: true,
    },
  ]);
  assert.deepEqual(counts.revoked, ['blob:http://localhost/1']);
  assert.equal(counts.fetch + counts.xhr + counts.image, 0);
  assert.equal(document.querySelectorAll('a[download]').length, 0);
  assertSameNode(popup(), null, 'saving opens no view');
});

test('save copies nothing from a picture still decoding', async (t) => {
  const counts = instrument(t);
  const { image } = await mount(t);
  Object.defineProperty(image, 'complete', {
    configurable: true,
    get: () => false,
  });
  saveButton().click();
  await settle();
  assert.equal(counts.contexts, 0);
  assert.deepEqual(counts.clicks, []);
});

// Break-it 2026-11-23 (X3): the button turned disabled while it saved, so
// Chrome threw keyboard focus to the page body at every save.
test('a save leaves the focus on the save button', async (t) => {
  const counts = instrument(t);
  await mount(t);
  const kept = [];
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback, type) {
    counts.blobs.push({ width: this.width, height: this.height, type });
    kept.push(() => callback(new Blob(['png'], { type })));
  };
  const button = saveButton();
  button.focus();
  button.click();
  await settle();
  // While the save runs.
  assert.equal(counts.blobs.length, 1, 'the save started');
  assert.equal(saveButton().disabled, false, 'not disabled while saving');
  assert.equal(saveButton().getAttribute('aria-disabled'), 'true');
  assert.equal(document.activeElement === saveButton(), true, 'focus kept');
  saveButton().click();
  await settle();
  assert.equal(counts.blobs.length, 1, 'a second press saves nothing more');
  // The save ends.
  kept.shift()();
  await settle();
  assert.equal(saveButton().hasAttribute('aria-disabled'), false);
  assert.equal(counts.clicks.length, 1, 'one PNG handed over');
  assert.equal(document.activeElement === saveButton(), true, 'focus kept');
  // A second save hands over a second PNG.
  saveButton().click();
  await settle();
  assert.equal(counts.blobs.length, 2, 'the second save started');
  kept.shift()();
  await settle();
  assert.equal(counts.clicks.length, 2, 'a second PNG handed over');
  assert.equal(document.activeElement === saveButton(), true, 'focus kept');
  // The button still dims while it saves.
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /\.cctv-frame-tools__btn:is\(:disabled, \[aria-disabled='true'\]\) \{\s*opacity: 0\.5;\s*cursor: default;/,
  );
});

// Review 2026-11-23: with the focus kept through a save (X3), a held Enter
// clicked the save button again at every key repeat, one PNG each time.
// Only the first keydown of a press may save.
test('a held Enter on the save button saves once', async (t) => {
  instrument(t);
  await mount(t);
  const press = (key, repeat) => {
    const event = new KeyboardEvent('keydown', {
      key,
      repeat,
      bubbles: true,
      cancelable: true,
    });
    saveButton().dispatchEvent(event);
    return event.defaultPrevented;
  };
  saveButton().focus();
  assert.equal(press('Enter', false), false, 'the first keydown is free');
  assert.equal(press('Enter', true), true, 'a key repeat is refused');
  assert.equal(press('Enter', true), true, 'every key repeat is refused');
  assert.equal(press('Enter', false), false, 'a new press is free again');
  assert.equal(press('a', true), false, 'other keys are not touched');
  assert.equal(document.activeElement === saveButton(), true, 'focus kept');
});
