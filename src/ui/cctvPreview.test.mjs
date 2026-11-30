// src/ui/cctvPreview.test.mjs
// C8: the camera's entity card never shows a broken image and never says
// "acquiring" for ever; its badge carries the panel's tone and frame state.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCctvStore } from './stores/cctv.js';
import CctvPreview from './views/panels/CctvPreview.vue';

function mount(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CctvPreview, { cameraId: 'a' }).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCctvStore(pinia);
  const frameBox = () => host.querySelector('.cctv-preview__frame');
  return { host, store, frameBox };
}

test('a picture that fails gives way to text', async (t) => {
  const { store, frameBox } = mount(t);
  store.setFrame({
    cameraId: 'a',
    src: '/api/cctv/frame/a?label=Cam',
    currentSrc: '/api/cctv/frame/a?label=Cam',
    loading: false,
    error: false,
    hasFrame: true,
  });
  await nextTick();
  const images = frameBox().querySelectorAll('img');
  assert.equal(images.length, 1);
  images[0].dispatchEvent(new Event('error'));
  await nextTick();
  // Booleans only: a failing assert would try to print a whole DOM node.
  assert.equal(frameBox().querySelector('img') === null, true);
  assert.equal(frameBox().classList.contains('is-empty'), true);
  assert.equal(
    frameBox().querySelector('span').textContent,
    'Acquiring frame…',
  );
});

test('a picture that failed comes back when the same URL settles again', async (t) => {
  const { store, frameBox } = mount(t);
  const frame = {
    cameraId: 'a',
    src: '/api/cctv/frame/a?label=Cam',
    currentSrc: '/api/cctv/frame/a?label=Cam',
    loading: false,
    error: false,
    hasFrame: true,
    loadedAt: 1000,
  };
  store.setFrame(frame);
  await nextTick();
  frameBox().querySelector('img').dispatchEvent(new Event('error'));
  await nextTick();
  // Booleans only: a failing assert would try to print a whole DOM node.
  assert.equal(frameBox().querySelector('img') === null, true);
  store.setFrame({ ...frame, loadedAt: 2000 });
  await nextTick();
  assert.equal(frameBox().querySelector('img') === null, false);
  assert.equal(frameBox().classList.contains('is-empty'), false);
});

test('the popup keeps the camera name when its first picture fails', async (t) => {
  const { store, frameBox } = mount(t);
  store.setFrame({
    cameraId: 'a',
    src: '/api/cctv/frame/a?label=Main%20St',
    currentSrc: '/api/cctv/frame/a?label=Main%20St',
    loading: true,
    error: false,
    hasFrame: false,
  });
  await nextTick();
  frameBox().querySelector('.cctv-preview__expand').click();
  await nextTick();
  store.setFrame({
    cameraId: 'a',
    src: '',
    currentSrc: '/api/cctv/frame/a?label=Main%20St',
    loading: false,
    error: true,
    hasFrame: false,
  });
  await nextTick();
  const popup = document.body.querySelector('.cctv-popup');
  // Booleans only: a failing assert would try to print a whole DOM node.
  assert.equal(popup === null, false);
  assert.equal(popup.getAttribute('aria-label'), 'Main St');
  assert.equal(popup.querySelector('strong').textContent, 'Main St');
  assert.equal(popup.querySelector('img') === null, true);
});

test('a URL that already failed is not tried', async (t) => {
  const { store, frameBox } = mount(t);
  store.setFrame({
    cameraId: 'a',
    src: '',
    currentSrc: '/x',
    loading: false,
    error: true,
    hasFrame: false,
  });
  store.setFeed({
    cameraId: 'a',
    state: 'unavailable',
    preview: 'FRAME · UNAVAILABLE',
  });
  await nextTick();
  // Booleans only: a failing assert would try to print a whole DOM node.
  assert.equal(frameBox().querySelector('img') === null, true);
  assert.equal(
    frameBox().querySelector('span').textContent,
    'FRAME · UNAVAILABLE',
  );
});

test('a live camera says LIVE, not "acquiring" for ever', async (t) => {
  const { store, frameBox } = mount(t);
  store.setFrame({
    cameraId: '',
    src: '',
    currentSrc: '',
    loading: false,
    error: false,
    hasFrame: false,
  });
  store.setFeed({ cameraId: 'a', state: 'live', preview: 'LIVE' });
  await nextTick();
  assert.equal(frameBox().querySelector('span').textContent, 'LIVE');
  store.setFeed({ cameraId: 'b', state: 'live', preview: 'LIVE' });
  await nextTick();
  assert.equal(
    frameBox().querySelector('span').textContent,
    'Acquiring frame…',
  );
});

test('the badge carries the tone and the frame state', async (t) => {
  const { host, store } = mount(t);
  store.setSourceBadge({
    label: 'CAMERA · OFFLINE',
    state: 'ready',
    tone: 'bad',
  });
  await nextTick();
  let badge = host.querySelector('.cctv-preview__badge');
  assert.equal(badge.dataset.feedTone, 'bad');
  assert.equal(badge.dataset.frameState, 'ready');
  store.setSourceBadge({
    label: 'FRAME · UNAVAILABLE',
    state: 'error',
    tone: '',
  });
  await nextTick();
  badge = host.querySelector('.cctv-preview__badge');
  assert.equal(badge.hasAttribute('data-feed-tone'), false);
  assert.equal(badge.dataset.frameState, 'error');
});

test("the card's stylesheet colours a failed and a loading badge", () => {
  const css = readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  assert.ok(css.includes(".cctv-preview__badge[data-frame-state='error']"));
  assert.ok(css.includes(".cctv-preview__badge[data-frame-state='loading']"));
});
