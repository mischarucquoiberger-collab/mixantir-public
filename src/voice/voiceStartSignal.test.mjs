// The microphone tells the page just before its live conversation starts
// (mixantir:voice-start), so Jarvis stops reading a typed answer: from idle
// and from a typed session alike. No real microphone; the adapter only records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VOICE_START_EVENT, createVoiceCommands } from './sessionCommands.js';
import { CHAT_EVENTS } from '../jarvis/speaker.js';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';

test('the voice start event is the one Jarvis listens for', () => {
  assert.equal(VOICE_START_EVENT, 'mixantir:voice-start');
  assert.equal(CHAT_EVENTS.voice, VOICE_START_EVENT);
});

test('every microphone start tells the page first, the typed-to-voice switch too', async () => {
  const previousWindow = globalThis.window;
  const previousDispatch = globalThis.dispatchEvent;
  const log = [];
  globalThis.window = {};
  // Other events (the app's sound) are not this test's business.
  globalThis.dispatchEvent = (event) => {
    if (event.type === VOICE_START_EVENT) log.push(event.type);
    return true;
  };
  try {
    const ui = createTestVoiceUi();
    ui.remove = () => {};
    let options = {};
    const lifetime = new AbortController();
    const controls = createVoiceCommands({
      runner: async () => ({ ok: true }),
      signal: lifetime.signal,
      createControl: () => ui,
      createSession({ emit }) {
        return {
          start(settings = {}) {
            options = settings;
            log.push(settings.textOnly ? 'start:typed' : 'start:voice');
            emit({ type: 'state', state: 'listening' });
          },
          stop() {
            log.push('stop');
            emit({ type: 'state', state: 'idle' });
          },
          getStartOptions: () => options,
          sendText() {},
          sendMapEvent() {},
        };
      },
    });
    const flush = () => new Promise((done) => setTimeout(done, 0));
    // From idle.
    ui.emit('button');
    await flush();
    assert.deepEqual(log, [VOICE_START_EVENT, 'start:voice']);
    // The mic again ends the live conversation: nothing to tell.
    ui.emit('button');
    await flush();
    assert.deepEqual(log.slice(2), ['stop']);
    // A typed session is on, then the mic is pressed.
    log.length = 0;
    await controls.session.start({ textOnly: true });
    await flush();
    assert.deepEqual(log, ['start:typed'], 'typed chat is not the microphone');
    ui.emit('button');
    await flush();
    assert.deepEqual(log, [
      'start:typed',
      'stop',
      VOICE_START_EVENT,
      'start:voice',
    ]);
    lifetime.abort();
  } finally {
    globalThis.window = previousWindow;
    if (previousDispatch === undefined) delete globalThis.dispatchEvent;
    else globalThis.dispatchEvent = previousDispatch;
  }
});

test('a listener that throws never keeps the microphone from starting', async () => {
  const previousWindow = globalThis.window;
  const previousDispatch = globalThis.dispatchEvent;
  globalThis.window = {};
  globalThis.dispatchEvent = (event) => {
    if (event.type === VOICE_START_EVENT) throw new Error('listener');
    return true;
  };
  try {
    const ui = createTestVoiceUi();
    ui.remove = () => {};
    let starts = 0;
    const lifetime = new AbortController();
    createVoiceCommands({
      runner: async () => ({ ok: true }),
      signal: lifetime.signal,
      createControl: () => ui,
      createSession({ emit }) {
        return {
          start() {
            starts++;
            emit({ type: 'state', state: 'listening' });
          },
          stop() {
            emit({ type: 'state', state: 'idle' });
          },
          sendText() {},
          sendMapEvent() {},
        };
      },
    });
    ui.emit('button');
    await new Promise((done) => setTimeout(done, 0));
    assert.equal(starts, 1);
    lifetime.abort();
  } finally {
    globalThis.window = previousWindow;
    if (previousDispatch === undefined) delete globalThis.dispatchEvent;
    else globalThis.dispatchEvent = previousDispatch;
  }
});
