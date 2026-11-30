// Voice and chat without a key (R3): the page asks the server's key status
// before a key-bearing voice or chat request, so a keyless server is never
// sent a request it would refuse (no failed request, no console error), and a
// keyed server sees exactly today's requests plus at most one status request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRealtimeBackend } from './realtimeBackend.js';
import { createTextChat } from './textChat.js';
import { _resetVoiceKeyStatusForTest } from './textProtocol.js';
import { harness } from '../testSupport/geminiNativeHarness.mjs';
import { openAiRealtimeProxy } from '../../server/providers/openai.js';
import { createVoiceKeyStatusHandler } from '../../server/providers/openai/realtime.js';

const STATUS = '/api/voice/status';

test.beforeEach(() => _resetVoiceKeyStatusForTest());

/**
 * A fake page fetch: answers the status with `status` (an object, a status
 * code, or a function), and every other route with `route(url, init)`.
 * Records each request and whether its answer failed (not ok).
 */
function fakePage(t, { status, route = () => assert.fail('unexpected') }) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const entry = { url: String(url), init };
    requests.push(entry);
    let response;
    if (entry.url === STATUS) {
      if (typeof status === 'function') response = await status(init);
      else if (typeof status === 'number')
        response = Response.json({}, { status });
      else response = Response.json(status);
    } else response = await route(entry.url, init);
    entry.failed = !response.ok;
    return response;
  });
  return requests;
}

const tokenReply = () =>
  Response.json({
    value: 'ephemeral-test',
    session: { model: 'compatible-model' },
    expires_at: Math.floor(Date.now() / 1000) + 60,
  });
const openAiChatReply = () =>
  Response.json({
    content: { role: 'assistant', content: 'Done.' },
    finishReason: 'stop',
  });
const geminiChatReply = () =>
  Response.json({
    content: { role: 'model', parts: [{ text: 'Done.' }] },
    finishReason: 'STOP',
  });
const withoutSignal = ({ signal, ...rest }) => rest;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

// ---- OpenAI voice token -------------------------------------------------

test('voice without an OpenAI key: no failed request, the token route is not asked', async (t) => {
  const requests = fakePage(t, { status: { openai: false, gemini: false } });
  const backend = createRealtimeBackend();
  for (let press = 0; press < 2; press++) {
    await assert.rejects(backend.requestToken(), (error) => {
      assert.equal(error.code, 'API_KEY_MISSING');
      assert.equal(error.message, 'OPENAI_API_KEY is not set');
      return true;
    });
  }
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, STATUS],
  );
  assert.equal(requests.filter((r) => r.failed).length, 0);
  assert.equal(requests[0].init.method, 'POST');
});

test('voice with an OpenAI key: today’s token requests plus one status per page', async (t) => {
  // Today: an injected transport is never asked about the status.
  const today = [];
  const before = createRealtimeBackend({
    tokenTransport: async (url, init) => {
      today.push({ url, init: withoutSignal(init) });
      return tokenReply();
    },
  });
  await before.requestToken();
  await before.requestToken({ tier: 'mini' });

  const requests = fakePage(t, {
    status: { openai: true, gemini: true },
    route: () => tokenReply(),
  });
  const backend = createRealtimeBackend();
  await backend.requestToken();
  await backend.requestToken({ tier: 'mini' });
  // A second backend on the same page does not ask again.
  await createRealtimeBackend().requestToken();
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, ...today.map((r) => r.url), today[0].url],
  );
  assert.deepEqual(
    requests.slice(1, 3).map((r) => withoutSignal(r.init)),
    today.map((r) => r.init),
  );
});

test('ChatGPT OAuth voice never asks the key status', async (t) => {
  const requests = fakePage(t, {
    status: { openai: false, gemini: false },
    route: () => tokenReply(),
  });
  await createRealtimeBackend().requestToken({ authMode: 'oauth' });
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/realtime/token?tier=standard&auth=oauth'],
  );
});

test('a failed or unreadable status goes on as today, and is not asked again', async (t) => {
  for (const status of [
    404,
    500,
    () => {
      throw new TypeError('offline');
    },
    () => new Response('not json'),
    () => Response.json([true]),
  ]) {
    _resetVoiceKeyStatusForTest();
    t.mock.restoreAll();
    const requests = fakePage(t, {
      status,
      route: () =>
        Response.json(
          { error: 'OPENAI_API_KEY is not set', code: 'API_KEY_MISSING' },
          { status: 503 },
        ),
    });
    const backend = createRealtimeBackend();
    await assert.rejects(backend.requestToken(), { code: 'API_KEY_MISSING' });
    await assert.rejects(backend.requestToken(), { code: 'API_KEY_MISSING' });
    assert.deepEqual(
      requests.map((r) => r.url),
      [
        STATUS,
        '/api/realtime/token?tier=standard',
        '/api/realtime/token?tier=standard',
      ],
    );
  }
});

test('a status slower than 2 s goes on as today', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let statusSignal;
  const requests = fakePage(t, {
    status: (init) => {
      statusSignal = init.signal;
      return new Promise(() => {});
    },
    route: () => tokenReply(),
  });
  const pending = createRealtimeBackend().requestToken();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS],
  );
  t.mock.timers.tick(1999);
  await Promise.resolve();
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  const minted = await pending;
  assert.equal(minted.token, 'ephemeral-test');
  assert.equal(statusSignal.aborted, true);
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, '/api/realtime/token?tier=standard'],
  );
});

test('two requests at once share one status request', async (t) => {
  const requests = fakePage(t, {
    status: { openai: true, gemini: true },
    route: () => tokenReply(),
  });
  const backend = createRealtimeBackend();
  await Promise.all([backend.requestToken(), backend.requestToken()]);
  assert.deepEqual(
    requests.map((r) => r.url),
    [
      STATUS,
      '/api/realtime/token?tier=standard',
      '/api/realtime/token?tier=standard',
    ],
  );
});

test('an injected transport or another endpoint never asks the status', async (t) => {
  const requests = fakePage(t, {
    status: { openai: false, gemini: false },
    route: () => tokenReply(),
  });
  await createRealtimeBackend({
    tokenEndpoint: '/api/other/token',
  }).requestToken();
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/other/token?tier=standard'],
  );
});

// ---- Typed chat (OpenAI and Gemini) -------------------------------------

async function chatTurn(options, text = 'Show me Austin') {
  const events = [];
  const chat = createTextChat({
    emit: (event) => events.push(event),
    runAction: async () => ({ ok: true }),
    ...options,
  });
  chat.start();
  assert.equal(chat.sendText(text), true);
  for (let i = 0; i < 50; i++) {
    await settled();
    const last = events.findLast((event) => event.type === 'state');
    if (last && ['error', 'listening'].includes(last.state) && i > 0) break;
  }
  chat.stop();
  return events;
}
const errorDetail = (events) =>
  events.find((event) => event.type === 'state' && event.state === 'error')
    ?.detail;

for (const [provider, keyEnv, endpoint, reply] of [
  ['openai', 'OPENAI_API_KEY', '/api/openai/chat', openAiChatReply],
  ['gemini', 'GEMINI_API_KEY', '/api/gemini/chat', geminiChatReply],
]) {
  test(`${provider} chat without a key: the key note, no failed request`, async (t) => {
    const requests = fakePage(t, {
      status: { openai: false, gemini: false },
    });
    const events = await chatTurn({ provider });
    assert.equal(
      errorDetail(events),
      `Needs ${keyEnv} — add it in Provider Settings`,
    );
    assert.deepEqual(
      requests.map((r) => r.url),
      [STATUS],
    );
    assert.equal(requests.filter((r) => r.failed).length, 0);

    // Today's answer from the route gives exactly the same events.
    const todayEvents = await chatTurn({
      provider,
      fetchImpl: async () =>
        Response.json(
          {
            error: 'Add an API key in Provider Settings',
            code: 'API_KEY_MISSING',
          },
          { status: 503 },
        ),
    });
    assert.deepEqual(events, todayEvents);
  });

  test(`${provider} chat with a key: today’s requests plus one status`, async (t) => {
    const today = [];
    const todayEvents = await chatTurn({
      provider,
      fetchImpl: async (url, init) => {
        today.push({ url, init: withoutSignal(init) });
        return reply();
      },
    });
    const requests = fakePage(t, {
      status: { openai: true, gemini: true },
      route: () => reply(),
    });
    const events = await chatTurn({ provider });
    await chatTurn({ provider });
    assert.deepEqual(
      today.map((r) => r.url),
      [endpoint],
    );
    assert.deepEqual(
      requests.map((r) => r.url),
      [STATUS, endpoint, endpoint],
    );
    assert.deepEqual(withoutSignal(requests[1].init), today[0].init);
    assert.deepEqual(events, todayEvents);
  });
}

test('a custom chat endpoint never asks the status', async (t) => {
  const requests = fakePage(t, {
    status: { openai: false, gemini: false },
    route: () => openAiChatReply(),
  });
  await chatTurn({ provider: 'openai', chatEndpoint: '/api/other/chat' });
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/other/chat'],
  );
});

test('one positive status serves voice and chat of both providers', async (t) => {
  const requests = fakePage(t, {
    status: { openai: true, gemini: true },
    route: (url) =>
      url === '/api/gemini/chat' ? geminiChatReply() : openAiChatReply(),
  });
  await chatTurn({ provider: 'openai' });
  await chatTurn({ provider: 'gemini' });
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, '/api/openai/chat', '/api/gemini/chat'],
  );
});

test('a key for one provider is remembered while the other still asks', async (t) => {
  const requests = fakePage(t, {
    status: { openai: true, gemini: false },
    route: () => openAiChatReply(),
  });
  await chatTurn({ provider: 'openai' });
  await chatTurn({ provider: 'gemini' });
  await chatTurn({ provider: 'openai' });
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, '/api/openai/chat', STATUS, '/api/openai/chat'],
  );
});

// ---- Gemini voice token -------------------------------------------------

test('Gemini voice without a key: the key refusal, no failed request', async (t) => {
  const requests = fakePage(t, { status: { openai: false, gemini: false } });
  const h = harness({ fetchImpl: undefined });
  t.after(() => h.c.stop());
  await assert.rejects(
    h.c.requestToken(new AbortController().signal),
    (error) => {
      assert.equal(error.code, 'API_KEY_MISSING');
      assert.equal(error.message, 'Add a Gemini API key in Provider Settings');
      return true;
    },
  );
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS],
  );
  assert.equal(requests.filter((r) => r.failed).length, 0);
});

test('Gemini voice with a key: today’s token request plus one status', async (t) => {
  const today = [];
  const before = harness({
    fetchImpl: async (url, init) => {
      today.push({ url, init: withoutSignal(init) });
      return Response.json({ error: 'stop here' }, { status: 500 });
    },
  });
  t.after(() => before.c.stop());
  await assert.rejects(before.c.requestToken(new AbortController().signal));
  await assert.rejects(
    before.c.requestToken(new AbortController().signal, true),
  );

  const requests = fakePage(t, {
    status: { openai: true, gemini: true },
    route: () => Response.json({ error: 'stop here' }, { status: 500 }),
  });
  const h = harness({ fetchImpl: undefined });
  t.after(() => h.c.stop());
  await assert.rejects(h.c.requestToken(new AbortController().signal));
  await assert.rejects(h.c.requestToken(new AbortController().signal, true));
  assert.deepEqual(
    requests.map((r) => r.url),
    [STATUS, ...today.map((r) => r.url)],
  );
  assert.deepEqual(
    requests.slice(1).map((r) => withoutSignal(r.init)),
    today.map((r) => r.init),
  );
});

// ---- The server's status route ------------------------------------------

function request(
  handler,
  {
    method = 'POST',
    headers = {
      host: 'localhost:4173',
      origin: 'http://localhost:4173',
      'sec-fetch-site': 'same-origin',
    },
  } = {},
) {
  return new Promise((resolve, reject) => {
    const req = Readable.from([]);
    Object.assign(req, {
      method,
      url: '/',
      headers,
      socket: { remoteAddress: '127.0.0.1' },
    });
    const sent = {};
    const res = {
      statusCode: 200,
      setHeader(name, value) {
        sent[name.toLowerCase()] = value;
      },
      end(body = '') {
        resolve({ status: this.statusCode, headers: sent, body: String(body) });
      },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

function statusRoute(realtime = {}) {
  const routes = new Map();
  openAiRealtimeProxy({ realtime }).configureServer({
    middlewares: { use: (route, handler) => routes.set(route, handler) },
    httpServer: null,
  });
  return routes.get(STATUS);
}

test('the status route says yes or no per provider and never a key', async () => {
  const keys = {
    resolveApiKey: () => 'sk-' + 'test-openai-secret-value',
    resolveGeminiApiKey: () => 'gemini-test-secret-value',
    environment: {},
  };
  const keyed = await request(createVoiceKeyStatusHandler(keys));
  assert.equal(keyed.status, 200);
  assert.equal(keyed.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(keyed.body), { openai: true, gemini: true });
  assert.doesNotMatch(keyed.body, /secret|sk-|test/);

  const keyless = await request(
    createVoiceKeyStatusHandler({
      resolveApiKey: () => '',
      resolveGeminiApiKey: () => '  ',
      environment: {},
    }),
  );
  assert.equal(keyless.status, 200);
  assert.deepEqual(JSON.parse(keyless.body), { openai: false, gemini: false });
});

test('the status says no for OpenAI only where its routes say API_KEY_MISSING', async () => {
  // ChatGPT OAuth pinned: the routes refuse with CODEX_OAUTH_REQUIRED, as before.
  for (const value of ['1', 'maybe']) {
    const pinned = await request(
      createVoiceKeyStatusHandler({
        resolveApiKey: () => undefined,
        resolveGeminiApiKey: () => undefined,
        environment: { GEV_PREFER_CODEX_OAUTH: value },
      }),
    );
    assert.deepEqual(JSON.parse(pinned.body), { openai: true, gemini: false });
  }
});

test('the status route sits behind the gates of the routes it describes', async () => {
  const handler = statusRoute({
    resolveApiKey: () => 'sk-test',
    environment: {},
  });
  assert.equal(typeof handler, 'function');
  assert.equal((await request(handler)).status, 200);
  const refused = [
    // A foreign or opaque Origin (both gates).
    {
      host: 'localhost:4173',
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
    },
    { host: 'localhost:4173', origin: 'null' },
    // Cross-site fetch metadata without an Origin (token-route gate).
    { host: 'localhost:4173', 'sec-fetch-site': 'cross-site' },
    // No Origin at all (chat-route gate).
    { host: 'localhost:4173', 'sec-fetch-site': 'same-origin' },
    // A reverse-proxy header (both gates).
    {
      host: 'localhost:4173',
      origin: 'http://localhost:4173',
      'x-forwarded-for': '203.0.113.9',
    },
    // A rebinding Host (chat-route gate).
    { host: 'evil.example', origin: 'http://evil.example' },
  ];
  for (const headers of refused) {
    const answer = await request(handler, { headers });
    assert.equal(answer.status, 403, JSON.stringify(headers));
    assert.doesNotMatch(answer.body, /openai|gemini/);
  }
  const get = await request(handler, { method: 'GET' });
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, 'POST');
});
