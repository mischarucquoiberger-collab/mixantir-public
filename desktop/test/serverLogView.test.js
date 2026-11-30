// Help → Show Server Log (T16) shows `supervisor.tail(200)`: the lines the
// supervisor kept, already cleaned. These tests run the real child on a
// fixture project and prove that what the window would show carries no key
// value, whether the value has a name next to it or not (D27).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { createRedactor } from '../src/core/logs.js';
import { createServerSupervisor } from '../src/core/supervisor.js';
import { isSecretName } from '../src/server/secretNames.mjs';
import { createFakeProject } from './helpers/fakeProject.js';

const CHILD = fileURLToPath(
  new URL('../src/server/serverChild.mjs', import.meta.url),
);
const DUMMY_KEY = 'sk-test-1234567890';
const DUMMY_PLAIN = 'sk-' + 'test-named-value-0001';
const SERVER_LOG_LINES = 200;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (
      name === 'HOST' ||
      name === 'PORT' ||
      name === 'GEV_LAUNCHER' ||
      name.startsWith('FAKE_') ||
      name.startsWith('NODE_TEST') ||
      name === 'NODE_OPTIONS'
    ) {
      delete env[name];
    }
  }
  return { ...env, ...extra };
}

async function poll(probe, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (probe()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return probe();
}

async function startOn(t, env) {
  const project = await createFakeProject();
  t.after(project.cleanup);
  const supervisor = createServerSupervisor({
    childScript: CHILD,
    env,
    cwd: os.homedir(),
    redact: createRedactor(isSecretName),
  });
  t.after(() => supervisor.stop());
  const port = await freePort();
  await supervisor.start({ projectRoot: project.root, port });
  return { supervisor, port };
}

test('the server log view never shows a key value printed with no name (exact-value mask)', async (t) => {
  const { supervisor } = await startOn(
    t,
    baseEnv({ FAKE_VITE_MODE: 'print-secret', FAKE_PRINT_API_KEY: DUMMY_KEY }),
  );
  const masked = 'fetching https://api.example.com/v1/***/data';
  const seen = await poll(
    () =>
      supervisor.tail(SERVER_LOG_LINES).filter((line) => line === masked)
        .length >= 2,
    3000,
  );
  const shown = supervisor.tail(SERVER_LOG_LINES);
  assert.ok(seen, `no masked lines in ${JSON.stringify(shown)}`);
  assert.ok(shown.some((line) => line.includes('[desktop-server] ready on')));
  assert.equal(JSON.stringify(shown).includes(DUMMY_KEY), false);
});

test('the server log view masks a named value the child does not know (name mask)', async (t) => {
  const { supervisor } = await startOn(
    t,
    baseEnv({ FAKE_VITE_MODE: 'print-named', FAKE_PRINT_PLAIN: DUMMY_PLAIN }),
  );
  const masked = 'GET https://api.example.com/v1?api_key=***&city=Paris';
  const seen = await poll(
    () => supervisor.tail(SERVER_LOG_LINES).includes(masked),
    3000,
  );
  const shown = supervisor.tail(SERVER_LOG_LINES);
  assert.ok(seen, `no masked line in ${JSON.stringify(shown)}`);
  assert.equal(JSON.stringify(shown).includes(DUMMY_PLAIN), false);
});

// The fake mode the end-to-end check `extras.server-log` uses to make the
// server print after it is ready: the window must follow such lines, and
// they are cleaned like the first ones.
test('lines printed after ready reach the tail, cleaned (print-on-request)', async (t) => {
  const { supervisor, port } = await startOn(
    t,
    baseEnv({
      FAKE_VITE_MODE: 'print-on-request',
      FAKE_PRINT_API_KEY: DUMMY_KEY,
    }),
  );
  const nonce = `gev-follow-${process.pid}-${Date.now()}`;
  const line = `${nonce} key ${DUMMY_KEY} api_key=${DUMMY_PLAIN}`;
  const response = await fetch(
    `http://127.0.0.1:${port}/__print?line=${encodeURIComponent(line)}`,
  );
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const seen = await poll(
    () => supervisor.tail(SERVER_LOG_LINES).some((l) => l.startsWith(nonce)),
    3000,
  );
  const shown = supervisor.tail(SERVER_LOG_LINES);
  assert.ok(seen, `no printed line in ${JSON.stringify(shown)}`);
  assert.ok(
    shown.includes(`${nonce} key *** api_key=***`),
    JSON.stringify(shown),
  );
  assert.equal(JSON.stringify(shown).includes(DUMMY_KEY), false);
  assert.equal(JSON.stringify(shown).includes(DUMMY_PLAIN), false);
});
