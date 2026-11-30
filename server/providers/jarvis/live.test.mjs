import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { JARVIS_LIVE_PERSONA } from './persona.js';
import { realtimeInstructions } from '../openai/instructions.js';
import { createRealtimeTokenHandler } from '../openai/realtime.js';
import { createGeminiTokenHandler } from '../gemini/realtime.js';

// The live conversation is the same being as the orb (SPEC 26.5.8, 27.7.3):
// while Jarvis is on, a minted session's instructions carry his character
// and no line names Mixantir as the assistant; with JARVIS_ENABLED=0 they
// are the old bytes. The voice is not changed (the owner's choice).

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// realtimeInstructions() without Overpass as it was before Jarvis (the pin
// in ../openai/instructions.test.mjs).
const OLD_PLAIN =
  'b721776311ff314bd224183b6d9cf8c42c69063910ac295952d499bb7533f3b1';

async function serve(t, handler) {
  const server = http.createServer((req, res) => void handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function mintOpenAi(t, environment) {
  const sent = [];
  const handler = createRealtimeTokenHandler({
    environment,
    resolveApiKey: () => 'fixture-key',
    overpassConfigured: () => false,
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({ value: 'fixture-ephemeral' });
    },
  });
  const origin = await serve(t, handler);
  const response = await fetch(`${origin}/api/realtime/token`, {
    headers: { Origin: origin },
  });
  assert.equal(response.status, 200);
  assert.equal(sent.length, 1);
  return sent[0].session;
}

async function mintGemini(t, jarvis) {
  const handler = createGeminiTokenHandler({
    resolveApiKey: () => 'fixture-key',
    resolveModel: () => 'gemini-3.8-live',
    resolveHost: () => '',
    resolveAllowedHosts: () => '',
    resolveRateLimit: () => '0',
    overpassConfigured: () => false,
    ...(jarvis === undefined ? {} : { resolveJarvis: () => jarvis }),
    fetchImpl: async () => Response.json({ name: 'auth_tokens/fixture' }),
  });
  const origin = await serve(t, handler);
  const response = await fetch(origin, {
    method: 'POST',
    body: '{}',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
  });
  assert.equal(response.status, 200);
  return (await response.json()).config.systemInstruction.parts[0].text;
}

const namesMixantirAsAssistant = (text) =>
  text.split('\n').some((line) => /You are Mixantir/.test(line));

test('OpenAI live session: Jarvis on carries his live persona and no line says "You are Mixantir"; JARVIS_ENABLED=0 keeps the old bytes and the same voice', async (t) => {
  for (const environment of [{}, { JARVIS_ENABLED: '1' }]) {
    const on = await mintOpenAi(t, environment);
    assert.equal(
      on.instructions,
      realtimeInstructions(undefined, { jarvis: true }),
    );
    assert.ok(on.instructions.startsWith(JARVIS_LIVE_PERSONA));
    assert.equal(namesMixantirAsAssistant(on.instructions), false);
  }
  const on = await mintOpenAi(t, {});
  const off = await mintOpenAi(t, { JARVIS_ENABLED: '0' });
  assert.equal(sha256(off.instructions), OLD_PLAIN);
  assert.equal(off.instructions, realtimeInstructions(undefined));
  assert.ok(!off.instructions.includes(JARVIS_LIVE_PERSONA));
  assert.match(off.instructions, /^You are Mixantir/);
  // Only the instructions differ: voice, model, tools and the rest stay.
  assert.deepEqual(on.audio, off.audio);
  assert.deepEqual(
    { ...on, instructions: null },
    { ...off, instructions: null },
  );
});

test('Gemini Live (opt-in): the same being while Jarvis is on, the old bytes with JARVIS_ENABLED=0', async (t) => {
  const on = await mintGemini(t, true);
  assert.equal(on, realtimeInstructions(undefined, { jarvis: true }));
  assert.ok(on.startsWith(JARVIS_LIVE_PERSONA));
  assert.equal(namesMixantirAsAssistant(on), false);
  const off = await mintGemini(t, false);
  assert.equal(sha256(off), OLD_PLAIN);
  // The default reads JARVIS_ENABLED from the process environment.
  const saved = process.env.JARVIS_ENABLED;
  t.after(() => {
    if (saved === undefined) delete process.env.JARVIS_ENABLED;
    else process.env.JARVIS_ENABLED = saved;
  });
  delete process.env.JARVIS_ENABLED;
  assert.equal(await mintGemini(t), on);
  process.env.JARVIS_ENABLED = '0';
  assert.equal(await mintGemini(t), off);
});
