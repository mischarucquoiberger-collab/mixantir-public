import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  PAID_HOSTS,
  installNoSpendGuard,
  paidHost,
} from '../../scripts/test-no-spend.mjs';
import {
  UNIT_TEST_NODE_FLAGS,
  unitTestEnvironment,
} from '../../scripts/run-unit-tests.mjs';

// The guard is put on a stand-in object here, so this file proves it whether
// or not it runs under the unit runner (which installs it on globalThis too).
function guarded(env = { MIXANTIR_NO_SPEND: '1' }) {
  const target = { fetch: (...args) => globalThis.fetch(...args) };
  const installed = installNoSpendGuard({
    env,
    target,
    argv: ['node', '/repo/src/some/vendor.test.mjs'],
  });
  return { target, installed };
}

test('the runner loads the guard beside the component loader and sets MIXANTIR_NO_SPEND=1', () => {
  assert.ok(UNIT_TEST_NODE_FLAGS.includes('--import=./build/registerVue.js'));
  assert.ok(
    UNIT_TEST_NODE_FLAGS.includes('--import=./scripts/test-no-spend.mjs'),
  );
  assert.equal(unitTestEnvironment({ A: 'b' }).MIXANTIR_NO_SPEND, '1');
  assert.equal(unitTestEnvironment({ A: 'b' }).A, 'b');
});

test('a request to each paid host, or a host ending in its name, throws and names the host and the test file', async () => {
  const { target, installed } = guarded();
  assert.equal(installed, true);
  const urls = [
    'https://api.openai.com/v1/chat/completions',
    'https://api.elevenlabs.io/v1/text-to-speech/x',
    'https://generativelanguage.googleapis.com/v1beta/models/m:generateContent',
    'https://eu.api.openai.com/v1/responses',
    'https://API.OPENAI.COM./v1/x',
  ];
  for (const url of urls) {
    const host = new URL(url).hostname;
    await assert.rejects(target.fetch(url), (error) => {
      assert.ok(error.message.includes(host), error.message);
      assert.ok(error.message.includes('vendor.test.mjs'), error.message);
      return true;
    });
    await assert.rejects(target.fetch(new URL(url)));
    await assert.rejects(target.fetch(new Request(url, { method: 'POST' })));
  }
  for (const host of PAID_HOSTS) assert.equal(paidHost(host), true, host);
  assert.equal(paidHost('openai.com'), false);
  assert.equal(paidHost('127.0.0.1'), false);
});

test('every other request passes untouched: a stand-in on 127.0.0.1 answers', async (t) => {
  const server = http.createServer((req, res) => res.end('stand-in'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { target } = guarded();
  const port = server.address().port;
  for (const origin of [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ]) {
    const response = await target.fetch(`${origin}/x`);
    assert.equal(await response.text(), 'stand-in', origin);
  }
});

test('without MIXANTIR_NO_SPEND=1 nothing is wrapped', () => {
  for (const env of [
    {},
    { MIXANTIR_NO_SPEND: '0' },
    { MIXANTIR_NO_SPEND: 'yes' },
  ]) {
    const { target, installed } = guarded(env);
    assert.equal(installed, false);
    assert.equal(target.fetch.noSpendGuard, undefined);
  }
});

test(
  'under the unit runner this very process cannot spend',
  {
    skip:
      process.env.MIXANTIR_NO_SPEND !== '1' &&
      'not started by scripts/run-unit-tests.mjs',
  },
  async () => {
    assert.equal(globalThis.fetch.noSpendGuard, true);
    await assert.rejects(
      globalThis.fetch('https://api.openai.com/v1/models'),
      /api\.openai\.com/,
    );
  },
);
