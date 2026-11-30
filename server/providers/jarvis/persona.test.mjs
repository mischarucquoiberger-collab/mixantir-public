import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JARVIS_PERSONA, jarvisEnabled } from './persona.js';
import { textInstructions, TEXT_WORDING } from '../common/textInstructions.js';
import { createOpenAiChatHandler } from '../openai/chat.js';
import { createGeminiChatHandler } from '../gemini/chat.js';

test('JARVIS_ENABLED is on unless it is "0"', () => {
  assert.equal(jarvisEnabled({}), true);
  assert.equal(jarvisEnabled({ JARVIS_ENABLED: '1' }), true);
  assert.equal(jarvisEnabled({ JARVIS_ENABLED: '' }), true);
  assert.equal(jarvisEnabled({ JARVIS_ENABLED: '0' }), false);
  assert.equal(jarvisEnabled({ JARVIS_ENABLED: ' 0 ' }), false);
});

test('the persona: Jarvis in Mixantir, works the globe, short spoken plain answers, says when he does not know', () => {
  assert.match(JARVIS_PERSONA, /You are Jarvis/);
  assert.match(JARVIS_PERSONA, /Mixantir, a live 3D globe/);
  assert.match(JARVIS_PERSONA, /work the globe with your tools/);
  assert.match(JARVIS_PERSONA, /one to three plain sentences/);
  assert.match(JARVIS_PERSONA, /No markdown, no headings, no lists/);
  assert.match(JARVIS_PERSONA, /If you do not know, say so/);
  assert.doesNotMatch(
    JARVIS_PERSONA,
    /can't see the screen|control this computer yet/,
  );
  // The chat's spoken-to-written rewording must not meet spoken phrases here.
  for (const [spoken] of TEXT_WORDING)
    assert.ok(!JARVIS_PERSONA.includes(spoken), spoken);
});

test('textInstructions: the persona takes the first two lines, everything else is unchanged', () => {
  for (const overpass of [false, true]) {
    const plain = textInstructions(undefined, { overpass }).split('\n');
    const jarvis = textInstructions(undefined, { overpass, jarvis: true });
    assert.equal(
      textInstructions(undefined, { overpass, jarvis: false }),
      plain.join('\n'),
    );
    assert.ok(jarvis.startsWith(`${JARVIS_PERSONA}\n`));
    assert.equal(jarvis, [JARVIS_PERSONA, ...plain.slice(2)].join('\n'));
    assert.doesNotMatch(jarvis, /You are Mixantir|text-only chat/);
    assert.match(plain.join('\n'), /You are Mixantir/);
    // Held speech is sent the way typed words are, so the text for Jarvis says
    // so and never claims that no microphone is used.
    assert.ok(jarvis.includes(SPEECH), jarvis.slice(0, 400));
    assert.doesNotMatch(jarvis, /no microphone/);
  }
});

const SPEECH =
  'The person may type, or hold the orb or the space bar and speak; their speech reaches you as text.';

// The owner's JARVIS project keeps its own persona beside the app's; the
// manner line is meant to be one sentence in both. The folder is not part of
// every checkout, so the test skips (and says why) when it is missing.
const HIS_PERSONA = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../JARVIS/lib/persona.mjs',
);
test("the app's manner line is word for word in the owner's own persona", (t) => {
  if (!existsSync(HIS_PERSONA)) {
    t.diagnostic(`skipped: ${HIS_PERSONA} is not here`);
    t.skip('his JARVIS folder is not beside this checkout');
    return;
  }
  const manner = JARVIS_PERSONA.split('\n').find((line) =>
    line.startsWith('Manner: a capable, unflappable butler'),
  );
  assert.ok(manner, 'the app persona has no manner line');
  // Read as text (his file is a module of strings in double quotes), with the
  // escaped quotes undone so a quoted word compares as written.
  const his = readFileSync(HIS_PERSONA, 'utf8').replace(/\\"/g, '"');
  assert.ok(his.includes(manner), `not in ${HIS_PERSONA}: ${manner}`);
});

const tools = [
  {
    name: 'fly_to',
    description: 'Fly',
    parameters: {
      type: 'object',
      properties: { lat: { type: 'number' } },
      required: ['lat'],
    },
  },
];
const providers = {
  openai: {
    create: createOpenAiChatHandler,
    input: { messages: [{ role: 'user', content: 'Hello' }] },
    reply: {
      choices: [
        {
          message: { role: 'assistant', content: 'Hello.' },
          finish_reason: 'stop',
        },
      ],
    },
    prompt: (body) => body.messages[0].content,
    offered: (body) => body.tools.map((tool) => tool.function.name),
  },
  gemini: {
    create: createGeminiChatHandler,
    input: { contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] },
    reply: {
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'Hello.' }] },
          finishReason: 'STOP',
        },
      ],
    },
    prompt: (body) => body.systemInstruction.parts[0].text,
    offered: (body) =>
      body.tools[0].functionDeclarations.map((tool) => tool.name),
  },
};

async function systemMessage(t, provider, environment) {
  const bodies = [];
  const handler = provider.create({
    tools,
    overpassConfigured: () => false,
    resolveApiKey: () => 'fixture-only',
    resolveRateLimit: () => '0',
    resolveHost: () => '',
    resolveAllowedHosts: () => '',
    environment,
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json(provider.reply);
    },
  });
  const server = http.createServer((req, res) => void handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(origin, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(provider.input),
  });
  assert.equal(response.status, 200);
  assert.equal(bodies.length, 1);
  return {
    prompt: provider.prompt(bodies[0]),
    offered: provider.offered(bodies[0]),
  };
}

for (const [name, provider] of Object.entries(providers)) {
  test(`${name} chat: Jarvis's character while JARVIS_ENABLED is on, the old opening when off, the same tools`, async (t) => {
    const on = await systemMessage(t, provider, {});
    const off = await systemMessage(t, provider, { JARVIS_ENABLED: '0' });
    assert.equal(
      on.prompt,
      textInstructions(undefined, { overpass: false, jarvis: true }),
    );
    assert.equal(off.prompt, textInstructions(undefined, { overpass: false }));
    assert.ok(on.prompt.startsWith(JARVIS_PERSONA));
    assert.ok(on.prompt.includes(SPEECH));
    assert.doesNotMatch(on.prompt, /no microphone/);
    assert.ok(!off.prompt.includes(JARVIS_PERSONA));
    assert.deepEqual(on.offered, ['fly_to']);
    assert.deepEqual(off.offered, on.offered);
  });
}
