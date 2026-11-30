// src/ui/cctvTheaterSurface.test.mjs — the panel's live canvas and the camera
// theater (SPEC 25.2): opening the theater over an open panel keeps the very
// surface that paints (no restart, no blink); over a folded panel it starts
// one, and closing it there stops it again. The canvas is drawn at the width
// it is shown at.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { CctvControls } from './cctvControls.js';
import { useCctvStore } from './stores/cctv.js';
import CctvPanel from './views/panels/CctvPanel.vue';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const CAMERA = {
  id: 'de-1',
  city: 'Wilmington',
  name: 'I-95',
  headingDeg: 0,
  fovDeg: 60,
  rangeM: 100,
  sourceLabel: 'DelDOT',
  feedType: 'hls',
  isVideo: true,
};

function setup(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPanel).use(pinia);
  app.mount(host);
  const byId = (id) => document.getElementById(id);
  const video = {
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
    currentTime: 1,
  };
  const controls = new CctvControls({
    elements: {
      _cctvPanel: byId('cctv-panel'),
      _cctvVideo: byId('cctv-video'),
      _cctvFrame: byId('cctv-frame'),
      _cctvFrameWrap: byId('cctv-frame-wrap'),
      _cctvSourceBadge: byId('cctv-source-badge'),
    },
    cctv: { getActiveVideoElement: () => video },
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
  const render = () =>
    controls._renderCctvState({
      enabled: true,
      count: 1,
      cameraIndex: [CAMERA],
      activeCameraId: 'de-1',
      activeCamera: CAMERA,
    });
  return { controls, byId, render };
}

test('opening the theater over an open panel keeps the painting surface', async (t) => {
  const { controls, byId, render } = setup(t);
  byId('cctv-panel').classList.remove('collapsed');
  render();
  await settle();
  const surface = controls._cctvVideoSurface;
  assert.ok(surface, 'the panel paints');
  byId('cctv-panel').setAttribute('data-cctv-theater', '');
  await settle();
  assert.equal(
    controls._cctvVideoSurface === surface,
    true,
    'the same surface',
  );
  byId('cctv-panel').removeAttribute('data-cctv-theater');
  await settle();
  assert.equal(controls._cctvVideoSurface === surface, true, 'still the same');
});

test('over a folded panel the theater starts the surface; closing stops it', async (t) => {
  const { controls, byId, render } = setup(t);
  byId('cctv-panel').classList.add('collapsed');
  render();
  await settle();
  assert.equal(controls._cctvVideoSurface ?? null, null, 'folded: no painting');
  byId('cctv-panel').setAttribute('data-cctv-theater', '');
  await settle();
  assert.ok(controls._cctvVideoSurface, 'the theater shows it: it paints');
  byId('cctv-panel').removeAttribute('data-cctv-theater');
  await settle();
  assert.equal(
    controls._cctvVideoSurface ?? null,
    null,
    'closed: folded again',
  );
});

test('the canvas is drawn at the width it is shown at, up to the source', async (t) => {
  // A 2D context that records nothing (happy-dom has none).
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = () => ({
    drawImage() {},
    clearRect() {},
  });
  t.after(() => {
    HTMLCanvasElement.prototype.getContext = getContext;
  });
  const { byId, render } = setup(t);
  const canvas = byId('cctv-video');
  let box = { width: 280, height: 158 };
  canvas.getBoundingClientRect = () => box;
  byId('cctv-panel').classList.remove('collapsed');
  render();
  await nextTick();
  // happy-dom runs animation frames on a timer.
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(canvas.width, 640, 'the panel: today’s 640');
  box = { width: 1400, height: 787.5 };
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(canvas.width, 1280, 'large: the source’s own width');
});
