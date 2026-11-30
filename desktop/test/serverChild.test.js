import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseChildArgs, resolveViteEntry } from '../src/server/viteEntry.mjs';
import { createFakeProject } from './helpers/fakeProject.js';

const CHILD = fileURLToPath(
  new URL('../src/server/serverChild.mjs', import.meta.url),
);
const DUMMY_KEY = 'sk-test-1234567890';

async function fake(t, options) {
  const project = await createFakeProject(options);
  t.after(project.cleanup);
  return project;
}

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

/** Forks the real child and collects its messages and output. */
function startChild(t, args, env = baseEnv()) {
  const child = fork(CHILD, args, {
    env,
    cwd: os.homedir(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const messages = [];
  const waiters = [];
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  child.on('message', (message) => {
    messages.push(message);
    for (const waiter of [...waiters]) waiter();
  });
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  });
  return {
    child,
    messages,
    exited,
    output: () => output,
    waitFor(type, timeoutMs = 10000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(`no ${type} message; got ${JSON.stringify(messages)}`),
          );
        }, timeoutMs);
        const check = () => {
          const found = messages.find(
            (m) => m.type === type || (m.type === 'status' && m.phase === type),
          );
          if (found) {
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(check), 1);
            resolve(found);
          }
        };
        waiters.push(check);
        check();
      });
    },
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} took longer than ${ms} ms`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function connectRefused(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (error) => resolve(error.code === 'ECONNREFUSED'));
  });
}

function receivedConfig(root) {
  return JSON.parse(
    fs.readFileSync(path.join(root, 'received-config.json'), 'utf8'),
  );
}

test('resolveViteEntry reads the import entry', async (t) => {
  const { root } = await fake(t);
  assert.equal(
    resolveViteEntry(root),
    path.join(root, 'node_modules/vite/dist/node/index.js'),
  );
});

test('resolveViteEntry accepts a conditional import entry', async (t) => {
  const { root } = await fake(t);
  const pkgPath = path.join(root, 'node_modules/vite/package.json');
  fs.writeFileSync(
    pkgPath,
    JSON.stringify({
      exports: { '.': { import: { types: './x.d.ts', default: './d.js' } } },
    }),
  );
  assert.ok(resolveViteEntry(root).endsWith('/node_modules/vite/d.js'));
  fs.writeFileSync(
    pkgPath,
    JSON.stringify({ module: './m.js', main: './c.js' }),
  );
  assert.ok(resolveViteEntry(root).endsWith('/node_modules/vite/m.js'));
  fs.writeFileSync(pkgPath, JSON.stringify({ main: './c.js' }));
  assert.ok(resolveViteEntry(root).endsWith('/node_modules/vite/c.js'));
  fs.writeFileSync(pkgPath, JSON.stringify({ name: 'vite' }));
  assert.throws(() => resolveViteEntry(root), { code: 'bad-vite' });
  fs.writeFileSync(pkgPath, '{');
  assert.throws(() => resolveViteEntry(root), { code: 'bad-vite' });
});

test('resolveViteEntry says when dependencies are missing', async (t) => {
  const { root } = await fake(t, { withVite: false });
  assert.throws(() => resolveViteEntry(root), { code: 'no-deps' });
});

test('parseChildArgs', () => {
  assert.deepEqual(
    parseChildArgs(['--root', '/a', '--port', '4341', '--cache-dir', '/c']),
    { root: '/a', port: 4341, cacheDir: '/c' },
  );
  assert.deepEqual(parseChildArgs(['--root', '/a', '--port', '4341']), {
    root: '/a',
    port: 4341,
    cacheDir: null,
  });
  assert.throws(() => parseChildArgs(['--port', '4341']), { code: 'bad-args' });
  assert.throws(() => parseChildArgs(['--root', '/a', '--port', 'x']), {
    code: 'bad-args',
  });
  assert.throws(() => parseChildArgs(['--root', 'rel', '--port', '4341']), {
    code: 'bad-args',
  });
  assert.throws(() => parseChildArgs(['--root', '/a', '--port', '80']), {
    code: 'bad-args',
  });
  assert.throws(() => parseChildArgs(['--root', '/a']), { code: 'bad-args' });
});

test("the child starts the project's server and reports each phase", async (t) => {
  const { root } = await fake(t);
  const real = fs.realpathSync.native(root);
  const port = await freePort();
  const run = startChild(t, ['--root', root, '--port', String(port)]);
  const ready = await run.waitFor('ready');
  assert.deepEqual(
    run.messages.map((m) => (m.type === 'status' ? m.phase : m.type)),
    ['boot', 'project-open', 'vite-loaded', 'ready'],
  );
  const [boot, open, loaded] = run.messages;
  assert.equal(boot.node, process.versions.node);
  assert.equal(boot.electron, null);
  assert.equal(boot.pid, run.child.pid);
  assert.equal(open.root, real);
  assert.equal(open.version, '0.0.0-test');
  assert.equal(loaded.vite, '0.0.0-fake');
  assert.equal(ready.port, port);
  assert.equal(ready.root, real);

  const response = await fetch(`http://127.0.0.1:${port}/api/setup/status`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).store, 'env-file');

  const received = receivedConfig(root);
  assert.deepEqual(received.inlineConfig, {
    root: real,
    server: { host: 'localhost', port, strictPort: true },
  });
  assert.equal(received.runtime.cwd, real);
  assert.match(
    run.output(),
    new RegExp(`\\[desktop-server\\] ready on http://localhost:${port}/`),
  );
});

test('--cache-dir is passed through', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(t, [
    '--root',
    root,
    '--port',
    String(port),
    '--cache-dir',
    '/tmp/x',
  ]);
  await run.waitFor('ready');
  assert.equal(receivedConfig(root).inlineConfig.cacheDir, '/tmp/x');
});

test("the child adds no launcher marker and removes Electron's", async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(
    t,
    ['--root', root, '--port', String(port)],
    baseEnv({ ELECTRON_RUN_AS_NODE: '1' }),
  );
  await run.waitFor('ready');
  const received = receivedConfig(root);
  assert.deepEqual(received.env, {
    GEV_LAUNCHER: null,
    HOST: null,
    PORT: null,
  });
  assert.equal(received.runtime.runAsNode, null);
});

test('SIGTERM stops it', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(t, ['--root', root, '--port', String(port)]);
  await run.waitFor('ready');
  run.child.kill('SIGTERM');
  await withTimeout(run.exited, 3000, 'exit after SIGTERM');
  assert.equal(await connectRefused(port), true);
  assert.match(run.output(), /\[desktop-server\] stopping \(SIGTERM\)/);
});

test('it stops when the parent disconnects', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(t, ['--root', root, '--port', String(port)]);
  await run.waitFor('ready');
  run.child.disconnect();
  const { code } = await withTimeout(run.exited, 3000, 'exit after disconnect');
  assert.equal(code, 0);
  assert.equal(await connectRefused(port), true);
});

test('a close that never ends cannot keep the server alive after the parent is gone', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(
    t,
    ['--root', root, '--port', String(port)],
    baseEnv({ FAKE_VITE_MODE: 'slow-close' }),
  );
  await run.waitFor('ready');
  const started = Date.now();
  run.child.disconnect();
  const { code } = await withTimeout(run.exited, 6000, 'exit after disconnect');
  assert.equal(code, 0);
  assert.ok(Date.now() - started >= 3500, 'it waited for the close first');
  assert.match(run.output(), /\[desktop-server\] stopping \(parent gone\)/);
  assert.match(run.output(), /\[desktop-server\] close took longer than/);
  assert.equal(await connectRefused(port), true);
});

test('a stop during a slow start never reports ready', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(
    t,
    ['--root', root, '--port', String(port)],
    baseEnv({ FAKE_VITE_MODE: 'slow-listen' }),
  );
  await run.waitFor('vite-loaded');
  await new Promise((resolve) => setTimeout(resolve, 150));
  run.child.kill('SIGTERM');
  const { code } = await withTimeout(run.exited, 3000, 'exit after SIGTERM');
  assert.equal(code, 0);
  assert.match(run.output(), /\[desktop-server\] stopping \(SIGTERM\)/);
  assert.equal(run.output().includes('[desktop-server] ready on'), false);
  assert.equal(
    run.messages.some((m) => m.type === 'ready'),
    false,
  );
});

test('a start failure is reported and exits 1', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(
    t,
    ['--root', root, '--port', String(port)],
    baseEnv({ FAKE_VITE_MODE: 'throw' }),
  );
  const fatal = await run.waitFor('fatal');
  assert.equal(fatal.code, 'start-failed');
  assert.match(fatal.message, /fake start failure/);
  const { code } = await withTimeout(run.exited, 3000, 'exit after failure');
  assert.equal(code, 1);
  assert.match(
    run.output(),
    /\[desktop-server\] start failed: .*fake start failure/,
  );
});

test('bad arguments are reported with their code', async (t) => {
  const run = startChild(t, ['--root', 'relative', '--port', '4341']);
  const fatal = await run.waitFor('fatal');
  assert.equal(fatal.code, 'bad-args');
  assert.equal((await withTimeout(run.exited, 3000, 'exit')).code, 1);
  assert.equal(
    run.messages.some((m) => m.phase === 'boot'),
    false,
  );
});

test('a folder problem is reported with its code', async (t) => {
  const { root } = await fake(t, { withVite: false });
  const port = await freePort();
  const run = startChild(t, ['--root', root, '--port', String(port)]);
  const fatal = await run.waitFor('fatal');
  assert.equal(fatal.code, 'no-deps');
  assert.equal(fatal.path, root);
  assert.equal((await withTimeout(run.exited, 3000, 'exit')).code, 1);
  assert.equal(run.messages[0].phase, 'boot');
  assert.equal(
    run.messages.some((m) => m.phase === 'project-open'),
    false,
  );

  const missing = path.join(os.tmpdir(), 'gev-desktop-test-missing-folder-0');
  const run2 = startChild(t, ['--root', missing, '--port', String(port)]);
  const fatal2 = await run2.waitFor('fatal');
  assert.equal(fatal2.code, 'missing');
  assert.equal(fatal2.path, missing);
  assert.equal((await withTimeout(run2.exited, 3000, 'exit')).code, 1);
});

test('without a parent channel a failure still exits 1, and a start still works', async (t) => {
  const { root } = await fake(t, { withVite: false });
  const child = spawn(
    process.execPath,
    [CHILD, '--root', root, '--port', '4341'],
    {
      env: baseEnv(),
      cwd: os.homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
  });
  const code = await withTimeout(
    new Promise((resolve) => child.on('exit', (c) => resolve(c))),
    5000,
    'exit',
  );
  assert.equal(code, 1);
  assert.match(output, /\[desktop-server\] start failed: /);

  const good = await fake(t);
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [CHILD, '--root', good.root, '--port', String(port)],
    {
      env: baseEnv(),
      cwd: os.homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  t.after(() => {
    if (server.exitCode === null && server.signalCode === null)
      server.kill('SIGKILL');
  });
  let serverOutput = '';
  await withTimeout(
    new Promise((resolve) => {
      server.stdout.on('data', (c) => {
        serverOutput += c;
        if (serverOutput.includes('[desktop-server] ready on')) resolve();
      });
    }),
    10000,
    'ready without a channel',
  );
  const response = await fetch(`http://127.0.0.1:${port}/api/setup/status`);
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const exited = new Promise((resolve) => server.on('exit', (c) => resolve(c)));
  server.kill('SIGTERM');
  await withTimeout(exited, 3000, 'exit after SIGTERM');
});

test('the child never prints a key value', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const run = startChild(
    t,
    ['--root', root, '--port', String(port)],
    baseEnv({ FAKE_PRINT_API_KEY: DUMMY_KEY, FAKE_VITE_MODE: 'print-secret' }),
  );
  await run.waitFor('ready');
  const deadline = Date.now() + 3000;
  while (
    (run.output().match(/api\.example\.com/g) ?? []).length < 2 &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  run.child.kill('SIGTERM');
  await withTimeout(run.exited, 3000, 'exit');
  assert.equal(
    (run.output().match(/https:\/\/api\.example\.com\/v1\/\*\*\*\/data/g) ?? [])
      .length,
    2,
  );
  assert.equal(run.output().includes(DUMMY_KEY), false);
  assert.equal(JSON.stringify(run.messages).includes(DUMMY_KEY), false);

  const { root: root2 } = await fake(t);
  const run2 = startChild(
    t,
    ['--root', root2, '--port', String(port)],
    baseEnv({ FAKE_PRINT_API_KEY: DUMMY_KEY, FAKE_VITE_MODE: 'throw-secret' }),
  );
  const fatal = await run2.waitFor('fatal');
  await withTimeout(run2.exited, 3000, 'exit');
  assert.match(fatal.message, /fake start failure/);
  assert.equal(fatal.message.includes(DUMMY_KEY), false);
  assert.equal(run2.output().includes(DUMMY_KEY), false);
  assert.match(run2.output(), /\*\*\*/);
});

test('an uncaught error or rejection still ends the child, with the key masked', async (t) => {
  for (const mode of ['uncaught-secret', 'reject-secret']) {
    const { root } = await fake(t);
    const port = await freePort();
    const run = startChild(
      t,
      ['--root', root, '--port', String(port)],
      baseEnv({ FAKE_PRINT_API_KEY: DUMMY_KEY, FAKE_VITE_MODE: mode }),
    );
    await run.waitFor('ready');
    const { code } = await withTimeout(run.exited, 3000, `exit (${mode})`);
    assert.equal(code, 1, mode);
    assert.match(
      run.output(),
      /fetch failed for https:\/\/api\.example\.com\/v1\/\*\*\*\/data/,
      mode,
    );
    assert.equal(run.output().includes(DUMMY_KEY), false, mode);
  }
});
