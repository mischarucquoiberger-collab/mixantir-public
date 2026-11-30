// src/jarvis/speaker.test.mjs — Jarvis answers out loud: speakable text, the
// two clips in order, the orb and the music while he speaks, interruption at
// every moment, the switch and the voice notes, and the chat's three events.
// Every request goes to a fake fetch; clips "play" on a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUDGET_NOTE,
  CHAT_EVENTS,
  CODE_WORDS,
  SPEAK_LIMIT,
  SPEAK_TIMEOUT_MS,
  createSpeaker,
  limitSpeech,
  speakableText,
  splitFirstSentence,
} from './speaker.js';
import { createVoicePlayer } from './voicePlayer.js';
import { SETTINGS_EVENT } from '../audio/soundSettings.js';
import {
  fakeClock as sharedClock,
  fakeVoice as sharedVoice,
} from '../testSupport/jarvisFakes.mjs';

// Every promise chain that can move without the clock has moved.
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

// Timers run only when the test moves the clock.
function fakeClock() {
  let time = 0;
  let next = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) {
      timers.set(++next, { at: time + ms, fn });
      return next;
    },
    clearTimeout: (id) => timers.delete(id),
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        await settle();
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await settle();
      }
      time = end;
      await settle();
    },
  };
}

// Each request waits until the test answers it; an abort rejects it.
function fakeFetch() {
  const requests = [];
  const fetch = (url, options) =>
    new Promise((resolve, reject) => {
      const request = {
        url,
        options,
        text: JSON.parse(options.body).text,
        aborted: false,
        answer(body, status = 200) {
          resolve({
            ok: status >= 200 && status < 300,
            status,
            json: async () => body,
          });
        },
        fail: () => reject(new TypeError('Failed to fetch')),
      };
      options.signal?.addEventListener('abort', () => {
        request.aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
      requests.push(request);
    });
  return { fetch, requests };
}

const clipFor = (text) => ({
  ok: true,
  id: `id-${text.length}`,
  text,
  engine: 'elevenlabs',
  voice: 'v',
  model: 'm',
  mime: 'audio/mpeg',
  audio: Buffer.from(text).toString('base64'),
  words: null,
  cached: false,
});

// A voice player on the fake clock: a clip starts at once (onStart), sounds
// for 1 s, reports its loudness, then ends; stop() ends it at once. `early`
// answers play() as the clip starts instead of as it ends. As the real
// player, a clip that cannot play still calls onEnd.
function fakeVoice(clock, { early = false, played = true } = {}) {
  const log = [];
  let active = null;
  return {
    log,
    plays: [],
    stops: [],
    speaking: () => Boolean(active),
    play(clip, { onStart, onLevel, onEnd } = {}) {
      this.plays.push(clip.text);
      log.push(`play:${clip.text}`);
      if (!played) {
        onEnd?.();
        return Promise.resolve({
          played: false,
          reason: 'locked',
          durationMs: 0,
        });
      }
      return new Promise((resolve) => {
        const finish = (result) => {
          clock.clearTimeout(active.timer);
          clock.clearTimeout(active.level);
          active = null;
          log.push(`end:${clip.text}`);
          if (result.played) onEnd?.();
          if (!early) resolve(result);
        };
        active = {
          finish,
          level: clock.setTimeout(
            () => onLevel?.(0.6, new Float32Array(12)),
            100,
          ),
          timer: clock.setTimeout(
            () => finish({ played: true, durationMs: 1000 }),
            1000,
          ),
        };
        onStart?.();
        if (early) resolve({ played: true, durationMs: 1000 });
      });
    },
    stop(fadeMs = 150) {
      this.stops.push(fadeMs);
      active?.finish({ played: false, reason: 'stopped', durationMs: 0 });
    },
  };
}

function rig({
  voiceKind = 'elevenlabs',
  jarvis = true,
  early,
  played,
  ...extra
} = {}) {
  const clock = fakeClock();
  const { fetch, requests } = fakeFetch();
  const voice = fakeVoice(clock, { early, played });
  const moods = [];
  const store = {
    voice: voiceKind,
    note: '',
    mood: 'idle',
    setMood(mood) {
      store.mood = mood;
      moods.push(`store:${mood}`);
    },
    setVoice(kind, note) {
      store.voice = kind;
      store.note = note;
    },
  };
  const orb = {
    moods: [],
    levels: [],
    setMood(mood) {
      orb.moods.push(mood);
    },
    setLevel(level, bands) {
      orb.levels.push(level === null ? null : [level, bands?.length]);
    },
  };
  const ducks = [];
  const ambience = { setDuck: (level, ms) => ducks.push([level, ms]) };
  const sound = { jarvis };
  const speaker = createSpeaker({
    window: new EventTarget(),
    fetch,
    voice,
    orb,
    ambience,
    store,
    settings: () => sound,
    clock,
    ...extra,
  });
  return { clock, requests, voice, store, orb, ducks, sound, speaker, moods };
}

test('answers are made speakable: marks, link addresses, code and emoji go', () => {
  assert.equal(
    speakableText(
      '**Paris** is the capital of [France](https://en.wikipedia.org/wiki/France_(country)). 🇫🇷 Want _more_? `Tokyo` is 👍🏽 next.',
    ),
    'Paris is the capital of France. Want more? Tokyo is next.',
  );
  assert.equal(
    speakableText('Here it is:\n```js\nconst a = 1;\n```\nDone.'),
    `Here it is: ${CODE_WORDS}. Done.`,
  );
  // Back-to-back blocks are named once; an unclosed block runs to the end.
  assert.equal(
    speakableText('```\n```\n~~~\nx\n~~~\nAfter.\n```py\nprint(1)'),
    `${CODE_WORDS}. After. ${CODE_WORDS}.`,
  );
  assert.equal(
    speakableText(
      '# Cameras\n- Tokyo: 3 live\n- Osaka\n> See https://example.com/a?b=1 now',
    ),
    'Cameras. Tokyo: 3 live. Osaka. See example.com now.',
  );
  assert.equal(
    speakableText(
      '| City | Cams |\n|---|---|\n| Tokyo | 3 |\n\n---\n![map](x.png)',
    ),
    'City, Cams. Tokyo, 3. map.',
  );
  assert.equal(
    speakableText('snake_case_name and 2*3*4'),
    'snake_case_name and 2*3*4.',
  );
  assert.equal(speakableText('😀 🚀'), '');
  assert.equal(speakableText(null), '');
});

test('speech keeps at most 700 characters, cut at a sentence end', () => {
  const sentence = 'The camera wall shows forty live streams. ';
  const long = sentence.repeat(30).trim();
  const kept = limitSpeech(long);
  assert.ok(kept.length <= SPEAK_LIMIT);
  assert.ok(kept.length > SPEAK_LIMIT - sentence.length);
  assert.ok(kept.endsWith('streams.'));
  // No sentence end in reach: cut at a word, marked as cut.
  const words = limitSpeech('word '.repeat(300).trim());
  assert.ok(words.length <= SPEAK_LIMIT);
  assert.ok(words.endsWith('word…'));
  assert.equal(limitSpeech('Short.'), 'Short.');
});

test('the first sentence is split from the rest', () => {
  assert.deepEqual(splitFirstSentence('Flying to Tokyo. It is 9 am there!'), [
    'Flying to Tokyo.',
    'It is 9 am there!',
  ]);
  // "e.g. the" goes on; a decimal point is no end.
  assert.deepEqual(
    splitFirstSentence('Layers, e.g. the flights, are on at 2.5 km. Done.'),
    ['Layers, e.g. the flights, are on at 2.5 km.', 'Done.'],
  );
  assert.deepEqual(splitFirstSentence('東京へ飛びます。晴れです。'), [
    '東京へ飛びます。',
    '晴れです。',
  ]);
  assert.deepEqual(splitFirstSentence('Just one sentence.'), [
    'Just one sentence.',
    '',
  ]);
});

test('say asks for both clips at once and plays them in order with the orb and the duck', async () => {
  const { clock, requests, voice, store, orb, ducks, speaker, moods } = rig();
  const said = speaker.say('**Flying** to Tokyo. It is 9 am there.');
  await settle();
  assert.deepEqual(
    requests.map((r) => [r.url, r.options.method, r.text]),
    [
      ['/api/jarvis/speak', 'POST', 'Flying to Tokyo.'],
      ['/api/jarvis/speak', 'POST', 'It is 9 am there.'],
    ],
  );
  assert.equal(requests[0].options.headers['Content-Type'], 'application/json');
  assert.equal(requests[0].options.cache, 'no-store');
  assert.equal(store.mood, 'thinking');
  assert.deepEqual(ducks, []);
  requests[0].answer(clipFor('Flying to Tokyo.'));
  await settle();
  assert.deepEqual(voice.plays, ['Flying to Tokyo.']);
  assert.equal(store.mood, 'speaking');
  assert.deepEqual(orb.moods.at(-1), 'speaking');
  assert.deepEqual(ducks, [[0.5, 250]]);
  assert.equal(speaker.speaking(), true);
  await clock.advance(150);
  assert.deepEqual(orb.levels, [[0.6, 12]]);
  requests[1].answer(clipFor('It is 9 am there.'));
  await clock.advance(900);
  assert.deepEqual(voice.plays, ['Flying to Tokyo.', 'It is 9 am there.']);
  assert.equal(store.mood, 'speaking');
  await clock.advance(1000);
  assert.deepEqual(await said, { spoken: true, reason: 'done' });
  assert.deepEqual(voice.log, [
    'play:Flying to Tokyo.',
    'end:Flying to Tokyo.',
    'play:It is 9 am there.',
    'end:It is 9 am there.',
  ]);
  assert.equal(store.mood, 'idle');
  assert.equal(orb.moods.at(-1), 'idle');
  assert.equal(orb.levels.at(-1), null);
  assert.deepEqual(ducks, [
    [0.5, 250],
    [1, 600],
  ]);
  assert.deepEqual(moods, ['store:thinking', 'store:speaking', 'store:idle']);
  assert.equal(speaker.speaking(), false);
  assert.deepEqual(voice.stops, []);
});

test('the rest waits for the first sentence even when it answers first', async () => {
  const { clock, requests, voice, speaker } = rig();
  const said = speaker.say('One. Two and three.');
  await settle();
  requests[1].answer(clipFor('Two and three.'));
  await clock.advance(500);
  assert.deepEqual(voice.plays, []);
  requests[0].answer(clipFor('One.'));
  await settle();
  assert.deepEqual(voice.plays, ['One.']);
  await clock.advance(1000);
  assert.deepEqual(voice.plays, ['One.', 'Two and three.']);
  await clock.advance(1000);
  assert.equal((await said).spoken, true);
});

test('a player that answers as the clip starts still plays the clips in order', async () => {
  const { clock, requests, voice, speaker } = rig({ early: true });
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  await clock.advance(500);
  assert.deepEqual(voice.log, ['play:One.']);
  await clock.advance(600);
  assert.deepEqual(voice.log, ['play:One.', 'end:One.', 'play:Two.']);
  await clock.advance(1000);
  assert.deepEqual(await said, { spoken: true, reason: 'done' });
});

test('a single sentence is one request', async () => {
  const { clock, requests, speaker } = rig();
  const said = speaker.say('Done.');
  await settle();
  assert.deepEqual(
    requests.map((r) => r.text),
    ['Done.'],
  );
  requests[0].answer(clipFor('Done.'));
  await clock.advance(1100);
  assert.equal((await said).spoken, true);
});

test('nothing is asked or played with the switch off, a quiet voice or nothing to say', async () => {
  for (const [name, options, text] of [
    ['switch-off', { jarvis: false }, 'Hello there.'],
    ['voice-none', { voiceKind: 'none' }, 'Hello there.'],
    ['voice-off', { voiceKind: 'off' }, 'Hello there.'],
    ['voice-locked', { voiceKind: 'locked' }, 'Hello there.'],
    ['empty', {}, '   '],
    ['empty', {}, '🚀✨'],
    ['empty', {}, undefined],
  ]) {
    const { requests, voice, store, ducks, speaker } = rig(options);
    store.mood = 'thinking';
    assert.deepEqual(await speaker.say(text), { spoken: false, reason: name });
    assert.equal(requests.length, 0, name);
    assert.deepEqual(voice.plays, [], name);
    assert.deepEqual(ducks, [], name);
    assert.equal(store.mood, 'idle', name);
  }
  // The switch is read at each answer.
  const { requests, sound, speaker } = rig();
  sound.jarvis = false;
  await speaker.say('Hello.');
  sound.jarvis = true;
  void speaker.say('Hello.');
  await settle();
  assert.equal(requests.length, 1);
  speaker.stop();
});

test('a refused clip sets the voice note and stays silent', async () => {
  // BUDGET: the note; the voice stays what it was.
  {
    const { requests, voice, store, ducks, speaker } = rig();
    const said = speaker.say('One. Two.');
    await settle();
    requests[0].answer({ ok: false, code: 'BUDGET', note: 'daily limit' }, 429);
    assert.deepEqual(await said, { spoken: false, reason: 'BUDGET' });
    assert.equal(store.note, BUDGET_NOTE);
    assert.equal(store.voice, 'elevenlabs');
    assert.equal(requests[1].aborted, true, 'the rest is dropped');
    assert.deepEqual(voice.plays, []);
    assert.deepEqual(ducks, []);
    assert.equal(store.mood, 'idle');
  }
  // KEY_NOT_SET: no voice from now on, so the next answer asks nothing.
  {
    const { requests, store, speaker } = rig();
    const said = speaker.say('Hello.');
    await settle();
    requests[0].answer(
      { ok: false, code: 'KEY_NOT_SET', note: 'key not set' },
      503,
    );
    assert.equal((await said).reason, 'KEY_NOT_SET');
    assert.equal(store.voice, 'none');
    assert.equal(store.note, '');
    assert.deepEqual(await speaker.say('Again.'), {
      spoken: false,
      reason: 'voice-none',
    });
    assert.equal(requests.length, 1);
  }
  // Others (rate, upstream, a network fault, no JSON) leave the store alone.
  for (const answer of [
    (r) => r.answer({ ok: false, code: 'RATE', note: 'slow down' }, 429),
    (r) => r.answer({ ok: false, code: 'UPSTREAM' }, 502),
    (r) => r.answer({ ok: true, audio: '' }),
    (r) => r.answer(null, 500),
    (r) => r.fail(),
  ]) {
    const { requests, voice, store, speaker } = rig();
    const said = speaker.say('Hello.');
    await settle();
    answer(requests[0]);
    assert.equal((await said).spoken, false);
    assert.equal(store.note, '');
    assert.equal(store.voice, 'elevenlabs');
    assert.deepEqual(voice.plays, []);
    assert.equal(store.mood, 'idle');
  }
});

// A BLIP IS ANSWERED AS A BLIP (2026-12-01): BUSY is the server's day count
// that could not be read just now, not the day's ceiling.
test('a BUSY clip sets no note and leaves the voice alone; the next clip is asked and plays', async () => {
  const { clock, requests, voice, store, speaker } = rig();
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(
    { ok: false, code: 'BUSY', note: 'voice count not readable just now' },
    503,
  );
  assert.deepEqual(await said, { spoken: false, reason: 'BUSY' });
  assert.equal(store.note, '', 'no ceiling note');
  assert.notEqual(store.note, BUDGET_NOTE);
  assert.equal(store.voice, 'elevenlabs', 'the voice stays');
  assert.deepEqual(voice.plays, []);
  assert.equal(store.mood, 'idle');
  // The next answer is asked of the server as usual, and plays.
  const again = speaker.say('Three.');
  await settle();
  assert.equal(requests.length, 3, 'the next clip was asked');
  assert.equal(requests[2].text, 'Three.');
  requests[2].answer(clipFor('Three.'));
  await settle();
  await clock.advance(1100);
  assert.deepEqual(await again, { spoken: true, reason: 'done' });
  assert.deepEqual(voice.plays, ['Three.']);
  // A BUSY rest after a spoken first sentence: the first stays spoken and
  // no note is set.
  const twice = speaker.say('Four. Five.');
  await settle();
  requests[3].answer(clipFor('Four.'));
  requests[4].answer(
    { ok: false, code: 'BUSY', note: 'voice count not readable just now' },
    503,
  );
  await settle();
  await clock.advance(1100);
  assert.deepEqual(await twice, { spoken: true, reason: 'BUSY' });
  assert.equal(store.note, '');
});

test('a failed rest leaves the first sentence spoken; a good clip clears the budget note', async () => {
  const { clock, requests, voice, store, speaker } = rig();
  store.note = BUDGET_NOTE;
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  requests[1].answer({ ok: false, code: 'UPSTREAM' }, 502);
  await settle();
  assert.equal(store.note, '');
  await clock.advance(1100);
  assert.deepEqual(await said, { spoken: true, reason: 'UPSTREAM' });
  assert.deepEqual(voice.plays, ['One.']);
  assert.equal(store.mood, 'idle');
});

test('a clip the player could not sound ends the answer quietly', async () => {
  const { requests, voice, store, ducks, speaker, moods } = rig({
    played: false,
  });
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  assert.deepEqual(await said, { spoken: false, reason: 'not-played' });
  // The second part is still tried; neither sounded, so no speaking, no dip.
  assert.deepEqual(voice.plays, ['One.', 'Two.']);
  assert.equal(store.mood, 'idle');
  assert.deepEqual(moods, ['store:thinking', 'store:idle']);
  assert.deepEqual(ducks, []);
});

test('stop while the clips are asked for: the requests drop, late clips never play', async () => {
  const { clock, requests, voice, store, ducks, orb, speaker } = rig();
  const said = speaker.say('One. Two.');
  await settle();
  speaker.stop();
  assert.deepEqual(
    requests.map((r) => r.aborted),
    [true, true],
  );
  assert.deepEqual(await said, { spoken: false, reason: 'stopped' });
  assert.equal(store.mood, 'idle');
  // Answers that still arrive are dropped.
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  await clock.advance(3000);
  assert.deepEqual(voice.plays, []);
  assert.deepEqual(voice.stops, []);
  assert.deepEqual(ducks, []);
  assert.deepEqual(orb.levels, []);
});

test('stop during the first clip fades the voice and drops the rest', async () => {
  const { clock, requests, voice, store, ducks, orb, speaker } = rig();
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  await clock.advance(300);
  speaker.stop();
  assert.deepEqual(voice.stops, [150]);
  assert.deepEqual(await said, { spoken: false, reason: 'stopped' });
  requests[1].answer(clipFor('Two.'));
  await clock.advance(3000);
  assert.deepEqual(voice.plays, ['One.']);
  assert.equal(store.mood, 'idle');
  assert.equal(orb.levels.at(-1), null);
  assert.deepEqual(ducks, [
    [0.5, 250],
    [1, 600],
  ]);
});

test('stop between the clips: nothing more plays and the duck lets go', async () => {
  const { clock, requests, voice, store, ducks, speaker } = rig();
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  await clock.advance(1100);
  assert.equal(store.mood, 'speaking');
  speaker.stop();
  // No clip was sounding, so there is nothing to fade.
  assert.deepEqual(voice.stops, []);
  assert.deepEqual(await said, { spoken: true, reason: 'stopped' });
  requests[1].answer(clipFor('Two.'));
  await clock.advance(3000);
  assert.deepEqual(voice.plays, ['One.']);
  assert.equal(store.mood, 'idle');
  assert.deepEqual(ducks.at(-1), [1, 600]);
});

test('stop during the second clip fades it; stop when quiet does nothing', async () => {
  const { clock, requests, voice, store, ducks, speaker } = rig();
  speaker.stop();
  assert.deepEqual(voice.stops, []);
  assert.deepEqual(ducks, []);
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  await clock.advance(1500);
  assert.deepEqual(voice.plays, ['One.', 'Two.']);
  speaker.stop();
  assert.deepEqual(voice.stops, [150]);
  assert.deepEqual(await said, { spoken: true, reason: 'stopped' });
  assert.equal(store.mood, 'idle');
  assert.deepEqual(ducks, [
    [0.5, 250],
    [1, 600],
  ]);
});

test('a second say ends the first: only the new answer is heard', async () => {
  const { clock, requests, voice, store, speaker } = rig();
  const first = speaker.say('Old one. Old two.');
  await settle();
  requests[0].answer(clipFor('Old one.'));
  await clock.advance(200);
  const second = speaker.say('New answer.');
  assert.deepEqual(voice.stops, [150]);
  assert.deepEqual(await first, { spoken: false, reason: 'stopped' });
  await settle();
  requests[1].answer(clipFor('Old two.'));
  requests[2].answer(clipFor('New answer.'));
  await clock.advance(1100);
  assert.deepEqual(voice.plays, ['Old one.', 'New answer.']);
  assert.deepEqual(await second, { spoken: true, reason: 'done' });
  assert.equal(store.mood, 'idle');
});

test('faults in the orb, the music or the player never throw', async () => {
  const clock = fakeClock();
  const { fetch, requests } = fakeFetch();
  const boom = () => {
    throw new Error('boom');
  };
  const speaker = createSpeaker({
    window: new EventTarget(),
    fetch,
    voice: { play: boom, stop: boom },
    orb: { setMood: boom, setLevel: boom },
    ambience: { setDuck: boom },
    store: { voice: 'openai', setMood: boom, setVoice: boom },
    settings: () => ({ jarvis: true }),
    clock,
  });
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  assert.deepEqual(await said, { spoken: false, reason: 'not-played' });
  // A fetch that throws at once, settings that throw, no voice at all.
  const quiet = createSpeaker({
    fetch: boom,
    voice: { play: () => Promise.resolve({ played: true }) },
    settings: () => ({ jarvis: true }),
    clock,
  });
  assert.equal((await quiet.say('Hello.')).spoken, false);
  const broken = createSpeaker({ fetch, settings: boom, clock });
  assert.deepEqual(await broken.say('Hello.'), {
    spoken: false,
    reason: 'switch-off',
  });
  assert.equal(
    (await createSpeaker({ fetch, clock }).say('Hi.')).reason,
    'unwired',
  );
  speaker.stop();
  speaker.dispose();
});

test('the music handle may come later, and the duck level is a parameter', async () => {
  const clock = fakeClock();
  const { fetch, requests } = fakeFetch();
  const voice = fakeVoice(clock);
  const ducks = [];
  let handle = null;
  const speaker = createSpeaker({
    fetch,
    voice,
    ambience: () => handle,
    store: { voice: 'unknown', setMood() {}, setVoice() {} },
    settings: () => ({ jarvis: true }),
    duck: 0.3,
    clock,
  });
  handle = { setDuck: (level, ms) => ducks.push([level, ms]) };
  const said = speaker.say('Hello.');
  await settle();
  requests[0].answer(clipFor('Hello.'));
  await clock.advance(1100);
  assert.equal((await said).spoken, true);
  assert.deepEqual(ducks, [
    [0.3, 250],
    [1, 600],
  ]);
});

test('attach follows the chat: pending thinks and interrupts, reply speaks, idle rests', async () => {
  const { clock, requests, voice, store, orb, speaker } = rig();
  const chat = new EventTarget();
  const detach = speaker.attach(chat);
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.pending));
  assert.equal(store.mood, 'thinking');
  assert.equal(orb.moods.at(-1), 'thinking');
  chat.dispatchEvent(
    new CustomEvent(CHAT_EVENTS.reply, {
      detail: { text: 'Flying to Tokyo. Clear skies.' },
    }),
  );
  await settle();
  assert.equal(requests.length, 2);
  requests[0].answer(clipFor('Flying to Tokyo.'));
  await clock.advance(300);
  assert.equal(store.mood, 'speaking');
  // A new question interrupts him at once.
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.pending));
  assert.deepEqual(voice.stops, [150]);
  assert.equal(store.mood, 'thinking');
  assert.equal(orb.moods.at(-1), 'thinking');
  requests[1].answer(clipFor('Clear skies.'));
  await clock.advance(3000);
  assert.deepEqual(voice.plays, ['Flying to Tokyo.']);
  assert.equal(store.mood, 'thinking');
  // That turn ends without an answer.
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.idle));
  assert.equal(store.mood, 'idle');
  assert.equal(orb.moods.at(-1), 'idle');
  // A reply with the switch off: words only, the orb rests.
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.pending));
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.reply, { detail: {} }));
  await settle();
  assert.equal(store.mood, 'idle');
  assert.equal(requests.length, 2);
  // Detached, the events do nothing.
  detach();
  chat.dispatchEvent(new CustomEvent(CHAT_EVENTS.pending));
  assert.equal(store.mood, 'idle');
});

test('attach listens on the window by default, once, until disposed', async () => {
  const win = new EventTarget();
  const moods = [];
  const speaker = createSpeaker({
    window: win,
    fetch: () => new Promise(() => {}),
    voice: { play() {}, stop() {} },
    store: { voice: 'openai', setMood: (m) => moods.push(m), setVoice() {} },
    settings: () => ({ jarvis: true }),
  });
  speaker.attach();
  speaker.attach();
  win.dispatchEvent(new Event(CHAT_EVENTS.pending));
  assert.deepEqual(moods, ['thinking']);
  win.dispatchEvent(
    new CustomEvent(CHAT_EVENTS.reply, { detail: { text: 'Hello.' } }),
  );
  assert.deepEqual(moods, ['thinking', 'thinking']);
  speaker.dispose();
  assert.deepEqual(moods, ['thinking', 'thinking', 'idle']);
  win.dispatchEvent(new Event(CHAT_EVENTS.pending));
  assert.deepEqual(moods, ['thinking', 'thinking', 'idle']);
});

test('the orb may be asked for each time: one that comes late is driven, one that goes is not', async () => {
  const { clock, requests, orb: real, speaker } = rig();
  // Built with a getter (src/jarvis/start.js): no orb at first.
  let current = null;
  const late = rig({ orb: () => current });
  const said = late.speaker.say('Tokyo. It is 9 am there.');
  await settle();
  late.requests[0].answer(clipFor('Tokyo.'));
  await settle();
  await late.clock.advance(150);
  assert.deepEqual(
    late.orb.moods,
    [],
    'no orb yet: nothing is driven, nothing throws',
  );
  // The orb comes up while he speaks: from his next clip it follows his voice.
  current = late.orb;
  late.requests[1].answer(clipFor('It is 9 am there.'));
  await late.clock.advance(2500);
  assert.ok(late.orb.levels.length > 1, 'the late orb follows the voice');
  assert.deepEqual(await said, { spoken: true, reason: 'done' });
  assert.equal(late.orb.moods.at(-1), 'idle');
  assert.equal(late.orb.levels.at(-1), null);
  // Gone again (lost): nothing more reaches it.
  current = null;
  const before = [late.orb.moods.length, late.orb.levels.length];
  late.speaker.say('Paris.');
  await settle();
  late.requests[2].answer(clipFor('Paris.'));
  await late.clock.advance(2000);
  assert.deepEqual([late.orb.moods.length, late.orb.levels.length], before);
  // A plain orb object still works as before.
  speaker.say('Rome.');
  await settle();
  requests[0].answer(clipFor('Rome.'));
  await clock.advance(2000);
  assert.equal(real.moods.at(-1), 'idle');
});

// The microphone's live conversation (src/voice/sessionCommands.js) and the
// JARVIS VOICE switch silence him at once, at every moment of an answer.
const voiceStart = () => new CustomEvent(CHAT_EVENTS.voice);
const switchedOff = (sound) => {
  sound.jarvis = false;
  return new CustomEvent(SETTINGS_EVENT, {
    detail: { music: true, clicks: true, motion: true, jarvis: false },
  });
};

for (const [name, silence] of [
  ['the microphone starts', (rig) => voiceStart()],
  ['JARVIS VOICE goes off', (rig) => switchedOff(rig.sound)],
]) {
  test(`${name} while he speaks the first clip: silent within a tick, the rest never plays`, async () => {
    const r = rig();
    const { clock, requests, voice, store, orb, ducks, speaker } = r;
    const page = new EventTarget();
    speaker.attach(page);
    const said = speaker.say('First part. Second part keeps going.');
    await settle();
    requests[0].answer(clipFor('First part.'));
    await clock.advance(400);
    assert.equal(speaker.speaking(), true);
    assert.equal(store.mood, 'speaking');
    page.dispatchEvent(silence(r));
    assert.equal(speaker.speaking(), false);
    assert.equal(store.mood, 'idle');
    assert.equal(orb.moods.at(-1), 'idle');
    assert.deepEqual(voice.stops, [150], 'the voice fades');
    assert.deepEqual(ducks, [
      [0.5, 250],
      [1, 600],
    ]);
    assert.equal(requests[1].aborted, true);
    assert.deepEqual(await said, { spoken: false, reason: 'stopped' });
    requests[1].answer(clipFor('Second part keeps going.'));
    await clock.advance(5000);
    assert.deepEqual(voice.plays, ['First part.']);
    assert.equal(requests.length, 2, 'nothing more is asked for');
    assert.equal(store.mood, 'idle');
  });

  test(`${name} while the clips are fetched or between them: nothing plays later`, async () => {
    // Thinking: the fetch is given up.
    {
      const r = rig();
      const { clock, requests, voice, store, ducks, speaker } = r;
      const page = new EventTarget();
      speaker.attach(page);
      const said = speaker.say('One. Two.');
      await settle();
      assert.equal(store.mood, 'thinking');
      page.dispatchEvent(silence(r));
      assert.equal(store.mood, 'idle');
      assert.deepEqual(
        requests.map((each) => each.aborted),
        [true, true],
      );
      assert.deepEqual(await said, { spoken: false, reason: 'stopped' });
      requests[0].answer(clipFor('One.'));
      requests[1].answer(clipFor('Two.'));
      await clock.advance(5000);
      assert.deepEqual(voice.plays, []);
      assert.deepEqual(ducks, []);
      assert.equal(requests.length, 2);
    }
    // Between the clips: the first has ended, the second is still coming.
    {
      const r = rig();
      const { clock, requests, voice, store, ducks, speaker } = r;
      const page = new EventTarget();
      speaker.attach(page);
      const said = speaker.say('One. Two.');
      await settle();
      requests[0].answer(clipFor('One.'));
      await clock.advance(1100);
      assert.equal(store.mood, 'speaking');
      page.dispatchEvent(silence(r));
      assert.equal(speaker.speaking(), false);
      assert.equal(store.mood, 'idle');
      assert.deepEqual(ducks.at(-1), [1, 600]);
      assert.deepEqual(await said, { spoken: true, reason: 'stopped' });
      requests[1].answer(clipFor('Two.'));
      await clock.advance(5000);
      assert.deepEqual(voice.plays, ['One.']);
    }
  });
}

test('the switch staying on, another switch, or a detached speaker change nothing', async () => {
  const { clock, requests, voice, sound, speaker } = rig();
  const page = new EventTarget();
  const detach = speaker.attach(page);
  const said = speaker.say('One. Two.');
  await settle();
  requests[0].answer(clipFor('One.'));
  await clock.advance(300);
  // The music switched off: Jarvis's switch is still on.
  page.dispatchEvent(
    new CustomEvent(SETTINGS_EVENT, {
      detail: { music: false, clicks: true, motion: true, jarvis: true },
    }),
  );
  assert.equal(speaker.speaking(), true);
  detach();
  page.dispatchEvent(voiceStart());
  page.dispatchEvent(switchedOff(sound));
  assert.equal(speaker.speaking(), true);
  requests[1].answer(clipFor('Two.'));
  await clock.advance(2000);
  assert.deepEqual(await said, { spoken: true, reason: 'done' });
  assert.deepEqual(voice.plays, ['One.', 'Two.']);
});

test('the microphone starting with nothing said only rests the orb', () => {
  const { store, voice, ducks, speaker } = rig();
  const page = new EventTarget();
  speaker.attach(page);
  page.dispatchEvent(new CustomEvent(CHAT_EVENTS.pending));
  assert.equal(store.mood, 'thinking');
  page.dispatchEvent(voiceStart());
  assert.equal(store.mood, 'idle');
  assert.deepEqual(voice.stops, []);
  assert.deepEqual(ducks, []);
});

// A clip the player cannot sound is not spoken: the shared fake and the real
// player both call onEnd on a failure, as the real one does.
test('a clip that cannot sound (shared fake) shows no speaking and no dip; the second part is tried', async () => {
  const clock = sharedClock();
  const { fetch, requests } = fakeFetch();
  const failing = sharedVoice(clock, { played: false });
  const moods = [];
  const ducks = [];
  const speaker = createSpeaker({
    fetch,
    voice: failing,
    ambience: { setDuck: (level, ms) => ducks.push([level, ms]) },
    store: {
      voice: 'elevenlabs',
      setMood: (m) => moods.push(m),
      setVoice() {},
    },
    settings: () => ({ jarvis: true }),
    clock,
  });
  const said = speaker.say('One. Two.');
  await clock.advance(0);
  requests[0].answer(clipFor('One.'));
  requests[1].answer(clipFor('Two.'));
  assert.deepEqual(await said, { spoken: false, reason: 'not-played' });
  assert.deepEqual(
    failing.calls.filter(([name]) => name === 'play'),
    [
      ['play', 'One.'],
      ['play', 'Two.'],
    ],
  );
  assert.deepEqual(moods, ['thinking', 'idle']);
  assert.deepEqual(ducks, []);
  assert.equal(speaker.speaking(), false);
});

test('a first clip that fails and a second that plays: speaking and the dip only with the sound', async () => {
  const clock = sharedClock();
  const { fetch, requests } = fakeFetch();
  const good = sharedVoice(clock);
  let first = true;
  const voice = {
    play(clip, hooks) {
      if (first) {
        first = false;
        hooks.onEnd?.();
        return Promise.resolve({
          played: false,
          reason: 'decode',
          durationMs: 0,
        });
      }
      return good.play(clip, hooks);
    },
    stop: (ms) => good.stop(ms),
  };
  const moods = [];
  const ducks = [];
  const speaker = createSpeaker({
    fetch,
    voice,
    ambience: { setDuck: (level, ms) => ducks.push([level, ms]) },
    store: {
      voice: 'elevenlabs',
      setMood: (m) => moods.push(m),
      setVoice() {},
    },
    settings: () => ({ jarvis: true }),
    clock,
  });
  const said = speaker.say('One. Two.');
  await clock.advance(0);
  requests[0].answer(clipFor('One.'));
  await clock.advance(0);
  assert.deepEqual(moods, ['thinking']);
  assert.deepEqual(ducks, []);
  requests[1].answer(clipFor('Two.'));
  await clock.advance(0);
  assert.deepEqual(moods, ['thinking', 'speaking']);
  assert.deepEqual(ducks, [[0.5, 250]]);
  await clock.advance(4000);
  assert.deepEqual(await said, { spoken: true, reason: 'not-played' });
  assert.deepEqual(moods, ['thinking', 'speaking', 'idle']);
  assert.deepEqual(ducks, [
    [0.5, 250],
    [1, 600],
  ]);
});

test('the real player without Web Audio, or with bytes that do not decode: not spoken', async () => {
  class BadContext {
    state = 'running';
    currentTime = 0;
    sampleRate = 48000;
    destination = {};
    createGain = () => ({ gain: { value: 1 }, connect() {} });
    createAnalyser = () => ({
      fftSize: 2048,
      frequencyBinCount: 1024,
      connect() {},
    });
    decodeAudioData(data, ok, bad) {
      const error = new Error('not audio');
      bad?.(error);
      return Promise.reject(error);
    }
  }
  for (const [name, extra] of [
    ['unsupported', {}],
    ['decode', { AudioContext: BadContext }],
  ]) {
    const player = createVoicePlayer({
      window: {
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        atob: globalThis.atob,
        ...extra,
      },
    });
    const { requests, store, ducks, speaker, moods } = rig({ voice: player });
    const said = speaker.say('One. Two.');
    await settle();
    requests[0].answer(clipFor('One.'));
    requests[1].answer(clipFor('Two.'));
    assert.deepEqual(await said, { spoken: false, reason: 'not-played' }, name);
    assert.equal(player.state().last.reason, name);
    assert.equal(player.state().plays, 2, `${name}: the second part is tried`);
    assert.deepEqual(moods, ['store:thinking', 'store:idle'], name);
    assert.deepEqual(ducks, [], name);
    assert.equal(store.mood, 'idle');
    player.dispose();
  }
});

test('a web address inside a sentence is said by its host name', () => {
  assert.equal(
    speakableText(
      'See [the docs](https://example.com/a_b) or https://foo.bar/x?y=1 or www.x.com.',
    ),
    'See the docs or foo.bar or x.com.',
  );
  assert.equal(
    speakableText('The guide at https://docs.example.com/guide?x=1 has it.'),
    'The guide at docs.example.com has it.',
  );
  assert.equal(
    speakableText(
      'Live feeds come from <https://www.cameras.example.org/live> today.',
    ),
    'Live feeds come from cameras.example.org today.',
  );
  // An address alone on its line (or a list of them) still goes.
  assert.equal(
    speakableText(
      'Sources:\n- https://a.example.com/x\nhttps://b.example.com\nDone.',
    ),
    'Sources: Done.',
  );
});

test('a speak request not answered in 45 s is given up: the orb rests', async () => {
  const { clock, requests, voice, store, ducks, speaker } = rig();
  assert.equal(SPEAK_TIMEOUT_MS, 45_000);
  const said = speaker.say('One. Two.');
  await settle();
  await clock.advance(SPEAK_TIMEOUT_MS - 1);
  assert.equal(store.mood, 'thinking');
  assert.deepEqual(
    requests.map((each) => each.aborted),
    [false, false],
  );
  await clock.advance(1);
  assert.deepEqual(await said, { spoken: false, reason: 'NETWORK' });
  assert.deepEqual(
    requests.map((each) => each.aborted),
    [true, true],
  );
  assert.equal(store.mood, 'idle');
  assert.deepEqual(voice.plays, []);
  assert.deepEqual(ducks, []);
  // An answered request leaves no timer behind; the next answer is spoken.
  const next = speaker.say('Hello.');
  await settle();
  requests[2].answer(clipFor('Hello.'));
  await clock.advance(1100);
  assert.deepEqual(await next, { spoken: true, reason: 'done' });
  await clock.advance(SPEAK_TIMEOUT_MS);
  assert.equal(store.mood, 'idle');
});
