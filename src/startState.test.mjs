import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addressHashOpensAtStart,
  isPageReload,
  OWNER_START,
  OWNER_START_ON,
  PREVIOUS_START,
  START_STATE,
  startPanelLayout,
  startStyleFor,
} from './startState.js';
import { applyStartView, START_VIEW } from './camera.js';
import { STYLE_URL_NAMES } from './view/index.js';
import { PanelPositionControls } from './ui/panelPositionControls.js';
import { bindFakeCesiumCamera } from './testSupport/fakeCameraPort.mjs';

const toDeg = (rad) => (rad * 180) / Math.PI;

test("the owner's start of 2026-11-30 is the one in force", () => {
  assert.equal(OWNER_START_ON, true);
  assert.equal(START_STATE, OWNER_START);
});

test('1. the app starts over north-east Africa, the whole planet in view', () => {
  assert.deepEqual(
    { ...START_VIEW },
    { lon: 30.48, lat: 19.85, height: 22995430 },
  );
  const views = [];
  applyStartView(
    bindFakeCesiumCamera({
      isDestroyed: () => false,
      camera: {
        setView: (view) => views.push(view),
        flyTo: () => assert.fail('no flight'),
      },
    }),
  );
  assert.equal(views.length, 1);
  assert.equal(views[0].orientation.heading, 0);
  assert.ok(
    Math.abs(toDeg(views[0].orientation.pitch) + 90) < 1e-9,
    'straight down',
  );
});

test('2. the start style is CRT', () => {
  assert.equal(START_STATE.style, 'retro');
  assert.equal(STYLE_URL_NAMES[START_STATE.style], 'crt');
});

test('2. a start applies CRT unless a share link names a style', () => {
  assert.equal(startStyleFor(null, 'normal'), 'retro');
  assert.equal(
    startStyleFor({ lat: 1, lon: 2 }, 'normal'),
    'retro',
    'a link without a style',
  );
  assert.equal(
    startStyleFor({ style: 'surveillance' }, 'normal'),
    null,
    "the link's style wins",
  );
  assert.equal(startStyleFor(null, 'retro'), null, 'already on');
  assert.equal(
    startStyleFor(null, 'normal', PREVIOUS_START),
    null,
    'the switch off: Normal',
  );
});

/** A localStorage stand-in and a document of panels, all collapsed in markup. */
function panelPage(t, stored) {
  const saved = {
    localStorage: globalThis.localStorage,
    document: globalThis.document,
  };
  const storage = { ...stored };
  globalThis.localStorage = {
    getItem: (key) => (key in storage ? storage[key] : null),
    setItem: (key, value) => (storage[key] = String(value)),
  };
  const panels = new Map();
  for (const id of [
    'data-panel',
    'utilities-panel',
    'cctv-panel',
    'pp-toggles',
    'weather-panel',
  ])
    panels.set(id, { id, collapsed: true, dataset: {} });
  globalThis.document = { getElementById: (id) => panels.get(id) || null };
  t.after(() => Object.assign(globalThis, saved));
  const controls = new PanelPositionControls({
    presentPanel: (panel, { collapsed }) => (panel.collapsed = collapsed),
    shownPanel: (panel) => ({ collapsed: panel.collapsed }),
    showToast() {},
  });
  return { panels, controls };
}

test('3. UTILITIES and CCTV open at every start, whatever the last session stored', (t) => {
  const { panels, controls } = panelPage(t, {
    'godsEyeView.v6.panelCollapsed.data-panel': '0',
    'godsEyeView.v6.panelCollapsed.utilities-panel': '1',
    'godsEyeView.v6.panelCollapsed.cctv-panel': '1',
    'godsEyeView.v6.panelCollapsed.pp-toggles': '0',
  });
  for (const id of panels.keys())
    controls._restorePanelCollapsedState(id, { allowStored: true });
  const open = [...panels.values()]
    .filter((p) => !p.collapsed)
    .map((p) => p.id);
  assert.deepEqual(open, ['utilities-panel', 'cctv-panel']);
  assert.equal(
    panels.get('utilities-panel').dataset.collapsedPreference,
    'start',
  );
  // A panel the start leaves closed still opens itself on first appearance,
  // as on a first visit.
  assert.equal(
    panels.get('weather-panel').dataset.collapsedPreference,
    'default',
  );
});

test('3. the switch off brings back the stored panels', (t) => {
  const { panels, controls } = panelPage(t, {
    'godsEyeView.v6.panelCollapsed.data-panel': '0',
  });
  for (const id of panels.keys())
    controls._restorePanelCollapsedState(id, {
      startLayout: startPanelLayout(id, PREVIOUS_START),
    });
  const open = [...panels.values()]
    .filter((p) => !p.collapsed)
    .map((p) => p.id);
  assert.deepEqual(open, ['data-panel']);
  assert.deepEqual(startPanelLayout('cctv-panel'), { open: true });
  assert.deepEqual(startPanelLayout('data-panel'), { open: false });
});

test('4. a link carrying a view opens it; a reload of the app’s own address does not', () => {
  assert.equal(
    addressHashOpensAtStart({ reload: false }),
    true,
    'a share link opened',
  );
  assert.equal(
    addressHashOpensAtStart({ reload: true }),
    false,
    'a reload: the start wins',
  );
  assert.equal(
    addressHashOpensAtStart({ reload: true, state: PREVIOUS_START }),
    true,
    'the switch off: a reload follows the address as before',
  );
  const perf = (type) => ({ getEntriesByType: () => [{ type }] });
  assert.equal(isPageReload(perf('reload')), true);
  assert.equal(isPageReload(perf('navigate')), false);
  assert.equal(isPageReload({}), false);
  assert.equal(isPageReload(undefined), false);
});

test('the switch off brings back the previous start', () => {
  assert.deepEqual(
    { ...PREVIOUS_START.view },
    { lon: -82.5, lat: 35, height: 23000000 },
  );
  assert.equal(PREVIOUS_START.style, 'normal');
});
