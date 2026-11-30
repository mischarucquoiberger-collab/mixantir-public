// The rows under Jarvis's line follow the line's true value (the look
// breaker's must-fix of 2026-11-30): his conversation (src/jarvis/snapshot/
// shell/conversation.js, mounted by the host's mountTalk) empties its line by
// setting the value, which fires no input event. After a question that also
// reads as a place ("tell me about tokyo") the rows must go when it is sent,
// at once, so the answer's words show; a line that begins with ">" is never
// asked.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import Omnibar from './Omnibar.vue';
import { useOmnibarStore } from '../../stores/omnibar.js';
import { useLocationStore } from '../../stores/location.js';
import { useJarvisStore } from '../../stores/jarvis.js';
import { setJarvisEnabledForTests } from '../../../jarvis/enabled.js';
import { resetPlaceSuggestions } from '../../../search/placeSuggestions.js';
import { mountTalk } from '../../../jarvis/talk/mount.js';
import { createStoreFace } from '../../../jarvis/talk/face.js';
import { LISTEN_EVENTS } from '../../../jarvis/snapshot/shell/conversation.js';
import { fakeChatControls } from '../../../testSupport/jarvisTalkFakes.mjs';

const KEYLESS = {
  enabled: true,
  voice: { engine: 'none', note: 'key not set' },
  listen: { ready: false, note: 'key not set' },
};
const ANSWER = 'Tokyo is the capital of Japan.';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(t) {
  resetPlaceSuggestions();
  setJarvisEnabledForTests(true);
  document.body.replaceChildren();
  const realFetch = globalThis.fetch;
  const lookups = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('wikidata_cities/cities.json'))
      return { ok: true, status: 200, json: async () => ({ meta: {}, rows: [['Tokyo', 35.6895, 139.6917, 13900000, 'JP', 'Q1490']] }) };
    lookups.push(String(url));
    return { ok: true, status: 200, json: async () => ({ features: [] }) };
  };
  const pinia = createPinia();
  setActivePinia(pinia);
  const jarvis = useJarvisStore(pinia);
  jarvis.setPhase('docked');
  const omnibar = useOmnibarStore(pinia);
  const ran = [];
  omnibar.connect({ layers: () => [], setLayer: () => true });
  omnibar.connectRunner(async (name, args) => {
    ran.push([name, args]);
    return { ok: true };
  });
  const searched = [];
  useLocationStore(pinia).connect({
    destroyed: false,
    editSearch() {},
    async search(text) {
      searched.push(text);
      return true;
    },
  });
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(Omnibar) }).use(pinia);
  app.mount(host);
  const root = document.createElement('section');
  root.id = 'jarvis-talk';
  const slot = document.createElement('button');
  slot.id = 'jarvis-dock-button';
  document.body.append(root, slot);
  const controls = fakeChatControls(window, { answer: ANSWER });
  const talk = mountTalk({
    window,
    root,
    slot,
    face: createStoreFace(jarvis),
    store: jarvis,
    orb: () => null,
    voice: { speaking: () => false, state: () => ({}), stop() {}, play: async () => ({ ok: false }) },
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    settings: () => ({ jarvis: true }),
    ambience: () => null,
    duck: 0.3,
    status: () => KEYLESS,
    omnibar,
    controls: () => controls,
    t: (text) => text,
    onLocale: () => () => {},
    entranceRunning: () => false,
    skipEntrance() {},
    greetingShown: () => true,
  });
  t.after(() => {
    talk.dispose();
    app.unmount();
    globalThis.fetch = realFetch;
    setJarvisEnabledForTests(null);
  });
  const conversation = () => talk.conversation;
  const line = () => conversation().line;
  const rows = () => conversation().rows;
  const settle = async () => {
    for (let i = 0; i < 4; i++) await nextTick();
    await wait(0);
  };
  /** The rows the owner can see: the list is mounted and not hidden. */
  const rowsShown = () => {
    const list = rows().querySelector('.jarvis-rows');
    return list && list.style.display !== 'none' ? list.querySelectorAll('.omnibar-item').length : 0;
  };
  async function type(text) {
    line().focus();
    line().value = text;
    line().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await wait(260); // the place lookup's pause
    await settle();
  }
  const enter = (init = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    line().dispatchEvent(event);
    return event;
  };
  const replyText = () => [...root.querySelectorAll('.turn-reply')].map((node) => node.textContent).join(' ');
  return { root, talk, omnibar, controls, ran, searched, lookups, line, rows, rowsShown, settle, type, enter, replyText };
}

test('a question that also reads as a place: Enter asks, the rows go with "Thinking…", the answer shows', async (t) => {
  const s = setup(t);
  s.talk.conversation.open({ focus: true });
  await s.settle();
  await s.type('tell me about tokyo');
  assert.ok(s.rowsShown() > 0, 'rows while typing');
  const event = s.enter();
  assert.equal(event.defaultPrevented, true, 'his line took Enter');
  assert.equal(s.line().value, '', 'his line emptied itself');
  // Without a frame: the microtasks of this task only.
  await nextTick();
  assert.match(s.replyText(), /Thinking/, 'his "Thinking…"');
  assert.equal(s.rowsShown(), 0, 'the rows went in the same frame');
  assert.equal(s.root.querySelector('.jarvis-rows')?.style.display, 'none');
  await s.settle();
  await wait(50);
  await s.settle();
  assert.deepEqual(s.controls.told[0], ['chat-ask', 'tell me about tokyo']);
  assert.match(s.replyText(), /capital of Japan/, 'the answer’s words');
  assert.equal(s.rowsShown(), 0, 'no stale row came back');
  assert.deepEqual(s.ran, [], 'no row ran');
  assert.deepEqual(s.searched, [], 'no place was searched');
});

test('his Send emptying the line takes the rows too', async (t) => {
  const s = setup(t);
  s.talk.conversation.open({ focus: true });
  await s.settle();
  await s.type('tell me about tokyo');
  assert.ok(s.rowsShown() > 0);
  s.root.querySelector('.jarvis-talk__send').click();
  assert.equal(s.line().value, '');
  await nextTick();
  assert.equal(s.rowsShown(), 0);
  assert.deepEqual(s.ran, []);
});

test('the line emptied with no event at all: the next frame reads it again', async (t) => {
  const s = setup(t);
  s.talk.conversation.open({ focus: true });
  await s.settle();
  await s.type('tokyo tower');
  assert.ok(s.rowsShown() > 0);
  // A held take's words arrive after the owner emptied the line silently.
  s.line().value = '';
  window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.heard, { detail: { text: '' } }));
  await nextTick();
  assert.equal(s.rowsShown(), 0);
});

test('a command line is never asked: Enter chooses its first row, a second Enter runs it', async (t) => {
  const s = setup(t);
  const ranRows = [];
  const onRan = (event) => ranRows.push(event.detail.label);
  window.addEventListener('mixantir:jarvis-row-ran', onRan);
  t.after(() => window.removeEventListener('mixantir:jarvis-row-ran', onRan));
  s.talk.conversation.open({ focus: true });
  await s.settle();
  await s.type('>north');
  assert.ok(s.rowsShown() > 0);
  const first = s.enter();
  await s.settle();
  assert.equal(first.defaultPrevented, true);
  assert.equal(s.line().value, '>north', 'the line keeps its words');
  assert.deepEqual(s.controls.told, [], 'nothing asked');
  assert.deepEqual(ranRows, [], 'nothing ran');
  assert.equal(s.rows().querySelector('.omnibar-item[aria-selected="true"]')?.querySelector('.omnibar-item-label')?.textContent, 'North up');
  s.enter();
  await s.settle();
  assert.deepEqual(ranRows, ['North up'], 'the chosen row ran');
  assert.equal(s.line().value, '');
  assert.deepEqual(s.controls.told, []);
  // Cmd+Enter and his Send on a command line ask nothing either.
  await s.type('>north');
  s.enter({ metaKey: true });
  s.root.querySelector('.jarvis-talk__send').click();
  await s.settle();
  assert.deepEqual(s.controls.told, []);
  // No row at all: nothing happens, and the note stands.
  await s.type('>xyzzy');
  assert.equal(s.enter().defaultPrevented, true);
  await s.settle();
  assert.deepEqual(s.controls.told, []);
  assert.equal(s.line().value, '>xyzzy');
  assert.match(s.rows().textContent, /No matching command/);
});

test('a sentence typed to Jarvis is not sent to the place service; a short name is', async (t) => {
  const s = setup(t);
  s.talk.conversation.open({ focus: true });
  await s.settle();
  // Each line as it stands after a pause long enough for a lookup (the
  // suggester keeps 500 ms between requests): the lookups' query words.
  const asked = async (...lines) => {
    const before = s.lookups.length;
    for (const line of lines) {
      await s.type(line);
      await wait(300);
    }
    await s.type('');
    return s.lookups.slice(before).map((url) => new URL(url).searchParams.get('q'));
  };
  assert.deepEqual(await asked('paris'), ['paris']);
  assert.deepEqual(await asked('shibuya crossing'), ['shibuya crossing']);
  // Four words that are no question still go out; the fifth word on, the
  // sentence gets the bundled places only.
  const river = 'tell me about the river that runs through this old town'.split(' ');
  assert.deepEqual(await asked(...[4, 5, 6, 11].map((n) => river.slice(0, n).join(' '))), ['tell me about the']);
  assert.deepEqual(await asked('what is the tallest building here', 'what is the tallest building here?'), []);
  assert.deepEqual(await asked('>north up', '> paris'), []);
});
