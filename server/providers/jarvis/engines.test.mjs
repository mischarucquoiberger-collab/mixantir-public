import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ELEVENLABS_VOICES,
  createElevenLabsEngine,
  pickVoice,
  wordsFromAlignment,
} from './elevenlabs.js';
import {
  OPENAI_SPEECH_INSTRUCTIONS,
  createOpenAiSpeechEngine,
} from './openaiSpeech.js';
import { NOTES, VoiceFailure, cleanApiKey, unbilled } from './voice.js';
import {
  AUDIO,
  EL_KEY,
  OPENAI_KEY,
  elevenLabsError,
  elevenLabsMissingRight,
  elevenLabsReply,
  elevenLabsVoices,
  fakeFetch,
  openAiError,
  openAiReply,
} from './voice.fixture.mjs';

const ELDRIN = '6WwXjDDEMyNmFG95zycZ';
const FINLEY = 'fnYMz3F5gMEDGMWcH1ex';

test('ElevenLabs: the with-timestamps request is exact and the timings become words', async () => {
  const { calls, fetchImpl } = fakeFetch((url, init) =>
    elevenLabsReply(JSON.parse(init.body).text),
  );
  const engine = createElevenLabsEngine({
    fetchImpl,
    environment: { ELEVENLABS_API_KEY: ` ${EL_KEY} ` },
  });
  assert.equal(engine.configured(), true);
  const clip = await engine.synthesize('Good  evening.');
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://api.elevenlabs.io/v1/text-to-speech/${ELDRIN}/with-timestamps?output_format=mp3_44100_128`,
  );
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].headers, {
    'xi-api-key': EL_KEY,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  assert.deepEqual(calls[0].body, {
    text: 'Good  evening.',
    model_id: 'eleven_flash_v2_5',
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75,
      style: 0,
      use_speaker_boost: true,
      speed: 1,
    },
  });
  assert.deepEqual(clip.audio, AUDIO);
  assert.equal(clip.mime, 'audio/mpeg');
  assert.equal(clip.voice, ELDRIN);
  assert.equal(clip.model, 'eleven_flash_v2_5');
  // 0.1 s per character: "Good" 0-0.4, two spaces, "evening." 0.6-1.4.
  assert.deepEqual(clip.words, [
    { w: 'Good', s: 0, e: 0.4 },
    { w: 'evening.', s: 0.6, e: 1.4 },
  ]);
});

test('ElevenLabs: the owner may name his own voice and model', async () => {
  const { calls, fetchImpl } = fakeFetch(() => elevenLabsReply('Hi'));
  const engine = createElevenLabsEngine({
    fetchImpl,
    environment: {
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_VOICE_ID: 'OwnVoice1234',
      ELEVENLABS_MODEL: 'eleven_v4_turbo',
    },
  });
  const clip = await engine.synthesize('Hi');
  assert.match(calls[0].url, /text-to-speech\/OwnVoice1234\/with-timestamps/);
  assert.equal(calls[0].body.model_id, 'eleven_v4_turbo');
  assert.equal(clip.voice, 'OwnVoice1234');
  // A malformed id or model is not sent; the defaults are.
  const bad = fakeFetch(() => elevenLabsReply('Hi'));
  await createElevenLabsEngine({
    fetchImpl: bad.fetchImpl,
    environment: {
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_VOICE_ID: '../x?y',
      ELEVENLABS_MODEL: 'Bad Model',
    },
  }).synthesize('Hi');
  assert.match(bad.calls[0].url, new RegExp(`/${ELDRIN}/`));
  assert.equal(bad.calls[0].body.model_id, 'eleven_flash_v2_5');
});

test('ElevenLabs: a missing voice moves to the next one and the choice is remembered', async () => {
  const { calls, fetchImpl } = fakeFetch((url) =>
    url.includes(`/${FINLEY}/`)
      ? elevenLabsReply('Hi')
      : elevenLabsError(404, 'voice_not_found'),
  );
  const engine = createElevenLabsEngine({
    fetchImpl,
    environment: {
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_VOICE_ID: 'OwnVoice1234',
    },
  });
  assert.deepEqual(engine.voices(), ['OwnVoice1234', ...ELEVENLABS_VOICES]);
  const first = await engine.synthesize('Hi');
  assert.equal(first.voice, FINLEY);
  assert.deepEqual(
    calls.map((call) => call.url.split('/')[5]),
    ['OwnVoice1234', ELDRIN, FINLEY],
  );
  await engine.synthesize('Again');
  assert.equal(calls.length, 4, 'the remembered voice is asked first');
  assert.match(calls[3].url, new RegExp(`/${FINLEY}/`));
  assert.deepEqual(engine.voices(), [FINLEY]);

  // A voice the account cannot use, and an invalid id, move on too.
  for (const [status, code] of [
    [403, 'voice_access_denied'],
    [400, 'invalid_voice_id'],
  ]) {
    const next = fakeFetch((url) =>
      url.includes(`/${ELDRIN}/`)
        ? elevenLabsError(status, code)
        : elevenLabsReply('Hi'),
    );
    const other = createElevenLabsEngine({
      fetchImpl: next.fetchImpl,
      environment: { ELEVENLABS_API_KEY: EL_KEY },
    });
    assert.equal((await other.synthesize('Hi')).voice, FINLEY);
  }

  // No voice at all, and the account's list (asked once) has none either:
  // a 'voice' failure, remembered for this key.
  const none = fakeFetch(() => elevenLabsError(404, 'voice_not_found'));
  const lost = createElevenLabsEngine({
    fetchImpl: none.fetchImpl,
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  await assert.rejects(lost.synthesize('Hi'), { kind: 'voice' });
  assert.equal(none.calls.length, 3);
  assert.equal(
    none.calls[2].url,
    'https://api.elevenlabs.io/v2/voices?page_size=100',
  );
  assert.deepEqual(lost.voices(), [...ELEVENLABS_VOICES]);
  assert.equal(lost.blocked(), 'voice');
});

test('ElevenLabs: refusals become kinds, never the vendor message', async () => {
  const cases = [
    [elevenLabsError(401, 'invalid_api_key'), 'key'],
    [elevenLabsError(401, 'quota_exceeded'), 'quota'],
    [elevenLabsError(402, 'insufficient_credits'), 'quota'],
    [elevenLabsError(403, 'model_access_denied'), 'access'],
    [elevenLabsError(429, 'concurrent_limit_exceeded'), 'rate'],
    [elevenLabsError(500, 'internal'), 'service'],
    [new Response('<html>bad gateway</html>', { status: 503 }), 'service'],
    [elevenLabsError(400, 'text_too_long'), 'request'],
    [elevenLabsError(422, 'validation_error'), 'request'],
    [Response.json({ audio_base64: '' }), 'service'],
  ];
  for (const [reply, kind] of cases) {
    const engine = createElevenLabsEngine({
      fetchImpl: async () => reply,
      environment: { ELEVENLABS_API_KEY: EL_KEY },
    });
    const failure = await engine.synthesize('Hi').catch((error) => error);
    assert.ok(failure instanceof VoiceFailure, kind);
    assert.equal(failure.kind, kind);
    assert.ok(!failure.message.includes(EL_KEY));
    assert.ok(!failure.message.includes('Upstream says'));
  }
  const timedOut = createElevenLabsEngine({
    fetchImpl: async () => {
      throw new DOMException('timed out', 'TimeoutError');
    },
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  await assert.rejects(timedOut.synthesize('Hi'), { kind: 'timeout' });
});

test('words from alignment: null without usable timings', () => {
  assert.equal(wordsFromAlignment(null), null);
  assert.equal(
    wordsFromAlignment({
      characters: ['a'],
      character_start_times_seconds: [],
      character_end_times_seconds: [0.1],
    }),
    null,
  );
  assert.equal(
    wordsFromAlignment({
      characters: [' '],
      character_start_times_seconds: [0],
      character_end_times_seconds: [0.1],
    }),
    null,
  );
});

test('OpenAI speech: the request is exact, mp3, cedar, a calm British butler', async () => {
  const { calls, fetchImpl } = fakeFetch(() => openAiReply());
  const engine = createOpenAiSpeechEngine({
    fetchImpl,
    environment: { OPENAI_API_KEY: OPENAI_KEY },
  });
  assert.equal(engine.configured(), true);
  const clip = await engine.synthesize('Good evening.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].headers, {
    Authorization: `Bearer ${OPENAI_KEY}`,
    'Content-Type': 'application/json',
  });
  assert.deepEqual(calls[0].body, {
    model: 'gpt-4o-mini-tts',
    voice: 'cedar',
    input: 'Good evening.',
    instructions: OPENAI_SPEECH_INSTRUCTIONS,
    response_format: 'mp3',
  });
  assert.match(OPENAI_SPEECH_INSTRUCTIONS, /calm.*British butler/);
  assert.deepEqual(clip, {
    audio: AUDIO,
    words: null,
    voice: 'cedar',
    model: 'gpt-4o-mini-tts',
    mime: 'audio/mpeg',
  });
  const own = fakeFetch(() => openAiReply());
  await createOpenAiSpeechEngine({
    fetchImpl: own.fetchImpl,
    environment: {
      OPENAI_API_KEY: OPENAI_KEY,
      OPENAI_SPEECH_MODEL: 'gpt-4o-mini-tts-2025-12-15',
      OPENAI_SPEECH_VOICE: 'marin',
    },
  }).synthesize('Hi');
  assert.equal(own.calls[0].body.model, 'gpt-4o-mini-tts-2025-12-15');
  assert.equal(own.calls[0].body.voice, 'marin');
});

test('OpenAI speech: refusals become kinds; the ChatGPT sign-in lock turns it off', async () => {
  const cases = [
    [openAiError(401, 'invalid_api_key'), 'key'],
    [openAiError(429, 'insufficient_quota'), 'quota'],
    [openAiError(429, 'credit_balance_exhausted'), 'quota'],
    [openAiError(429, 'rate_limit_exceeded'), 'rate'],
    [openAiError(503), 'service'],
    [openAiError(400, 'invalid_value'), 'request'],
  ];
  for (const [reply, kind] of cases) {
    const engine = createOpenAiSpeechEngine({
      fetchImpl: async () => reply,
      environment: { OPENAI_API_KEY: OPENAI_KEY },
    });
    const failure = await engine.synthesize('Hi').catch((error) => error);
    assert.equal(failure.kind, kind);
    assert.ok(!failure.message.includes(OPENAI_KEY));
  }
  for (const value of ['true', 'maybe'])
    assert.equal(
      createOpenAiSpeechEngine({
        environment: {
          OPENAI_API_KEY: OPENAI_KEY,
          GEV_PREFER_CODEX_OAUTH: value,
        },
      }).configured(),
      false,
      value,
    );
  assert.equal(
    createOpenAiSpeechEngine({ environment: {} }).configured(),
    false,
  );
});

// The owner's own key (2026-11-30) was a restricted one: Text to Speech and
// Voices read only, and none of the default voices in his account.

test('ElevenLabs: a key that lacks a right is told plainly, never "rejected"', async () => {
  const cases = [
    [elevenLabsMissingRight('text_to_speech'), 'right'],
    [elevenLabsMissingRight('text_to_speech', { shape: 'code' }), 'right'],
    [elevenLabsMissingRight('text_to_speech', { shape: 'message' }), 'right'],
    [
      elevenLabsMissingRight('text_to_speech', { status: 403, shape: 'code' }),
      'right',
    ],
    [
      elevenLabsMissingRight('text_to_speech', {
        status: 403,
        shape: 'feature',
      }),
      'right',
    ],
    // What stays as it was: a wrong key, a quota, a model the plan lacks.
    [elevenLabsError(401, 'invalid_api_key'), 'key'],
    [elevenLabsError(401, 'quota_exceeded'), 'quota'],
    [elevenLabsError(403, 'model_access_denied'), 'access'],
  ];
  for (const [reply, kind] of cases) {
    const engine = createElevenLabsEngine({
      fetchImpl: async () => reply.clone(),
      environment: { ELEVENLABS_API_KEY: EL_KEY },
    });
    const failure = await engine.synthesize('Hi').catch((error) => error);
    assert.ok(failure instanceof VoiceFailure, kind);
    assert.equal(failure.kind, kind);
    assert.ok(!failure.message.includes(EL_KEY));
    assert.ok(!/missing the permission|Upstream/.test(failure.message));
  }
  assert.equal(NOTES.right, 'key lacks the Text to Speech right');
  assert.equal(NOTES.voices, 'key lacks the Voices right');
});

test('keys are trimmed of spaces, line ends and quotes; an empty one is not set', async () => {
  for (const raw of [
    `${EL_KEY}\n`,
    ` ${EL_KEY}\r\n`,
    `"${EL_KEY}"`,
    `'${EL_KEY}'\n`,
    `\t"${EL_KEY}"\r\n`,
  ]) {
    assert.equal(cleanApiKey(raw), EL_KEY, JSON.stringify(raw));
    const { calls, fetchImpl } = fakeFetch(() => elevenLabsReply('Hi'));
    const engine = createElevenLabsEngine({
      fetchImpl,
      environment: { ELEVENLABS_API_KEY: raw },
    });
    assert.equal(engine.configured(), true);
    await engine.synthesize('Hi');
    assert.equal(calls[0].headers['xi-api-key'], EL_KEY, JSON.stringify(raw));
    const openai = fakeFetch(() => openAiReply());
    await createOpenAiSpeechEngine({
      fetchImpl: openai.fetchImpl,
      environment: { OPENAI_API_KEY: raw.replace(EL_KEY, OPENAI_KEY) },
    }).synthesize('Hi');
    assert.equal(
      openai.calls[0].headers.Authorization,
      `Bearer ${OPENAI_KEY}`,
      JSON.stringify(raw),
    );
  }
  for (const raw of ['', ' \n', '""', "''\n", '"\r\n"', undefined]) {
    assert.equal(
      createElevenLabsEngine({
        environment: { ELEVENLABS_API_KEY: raw },
      }).configured(),
      false,
      JSON.stringify(raw),
    );
    assert.equal(
      createOpenAiSpeechEngine({
        environment: { OPENAI_API_KEY: raw },
      }).configured(),
      false,
      JSON.stringify(raw),
    );
  }
});

// An account with three voices: a British woman, an American man and a
// British man; none of the defaults.
const ACCOUNT = [
  ['BritWoman01', 'Alice', { gender: 'female', accent: 'british' }],
  ['UsMan000001', 'Adam', { gender: 'male', accent: 'american' }],
  ['BritMan0001', 'Arthur', { gender: 'male', accent: 'british' }],
];
const account =
  (voices = () => elevenLabsVoices(ACCOUNT), known = ['BritMan0001']) =>
  (url, init) => {
    if (url.startsWith('https://api.elevenlabs.io/v2/voices')) return voices();
    return known.includes(url.split('/')[5])
      ? elevenLabsReply(JSON.parse(init.body).text)
      : elevenLabsError(404, 'voice_not_found');
  };

test('ElevenLabs: no known voice in the account: it lists the voices once and picks a British man', async () => {
  const { calls, fetchImpl } = fakeFetch(account());
  const engine = createElevenLabsEngine({
    fetchImpl,
    environment: { ELEVENLABS_API_KEY: `${EL_KEY}\n` },
  });
  const clip = await engine.synthesize('Hi');
  assert.deepEqual(
    calls.map((call) => [call.method, call.url]),
    [
      [
        'POST',
        `https://api.elevenlabs.io/v1/text-to-speech/${ELDRIN}/with-timestamps?output_format=mp3_44100_128`,
      ],
      [
        'POST',
        `https://api.elevenlabs.io/v1/text-to-speech/${FINLEY}/with-timestamps?output_format=mp3_44100_128`,
      ],
      ['GET', 'https://api.elevenlabs.io/v2/voices?page_size=100'],
      [
        'POST',
        'https://api.elevenlabs.io/v1/text-to-speech/BritMan0001/with-timestamps?output_format=mp3_44100_128',
      ],
    ],
  );
  assert.deepEqual(calls[2].headers, {
    'xi-api-key': EL_KEY,
    Accept: 'application/json',
  });
  assert.equal(calls[2].body, undefined);
  assert.equal(clip.voice, 'BritMan0001');
  assert.deepEqual(clip.learned, {
    id: 'BritMan0001',
    name: 'Arthur',
    after: [...ELEVENLABS_VOICES],
  });
  assert.equal(engine.voiceName(), 'Arthur');
  assert.deepEqual(engine.voices(), ['BritMan0001']);
  // Remembered: the next clip asks that voice only, and is not "learned".
  const next = await engine.synthesize('Again');
  assert.equal(calls.length, 5);
  assert.equal(next.voice, 'BritMan0001');
  assert.equal(next.learned, undefined);
  assert.equal(engine.blocked(), null);
});

test('pickVoice: British and male first, else male, else the first', () => {
  const list = (rows) =>
    rows.map(([voice_id, name, labels]) => ({ voice_id, name, labels }));
  assert.deepEqual(pickVoice(list(ACCOUNT)), {
    id: 'BritMan0001',
    name: 'Arthur',
  });
  assert.deepEqual(pickVoice(list(ACCOUNT.slice(0, 2))), {
    id: 'UsMan000001',
    name: 'Adam',
  });
  // "female" is not "male".
  assert.deepEqual(pickVoice(list(ACCOUNT.slice(0, 1))), {
    id: 'BritWoman01',
    name: 'Alice',
  });
  assert.equal(pickVoice([]), null);
  assert.equal(pickVoice(null), null);
  assert.equal(pickVoice([{ voice_id: '../bad', name: 'x' }]), null);
  // Voices already found missing are not picked again.
  assert.deepEqual(pickVoice(list(ACCOUNT), ['BritMan0001']), {
    id: 'UsMan000001',
    name: 'Adam',
  });
});

test('ElevenLabs: a voices list refused for the Voices right ends the chain, once', async () => {
  const { calls, fetchImpl } = fakeFetch(
    account(() => elevenLabsMissingRight('voices_read')),
  );
  const environment = { ELEVENLABS_API_KEY: EL_KEY };
  const engine = createElevenLabsEngine({ fetchImpl, environment });
  const failure = await engine.synthesize('Hi').catch((error) => error);
  assert.equal(failure.kind, 'voices');
  assert.ok(!failure.message.includes(EL_KEY));
  assert.equal(calls.length, 3);
  assert.equal(engine.blocked(), 'voices');
  // Remembered for the process: no second list, no more requests.
  await assert.rejects(engine.synthesize('Hi'), { kind: 'voices' });
  assert.equal(calls.length, 3);
  // A new key is a new start.
  environment.ELEVENLABS_API_KEY = `${EL_KEY}-2`;
  assert.equal(engine.blocked(), null);

  // A list without a usable voice: 'voice', and blocked as well.
  const empty = fakeFetch(account(() => elevenLabsVoices([])));
  const none = createElevenLabsEngine({
    fetchImpl: empty.fetchImpl,
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  await assert.rejects(none.synthesize('Hi'), { kind: 'voice' });
  assert.equal(none.blocked(), 'voice');
  assert.equal(empty.calls.length, 3);
});

test('ElevenLabs: a saved choice is taken back after a restart, only for the same voices', async () => {
  const fact = {
    id: 'BritMan0001',
    name: 'Arthur',
    after: [...ELEVENLABS_VOICES],
  };
  const { calls, fetchImpl } = fakeFetch(account());
  const engine = createElevenLabsEngine({
    fetchImpl,
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  engine.restore(fact);
  assert.deepEqual(engine.voices(), ['BritMan0001']);
  assert.equal(engine.voiceName(), 'Arthur');
  const clip = await engine.synthesize('Hi');
  assert.equal(calls.length, 1);
  assert.equal(clip.voice, 'BritMan0001');
  assert.equal(clip.learned, undefined);

  // The owner named his own voice since: the saved choice is not used.
  const own = createElevenLabsEngine({
    environment: {
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_VOICE_ID: 'OwnVoice1234',
    },
  });
  own.restore(fact);
  assert.deepEqual(own.voices(), ['OwnVoice1234', ...ELEVENLABS_VOICES]);
  for (const bad of [
    null,
    {},
    { ...fact, id: '../x' },
    { ...fact, after: [] },
  ]) {
    const other = createElevenLabsEngine({
      environment: { ELEVENLABS_API_KEY: EL_KEY },
    });
    other.restore(bad);
    assert.deepEqual(other.voices(), [...ELEVENLABS_VOICES]);
  }

  // A saved voice the account lost: it is dropped and the list is asked.
  const lost = fakeFetch(account(undefined, ['UsMan000001']));
  const gone = createElevenLabsEngine({
    fetchImpl: lost.fetchImpl,
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  gone.restore(fact);
  const again = await gone.synthesize('Hi');
  assert.equal(again.voice, 'UsMan000001');
  assert.deepEqual(
    lost.calls.map((call) => call.url.split('/')[5] || call.url),
    [
      'BritMan0001',
      'https://api.elevenlabs.io/v2/voices?page_size=100',
      'UsMan000001',
    ],
  );
});

// The JARVIS session's review, findings 2 and 3 (2026-11-30).
const EVERY_KEYED_CALL = (calls) => {
  assert.ok(calls.length > 0);
  for (const call of calls)
    assert.equal(call.redirect, 'error', `${call.method} ${call.url}`);
};

test('every keyed request refuses a redirect (the key would follow it to another host)', async () => {
  // ElevenLabs: both fixed voices missing, the account list, its voice.
  const eleven = fakeFetch((url, init) => {
    if (url.includes('/v2/voices'))
      return elevenLabsVoices([['BritMan0001', 'Arthur', { gender: 'male' }]]);
    return url.includes('/BritMan0001/')
      ? elevenLabsReply(JSON.parse(init.body).text)
      : elevenLabsError(404, 'voice_not_found');
  });
  const engine = createElevenLabsEngine({
    fetchImpl: eleven.fetchImpl,
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  assert.equal((await engine.synthesize('Hi')).voice, 'BritMan0001');
  assert.deepEqual(
    eleven.calls.map((call) => call.method),
    ['POST', 'POST', 'GET', 'POST'],
  );
  EVERY_KEYED_CALL(eleven.calls);
  const openai = fakeFetch(() => openAiReply());
  await createOpenAiSpeechEngine({
    fetchImpl: openai.fetchImpl,
    environment: { OPENAI_API_KEY: OPENAI_KEY },
  }).synthesize('Hi');
  EVERY_KEYED_CALL(openai.calls);
});

const failedFetch = (code, { aggregate = false } = {}) => {
  const cause = Object.assign(new Error('connect'), { code });
  return Object.assign(new TypeError('fetch failed'), {
    cause: aggregate ? new AggregateError([cause]) : cause,
  });
};
const engines = {
  elevenlabs: (fetchImpl, options = {}) =>
    createElevenLabsEngine({
      fetchImpl,
      environment: { ELEVENLABS_API_KEY: EL_KEY },
      ...options,
    }),
  openai: (fetchImpl, options = {}) =>
    createOpenAiSpeechEngine({
      fetchImpl,
      environment: { OPENAI_API_KEY: OPENAI_KEY },
      ...options,
    }),
};

test('a request that never left this Mac is "offline" and unbilled; one that may have reached the vendor is not', async () => {
  for (const [name, make] of Object.entries(engines)) {
    // Never sent: refused, no such host, no name server, no route.
    for (const error of [
      failedFetch('ECONNREFUSED'),
      failedFetch('ENOTFOUND', { aggregate: true }),
      failedFetch('EAI_AGAIN'),
      failedFetch('ENETUNREACH'),
      failedFetch('EHOSTUNREACH'),
    ]) {
      const failure = await make(async () => {
        throw error;
      })
        .synthesize('Hi')
        .catch((caught) => caught);
      assert.ok(failure instanceof VoiceFailure, name);
      assert.equal(failure.kind, 'offline', `${name} ${error.cause.code}`);
      assert.equal(failure.status, null);
      assert.equal(unbilled(failure), true, `${name}: given back`);
    }
    // May have been sent: a reset, a timeout, an abort after it went out.
    const reset = await make(async () => {
      throw failedFetch('ECONNRESET');
    })
      .synthesize('Hi')
      .catch((caught) => caught);
    assert.equal(reset.kind, 'timeout', `${name}: reset`);
    assert.equal(unbilled(reset), false);
    const late = await make(
      (url, init) =>
        new Promise((resolve, reject) =>
          init.signal.addEventListener('abort', () =>
            // Whatever the socket says, the request was on its way.
            reject(failedFetch('ECONNREFUSED')),
          ),
        ),
      { timeoutMs: 5 },
    )
      .synthesize('Hi')
      .catch((caught) => caught);
    assert.equal(late.kind, 'timeout', `${name}: aborted`);
    assert.equal(unbilled(late), false);
    const timedOut = await make(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    })
      .synthesize('Hi')
      .catch((caught) => caught);
    assert.equal(timedOut.kind, 'timeout', `${name}: timeout`);
    assert.equal(unbilled(timedOut), false);
    // An answer at all: a body cut in the middle stays billed.
    const cut = await make(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([123, 34]));
              controller.error(failedFetch('ECONNRESET'));
            },
          }),
          { status: 200 },
        ),
    )
      .synthesize('Hi')
      .catch((caught) => caught);
    assert.equal(cut.kind, 'service', `${name}: cut`);
    assert.equal(cut.status, 200);
    assert.equal(unbilled(cut), false);
  }
  assert.equal(NOTES.offline, 'no connection');
});

// A gateway in front of the vendor may answer 502, 504 or a 52x of its own
// after the vendor did the work and billed it (2026-12-01): only a status
// that says for certain nothing was billed gives the characters (and,
// through listen.js, the listening seconds) back.
test('unbilled: a failure with 400, 401, 429, 500 or 503 is given back; 502, 504, 520 or 529 stays counted; a timeout stays counted whatever its status', () => {
  for (const status of [400, 401, 429, 500, 503])
    assert.equal(
      unbilled(new VoiceFailure('service', status)),
      true,
      String(status),
    );
  for (const status of [502, 504, 520, 529])
    assert.equal(
      unbilled(new VoiceFailure('service', status)),
      false,
      String(status),
    );
  assert.equal(unbilled(new VoiceFailure('rate', 429)), true);
  assert.equal(unbilled(new VoiceFailure('key', 401)), true);
  assert.equal(unbilled(new VoiceFailure('timeout', 503)), false);
  assert.equal(unbilled(new VoiceFailure('offline')), true);
  assert.equal(unbilled(new Error('service')), false);
});
