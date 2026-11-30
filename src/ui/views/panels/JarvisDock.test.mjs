// Jarvis's dock (SPEC 27.4 and 27.6) over happy-dom: the button, where the
// orb rests and where the talk's orb goes, the invariant (no old bar while
// his talk is in place, one data-assistant), the two text buttons under his
// line, the way back to the old bar, and the layouts without the dock.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import CommandDockView from '../CommandDockView.vue';
import SceneChromeView from '../SceneChromeView.vue';
import EntityCard from './EntityCard.vue';
import ViewContext from './ViewContext.vue';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { createVoiceControl } from '../../../voice/control.js';
import { useVoiceStore } from '../../stores/voice.js';
import { useJarvisStore } from '../../stores/jarvis.js';
import { setJarvisEnabledForTests } from '../../../jarvis/enabled.js';
import { fakeClock } from '../../../testSupport/jarvisFakes.mjs';
import { mountTalk } from '../../../jarvis/talk/mount.js';
import { createStoreFace } from '../../../jarvis/talk/face.js';

const JARVIS_SENTENCE =
  'Search places, layers, flights… or ask Jarvis  ·  > for commands';
const MIXANTIR_SENTENCE =
  'Search places, layers, flights… or ask Mixantir  ·  > for commands';

function fixture(t, { voice = true } = {}) {
  document.body.replaceChildren();
  document.body.className = '';
  for (const name of ['data-jarvis', 'data-jarvis-talk'])
    document.body.removeAttribute(name);
  const clock = fakeClock();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = createApp({
    render: () => [h(SceneChromeView), h(CommandDockView)],
  }).use(pinia);
  app.mount(host);
  const ui = voice
    ? createVoiceControl({ panel: true, store: useVoiceStore(pinia) })
    : null;
  t.after(() => {
    ui?.remove();
    app.unmount();
  });
  const jarvis = useJarvisStore(pinia);
  const $ = (selector) => document.querySelector(selector);
  const settle = async () => {
    await nextTick();
    await nextTick();
  };
  /** Jarvis's entrance is over; the body says so as start.js does. */
  async function dock() {
    jarvis.setPhase('docked');
    document.body.setAttribute('data-jarvis', 'docked');
    await settle();
  }
  const input = () => $('#gev-omnibar-input');
  return { $, jarvis, clock, ui, settle, dock, input, pinia };
}

test('the dock button is a round UiButton named Ask Jarvis, at the bar', async (t) => {
  const { $, jarvis, settle } = fixture(t);
  await settle();
  assert.equal($('.jarvis-dock'), null, 'no dock while Jarvis is off');
  jarvis.setPhase('waiting');
  await settle();
  const button = $('#command-dock > .jarvis-dock > #jarvis-dock-button');
  assert.ok(button, 'in the command dock');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.getAttribute('aria-label'), 'Ask Jarvis');
  assert.equal(button.getAttribute('title'), 'Ask Jarvis');
  assert.equal(button.getAttribute('type'), 'button');
  assert.equal(button.querySelectorAll('svg').length, 0, 'no inline SVG');
  // The stage is teleported to the body, once Jarvis is on.
  assert.ok($('body > #jarvis-stage'), 'the stage while on');
  // The server says no: the dock and the stage go, the bar is as before.
  jarvis.setPhase('off');
  await settle();
  assert.equal($('.jarvis-dock'), null);
  assert.equal($('body > #jarvis-stage'), null);
  assert.equal(document.body.hasAttribute('data-jarvis-talk'), false);
});

test('where the old bar is mounted (the phone layout, the last resort), its field says Jarvis while he is on, and Mixantir while he is off', async (t) => {
  const { jarvis, input, settle } = fixture(t);
  await settle();
  assert.equal(input().getAttribute('placeholder'), MIXANTIR_SENTENCE);
  jarvis.setPhase('waiting');
  await settle();
  assert.equal(input().getAttribute('placeholder'), JARVIS_SENTENCE);
  jarvis.setPhase('off');
  await settle();
  assert.equal(input().getAttribute('placeholder'), MIXANTIR_SENTENCE);
});

test('switched off, neither the dock nor the stage is rendered', async (t) => {
  setJarvisEnabledForTests(false);
  try {
    const { $, jarvis, input, settle } = fixture(t);
    jarvis.setPhase('waiting');
    await settle();
    assert.equal($('.jarvis-dock'), null);
    assert.equal($('#jarvis-stage'), null);
    assert.equal(input().getAttribute('placeholder'), MIXANTIR_SENTENCE);
  } finally {
    setJarvisEnabledForTests(null);
  }
});

test('the store says whether the bar exists, and dockVisible only once docked', async (t) => {
  const { jarvis, settle, dock } = fixture(t);
  jarvis.setPhase('waiting');
  await settle();
  assert.equal(jarvis.barPresent, true);
  assert.equal(jarvis.dockVisible, false, 'not before the entrance ends');
  await dock();
  assert.equal(jarvis.dockVisible, true);
  for (const name of [
    'mobile-shell',
    'cockpit-mode',
    'scene-playback-mode',
    'ui-clean-view',
    'recording-mode',
  ]) {
    document.body.classList.add(name);
    await settle();
    assert.equal(jarvis.barPresent, false, name);
    assert.equal(jarvis.dockVisible, false, name);
    assert.equal(jarvis.dockRect, null, `${name}: no place for the orb`);
    document.body.classList.remove(name);
    await settle();
    assert.equal(jarvis.barPresent, true, `${name} gone`);
  }
});

test('without a voice view there is no bottom bar, so no dock', async (t) => {
  const { jarvis, dock } = fixture(t, { voice: false });
  await dock();
  assert.equal(jarvis.barPresent, false);
  assert.equal(jarvis.dockVisible, false);
});


test('the dock tells where its button rests and where the talk\'s orb goes', async (t) => {
  const { jarvis, dock, $ } = fixture(t);
  jarvis.setTalk('mounted');
  await dock();
  for (let i = 0; i < 3; i++) await nextTick();
  const button = $('#jarvis-dock-button');
  const wrap = $('.jarvis-dock');
  const talk = $('#jarvis-talk');
  assert.ok(button && wrap && talk, 'the button, its place and the talk root');
  wrap.getBoundingClientRect = () => ({ left: 600, top: 760, width: 80, height: 80 });
  talk.getBoundingClientRect = () => ({ left: 0, top: 520, width: 1440, height: 280 });
  globalThis.dispatchEvent(new Event('resize'));
  await nextTick();
  assert.deepEqual(jarvis.dockRect, { x: 640, y: 800, size: 80 });
  assert.equal(jarvis.talkRect.x, globalThis.innerWidth / 2);
  assert.ok(jarvis.talkRect.size >= 132 && jarvis.talkRect.size <= 184, 'his talk orb size');
  assert.equal(jarvis.talkRect.y, Math.round(520 - 8 - jarvis.talkRect.size / 2), 'its foot 8 px over the talk');
  jarvis.setExpanded(true);
  for (let i = 0; i < 4; i++) await nextTick();
  assert.match(button.style.transform, /translate\(.+\) scale\(/, 'open, the button stands at the talk\'s orb');
  jarvis.setExpanded(false);
  for (let i = 0; i < 4; i++) await nextTick();
  assert.equal(button.style.transform, '', 'closed, back in the dock');
});

// SPEC 27.6.5, the invariant: with Jarvis on (his talk in place) and the
// History panel closed, the old bar is not in the document and exactly one
// element takes words for the assistant, marked data-assistant.
test('the invariant: no bar while his talk is in place; one data-assistant', async (t) => {
  const { jarvis, dock, $, settle, pinia } = fixture(t);
  const { useOmnibarStore } = await import('../../stores/omnibar.js');
  const omnibar = useOmnibarStore(pinia);
  jarvis.setTalk('pending');
  omnibar.setFieldless(true);
  await dock();
  await settle();
  for (const id of ['gev-omnibar-input', 'gev-voice-button', 'gev-chat-button'])
    assert.equal(document.getElementById(id), null, `${id} is not in the document`);
  assert.equal($('.gev-voice-heading'), null, 'nor the bar\'s heading');
  assert.ok($('#gev-voice-control'), 'the voice control stays, as the panels\' home');
  assert.ok($('#gev-chat-panel'), 'the chat panel stays reachable');
  // His real conversation, mounted on the dock's root as start.js mounts it,
  // so the test would fail if his module stopped carrying the mark.
  const talk = mountTalk({
    window,
    root: $('#jarvis-talk'),
    slot: $('#jarvis-dock-button'),
    face: createStoreFace(jarvis),
    store: jarvis,
    orb: () => null,
    voice: { speaking: () => false, state: () => ({}), stop() {}, play: async () => ({ ok: false }) },
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    settings: () => ({ jarvis: true }),
    ambience: () => null,
    duck: 0.3,
    status: () => ({ enabled: true, voice: { engine: 'none' }, listen: { ready: false } }),
    omnibar,
    controls: () => null,
    t: (text) => text,
    onLocale: () => () => {},
    entranceRunning: () => false,
    skipEntrance() {},
  });
  t.after(() => talk.dispose());
  jarvis.setTalk('mounted');
  await settle();
  const takers = [...document.querySelectorAll('[data-assistant]')];
  assert.equal(takers.length, 1, 'exactly one element takes words for him');
  assert.equal(takers[0], talk.conversation.line, 'and it is his line');
  assert.ok($('#jarvis-talk').contains(takers[0]), 'inside his talk');
  for (const id of ['gev-omnibar-input', 'gev-voice-button', 'gev-chat-button'])
    assert.equal(document.getElementById(id), null, `${id} is not in the document with his line mounted`);
  assert.equal(document.body.getAttribute('data-jarvis-talk'), 'closed');
  // the way back: the last resort brings the old bar, whole
  talk.dispose();
  jarvis.setTalk('failed');
  omnibar.setFieldless(false);
  await settle();
  for (const id of ['gev-omnibar-input', 'gev-voice-button', 'gev-chat-button'])
    assert.ok(document.getElementById(id), `${id} is back`);
  assert.equal(document.body.hasAttribute('data-jarvis-talk'), false);
});

// The History panel and its Settings say what holds where they are: with his
// talk mounted the panel bears the word of the button that opened it and the
// chat note says that he speaks; with the old bar mounted (Jarvis off, the
// phone layout, the last resort) both stay as they were.
test('the History panel and its Settings name what holds: History and his voice with his talk, the chat with the old bar', async (t) => {
  const { jarvis, dock, $, settle } = fixture(t);
  const said = () => [
    $('#gev-chat-panel .gev-chat-header strong').textContent.trim(),
    $('#gev-settings-chat p').textContent.trim(),
  ];
  const SILENT = 'Chat replies are silent. No microphone access is needed.';
  const SPOKEN = 'Jarvis reads his answers aloud. Hold the orb or the space bar to speak.';
  await settle();
  assert.deepEqual(said(), ['MIXANTIR CHAT', SILENT], 'Jarvis off');
  jarvis.setTalk('mounted');
  await dock();
  assert.deepEqual(said(), ['History', SPOKEN], 'his talk mounted');
  jarvis.setTalk('none');
  await settle();
  assert.deepEqual(said(), ['JARVIS CHAT', SILENT], 'the phone layout');
  jarvis.setTalk('failed');
  await settle();
  assert.deepEqual(said(), ['JARVIS CHAT', SILENT], 'the last resort');
});

test('the two text buttons under his line are his look, keep the talk open and tell the mount', async (t) => {
  const { jarvis, dock, $ } = fixture(t);
  jarvis.setTalk('mounted');
  await dock();
  const actions = $('.jarvis-talk-actions');
  assert.ok(actions.classList.contains('jarvis-ui'));
  assert.ok(actions.hasAttribute('data-keep-talk'));
  const buttons = [...actions.querySelectorAll('button.text-button')];
  assert.deepEqual(buttons.map((b) => b.textContent.trim()), ['History', 'Voice on']);
  const told = [];
  const on = (e) => told.push(e.detail.action);
  globalThis.addEventListener('mixantir:jarvis-talk-action', on);
  t.after(() => globalThis.removeEventListener('mixantir:jarvis-talk-action', on));
  for (const b of buttons) b.click();
  assert.deepEqual(told, ['history', 'voice']);
  jarvis.setVoice('off');
  await nextTick();
  assert.equal(buttons[1].textContent.trim(), 'Voice off');
});

test('the old fold machinery is gone: no data-jarvis-bar, no folded rules', () => {
  const css = readFileSync(new URL('../../styles/jarvis.css', import.meta.url), 'utf8');
  assert.equal(css.includes('data-jarvis-bar'), false);
  const store = readFileSync(new URL('../../stores/jarvis.js', import.meta.url), 'utf8');
  for (const name of ['setField(', 'setAssistant(', 'setBar(', 'press()', 'review()', 'collapseAfterMs'])
    assert.equal(store.includes(name), false, name);
  // The old fold's time went with it: the talk folds by his own clock.
  const timeline = readFileSync(new URL('../../../jarvis/timeline.js', import.meta.url), 'utf8');
  assert.equal(timeline.includes('collapseAfterMs'), false, 'timeline.js');
});

test('the dock\'s layout does not need the field: omnibar-dock.css and the trays key on his dock too', () => {
  for (const file of ['../../styles/omnibar-dock.css', '../../styles/command-dock-trays.css']) {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.equal(css.includes(':has(#gev-omnibar):has('), false, file);
    assert.ok(css.includes(':has(#gev-omnibar, #command-dock > .jarvis-dock)'), file);
  }
});

test('the ask buttons outside the bar name Jarvis while he is on, and Mixantir while he is off', async (t) => {
  for (const enabled of [true, false]) {
    setJarvisEnabledForTests(enabled);
    document.body.replaceChildren();
    const host = document.body.appendChild(document.createElement('div'));
    const pinia = createPinia();
    setActivePinia(pinia);
    const app = createApp({ render: () => [h(ViewContext), h(EntityCard)] }).use(pinia);
    app.mount(host);
    t.after(() => setJarvisEnabledForTests(null));
    const asks = () =>
      [...document.querySelectorAll('.entity-card__action--ask')].map((button) => button.textContent.trim());
    useEntityCardStore(pinia).card = { key: 'k1', title: 'Eiffel Tower', kind: 'Landmark', layerName: 'Places', layerId: 'places', links: [], facts: [], warnings: [], identity: { id: 'k1' } };
    await nextTick();
    assert.deepEqual(asks(), ["Ask Mixantir what's here", 'Ask Mixantir about Eiffel Tower'], 'before Jarvis is on');
    const jarvis = useJarvisStore(pinia);
    jarvis.setPhase('waiting');
    await nextTick();
    assert.deepEqual(
      asks(),
      enabled
        ? ["Ask Jarvis what's here", 'Ask Jarvis about Eiffel Tower']
        : ["Ask Mixantir what's here", 'Ask Mixantir about Eiffel Tower'],
      enabled ? 'while Jarvis is on' : 'with the switch off',
    );
    jarvis.setPhase('off');
    await nextTick();
    assert.deepEqual(asks(), ["Ask Mixantir what's here", 'Ask Mixantir about Eiffel Tower'], 'the server said no');
    app.unmount();
  }
});

test('every catalog has both ask sentences with Jarvis in them', () => {
  for (const locale of ['ar', 'de', 'es', 'fr', 'he', 'it', 'ja', 'pt', 'ru', 'sv', 'uk', 'zh-CN', 'zh-Hant']) {
    const catalog = JSON.parse(
      readFileSync(new URL(`../../../i18n/locales/${locale}.json`, import.meta.url), 'utf8'),
    );
    for (const [mixantir, jarvis] of [
      ["Ask Mixantir what's here", "Ask Jarvis what's here"],
      ['Ask Mixantir about {name}', 'Ask Jarvis about {name}'],
    ]) {
      assert.match(catalog[jarvis] ?? '', /Jarvis/, `${locale}: ${jarvis}`);
      assert.doesNotMatch(catalog[jarvis], /Mixantir/, `${locale}: ${jarvis}`);
      assert.equal(catalog[jarvis], catalog[mixantir].replaceAll('Mixantir', 'Jarvis'), `${locale}: its own translation`);
    }
  }
});

// The last resort (store.talk 'failed'): it looks as the phone layout does.
// The old bar is back whole and the dock's centre lies on its field, so the
// dock's button is not rendered (no press, no focus, no orb placed over the
// field), and nothing of his talk is there: no scrim, no root, no text
// buttons, no data-jarvis-talk on the body.
test('the last resort: no dock button and nothing of his talk over the old bar', async (t) => {
  const { jarvis, dock, $, settle, input } = fixture(t);
  jarvis.setTalk('mounted');
  await dock();
  await settle();
  assert.ok($('#jarvis-dock-button'), 'with his talk the button is there');
  assert.equal(jarvis.dockVisible, true);
  jarvis.setTalk('failed');
  await settle();
  await settle();
  assert.ok(input(), 'the old bar is whole');
  assert.equal($('.jarvis-dock'), null, 'the dock is not rendered');
  assert.equal($('#jarvis-dock-button'), null, 'so nothing takes a press or the focus');
  assert.equal(jarvis.barPresent, false, 'the dock tells the store it is not there');
  assert.equal(jarvis.dockVisible, false, 'so the orb is hidden');
  assert.equal(jarvis.dockRect, null, 'and has no place over the bar');
  for (const selector of ['#jarvis-scrim', '#jarvis-talk', '.jarvis-talk-actions'])
    assert.equal($(selector), null, `no ${selector}`);
  assert.equal(document.body.hasAttribute('data-jarvis-talk'), false);
  assert.ok($('body > #jarvis-stage'), 'the stage stays for the entrance');
  // A failure before the dock too: the entrance flies to the window's foot,
  // as in the phone layout, and no button waits there.
  jarvis.setPhase('waiting');
  await settle();
  assert.equal($('#jarvis-dock-button'), null);
});

// The History panel's status line at rest: "Silent chat · microphone off" is
// false while his talk has the bar's place (his answers are spoken, one
// holds the orb to talk); with the old bar it stays.
test('the History panel\'s status line says what holds: his voice with his talk, the silent chat with the old bar', async (t) => {
  const { jarvis, dock, $, settle, ui } = fixture(t);
  const line = () => $('#gev-chat-status').textContent.trim();
  const SILENT = 'Silent chat · microphone off';
  const SPOKEN = 'Jarvis speaks his answers · hold the orb to talk';
  await settle();
  assert.equal(line(), SILENT, 'Jarvis off');
  jarvis.setTalk('pending');
  await dock();
  assert.equal(line(), SPOKEN, 'his talk taking the bar\'s place');
  jarvis.setTalk('mounted');
  await settle();
  assert.equal(line(), SPOKEN, 'his talk mounted');
  // A turn's own state stays as it is written.
  ui.update('chat', { status: 'Thinking…', idleLine: false });
  await settle();
  assert.equal(line(), 'Thinking…');
  ui.update('chat', { status: SILENT, idleLine: true });
  await settle();
  assert.equal(line(), SPOKEN);
  jarvis.setTalk('none');
  await settle();
  assert.equal(line(), SILENT, 'the phone layout');
  jarvis.setTalk('failed');
  await settle();
  assert.equal(line(), SILENT, 'the last resort');
});

// His sheet's queries are (max-height: 480px) and (max-height: 300px): they
// hold at exactly 480 and 300, so the app's sizes switch there too.
test('the talk orb\'s size at 300, 301, 480 and 481 px of height follows his max-height queries', async (t) => {
  const { jarvis, dock, $ } = fixture(t);
  const height = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  t.after(() => {
    if (height) Object.defineProperty(window, 'innerHeight', height);
    else delete window.innerHeight;
    if (width) Object.defineProperty(window, 'innerWidth', width);
    else delete window.innerWidth;
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  jarvis.setTalk('mounted');
  await dock();
  for (let i = 0; i < 3; i++) await nextTick();
  $('.jarvis-dock').getBoundingClientRect = () => ({ left: 600, top: 200, width: 80, height: 80 });
  $('#jarvis-talk').getBoundingClientRect = () => ({ left: 0, top: 150, width: 1440, height: 100 });
  const sizeAt = async (h) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
    globalThis.dispatchEvent(new Event('resize'));
    await nextTick();
    return jarvis.talkRect.size;
  };
  assert.equal(await sizeAt(300), 56, '300: his (max-height: 300px), 56 px');
  assert.equal(await sizeAt(301), 72, '301: clamp(72px, 24vh, 104px)');
  assert.equal(await sizeAt(480), 104, '480: still clamp(72px, 24vh, 104px)');
  assert.equal(await sizeAt(481), 132, '481: clamp(132px, 19vmin, 184px)');
});
