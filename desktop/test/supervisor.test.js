import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { buildServerEnv } from '../src/core/serverEnv.js';
import { createServerSupervisor } from '../src/core/supervisor.js';
import { createFakeProject } from './helpers/fakeProject.js';

const CHILD = fileURLToPath(
  new URL('../src/server/serverChild.mjs', import.meta.url),
);
const DIE_AFTER_FORK = fileURLToPath(
  new URL('./helpers/dieAfterFork.js', import.meta.url),
);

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

/** The test process's environment without the runner's own variables. */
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

/** A supervisor on the real child; stopped after the test. */
function realSupervisor(t, options = {}) {
  const supervisor = createServerSupervisor({
    childScript: CHILD,
    env: baseEnv(),
    cwd: os.homedir(),
    ...options,
  });
  t.after(() => supervisor.stop());
  return supervisor;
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

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

async function poll(check, timeoutMs, intervalMs = 25) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A stand-in for a ChildProcess that the test drives by hand. */
function fakeChild(...given) {
  const child = new EventEmitter();
  // An explicit `undefined` must stay undefined (no default here).
  child.pid = given.length > 0 ? given[0] : 4242;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.connected = true;
  return child;
}

function recordingKill() {
  const calls = [];
  const killImpl = (pid, signal) => {
    calls.push([pid, signal]);
  };
  return { calls, killImpl };
}

/** Whether a promise is still pending after the current turn. */
async function isPending(promise) {
  const marker = Symbol('pending');
  const winner = await Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected',
    ),
    new Promise((resolve) => setImmediate(() => resolve(marker))),
  ]);
  return winner === marker;
}

test('start resolves when the server is listening', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t);
  const started = await supervisor.start({ projectRoot: root, port });
  assert.equal(started.port, port);
  assert.ok(Number.isInteger(started.pid) && started.pid > 1);
  assert.deepEqual(started, {
    port,
    pid: started.pid,
    root: fs.realpathSync.native(root),
    version: '0.0.0-test',
    node: process.versions.node,
  });
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(supervisor.isRunning(), true);
  assert.equal(supervisor.pid(), started.pid);
});

test('output lines are delivered whole and cleaned', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const lines = [];
  const supervisor = realSupervisor(t, {
    redact: (s) => s.replace('desktop-server', 'D-S'),
    onLine: (stream, line) => lines.push([stream, line]),
  });
  await supervisor.start({ projectRoot: root, port });
  const expected = `[D-S] ready on http://localhost:${port}/`;
  const seen = await poll(
    () => lines.some(([s, l]) => s === 'out' && l === expected),
    2000,
  );
  assert.ok(seen, `no ready line in ${JSON.stringify(lines)}`);
  assert.ok(supervisor.tail().includes(expected));
  // ANSI colour codes are gone from the printed URL line.
  const local = lines.find(([, l]) => l.includes('Local:'));
  assert.ok(local, 'printUrls line arrived');
  assert.ok(!local[1].includes('\u001b'));
  // No line still carries a newline.
  assert.ok(lines.every(([, l]) => !l.includes('\n')));
});

test('status messages are passed on', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const fromConstructor = [];
  const fromStart = [];
  const supervisor = realSupervisor(t, {
    onStatus: (m) => fromConstructor.push(m.phase),
  });
  await supervisor.start({
    projectRoot: root,
    port,
    onStatus: (m) => fromStart.push(m.phase),
  });
  assert.deepEqual(fromStart, ['boot', 'project-open', 'vite-loaded']);
  assert.deepEqual(fromConstructor, ['boot', 'project-open', 'vite-loaded']);
});

test('stop ends the server and frees the port', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t);
  const { pid } = await supervisor.start({ projectRoot: root, port });
  const result = await supervisor.stop();
  assert.equal(result.forced, false);
  assert.ok(result.code === 0 || result.code === 143, `code ${result.code}`);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(await connectRefused(port), true);
  assert.equal(supervisor.isRunning(), false);
  assert.equal(supervisor.pid(), null);
  assert.equal(await supervisor.stop(), null);
});

test('stop with nothing started resolves null', async () => {
  const supervisor = createServerSupervisor({
    childScript: CHILD,
    env: baseEnv(),
    cwd: os.homedir(),
  });
  assert.equal(await supervisor.stop(), null);
  assert.equal(supervisor.isRunning(), false);
  assert.equal(supervisor.pid(), null);
  assert.deepEqual(supervisor.tail(), []);
});

test('a start failure rejects with the reason and the last lines', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t, {
    env: baseEnv({ FAKE_VITE_MODE: 'throw' }),
  });
  const error = await supervisor.start({ projectRoot: root, port }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.ok(error instanceof Error);
  assert.equal(error.code, 'child-exit');
  assert.equal(error.exitCode, 1);
  assert.match(error.fatal.message, /fake start failure/);
  assert.ok(
    error.tail.some((line) =>
      line.includes('start failed: fake start failure'),
    ),
    JSON.stringify(error.tail),
  );
  assert.equal(supervisor.isRunning(), false);
});

test('a folder problem arrives with its code', async (t) => {
  const { root } = await fake(t, { withVite: false });
  const port = await freePort();
  const supervisor = realSupervisor(t);
  const error = await supervisor.start({ projectRoot: root, port }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'child-exit');
  assert.equal(error.fatal.code, 'no-deps');
  assert.equal(error.fatal.path, root);
});

test('a start that never becomes ready times out and leaves nothing behind', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  let pid = null;
  const supervisor = realSupervisor(t, {
    env: baseEnv({ FAKE_VITE_MODE: 'hang' }),
    readyTimeoutMs: 400,
    onStatus: () => {
      pid = supervisor.pid();
    },
  });
  const error = await supervisor.start({ projectRoot: root, port }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'ready-timeout');
  assert.ok(Array.isArray(error.tail));
  assert.ok(Number.isInteger(pid));
  assert.ok(await poll(() => !isAlive(pid), 2000), 'child still alive');
  assert.ok(await poll(() => !supervisor.isRunning(), 1000));
});

test('the ready timer starts when the project folder has been opened', async () => {
  const child = fakeChild(4242);
  const { calls, killImpl } = recordingKill();
  const supervisor = createServerSupervisor({
    childScript: '/x/serverChild.mjs',
    env: {},
    cwd: '/',
    forkImpl: () => child,
    killImpl,
    readyTimeoutMs: 200,
    stopGraceMs: 100,
  });
  const started = supervisor.start({ projectRoot: '/r', port: 4341 });
  started.catch(() => {});
  child.emit('message', { type: 'status', phase: 'boot' });
  await sleep(600);
  assert.equal(await isPending(started), true);
  assert.deepEqual(calls, []);
  const t0 = Date.now();
  child.emit('message', {
    type: 'status',
    phase: 'project-open',
    root: '/r',
    version: '1',
  });
  const error = await started.then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'ready-timeout');
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(calls[0], [-4242, 'SIGTERM']);
  // Let the background stop finish (grace, SIGKILL, grace).
  await sleep(300);
  assert.deepEqual(calls, [
    [-4242, 'SIGTERM'],
    [-4242, 'SIGKILL'],
  ]);
});

test('an unexpected exit is reported', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const exits = [];
  const supervisor = realSupervisor(t, {
    env: baseEnv({ FAKE_VITE_MODE: 'exit-after-ready' }),
    onExit: (info) => exits.push(info),
  });
  await supervisor.start({ projectRoot: root, port });
  assert.ok(await poll(() => exits.length > 0, 4000), 'no exit reported');
  await sleep(100);
  assert.deepEqual(exits, [{ code: 7, signal: null, expected: false }]);
  assert.equal(supervisor.isRunning(), false);
});

test('a requested stop is reported as expected', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const exits = [];
  const supervisor = realSupervisor(t, {
    onExit: (info) => exits.push(info),
  });
  await supervisor.start({ projectRoot: root, port });
  await supervisor.stop();
  assert.equal(exits.length, 1);
  assert.equal(exits[0].expected, true);
});

test('a server that ignores SIGTERM is killed', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t, {
    env: baseEnv({ FAKE_VITE_MODE: 'slow-close' }),
    stopGraceMs: 300,
  });
  const { pid } = await supervisor.start({ projectRoot: root, port });
  const t0 = Date.now();
  const result = await supervisor.stop();
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(result.forced, true);
  assert.equal(result.signal, 'SIGKILL');
  assert.ok(await poll(() => !isAlive(pid), 1000), 'child still alive');
});

test('the server does not outlive its parent', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const parent = spawn(
    process.execPath,
    [DIE_AFTER_FORK, CHILD, root, String(port)],
    { env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  parent.stdout.on('data', (chunk) => {
    out += chunk;
  });
  parent.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const parentExit = new Promise((resolve) => {
    parent.on('exit', (code, signal) => resolve({ code, signal }));
  });
  t.after(() => {
    if (parent.exitCode === null && parent.signalCode === null) {
      parent.kill('SIGKILL');
    }
  });
  const { signal } = await parentExit;
  assert.equal(signal, 'SIGKILL', `parent output: ${out} ${err}`);
  const childPid = Number(out.trim());
  assert.ok(Number.isInteger(childPid) && childPid > 1, `pid: ${out}`);
  t.after(() => {
    // D28: a pid read from output is signalled only after ps shows this
    // run's own temporary folder in its command line.
    if (!isAlive(childPid)) return;
    let command = '';
    try {
      command = execFileSync('ps', ['-o', 'command=', '-p', String(childPid)], {
        encoding: 'utf8',
      });
    } catch {
      return;
    }
    if (command.includes(root)) process.kill(childPid, 'SIGKILL');
  });
  assert.ok(await poll(() => !isAlive(childPid), 5000), 'child outlived it');
  assert.equal(await connectRefused(port), true);
});

test("the server never sees the shell's HOST or a launcher marker", async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t, {
    env: buildServerEnv(
      {
        ...baseEnv(),
        HOST: 'arm64-apple-darwin20.0.0',
        PORT: '9999',
        GEV_LAUNCHER: 'pinokio',
      },
      { home: os.homedir() },
    ),
  });
  await supervisor.start({ projectRoot: root, port });
  const received = JSON.parse(
    fs.readFileSync(path.join(root, 'received-config.json'), 'utf8'),
  );
  assert.deepEqual(received.env, {
    GEV_LAUNCHER: null,
    HOST: null,
    PORT: null,
  });
  assert.equal(received.inlineConfig.server.host, 'localhost');
});

test('execPath is passed to fork', async () => {
  const forks = [];
  const forkImpl = (script, args, options) => {
    forks.push({ script, args, options });
    return fakeChild(4242);
  };
  const make = (extra) =>
    createServerSupervisor({
      childScript: '/app/serverChild.mjs',
      env: { A: '1' },
      cwd: '/Users/someone',
      forkImpl,
      killImpl: () => {},
      stopGraceMs: 10,
      ...extra,
    });
  const withNode = make({ execPath: '/opt/homebrew/bin/node' });
  withNode
    .start({ projectRoot: '/p', port: 4341, cacheDir: '/c' })
    .catch(() => {});
  const [first] = forks;
  assert.equal(first.script, '/app/serverChild.mjs');
  assert.deepEqual(first.args, [
    '--root',
    '/p',
    '--port',
    '4341',
    '--cache-dir',
    '/c',
  ]);
  assert.equal(first.options.execPath, '/opt/homebrew/bin/node');
  assert.deepEqual(first.options.execArgv, []);
  assert.equal(first.options.detached, true);
  assert.deepEqual(first.options.stdio, ['ignore', 'pipe', 'pipe', 'ipc']);
  assert.equal(first.options.cwd, '/Users/someone');
  assert.deepEqual(first.options.env, { A: '1' });

  const withoutNode = make({});
  withoutNode.start({ projectRoot: '/p', port: 4341 }).catch(() => {});
  const second = forks[1];
  assert.equal('execPath' in second.options, false);
  assert.deepEqual(second.args, ['--root', '/p', '--port', '4341']);
});

test('a Node that cannot be run is reported', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t, {
    execPath: '/nonexistent/gev-desktop-test-node',
  });
  const error = await supervisor.start({ projectRoot: root, port }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'spawn-failed');
  assert.ok(Array.isArray(error.tail));
  assert.equal(supervisor.isRunning(), false);
});

test('a fork that throws is a spawn failure', async () => {
  const supervisor = createServerSupervisor({
    childScript: '/x/serverChild.mjs',
    env: {},
    cwd: '/',
    forkImpl: () => {
      throw Object.assign(new Error('bad options'), { code: 'ERR_X' });
    },
  });
  const error = await supervisor.start({ projectRoot: '/p', port: 4341 }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'spawn-failed');
  assert.equal(supervisor.isRunning(), false);
});

test('start while running is refused', async () => {
  const child = fakeChild(4242);
  const supervisor = createServerSupervisor({
    childScript: '/x/serverChild.mjs',
    env: {},
    cwd: '/',
    forkImpl: () => child,
    killImpl: () => {},
  });
  const first = supervisor.start({ projectRoot: '/p', port: 4341 });
  const error = await supervisor.start({ projectRoot: '/p', port: 4341 }).then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'already-running');
  child.emit('message', { type: 'status', phase: 'boot', node: '26.9.0' });
  child.emit('message', {
    type: 'status',
    phase: 'project-open',
    root: '/real/p',
    version: '0.3.0',
  });
  child.emit('message', { type: 'ready', port: 4341, root: '/real/p' });
  assert.deepEqual(await first, {
    port: 4341,
    pid: 4242,
    root: '/real/p',
    version: '0.3.0',
    node: '26.9.0',
  });
});

test('stop during a start ends the child and rejects the start', async (t) => {
  const { root } = await fake(t);
  const port = await freePort();
  const supervisor = realSupervisor(t, {
    env: baseEnv({ FAKE_VITE_MODE: 'hang' }),
  });
  const started = supervisor.start({
    projectRoot: root,
    port,
    onStatus: (m) => {
      if (m.phase === 'vite-loaded') supervisor.stop();
    },
  });
  const error = await started.then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'child-exit');
  assert.ok(await poll(() => !supervisor.isRunning(), 2000));
});

test('a new start empties the tail', async (t) => {
  const { root } = await fake(t);
  const supervisor = realSupervisor(t);
  await supervisor.start({ projectRoot: root, port: await freePort() });
  await supervisor.stop();
  assert.ok(supervisor.tail().length > 0);
  // The old lines are gone as soon as the next start begins.
  const again = supervisor.start({ projectRoot: root, port: await freePort() });
  assert.deepEqual(supervisor.tail(), []);
  await again;
  assert.ok(
    await poll(
      () => supervisor.tail().some((line) => line.includes('ready on')),
      2000,
    ),
  );
});

test('no signal is sent without a real process id', async () => {
  for (const pid of [undefined, 0, 1]) {
    const { calls, killImpl } = recordingKill();
    // stop() on a child that is starting
    {
      const child = fakeChild(pid);
      const supervisor = createServerSupervisor({
        childScript: '/x/serverChild.mjs',
        env: {},
        cwd: '/',
        forkImpl: () => child,
        killImpl,
        stopGraceMs: 100,
      });
      const started = supervisor.start({ projectRoot: '/p', port: 4341 });
      started.catch(() => {});
      const t0 = Date.now();
      const result = await supervisor.stop();
      assert.ok(Date.now() - t0 < 1000);
      assert.equal(result.forced, false);
    }
    // an expired ready timer
    {
      const child = fakeChild(pid);
      const supervisor = createServerSupervisor({
        childScript: '/x/serverChild.mjs',
        env: {},
        cwd: '/',
        forkImpl: () => child,
        killImpl,
        readyTimeoutMs: 50,
        stopGraceMs: 100,
      });
      const started = supervisor.start({ projectRoot: '/p', port: 4341 });
      child.emit('message', {
        type: 'status',
        phase: 'project-open',
        root: '/r',
        version: '1',
      });
      const error = await started.then(
        () => assert.fail('start resolved'),
        (e) => e,
      );
      assert.equal(error.code, 'ready-timeout');
      await sleep(300);
    }
    assert.deepEqual(calls, [], `pid ${pid}`);
  }
});

test('no signal is sent after the child has ended', async () => {
  const child = fakeChild(4242);
  const { calls, killImpl } = recordingKill();
  const supervisor = createServerSupervisor({
    childScript: '/x/serverChild.mjs',
    env: {},
    cwd: '/',
    forkImpl: () => child,
    killImpl,
    stopGraceMs: 100,
  });
  const started = supervisor.start({ projectRoot: '/p', port: 4341 });
  started.catch(() => {});
  child.emit('exit', 0, null);
  assert.equal(await supervisor.stop(), null);
  assert.deepEqual(calls, []);
  const error = await started.then(
    () => assert.fail('start resolved'),
    (e) => e,
  );
  assert.equal(error.code, 'child-exit');
  assert.equal(error.exitCode, 0);
});

test('a missing process counts as stopped', async () => {
  const child = fakeChild(4242);
  const calls = [];
  const killImpl = (pid, signal) => {
    calls.push([pid, signal]);
    throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
  };
  const supervisor = createServerSupervisor({
    childScript: '/x/serverChild.mjs',
    env: {},
    cwd: '/',
    forkImpl: () => child,
    killImpl,
    stopGraceMs: 100,
  });
  supervisor.start({ projectRoot: '/p', port: 4341 }).catch(() => {});
  const result = await supervisor.stop();
  assert.deepEqual(calls, [[-4242, 'SIGTERM']]);
  assert.equal(result.forced, false);
  assert.equal(supervisor.isRunning(), false);
});
