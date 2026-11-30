// src/ui/cctvBrokenBadge.test.mjs
// A picture that fails inside the page (the panel's own <img> fires `error`)
// turns the badge to the unavailable words and tone, the same ones a first
// picture with no answer gets, until the next picture succeeds. The badge no
// longer says SNAPSHOT · LIVE in green beside a box that says
// FRAME · UNAVAILABLE.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { setLocale, t as translate } from '../i18n/index.js';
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

/**
 * A healthy still: its picture is two minutes old (contract C3). The age is
 * fixed when the file loads, so the label holds for the whole run.
 */
const LIVE_STILL = Object.freeze({
  frameState: 'live',
  pictureAt: Date.now() - 120_000,
  pictureAgeSource: 'last-modified',
});
const STILL_LABEL = 'SNAPSHOT · 2 min ago';

function withCamera(fields) {
  return { ...state, activeCamera: { ...state.activeCamera, ...fields } };
}

function caption(byId) {
  return byId('cctv-frame-wrap').querySelector('.cctv-frame-caption')
    .textContent;
}

/** The badge reads like a first picture that got no answer. */
function assertUnavailable(badge, words = 'FRAME · UNAVAILABLE') {
  assert.equal(badge.textContent, words);
  assert.equal(badge.dataset.frameState, 'error');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
}

/** A healthy still on screen: SNAPSHOT with its picture's age, never green. */
async function liveStill(t) {
  const requests = images(t);
  const parts = panel(t);
  parts.controls._renderCctvState(
    withCamera({ ...LIVE_STILL, frameAt: Date.now() - 1000 }),
  );
  requests[0].onload();
  await nextTick();
  const badge = parts.byId('cctv-source-badge');
  assert.equal(badge.textContent, STILL_LABEL);
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  return { ...parts, requests, badge, frame: parts.byId('cctv-frame') };
}

test('a picture that breaks in the page turns the badge to FRAME · UNAVAILABLE', async (t) => {
  const { byId, badge, frame } = await liveStill(t);
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(caption(byId), 'FRAME · UNAVAILABLE');
  assertUnavailable(badge);
  // The badge stays a polite live region.
  assert.equal(badge.getAttribute('role'), 'status');
  assert.equal(badge.getAttribute('aria-live'), 'polite');
});

test('it stays unavailable through notifications, ticks and a failed refresh', async (t) => {
  const { controls, requests, badge, frame } = await liveStill(t);
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  // The layer's next notification, same picture.
  controls._renderCctvState(
    withCamera({ ...LIVE_STILL, frameAt: Date.now() - 500 }),
  );
  await nextTick();
  assertUnavailable(badge);
  // The once-a-second ticker.
  controls._syncCctvSourceBadge(controls._cctvState.activeCamera, true);
  await nextTick();
  assertUnavailable(badge);
  // A refresh that is still on its way, then fails.
  controls._renderCctvState(withCamera({ ...LIVE_STILL, frameUrl: 'a2.jpg' }));
  await nextTick();
  assertUnavailable(badge);
  requests.at(-1).onerror();
  await nextTick();
  assertUnavailable(badge);
});

test('the next picture that succeeds brings the server state back', async (t) => {
  const { controls, requests, byId, badge, frame } = await liveStill(t);
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  assertUnavailable(badge);
  controls._renderCctvState(withCamera({ ...LIVE_STILL, frameUrl: 'a2.jpg' }));
  requests.at(-1).onload();
  await nextTick();
  assert.equal(frame.getAttribute('src'), 'a2.jpg');
  assert.equal(badge.textContent, STILL_LABEL);
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  assert.equal(badge.dataset.frameState, 'ready');
  assert.notEqual(caption(byId), 'FRAME · UNAVAILABLE');
});

test('the same URL settling again also brings it back', async (t) => {
  const { controls, requests, badge, frame } = await liveStill(t);
  const b = { ...camera, id: 'b', name: 'Lamar Blvd' };
  const two = (fields) => ({
    ...withCamera({ ...LIVE_STILL, ...fields }),
    count: 2,
    cameraIndex: [camera, b],
  });
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  assertUnavailable(badge);
  // Another camera has its own state: it is loading, not unavailable.
  controls._renderCctvState({
    ...two({ ...b, frameUrl: 'b.jpg' }),
    activeCameraId: 'b',
  });
  await nextTick();
  assert.equal(badge.textContent, 'FRAME · LOADING');
  assert.equal(badge.dataset.frameState, 'loading');
  requests.at(-1).onload();
  await nextTick();
  controls._renderCctvState(two({}));
  requests.at(-1).onload();
  await nextTick();
  assert.equal(frame.getAttribute('src'), 'a.jpg');
  assert.equal(badge.textContent, STILL_LABEL);
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
});

test('an amber or red badge also gives way to FRAME · UNAVAILABLE', async (t) => {
  for (const [fields, words] of [
    [{ frameState: 'stale', frameAt: Date.now() - 60_000 }, 'SNAPSHOT · STALE'],
    [{ frameState: 'offline', frameFailures: 1 }, 'CAMERA · OFFLINE'],
    [{}, 'SNAPSHOT · OK'],
  ]) {
    const requests = images(t);
    const { controls, byId } = panel(t);
    controls._renderCctvState(withCamera(fields));
    requests[0].onload();
    await nextTick();
    const badge = byId('cctv-source-badge');
    assert.equal(badge.textContent, words);
    byId('cctv-frame').dispatchEvent(new Event('error'));
    await nextTick();
    assertUnavailable(badge);
  }
});

test('another language uses the translated words', async (t) => {
  t.after(() => setLocale('en'));
  const { badge, frame } = await liveStill(t);
  setLocale('ru');
  frame.dispatchEvent(new Event('error'));
  await nextTick();
  const words = translate('FRAME · UNAVAILABLE');
  assert.notEqual(words, 'FRAME · UNAVAILABLE');
  assertUnavailable(badge, words);
});
