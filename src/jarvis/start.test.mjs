// Jarvis's start on the page (SPEC 24.2): the status read once, the clip
// asked early, the app-shown rule, the mark, the body's class and phase,
// skip by a press or a key, the orb following the store, and dispose().
// A fake fetch answers every request; nothing reaches a network.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import {
  ORB_GIVE_UP_MS,
  ORB_HEALTH_MS,
  READY_WAIT_MS,
  STATUS_GRACE_MS,
  WATCHDOG_MS,
  appShown,
  startJarvis,
} from './start.js';
import { createSpeaker } from './speaker.js';
import { setJarvisEnabledForTests } from './enabled.js';
import { GREETING, JARVIS_TIMES } from './timeline.js';
import { useJarvisStore } from '../ui/stores/jarvis.js';
import {
  deferred,
  fakeAmbience,
  fakeClock,
  fakeOrb,
  fakeVoice,
  flush,
  greetingClip,
} from '../testSupport/jarvisFakes.mjs';

const T = JARVIS_TIMES;

function json(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const STATUS = {
  enabled: true,
  voice: { engine: 'elevenlabs', note: '' },
  brain: { ready: true, note: '' },
  greeting: { text: GREETING, ready: true },
  budget: { day: '2026-11-30', chars: 0, limit: 20000 },
};

function setup(t, options = {}) {
  document.body.replaceChildren();
  document.body.className = '';
  document.body.removeAttribute('data-jarvis');
  document.documentElement.removeAttribute('data-mx-shell');
  document.documentElement.removeAttribute('data-mx-handoff');
  const loading = document.createElement('div');
  loading.id = 'loading-screen';
  document.body.append(loading);
  setActivePinia(createPinia());
  const store = useJarvisStore();
  const clock = fakeClock();
  const requests = [];
  const orbs = [];
  const voices = [];
  const ambience = fakeAmbience();
  const status = options.status === undefined ? STATUS : options.status;
  const fetch = async (url) => {
    requests.push(url);
    if (url === '/api/jarvis/status') {
      if (options.statusLater) await options.statusLater;
      if (status instanceof Error) throw status;
      return json(status, options.statusCode || 200);
    }
    if (url === '/api/jarvis/greeting')
      return options.greeting || json(greetingClip(GREETING));
    return json({}, 404);
  };
  const handle = startJarvis({
    // The owner's talk has its own tests (src/jarvis/talk/); here the bar's
    // place is left as it is unless a test mounts a talk.
    mountTalk: options.mountTalk ?? null,
    window: options.window || window,
    document,
    store,
    createOrb: ({ document: doc }) => {
      // Like the real frame, its waits end when it is disposed.
      const waits = new Set();
      const orb = fakeOrb({
        ...options.orbOptions,
        dock: (rect, ms) =>
          new Promise((resolve) => {
            const id = clock.setTimeout(() => {
              waits.delete(id);
              resolve();
            }, ms);
            waits.add(id);
          }),
      });
      const dispose = orb.dispose;
      orb.dispose = () => {
        for (const id of waits) clock.clearTimeout(id);
        waits.clear();
        dispose();
      };
      orb.element = doc.createElement('div');
      orb.element.id = 'fake-orb';
      orbs.push(orb);
      return orb;
    },
    createVoice: () => {
      const voice = fakeVoice(clock, options.voiceOptions);
      voices.push(voice);
      return voice;
    },
    getAmbience: () => ambience,
    fetch,
    settings: options.settings || (() => ({ jarvis: true })),
    clock,
    ...(options.createSpeaker ? { createSpeaker: options.createSpeaker } : {}),
    ...(options.entranceImpl ? { entranceImpl: options.entranceImpl } : {}),
  });
  t.after(() => handle.dispose());
  const show = () => loading.classList.add('hidden');
  return { store, clock, requests, orbs, voices, ambience, handle, show };
}

test('the app is shown by the rule of warmAppShown', () => {
  const doc = document.implementation.createHTMLDocument('x');
  assert.equal(appShown(doc), true, 'no loading screen, no opening');
  const loading = doc.createElement('div');
  loading.id = 'loading-screen';
  doc.body.append(loading);
  assert.equal(appShown(doc), false);
  loading.classList.add('hidden');
  assert.equal(appShown(doc), true);
  const intro = doc.createElement('div');
  intro.id = 'mx-intro';
  doc.body.append(intro);
  assert.equal(appShown(doc), false, 'an opening over the page');
  doc.documentElement.setAttribute('data-mx-shell', 'overlay');
  assert.equal(appShown(doc), false, "the Mac app's launch window");
  doc.documentElement.setAttribute('data-mx-handoff', 'go');
  assert.equal(appShown(doc), true, 'the shell hands over');
  doc.documentElement.removeAttribute('data-mx-handoff');
  doc.documentElement.setAttribute('data-mx-shell', 'gone');
  assert.equal(appShown(doc), true, "the shell's opening is gone");
  assert.equal(appShown(null), false);
});

test('switched off, nothing starts and nothing is asked', async (t) => {
  setJarvisEnabledForTests(false);
  try {
    const { store, requests, orbs } = setup(t);
    await flush();
    assert.equal(store.phase, 'off');
    assert.deepEqual(requests, []);
    assert.deepEqual(orbs, []);
    assert.equal(document.body.hasAttribute('data-jarvis'), false);
  } finally {
    setJarvisEnabledForTests(null);
  }
});

test('the server says no: off, the bar as today', async (t) => {
  for (const [name, options] of [
    ['enabled false', { status: { ...STATUS, enabled: false } }],
  ]) {
    const { store, clock, requests, orbs, show } = setup(t, options);
    await flush();
    assert.equal(store.phase, 'off', name);
    assert.deepEqual(requests, ['/api/jarvis/status'], `${name}: no greeting`);
    show();
    await clock.advance(20000);
    assert.deepEqual(orbs, [], `${name}: no orb`);
    assert.equal(document.body.hasAttribute('data-jarvis'), false);
    assert.equal(document.body.classList.contains('jarvis-mode'), false);
  }
});

// SPEC 26.5.2: only the server's own "no" turns Jarvis off; a status that
// fails leaves him on, with no voice, no greeting asked and no listening.
test('a status that fails: Jarvis stays, quiet', async (t) => {
  for (const [name, options] of [
    ['an error', { status: new Error('offline') }],
    ['a 404', { status: { error: 'not found' }, statusCode: 404 }],
  ]) {
    const { store, clock, requests, orbs, show, handle } = setup(t, options);
    await flush();
    assert.equal(store.phase, 'waiting', name);
    assert.equal(store.voice, 'none', `${name}: no voice`);
    assert.deepEqual(requests, ['/api/jarvis/status'], `${name}: no greeting`);
    assert.equal(await handle.decided, true, `${name}: decided on`);
    show();
    await clock.advance(30000);
    assert.equal(orbs.length, 1, `${name}: the orb is made`);
    assert.equal(store.phase, 'docked', `${name}: docked`);
    assert.equal(document.body.dataset.jarvis, 'docked');
    handle.dispose();
  }
});

test('the whole start: status, early clip, the mark, the entrance, the dock', async (t) => {
  const { store, clock, requests, orbs, voices, ambience, handle, show } =
    setup(t);
  await flush();
  assert.equal(store.phase, 'waiting');
  assert.equal(store.voice, 'elevenlabs');
  assert.equal(document.body.dataset.jarvis, 'waiting');
  assert.deepEqual(
    requests,
    ['/api/jarvis/status', '/api/jarvis/greeting'],
    'the clip is asked for at page start, before the app is shown',
  );
  await clock.advance(5000);
  assert.deepEqual(orbs, [], 'nothing before the app is shown');

  show();
  await clock.advance(100);
  assert.equal(orbs.length, 1, 'the orb is made when the app is shown');
  assert.ok(document.getElementById('fake-orb'), 'and put on the page');
  assert.equal(orbs[0].named('stage').length, 0);
  const shownAt = clock.now();
  await clock.to(shownAt + T.markMs - 200);
  assert.equal(store.phase, 'waiting');
  await clock.to(shownAt + T.markMs);
  assert.equal(store.phase, 'intro');
  assert.equal(document.body.classList.contains('jarvis-mode'), true);
  assert.equal(document.body.dataset.jarvis, 'intro');
  assert.deepEqual(ambience.calls[0].slice(0, 2), ['bed', 0.25]);
  await clock.advance(T.speakAtMs);
  assert.equal(store.phase, 'greeting');
  assert.deepEqual(voices[0].calls.at(-1), ['play', GREETING]);
  await clock.advance(10000);
  assert.equal(store.phase, 'docked');
  assert.equal(await handle.done, 'done');
  assert.equal(document.body.classList.contains('jarvis-mode'), false);
  assert.equal(document.body.dataset.jarvis, 'docked');
  assert.deepEqual(requests.length, 2, 'the status is read once');

  // Docked, the orb follows the store: its place, its mood, its showing.
  const orb = orbs[0];
  store.setBarPresent(true);
  store.setDockRect({ x: 100, y: 200, size: 68 });
  assert.deepEqual(orb.named('show').length, 1);
  assert.deepEqual(orb.named('dock').at(-1), [
    'dock',
    { x: 100, y: 200, size: 68 },
    0,
  ]);
  store.setDockRect({ x: 100, y: 120, size: 64 }, 240);
  assert.deepEqual(orb.named('dock').at(-1), [
    'dock',
    { x: 100, y: 120, size: 64 },
    240,
  ]);
  store.setMood('thinking');
  assert.deepEqual(orb.named('mood').at(-1), ['mood', 'thinking']);
  store.setBarPresent(false);
  assert.deepEqual(orb.calls.at(-1), ['hide']);

  // A key after the entrance changes nothing.
  const before = orb.calls.length;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
  assert.equal(orb.calls.length, before);
});

test('a press or a key during the entrance skips it', async (t) => {
  for (const event of [
    () => new PointerEvent('pointerdown', { bubbles: true }),
    () =>
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }),
  ]) {
    const { store, clock, voices, handle, show } = setup(t);
    show();
    await clock.advance(T.markMs + 100 + T.speakAtMs + 500);
    assert.equal(store.phase, 'greeting');
    assert.equal(voices[0].speaking(), true);
    document.body.dispatchEvent(event());
    await flush();
    assert.equal(store.phase, 'docked');
    assert.equal(voices[0].speaking(), false);
    assert.equal(await handle.done, 'skipped');
    assert.equal(document.body.classList.contains('jarvis-mode'), false);
    assert.equal(document.body.dataset.jarvis, 'docked');
  }
});

test('JARVIS VOICE off, or reduced motion: the greeting is not asked for', async (t) => {
  {
    const { requests, voices, clock, show, store } = setup(t, {
      settings: () => ({ jarvis: false }),
    });
    await flush();
    assert.deepEqual(requests, ['/api/jarvis/status']);
    show();
    await clock.advance(T.markMs + 100 + T.speakAtMs);
    assert.equal(store.voice, 'off');
    assert.deepEqual(voices[0].calls, []);
  }
  {
    const reduced = {
      innerWidth: 1280,
      innerHeight: 800,
      matchMedia: (query) => ({ matches: query.includes('reduce') }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const { requests, clock, show, store, handle } = setup(t, {
      window: reduced,
    });
    await flush();
    assert.deepEqual(requests, ['/api/jarvis/status']);
    show();
    await clock.advance(T.markMs + 100);
    assert.equal(await handle.done, 'quiet');
    assert.equal(store.phase, 'docked');
  }
});

test('no voice key: no clip is asked, the words are shown', async (t) => {
  const { requests, voices, clock, show, store } = setup(t, {
    status: { ...STATUS, voice: { engine: 'none', note: 'key not set' } },
  });
  await flush();
  assert.deepEqual(requests, ['/api/jarvis/status']);
  assert.equal(store.voice, 'none');
  assert.equal(store.note, 'key not set');
  show();
  await clock.advance(T.markMs + 100 + T.speakAtMs);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.caption, GREETING);
  assert.deepEqual(voices[0].calls, []);
});

test('an orb that cannot start is hidden and disposed, and the dock still works', async (t) => {
  const { store, clock, orbs, show, handle } = setup(t, {
    orbOptions: { ready: { ok: false, reason: 'webgl2' } },
  });
  show();
  await clock.advance(T.markMs + 100);
  assert.equal(await handle.done, 'quiet');
  assert.equal(store.phase, 'docked');
  assert.ok(orbs[0].named('hide').length >= 1);
  assert.deepEqual(
    orbs[0].calls.at(-1),
    ['dispose'],
    'it draws nothing unseen',
  );
  assert.ok(document.getElementById('fake-orb') === null);
  assert.equal(
    document.body.dataset.jarvisOrb,
    'lost',
    "the button's own core",
  );
  store.setBarPresent(true);
  store.setDockRect({ x: 1, y: 2, size: 68 });
  assert.equal(orbs[0].named('show').length, 0, 'never shown');
  store.setExpanded(true);
  assert.equal(store.expanded, true, 'the dock button keeps working');
});

test('dispose() ends it all: listeners, timers, the body and the orb', async (t) => {
  const { store, clock, orbs, handle, show } = setup(t);
  show();
  await clock.advance(T.markMs + 100 + 1000);
  assert.equal(store.phase, 'intro');
  handle.dispose();
  assert.equal(store.phase, 'off');
  assert.equal(document.body.hasAttribute('data-jarvis'), false);
  assert.equal(document.body.classList.contains('jarvis-mode'), false);
  assert.deepEqual(orbs[0].calls.at(-1), ['dispose']);
  assert.ok(document.getElementById('fake-orb') === null);
  await clock.advance(20000);
  assert.equal(clock.pending(), 0);
  assert.equal(store.phase, 'off');
});

// ── The guard rails: whatever fails, the entrance ends in "docked" with the
// veil gone and jarvis-mode off the body. ──

/** The app is given back: docked, no veil, no words, no jarvis-mode. */
function assertGivenBack(store) {
  assert.equal(store.phase, 'docked');
  assert.equal(store.veil, false);
  assert.equal(store.caption, '');
  assert.equal(document.body.classList.contains('jarvis-mode'), false);
  assert.equal(document.body.dataset.jarvis, 'docked');
}

test('the watchdog ends an entrance that hangs, 25 s after the mark', async (t) => {
  // An orb whose ready() never answers keeps the entrance in "intro".
  const never = new Promise(() => {});
  const { store, clock, handle, show } = setup(t, {
    orbOptions: { ready: never },
  });
  show();
  await clock.advance(100);
  const mark = clock.now() + T.markMs;
  await clock.to(mark + WATCHDOG_MS - 100);
  assert.equal(store.phase, 'intro');
  assert.equal(document.body.classList.contains('jarvis-mode'), true);
  await clock.to(mark + WATCHDOG_MS);
  assertGivenBack(store);
  await clock.advance(2000);
  assert.equal(await handle.done, 'skipped');
});

test('the watchdog also ends an entrance stuck with the veil on', async (t) => {
  // A voice whose play() never answers: the greeting would hold forever.
  const { store, clock, handle, show, voices } = setup(t);
  show();
  await clock.advance(100);
  const mark = clock.now() + T.markMs;
  await clock.to(mark + 1000);
  assert.equal(store.phase, 'intro');
  voices[0].play = () => new Promise(() => {});
  await clock.to(mark + 20000);
  assert.equal(store.phase, 'greeting', 'stuck in the greeting');
  assert.equal(store.veil, true, 'with the veil on');
  await clock.to(mark + WATCHDOG_MS);
  assertGivenBack(store);
  assert.equal(await handle.done, 'skipped');
});

test('a page hidden during the entrance ends it at once', async (t) => {
  const { store, clock, handle, show, voices } = setup(t);
  show();
  await clock.advance(T.markMs + 100 + T.speakAtMs + 300);
  assert.equal(store.phase, 'greeting');
  assert.equal(voices[0].speaking(), true);
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'hidden',
  });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assertGivenBack(store);
    assert.equal(voices[0].speaking(), false, 'the voice fades out');
    assert.equal(await handle.done, 'skipped');
  } finally {
    delete document.visibilityState;
  }
});

test('a page already hidden at the mark: no entrance, the orb in its dock', async (t) => {
  const { store, clock, handle, show, orbs } = setup(t);
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'hidden',
  });
  try {
    show();
    await clock.advance(T.markMs + 100);
    assertGivenBack(store);
    assert.equal(await handle.done, 'skipped');
    assert.equal(orbs[0].named('stage').length, 0, 'never staged');
    assert.equal(orbs[0].named('play').length, 0, 'never played');
  } finally {
    delete document.visibilityState;
  }
});

/** The command bar's search field, inside a `#${id}` on the page. */
function barField(id) {
  const bar = document.createElement('section');
  bar.id = id;
  const field = document.createElement('input');
  bar.append(field);
  document.body.append(bar);
  return field;
}

// This fixture mounts no talk, so the old bar stays (as in the phone layout
// and the last resort); the same holds for a line in his talk (#jarvis-talk),
// which start.js checks beside the bar.
test('a line in use at the mark (Cmd+K before it), in the old bar where it is mounted or in his talk: no entrance, the line as it was', async (t) => {
  for (const id of ['gev-omnibar', 'command-dock', 'jarvis-talk']) {
    const { store, clock, handle, show, orbs, voices } = setup(t);
    const phases = [];
    store.$subscribe(() => phases.push(store.phase), {
      detached: true,
      flush: 'sync',
    });
    const field = barField(id);
    show();
    await clock.advance(100);
    const mark = clock.now() + T.markMs;
    await clock.to(mark - T.markMs + 1000);
    assert.equal(store.phase, 'waiting');
    // Cmd+K in the waiting phase skips nothing; the app's shortcut focuses
    // the field, which tells the store (as Omnibar.vue does).
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }),
    );
    field.focus();
    field.value = 'tok';
    await clock.to(mark);
    assertGivenBack(store);
    assert.equal(phases.includes('intro'), false, `${id}: no intro, ever`);
    assert.equal(phases.includes('greeting'), false, `${id}: no greeting`);
    assert.equal(await handle.done, 'skipped');
    assert.equal(orbs[0].named('stage').length, 0, `${id}: never staged`);
    assert.equal(orbs[0].named('play').length, 0, `${id}: never played`);
    assert.deepEqual(
      voices[0].calls.filter(([name]) => name === 'play'),
      [],
      `${id}: nothing spoken`,
    );
    assert.ok(document.activeElement === field, `${id}: the focus stays`);
    assert.equal(field.value, 'tok', `${id}: the text stays`);
    assert.equal(await handle.decided, true, 'the music hears Jarvis is on');
    // The orb is in its dock.
    store.setBarPresent(true);
    store.setDockRect({ x: 600, y: 700, size: 80 });
    assert.equal(orbs[0].named('show').length, 1, `${id}: the orb docked`);
    await clock.advance(READY_WAIT_MS + 1000);
    assert.ok(document.activeElement === field, `${id}: the focus still`);
    assert.equal(document.body.classList.contains('jarvis-mode'), false);
    assert.equal(store.phase, 'docked');
  }
});

test('the old bar mounted and not in use at the mark (no talk in this fixture): the entrance plays as before', async (t) => {
  for (const focusElsewhere of [false, true]) {
    const { store, clock, handle, show } = setup(t);
    barField('gev-omnibar');
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    show();
    await clock.advance(100);
    const mark = clock.now() + T.markMs;
    await clock.to(mark - 1000);
    if (focusElsewhere) elsewhere.focus();
    await clock.to(mark);
    assert.equal(store.phase, 'intro');
    assert.equal(document.body.classList.contains('jarvis-mode'), true);
    await clock.advance(T.speakAtMs);
    assert.equal(store.phase, 'greeting');
    await clock.advance(10000);
    assert.equal(await handle.done, 'done');
    assertGivenBack(store);
  }
});

test('the old bar mounted and taken only after the mark (no talk in this fixture): the key that took it skips, as before', async (t) => {
  const { store, clock, handle, show, voices } = setup(t);
  const field = barField('gev-omnibar');
  show();
  await clock.advance(100);
  const mark = clock.now() + T.markMs;
  await clock.to(mark + 1000);
  assert.equal(store.phase, 'intro');
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }),
  );
  field.focus();
  field.value = 'tok';
  await flush();
  assertGivenBack(store);
  assert.equal(voices[0].speaking(), false);
  assert.equal(await handle.done, 'skipped');
  assert.ok(document.activeElement === field, 'the focus stays');
  assert.equal(field.value, 'tok', 'the text stays');
});

test('the orb loses its drawing context: it is hidden, the dock still works', async (t) => {
  const { store, clock, handle, show, orbs } = setup(t);
  show();
  await clock.advance(T.markMs + 100 + 1500);
  assert.equal(store.phase, 'intro');
  orbs[0].info = () => ({ ok: false, reason: 'context-lost' });
  await clock.advance(ORB_HEALTH_MS);
  assertGivenBack(store);
  assert.ok(orbs[0].named('hide').length >= 1, 'the orb is hidden');
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  assert.equal(await handle.done, 'skipped');
  // The dock button keeps working; the orb is never shown again.
  store.setBarPresent(true);
  store.setDockRect({ x: 640, y: 728, size: 80 });
  store.setExpanded(true);
  assert.equal(store.expanded, true);
  assert.equal(orbs[0].named('show').length, 0);
});

test('the orb loses its context once docked: hidden, and stays hidden', async (t) => {
  const { store, clock, handle, show, orbs } = setup(t);
  show();
  await clock.advance(T.markMs + 100 + 15000);
  assert.equal(await handle.done, 'done');
  store.setBarPresent(true);
  store.setDockRect({ x: 640, y: 728, size: 80 });
  assert.equal(orbs[0].named('show').length, 1);
  orbs[0].info = () => ({ ok: false, reason: 'context-lost' });
  await clock.advance(ORB_HEALTH_MS);
  assert.ok(orbs[0].named('hide').length >= 1, 'hidden');
  assert.deepEqual(orbs[0].calls.at(-1), ['dispose'], 'and it stops drawing');
  assert.ok(document.getElementById('fake-orb') === null);
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  store.setDockRect({ x: 600, y: 700, size: 80 });
  assert.equal(orbs[0].named('show').length, 1, 'not shown again');
  assert.equal(store.phase, 'docked');
});

test('an entrance that throws or rejects still gives the app back', async (t) => {
  for (const entranceImpl of [
    () => {
      throw new Error('no entrance');
    },
    () => ({
      run: () => Promise.reject(new Error('broken')),
      skip: () => {
        throw new Error('broken too');
      },
      dispose: () => {},
      state: () => 'running',
    }),
  ]) {
    const { store, clock, show } = setup(t, { entranceImpl });
    show();
    await clock.advance(T.markMs + 100);
    store.setVeil(true, 500);
    await clock.advance(1000);
    assert.equal(store.phase, 'docked');
    assert.equal(document.body.classList.contains('jarvis-mode'), false);
  }
});

test('an orb and a voice that throw everywhere: the entrance still ends docked', async (t) => {
  const boom = () => {
    throw new Error('boom');
  };
  const { store, clock, orbs, show } = setup(t);
  show();
  await clock.advance(100);
  for (const name of ['stage', 'play', 'skip', 'setMood', 'setLevel', 'dock'])
    orbs[0][name] = boom;
  await clock.advance(T.markMs + 20000);
  assertGivenBack(store);
});

test('the speaker is made after the entrance with the same voice and orb', async (t) => {
  const made = [];
  const { store, clock, handle, show, orbs, voices } = setup(t, {
    createSpeaker: (options) => {
      made.push(options);
      return createSpeaker(options);
    },
  });
  show();
  await clock.advance(T.markMs + 100 + 15000);
  assert.equal(await handle.done, 'done');
  assert.equal(made.length, 1);
  assert.equal(made[0].voice, voices[0], 'one voice player for both');
  assert.equal(
    typeof made[0].orb,
    'function',
    'the orb is asked for each time',
  );
  assert.ok(made[0].orb() === orbs[0], 'the same orb');
  assert.equal(made[0].store, store);
  assert.equal(made[0].duck, 0.5);
  assert.equal(handle.speaker !== null, true);
  // The chat's events reach him.
  window.dispatchEvent(new Event('mixantir:chat-pending'));
  assert.equal(store.mood, 'thinking');
  window.dispatchEvent(new Event('mixantir:chat-idle'));
  assert.equal(store.mood, 'idle');
  handle.dispose();
  window.dispatchEvent(new Event('mixantir:chat-pending'));
  assert.equal(store.phase, 'off');
});

test('decided: true once the server agrees, false when Jarvis is off', async (t) => {
  {
    const { handle } = setup(t);
    assert.equal(await handle.decided, true);
  }
  {
    const { handle } = setup(t, { status: { ...STATUS, enabled: false } });
    assert.equal(await handle.decided, false);
  }
  setJarvisEnabledForTests(false);
  try {
    const { handle } = setup(t);
    assert.equal(await handle.decided, false);
  } finally {
    setJarvisEnabledForTests(null);
  }
});

// ── An orb that is ready late (after a skip, a hidden page or the quiet path
// gave it READY_WAIT_MS) comes up in its dock; one never ready, or lost, is
// disposed so it draws nothing unseen. ──

/** Sets the page hidden or shown, with its event. */
function setHidden(hidden) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}
function clearHidden() {
  delete document.visibilityState;
  delete document.hidden;
}

/** The orb came up late: shown, live, in its dock, following the store, driven by the speaker. */
async function assertCameUp(t, { store, orbs, made, clock }) {
  const orb = orbs[0];
  const state = window.__mixantirJarvis.state();
  assert.equal(state.orbOk, true, 'the late orb counts as shown');
  assert.ok(orb.named('skip').length >= 1, 'told to be live');
  assert.ok(orb.named('show').length >= 1, 'shown');
  assert.deepEqual(orb.named('dock').at(-1), [
    'dock',
    { x: 600, y: 700, size: 80 },
    0,
  ]);
  store.setDockRect({ x: 610, y: 700, size: 80 }, 0);
  assert.deepEqual(orb.named('dock').at(-1)[1], { x: 610, y: 700, size: 80 });
  store.setMood('thinking');
  assert.deepEqual(orb.named('mood').at(-1), ['mood', 'thinking']);
  store.setBarPresent(false);
  assert.deepEqual(orb.calls.at(-1), ['hide'], 'hidden with the dock');
  store.setBarPresent(true);
  assert.ok(made[0].orb() === orb, 'the speaker drives the late orb');
  assert.notEqual(document.body.dataset.jarvisOrb, 'lost');
  // Still ready later: it stays, and the give-up never takes it.
  await clock.advance(ORB_GIVE_UP_MS + 1000);
  assert.equal(orb.named('dispose').length, 0);
  assert.ok(document.getElementById('fake-orb'));
}

function lateSetup(t, extra = {}) {
  const ready = deferred();
  const made = [];
  const parts = setup(t, {
    orbOptions: { ready: ready.promise },
    createSpeaker: (options) => {
      made.push(options);
      return createSpeaker(options);
    },
    ...extra,
  });
  const dock = () => {
    parts.store.setBarPresent(true);
    parts.store.setDockRect({ x: 600, y: 700, size: 80 }, 0);
  };
  return { ...parts, ready, made, dock };
}

test('a late orb after a key press: it comes up in its dock when ready', async (t) => {
  const parts = lateSetup(t);
  const { store, clock, orbs, show, handle, ready, made, dock } = parts;
  show();
  await clock.advance(100);
  const mark = clock.now() + T.markMs;
  await clock.to(mark + 10);
  assert.equal(store.phase, 'intro');
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', metaKey: true }),
  );
  await clock.advance(READY_WAIT_MS + 1000);
  dock();
  assert.equal(await handle.done, 'skipped');
  assert.equal(window.__mixantirJarvis.state().orbOk, false, 'hidden for now');
  assert.equal(orbs[0].named('show').length, 0);
  assert.ok(made[0].orb() === null, 'no orb for the speaker yet');
  ready.resolve({ ok: true });
  await clock.advance(10);
  await assertCameUp(t, parts);
});

test('a late orb after a page hidden across the mark: it comes up when ready', async (t) => {
  const parts = lateSetup(t);
  const { store, clock, show, handle, ready, dock } = parts;
  try {
    show();
    await clock.advance(100);
    const mark = clock.now() + T.markMs;
    await clock.to(mark - 100);
    setHidden(true);
    await clock.to(mark + 3000);
    assert.equal(await handle.done, 'skipped');
    // Long away: the give-up does not count time the page is hidden.
    await clock.advance(ORB_GIVE_UP_MS * 2);
    assert.equal(parts.orbs[0].named('dispose').length, 0, 'not given up');
    setHidden(false);
    dock();
    ready.resolve({ ok: true });
    await clock.advance(10);
    assert.equal(store.phase, 'docked');
    await assertCameUp(t, parts);
  } finally {
    clearHidden();
  }
});

test('a late orb after the quiet path (a dialog at the mark): it comes up when ready', async (t) => {
  const parts = lateSetup(t);
  const { clock, show, handle, ready, dock } = parts;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  show();
  await clock.advance(100);
  document.body.append(dialog);
  await clock.advance(T.markMs + READY_WAIT_MS + 500);
  assert.equal(await handle.done, 'quiet');
  assert.equal(parts.orbs[0].named('stage').length, 0, 'no show at all');
  dialog.remove();
  dock();
  ready.resolve({ ok: true });
  await clock.advance(10);
  await assertCameUp(t, parts);
});

test('an orb never ready is given up after ORB_GIVE_UP_MS: disposed, never shown', async (t) => {
  const { store, clock, orbs, show, handle } = setup(t, {
    orbOptions: { ready: new Promise(() => {}) },
  });
  show();
  await clock.advance(100);
  const made = clock.now();
  window.dispatchEvent(new PointerEvent('pointerdown'));
  await clock.to(made + T.markMs + 10);
  window.dispatchEvent(new PointerEvent('pointerdown'));
  await clock.advance(READY_WAIT_MS + 10);
  assert.equal(await handle.done, 'skipped');
  store.setBarPresent(true);
  store.setDockRect({ x: 600, y: 700, size: 80 });
  await clock.to(made + ORB_GIVE_UP_MS - 50);
  assert.equal(orbs[0].named('dispose').length, 0);
  await clock.to(made + ORB_GIVE_UP_MS + 10);
  assert.deepEqual(orbs[0].calls.at(-1), ['dispose']);
  assert.ok(document.getElementById('fake-orb') === null);
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  assert.equal(orbs[0].named('show').length, 0);
  assert.equal(store.phase, 'docked');
  store.setExpanded(true);
  assert.equal(store.expanded, true, 'the dock button keeps working');
  assert.equal(clock.pending(), 0, 'nothing keeps looking');
});

test('an orb that answers late that it cannot start is disposed at once', async (t) => {
  const { clock, orbs, ready, show, handle } = lateSetup(t);
  show();
  await clock.advance(T.markMs + 100);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await clock.advance(READY_WAIT_MS + 500);
  assert.equal(await handle.done, 'skipped');
  ready.resolve({ ok: false, reason: 'timeout' });
  await clock.advance(10);
  assert.deepEqual(orbs[0].calls.at(-1), ['dispose']);
  assert.equal(orbs[0].named('show').length, 0);
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
});

test('a late orb that then loses its drawing context: hidden, disposed, that frame never back', async (t) => {
  const parts = lateSetup(t);
  const { store, clock, orbs, show, ready, dock, made } = parts;
  show();
  await clock.advance(T.markMs + 100);
  window.dispatchEvent(new PointerEvent('pointerdown'));
  await clock.advance(READY_WAIT_MS + 500);
  dock();
  ready.resolve({ ok: true });
  await clock.advance(10);
  assert.equal(orbs[0].named('show').length, 1);
  orbs[0].info = () => ({ ok: false, reason: 'context-lost' });
  await clock.advance(ORB_HEALTH_MS);
  assert.deepEqual(orbs[0].calls.at(-1), ['dispose']);
  assert.ok(document.getElementById('fake-orb') === null);
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  assert.equal(window.__mixantirJarvis.state().orbOk, false);
  assert.ok(made[0].orb() === null, 'the speaker no longer drives it');
  store.setDockRect({ x: 620, y: 700, size: 80 });
  store.setMood('speaking');
  assert.deepEqual(
    orbs[0].calls.at(-1),
    ['dispose'],
    'nothing more reaches it',
  );
  // The one timer left is the wait before a new frame is made (the remake,
  // start.remake.test.mjs); the lost frame itself has none.
  assert.equal(clock.pending(), 1);
  assert.equal(orbs.length, 1, 'no new frame before the wait');
});

test('a status later than the grace: Jarvis stays, quiet; its late answer is read, no late greeting', async (t) => {
  const later = deferred();
  const { store, clock, requests, show } = setup(t, {
    statusLater: later.promise,
  });
  show();
  await clock.advance(100);
  await clock.advance(T.markMs + STATUS_GRACE_MS + 10);
  assert.notEqual(store.phase, 'off');
  await clock.advance(30000);
  assert.equal(store.phase, 'docked');
  later.resolve();
  await clock.advance(1000);
  assert.equal(store.voice, 'elevenlabs', 'the late answer is read');
  assert.deepEqual(
    requests,
    ['/api/jarvis/status'],
    'no late greeting is asked',
  );
  assert.equal(document.body.classList.contains('jarvis-mode'), false);
});

/** Counts the listeners added to the window and the document from now on. */
function listenerSpy() {
  const live = new Map();
  const restore = [];
  for (const target of [window, document]) {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    const key = (type, fn, options) =>
      [
        target === window ? 'w' : 'd',
        type,
        typeof options === 'boolean' ? options : Boolean(options?.capture),
      ].join(':');
    target.addEventListener = function (type, fn, options) {
      const k = key(type, fn, options);
      const set = live.get(k) || new Set();
      set.add(fn);
      live.set(k, set);
      return add.call(this, type, fn, options);
    };
    target.removeEventListener = function (type, fn, options) {
      live.get(key(type, fn, options))?.delete(fn);
      return remove.call(this, type, fn, options);
    };
    restore.push(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  }
  return {
    active: () =>
      [...live.entries()]
        .filter(([, set]) => set.size)
        .map(([k, set]) => `${k} x${set.size}`),
    restore: () => restore.forEach((fn) => fn()),
  };
}

test('two starts in one page (a hot reload): one orb frame, one dock following, one set of listeners', async (t) => {
  const spy = listenerSpy();
  t.after(() => spy.restore());
  const first = setup(t, { createSpeaker });
  first.show();
  await first.clock.advance(T.markMs + 100 + 15000);
  assert.equal(await first.handle.done, 'done');
  const once = spy.active();
  // The page's module runs again, with a new store (the loading screen is
  // made again by setup, so the second start sees the app shown again).
  const second = setup(t, { createSpeaker });
  assert.equal(first.store.phase, 'off', 'the first one ended');
  assert.deepEqual(first.orbs[0].calls.at(-1), ['dispose']);
  second.show();
  await second.clock.advance(T.markMs + 100 + 15000);
  assert.equal(await second.handle.done, 'done');
  assert.equal(
    document.querySelectorAll('#fake-orb').length,
    1,
    'one orb frame',
  );
  assert.deepEqual(spy.active(), once, 'one set of listeners');
  const before = first.orbs[0].calls.length;
  second.store.setBarPresent(true);
  second.store.setDockRect({ x: 300, y: 400, size: 80 });
  first.store.setDockRect({ x: 1, y: 1, size: 80 });
  assert.equal(
    first.orbs[0].calls.length,
    before,
    'the old orb follows nothing',
  );
  assert.deepEqual(second.orbs[0].named('dock').at(-1)[1], {
    x: 300,
    y: 400,
    size: 80,
  });
  // The chat reaches one speaker only.
  window.dispatchEvent(new Event('mixantir:chat-pending'));
  assert.equal(second.store.mood, 'thinking');
  assert.equal(first.store.mood === 'thinking', false);
  second.handle.dispose();
  assert.deepEqual(spy.active(), [], 'nothing left listening');
});

test('dispose() in every phase leaves no timer, listener, frame or body mark', async (t) => {
  const phases = [
    [
      'waiting for the status',
      async () => {},
      { statusLater: new Promise(() => {}) },
    ],
    ['waiting for the app', async () => {}],
    [
      'shown, before the mark',
      async (p) => {
        p.show();
        await p.clock.advance(1000);
      },
    ],
    [
      'intro, the orb not ready',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 300);
      },
      { orbOptions: { ready: new Promise(() => {}) } },
    ],
    [
      'intro, playing',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 1500);
      },
    ],
    [
      'greeting',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 100 + T.speakAtMs + 600);
      },
    ],
    [
      'settling',
      async (p) => {
        p.show();
        await p.clock.advance(100);
        for (let i = 0; i < 400 && p.store.phase !== 'settling'; i += 1)
          await p.clock.advance(50);
        assert.equal(p.store.phase, 'settling');
      },
    ],
    [
      'docked',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 100 + 15000);
      },
    ],
    [
      'in the wait for the orb after a skip',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 100);
        window.dispatchEvent(new PointerEvent('pointerdown'));
        await p.clock.advance(READY_WAIT_MS / 2);
      },
      { orbOptions: { ready: new Promise(() => {}) } },
    ],
    [
      'docked, the orb late',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 100);
        window.dispatchEvent(new PointerEvent('pointerdown'));
        await p.clock.advance(READY_WAIT_MS + 200);
      },
      { orbOptions: { ready: new Promise(() => {}) } },
    ],
    [
      'docked, the give-up waiting for the page',
      async (p) => {
        p.show();
        await p.clock.advance(T.markMs + 100);
        setHidden(true);
        await p.clock.advance(ORB_GIVE_UP_MS + 100);
      },
      { orbOptions: { ready: new Promise(() => {}) } },
    ],
  ];
  for (const [name, reach, options] of phases) {
    const spy = listenerSpy();
    try {
      const parts = setup(t, options);
      await reach(parts);
      parts.handle.dispose();
      await parts.clock.advance(0);
      assert.equal(parts.clock.pending(), 0, `${name}: no timer`);
      assert.deepEqual(spy.active(), [], `${name}: no listener`);
      assert.ok(
        document.getElementById('fake-orb') === null,
        `${name}: no frame`,
      );
      assert.equal(
        document.body.classList.contains('jarvis-mode'),
        false,
        `${name}: no class`,
      );
      assert.equal(
        document.body.hasAttribute('data-jarvis'),
        false,
        `${name}: no phase`,
      );
      assert.equal(
        document.body.hasAttribute('data-jarvis-orb'),
        false,
        `${name}: no orb mark`,
      );
      assert.equal(parts.store.phase, 'off', name);
      assert.ok(window.__mixantirJarvis === undefined, `${name}: no look`);
      await parts.clock.advance(30000);
      assert.equal(parts.clock.pending(), 0, `${name}: nothing starts again`);
    } finally {
      spy.restore();
      clearHidden();
    }
  }
});
