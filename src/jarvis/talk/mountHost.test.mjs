// The host's own answers around his conversation (src/jarvis/talk/mount.js),
// with his real modules mounted: a hold while the listening key is missing,
// and a change of language that remounts only when closed and idle and
// greets no one twice (SPEC 26.5.3, 27.4.5; the owner's point 4).
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { mountTalk } from './mount.js';
import { createStoreFace } from './face.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { LISTEN_EVENTS } from '../snapshot/shell/conversation.js';

const KEYLESS = {
  enabled: true,
  voice: { engine: 'none', note: 'key not set' },
  listen: { ready: false, note: 'key not set' },
};
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A browser with a microphone and a recorder that makes `types` (none by
 * default here: the test DOM has neither), taken away again after the test.
 */
function recorderMaking(t, types) {
  const had = {
    MediaRecorder: Object.getOwnPropertyDescriptor(window, 'MediaRecorder'),
    mediaDevices: Object.getOwnPropertyDescriptor(
      window.navigator,
      'mediaDevices',
    ),
  };
  Object.defineProperty(window, 'MediaRecorder', {
    configurable: true,
    writable: true,
    value: class {
      static isTypeSupported(type) {
        return types.includes(type);
      }
    },
  });
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [] }) },
  });
  t.after(() => {
    for (const [target, name] of [
      [window, 'MediaRecorder'],
      [window.navigator, 'mediaDevices'],
    ]) {
      if (had[name]) Object.defineProperty(target, name, had[name]);
      else delete target[name];
    }
  });
}

function setup(t, { status = KEYLESS, greetingShown, speaking = false } = {}) {
  document.body.replaceChildren();
  setActivePinia(createPinia());
  const store = useJarvisStore();
  store.setPhase('docked');
  const root = document.createElement('section');
  root.id = 'jarvis-talk';
  const slot = document.createElement('button');
  slot.id = 'jarvis-dock-button';
  document.body.append(root, slot);
  let locale = null;
  const voice = {
    speaking: () => speaking,
    state: () => ({}),
    stop() {},
    play: async () => ({ ok: false }),
  };
  const talk = mountTalk({
    window,
    root,
    slot,
    face: createStoreFace(store),
    store,
    orb: () => null,
    voice,
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    settings: () => ({ jarvis: true }),
    ambience: () => null,
    duck: 0.3,
    status: () => status,
    omnibar: {
      attachLine() {},
      detachLine() {},
      resolveLine: async () => ({ ran: false }),
    },
    controls: () => null,
    t: (text) => text,
    onLocale: (fn) => ((locale = fn), () => (locale = null)),
    entranceRunning: () => false,
    skipEntrance() {},
    ...(greetingShown ? { greetingShown } : {}),
  });
  t.after(() => talk.dispose());
  return {
    store,
    root,
    talk,
    voice,
    changeLocale: () => locale?.(),
    greetings: () => root.querySelectorAll('.greeting').length,
  };
}

test('a hold with the listening key missing opens the talk and says so', async (t) => {
  recorderMaking(t, ['audio/webm;codecs=opus', 'audio/webm']);
  const s = setup(t);
  assert.equal(s.talk.listener, null, 'no listener without the key');
  window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.holdStart));
  await settle();
  assert.equal(s.store.expanded, true, 'the talk opens');
  assert.match(s.root.textContent, /Listening needs the OpenAI key\./);
  window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.holdEnd));
});

// His listener offers talking only where the recorder makes Opus (WebM or
// Ogg); a browser that records only MP4 is never heard, so a missing key
// there is no reason to offer holding or to say the key is all it lacks.
for (const [name, types] of [
  ['records only MP4', ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2']],
  ['has no recorder', null],
])
  test(`a hold with the listening key missing on a browser that ${name}: the host offers nothing and says nothing`, async (t) => {
    if (types) recorderMaking(t, types);
    const s = setup(t);
    assert.equal(s.talk.state().listenReady, false);
    window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.holdStart));
    await settle();
    assert.equal(s.store.expanded, false, 'the talk stays closed');
    assert.doesNotMatch(s.root.textContent, /Listening needs the OpenAI key/);
    window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.holdEnd));
  });

test('a hold with listening ready is the listener’s: the host adds nothing', async (t) => {
  const s = setup(t, {
    status: {
      ...KEYLESS,
      listen: { ready: false, note: 'status unavailable' },
    },
  });
  window.dispatchEvent(new CustomEvent(LISTEN_EVENTS.holdStart));
  await settle();
  assert.doesNotMatch(s.root.textContent, /Listening needs the OpenAI key/);
});

test('a change of language waits while the talk is open, then remounts with no second greeting', async (t) => {
  const s = setup(t);
  const first = s.talk.conversation;
  first.open({ focus: false });
  await settle();
  assert.equal(s.greetings(), 1, 'his greeting once, at the first open');
  s.changeLocale();
  assert.equal(s.talk.conversation, first, 'open: the change waits');
  first.close();
  await settle();
  assert.notEqual(s.talk.conversation, first, 'closed and idle: remounted');
  s.talk.conversation.open({ focus: false });
  await settle();
  assert.equal(s.greetings(), 0, 'no second greeting');
});

test('a change of language waits while the voice still speaks', async (t) => {
  const s = setup(t, { speaking: true });
  const first = s.talk.conversation;
  assert.equal(s.talk.remount(), false);
  assert.equal(s.talk.conversation, first);
});

test('the arrival said his sentence (or an earlier talk spoke): no greeting at all', async (t) => {
  const s = setup(t, { greetingShown: () => true });
  s.talk.conversation.open({ focus: false });
  await settle();
  assert.equal(s.greetings(), 0);
  assert.equal(s.talk.greetingShown(), true);
});
