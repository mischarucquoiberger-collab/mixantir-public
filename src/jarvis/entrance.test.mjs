// Jarvis's entrance (SPEC 24.2) on a fake clock: every branch, skip() at
// each phase, and dependencies that fail. No real timer, frame or sound.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createEntrance, quietReason } from './entrance.js';
import { GREETING, JARVIS_LEVELS, JARVIS_TIMES } from './timeline.js';
import { useJarvisStore } from '../ui/stores/jarvis.js';
import { SETTINGS_EVENT } from '../audio/soundSettings.js';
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
const DOCK = { x: 640, y: 700, size: 68 };
const WORDS = GREETING.split(/\s+/).length;

function setup(t, options = {}) {
  setActivePinia(createPinia());
  const store = useJarvisStore();
  store.setPhase('waiting');
  const clock = fakeClock();
  // The orb's flight lands after its ms, on the clock.
  const orb =
    options.orb ||
    fakeOrb({
      dock: (rect, ms) =>
        new Promise((resolve) => clock.setTimeout(resolve, ms)),
      ...options.orbOptions,
    });
  const voice = options.voice || fakeVoice(clock, options.voiceOptions);
  const ambience =
    options.ambience === undefined ? fakeAmbience() : options.ambience;
  const phases = [];
  store.$onAction(({ name, args }) => {
    if (name === 'setPhase') phases.push(args[0]);
  });
  const clip =
    options.clip === undefined ? greetingClip(GREETING) : options.clip;
  let asked = 0;
  const entrance = createEntrance({
    orb,
    voice,
    ambience,
    store,
    fetchClip:
      options.fetchClip ||
      (() => {
        asked += 1;
        return Promise.resolve(clip);
      }),
    clock,
    document: options.document || document,
    window: options.window || window,
    target: () => DOCK,
    voiceAllowed: options.voiceAllowed || (() => true),
  });
  t.after(() => entrance.dispose());
  return {
    store,
    clock,
    orb,
    voice,
    ambience,
    entrance,
    phases,
    asked: () => asked,
  };
}

/** The entrance ended in its dock: docked, no veil, no caption, orb in place. */
function assertDocked(store, orb, ms) {
  assert.equal(store.phase, 'docked');
  assert.equal(store.veil, false);
  assert.equal(store.caption, '');
  assert.equal(store.mood, 'idle');
  const docks = orb.named('dock');
  assert.ok(docks.length > 0, 'the orb was docked');
  assert.deepEqual(docks.at(-1).slice(1), [DOCK, ms]);
}

test('the whole entrance with sound, on its clock', async (t) => {
  const { store, clock, orb, voice, ambience, entrance, phases, asked } =
    setup(t);
  let outcome = null;
  entrance.run().then((value) => (outcome = value));
  await flush();
  assert.equal(store.phase, 'intro');
  assert.equal(asked(), 1, 'the clip is asked for at the start');
  assert.deepEqual(ambience.calls[0], ['bed', JARVIS_LEVELS.bed, 1000]);
  assert.deepEqual(
    orb.calls.slice(0, 3).map(([name]) => name),
    ['stage', 'ready', 'play'],
  );
  assert.equal(store.veil, true);
  assert.equal(store.veilMs, T.veilInMs);

  await clock.to(T.speakAtMs - 1);
  assert.equal(store.phase, 'intro');
  assert.equal(voice.calls.length, 0);
  await clock.to(T.speakAtMs);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.mood, 'speaking');
  assert.deepEqual(orb.named('mood').at(-1), ['mood', 'speaking']);
  assert.deepEqual(ambience.calls[1], ['duck', JARVIS_LEVELS.duck, 250]);
  assert.equal(store.caption, GREETING);

  // The words follow the voice's timings (0.3 s apart).
  await clock.advance(650);
  assert.equal(store.captionWords, 3);
  assert.ok(orb.named('level').some(([, level]) => level === 0.5));

  const end = T.speakAtMs + Math.round(1000 * ((WORDS - 1) * 0.3 + 0.28));
  await clock.to(end);
  assert.equal(store.captionWords, WORDS);
  assert.deepEqual(ambience.calls.at(-1), ['duck', 1, 600]);
  assert.deepEqual(orb.named('level').at(-1), ['level', null]);
  assert.equal(store.phase, 'greeting');

  await clock.to(end + T.afterSpeechMs - 1);
  assert.equal(store.phase, 'greeting');
  await clock.to(end + T.afterSpeechMs);
  assert.equal(store.phase, 'settling');
  assert.equal(store.veil, false);
  assert.equal(store.veilMs, T.veilOutMs);
  assert.deepEqual(orb.named('dock').at(-1), ['dock', DOCK, T.settleMs]);
  await clock.advance(T.settleMs - 1);
  assert.equal(store.phase, 'settling');
  assert.equal(outcome, null);
  await clock.advance(1);
  assert.equal(outcome, 'done');
  assertDocked(store, orb, T.settleMs);
  assert.deepEqual(phases, ['intro', 'greeting', 'settling', 'docked']);
  assert.equal(clock.pending(), 0, 'no timer is left');
});

test('without sound allowed the words appear one by one and stay 4.2 s', async (t) => {
  const { store, clock, voice, entrance } = setup(t, {
    voiceOptions: { canSound: false },
  });
  entrance.run();
  await clock.to(T.speakAtMs);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.voice, 'locked');
  assert.equal(store.mood, 'speaking');
  assert.equal(store.captionWords, 1);
  assert.deepEqual(
    voice.calls.map(([name]) => name),
    ['canSound'],
    'nothing is played',
  );
  const step = (T.silentHoldMs * 0.8) / WORDS;
  await clock.advance(step * 4 + 1);
  assert.equal(store.captionWords, 5);
  await clock.to(T.speakAtMs + T.silentHoldMs - 1);
  assert.equal(store.captionWords, WORDS);
  assert.equal(store.phase, 'greeting');
  await clock.to(T.speakAtMs + T.silentHoldMs + T.afterSpeechMs);
  assert.equal(store.phase, 'settling');
});

test('without a clip (no key) or with JARVIS VOICE off the words are shown and nothing speaks', async (t) => {
  {
    const { store, clock, voice, entrance } = setup(t, {
      clip: { ok: false, code: 'KEY_NOT_SET', note: 'ELEVENLABS_API_KEY' },
    });
    entrance.run();
    await clock.to(T.speakAtMs);
    assert.equal(store.voice, 'none');
    assert.equal(store.note, 'ELEVENLABS_API_KEY');
    assert.equal(store.caption, GREETING);
    assert.deepEqual(voice.calls, []);
  }
  {
    const { store, clock, voice, entrance } = setup(t, {
      voiceAllowed: () => false,
    });
    entrance.run();
    await clock.to(T.speakAtMs);
    assert.equal(store.voice, 'off');
    assert.equal(store.phase, 'greeting');
    assert.deepEqual(voice.calls, [], 'not even asked whether it may sound');
    await clock.to(T.speakAtMs + T.silentHoldMs + T.afterSpeechMs);
    assert.equal(store.phase, 'settling');
  }
});

test('a late clip is waited for up to 1.5 s after the speaking mark, then given up', async (t) => {
  {
    const late = deferred();
    const { store, clock, voice, entrance } = setup(t, {
      fetchClip: () => late.promise,
    });
    entrance.run();
    await clock.to(T.speakAtMs + 1000);
    assert.equal(store.phase, 'intro');
    late.resolve(greetingClip(GREETING));
    await flush();
    await flush();
    assert.equal(store.phase, 'greeting');
    assert.deepEqual(voice.calls.at(-1), ['play', GREETING]);
  }
  {
    const never = deferred();
    const { store, clock, voice, entrance } = setup(t, {
      fetchClip: () => never.promise,
    });
    entrance.run();
    await clock.to(T.speakAtMs + 1499);
    assert.equal(store.phase, 'intro');
    await clock.to(T.speakAtMs + 1500);
    assert.equal(store.phase, 'greeting');
    assert.deepEqual(voice.calls, [], 'silent: the clip was not there');
    never.resolve(greetingClip(GREETING));
    await flush();
    assert.deepEqual(voice.calls, []);
  }
});

test('a clip that fails to play falls back to the shown words', async (t) => {
  const { store, clock, entrance } = setup(t, {
    voiceOptions: { played: new Error('decode') },
  });
  entrance.run();
  await clock.to(T.speakAtMs);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.captionWords, 1, 'the silent reveal took over');
  await clock.to(T.speakAtMs + T.silentHoldMs + T.afterSpeechMs);
  assert.equal(store.phase, 'settling');
});

test('the quiet path: reduced motion, a dialog, an owned screen, the orb not ready', async (t) => {
  const cases = [
    [
      'reduced-motion',
      {
        window: {
          innerWidth: 1280,
          innerHeight: 800,
          matchMedia: (query) => ({ matches: query.includes('reduce') }),
        },
      },
    ],
    [
      'dialog',
      {
        before: () =>
          document.body.append(
            Object.assign(document.createElement('dialog'), { open: true }),
          ),
      },
    ],
    ['cockpit', { before: () => document.body.classList.add('cockpit-mode') }],
    ['phone', { before: () => document.body.classList.add('mobile-shell') }],
    [
      'first run',
      {
        before: () => {
          const card = document.createElement('aside');
          card.id = 'first-run-launcher';
          document.body.append(card);
        },
      },
    ],
    [
      'orb not ready',
      { orbOptions: { ready: { ok: false, reason: 'webgl2' } } },
    ],
  ];
  for (const [name, options] of cases) {
    document.body.replaceChildren();
    document.body.className = '';
    options.before?.();
    const { store, orb, voice, entrance, ambience, phases } = setup(t, options);
    const outcome = await entrance.run();
    assert.equal(outcome, 'quiet', name);
    assertDocked(store, orb, 0);
    assert.deepEqual(voice.calls, [], `${name}: no voice`);
    assert.equal(orb.named('play').length, 0, `${name}: no entrance`);
    // His own entrance is skipped, so the docked orb is live (never his
    // first, black frame), before it is docked.
    const skipAt = orb.calls.findIndex(([each]) => each === 'skip');
    assert.ok(skipAt >= 0, `${name}: the orb is told to be live`);
    assert.ok(
      skipAt < orb.calls.findIndex(([each]) => each === 'dock'),
      `${name}: live before it is docked`,
    );
    assert.ok(!phases.includes('greeting'), name);
    assert.deepEqual(
      ambience.calls[0][0],
      'bed',
      `${name}: the music still takes its bed`,
    );
  }
  document.body.replaceChildren();
  document.body.className = '';
  const card = document.createElement('aside');
  card.id = 'first-run-launcher';
  card.hidden = true;
  document.body.append(card);
  assert.equal(
    quietReason({ document, window }),
    null,
    'a hidden card owns nothing',
  );
  document.body.replaceChildren();
});

test('skip() at each phase ends in the dock at once', async (t) => {
  const points = [
    ['before run', async () => {}, false],
    [
      'waiting for the orb',
      async () => {},
      true,
      { orbOptions: { ready: deferred().promise } },
    ],
    ['under the veil', (clock) => clock.to(1000), true],
    ['while speaking', (clock) => clock.to(T.speakAtMs + 900), true],
    [
      'while the words show',
      (clock) => clock.to(T.speakAtMs + 900),
      true,
      { voiceOptions: { canSound: false } },
    ],
    [
      'settling',
      (clock) => clock.to(T.speakAtMs + 4000 + T.afterSpeechMs + 200),
      true,
      {
        orbOptions: {
          dock: (rect, ms) => (ms ? new Promise(() => {}) : Promise.resolve()),
        },
      },
    ],
  ];
  for (const [name, reach, runFirst, options = {}] of points) {
    const { store, clock, orb, voice, ambience, entrance } = setup(t, options);
    let outcome = null;
    if (runFirst) {
      entrance.run().then((value) => (outcome = value));
      await flush();
      await reach(clock);
    }
    const speaking = voice.speaking();
    entrance.skip();
    if (!runFirst) entrance.run().then((value) => (outcome = value));
    await flush();
    assert.equal(outcome, 'skipped', name);
    assertDocked(store, orb, 0);
    assert.equal(
      store.veilMs,
      runFirst ? 150 : 0,
      `${name}: the veil goes fast`,
    );
    if (speaking) {
      assert.deepEqual(
        voice.calls.find(([call]) => call === 'stop'),
        ['stop', 150],
        name,
      );
      assert.deepEqual(
        ambience.calls.at(-1),
        ['duck', 1, 150],
        `${name}: the music comes back`,
      );
      assert.equal(voice.speaking(), false);
    }
    // Nothing more happens on the clock afterwards.
    const before = orb.calls.length;
    await clock.advance(20000);
    assert.equal(orb.calls.length, before, `${name}: nothing after the skip`);
    assert.equal(store.phase, 'docked');
    entrance.skip();
    assert.equal(orb.calls.length, before, 'a second skip does nothing');
  }
});

test('nothing throws: failing dependencies end in the dock', async (t) => {
  // An orb whose every call throws, no voice, no music, a clip that rejects.
  const broken = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error('broken');
      },
    },
  );
  {
    const { store, entrance } = setup(t, {
      orb: broken,
      voice: broken,
      ambience: broken,
      fetchClip: () => Promise.reject(new Error('offline')),
    });
    const outcome = await entrance.run();
    assert.equal(outcome, 'quiet');
    assert.equal(store.phase, 'docked');
  }
  {
    // The orb is ready but its flight never lands: docked after the grace.
    const orb = fakeOrb({ dock: () => new Promise(() => {}) });
    const { store, clock, entrance } = setup(t, {
      orb,
      ambience: null,
      voiceOptions: { canSound: false },
    });
    let outcome = null;
    entrance.run().then((value) => (outcome = value));
    const settleAt = T.speakAtMs + T.silentHoldMs + T.afterSpeechMs;
    await clock.to(settleAt + T.settleMs + 599);
    assert.equal(store.phase, 'settling');
    await clock.to(settleAt + T.settleMs + 600);
    assert.equal(outcome, 'done');
    assert.equal(store.phase, 'docked');
  }
  {
    // ready() rejects: the quiet path.
    const orb = fakeOrb({ ready: Promise.reject(new Error('gone')) });
    const { store, entrance } = setup(t, { orb });
    assert.equal(await entrance.run(), 'quiet');
    assert.equal(store.phase, 'docked');
  }
});

test('run() plays once; dispose() mid-entrance ends in the dock and stops the clock', async (t) => {
  const { store, clock, entrance, voice } = setup(t);
  const first = entrance.run();
  assert.equal(entrance.run(), first);
  await clock.to(T.speakAtMs + 500);
  assert.equal(voice.speaking(), true);
  entrance.dispose();
  assert.equal(await first, 'skipped');
  assert.equal(store.phase, 'docked');
  assert.equal(voice.speaking(), false);
  assert.equal(clock.pending(), 0);
});

test('a skip asked before run() (a page hidden at the mark): the orb is live in its dock', async (t) => {
  const { store, orb, entrance } = setup(t);
  entrance.skip();
  assert.equal(await entrance.run(), 'skipped');
  assertDocked(store, orb, 0);
  assert.equal(orb.named('stage').length, 0, 'no show');
  assert.equal(orb.named('play').length, 0);
  const skipAt = orb.calls.findIndex(([each]) => each === 'skip');
  assert.ok(skipAt >= 0, 'the orb is told to be live');
  assert.ok(skipAt < orb.calls.findIndex(([each]) => each === 'dock'));
});

// JARVIS VOICE turned off while the greeting plays: the voice fades, the
// music comes back, the words go on as on the silent path, and the orb
// settles when it would have with the voice.
function switchOff(page, allowed) {
  allowed.on = false;
  page.dispatchEvent(
    new CustomEvent(SETTINGS_EVENT, {
      detail: { music: true, clicks: true, motion: true, jarvis: false },
    }),
  );
}

test('JARVIS VOICE off during a timed greeting: silent words to the clip end, settle on time', async (t) => {
  const page = new EventTarget();
  const allowed = { on: true };
  const { store, clock, orb, voice, ambience, entrance, phases } = setup(t, {
    window: page,
    voiceAllowed: () => allowed.on,
  });
  let outcome = null;
  entrance.run().then((value) => (outcome = value));
  await clock.to(T.speakAtMs + 1000);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.captionWords, 4);
  const ducksBefore = ambience.calls.filter(([n]) => n === 'duck').length;
  switchOff(page, allowed);
  assert.deepEqual(voice.calls.at(-1), ['stop', 150], 'the voice fades');
  assert.deepEqual(ambience.calls.at(-1), ['duck', 1, 600]);
  assert.deepEqual(orb.named('level').at(-1), ['level', null]);
  assert.equal(voice.speaking(), false);
  await clock.advance(0);
  assert.equal(store.phase, 'greeting');
  assert.equal(store.mood, 'speaking');
  // The words go on appearing, silently.
  const end = T.speakAtMs + Math.round(1000 * ((WORDS - 1) * 0.3 + 0.28));
  await clock.to(T.speakAtMs + 2500);
  assert.ok(store.captionWords > 4 && store.captionWords <= WORDS);
  await clock.to(end);
  assert.equal(store.captionWords, WORDS);
  assert.equal(store.phase, 'greeting');
  await clock.to(end + T.afterSpeechMs - 1);
  assert.equal(store.phase, 'greeting');
  await clock.to(end + T.afterSpeechMs);
  assert.equal(store.phase, 'settling');
  await clock.advance(T.settleMs);
  assert.equal(outcome, 'done');
  assertDocked(store, orb, T.settleMs);
  assert.deepEqual(phases, ['intro', 'greeting', 'settling', 'docked']);
  // One dip and one return: no second unduck at the clip's end.
  assert.equal(
    ambience.calls.filter(([n]) => n === 'duck').length,
    ducksBefore + 1,
  );
  // A later switch event finds no listener.
  switchOff(page, allowed);
  assert.equal(voice.calls.filter(([n]) => n === 'stop').length, 1);
  assert.equal(clock.pending(), 0, 'no timer is left');
});

test('JARVIS VOICE off during an untimed greeting: settles at the clip end; on stays on', async (t) => {
  // Without word timings the fake clip lasts 3.2 s.
  {
    const page = new EventTarget();
    const allowed = { on: true };
    const clip = { ...greetingClip(GREETING), words: null };
    const { store, clock, voice, ambience, entrance } = setup(t, {
      window: page,
      clip,
      voiceAllowed: () => allowed.on,
    });
    entrance.run();
    await clock.to(T.speakAtMs + 800);
    switchOff(page, allowed);
    assert.deepEqual(voice.calls.at(-1), ['stop', 150]);
    assert.deepEqual(ambience.calls.at(-1), ['duck', 1, 600]);
    await clock.to(T.speakAtMs + 3200 + T.afterSpeechMs - 1);
    assert.equal(store.phase, 'greeting');
    assert.equal(store.captionWords, WORDS);
    await clock.to(T.speakAtMs + 3200 + T.afterSpeechMs);
    assert.equal(store.phase, 'settling');
  }
  // Another switch changing: the greeting plays on.
  {
    const page = new EventTarget();
    const { store, clock, voice, entrance } = setup(t, { window: page });
    entrance.run();
    await clock.to(T.speakAtMs + 500);
    page.dispatchEvent(
      new CustomEvent(SETTINGS_EVENT, {
        detail: { music: false, clicks: true, motion: true, jarvis: true },
      }),
    );
    assert.equal(voice.speaking(), true);
    assert.equal(
      voice.calls.some(([n]) => n === 'stop'),
      false,
    );
    const end = T.speakAtMs + Math.round(1000 * ((WORDS - 1) * 0.3 + 0.28));
    await clock.to(end + T.afterSpeechMs);
    assert.equal(store.phase, 'settling');
  }
});

test('JARVIS VOICE off between the mark and the clip: the silent path, nothing played', async (t) => {
  const allowed = { on: true };
  const sound = deferred();
  const voice = fakeVoice(fakeClock());
  const { store, clock, entrance } = setup(t, {
    voiceAllowed: () => allowed.on,
    voice: {
      ...voice,
      canSound: () => sound.promise,
      play: (...args) => voice.play(...args),
    },
  });
  entrance.run();
  await clock.to(T.speakAtMs);
  allowed.on = false;
  sound.resolve(true);
  await clock.advance(0);
  assert.equal(store.phase, 'greeting');
  assert.deepEqual(
    voice.calls.filter(([n]) => n === 'play'),
    [],
  );
  await clock.to(T.speakAtMs + T.silentHoldMs + T.afterSpeechMs);
  assert.equal(store.phase, 'settling');
});
