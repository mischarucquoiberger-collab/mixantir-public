import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { WORDS } from '../snapshot/shell/words.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { createStoreFace } from './face.js';
import { TALK_WORDS, rowSentence, wordsFor } from './words.js';
import { hostYields } from './yields.js';
import { createBrain, createChatTurn, lastQuestion } from './brain.js';
import {
  fakeChatControls,
  fakeTalkWindow,
} from '../../testSupport/jarvisTalkFakes.mjs';

const t = (text, values) =>
  text.replace(/\{(\w+)\}/g, (_, k) => values?.[k] ?? '');

test('words: every key of his WORDS, and none he lacks', () => {
  assert.deepEqual(Object.keys(TALK_WORDS).sort(), Object.keys(WORDS).sort());
  const words = wordsFor(t);
  for (const key of Object.keys(WORDS))
    assert.equal(typeof words[key], 'string', key);
  assert.equal(
    words.lineHint,
    'Places, layers, > commands. Hold the space bar or the orb to talk.',
  );
  assert.equal(
    words.lineHintTouch,
    'Places, layers, > commands. Hold the orb to talk.',
  );
});

test('words: a row that ran says one short sentence', () => {
  assert.equal(
    rowSentence(t, { kind: 'place', label: 'Paris' }),
    'Flying to Paris.',
  );
  assert.equal(
    rowSentence(t, { kind: 'layer', label: 'Noir on.' }),
    'Done: Noir on.',
  );
});

test('face: fields read live, setters pass through, one call per changed group', () => {
  setActivePinia(createPinia());
  const store = useJarvisStore();
  const face = createStoreFace(store);
  const seen = [];
  const off = face.subscribe((f, change) => seen.push([change, f.phase]));
  store.setPhase('docked');
  face.setExpanded(true);
  face.setCaption('Hello there', 1);
  face.setVoice('openai', 'n');
  face.setMood('thinking');
  face.setVeil(true, 10);
  assert.equal(face.expanded, true);
  assert.equal(face.captionWords, 1);
  assert.deepEqual(
    seen.map((s) => s[0]),
    ['phase', 'expanded', 'caption', 'voice', 'mood', 'veil'],
  );
  off();
  store.setMood('idle');
  assert.equal(seen.length, 6, 'off stops the calls');
});

function key(k, extra = {}) {
  return {
    type: 'keydown',
    key: k,
    target: { nodeType: 1, tagName: 'BODY' },
    ...extra,
  };
}
function doc({ classes = [], dialog = null, welcome = null } = {}) {
  return {
    body: { classList: { contains: (n) => classes.includes(n) } },
    querySelector: (sel) => (sel.startsWith('dialog') ? dialog : null),
    getElementById: (id) => (id === 'first-run-launcher' ? welcome : null),
  };
}

test('yields: the app\'s shortcuts with the talk closed, "/" and the space bar are his', () => {
  const d = doc();
  for (const k of ['1', '6', 'h', 'H', 'o', 'v', 'f', 'd', 'c'])
    assert.equal(hostYields(key(k), { document: d, talkOpen: false }), true, k);
  for (const k of ['/', ' '])
    assert.equal(
      hostYields(key(k), { document: d, talkOpen: false }),
      false,
      k,
    );
  assert.equal(
    hostYields(key('k', { metaKey: true }), { document: d, talkOpen: false }),
    false,
    'Cmd+K is his',
  );
  assert.equal(
    hostYields(key('Escape'), { document: d, talkOpen: false }),
    false,
  );
  assert.equal(
    hostYields(key('h'), { document: d, talkOpen: true }),
    false,
    'open, a letter types',
  );
});

test("yields: a surface that owns the screen takes every key (the camera theater's F, +, -, 0, arrows, Escape)", () => {
  const theater = doc({ dialog: { id: 'cctv-theater' } });
  for (const k of [
    'f',
    'F',
    '+',
    '-',
    '0',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Escape',
    '/',
    ' ',
  ])
    for (const talkOpen of [false, true])
      assert.equal(
        hostYields(key(k), { document: theater, talkOpen }),
        true,
        k,
      );
  for (const cls of [
    'cockpit-mode',
    'scene-playback-mode',
    'recording-mode',
    'ui-clean-view',
    'stories-mode',
    'mobile-shell',
  ])
    assert.equal(
      hostYields(key('/'), {
        document: doc({ classes: [cls] }),
        talkOpen: false,
      }),
      true,
      cls,
    );
  assert.equal(
    hostYields(key('/'), {
      document: doc({ welcome: { hidden: false } }),
      talkOpen: false,
    }),
    true,
  );
  assert.equal(
    hostYields(
      { type: 'pointerdown', target: null },
      { document: theater, talkOpen: true },
    ),
    true,
  );
});

test("yields: the app's text fields keep their keys; his line does not count as one", () => {
  const field = { nodeType: 1, tagName: 'INPUT', type: 'text' };
  const line = { nodeType: 1, tagName: 'TEXTAREA' };
  const root = { contains: (n) => n === line };
  assert.equal(
    hostYields(key(' ', { target: field }), {
      document: doc(),
      talkRoot: root,
      talkOpen: true,
    }),
    true,
  );
  assert.equal(
    hostYields(key('a', { target: line }), {
      document: doc(),
      talkRoot: root,
      talkOpen: true,
    }),
    false,
  );
  assert.equal(
    hostYields(
      { type: 'pointerdown', target: { nodeType: 1, tagName: 'DIV' } },
      { document: doc(), talkOpen: true },
    ),
    false,
  );
});

test('brain: a row that ran answers with its sentence; the chat is not asked', async () => {
  let asked = 0;
  const brain = createBrain({
    resolveLine: async () => ({
      ran: true,
      kind: 'place',
      label: 'Paris',
      done: Promise.resolve(true),
    }),
    chat: { ask: async () => (asked++, { ok: true, text: 'no' }) },
    sentence: (row) => rowSentence(t, row),
  });
  assert.deepEqual(await brain.ask([{ role: 'user', content: 'paris' }]), {
    ok: true,
    text: 'Flying to Paris.',
  });
  assert.equal(asked, 0);
});

test("brain: a row's sentence is built from its subject, the label only when it has none", async () => {
  // resolveLine's answers for real rows of the engine: the label holds the
  // row's own verb, the subject the place's, layer's or command's own name.
  const answers = [
    [
      { kind: 'place', label: 'Go to Paris', subject: 'Paris' },
      'Flying to Paris.',
    ],
    [
      { kind: 'layer', label: 'Show Flights', subject: 'Flights' },
      'Done: Flights.',
    ],
    [
      { kind: 'command', label: 'North up', subject: 'North up' },
      'Done: North up.',
    ],
    [{ kind: 'plan', label: 'Noir look', subject: 'Noir' }, 'Done: Noir.'],
    [{ kind: 'place', label: 'Tokyo' }, 'Flying to Tokyo.'],
  ];
  for (const [row, said] of answers) {
    const brain = createBrain({
      resolveLine: async () => ({
        ran: true,
        ...row,
        done: Promise.resolve(true),
      }),
      chat: { ask: async () => ({ ok: true, text: 'no' }) },
      sentence: (r) => rowSentence(t, r),
    });
    assert.deepEqual(
      await brain.ask([{ role: 'user', content: 'x' }]),
      { ok: true, text: said },
      row.label,
    );
  }
});

test('brain: otherwise the chat turn answers, and an abort is STOPPED', async () => {
  const win = fakeTalkWindow();
  const controls = fakeChatControls(win, { answer: 'The Seine.' });
  const brain = createBrain({
    resolveLine: async () => ({ ran: false }),
    chat: createChatTurn({ window: win, controls: () => controls }),
    sentence: () => '',
  });
  assert.deepEqual(
    await brain.ask([{ role: 'user', content: 'what is here' }]),
    { ok: true, text: 'The Seine.' },
  );
  assert.deepEqual(controls.told[0], ['chat-ask', 'what is here']);
  const aborted = createBrain({
    resolveLine: async (_t, { signal }) => {
      const e = new Error('a');
      e.name = 'AbortError';
      if (signal.aborted) throw e;
      return { ran: false };
    },
    chat: { ask: async () => ({ ok: true, text: 'x' }) },
    sentence: () => '',
  });
  const c = new AbortController();
  c.abort();
  assert.deepEqual(
    await aborted.ask([{ role: 'user', content: 'x' }], { signal: c.signal }),
    { ok: false, stopped: true, code: 'STOPPED' },
  );
});

test('chat turn: its end carries his code; the abort stops it once; a refused turn says so', async () => {
  const win = fakeTalkWindow();
  const missing = createChatTurn({
    window: win,
    controls: () => fakeChatControls(win, { code: 'API_KEY_MISSING' }),
  });
  assert.deepEqual(await missing.ask('x'), {
    ok: false,
    code: 'API_KEY_MISSING',
  });
  const silent = fakeChatControls(win);
  const turn = createChatTurn({ window: win, controls: () => silent });
  const c = new AbortController();
  const asked = turn.ask('slow', { signal: c.signal });
  c.abort();
  assert.deepEqual(await asked, { ok: false, stopped: true, code: 'STOPPED' });
  assert.deepEqual(
    silent.told.map((x) => x[0]),
    ['chat-ask', 'chat-stop'],
  );
  const refused = createChatTurn({
    window: win,
    controls: () => fakeChatControls(win, { take: false }),
  });
  assert.deepEqual(await refused.ask('x'), { ok: false, code: 'RATE_LIMITED' });
  const none = createChatTurn({ window: win, controls: () => null });
  assert.deepEqual(await none.ask('x'), { ok: false, code: 'NETWORK' });
  assert.equal(
    lastQuestion([
      { role: 'user', content: ' a ' },
      { role: 'assistant', content: 'b' },
    ]),
    'a',
  );
});
