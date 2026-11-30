import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realtimeDirectives, realtimeInstructions } from './instructions.js';
import { JARVIS_LIVE_PERSONA, JARVIS_PERSONA } from '../jarvis/persona.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// The live conversation's instructions as they were on 2026-11-30 before
// Jarvis took them over (SPEC 27.7.3). With Jarvis off they stay these bytes;
// a directive reworded on purpose changes these hashes with it.
const BEFORE = {
  plain: 'b721776311ff314bd224183b6d9cf8c42c69063910ac295952d499bb7533f3b1',
  overpass: 'f54291c762d873b06f0990030b8dac238400494d73d1fb6ee192f450f3e4cadb',
};

test('Jarvis off: the live instructions are byte for byte what they were', () => {
  for (const options of [undefined, {}, { jarvis: false }]) {
    assert.equal(
      sha256(realtimeInstructions(undefined, options)),
      BEFORE.plain,
    );
    assert.equal(
      sha256(realtimeInstructions(undefined, { ...options, overpass: true })),
      BEFORE.overpass,
    );
  }
  assert.equal(
    realtimeInstructions('Custom guidance.', { jarvis: false }),
    realtimeDirectives('Custom guidance.').join('\n'),
  );
  assert.match(
    realtimeInstructions(),
    /^You are Mixantir, a concise voice controller/,
  );
});

test('Jarvis on: his persona leads, says live voice and brief, and every rule about tools and the globe stays word for word', () => {
  for (const overpass of [false, true]) {
    for (const guidance of [undefined, 'Custom guidance.']) {
      const plain = realtimeDirectives(guidance, { overpass });
      const lines = realtimeInstructions(guidance, {
        overpass,
        jarvis: true,
      }).split('\n');
      const persona = JARVIS_LIVE_PERSONA.split('\n');
      // His character first, then every directive after the first line.
      assert.deepEqual(lines.slice(0, persona.length), persona);
      assert.deepEqual(lines.slice(persona.length), plain.slice(1));
      assert.ok(!lines.some((line) => /You are Mixantir/.test(line)));
    }
  }
  const text = realtimeInstructions(undefined, { jarvis: true });
  assert.match(text, /^You are Jarvis/);
  assert.match(text, /live voice conversation/);
  assert.match(text, /be brief/);
  assert.doesNotMatch(text, /no microphone/);
});

test('one source: the live persona is the chat persona with only how replies reach the person changed', () => {
  const chat = JARVIS_PERSONA.split('\n');
  const live = JARVIS_LIVE_PERSONA.split('\n');
  assert.equal(live.length, chat.length);
  assert.deepEqual(live.slice(1), chat.slice(1));
  const who =
    'You are Jarvis, the assistant who lives in the small orb at the bottom of Mixantir';
  assert.ok(chat[0].startsWith(who));
  assert.ok(live[0].startsWith(who));
  // The two first lines share everything up to the medium's sentence.
  const shared = chat[0].slice(0, chat[0].indexOf(' Your replies are shown'));
  assert.ok(live[0].startsWith(`${shared} `), live[0]);
  // Held speech reaches the chat as text, so no instruction for Jarvis may
  // claim that no microphone is used.
  assert.match(chat[0], /their speech reaches you as text\.$/);
  for (const line of [...chat, ...live])
    assert.doesNotMatch(line, /no microphone/);
  assert.doesNotMatch(live[0], /in the chat|reaches you as text/);
});
