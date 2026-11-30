// The live conversation while his talk has the bar's place (SPEC 27.6.2):
// its state is the one line in the rows' place, a failure to start is one
// plain sentence in his exchange, and no face of the old voice control
// (the voice panel, its preview, the error tray) shows by itself. The voice
// Settings opened from the History panel stay; with Jarvis off the old bar
// shows its panel as before.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia, setActivePinia } from 'pinia';
import { mountVoiceView } from '../../testSupport/voiceView.mjs';
import { createVoiceControl } from '../../voice/control.js';
import { createManualVoicePanel } from '../../voice/panel/manualPanel.js';
import { useVoiceStore } from '../../ui/stores/voice.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { setJarvisEnabledForTests } from '../enabled.js';
import { mountTalk } from './mount.js';
import { createStoreFace } from './face.js';

const $ = (selector) => document.querySelector(selector);
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

// The real presenter and its manual panel, as sessionCommands.js binds them:
// a live start selects the preview (startVoice), a failure sets the tray.
function voiceControl(t, pinia, { talk = 'mounted' } = {}) {
  setJarvisEnabledForTests(true);
  t.after(() => setJarvisEnabledForTests(null));
  const jarvis = useJarvisStore(pinia);
  jarvis.setPhase('docked');
  jarvis.setTalk(talk);
  const ui = createVoiceControl({ panel: true, store: useVoiceStore(pinia) });
  const panel = createManualVoicePanel({
    ui,
    getPreviewEnabled: () => true,
    copy: {
      previewEmpty: 'Voice replies appear here.',
      previewDisabled: 'Off',
    },
  });
  t.after(() => {
    panel.destroy();
    ui.remove();
  });
  const start = () => {
    panel.select('preview');
    ui.update('root', { status: 'connecting', assistantMode: 'voice' });
  };
  const fail = () => {
    ui.update('root', { status: 'error', assistantMode: 'idle' });
    ui.update('error', {
      text: 'Needs OPENAI_API_KEY — add it in Provider Settings',
      missingKey: true,
      typed: false,
    });
  };
  return { ui, panel, jarvis, start, fail };
}
const panelShown = () => {
  const node = $('#gev-voice-panel');
  return Boolean(node && !node.hidden);
};

test('with his talk mounted, a live conversation starting, running and failing shows no voice panel and no tray', async (t) => {
  const view = mountVoiceView(t);
  const { start, fail, ui } = voiceControl(t, view.pinia);
  start();
  await view.settle();
  assert.equal(
    ui.state.voicePanel.hidden,
    false,
    'the presenter opened its preview, as it does for the old bar',
  );
  assert.ok($('#gev-voice-panel'), 'the panel stays in the document');
  assert.equal(panelShown(), false, 'connecting: no voice panel over his talk');
  ui.update('root', { status: 'listening', speaker: 'ai' });
  ui.update('mini', { user: 'hello', assistant: 'Hello.' });
  await view.settle();
  assert.equal(panelShown(), false, 'running: no preview');
  fail();
  await view.settle();
  assert.equal(panelShown(), false, 'failed: no voice panel');
  assert.equal(
    $('.gev-voice-error-tray'),
    null,
    'failed: no tray; his talk says it',
  );
});

test('with his talk mounted, the voice Settings opened from the History panel still show', async (t) => {
  const view = mountVoiceView(t);
  const { panel } = voiceControl(t, view.pinia);
  panel.select('settings');
  await view.settle();
  assert.equal(panelShown(), true);
  assert.equal($('#gev-voice-settings-panel').hidden, false);
});

test('with the old bar (the talk not mounted), the live conversation shows its panel and tray as before', async (t) => {
  const view = mountVoiceView(t);
  const { start, fail } = voiceControl(t, view.pinia, { talk: 'failed' });
  start();
  await view.settle();
  assert.equal(
    panelShown(),
    true,
    'the preview opens with the live conversation',
  );
  fail();
  await view.settle();
  assert.ok($('.gev-voice-error-tray'), 'the old tray says the failure');
});

// The mount: the voice store's view as the talk reads it.
function talkSetup(t) {
  document.body.replaceChildren();
  setActivePinia(createPinia());
  const store = useJarvisStore();
  store.setPhase('docked');
  const root = document.createElement('section');
  root.id = 'jarvis-talk';
  const slot = document.createElement('button');
  slot.id = 'jarvis-dock-button';
  document.body.append(root, slot);
  let view = {
    root: { status: 'idle', assistantMode: 'idle', speaker: 'idle' },
    error: { text: '', typed: false, missingKey: false },
    chat: { open: false },
  };
  let changed = () => {};
  const emitted = [];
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
      listen: { ready: false },
    }),
    omnibar: {
      attachLine() {},
      detachLine() {},
      resolveLine: async () => ({ ran: false }),
    },
    controls: () => ({ emit: (name) => emitted.push(name) }),
    voiceView: () => view,
    watchVoice: (fn) => ((changed = fn), () => (changed = () => {})),
    t: (text) => text,
    onLocale: () => () => {},
    entranceRunning: () => false,
    skipEntrance() {},
  });
  t.after(() => talk.dispose());
  const set = (root, error = {}) => {
    view = {
      ...view,
      root: { ...view.root, ...root },
      error: { ...view.error, ...error },
    };
    changed();
  };
  const notes = () =>
    [...root.querySelectorAll('.turn-note')].map((n) => n.textContent.trim());
  return { store, root, talk, set, emitted, notes };
}

test('a live conversation that fails to start says one plain sentence in his exchange and leaves nothing of it', async (t) => {
  const s = talkSetup(t);
  s.set({ status: 'connecting', assistantMode: 'voice' });
  await settle();
  assert.equal(s.talk.live(), true);
  assert.match(s.root.textContent, /Live conversation\. Escape ends it\./);
  // The token refused for a missing key: the session falls to error.
  s.set(
    { status: 'error', assistantMode: 'idle' },
    { missingKey: true, text: 'Needs OPENAI_API_KEY' },
  );
  s.set({}, { missingKey: true });
  await settle();
  assert.equal(s.talk.live(), false);
  assert.doesNotMatch(
    s.root.textContent,
    /Live conversation/,
    'the line is gone',
  );
  assert.deepEqual(
    s.notes(),
    ['Listening needs the OpenAI key.'],
    'one sentence, said once',
  );
  assert.ok(
    s.emitted.includes('settings-close'),
    'the voice control is put to rest (its panel closed, its error over)',
  );
  assert.equal(s.store.expanded, true, 'his talk stays open to say it');
});

test('a microphone that is refused or missing is said in his words; a typed fault is not the live conversation’s', async (t) => {
  const s = talkSetup(t);
  s.set({ status: 'connecting', assistantMode: 'voice' });
  s.set(
    { status: 'error', assistantMode: 'idle' },
    { text: 'Realtime connection: Permission denied' },
  );
  await settle();
  s.set({ status: 'idle' }, { text: '' });
  s.set({ status: 'connecting', assistantMode: 'voice' });
  s.set(
    { status: 'error', assistantMode: 'idle' },
    { text: 'Realtime connection: Requested device not found' },
  );
  await settle();
  s.set({ status: 'idle' }, { text: '' });
  // A typed turn's fault is his exchange's own (brain.js), not said twice.
  s.set(
    { status: 'error' },
    { typed: true, text: 'Could not connect. Try again.' },
  );
  await settle();
  assert.deepEqual(s.notes(), [
    'The microphone is not allowed. Allow it in System Settings, Privacy & Security, Microphone.',
    'No microphone was found.',
  ]);
});

test("while his talk has the bar's place, the old bar's listening pulse draws no frame around his text buttons", () => {
  const css = readFileSync(
    new URL('../../ui/styles/jarvis.css', import.meta.url),
    'utf8',
  );
  // omnibar-dock.css pulses the control's border while voice is live; an
  // animation outweighs the reset of the border, so the reset stops it too,
  // one attribute more specific than the pulse's rule.
  assert.match(
    css,
    /&\[data-jarvis-talk\] #command-dock > #gev-voice-control\[data-assistant-mode\] \{\s*animation: none;/,
  );
});
