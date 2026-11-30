// A line typed and sent by Enter goes straight to the chat turn: the bar's
// Enter rule already ran under his line and decided that no row runs. The
// rule (resolveLine, which waits for the place lookup) is for words that
// were heard and for questions sent from elsewhere. The fact is carried from
// the line's Enter to the brain by a mark that never reaches the next
// question (the lead's point 6).
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createBrain, createTypedMark } from './brain.js';
import { mountTalk } from './mount.js';
import { createStoreFace } from './face.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { LISTEN_EVENTS } from '../snapshot/shell/conversation.js';
import { fakeChatControls } from '../../testSupport/jarvisTalkFakes.mjs';

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const asked = (text) => [{ role: 'user', content: text }];

function brainWith(mark) {
  const resolved = [];
  const chatted = [];
  const brain = createBrain({
    resolveLine: async (text) => (resolved.push(text), { ran: false }),
    chat: {
      ask: async (text) => (chatted.push(text), { ok: true, text: 'ok' }),
    },
    sentence: () => '',
    typed: (text) => mark.take(text),
  });
  return { brain, resolved, chatted };
}

test('typed, then heard: the typed line skips the rule, the heard words meet it', async () => {
  const mark = createTypedMark({ setTimeout: () => 0 });
  const { brain, resolved, chatted } = brainWith(mark);
  mark.set('tell me about the river');
  await brain.ask(asked('tell me about the river'));
  assert.deepEqual(resolved, [], 'typed: no rule');
  assert.deepEqual(chatted, ['tell me about the river']);
  // The same words heard next: the mark is gone, the rule runs.
  await brain.ask(asked('tell me about the river'));
  assert.deepEqual(resolved, ['tell me about the river'], 'heard: the rule');
  assert.equal(chatted.length, 2);
});

test('a mark is for its own words only, and is gone after one ask', async () => {
  const mark = createTypedMark({ setTimeout: () => 0 });
  const { brain, resolved } = brainWith(mark);
  mark.set('paris');
  await brain.ask(asked('berlin'));
  assert.deepEqual(resolved, ['berlin'], 'other words meet the rule');
  await brain.ask(asked('paris'));
  assert.deepEqual(
    resolved,
    ['berlin', 'paris'],
    'the mark went with that ask',
  );
});

test('a mark no ask took is gone at the next turn of the event loop', async () => {
  const mark = createTypedMark(globalThis);
  mark.set('paris');
  await settle(0);
  assert.equal(mark.take('paris'), false);
  mark.set('');
  assert.equal(mark.take(''), false, 'empty words are never typed');
});

function mountWith(t, { omnibarTakes = () => false } = {}) {
  document.body.replaceChildren();
  setActivePinia(createPinia());
  const store = useJarvisStore();
  store.setPhase('docked');
  const root = document.createElement('section');
  root.id = 'jarvis-talk';
  const slot = document.createElement('button');
  document.body.append(root, slot);
  const resolved = [];
  const controls = fakeChatControls(window, { answer: 'The Seine.' });
  let takeEnter = null;
  const talk = mountTalk({
    window,
    root,
    slot,
    face: createStoreFace(store),
    store,
    orb: () => null,
    voice: {
      speaking: () => false,
      state: () => ({}),
      stop() {},
      play: async () => ({ ok: false }),
    },
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    settings: () => ({ jarvis: true }),
    ambience: () => null,
    duck: 0.3,
    status: () => ({
      enabled: true,
      voice: { engine: 'none' },
      listen: { ready: false, note: 'key not set' },
    }),
    omnibar: {
      // The bar's engine: its capture listener on the root runs first and
      // takes Enter when a row runs (Omnibar.vue onLineKeydown).
      attachLine({ line, root: r }) {
        takeEnter = (event) => {
          if (
            event.target === line &&
            event.key === 'Enter' &&
            omnibarTakes(line.value)
          ) {
            event.preventDefault();
            event.stopPropagation();
            line.value = '';
          }
        };
        r.addEventListener('keydown', takeEnter, true);
      },
      detachLine() {
        root.removeEventListener('keydown', takeEnter, true);
      },
      resolveLine: async (text) => (resolved.push(text), { ran: false }),
    },
    controls: () => controls,
    t: (text) => text,
    onLocale: () => () => {},
    entranceRunning: () => false,
    skipEntrance() {},
  });
  t.after(() => talk.dispose());
  const line = () => talk.conversation.line;
  const typeAndEnter = (text) => {
    line().value = text;
    line().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  return { talk, store, resolved, controls, typeAndEnter };
}

test('the mount: Enter under his line asks the chat at once; heard words after it meet the rule', async (t) => {
  const s = mountWith(t);
  s.talk.conversation.open({ focus: true });
  s.typeAndEnter('tell me about the river');
  await settle();
  assert.deepEqual(s.resolved, [], 'typed and sent by Enter: no rule');
  assert.deepEqual(
    s.controls.told.filter((x) => x[0] === 'chat-ask'),
    [['chat-ask', 'tell me about the river']],
  );
  window.dispatchEvent(
    new CustomEvent(LISTEN_EVENTS.heard, {
      detail: { text: 'tell me about the river' },
    }),
  );
  await settle();
  assert.deepEqual(
    s.resolved,
    ['tell me about the river'],
    'heard: the rule runs',
  );
});

test('the mount: an Enter the bar took for a row leaves no mark behind', async (t) => {
  const s = mountWith(t, { omnibarTakes: (text) => text === 'paris' });
  s.talk.conversation.open({ focus: true });
  s.typeAndEnter('paris');
  await settle();
  assert.equal(
    s.talk.state().history,
    0,
    'the row ran; his line asked nothing',
  );
  // A question sent from elsewhere with the same words meets the rule.
  window.dispatchEvent(
    new CustomEvent('mixantir:jarvis-ask', { detail: { text: 'paris' } }),
  );
  await settle();
  assert.deepEqual(s.resolved, ['paris']);
});
