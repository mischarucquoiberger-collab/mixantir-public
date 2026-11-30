// src/ui/cctvNotesFold.test.mjs — T4: the camera panel folds several KEY NOT
// SET notes into one summary row with a CAMERA SOURCES shortcut, and its
// camera counts read with grouped digits (13,347, not 13347).
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { CctvControls } from './cctvControls.js';
import { CCTV_NOTES_FOLD_MIN, presentCctvPanel } from './cctvPresentation.js';
import { useCctvStore } from './stores/cctv.js';
import { useProviderSettingsStore } from './stores/providerSettings.js';
import { setLocale, setMessageOverrides } from '../i18n/index.js';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import CctvPanel from './views/panels/CctvPanel.vue';

const ENV_VARS = [
  'OTTAWA_CAMERA_CERTIFICATE',
  'WSDOT_API_KEY',
  'NC511_API_KEY',
  'IDAHO511_API_KEY',
  'TFL_APP_KEY',
];

/** `n` packs whose key is not set: names, never values. */
function missing(n) {
  return Array.from({ length: n }, (_, i) => ({
    pack: `pack-${i}`,
    title: `Pack ${i}`,
    kind: 'key-missing',
    keyEnv: ENV_VARS[i] ?? `PACK_${i}_KEY`,
  }));
}
const rejected = Object.freeze({
  pack: 'wsdot',
  title: 'Washington State',
  kind: 'key-rejected',
  keyEnv: 'WSDOT_API_KEY',
});
const listDown = Object.freeze({
  pack: 'camera-list',
  title: '',
  kind: 'list-unavailable',
  keyEnv: '',
});

// The real panel mounted with real controls (as cctvPackNotes.test.mjs).
function panel(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPanel).use(pinia);
  app.mount(host);
  const byId = (id) => document.getElementById(id);
  const controls = new CctvControls({
    elements: {
      _cctvPanel: byId('cctv-panel'),
      _cctvSelect: byId('cctv-camera-select'),
      _cctvFrame: byId('cctv-frame'),
      _cctvFrameWrap: byId('cctv-frame-wrap'),
      _cctvSourceBadge: byId('cctv-source-badge'),
    },
    cctv: {},
    actions: {
      isEnabled: () => true,
      setPanelCollapsed() {},
      syncViewport() {},
    },
    store: useCctvStore(pinia),
  });
  let mounted = true;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    app.unmount();
  };
  t.after(() => {
    controls.destroy();
    unmount();
  });
  const render = async (packNotes, extra = {}) => {
    controls._renderCctvState({
      enabled: true,
      count: 0,
      cameraIndex: [],
      packNotes,
      ...extra,
    });
    await nextTick();
  };
  return { pinia, byId, render, unmount };
}

const toggle = () => document.getElementById('cctv-pack-notes-toggle');
const label = () =>
  toggle().querySelector('.cctv-pack-notes-fold__label').textContent;
const sources = () => document.getElementById('cctv-pack-notes-sources');
const foldRow = () => document.getElementById('cctv-pack-notes-fold');
const list = () => document.getElementById('cctv-pack-notes');

test('the presenter counts the missing keys and folds from two', () => {
  assert.equal(CCTV_NOTES_FOLD_MIN, 2);
  assert.deepEqual(
    presentCctvPanel({ packNotes: missing(5) }, true).notesFold,
    {
      count: 5,
      on: true,
    },
  );
  assert.deepEqual(
    presentCctvPanel({ packNotes: missing(2) }, true).notesFold,
    {
      count: 2,
      on: true,
    },
  );
  assert.deepEqual(
    presentCctvPanel({ packNotes: missing(1) }, true).notesFold,
    {
      count: 1,
      on: false,
    },
  );
  assert.deepEqual(presentCctvPanel(null, false).notesFold, {
    count: 0,
    on: false,
  });
  // A refused key and an unreadable list are never counted.
  assert.deepEqual(
    presentCctvPanel({ packNotes: [...missing(1), rejected, listDown] }, true)
      .notesFold,
    { count: 1, on: false },
  );
});

test('five missing keys fold into one summary row', async (t) => {
  const { render } = panel(t);
  await render(missing(5));
  assert.equal(document.querySelectorAll('#cctv-pack-notes-fold').length, 1);
  assert.equal(label(), 'KEY NOT SET · 5 SOURCES');
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');
  assert.equal(toggle().getAttribute('aria-controls'), 'cctv-pack-notes');
  assert.equal(toggle().querySelector('.ui-icon').textContent, 'chevron_right');
  assert.equal(list().dataset.folded, 'true');
  // Every note stays in the list: the whole-app check reads its text.
  const items = list().querySelectorAll('li');
  assert.equal(items.length, 5);
  const text = list().textContent;
  for (const envVar of ENV_VARS) assert.ok(text.includes(envVar), envVar);
  // The summary row sits before the list, outside it.
  assert.equal(foldRow().nextElementSibling === list(), true);
  assert.equal(list().contains(foldRow()), false);
});

test('one missing key keeps the markup of today', async (t) => {
  const { render } = panel(t);
  await render(missing(1));
  assertSameNode(foldRow(), null);
  assert.equal(list().hasAttribute('data-folded'), false);
  assert.equal(list().querySelectorAll('li').length, 1);
  assert.ok(list().textContent.includes('OTTAWA_CAMERA_CERTIFICATE'));
});

test('a refused key and an unreadable list are never folded', async (t) => {
  const { render } = panel(t);
  // One missing key beside them: nothing to fold.
  await render([...missing(1), rejected, listDown]);
  assertSameNode(foldRow(), null);
  assert.equal(list().hasAttribute('data-folded'), false);
  // Three missing keys beside them: the list folds, but only the missing
  // keys are hidden; the others keep their rows.
  await render([...missing(3), rejected, listDown]);
  assert.equal(label(), 'KEY NOT SET · 3 SOURCES');
  assert.equal(list().dataset.folded, 'true');
  const kinds = [...list().querySelectorAll('li')].map(
    (li) => li.dataset.noteKind,
  );
  assert.deepEqual(kinds, [
    'key-missing',
    'key-missing',
    'key-missing',
    'key-rejected',
    'list-unavailable',
  ]);
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  const folded = [...css.matchAll(/([^{}]*\[data-folded\][^{}]*)\{([^}]*)\}/g)];
  assert.ok(folded.length > 0, 'a folded rule exists');
  for (const [, selector, body] of folded) {
    if (!/display:\s*none/.test(body)) continue;
    assert.match(selector, /\[data-note-kind='key-missing'\]/);
    assert.doesNotMatch(selector, /key-rejected|list-unavailable/);
  }
});

test('a click opens and closes the folded notes', async (t) => {
  const { render } = panel(t);
  await render(missing(5));
  toggle().click();
  await nextTick();
  assert.equal(toggle().getAttribute('aria-expanded'), 'true');
  assert.equal(list().hasAttribute('data-folded'), false);
  assert.equal(list().querySelectorAll('li').length, 5);
  toggle().click();
  await nextTick();
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');
  assert.equal(list().dataset.folded, 'true');
  // A later notification keeps the reader's choice.
  toggle().click();
  await nextTick();
  await render(missing(4));
  assert.equal(toggle().getAttribute('aria-expanded'), 'true');
  assert.equal(label(), 'KEY NOT SET · 4 SOURCES');
});

function settings(pinia, cameras) {
  const calls = [];
  const store = useProviderSettingsStore(pinia);
  store.connect({
    open: () => calls.push('open'),
    toggleCameras: () => calls.push('toggleCameras'),
  });
  store.publish({ cameras });
  return calls;
}

test('the CAMERA SOURCES shortcut needs the setup and its camera section', async (t) => {
  const { pinia, render } = panel(t);
  await render(missing(5));
  // No setup owner: no shortcut.
  assertSameNode(sources(), null);
  const store = useProviderSettingsStore(pinia);
  store.publish({ cameras: { available: true, open: false } });
  await nextTick();
  assertSameNode(sources(), null, 'a view without controls');
  store.connect({ open() {}, toggleCameras() {} });
  store.publish({ cameras: { available: false, open: false } });
  await nextTick();
  assertSameNode(sources(), null, 'no camera section');
  store.publish({ cameras: { available: true, open: false } });
  await nextTick();
  assert.equal(sources().textContent.trim(), 'CAMERA SOURCES');
  // Not on a list that does not fold.
  await render(missing(1));
  assertSameNode(sources(), null);
});

test('the shortcut opens the setup and its camera section once', async (t) => {
  const { pinia, render } = panel(t);
  const calls = settings(pinia, { available: true, open: false });
  await render(missing(5));
  const queue = fakeFrames(t);
  sources().click();
  await nextTick();
  assert.deepEqual(calls, ['open', 'toggleCameras']);
  // No Provider Settings in this page: the reveal gives up within its frames.
  queue.runFrames(50);
  assert.equal(queue.frames.length, 0, 'no frame outlives the test');
});

test('the shortcut leaves an open camera section open', async (t) => {
  const { pinia, render } = panel(t);
  const calls = settings(pinia, { available: true, open: true });
  await render(missing(5));
  const queue = fakeFrames(t);
  sources().click();
  await nextTick();
  assert.deepEqual(calls, ['open']);
  queue.runFrames(50);
  assert.equal(queue.frames.length, 0, 'no frame outlives the test');
});

test('the summary follows the plural forms of Russian', async (t) => {
  t.after(() => {
    setMessageOverrides({});
    setLocale('en');
  });
  setLocale('ru');
  setMessageOverrides({
    ru: {
      'KEY NOT SET · {count} SOURCES': {
        one: 'КЛЮЧ НЕ ЗАДАН · {count} ИСТОЧНИК',
        few: 'КЛЮЧ НЕ ЗАДАН · {count} ИСТОЧНИКА',
        many: 'КЛЮЧ НЕ ЗАДАН · {count} ИСТОЧНИКОВ',
        other: 'КЛЮЧ НЕ ЗАДАН · {count} ИСТОЧНИКА',
      },
    },
  });
  const { render } = panel(t);
  for (const [n, word] of [
    [2, 'ИСТОЧНИКА'],
    [5, 'ИСТОЧНИКОВ'],
    [21, 'ИСТОЧНИК'],
  ]) {
    await render(missing(n));
    assert.equal(label(), `КЛЮЧ НЕ ЗАДАН · ${n} ${word}`);
  }
});

test('the stylesheet hides the summary row of a collapsed panel', () => {
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  assert.ok(css.includes('#cctv-panel.collapsed .cctv-pack-notes-fold'));
});

// Grouped counts.

test('the meta line groups the digits of a large catalog', (t) => {
  t.after(() => setLocale('en'));
  assert.equal(
    presentCctvPanel({ count: 13347, cameraIndex: [] }, true).meta,
    '13,347 cameras loaded · click a camera to activate',
  );
  assert.equal(
    presentCctvPanel({ count: 13347, cameraIndex: [] }, false).meta,
    '13,347 cameras loaded · enable CCTV to activate',
  );
  // Small counts read as before.
  assert.equal(
    presentCctvPanel({ count: 1, cameraIndex: [] }, true).meta,
    '1 camera loaded · click a camera to activate',
  );
  setLocale('de');
  const meta = presentCctvPanel({ count: 13347, cameraIndex: [] }, true).meta;
  assert.ok(meta.includes('13.347'), meta);
  assert.ok(!meta.includes('13347'), meta);
});

test("the picker's closing line groups the digits", async (t) => {
  t.after(() => setLocale('en'));
  const { render } = panel(t);
  const camera = { id: 'a', city: 'Austin', name: 'Cam a' };
  await render([], { count: 13348, cameraIndex: [camera] });
  const select = document.getElementById('cctv-camera-select');
  assert.equal(
    select.options[select.options.length - 1].textContent,
    '13,347 more cameras outside this view · pan or zoom out',
  );
  setLocale('de');
  await render([], { count: 13348, cameraIndex: [{ ...camera }] });
  const note = select.options[select.options.length - 1].textContent;
  assert.ok(note.includes('13.347'), note);
});

/**
 * A stand-in for Provider Settings as laid out in a browser: #key-setup, its
 * scrolling list (top at 215 px) and, far down it, the camera section (top at
 * 1456 px) with its toggle. Frames run only when the test says so.
 */
function providerSettingsDom(t, { visible = true } = {}) {
  const setup = document.body.appendChild(document.createElement('div'));
  setup.id = 'key-setup';
  if (visible) setup.classList.add('visible');
  const rows = setup.appendChild(document.createElement('div'));
  rows.style.overflowY = 'auto';
  const section = rows.appendChild(document.createElement('section'));
  section.setAttribute('data-key-setup-cameras', '');
  const cameraToggle = section.appendChild(document.createElement('button'));
  cameraToggle.setAttribute('data-key-setup-cameras-toggle', '');
  const first = setup.insertBefore(document.createElement('input'), rows);
  first.focus();
  let scrollTop = 0;
  Object.defineProperties(rows, {
    scrollHeight: { configurable: true, get: () => 2534 },
    clientHeight: { configurable: true, get: () => 584 },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    },
  });
  rows.getBoundingClientRect = () => ({ top: 215, bottom: 799 });
  section.getBoundingClientRect = () => ({ top: 1456 - scrollTop });
  section.getClientRects = () => [{ top: 1456 - scrollTop }];
  const { frames, runFrames } = fakeFrames(t);
  return { setup, rows, cameraToggle, first, frames, runFrames };
}

/**
 * A frame queue in place of requestAnimationFrame and cancelAnimationFrame:
 * frames run only when the test says so, and a cancelled one leaves it.
 */
function fakeFrames(t) {
  const frames = [];
  let lastId = 0;
  const savedRaf = globalThis.requestAnimationFrame;
  const savedCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => {
    lastId += 1;
    frames.push(Object.assign(() => callback(), { id: lastId }));
    return lastId;
  };
  globalThis.cancelAnimationFrame = (id) => {
    const index = frames.findIndex((frame) => frame.id === id);
    if (index >= 0) frames.splice(index, 1);
  };
  t.after(() => {
    globalThis.requestAnimationFrame = savedRaf;
    globalThis.cancelAnimationFrame = savedCancel;
  });
  const runFrames = (n) => {
    for (let i = 0; i < n && frames.length; i++) frames.shift()();
  };
  return { frames, runFrames };
}

// Bring-up 2026-11-22: the shortcut opened Provider Settings at its top, with
// the camera section 1,240 px below the visible part of the list.
test('the shortcut brings the camera section into view and focuses its toggle', async (t) => {
  const { pinia, render } = panel(t);
  const calls = settings(pinia, { available: true, open: false });
  await render(missing(5));
  const dom = providerSettingsDom(t, { visible: false });
  sources().click();
  await nextTick();
  assert.deepEqual(calls, ['open', 'toggleCameras']);
  // The dialog is not shown yet: nothing moves, the next frame looks again.
  dom.runFrames(1);
  assert.equal(dom.rows.scrollTop, 0);
  assert.equal(dom.frames.length, 1);
  dom.setup.classList.add('visible');
  dom.runFrames(1);
  assert.equal(dom.rows.scrollTop, 1456 - 215);
  assertSameNode(document.activeElement, dom.cameraToggle);
  assert.equal(dom.frames.length, 0, 'done once it is shown');
});

test('the shortcut gives up quietly when the setup never shows', async (t) => {
  const { pinia, render } = panel(t);
  settings(pinia, { available: true, open: true });
  await render(missing(5));
  const dom = providerSettingsDom(t, { visible: false });
  sources().click();
  await nextTick();
  dom.runFrames(50);
  assert.equal(dom.frames.length, 0, 'a bounded number of frames');
  assert.equal(dom.rows.scrollTop, 0);
  assertSameNode(document.activeElement, dom.first);
});

// Review 2026-11-22 (M16): the reveal's frames went on after the panel left.
test('unmounting the panel cancels the frames of the shortcut', async (t) => {
  const { pinia, render, unmount } = panel(t);
  settings(pinia, { available: true, open: false });
  await render(missing(5));
  const dom = providerSettingsDom(t, { visible: false });
  sources().click();
  await nextTick();
  dom.runFrames(2);
  assert.equal(dom.frames.length, 1, 'the reveal is still looking');
  unmount();
  assert.equal(dom.frames.length, 0, 'no frame is left after unmount');
  dom.setup.classList.add('visible');
  dom.runFrames(50);
  assert.equal(dom.rows.scrollTop, 0);
  assertSameNode(document.activeElement, dom.first);
});
