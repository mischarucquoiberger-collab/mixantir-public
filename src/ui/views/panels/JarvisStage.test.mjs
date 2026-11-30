// Jarvis's stage (SPEC 24.2) over happy-dom: the veil (0.72 at its edges,
// darker behind the orb) with the timeline's fades, and the greeting's words
// appearing in English under the orb, clear of its footprint and of the last
// resort's dimmed bar, said once to a screen reader.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import JarvisStage from './JarvisStage.vue';
import { useJarvisStore } from '../../stores/jarvis.js';
import { GREETING, JARVIS_LEVELS } from '../../../jarvis/timeline.js';
import { FOOTPRINT_MARGIN_PX, STAGE_SLOT_FRACTION, stageOrb } from '../../../jarvis/orbFrame.js';
import { readFileSync } from 'node:fs';

function fixture(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp({ render: () => h(JarvisStage) }).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  return { store: useJarvisStore(pinia), $: (s) => document.querySelector(s) };
}

test('the stage is on the body only while Jarvis is on', async (t) => {
  const { store, $ } = fixture(t);
  assert.equal($('#jarvis-stage'), null);
  store.setPhase('waiting');
  await nextTick();
  const stage = $('#jarvis-stage');
  assert.equal(stage.parentElement, document.body, 'teleported to the body');
  assert.equal(stage.dataset.veil, 'off');
  assert.equal($('.jarvis-veil').style.opacity, '0');
});

test('the veil darkens to 0.72 at its edges, 0.92 behind the orb, and fades over the given time', async (t) => {
  const { store, $ } = fixture(t);
  store.setPhase('intro');
  store.setVeil(true, 500);
  await nextTick();
  const veil = $('.jarvis-veil');
  assert.equal(veil.style.opacity, '1', 'the element is shown in full; its gradient sets the darkness');
  assert.equal(veil.style.getPropertyValue('--jarvis-veil-edge'), String(JARVIS_LEVELS.veil));
  assert.equal(veil.style.getPropertyValue('--jarvis-veil-core'), '0.92');
  assert.equal(veil.style.transitionDuration, '500ms');
  assert.equal($('#jarvis-stage').dataset.veil, 'on');
  assert.equal(veil.getAttribute('aria-hidden'), 'true');
  store.setVeil(false, 700);
  await nextTick();
  assert.equal(veil.style.opacity, '0');
  assert.equal(veil.style.transitionDuration, '700ms');
});

test('the caption is his: the stage gives an empty element, his mountCaption typesets the greeting and reveals it word by word', async (t) => {
  const { store, $ } = fixture(t);
  store.setPhase('greeting');
  await nextTick();
  const caption = $('.jarvis-caption');
  assert.equal(caption.getAttribute('aria-live'), 'polite');
  assert.equal(caption.getAttribute('lang'), 'en');
  assert.equal(caption.getAttribute('translate'), 'no');
  assert.equal(caption.childElementCount, 0, 'the stage leaves the words to him');
  const { mountCaption } = await import('../../../jarvis/snapshot/shell/caption.js');
  const { createStoreFace } = await import('../../../jarvis/talk/face.js');
  const mounted = mountCaption({ element: caption, store: createStoreFace(store), window, reducedMotion: true });
  t.after(() => mounted.dispose());
  assert.ok(caption.classList.contains('jarvis-ui'), 'his root class');
  store.setCaption(GREETING, 0);
  await nextTick();
  assert.equal(caption.querySelector('.visually-hidden').textContent, GREETING, 'said once, whole');
  assert.equal(caption.querySelector('.caption__words').getAttribute('aria-hidden'), 'true');
  store.setCaption(GREETING, 3);
  await nextTick();
  const shown = mounted.log().length;
  assert.equal(shown, 3, 'three words revealed');
  await nextTick();
  assert.equal(caption.childElementCount, 2, 'Vue left his words alone');
});

test('the veil\'s gradient is centred on the orb\'s stage centre and sized by its footprint', () => {
  const css = readFileSync(new URL('../../styles/jarvis.css', import.meta.url), 'utf8');
  const rule = css.match(/\.jarvis-veil \{[^}]*\}/)[0];
  assert.match(
    rule,
    /radial-gradient\(\s*circle calc\(min\(42vh, 50vw\) - 8px\) at 50% 42%,\s*rgba\(0, 0, 0, var\(--jarvis-veil-core, 0\.92\)\) 72%,\s*rgba\(0, 0, 0, var\(--jarvis-veil-edge, 0\.72\)\) 120%\s*\)/,
  );
  // 42vh and 8px are the orb's stage (src/jarvis/orbFrame.js).
  const orb = stageOrb({ width: 1220, height: 756 });
  assert.equal(orb.y, 0.42 * 756);
  assert.equal(orb.radius, 0.42 * 756 - 8);
});

test('the stage keeps the orb\'s stage constants equal to orbFrame.js', () => {
  const source = readFileSync(new URL('./JarvisStage.vue', import.meta.url), 'utf8');
  assert.equal(Number(source.match(/const STAGE_SLOT_FRACTION = ([\d.]+);/)[1]), STAGE_SLOT_FRACTION);
  assert.equal(Number(source.match(/const FOOTPRINT_MARGIN_PX = (\d+);/)[1]), FOOTPRINT_MARGIN_PX);
});

/** A drawn box for happy-dom, which lays nothing out. */
function boxAt(element, { left, top, width, height }) {
  element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
}

test('the words sit under the orb\'s footprint, and under the last resort\'s dimmed bar where it is in their way', async (t) => {
  const sizes = [
    // [width, height, the bar's box (as the real page lays it out)]
    [1220, 756, { left: 410, top: 626, width: 400, height: 56 }],
    [900, 600, { left: 250, top: 470, width: 400, height: 56 }],
    [1728, 1117, { left: 664, top: 987, width: 400, height: 56 }],
  ];
  for (const [width, height, barBox] of sizes) {
    const { store, $ } = fixture(t);
    window.innerWidth = width;
    window.innerHeight = height;
    const dock = document.body.appendChild(document.createElement('div'));
    dock.id = 'command-dock';
    const bar = dock.appendChild(document.createElement('div'));
    bar.id = 'gev-voice-control';
    boxAt(bar, barBox);
    store.setPhase('greeting');
    await nextTick();
    const caption = $('.jarvis-caption');
    const lineHeight = 34;
    boxAt(caption, { left: 0, top: 0, width: 800, height: lineHeight });
    store.setCaption(GREETING, 0);
    await nextTick();
    await nextTick();
    const top = parseFloat(caption.style.top);
    const orb = stageOrb({ width, height });
    const footprint = orb.y + orb.radius;
    assert.ok(top >= footprint + 8, `${width}x${height}: ${top} under the footprint (${footprint})`);
    const clear = top >= barBox.top + barBox.height + 8 || top + lineHeight + 8 <= barBox.top;
    assert.ok(clear, `${width}x${height}: ${top} clear of the bar ${JSON.stringify(barBox)}`);
    assert.ok(top + lineHeight <= height, `${width}x${height}: inside the window`);
    if (width === 1728)
      assert.ok(top < barBox.top, 'a tall window keeps the words right under the orb, over the bar');
    dock.remove();
  }
});
