// The words for an answer that did not come (the lead's point 7): no
// connection is his "unreachable", the vendor's limit his "busy", a missing
// or refused key his "needsKey", a timeout his "slow", everything else (a
// 5xx, a reply of the wrong shape, an empty answer) his "failed". A turn
// asked through his line gives up after 45 s with nothing of the answer
// (his transport's limit), not the chat's 90.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import {
  DAILY_LIMIT,
  WORDS,
  canRetry,
  failureSentence,
} from '../snapshot/shell/words.js';
import {
  CHAT_EVENTS,
  SILENCE_MS,
  createBrain,
  createChatTurn,
} from './brain.js';
import { REACH_URL, mountTalk } from './mount.js';
import { createStoreFace } from './face.js';
import { useJarvisStore } from '../../ui/stores/jarvis.js';
import { bindChatControl } from '../../voice/chatControl.js';
import { createTextChat } from '../../voice/textChat.js';
import { createTestVoiceUi } from '../../testSupport/voiceUi.mjs';
import {
  fakeChatControls,
  fakeTalkWindow,
} from '../../testSupport/jarvisTalkFakes.mjs';

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const timerOf = (win, ms) => [...win.timers].find(([, t]) => t.ms === ms)?.[0];

test(`a turn with nothing of its answer for ${SILENCE_MS / 1000} s is slow, and the chat is stopped`, async () => {
  assert.equal(SILENCE_MS, 45000);
  const win = fakeTalkWindow();
  const silent = fakeChatControls(win);
  const turn = createChatTurn({ window: win, controls: () => silent });
  const result = turn.ask('why is the sky blue');
  const first = timerOf(win, SILENCE_MS);
  assert.ok(first, 'the silence is counted from the question');
  // Something of the answer arrived (a reply round, a map action): counted again.
  win.dispatchEvent(new CustomEvent(CHAT_EVENTS.progress));
  assert.equal(win.timers.has(first), false);
  const second = timerOf(win, SILENCE_MS);
  assert.ok(second);
  win.fire(second);
  assert.deepEqual(await result, { ok: false, code: 'TIMEOUT' });
  assert.equal(failureSentence('TIMEOUT'), WORDS.slow);
  assert.deepEqual(
    silent.told.map((x) => x[0]),
    ['chat-ask', 'chat-stop'],
  );
});

test('NETWORK is "unreachable" only when the server does not answer either; else it failed', async () => {
  const win = fakeTalkWindow();
  const ask = async (reachable) =>
    createChatTurn({
      window: win,
      controls: () => fakeChatControls(win, { code: 'NETWORK' }),
      reachable,
    }).ask('x');
  assert.deepEqual(await ask(async () => true), { ok: false, code: 'ANSWER' });
  assert.deepEqual(await ask(async () => false), {
    ok: false,
    code: 'NETWORK',
  });
  assert.deepEqual(
    await ask(async () => {
      throw new Error('no');
    }),
    { ok: false, code: 'NETWORK' },
  );
  assert.equal(failureSentence('ANSWER'), WORDS.failed);
  assert.equal(failureSentence('NETWORK'), WORDS.unreachable);
  // A stop while the server is asked is a stop.
  const c = new AbortController();
  let answer;
  const pending = createChatTurn({
    window: win,
    controls: () => fakeChatControls(win, { code: 'NETWORK' }),
    reachable: () => new Promise((resolve) => (answer = resolve)),
  }).ask('x', { signal: c.signal });
  await settle(0);
  c.abort();
  answer(true);
  assert.deepEqual(await pending, {
    ok: false,
    stopped: true,
    code: 'STOPPED',
  });
});

// A typed session like the chat's own tests use (src/voice/chatControlView.test.mjs).
function typedSession() {
  const listeners = new Set();
  const session = {
    state: 'idle',
    stops: 0,
    adapter: { getStartOptions: () => ({ textOnly: true }) },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(event) {
      for (const fn of [...listeners]) fn(event);
    },
    setState(state) {
      session.state = state;
      session.emit({ type: 'state', state });
    },
    isActive: () => !['idle', 'error'].includes(session.state),
    start() {
      session.setState('listening');
    },
    stop() {
      session.stops++;
      session.setState('idle');
    },
    sendText: () => true,
  };
  return session;
}
function chatOf(t) {
  const ui = createTestVoiceUi({ panel: true });
  const session = typedSession();
  const control = bindChatControl({ ui, session });
  t.after(() => control.destroy());
  const seen = [];
  const names = ['pending', 'progress', 'reply', 'idle'];
  const on = (name) => (event) =>
    seen.push(
      name !== 'idle'
        ? name
        : `idle:${event.detail.code}${event.detail.limit ? `/${event.detail.limit}` : ''}`,
    );
  const listeners = names.map((name) => [`mixantir:chat-${name}`, on(name)]);
  for (const [type, fn] of listeners) window.addEventListener(type, fn);
  t.after(() => {
    for (const [type, fn] of listeners) window.removeEventListener(type, fn);
  });
  const ask = async (text) => {
    ui.emit('chat-ask', text);
    for (let i = 0; i < 5; i++) await settle(0);
  };
  return { ui, session, seen, ask };
}

test("the chat's failed turns carry the code his words need", async (t) => {
  const cases = [
    [
      'The provider rejected the API key. Check it in Provider Settings.',
      'API_KEY_REJECTED',
      WORDS.needsKey,
    ],
    [
      "The provider refused access for this key. Check the key's project, region or permissions.",
      'ACCESS_DENIED',
      WORDS.needsKey,
    ],
    ['Too many chat requests. Try again in 60 s.', 'RATE_LIMITED', WORDS.busy],
    ['Connection timed out. Try again.', 'TIMEOUT', WORDS.slow],
    ['Could not connect. Try again.', 'NETWORK', WORDS.unreachable],
    ['Reply interrupted. You can try again.', 'ANSWER', WORDS.failed],
  ];
  for (const [detail, code, sentence] of cases) {
    const c = chatOf(t);
    await c.ask('why');
    c.session.emit({ type: 'state', state: 'error', detail });
    assert.deepEqual(c.seen, ['pending', `idle:${code}`], detail);
    assert.equal(failureSentence(code), sentence, code);
  }
  const keyless = chatOf(t);
  await keyless.ask('why');
  keyless.session.emit({
    type: 'state',
    state: 'error',
    detail: 'Needs OPENAI_API_KEY',
    missingKey: true,
  });
  assert.deepEqual(keyless.seen, ['pending', 'idle:API_KEY_MISSING']);
});

test("the day's ceiling is his DAILY_LIMIT: the spent sentence and no Try again; any other throttle is what it was", async () => {
  const win = fakeTalkWindow();
  const ask = (detail) =>
    createChatTurn({
      window: win,
      controls: () => fakeChatControls(win, detail),
    }).ask('x');
  assert.deepEqual(await ask({ code: 'RATE_LIMITED', limit: 'day' }), {
    ok: false,
    code: DAILY_LIMIT,
  });
  assert.equal(failureSentence(DAILY_LIMIT), WORDS.spent);
  assert.equal(canRetry(DAILY_LIMIT), false);
  assert.deepEqual(await ask({ code: 'RATE_LIMITED' }), {
    ok: false,
    code: 'RATE_LIMITED',
  });
  assert.equal(failureSentence('RATE_LIMITED'), WORDS.busy);
  assert.equal(canRetry('RATE_LIMITED'), true);
  // The mark decides, whatever code came with it.
  assert.deepEqual(await ask({ code: 'NETWORK', limit: 'day' }), {
    ok: false,
    code: DAILY_LIMIT,
  });
});

test("the chat's day ceiling reaches his brain as DAILY_LIMIT, through the real chat control", async (t) => {
  const c = chatOf(t);
  const turn = createChatTurn({ window, controls: () => c.ui });
  const result = turn.ask('why');
  for (let i = 0; i < 5; i++) await settle(0);
  c.session.emit({
    type: 'state',
    state: 'error',
    detail: "Today's questions are used up. Ask me again tomorrow.",
    limit: 'day',
  });
  assert.deepEqual(await result, { ok: false, code: DAILY_LIMIT });
  assert.deepEqual(c.seen, ['pending', 'idle:RATE_LIMITED/day']);
  // Without the mark the same throttle stays RATE_LIMITED.
  const plain = chatOf(t);
  await plain.ask('why');
  plain.session.emit({
    type: 'state',
    state: 'error',
    detail: 'Too many chat requests. Try again in 60 s.',
  });
  assert.deepEqual(plain.seen, ['pending', 'idle:RATE_LIMITED']);
});

test('the chat says each time something of the answer arrived; the question itself is not that', async (t) => {
  const c = chatOf(t);
  await c.ask('fly me to tokyo');
  c.session.emit({
    type: 'transcript',
    role: 'user',
    text: 'fly me to tokyo',
    final: true,
  });
  c.session.emit({ type: 'state', state: 'executing' });
  assert.deepEqual(c.seen, ['pending']);
  c.session.emit({ type: 'usage', usage: {} });
  c.session.emit({ type: 'action-call', name: 'fly_to_location' });
  c.session.emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Flying.',
    final: true,
    itemId: 'a',
  });
  c.session.emit({ type: 'completion', status: 'completed' });
  assert.deepEqual(c.seen, [
    'pending',
    'progress',
    'progress',
    'progress',
    'reply',
  ]);
  // After the turn, nothing more.
  c.session.emit({ type: 'usage', usage: {} });
  assert.equal(c.seen.length, 5);
});

test('the mount: a 500 is "I couldn\'t answer that just now."; with the server gone, "I cannot reach the server."', async (t) => {
  for (const [serverAnswers, sentence] of [
    [true, WORDS.failed],
    [false, WORDS.unreachable],
  ]) {
    document.body.replaceChildren();
    setActivePinia(createPinia());
    const store = useJarvisStore();
    store.setPhase('docked');
    const root = document.createElement('section');
    const slot = document.createElement('button');
    document.body.append(root, slot);
    const fetched = [];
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
      fetch: async (url) => {
        fetched.push(String(url));
        if (url === REACH_URL && !serverAnswers)
          throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({}) };
      },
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
      controls: () => fakeChatControls(window, { code: 'NETWORK' }),
      t: (text) => text,
      onLocale: () => () => {},
      entranceRunning: () => false,
      skipEntrance() {},
    });
    t.after(() => talk.dispose());
    window.dispatchEvent(
      new CustomEvent('mixantir:jarvis-ask', {
        detail: { text: 'why is the sky blue' },
      }),
    );
    await settle(30);
    assert.ok(fetched.includes(REACH_URL), 'the server was asked');
    assert.equal(talk.state().turn, 'error');
    assert.equal(
      root.querySelector('.turn-error .status')?.textContent,
      sentence,
    );
    talk.dispose();
  }
});

test("his talk rising folds the History panel without ending the typed turn in flight ('chat-fold')", async (t) => {
  const c = chatOf(t);
  c.ui.emit('chat-button');
  assert.equal(c.ui.state.chat.open, true);
  await c.ask('and what about berlin');
  c.ui.emit('chat-fold');
  assert.equal(c.ui.state.chat.open, false, 'the panel folded');
  assert.equal(c.session.stops, 0, 'the session goes on');
  c.session.emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Bridges.',
    final: true,
    itemId: 'b',
  });
  c.session.emit({ type: 'completion', status: 'completed' });
  assert.deepEqual(c.seen, ['pending', 'progress', 'reply']);
  assert.deepEqual(
    c.ui.chatMessages.map((m) => m.role),
    ['user', 'assistant'],
    'the record is there when History opens again',
  );
});

// A BLIP IS ANSWERED AS A BLIP (2026-12-01). When the server's count of the
// day's questions cannot be read for a moment, the chat route answers 503
// with Retry-After 1 and the body of any failure ({ error }), no "limit" and
// no RATE_LIMITED (server/providers/common/textChat.js). Joined through the
// real pieces (the page's text chat, the chat control, his chat turn and
// brain), that is an answer that did not come, which can be tried again, and
// never his "used up" sentence. No page code changed for it: the 503 already
// read so.
test('a 503 from the chat route (the count busy for a moment) is a failure he may try again, never the spent sentence', async (t) => {
  const listeners = new Set();
  let fetched = 0;
  const session = {
    state: 'idle',
    adapter: { getStartOptions: () => ({ textOnly: true }) },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(event) {
      for (const fn of [...listeners]) fn(event);
    },
    isActive: () => !['idle', 'error'].includes(session.state),
    start: () => chat.start(),
    stop: () => chat.stop(),
    sendText: (text) => chat.sendText(text),
  };
  const chat = createTextChat({
    provider: 'openai',
    emit(event) {
      if (event.type === 'state') session.state = event.state;
      session.emit(event);
    },
    runAction: async () => ({ ok: true }),
    // What the route sends for the busy count, byte for byte.
    fetchImpl: async () => {
      fetched += 1;
      return new Response(
        JSON.stringify({ error: 'Could not connect. Try again.' }),
        {
          status: 503,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Retry-After': '1',
          },
        },
      );
    },
  });
  const ui = createTestVoiceUi({ panel: true });
  const control = bindChatControl({ ui, session });
  t.after(() => {
    control.destroy();
    chat.stop();
  });
  const brain = createBrain({
    resolveLine: null,
    sentence: () => '',
    chat: createChatTurn({
      window,
      controls: () => ui,
      // The app's server answers: the mount's own check would say so.
      reachable: async () => true,
    }),
  });
  const result = await brain.ask([{ role: 'user', content: 'why' }]);
  assert.equal(fetched, 1, 'the route was asked');
  assert.deepEqual(result, { ok: false, code: 'ANSWER' });
  assert.equal(canRetry(result.code), true, 'Try again is offered');
  assert.equal(failureSentence(result.code), WORDS.failed);
  assert.notEqual(failureSentence(result.code), WORDS.spent);
  assert.notEqual(result.code, DAILY_LIMIT);
});
