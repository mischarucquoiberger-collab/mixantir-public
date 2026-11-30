// The talk in the app is a visit, and one conversation is on screen:
// - once an answer's last word is shown (or its error) with the line empty,
//   the line lets go of the focus, so his own rule folds the talk six
//   seconds later; a line that holds text keeps it (the lead's point 5);
// - his talk rising folds the History panel, the panel opening folds his
//   talk (the lead's rule for point 2);
// - a key typed into one of the app's own fields during the arrival stays
//   in that field (his gestures ask the host's yields there; point 1).
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { mountTalk } from './mount.js';
import { createStoreFace } from './face.js';
import { hostYields } from './yields.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { fakeChatControls } from '../../testSupport/jarvisTalkFakes.mjs';

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) return false;
    await settle(20);
  }
  return true;
}

function setup(
  t,
  { controls, view = null, entranceRunning = () => false } = {},
) {
  document.body.replaceChildren();
  setActivePinia(createPinia());
  const store = useJarvisStore();
  store.setPhase('docked');
  const root = document.createElement('section');
  root.id = 'jarvis-talk';
  const slot = document.createElement('button');
  document.body.append(root, slot);
  let watcher = () => {};
  const skips = [];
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
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    settings: () => ({ jarvis: true }),
    ambience: () => null,
    duck: 0.3,
    status: () => ({
      enabled: true,
      voice: { engine: 'none' },
      listen: { ready: false, note: 'key not set' },
    }),
    omnibar: {
      attachLine() {},
      detachLine() {},
      resolveLine: async () => ({ ran: false }),
    },
    controls: () => controls,
    voiceView: () => view?.(),
    watchVoice: (fn) => ((watcher = fn), () => (watcher = () => {})),
    t: (text) => text,
    onLocale: () => () => {},
    entranceRunning,
    skipEntrance: () => skips.push(1),
  });
  t.after(() => talk.dispose());
  const line = () => talk.conversation.line;
  const send = (text) => {
    line().value = text;
    line().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  return {
    talk,
    store,
    root,
    line,
    send,
    skips,
    voiceChanged: () => watcher(),
  };
}

test('an error shown with the line empty: the line lets go of the focus', async (t) => {
  const s = setup(t, {
    controls: fakeChatControls(window, { code: 'API_KEY_MISSING' }),
  });
  s.talk.conversation.open({ focus: true });
  assert.equal(document.activeElement, s.line());
  s.send('why is the sky blue');
  assert.ok(await until(() => s.talk.state().turn === 'error'));
  await settle();
  assert.notEqual(document.activeElement, s.line(), 'focus let go');
  assert.equal(
    s.talk.state().open,
    true,
    'still open: his rule folds it later',
  );
});

test('an answer shown to its last word with the line empty: the line lets go of the focus', async (t) => {
  const s = setup(t, {
    controls: fakeChatControls(window, { answer: 'Rayleigh.' }),
  });
  s.talk.conversation.open({ focus: true });
  s.send('why is the sky blue');
  assert.ok(
    await until(() => s.talk.state().turn === 'done', 8000),
    'the answer was shown',
  );
  await settle();
  assert.notEqual(document.activeElement, s.line());
});

test('a line that holds text keeps its focus when the answer ends', async (t) => {
  const s = setup(t, {
    controls: fakeChatControls(window, { code: 'API_KEY_MISSING' }),
  });
  s.talk.conversation.open({ focus: true });
  s.send('why is the sky blue');
  s.line().value = 'and the sea';
  assert.ok(await until(() => s.talk.state().turn === 'error'));
  await settle();
  assert.equal(document.activeElement, s.line());
});

test('one conversation on screen: his talk rising folds the History panel', async (t) => {
  let open = true;
  const controls = fakeChatControls(window, { answer: 'Lakes.' });
  const s = setup(t, { controls, view: () => ({ chat: { open }, root: {} }) });
  window.dispatchEvent(
    new CustomEvent('mixantir:jarvis-ask', { detail: { text: 'and berlin' } }),
  );
  await settle();
  assert.equal(s.store.expanded, true);
  const told = controls.told.map((x) => x[0]);
  assert.ok(told.includes('chat-fold'), 'the panel folds');
  assert.ok(!told.includes('chat-close'), 'not closed: the typed turn goes on');
  assert.ok(told.indexOf('chat-fold') < told.indexOf('chat-ask'));
  open = false;
});

test('one conversation on screen: the History panel opening folds his talk', async (t) => {
  let open = false;
  const s = setup(t, {
    controls: fakeChatControls(window, {}),
    view: () => ({ chat: { open }, root: {} }),
  });
  s.talk.conversation.open({ focus: false });
  assert.equal(s.store.expanded, true);
  open = true;
  s.voiceChanged();
  assert.equal(s.store.expanded, false);
  assert.equal(s.talk.state().open, false);
});

test("during the arrival a letter typed into the app's own field stays in that field", async (t) => {
  const s = setup(t, { entranceRunning: () => true });
  const field = document.createElement('input');
  field.id = 'location-search';
  document.body.append(field);
  field.focus();
  const typed = new KeyboardEvent('keydown', {
    key: 'p',
    bubbles: true,
    cancelable: true,
  });
  field.dispatchEvent(typed);
  assert.equal(typed.defaultPrevented, false, 'the field keeps its letter');
  assert.equal(s.skips.length, 0, 'the arrival goes on');
  assert.equal(s.talk.state().open, false, 'nothing opens');
  // A letter typed anywhere else during the arrival ends it and opens his line.
  field.blur();
  const loose = new KeyboardEvent('keydown', {
    key: 'p',
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(loose);
  assert.equal(loose.defaultPrevented, true);
  assert.equal(s.skips.length, 1);
  assert.equal(s.talk.state().line, 'p');
});

test("yields: during the arrival or not, the app's text fields are the app's", () => {
  const doc = {
    body: { classList: { contains: () => false } },
    querySelector: () => null,
    getElementById: () => null,
  };
  const line = { nodeType: 1, tagName: 'TEXTAREA' };
  const talkRoot = { contains: (n) => n === line };
  for (const target of [
    { nodeType: 1, tagName: 'INPUT', type: 'search' },
    { nodeType: 1, tagName: 'INPUT', type: 'text' },
    { nodeType: 1, tagName: 'TEXTAREA' },
    { nodeType: 1, tagName: 'DIV', isContentEditable: true },
  ])
    for (const talkOpen of [false, true])
      for (const key of ['p', '/', ' ', 'Enter'])
        assert.equal(
          hostYields(
            { type: 'keydown', key, target },
            { document: doc, talkRoot, talkOpen },
          ),
          true,
          `${target.tagName} ${key} ${talkOpen}`,
        );
});
