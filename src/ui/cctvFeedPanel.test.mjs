// src/ui/cctvFeedPanel.test.mjs
// C8: the rendered camera panel says what the picture is: badge tone, the
// note line under the badge, the caption in an empty box, and no broken image.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { CctvControls } from './cctvControls.js';
import { useCctvStore } from './stores/cctv.js';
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

function images(t) {
  const prior = globalThis.Image;
  const requests = [];
  globalThis.Image = class {
    constructor() {
      requests.push(this);
    }
  };
  t.after(() => {
    globalThis.Image = prior;
  });
  return requests;
}

const camera = {
  id: 'a',
  city: 'Austin',
  name: 'Congress Ave',
  headingDeg: 91.6,
  fovDeg: 60,
  rangeM: 120.4,
  sourceLabel: 'Configured Source',
  calBadge: 'curated',
};

const state = {
  enabled: true,
  count: 1,
  cameraIndex: [camera],
  activeCameraId: 'a',
  activeCamera: {
    ...camera,
    frameUrl: 'a.jpg',
    sourceKind: 'snapshot',
    sourceStatus: 'ok',
  },
};

function withCamera(fields) {
  return { ...state, activeCamera: { ...state.activeCamera, ...fields } };
}

function caption(byId) {
  return byId('cctv-frame-wrap').querySelector('.cctv-frame-caption')
    .textContent;
}

test("a healthy still reads SNAPSHOT with its picture's age and rhythm, never LIVE", async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(
    withCamera({
      frameState: 'live',
      frameAt: Date.now() - 4000,
      pictureAt: Date.now() - 326_000,
      pictureAgeSource: 'last-modified',
      periodMs: 300_000,
    }),
  );
  requests[0].onload();
  await nextTick();
  const badge = byId('cctv-source-badge');
  assert.equal(badge.textContent, 'SNAPSHOT · 5 min ago');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  assert.equal(badge.dataset.frameState, 'ready');
  const note = byId('cctv-feed-note');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'NEW PICTURE EVERY 5 MIN');
  assert.equal(byId('cctv-frame-wrap').dataset.feedState, 'live');
});

test('an offline camera reads OFFLINE in red with a retry hint', async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(
    withCamera({
      frameState: 'offline',
      sourceKind: 'synthetic',
      sourceStatus: 'degraded',
      frameFailures: 1,
      frameRetryAt: Date.now() + 40_000,
    }),
  );
  requests[0].onload();
  await nextTick();
  const badge = byId('cctv-source-badge');
  assert.equal(badge.textContent, 'CAMERA · OFFLINE');
  assert.equal(badge.dataset.feedTone, 'bad');
  assert.match(byId('cctv-feed-note').textContent, /retrying in \d+s$/);
});

test('no answer shows text in the box, not an empty box', async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(state);
  requests[0].onerror();
  await nextTick();
  assert.equal(byId('cctv-frame-wrap').dataset.feedState, 'unavailable');
  assert.equal(caption(byId), 'FRAME · UNAVAILABLE · retry pending');
  const badge = byId('cctv-source-badge');
  assert.equal(badge.textContent, 'FRAME · UNAVAILABLE');
  assert.equal(badge.dataset.frameState, 'error');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  assert.equal(byId('cctv-frame').hasAttribute('src'), false);
});

test('a live video camera says CONNECTING until it plays', async (t) => {
  images(t);
  const { controls, byId } = panel(t);
  const badge = byId('cctv-source-badge');
  const wrap = byId('cctv-frame-wrap');
  const video = (liveState) => ({
    ...state,
    activeCamera: { ...camera, isVideo: true, liveState },
  });
  controls._renderCctvState(video('connecting'));
  await nextTick();
  assert.equal(badge.textContent, 'LIVE · CONNECTING');
  assert.equal(badge.dataset.feedTone, 'warn');
  assert.equal(caption(byId), 'CONNECTING');
  assert.equal(wrap.dataset.feedState, 'connecting');
  controls._renderCctvState(video('playing'));
  await nextTick();
  assert.equal(badge.textContent, 'LIVE VIDEO');
  assert.equal(badge.dataset.feedTone, 'live');
  assert.equal(caption(byId), 'ACQUIRING FRAME');
  assert.equal(byId('cctv-feed-note').textContent, '');
  controls._renderCctvState(video('stalled'));
  await nextTick();
  assert.equal(badge.textContent, 'LIVE · RECONNECTING');
  assert.equal(wrap.dataset.feedState, 'stalled');
  assert.equal(caption(byId), 'ACQUIRING FRAME');
  controls._renderCctvState(video('recovering'));
  await nextTick();
  assert.equal(wrap.dataset.feedState, 'reconnecting');
  assert.equal(caption(byId), 'RECONNECTING');
});

test('after a fallback to stills the badge never keeps LIVE VIDEO over the still', async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  const badge = byId('cctv-source-badge');
  const stream = { sourceKind: 'live', sourceStatus: 'ok', feedType: 'hls' };
  controls._renderCctvState(
    withCamera({
      ...stream,
      isVideo: true,
      liveState: 'playing',
      liveBehindMs: 14_000,
    }),
  );
  await nextTick();
  assert.equal(badge.textContent, 'LIVE VIDEO');
  assert.equal(byId('cctv-feed-note').textContent, 'shown 14 s behind');
  const fellBack = {
    ...stream,
    isVideo: false,
    liveState: 'retrying',
    liveRetryAt: Date.now() + 5000,
    frameUrl: 'v.jpg',
  };
  controls._renderCctvState(withCamera(fellBack));
  await nextTick();
  assert.equal(badge.textContent, 'FRAME · LOADING');
  requests[0].onload();
  await nextTick();
  // The still is shown, its health row has not come yet.
  assert.equal(byId('cctv-frame').getAttribute('src'), 'v.jpg');
  assert.equal(badge.textContent, 'FRAME · LOADING');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  assert.match(
    byId('cctv-feed-note').textContent,
    /^LIVE VIDEO UNAVAILABLE · retrying in \ds$/,
  );
  controls._renderCctvState(
    withCamera({
      ...fellBack,
      frameKind: 'snapshot',
      frameState: 'live',
      frameAt: Date.now() - 2000,
      pictureAt: Date.now() - 40_000,
      pictureAgeSource: 'last-modified',
    }),
  );
  await nextTick();
  assert.equal(badge.textContent, 'SNAPSHOT · 40 s ago');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
});

test('a server without state leaves the badge as it was', async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(state);
  requests[0].onload();
  await nextTick();
  const badge = byId('cctv-source-badge');
  assert.equal(badge.textContent, 'SNAPSHOT · OK');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  const note = byId('cctv-feed-note');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, '');
});

test('the note line keeps its place while a camera is shown and goes with the layer', async (t) => {
  images(t);
  {
    const { byId } = panel(t);
    await nextTick();
    assert.equal(byId('cctv-feed-note').hidden, true);
  }
  const { controls, byId } = panel(t);
  controls._renderCctvState(state);
  await nextTick();
  assert.equal(byId('cctv-feed-note').hidden, false);
  assert.equal(byId('cctv-feed-note').textContent, '');
  controls._renderCctvState({ ...state, enabled: false });
  await nextTick();
  assert.equal(byId('cctv-feed-note').hidden, true);
});

test('a picture that breaks in the page is taken out and the box says so', async (t) => {
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(state);
  requests[0].onload();
  await nextTick();
  const frame = byId('cctv-frame');
  const wrap = byId('cctv-frame-wrap');
  assert.equal(frame.getAttribute('src'), 'a.jpg');
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(frame.classList.contains('active'), false);
  assert.equal(frame.hasAttribute('src'), false);
  assert.equal(wrap.classList.contains('has-frame'), false);
  assert.equal(wrap.dataset.feedState, 'unavailable');
  assert.equal(caption(byId), 'FRAME · UNAVAILABLE');
  controls._renderCctvState(withCamera({ frameUrl: 'a2.jpg' }));
  requests[1].onload();
  await nextTick();
  assert.equal(frame.getAttribute('src'), 'a2.jpg');
  assert.equal(frame.classList.contains('active'), true);
});

test('a picture that broke in the page comes back when the same URL settles again', async (t) => {
  // A browser never settles two network pictures in one millisecond; a fast
  // test run can, so the clock moves on between the settles here.
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => (now += 1));
  const requests = images(t);
  const { controls, byId } = panel(t);
  const b = { ...camera, id: 'b', name: 'Lamar Blvd' };
  const two = { ...state, count: 2, cameraIndex: [camera, b] };
  controls._renderCctvState(two);
  requests[0].onload();
  await nextTick();
  const frame = byId('cctv-frame');
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(frame.hasAttribute('src'), false);
  controls._renderCctvState({
    ...two,
    activeCameraId: 'b',
    activeCamera: { ...two.activeCamera, ...b, frameUrl: 'b.jpg' },
  });
  requests.at(-1).onload();
  await nextTick();
  controls._renderCctvState(two);
  requests.at(-1).onload();
  await nextTick();
  assert.equal(frame.getAttribute('src'), 'a.jpg');
  assert.equal(frame.classList.contains('active'), true);
  assert.equal(byId('cctv-frame-wrap').classList.contains('has-frame'), true);
  assert.notEqual(caption(byId), 'FRAME · UNAVAILABLE');
});

test('the ticker runs only while a camera is shown', async (t) => {
  images(t);
  const { controls } = panel(t);
  controls._renderCctvState(state);
  assert.ok(controls._cctvFeedTicker);
  controls._renderCctvState(null);
  assert.equal(controls._cctvFeedTicker, null);
  controls._renderCctvState(state);
  assert.ok(controls._cctvFeedTicker);
  controls.destroy();
  assert.equal(controls._cctvFeedTicker, null);
});

test('the age moves without a new notification', async (t) => {
  const NOW = 1_800_000_000_000;
  const clock = { now: NOW };
  t.mock.method(Date, 'now', () => clock.now);
  const requests = images(t);
  const { controls, byId } = panel(t);
  controls._renderCctvState(
    withCamera({
      frameState: 'live',
      frameAt: NOW - 1000,
      pictureAt: NOW - 4000,
      pictureAgeSource: 'hash',
    }),
  );
  requests[0].onload();
  await nextTick();
  const badge = byId('cctv-source-badge');
  assert.equal(badge.textContent, 'SNAPSHOT · 4 s ago');
  clock.now = NOW + 3000;
  controls._syncCctvSourceBadge(controls._cctvState.activeCamera, true);
  await nextTick();
  assert.equal(badge.textContent, 'SNAPSHOT · 7 s ago');
});

test('the stylesheet has the tones after the frame states, hides the note of a collapsed panel, and has no caption for a short stall', () => {
  const css = readFileSync(
    new URL('./styles/cctv.css', import.meta.url),
    'utf8',
  );
  const errorAt = css.indexOf("[data-frame-state='error']");
  assert.ok(errorAt > 0);
  for (const tone of ['live', 'warn', 'bad']) {
    assert.ok(css.indexOf(`[data-feed-tone='${tone}']`) > errorAt, tone);
  }
  assert.ok(css.includes('.cctv-feed-note'));
  assert.ok(css.includes('#cctv-panel.collapsed .cctv-feed-note'));
  assert.ok(css.includes("[data-feed-state='reconnecting']"));
  assert.ok(!css.includes(".cctv-frame-wrap[data-feed-state='stalled']"));
});
