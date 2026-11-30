import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { CctvControls } from './cctvControls.js';
import { presentCctvPackNotes, presentCctvPanel } from './cctvPresentation.js';
import { useCctvStore } from './stores/cctv.js';
import { setLocale } from '../i18n/index.js';
import CctvPanel from './views/panels/CctvPanel.vue';

const BUTTONS = {
  _cctvEnableBtn: 'cctv-enable-btn',
  _cctvNearestBtn: 'cctv-nearest-btn',
  _cctvPrevBtn: 'cctv-prev-btn',
  _cctvNextBtn: 'cctv-next-btn',
  _cctvFocusBtn: 'cctv-focus-btn',
  _cctvCoverageBtn: 'cctv-coverage-btn',
  _cctvAutoHopBtn: 'cctv-auto-hop-btn',
  _cctvProjectionBtn: 'cctv-projection-btn',
};

// Copied from cctvPanel.test.mjs: the real panel mounted with real controls.
function panel(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPanel).use(pinia);
  app.mount(host);
  const elements = Object.fromEntries(
    Object.entries(BUTTONS).map(([key, id]) => [
      key,
      document.getElementById(id),
    ]),
  );
  const controls = new CctvControls({
    elements: {
      ...elements,
      _cctvPanel: document.getElementById('cctv-panel'),
      _cctvSourceBadge: document.getElementById('cctv-source-badge'),
      _cctvFrame: document.getElementById('cctv-frame'),
      _cctvFrameWrap: document.getElementById('cctv-frame-wrap'),
      _cctvSummary: document.getElementById('cctv-summary'),
      _cctvCalReadout: document.getElementById('cctv-cal-readout'),
      _cctvAdjustBtn: document.getElementById('cctv-adjust-btn'),
      _cctvCalibSaveBtn: document.getElementById('cctv-calib-save-btn'),
      _cctvCalibResetBtn: document.getElementById('cctv-calib-reset-btn'),
    },
    cctv: {},
    actions: {
      isEnabled: () => true,
      setPanelCollapsed() {},
      syncViewport() {},
    },
    store: useCctvStore(pinia),
  });
  t.after(() => {
    controls.destroy();
    app.unmount();
  });
  const byId = (id) => document.getElementById(id);
  return { controls, byId };
}

// A variable name, never a value.
const note = Object.freeze({
  pack: 'ottawa',
  title: 'Ottawa',
  kind: 'key-missing',
  keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
});
const rejected = Object.freeze({
  pack: 'wsdot',
  title: 'Washington State',
  kind: 'key-rejected',
  keyEnv: 'WSDOT_API_KEY',
});

test('the presenter words each kind', () => {
  assert.deepEqual(
    presentCctvPackNotes([
      note,
      rejected,
      { pack: 'camera-list', title: '', kind: 'list-unavailable', keyEnv: '' },
      { pack: 'x', title: 'X', kind: 'other', keyEnv: 'X_KEY' },
    ]),
    [
      {
        pack: 'ottawa',
        kind: 'key-missing',
        title: 'Ottawa',
        text: 'KEY NOT SET',
        hint: 'Add OTTAWA_CAMERA_CERTIFICATE to .env, then restart',
      },
      {
        pack: 'wsdot',
        kind: 'key-rejected',
        title: 'Washington State',
        text: 'KEY REJECTED',
        hint: 'Check WSDOT_API_KEY in .env, then restart',
      },
      {
        pack: 'camera-list',
        kind: 'list-unavailable',
        title: 'CAMERA LIST UNAVAILABLE',
        text: 'SAMPLE CAMERAS SHOWN',
        hint: '',
      },
    ],
  );
  assert.deepEqual(presentCctvPackNotes(undefined), []);
  assert.equal(presentCctvPanel({ packNotes: [note] }, true).notes.length, 1);
  assert.deepEqual(presentCctvPanel(null, false).notes, []);
});

test('another language words the note and keeps the variable', (t) => {
  t.after(() => setLocale('en'));
  setLocale('de');
  const [worded] = presentCctvPackNotes([note]);
  assert.equal(worded.text, 'SCHLÜSSEL NICHT GESETZT');
  assert.ok(worded.hint.includes('OTTAWA_CAMERA_CERTIFICATE'));
});

test('the panel names the missing key', async (t) => {
  const { controls, byId } = panel(t);
  controls._renderCctvState({
    enabled: true,
    count: 0,
    cameraIndex: [],
    packNotes: [note],
  });
  await nextTick();
  const items = byId('cctv-pack-notes').querySelectorAll('li');
  assert.equal(items.length, 1);
  assert.equal(items[0].dataset.noteKind, 'key-missing');
  const text = items[0].textContent;
  assert.ok(text.includes('Ottawa'));
  assert.ok(text.includes('KEY NOT SET'));
  assert.ok(
    text.includes('Add OTTAWA_CAMERA_CERTIFICATE to .env, then restart'),
  );
});

test('a refused key reads KEY REJECTED', async (t) => {
  const { controls, byId } = panel(t);
  controls._renderCctvState({
    enabled: true,
    count: 0,
    cameraIndex: [],
    packNotes: [rejected],
  });
  await nextTick();
  const items = byId('cctv-pack-notes').querySelectorAll('li');
  assert.equal(items.length, 1);
  assert.equal(items[0].dataset.noteKind, 'key-rejected');
  assert.ok(items[0].textContent.includes('KEY REJECTED'));
  assert.ok(items[0].textContent.includes('WSDOT_API_KEY'));
});

test('the notes stay while the layer is off and go when there are none', async (t) => {
  const { controls, byId } = panel(t);
  controls._renderCctvState({
    enabled: false,
    count: 0,
    cameraIndex: [],
    packNotes: [note],
  });
  await nextTick();
  assert.equal(byId('cctv-pack-notes').querySelectorAll('li').length, 1);
  controls._renderCctvState({ enabled: false, count: 0, cameraIndex: [] });
  await nextTick();
  assert.equal(byId('cctv-pack-notes'), null);
});

test('the stylesheet hides the notes of a collapsed panel', () => {
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  assert.ok(css.includes('#cctv-panel.collapsed .cctv-pack-notes'));
  assert.ok(css.includes(".cctv-pack-note[data-note-kind='key-rejected']"));
});
