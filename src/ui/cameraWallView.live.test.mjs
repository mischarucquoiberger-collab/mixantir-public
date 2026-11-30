// src/ui/cameraWallView.live.test.mjs — the live wall as the sheet renders
// it (SPEC 22.5): LIVE CAMERAS and "Real video, playing now", each tile
// shows its own media element (no canvas copy), the badge words, the live
// tone only while it plays, cells by slot, NO LIVE CAMERA ON AIR.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCameraWallStore } from './stores/cameraWall.js';
import { useCctvTheaterStore } from './stores/cctvTheater.js';
import CameraWall from './views/panels/CameraWall.vue';

function mount(t, controls = { open() {}, close() {}, pick() {} }) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const store = useCameraWallStore(pinia);
  const app = createApp(CameraWall).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  store.connect(controls);
  store.theater = useCctvTheaterStore(pinia);
  return store;
}

const tile = (slot, extra) => ({
  slot,
  id: `c${slot}`,
  name: `Cam ${slot}`,
  city: '',
  operator: 'Op',
  feedType: 'hls',
  daylight: true,
  sunUp: true,
  state: 'connecting',
  element: null,
  behindMs: null,
  ...extra,
});

test('live mode: titles, media mounted as is, badge words, tones, cells', async (t) => {
  const store = mount(t);
  const video = document.createElement('video');
  const image = document.createElement('img');
  store.publish({
    open: true,
    phase: 'ready',
    count: 10,
    mode: 'live',
    columns: 2,
    rows: 2,
    tiles: [
      tile(0, { state: 'playing', element: video, behindMs: 19_600 }),
      tile(1, { state: 'connecting' }),
      tile(3, { state: 'stalled', element: image, feedType: 'mjpeg' }),
    ],
  });
  await nextTick();
  assert.equal(
    document.getElementById('camera-wall-title').textContent,
    'LIVE CAMERAS',
  );
  assert.equal(
    document.getElementById('camera-wall-subtitle').textContent,
    'Real video, playing now',
  );
  const tiles = [...document.querySelectorAll('.camera-wall-tile--live')];
  assert.equal(tiles.length, 3);
  assert.equal(
    tiles[0].querySelector('.camera-wall-tile__media-box').firstElementChild,
    video,
  );
  assert.equal(document.querySelectorAll('#camera-wall canvas').length, 0);
  assert.deepEqual(
    tiles.map((el) =>
      el.querySelector('.camera-wall-tile__state').textContent.trim(),
    ),
    ['LIVE VIDEO', 'CONNECTING', 'RECONNECTING'],
  );
  // SPEC 22.8: the delay is its own chip, only while the tile plays.
  assert.deepEqual(
    tiles.map(
      (el) =>
        el.querySelector('.camera-wall-tile__behind')?.textContent.trim() ??
        null,
    ),
    ['20 s behind', null, null],
  );
  assert.deepEqual(
    tiles.map((el) => el.dataset.tone),
    ['live', 'warn', 'warn'],
  );
  // The tile's cell holds its place (the tile and its bigger view's button).
  const cell = tiles[2].closest('.camera-wall-cell');
  assert.equal(cell.style.gridRow, '2');
  assert.equal(cell.style.gridColumn, '2');
  assert.equal(cell.parentElement.classList.contains('camera-wall__grid'), true);
  // A renewal hands over another element: it replaces the shown one.
  const next = document.createElement('img');
  store.publish({
    open: true,
    phase: 'ready',
    count: 10,
    mode: 'live',
    columns: 2,
    rows: 2,
    tiles: [tile(0, { state: 'playing', element: next })],
  });
  await nextTick();
  const box = document.querySelector('.camera-wall-tile__media-box');
  assert.equal(box.firstElementChild, next);
  assert.equal(box.children.length, 1);
  assert.equal(
    document.querySelector('.camera-wall-tile__state').textContent.trim(),
    'LIVE VIDEO',
  );
});

test('live mode without a tile says NO LIVE CAMERA ON AIR', async (t) => {
  const store = mount(t);
  store.publish({
    open: true,
    phase: 'empty',
    count: null,
    mode: 'live',
    columns: null,
    rows: null,
    tiles: [],
  });
  await nextTick();
  assert.equal(
    document.querySelector('.camera-wall__notice').textContent,
    'NO LIVE CAMERA ON AIR',
  );
  store.publish({
    open: true,
    phase: 'ready',
    count: 3,
    mode: 'live',
    columns: 2,
    rows: 1,
    tiles: [],
  });
  await nextTick();
  assert.equal(
    document.querySelector('.camera-wall__notice').textContent,
    'NO LIVE CAMERA ON AIR',
  );
});

test('a live wall that loads says LOADING and CHECKING WHICH CAMERAS ARE ON AIR (SPEC 22.8)', async (t) => {
  const store = mount(t);
  store.publish({
    open: true,
    phase: 'loading',
    count: null,
    mode: 'live',
    columns: null,
    rows: null,
    checking: true,
    tiles: [],
  });
  await nextTick();
  const notice = document.querySelector('.camera-wall__notice');
  assert.equal(notice.firstChild.textContent, 'LOADING');
  assert.equal(
    notice.querySelector('.camera-wall__notice-line').textContent,
    'CHECKING WHICH CAMERAS ARE ON AIR',
  );
  assert.doesNotMatch(notice.textContent, /NO LIVE CAMERA/);
  // A playing tile with no known delay shows no chip.
  store.publish({
    open: true,
    phase: 'ready',
    count: 3,
    mode: 'live',
    columns: 1,
    rows: 1,
    checking: false,
    tiles: [
      tile(0, { state: 'playing', element: document.createElement('video') }),
    ],
  });
  await nextTick();
  assert.equal(document.querySelector('.camera-wall-tile__behind'), null);
  assert.equal(document.querySelector('.camera-wall__notice-line'), null);
});

// SPEC 25.2: every tile carries the bigger view's own button (a tile is a
// button, so it stands beside it in the tile's cell): it picks the camera as
// a click on the tile does, and asks the camera theater to open on it.
test('every tile has a bigger view: it picks the camera and asks the theater', async (t) => {
  const calls = [];
  const store = mount(t, {
    open() {},
    close: () => calls.push('close'),
    pick: (id) => calls.push(`pick ${id}`),
  });
  store.publish({
    open: true,
    phase: 'ready',
    count: 10,
    mode: 'live',
    columns: 2,
    rows: 1,
    tiles: [
      tile(0, { state: 'playing', element: document.createElement('video') }),
      tile(1, { state: 'connecting' }),
    ],
  });
  await nextTick();
  const buttons = [...document.querySelectorAll('.camera-wall-tile__enlarge')];
  assert.equal(buttons.length, 2);
  for (const button of buttons) {
    assert.equal(button.tagName, 'BUTTON');
    assert.equal(button.closest('.camera-wall-tile'), null, 'not inside the tile');
    assert.equal(button.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(button.querySelector('.ui-icon').textContent, 'open_in_full');
  }
  assert.equal(
    buttons[1].getAttribute('aria-label'),
    'Show a bigger view of Cam 1',
  );
  assert.equal(store.theater.request, null);
  buttons[1].click();
  assert.deepEqual(calls, ['pick c1'], 'the same pick as a click on the tile');
  assert.equal(store.theater.request.cameraId, 'c1');
  assert.equal(store.theater.request.returnFocus, 'camera-wall-open');
  // The still wall's tiles carry it too.
  store.publish({
    open: true,
    phase: 'ready',
    count: 10,
    tiles: [{ ...tile(0), state: 'live', frame: null, stamp: 0 }],
  });
  await nextTick();
  document.querySelector('.camera-wall-tile__enlarge').click();
  assert.deepEqual(calls, ['pick c1', 'pick c0']);
  assert.equal(store.theater.request.cameraId, 'c0');
});
