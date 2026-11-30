import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import fsp from 'node:fs/promises';
import { createJarvisService, jarvisProxy } from './jarvis.js';
import { localProviderPlugins } from './local.js';
import { JARVIS_GREETING } from './jarvis/greeting.js';
import { MAX_SPEAK_CHARS } from './jarvis/voice.js';
import { LISTEN_BUSY_NOTE } from './jarvis/listen.js';
import {
  AUDIO,
  EL_KEY,
  OPENAI_KEY,
  ROOT,
  elevenLabsError,
  elevenLabsMissingRight,
  elevenLabsReply,
  elevenLabsVoices,
  fakeClock,
  fakeFetch,
  memoryFs,
  openAiError,
  openAiReply,
  savedLedger,
} from './jarvis/voice.fixture.mjs';

const BOTH = { ELEVENLABS_API_KEY: EL_KEY, OPENAI_API_KEY: OPENAI_KEY };

// The vendor that answers each URL: ElevenLabs by default, OpenAI on its URL.
const vendors =
  ({
    eleven = (text) => elevenLabsReply(text),
    openai = () => openAiReply(),
  } = {}) =>
  (url, init) =>
    url.startsWith('https://api.openai.com/')
      ? openai(JSON.parse(init.body).input)
      : eleven(JSON.parse(init.body).text);

async function serve(
  t,
  {
    environment = {},
    reply = vendors(),
    fs = memoryFs(),
    now = fakeClock(),
    hook = 'configureServer',
    serverName,
  } = {},
) {
  const fetched = fakeFetch(reply);
  const lines = [];
  const plugin = jarvisProxy({
    cacheDir: ROOT,
    ...(serverName ? { serverName } : {}),
    fs,
    fetchImpl: fetched.fetchImpl,
    environment,
    now,
    log: (line) => lines.push(line),
  });
  const mounted = [];
  plugin[hook]({
    middlewares: { use: (prefix, handler) => mounted.push([prefix, handler]) },
  });
  assert.deepEqual(
    mounted.map(([prefix]) => prefix),
    ['/api/jarvis'],
  );
  const [[prefix, handler]] = mounted;
  const seen = { requests: 0 };
  const server = http.createServer((req, res) => {
    seen.requests += 1;
    // What connect does for a mounted middleware: strip the prefix.
    if (!req.url.startsWith(prefix)) {
      res.statusCode = 404;
      return res.end();
    }
    req.url = req.url.slice(prefix.length) || '/';
    handler(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init = {}) => {
    const response = await fetch(`${origin}/api/jarvis${path}`, init);
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      text,
      body: JSON.parse(text),
    };
  };
  return {
    seen,
    fs,
    lines,
    calls: fetched.calls,
    now,
    origin,
    call,
    get: (path, headers = {}) => call(path, { headers }),
    speak: (text, headers = {}) =>
      call('/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body:
          typeof text === 'string'
            ? JSON.stringify({ text })
            : JSON.stringify(text),
      }),
  };
}

// No key, ever, in what the page or the log sees.
function assertNoKey(f, ...answers) {
  for (const text of [...answers.map((answer) => answer.text), ...f.lines]) {
    assert.ok(
      !text.includes(EL_KEY),
      `ElevenLabs key leaked: ${text.slice(0, 80)}`,
    );
    assert.ok(
      !text.includes(OPENAI_KEY),
      `OpenAI key leaked: ${text.slice(0, 80)}`,
    );
    assert.ok(!text.includes('Upstream says'), 'vendor message leaked');
    assert.ok(!text.includes('Incorrect API key'), 'vendor message leaked');
  }
}

test('status: no key, one key, both keys; never a key, no-store, nothing written', async (t) => {
  const none = await serve(t);
  const quiet = await none.get('/status');
  assert.equal(quiet.status, 200);
  assert.equal(quiet.headers.get('cache-control'), 'no-store');
  assert.deepEqual(quiet.body, {
    enabled: true,
    voice: { engine: 'none', note: 'key not set' },
    brain: { ready: false, note: 'key not set' },
    greeting: { text: JARVIS_GREETING, ready: false },
    budget: {
      day: quiet.body.budget.day,
      chars: 0,
      limit: 20000,
      by: { app: 0 },
    },
    listen: {
      ready: false,
      note: 'key not set',
      budget: {
        day: quiet.body.listen.budget.day,
        seconds: 0,
        limit: 1200,
        by: { app: 0 },
      },
    },
  });
  assert.match(quiet.body.budget.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(quiet.body.listen.budget.day, quiet.body.budget.day);

  const eleven = await serve(t, {
    environment: { ELEVENLABS_API_KEY: EL_KEY },
  });
  const el = await eleven.get('/status');
  assert.deepEqual(el.body.voice, { engine: 'elevenlabs', note: '' });
  assert.deepEqual(el.body.brain, { ready: false, note: 'key not set' });

  const openai = await serve(t, {
    environment: {
      OPENAI_API_KEY: OPENAI_KEY,
      JARVIS_VOICE_DAILY_CHARS: '5000',
    },
  });
  const oa = await openai.get('/status');
  assert.deepEqual(oa.body.voice, { engine: 'openai', note: '' });
  assert.deepEqual(oa.body.brain, { ready: true, note: '' });
  assert.equal(oa.body.budget.limit, 5000);

  const both = await serve(t, { environment: BOTH });
  const two = await both.get('/status');
  assert.deepEqual(two.body.voice, { engine: 'elevenlabs', note: '' });
  assert.deepEqual(two.body.brain, { ready: true, note: '' });

  for (const f of [none, eleven, openai, both]) {
    assert.equal(f.calls.length, 0, 'status asks no vendor');
    assert.deepEqual(f.fs.writes, [], 'status writes nothing');
  }
  assertNoKey(both, two);
  // The ChatGPT sign-in lock: no OpenAI speech and no typed chat.
  const locked = await serve(t, {
    environment: { OPENAI_API_KEY: OPENAI_KEY, GEV_PREFER_CODEX_OAUTH: 'true' },
  });
  const lock = await locked.get('/status');
  assert.deepEqual(lock.body.voice, {
    engine: 'none',
    note: 'OpenAI key locked',
  });
  assert.equal(lock.body.brain.ready, false);
});

test('greeting: only the fixed sentence, two callers make one request, then it comes from disk', async (t) => {
  // The vendor answers only once both callers are in.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const f = await serve(t, {
    environment: BOTH,
    reply: async (url, init) => {
      await held;
      return elevenLabsReply(JSON.parse(init.body).text);
    },
  });
  const both = Promise.all([f.get('/greeting'), f.get('/greeting')]);
  while (f.seen.requests < 2 || f.calls.length < 1)
    await new Promise((resolve) => setImmediate(resolve));
  release();
  const [a, b] = await both;
  assert.equal(f.calls.length, 1, 'one vendor request for two callers');
  assert.equal(f.calls[0].body.text, JARVIS_GREETING);
  for (const answer of [a, b]) {
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.equal(answer.body.ok, true);
    assert.equal(answer.body.text, JARVIS_GREETING);
    assert.equal(answer.body.engine, 'elevenlabs');
    assert.equal(answer.body.voice, '6WwXjDDEMyNmFG95zycZ');
    assert.equal(answer.body.model, 'eleven_flash_v2_5');
    assert.equal(answer.body.mime, 'audio/mpeg');
    assert.equal(answer.body.audio, AUDIO.toString('base64'));
    assert.match(answer.body.id, /^[0-9a-f]{64}$/);
    assert.equal(answer.body.cached, false);
    assert.deepEqual(answer.body.words[0], { w: 'Hi,', s: 0, e: 0.3 });
    assert.equal(answer.body.words.length, JARVIS_GREETING.split(' ').length);
  }
  assert.equal((await f.get('/status')).body.greeting.ready, true);
  const again = await f.get('/greeting');
  assert.equal(again.body.cached, true);
  assert.equal(again.body.audio, a.body.audio);
  assert.deepEqual(again.body.words, a.body.words);
  assert.equal(f.calls.length, 1, 'a saved clip makes no request');
  // The greeting route takes no text of its own.
  const asked = await fetch(
    `${f.origin}/api/jarvis/greeting?text=Something%20else`,
  );
  assert.equal((await asked.json()).text, JARVIS_GREETING);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.get('/greeting', {})).status, 200);
  const posted = await fetch(`${f.origin}/api/jarvis/greeting`, {
    method: 'POST',
  });
  assert.equal(posted.status, 405);
  // The day's spend is the greeting's characters, once.
  assert.equal(
    (await f.get('/status')).body.budget.chars,
    JARVIS_GREETING.length,
  );
  assertNoKey(f, a, b, again);
});

test('speak: OpenAI when it is the only key; words null; the clip is saved', async (t) => {
  const f = await serve(t, { environment: { OPENAI_API_KEY: OPENAI_KEY } });
  const answer = await f.speak('  The ISS passes over at\n21:04.  ');
  assert.equal(answer.status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(f.calls[0].body.input, 'The ISS passes over at 21:04.');
  assert.equal(answer.body.engine, 'openai');
  assert.equal(answer.body.voice, 'cedar');
  assert.equal(answer.body.model, 'gpt-4o-mini-tts');
  assert.equal(answer.body.words, null);
  assert.equal(answer.body.text, 'The ISS passes over at 21:04.');
  assert.equal(
    (await f.speak('The ISS passes over at 21:04.')).body.cached,
    true,
  );
  assert.equal(f.calls.length, 1);
  assertNoKey(f, answer);
});

test("speak: an ElevenLabs failure that is not the caller's fault falls through to OpenAI", async (t) => {
  const failures = [
    ['401 key', () => elevenLabsError(401, 'invalid_api_key'), 'key rejected'],
    [
      '402 quota',
      () => elevenLabsError(402, 'insufficient_credits'),
      'quota used up',
    ],
    [
      '403 access',
      () => elevenLabsError(403, 'model_access_denied'),
      'access denied',
    ],
    [
      '429 busy',
      () => elevenLabsError(429, 'rate_limit_exceeded'),
      'vendor busy',
    ],
    ['500 error', () => elevenLabsError(500, 'internal_error'), 'vendor error'],
    [
      'timeout',
      () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      },
      'no answer',
    ],
  ];
  for (const [name, eleven, note] of failures) {
    const f = await serve(t, { environment: BOTH, reply: vendors({ eleven }) });
    const answer = await f.speak('Flying to Lisbon.');
    assert.equal(answer.status, 200, name);
    assert.equal(answer.body.engine, 'openai', name);
    assert.deepEqual(
      f.calls.map((call) => new URL(call.url).host),
      ['api.elevenlabs.io', 'api.openai.com'],
      name,
    );
    assert.ok(
      f.lines.some((line) => line.includes(note)),
      `${name}: ${f.lines}`,
    );
    const status = (await f.get('/status')).body.voice;
    if (['key rejected', 'quota used up'].includes(note)) {
      // A refused key is not asked again for a while; the status says why.
      assert.deepEqual(
        status,
        { engine: 'openai', note: `ElevenLabs ${note}` },
        name,
      );
      await f.speak('Next one.');
      assert.equal(f.calls.length, 3, `${name}: ElevenLabs skipped`);
      f.now.advance(60_000);
      await f.speak('After the pause.');
      assert.equal(new URL(f.calls[3].url).host, 'api.elevenlabs.io', name);
    } else assert.deepEqual(status, { engine: 'elevenlabs', note }, name);
    assertNoKey(f, answer);
  }
});

test("speak: the caller's fault does not fall through; every code has its status", async (t) => {
  const refused = await serve(t, {
    environment: BOTH,
    reply: vendors({ eleven: () => elevenLabsError(400, 'text_too_long') }),
  });
  const upstream = await refused.speak('Hello there.');
  assert.equal(upstream.status, 502);
  assert.deepEqual(upstream.body, {
    ok: false,
    code: 'UPSTREAM',
    note: 'request refused',
  });
  assert.equal(refused.calls.length, 1, 'no OpenAI request after a 400');

  const failing = await serve(t, {
    environment: BOTH,
    reply: vendors({
      eleven: () => elevenLabsError(503, 'system_busy'),
      openai: () => openAiError(429, 'insufficient_quota'),
    }),
  });
  const down = await failing.speak('Hello there.');
  assert.equal(down.status, 502);
  assert.deepEqual(down.body, {
    ok: false,
    code: 'UPSTREAM',
    note: 'quota used up',
  });

  const f = await serve(t, { environment: BOTH });
  for (const [input, note] of [
    ['', 'text missing'],
    ['   \n\t ', 'text missing'],
    ['\u0000\u0007', 'text missing'],
    ['x'.repeat(MAX_SPEAK_CHARS + 1), 'text too long'],
    [{ text: 5 }, 'text missing'],
    [{ text: 'Hi', voice: 'other' }, 'text missing'],
  ]) {
    const answer = await f.speak(input);
    assert.equal(answer.status, 400, JSON.stringify(input).slice(0, 40));
    assert.deepEqual(answer.body, { ok: false, code: 'TEXT', note });
  }
  const plain = await fetch(`${f.origin}/api/jarvis/speak`, {
    method: 'POST',
    body: 'Hi',
  });
  assert.equal(plain.status, 400);
  assert.equal(
    (await f.speak('x'.repeat(MAX_SPEAK_CHARS))).status,
    200,
    '700 is allowed',
  );
  assert.equal(f.calls.length, 1);
  assert.equal((await f.get('/speak')).status, 405);
  assert.equal((await f.get('/nothing')).status, 404);

  const keyless = await serve(t);
  const missing = await keyless.speak('Hello');
  assert.equal(missing.status, 503);
  assert.deepEqual(missing.body, {
    ok: false,
    code: 'KEY_NOT_SET',
    note: 'key not set',
  });
  const greeting = await keyless.get('/greeting');
  assert.equal(greeting.status, 503);
  assert.equal(greeting.body.code, 'KEY_NOT_SET');
  assert.equal(keyless.calls.length, 0);
  assert.deepEqual(keyless.fs.writes, []);
});

test('speak: the daily ceiling and the minute limit; saved clips cost nothing', async (t) => {
  const f = await serve(t, {
    environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '30' },
  });
  assert.equal((await f.speak('0123456789')).status, 200);
  assert.equal((await f.speak('abcdefghij')).status, 200);
  const over = await f.speak('This one is too long.');
  assert.equal(over.status, 429);
  assert.deepEqual(over.body, {
    ok: false,
    code: 'BUDGET',
    note: 'daily voice limit reached',
  });
  assert.equal(f.calls.length, 2);
  assert.equal(
    (await f.speak('0123456789')).body.cached,
    true,
    'a saved clip is free',
  );
  assert.deepEqual((await f.get('/status')).body.budget.chars, 20);
  // The day as saved: this server's part file (budget.js).
  assert.equal((await savedLedger(f.fs, ROOT)).chars, 20);
  f.now.advance(24 * 3600 * 1000);
  assert.equal(
    (await f.speak('This one is too long.')).status,
    200,
    'a new day',
  );

  const busy = await serve(t, { environment: BOTH });
  for (let i = 0; i < 20; i++)
    assert.equal((await busy.speak(`Line ${i}`)).status, 200);
  const limited = await busy.speak('One more.');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.deepEqual(limited.body, {
    ok: false,
    code: 'RATE',
    note: 'too many requests',
  });
  assert.equal(
    (await busy.speak('Line 3')).status,
    200,
    'a saved clip is not limited',
  );
  busy.now.advance(60_000);
  assert.equal((await busy.speak('One more.')).status, 200);
  assert.equal(busy.calls.length, 21);
});

test('JARVIS_ENABLED=0: status says off, the voice routes answer 503 without a request', async (t) => {
  const f = await serve(t, { environment: { ...BOTH, JARVIS_ENABLED: '0' } });
  const status = await f.get('/status');
  assert.equal(status.body.enabled, false);
  assert.deepEqual(status.body.voice, {
    engine: 'none',
    note: 'Jarvis is off',
  });
  assert.equal(status.body.greeting.ready, false);
  for (const answer of [await f.get('/greeting'), await f.speak('Hello')]) {
    assert.equal(answer.status, 503);
    assert.deepEqual(answer.body, {
      ok: false,
      code: 'KEY_NOT_SET',
      note: 'Jarvis is off',
    });
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.fs.writes, []);
  const on = await serve(t, { environment: { ...BOTH, JARVIS_ENABLED: '1' } });
  assert.equal((await on.get('/status')).body.enabled, true);
});

test('the same-site gate refuses cross-site pages on every route, in dev and preview', async (t) => {
  for (const hook of ['configureServer', 'configurePreviewServer']) {
    const f = await serve(t, { environment: BOTH, hook });
    for (const headers of [
      { Origin: 'https://evil.example' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'X-Forwarded-For': '203.0.113.9' },
    ]) {
      assert.equal((await f.get('/status', headers)).status, 403, hook);
      assert.equal((await f.get('/greeting', headers)).status, 403, hook);
      assert.equal((await f.speak('Hello', headers)).status, 403, hook);
    }
    assert.equal(f.calls.length, 0);
    assert.equal(
      (
        await f.get('/status', {
          Origin: f.origin,
          'Sec-Fetch-Site': 'same-origin',
        })
      ).status,
      200,
    );
  }
});

test('registered with the local providers; nothing is fetched, read or written at start or close', async (t) => {
  const touched = [];
  for (const name of [
    'mkdir',
    'writeFile',
    'rename',
    'unlink',
    'readFile',
    'readdir',
  ]) {
    const original = fsp[name].bind(fsp);
    t.mock.method(fsp, name, (...args) => {
      touched.push([name, String(args[0])]);
      return original(...args);
    });
  }
  t.mock.method(globalThis, 'fetch', () => {
    throw new Error('construction must not fetch');
  });
  // Never created: construction must not need it.
  const nominatimStorageDir = '/nonexistent/gev-composition-fixture';
  const plugins = localProviderPlugins({ nominatimStorageDir });
  const jarvis = plugins.filter((plugin) => plugin.name === 'jarvis');
  assert.equal(jarvis.length, 1);
  const closers = [];
  for (const hook of ['configureServer', 'configurePreviewServer']) {
    const uses = [];
    jarvis[0][hook]({
      middlewares: { use: (prefix) => uses.push(prefix) },
      httpServer: {
        once: (event, fn) => closers.push(fn),
        on: (event, fn) => closers.push(fn),
      },
    });
    assert.deepEqual(uses, ['/api/jarvis']);
  }
  for (const close of closers) close();
  assert.deepEqual(
    touched.filter(([, target]) => target.includes('jarvis')),
    [],
  );
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

// The owner's restricted ElevenLabs key (Text to Speech and Voices read
// only, no default voice in his account), 2026-11-30.
const ELEVEN_TTS = 'https://api.elevenlabs.io/v1/text-to-speech/';
const VOICES_URL = 'https://api.elevenlabs.io/v2/voices?page_size=100';
const ownAccount =
  ({
    list = () =>
      elevenLabsVoices([
        ['UsMan000001', 'Adam', { gender: 'male', accent: 'american' }],
        ['BritMan0001', 'Arthur', { gender: 'male', accent: 'british' }],
      ]),
    tts = (voice, text) =>
      voice === 'BritMan0001'
        ? elevenLabsReply(text)
        : elevenLabsError(404, 'voice_not_found'),
  } = {}) =>
  (url, init) => {
    if (url.startsWith('https://api.openai.com/')) return openAiReply();
    if (url === VOICES_URL) return list();
    return tts(
      url.slice(ELEVEN_TTS.length).split('/')[0],
      JSON.parse(init.body).text,
    );
  };
const noRejected = (...texts) => {
  for (const text of texts) assert.ok(!/rejected/.test(text), text);
};

test('a key that lacks the Text to Speech right is told plainly, and OpenAI answers', async (t) => {
  const f = await serve(t, {
    environment: BOTH,
    reply: ownAccount({ tts: () => elevenLabsMissingRight('text_to_speech') }),
  });
  const answer = await f.speak('Flying to Lisbon.');
  assert.equal(answer.status, 200);
  assert.equal(answer.body.engine, 'openai');
  const status = await f.get('/status');
  assert.deepEqual(status.body.voice, {
    engine: 'openai',
    note: 'ElevenLabs key lacks the Text to Speech right',
  });
  assert.ok(
    f.lines.some((line) =>
      line.includes('key lacks the Text to Speech right (HTTP 401)'),
    ),
    String(f.lines),
  );
  // The right may be added in a minute: ElevenLabs rests, then is asked again.
  await f.speak('Next one.');
  assert.equal(f.calls.length, 3);
  f.now.advance(60_000);
  await f.speak('After the pause.');
  assert.ok(f.calls[3].url.startsWith(ELEVEN_TTS));
  noRejected(answer.text, status.text, ...f.lines);
  assertNoKey(f, answer, status);

  // Only the ElevenLabs key: the page hears why there is no voice.
  const alone = await serve(t, {
    environment: { ELEVENLABS_API_KEY: EL_KEY },
    reply: ownAccount({ tts: () => elevenLabsMissingRight('text_to_speech') }),
  });
  const refused = await alone.get('/greeting');
  assert.equal(refused.status, 502);
  assert.deepEqual(refused.body, {
    ok: false,
    code: 'UPSTREAM',
    note: 'key lacks the Text to Speech right',
  });
  const quiet = await alone.get('/status');
  assert.deepEqual(quiet.body.voice, {
    engine: 'none',
    note: 'key lacks the Text to Speech right',
  });
  noRejected(refused.text, quiet.text, ...alone.lines);
  assertNoKey(alone, refused, quiet);
});

test('no known voice: the account list is asked once, its voice is named and the greeting replays after a restart', async (t) => {
  const fs = memoryFs();
  const environment = { ELEVENLABS_API_KEY: `"${EL_KEY}"\n` };
  const first = await serve(t, { environment, fs, reply: ownAccount() });
  const greeting = await first.get('/greeting');
  assert.equal(greeting.status, 200);
  assert.equal(greeting.body.engine, 'elevenlabs');
  assert.equal(greeting.body.voice, 'BritMan0001');
  assert.equal(greeting.body.cached, false);
  assert.deepEqual(
    first.calls.map((call) => call.method),
    ['POST', 'POST', 'GET', 'POST'],
  );
  assert.equal(first.calls[2].url, VOICES_URL);
  assert.equal(first.calls[2].headers['xi-api-key'], EL_KEY);
  const status = await first.get('/status');
  assert.deepEqual(status.body.voice, {
    engine: 'elevenlabs',
    note: '',
    name: 'Arthur',
  });
  assert.equal(status.body.greeting.ready, true);
  const fact = JSON.parse(
    fs.files.get(`${ROOT}/voice/elevenlabs-voice.fact.json`).toString(),
  );
  assert.deepEqual(fact, {
    id: 'BritMan0001',
    name: 'Arthur',
    after: ['6WwXjDDEMyNmFG95zycZ', 'fnYMz3F5gMEDGMWcH1ex'],
  });
  assertNoKey(first, greeting, status);
  for (const file of fs.files.values())
    assert.ok(!file.toString('latin1').includes(EL_KEY), 'key on disk');

  // A new process on the same folder: no request at all for the greeting.
  const second = await serve(t, { environment, fs, reply: ownAccount() });
  const ready = await second.get('/status');
  assert.equal(ready.body.greeting.ready, true);
  const replay = await second.get('/greeting');
  assert.equal(replay.body.cached, true);
  assert.equal(replay.body.voice, 'BritMan0001');
  assert.equal(second.calls.length, 0);
  // A new sentence goes straight to the remembered voice.
  await second.speak('Flying to Lisbon.');
  assert.deepEqual(
    second.calls.map((call) => call.url.slice(ELEVEN_TTS.length).split('/')[0]),
    ['BritMan0001'],
  );
});

test('a voices list refused for the Voices right is no error: OpenAI answers and the status says why', async (t) => {
  const f = await serve(t, {
    environment: BOTH,
    reply: ownAccount({ list: () => elevenLabsMissingRight('voices_read') }),
  });
  const answer = await f.speak('Flying to Lisbon.');
  assert.equal(answer.status, 200);
  assert.equal(answer.body.engine, 'openai');
  assert.deepEqual(
    f.calls.map((call) => new URL(call.url).host + ' ' + call.method),
    [
      'api.elevenlabs.io POST',
      'api.elevenlabs.io POST',
      'api.elevenlabs.io GET',
      'api.openai.com POST',
    ],
  );
  const status = await f.get('/status');
  assert.deepEqual(status.body.voice, {
    engine: 'openai',
    note: 'ElevenLabs key lacks the Voices right',
  });
  // Remembered for the process: the next sentence asks OpenAI only.
  await f.speak('Next one.');
  assert.equal(f.calls.length, 5);
  assert.equal(new URL(f.calls[4].url).host, 'api.openai.com');
  noRejected(answer.text, status.text, ...f.lines);
  assertNoKey(f, answer, status);
});

test('keys: a pasted line end or quotes work; an empty key after trimming is not set', async (t) => {
  const pasted = await serve(t, {
    environment: {
      ELEVENLABS_API_KEY: `${EL_KEY}\r\n`,
      OPENAI_API_KEY: `'${OPENAI_KEY}'`,
    },
  });
  assert.deepEqual((await pasted.get('/status')).body.voice, {
    engine: 'elevenlabs',
    note: '',
  });
  assert.deepEqual((await pasted.get('/status')).body.brain, {
    ready: true,
    note: '',
  });
  await pasted.speak('Hello there.');
  assert.equal(pasted.calls[0].headers['xi-api-key'], EL_KEY);
  for (const raw of ['""\n', ' \r\n', "''"]) {
    const empty = await serve(t, {
      environment: { ELEVENLABS_API_KEY: raw, OPENAI_API_KEY: raw },
    });
    const status = await empty.get('/status');
    assert.deepEqual(status.body.voice, {
      engine: 'none',
      note: 'key not set',
    });
    // The brain reads the key the same way: quotes alone are no key.
    assert.deepEqual(
      status.body.brain,
      { ready: false, note: 'key not set' },
      JSON.stringify(raw),
    );
    const refused = await empty.speak('Hello there.');
    assert.equal(refused.status, 503);
    assert.equal(refused.body.note, 'key not set');
    assert.equal(empty.calls.length, 0);
  }
});

// The money guards after the attack round (break-money, 2026-11-30).
const vendorChars = (calls) =>
  calls
    .filter((call) => call.method === 'POST')
    .reduce((sum, call) => sum + (call.body.text ?? call.body.input).length, 0);

test('money: two servers on one project share the daily ceiling', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const environment = {
    ELEVENLABS_API_KEY: EL_KEY,
    JARVIS_VOICE_DAILY_CHARS: '1000',
  };
  const servers = [1, 2].map(() => {
    const fetched = fakeFetch(vendors());
    const service = createJarvisService({
      cacheDir: ROOT,
      fs,
      fetchImpl: fetched.fetchImpl,
      environment,
      now,
      log: () => {},
    });
    return { ...service, calls: fetched.calls };
  });
  // Both answered a status early in the day (each read the file then).
  for (const server of servers) await server.budget.status();
  const text = (name, i) => `${name}${i} `.padEnd(100, 'x');
  const codes = [];
  for (const [n, server] of servers.entries())
    for (let i = 0; i < 12; i++) {
      now.advance(5000);
      const answer = await server.voice.speak(text(`s${n}-`, i));
      codes.push(answer.ok ? 'ok' : answer.code);
    }
  const sent = servers.reduce((sum, s) => sum + vendorChars(s.calls), 0);
  assert.equal(sent, 1000, 'one ceiling for both');
  assert.equal(codes.filter((code) => code === 'ok').length, 10);
  assert.equal(codes.filter((code) => code === 'BUDGET').length, 14);
  // Each server's part file, added up as every server reads them.
  const saved = await savedLedger(fs, ROOT);
  assert.equal(saved.day, (await servers[0].budget.status()).day);
  assert.equal(saved.chars, 1000);
});

test('money: an hour in which both vendors refuse everything counts nothing; the questions after they recover are spoken', async () => {
  let down = true;
  const fetched = fakeFetch(
    vendors({
      eleven: (text) =>
        down ? elevenLabsError(500, 'internal_error') : elevenLabsReply(text),
      openai: () => (down ? openAiError(500, 'server_error') : openAiReply()),
    }),
  );
  const now = fakeClock();
  const service = createJarvisService({
    cacheDir: ROOT,
    fs: memoryFs(),
    fetchImpl: fetched.fetchImpl,
    environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '20000' },
    now,
    log: () => {},
  });
  const codes = {};
  for (let s = 0; s < 3600; s++) {
    now.advance(1000);
    const answer = await service.voice.speak(`Question number ${s}, short.`);
    const code = answer.ok ? 'ok' : answer.code;
    codes[code] = (codes[code] ?? 0) + 1;
  }
  // Before: {"UPSTREAM":371,"RATE":2400,"BUDGET":829} and 19,996 counted.
  assert.deepEqual(codes, { UPSTREAM: 1200, RATE: 2400 });
  assert.equal(fetched.calls.length, 2400, 'both vendors, 20 a minute');
  assert.equal((await service.budget.status()).chars, 0, 'nothing counted');
  down = false;
  now.advance(60_000);
  const after = ['The vendors are back.', 'And Jarvis speaks again.'];
  for (const text of after) {
    const answer = await service.voice.speak(text);
    assert.equal(answer.ok, true, text);
    assert.equal(answer.engine, 'elevenlabs');
  }
  assert.equal(
    (await service.budget.status()).chars,
    after.join('').length,
    'only what was spoken',
  );
});

test('money: a refusal is given back, so a fall-through counts the text once; a timeout or an unreadable answer stays counted', async (t) => {
  const text = 'Flying to Lisbon.';
  for (const [name, eleven, times] of [
    ['500', () => elevenLabsError(500, 'internal_error'), 1],
    ['429', () => elevenLabsError(429, 'rate_limit_exceeded'), 1],
    ['401', () => elevenLabsError(401, 'invalid_api_key'), 1],
    [
      'timeout (the vendor may have billed)',
      () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      },
      2,
    ],
    [
      '200 without audio (the vendor may have billed)',
      () => Response.json({ audio_base64: '' }),
      2,
    ],
  ]) {
    const f = await serve(t, { environment: BOTH, reply: vendors({ eleven }) });
    const answer = await f.speak(text);
    assert.equal(answer.body.engine, 'openai', name);
    assert.equal(
      (await f.get('/status')).body.budget.chars,
      times * text.length,
      name,
    );
  }
  // The caller's fault ends the chain (no fall-through) and costs nothing.
  const refused = await serve(t, {
    environment: BOTH,
    reply: vendors({ eleven: () => elevenLabsError(400, 'text_too_long') }),
  });
  assert.equal((await refused.speak(text)).body.code, 'UPSTREAM');
  assert.equal((await refused.get('/status')).body.budget.chars, 0);
  // Refused by both: nothing counted, and the file says so.
  const both = await serve(t, {
    environment: BOTH,
    reply: vendors({
      eleven: () => elevenLabsError(503, 'system_busy'),
      openai: () => openAiError(500, 'server_error'),
    }),
  });
  assert.equal((await both.speak(text)).status, 502);
  assert.equal((await both.get('/status')).body.budget.chars, 0);
  assert.equal((await savedLedger(both.fs, ROOT)).chars, 0);
});

// Hold to talk (SPEC 26.4, 27.7): the listening route from the owner's JARVIS
// project, mounted as its author says. The route measures every take from
// its own bytes (listen.js takeSeconds; X-Jarvis-Seconds is a hint it
// ignores), so every take here is a real one: a WAV of a known length.
const TRANSCRIBE = 'https://api.openai.com/v1/audio/transcriptions';

/**
 * A PCM WAV of `seconds`: the 44-byte header and the samples (a quiet tone,
 * so no file could hold it by chance). `rate` × `channels` × 2 bytes a
 * second; `bytes`, when given, is the whole file's length instead.
 */
function wavTake(seconds, { rate = 8000, channels = 1, bytes } = {}) {
  const align = channels * 2;
  const data =
    bytes === undefined ? Math.round(seconds * rate) * align : bytes - 44;
  const take = Buffer.alloc(44 + data);
  take.write('RIFF', 0, 'latin1');
  take.writeUInt32LE(36 + data, 4);
  take.write('WAVE', 8, 'latin1');
  take.write('fmt ', 12, 'latin1');
  take.writeUInt32LE(16, 16);
  take.writeUInt16LE(1, 20);
  take.writeUInt16LE(channels, 22);
  take.writeUInt32LE(rate, 24);
  take.writeUInt32LE(rate * align, 28);
  take.writeUInt16LE(align, 32);
  take.writeUInt16LE(16, 34);
  take.write('data', 36, 'latin1');
  take.writeUInt32LE(data, 40);
  for (let at = 44; at + 1 < take.length; at += 2)
    take.writeInt16LE(Math.round(900 * Math.sin(at / 7)), at);
  return take;
}
// 1.5 s, as the route measures it.
const TAKE = wavTake(1.5);
// The vendors, with OpenAI's transcription answering `heard`.
const withListening =
  (heard = () => Response.json({ text: ' Fly me to Lisbon. ' }), rest = {}) =>
  (url, init) =>
    url === TRANSCRIBE ? heard(init) : vendors(rest)(url, init);
const listen = (f, body = TAKE, headers = {}) =>
  f
    .call('/listen', {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        'X-Jarvis-Seconds': '1.5',
        ...headers,
      },
      body,
    })
    .catch((error) => ({ error }));

test('listen: the status says whether a take would be heard, plainly, and asks nobody', async (t) => {
  for (const [environment, expected] of [
    [{}, { ready: false, note: 'key not set' }],
    [{ ELEVENLABS_API_KEY: EL_KEY }, { ready: false, note: 'key not set' }],
    [{ OPENAI_API_KEY: OPENAI_KEY }, { ready: true, note: '' }],
    [
      { OPENAI_API_KEY: OPENAI_KEY, GEV_PREFER_CODEX_OAUTH: 'true' },
      { ready: false, note: 'OpenAI key locked' },
    ],
    [
      { OPENAI_API_KEY: OPENAI_KEY, JARVIS_ENABLED: '0' },
      { ready: false, note: 'Jarvis is off' },
    ],
  ]) {
    const f = await serve(t, { environment });
    const status = await f.get('/status');
    const { budget, ...ready } = status.body.listen;
    assert.deepEqual(ready, expected, JSON.stringify(expected));
    assert.deepEqual(budget.by, { app: 0 });
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.fs.writes, []);
    assertNoKey(f, status);
  }
});

test('listen: a take is heard through OpenAI; the seconds are counted in <cache>/listen; no key and no audio anywhere', async (t) => {
  const f = await serve(t, {
    environment: { ...BOTH, JARVIS_LISTEN_DAILY_SECONDS: '10' },
    reply: withListening(),
  });
  const heard = await listen(f);
  assert.equal(heard.status, 200);
  assert.equal(heard.headers.get('cache-control'), 'no-store');
  assert.deepEqual(heard.body, {
    ok: true,
    text: 'Fly me to Lisbon.',
    seconds: 1.5,
    engine: 'openai',
    model: 'gpt-4o-mini-transcribe',
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, TRANSCRIBE);
  assert.equal(f.calls[0].redirect, 'error');
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${OPENAI_KEY}`);
  const file = f.calls[0].body.get('file');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), TAKE);
  // The listening day is its own ledger, beside the voice's. The app hands
  // his listen.js its server name, so its part counts under "app".
  const saved = await savedLedger(f.fs, `${ROOT}/listen`);
  assert.equal(saved.chars, 2);
  assert.deepEqual(saved.by, { app: 2 });
  assert.equal(await savedLedger(f.fs, ROOT), null, 'no voice count');
  for (const [name, data] of f.fs.files) {
    assert.ok(name.startsWith(`${ROOT}/`), name);
    assert.ok(!data.includes(TAKE), `audio saved in ${name}`);
    assert.ok(!data.toString('latin1').includes(OPENAI_KEY), name);
  }
  // The day's ceiling, then the plain codes: a take of 9 s is counted as
  // 9 s, whatever its header says.
  const over = await listen(f, wavTake(9), { 'X-Jarvis-Seconds': '0.5' });
  assert.deepEqual(
    [over.status, over.body],
    [429, { ok: false, code: 'LIMIT', note: 'daily listening limit reached' }],
  );
  assert.equal(f.calls.length, 1);
  assertNoKey(f, heard, over);
});

test('listen: no key is 503 KEY_NOT_SET before any request; Jarvis off is the same', async (t) => {
  for (const environment of [
    { ELEVENLABS_API_KEY: EL_KEY },
    { ...BOTH, JARVIS_ENABLED: '0' },
  ]) {
    const f = await serve(t, { environment, reply: withListening() });
    const answer = await listen(f);
    assert.equal(answer.status, 503);
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.code, 'KEY_NOT_SET');
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.fs.writes, []);
  }
});

test('listen: behind the same doors as /speak: the method, the same-site gate, the size cap', async (t) => {
  for (const hook of ['configureServer', 'configurePreviewServer']) {
    const f = await serve(t, {
      environment: BOTH,
      reply: withListening(),
      hook,
    });
    const get = await f.get('/listen');
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
    for (const headers of [
      { Origin: 'https://evil.example' },
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'X-Forwarded-For': '203.0.113.9' },
    ])
      assert.equal(
        (await listen(f, TAKE, headers)).status,
        403,
        `${hook} ${JSON.stringify(headers)}`,
      );
    // A declared length over 2 MB is refused unread.
    const big = await listen(f, Buffer.alloc(2 * 1024 * 1024 + 1));
    assert.deepEqual(
      [big.status, big.body],
      [413, { ok: false, code: 'AUDIO', note: 'audio too large' }],
    );
    // Exactly 2 MB reaches the route whole: a WAV at 48 kHz in stereo, which
    // measures 10.9 s (counted 11), whatever its header says.
    const full = await listen(
      f,
      wavTake(0, { rate: 48000, channels: 2, bytes: 2 * 1024 * 1024 }),
      { 'X-Jarvis-Seconds': '20' },
    );
    assert.equal(full.status, 200, JSON.stringify(full.body));
    assert.equal(full.body.seconds, 11);
    const sent = f.calls.at(-1).body.get('file');
    assert.equal(sent.size, 2 * 1024 * 1024);
    // A take measured over 31 s is refused before anything is sent, and a
    // take that cannot be measured (bytes that are no WebM) is refused
    // before anything is sent too, whatever its size: no bound in bytes
    // holds for Opus, so there is no worst-case count any more.
    for (const [body, type, answer] of [
      [
        wavTake(32),
        'audio/wav',
        [413, { ok: false, code: 'AUDIO', note: 'audio too long' }],
      ],
      [
        Buffer.alloc(31 * 750 + 750, 1),
        'audio/webm;codecs=opus',
        [400, { ok: false, code: 'AUDIO', note: 'audio cannot be measured' }],
      ],
    ])
      assert.deepEqual(
        await listen(f, body, { 'Content-Type': type }).then((heard) => [
          heard.status,
          heard.body,
        ]),
        answer,
        type,
      );
    // MP3 and FLAC are no kind the route hears.
    for (const type of ['audio/mpeg', 'audio/flac'])
      assert.equal(
        (await listen(f, TAKE, { 'Content-Type': type })).status,
        415,
        type,
      );
    // A body that grows past 2 MB without declaring its length is cut off.
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const streamed = await listen(f, stream);
    if (streamed.error === undefined)
      assert.deepEqual(
        [streamed.status, streamed.body.note],
        [413, 'audio too large'],
      );
    assert.equal(f.calls.length, 1, 'only the 2 MB take reached the vendor');
    assert.equal(
      (await listen(f, TAKE, { 'Content-Type': 'text/plain' })).status,
      415,
    );
  }
});

// The listening part file carries the server's name, as the voice's does:
// parts/<day>.<name>.<process>.json (budget.js), so the two servers' seconds
// are told apart in the folder and in /status.
const listenParts = (f) =>
  [...f.fs.files.keys()]
    .filter((key) => key.startsWith(`${ROOT}/listen/parts/`))
    .map((key) => key.slice(`${ROOT}/listen/parts/`.length));

test('listen: the part file is named after the server, "app" by default and another name when given; /status says who listened', async (t) => {
  for (const [serverName, name] of [
    [undefined, 'app'],
    ['jarvis', 'jarvis'],
  ]) {
    const f = await serve(t, {
      environment: BOTH,
      reply: withListening(),
      serverName,
    });
    assert.equal((await listen(f)).status, 200);
    const parts = listenParts(f);
    assert.equal(parts.length, 1, String(parts));
    assert.equal(parts[0].split('.')[1], name, parts[0]);
    const { budget } = (await f.get('/status')).body.listen;
    assert.equal(budget.seconds, 2);
    assert.deepEqual(budget.by, { [name]: 2 });
    // The voice's part carries the same name.
    assert.deepEqual((await f.get('/status')).body.budget.by, { [name]: 0 });
  }
});

test('listen: a take in MP4 (audio/mp4, audio/m4a, audio/x-m4a) is 415 "not audio"; nothing is counted or sent', async (t) => {
  const f = await serve(t, { environment: BOTH, reply: withListening() });
  // The head of an MP4 file, so the refusal is the type's, not the bytes'.
  const mp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypM4A \0\0\0\0M4A mp42', 'latin1'),
    Buffer.alloc(4096, 7),
  ]);
  for (const type of [
    'audio/mp4',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/m4a',
    'audio/x-m4a',
  ]) {
    const refused = await listen(f, mp4, { 'Content-Type': type });
    assert.deepEqual(
      [refused.status, refused.body],
      [415, { ok: false, code: 'AUDIO', note: 'not audio' }],
      type,
    );
  }
  assert.equal(f.calls.length, 0, 'nothing sent');
  assert.deepEqual(f.fs.writes, [], 'nothing counted');
  assert.equal((await f.get('/status')).body.listen.budget.seconds, 0);
});

test('listen: a count that cannot be read just now is BUSY as his listen.js answers it (503, Retry-After 1, his note); nothing sent or counted; the next take is heard', async (t) => {
  const fs = memoryFs();
  let failing = 0;
  const readdir = fs.readdir;
  fs.readdir = async (dir) => {
    if (dir === `${ROOT}/listen/parts` && failing > 0) {
      failing -= 1;
      throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
    }
    return readdir(dir);
  };
  const f = await serve(t, { environment: BOTH, reply: withListening(), fs });
  assert.equal((await listen(f)).status, 200);
  failing = 3;
  const blip = await listen(f);
  assert.equal(blip.status, 503);
  assert.equal(blip.headers.get('retry-after'), '1');
  assert.deepEqual(blip.body, {
    ok: false,
    code: 'BUSY',
    note: LISTEN_BUSY_NOTE,
  });
  assert.equal(failing, 0, 'the count was tried three times');
  assert.equal(f.calls.length, 1, 'nothing sent');
  assert.equal((await savedLedger(f.fs, `${ROOT}/listen`)).chars, 2);
  // The trouble passed: the next take is heard and counted.
  assert.equal((await listen(f)).status, 200);
  assert.equal(f.calls.length, 2);
  assert.equal((await savedLedger(f.fs, `${ROOT}/listen`)).chars, 4);
});

test('the voice and the listening day: a corrupt ledger closes its own day with its own limit code and a plain note', async (t) => {
  const fs = memoryFs();
  const now = fakeClock();
  await fs.mkdir(`${ROOT}/listen`, { recursive: true });
  await fs.writeFile(`${ROOT}/budget.json`, '{"day":"20');
  const f = await serve(t, {
    environment: BOTH,
    fs,
    now,
    reply: withListening(),
  });
  const spoken = await f.speak('Flying to Lisbon.');
  assert.deepEqual(
    [spoken.status, spoken.body],
    [429, { ok: false, code: 'BUDGET', note: 'voice budget unreadable' }],
  );
  assert.equal((await f.get('/status')).body.budget.closed, true);
  // The listening day is its own ledger and stays open.
  assert.equal((await listen(f)).status, 200);
  await fs.writeFile(`${ROOT}/listen/budget.json`, 'garbage');
  const heard = await listen(f);
  assert.deepEqual(
    [heard.status, heard.body],
    [429, { ok: false, code: 'LIMIT', note: 'daily listening limit reached' }],
  );
  assert.equal(f.calls.length, 1, 'only the first take reached a vendor');
  assert.deepEqual(
    f.lines.map((line) => line.slice(0, line.indexOf(' file'))),
    ['[jarvis] the voice budget', '[jarvis] the listening budget'],
  );
  assert.ok(f.lines[0].includes(`${ROOT}/budget.json`));
  assert.ok(f.lines[1].includes(`${ROOT}/listen/budget.json`));
  assertNoKey(f, spoken, heard);
});

test('money: a request that never left this Mac is given back; one that may have reached the vendor is not', async (t) => {
  const text = 'Flying to Lisbon.';
  const failed = (code) => () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect'), { code }),
    });
  };
  // Offline: both engines refused at the socket, nothing counted.
  for (const code of [
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ENETUNREACH',
    'EHOSTUNREACH',
  ]) {
    const f = await serve(t, {
      environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '20' },
      reply: vendors({ eleven: failed(code), openai: failed(code) }),
    });
    for (let i = 0; i < 5; i++) {
      const answer = await f.speak(`${text} ${i}`);
      assert.deepEqual(
        [answer.status, answer.body],
        [502, { ok: false, code: 'UPSTREAM', note: 'no connection' }],
        code,
      );
    }
    assert.equal((await f.get('/status')).body.budget.chars, 0, code);
    assert.ok(f.lines.some((line) => line.includes('no connection')));
    // One engine offline: the other speaks, and the text counts once.
    const one = await serve(t, {
      environment: BOTH,
      reply: vendors({ eleven: failed(code) }),
    });
    assert.equal((await one.speak(text)).body.engine, 'openai', code);
    assert.equal((await one.get('/status')).body.budget.chars, text.length);
  }
  // A reset after connecting, or a timeout: it may have been billed.
  for (const eleven of [
    failed('ECONNRESET'),
    () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    },
  ]) {
    const f = await serve(t, {
      environment: BOTH,
      reply: vendors({ eleven }),
    });
    assert.equal((await f.speak(text)).body.engine, 'openai');
    assert.equal(
      (await f.get('/status')).body.budget.chars,
      2 * text.length,
      'kept',
    );
  }
});

test("money: a request refused by the day's ceiling or by its text uses no slot of the minute", async (t) => {
  const f = await serve(t, {
    environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '30' },
  });
  for (let i = 0; i < 25; i++) {
    const over = await f.speak(`This sentence is far too long, ${i}.`);
    assert.equal(over.body.code, 'BUDGET', `over ${i}`);
    assert.equal((await f.speak('')).body.code, 'TEXT');
    assert.equal(
      (await f.speak('x'.repeat(MAX_SPEAK_CHARS + 1))).body.code,
      'TEXT',
    );
  }
  assert.equal(f.calls.length, 0);
  // All twenty of the minute's slots are still there.
  for (const letter of 'abcdefghijklmnopqrst')
    assert.equal((await f.speak(letter)).status, 200, letter);
  const limited = await f.speak('u');
  assert.equal(limited.body.code, 'RATE');
  assert.equal(f.calls.length, 20);
});

// A BLIP IS ANSWERED AS A BLIP (2026-12-01): a day's count that cannot be
// read just now (budget.js reserve() null) is not the day's ceiling.
test("speak: a count that cannot be read just now is BUSY (503, Retry-After 1, its own note) and gives the minute's slot back; the next clip is made; the ceiling is still BUDGET", async (t) => {
  const fs = memoryFs();
  let failing = 0;
  const readdir = fs.readdir;
  fs.readdir = async (dir) => {
    if (dir === `${ROOT}/parts` && failing > 0) {
      failing -= 1;
      throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
    }
    return readdir(dir);
  };
  const f = await serve(t, {
    environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '40' },
    fs,
  });
  // Counted: a clip.
  assert.equal((await f.speak('0123456789')).status, 200);
  // Busy, many times over: each one is BUSY, sends nothing, keeps nothing.
  for (let i = 0; i < 22; i++) {
    failing = 3;
    const blip = await f.speak(`Flying to Lisbon ${i}.`);
    assert.equal(blip.status, 503, `blip ${i}`);
    assert.equal(blip.headers.get('retry-after'), '1');
    assert.deepEqual(blip.body, {
      ok: false,
      code: 'BUSY',
      note: 'voice count not readable just now',
    });
  }
  assert.equal(f.calls.length, 1, 'no busy request reached a vendor');
  const status = (await f.get('/status')).body.budget;
  assert.equal(status.chars, 10, 'nothing counted');
  assert.equal(status.closed, undefined, 'the day stays open');
  assert.equal(status.stale, undefined);
  // The trouble passed: the next clip is made.
  assert.equal((await f.speak('abcdefghij')).status, 200);
  // Over the ceiling: BUDGET with its note, as before.
  const over = await f.speak('This one is far too long.');
  assert.deepEqual(
    [over.status, over.body],
    [429, { ok: false, code: 'BUDGET', note: 'daily voice limit reached' }],
  );
  assert.equal(over.headers.get('retry-after'), null);
  // Every busy refusal gave its minute's slot back: 2 clips were made, so
  // 18 more fit in this minute and the 19th is RATE.
  for (let i = 0; i < 18; i++)
    assert.equal((await f.speak(String.fromCharCode(65 + i))).status, 200);
  assert.equal((await f.speak('z')).body.code, 'RATE');
});

// A count that cannot be SAVED just now (its own part's write or rename
// fails: a full disk, EMFILE) is a blip too: BUSY, never BUDGET.
for (const step of ['writeFile', 'rename'])
  test(`speak: a count whose save fails (${step}, ENOSPC) is BUSY (503), not BUDGET; nothing sent or counted, the next clip is made`, async (t) => {
    const fs = memoryFs();
    let failing = 0;
    const real = fs[step];
    fs[step] = async (target, ...rest) => {
      if (String(target).startsWith(`${ROOT}/parts/`) && failing > 0) {
        failing -= 1;
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      }
      return real(target, ...rest);
    };
    const f = await serve(t, {
      environment: { ...BOTH, JARVIS_VOICE_DAILY_CHARS: '40' },
      fs,
    });
    assert.equal((await f.speak('0123456789')).status, 200);
    failing = 1;
    const blip = await f.speak('Flying to Lisbon.');
    assert.equal(blip.status, 503);
    assert.equal(blip.headers.get('retry-after'), '1');
    assert.equal(blip.body.code, 'BUSY');
    assert.notEqual(blip.body.code, 'BUDGET');
    assert.equal(failing, 0, 'the save was tried');
    assert.equal(f.calls.length, 1, 'nothing sent to a vendor');
    const status = (await f.get('/status')).body.budget;
    assert.equal(status.chars, 10, 'nothing counted');
    assert.equal(status.closed, undefined, 'the day stays open');
    // The disk takes writes again: the next clip is made and counted.
    assert.equal((await f.speak('abcdefghij')).status, 200);
    assert.equal((await f.get('/status')).body.budget.chars, 20);
    assert.equal((await savedLedger(f.fs, ROOT)).chars, 20);
  });

test('money: a request refused by the minute keeps no characters', async (t) => {
  const f = await serve(t, { environment: BOTH });
  const said = [];
  for (let i = 0; i < 20; i++) {
    said.push(`Line ${i}`);
    assert.equal((await f.speak(said.at(-1))).status, 200);
  }
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await f.speak(`Refused by the minute ${i}.`)).body.code,
      'RATE',
    );
  const chars = said.join('').length;
  assert.equal((await f.get('/status')).body.budget.chars, chars);
  assert.equal((await savedLedger(f.fs, ROOT)).chars, chars);
  assert.equal(f.calls.length, 20);
});

test('listen: at most two takes in flight; a third is refused as RATE without reaching the vendor, and a refusal that needs no take holds no slot', async (t) => {
  const f = await serve(t, { environment: BOTH, reply: withListening() });
  // Two takes whose bodies stall (a client that sends slowly, or parks).
  const parked = [];
  const stalled = () => {
    let release;
    const done = new Promise((resolve) => (release = resolve));
    parked.push(release);
    return new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(TAKE));
      },
      async pull(controller) {
        await done;
        controller.close();
      },
    });
  };
  const send = (body) =>
    f.call('/listen', {
      method: 'POST',
      duplex: 'half',
      headers: {
        'Content-Type': 'audio/wav',
        'X-Jarvis-Seconds': '1.5',
      },
      body,
    });
  const first = send(stalled());
  const second = send(stalled());
  // Let both reach the route.
  for (let i = 0; i < 200 && f.seen.requests < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(f.seen.requests, 2);
  const third = await listen(f);
  assert.deepEqual(
    [third.status, third.body],
    [429, { ok: false, code: 'RATE', note: 'too many takes' }],
  );
  assert.equal(third.headers.get('retry-after'), '60');
  // Not audio is answered at once and does not take a slot either.
  const wrong = await listen(f, TAKE, { 'Content-Type': 'text/plain' });
  assert.deepEqual(
    [wrong.status, wrong.body],
    [415, { ok: false, code: 'AUDIO', note: 'not audio' }],
  );
  assert.equal(f.calls.length, 0, 'nothing reached the vendor yet');
  for (const release of parked) release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  // The slots are free again.
  assert.equal((await listen(f)).status, 200);
  assert.equal(f.calls.length, 3);
});
