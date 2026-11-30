// The sound control (src/ui/views/panels/SoundControl.vue): each switch
// flips only its own sound, and the CLICK SOUNDS switch sounds its own click
// in its new state (src/audio/clickSound.js leaves presses on it alone).
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import SoundControl from './SoundControl.vue';
import {
  CLICK_REQUEST_EVENT,
  SETTINGS_EVENT,
} from '../../../audio/soundSettings.js';

test('the sound control: each switch tells only its own change; CLICK SOUNDS asks for its click after it flips', async () => {
  globalThis.localStorage.clear();
  const host = document.createElement('div');
  document.body.append(host);
  const told = [];
  const onSettings = (event) => told.push(['settings', { ...event.detail }]);
  const onRequest = () => told.push(['click']);
  globalThis.addEventListener(SETTINGS_EVENT, onSettings);
  globalThis.addEventListener(CLICK_REQUEST_EVENT, onRequest);
  const app = createApp(SoundControl);
  app.mount(host);
  try {
    const sw = (name) => host.querySelector(`[data-sound-switch="${name}"]`);
    assert.equal(sw('clicks').getAttribute('data-click-sound'), 'own');
    assert.equal(sw('music').getAttribute('data-click-sound'), null);
    assert.equal(sw('motion').getAttribute('data-click-sound'), null);
    // JARVIS VOICE has the plain click of every button, as MUSIC and MOTION.
    assert.equal(sw('jarvis').getAttribute('data-click-sound'), null);
    assert.equal(sw('jarvis').textContent.trim(), 'JARVIS VOICE ON');
    sw('clicks').click();
    await nextTick();
    assert.equal(sw('clicks').getAttribute('aria-pressed'), 'false');
    sw('clicks').click();
    await nextTick();
    sw('music').click();
    await nextTick();
    sw('motion').click();
    await nextTick();
    sw('jarvis').click();
    await nextTick();
    assert.equal(sw('jarvis').getAttribute('aria-pressed'), 'false');
    assert.equal(sw('jarvis').textContent.trim(), 'JARVIS VOICE OFF');
    assert.equal(globalThis.localStorage.getItem('mixantir.sound.jarvis'), '0');
    const all = { music: true, clicks: true, motion: true, jarvis: true };
    const off = { ...all, music: false, motion: false };
    assert.deepEqual(told, [
      ['settings', { ...all, clicks: false }],
      ['click'],
      ['settings', all],
      ['click'],
      ['settings', { ...all, music: false }],
      ['settings', off],
      ['settings', { ...off, jarvis: false }],
    ]);
  } finally {
    app.unmount();
    host.remove();
    globalThis.removeEventListener(SETTINGS_EVENT, onSettings);
    globalThis.removeEventListener(CLICK_REQUEST_EVENT, onRequest);
    globalThis.localStorage.clear();
  }
});
