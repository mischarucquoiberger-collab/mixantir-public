// SPEC 22.4 / 22.6 (lane P): the panel's LIVE ONLY button, its meta line while
// the live list loads, and the NO LIVE CAMERA ON AIR note.
import test from 'node:test';
import assert from 'node:assert/strict';
import { presentCctvPanel, presentCctvPackNotes } from './cctvPresentation.js';

test('LIVE ONLY reads ON by default and OFF when the layer says so', () => {
  const on = presentCctvPanel({ count: 2 }, true);
  assert.deepEqual(on.liveOnly, {
    active: true,
    text: 'LIVE ONLY ON',
    title: 'Show only cameras whose live video is on air now',
  });
  const off = presentCctvPanel({ count: 2, liveOnly: false }, true);
  assert.equal(off.liveOnly.active, false);
  assert.equal(off.liveOnly.text, 'LIVE ONLY OFF');
});

test('while the live list loads the meta line says the server is checking', () => {
  assert.equal(
    presentCctvPanel({ count: 0, liveOnly: true, catalogLoading: true }, true)
      .meta,
    'CHECKING WHICH CAMERAS ARE ON AIR',
  );
  assert.notEqual(
    presentCctvPanel({ count: 0, liveOnly: false, catalogLoading: true }, true)
      .meta,
    'CHECKING WHICH CAMERAS ARE ON AIR',
  );
});

test('an empty live list shows NO LIVE CAMERA ON AIR and how to see snapshots', () => {
  const [note] = presentCctvPackNotes([
    { pack: 'camera-list', kind: 'no-live', title: '', keyEnv: '' },
  ]);
  assert.equal(note.title, 'NO LIVE CAMERA ON AIR');
  const view = presentCctvPanel(
    { count: 0, liveOnly: true, packNotes: [{ kind: 'no-live' }] },
    true,
  );
  assert.equal(view.meta, 'NO LIVE CAMERA ON AIR');
  assert.equal(
    note.text,
    'No camera is sending live video right now. Switch LIVE ONLY off to see snapshot cameras.',
  );
});

// Bug pass 2 (SPEC 22.14): an empty list the server has not finished
// checking (live.ready false) says CHECKING, not NO LIVE CAMERA ON AIR.
test('an empty live list not yet checked says CHECKING; checked, NO LIVE CAMERA ON AIR; unreadable, neither', () => {
  const CHECKING = 'CHECKING WHICH CAMERAS ARE ON AIR';
  const notReady = { ready: false, complete: false, on: 0, total: 40 };
  assert.equal(
    presentCctvPanel(
      { count: 0, liveOnly: true, packNotes: [], live: notReady },
      true,
    ).meta,
    CHECKING,
  );
  // Ready and empty: the server's word.
  assert.equal(
    presentCctvPanel(
      {
        count: 0,
        liveOnly: true,
        packNotes: [{ kind: 'no-live' }],
        live: { ...notReady, ready: true },
      },
      true,
    ).meta,
    'NO LIVE CAMERA ON AIR',
  );
  // Cameras arrived while still not ready: they are counted.
  assert.equal(
    presentCctvPanel(
      { count: 2, liveOnly: true, packNotes: [], live: notReady },
      true,
    ).meta,
    '2 cameras loaded · click a camera to activate',
  );
  // A list that could not be read has no live summary: its own note.
  const failed = presentCctvPanel(
    {
      count: 0,
      liveOnly: true,
      packNotes: [{ kind: 'list-unavailable', live: true }],
      live: null,
    },
    true,
  );
  assert.notEqual(failed.meta, CHECKING);
  assert.notEqual(failed.meta, 'NO LIVE CAMERA ON AIR');
  assert.deepEqual(
    failed.notes.map((n) => n.title),
    ['CAMERA LIST UNAVAILABLE'],
  );
  // With the layer off it reads as any list does while off.
  assert.equal(
    presentCctvPanel(
      { count: 0, liveOnly: true, packNotes: [], live: notReady },
      false,
    ).meta,
    'Enable CCTV to load camera intersections',
  );
});

test('an unreadable live list does not claim sample cameras', () => {
  const [live] = presentCctvPackNotes([
    { pack: 'camera-list', kind: 'list-unavailable', live: true },
  ]);
  assert.equal(live.text, '');
  const [plain] = presentCctvPackNotes([
    { pack: 'camera-list', kind: 'list-unavailable' },
  ]);
  assert.equal(plain.text, 'SAMPLE CAMERAS SHOWN');
});

test('SPEC 22.9: LIVE ONLY has a row of its own under CCTV ON / NEAREST, as wide as the row; PROJECTION and CAL as on 2026-11-29', async (t) => {
  await import('../testSupport/registerDom.mjs');
  const { readFileSync } = await import('node:fs');
  const { createPinia } = await import('pinia');
  const { createApp } = await import('vue');
  const { default: CctvPanel } = await import('./views/panels/CctvPanel.vue');
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(CctvPanel).use(createPinia());
  app.mount(host);
  t.after(() => app.unmount());
  const rowOf = (id) => document.getElementById(id).closest('.cctv-controls');
  const ids = (row) => [...row.children].map((el) => el.id);
  const live = rowOf('cctv-live-only-btn');
  assert.deepEqual(ids(live), ['cctv-live-only-btn']);
  assert.equal(live.classList.contains('cctv-live-only-row'), true);
  assert.equal(
    live.previousElementSibling,
    rowOf('cctv-enable-btn'),
    'directly under the CCTV ON / NEAREST row',
  );
  assert.deepEqual(ids(rowOf('cctv-projection-btn')), [
    'cctv-projection-btn',
    'cctv-quality-chip',
  ]);
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /\.cctv-live-only-row #cctv-live-only-btn \{\s*flex: 1 1 100%;/,
  );
});

/** A panel store that keeps what is published and accepts the rest. */
const recordingStore = (published) =>
  new Proxy(
    { publish: (view) => published.push(view) },
    { get: (target, name) => (name in target ? target[name] : () => {}) },
  );

// 2026-11-30: the layer reads on before the data manager marks it on (after
// its enable and first update). With an empty live list no later notification
// came, so the panel kept LIVE ONLY disabled and a press was lost.
test('the panel catches up when the manager marks the layer on after its last notification', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { CctvControls } = await import('./cctvControls.js');
  const { CCTV_ENABLE_CATCH_UP_MS } = await import('./cctvPresentation.js');
  let managerOn = false;
  const published = [];
  const controls = new CctvControls({
    elements: {},
    cctv: {},
    actions: { isEnabled: () => managerOn, setPanelCollapsed() {} },
    store: recordingStore(published),
  });
  t.after(() => controls.destroy());
  const state = {
    enabled: true,
    count: 0,
    liveOnly: true,
    packNotes: [{ kind: 'no-live' }],
  };
  controls._renderCctvState(state);
  assert.equal(
    published.at(-1).toggleDisabled,
    true,
    'the manager is not on yet',
  );
  managerOn = true;
  t.mock.timers.tick(CCTV_ENABLE_CATCH_UP_MS);
  assert.equal(
    published.at(-1).toggleDisabled,
    false,
    'LIVE ONLY can be pressed',
  );
  assert.equal(published.at(-1).meta, 'NO LIVE CAMERA ON AIR');
  const count = published.length;
  t.mock.timers.tick(CCTV_ENABLE_CATCH_UP_MS * 5);
  assert.equal(published.length, count, 'no more looks once both agree');
});

test('a layer that reads off arms no catch-up, and destroy clears one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { CctvControls } = await import('./cctvControls.js');
  const { CCTV_ENABLE_CATCH_UP_MS } = await import('./cctvPresentation.js');
  const published = [];
  const controls = new CctvControls({
    elements: {},
    cctv: {},
    actions: { isEnabled: () => false, setPanelCollapsed() {} },
    store: recordingStore(published),
  });
  controls._renderCctvState({ enabled: false, count: 0 });
  t.mock.timers.tick(CCTV_ENABLE_CATCH_UP_MS * 3);
  assert.equal(published.length, 1);
  controls._renderCctvState({ enabled: true, count: 0 });
  assert.ok(controls._cctvEnableCatchUpTimer);
  controls.destroy();
  assert.equal(controls._cctvEnableCatchUpTimer, null);
  t.mock.timers.tick(CCTV_ENABLE_CATCH_UP_MS * 3);
  assert.equal(published.length, 2);
});

test('with the layer off an empty live list reads as any list does while off', () => {
  const off = presentCctvPanel(
    { count: 0, liveOnly: true, packNotes: [{ kind: 'no-live' }] },
    false,
  );
  assert.equal(off.meta, 'Enable CCTV to load camera intersections');
  assert.equal(
    off.meta,
    presentCctvPanel({ count: 0, liveOnly: false, packNotes: [] }, false).meta,
  );
});
