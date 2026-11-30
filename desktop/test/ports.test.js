import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import { candidatePorts, isPortFree, planPort } from '../src/core/ports.js';

/** A probe that answers from a table of port -> list of answers. */
function scriptedProbe(table) {
  const calls = [];
  const probe = async (port, options) => {
    calls.push([port, options]);
    const answers = table[port] ?? [{ kind: 'unreachable', reason: 'refused' }];
    const index = calls.filter(([p]) => p === port).length - 1;
    return answers[Math.min(index, answers.length - 1)];
  };
  return { probe, calls };
}

const free = (ports) => async (port) => ports.includes(port);
const UNREACHABLE = { kind: 'unreachable', reason: 'refused' };
const TIMEOUT = { kind: 'unreachable', reason: 'timeout' };

test('candidatePorts', () => {
  assert.deepEqual(candidatePorts(4173, 3), [4173, 4174, 4175, 4176]);
  assert.deepEqual(candidatePorts(65534, 3), [65534, 65535]);
  assert.equal(candidatePorts(4173).length, 21);
  assert.equal(candidatePorts(4173).at(-1), 4193);
});

test('isPortFree sees a listener', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  assert.equal(await isPortFree(port), false);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await isPortFree(port), true);
});

test('isPortFree counts an IPv6 listener as taken', async (t) => {
  const server = net.createServer();
  const listened = await new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(0, '::1', () => resolve(true));
  });
  if (!listened) {
    t.skip('no IPv6 loopback on this machine');
    return;
  }
  const { port } = server.address();
  assert.equal(await isPortFree(port), false);
  await new Promise((resolve) => server.close(resolve));
});

test('isPortFree treats a missing address family as free for that host', async () => {
  const fakeNet = {
    createServer() {
      const handlers = {};
      return {
        once(event, handler) {
          handlers[event] = handler;
          return this;
        },
        unref() {
          return this;
        },
        listen({ host }, callback) {
          if (host === '::1') {
            setImmediate(() =>
              handlers.error(
                Object.assign(new Error('no v6'), { code: 'EADDRNOTAVAIL' }),
              ),
            );
          } else {
            setImmediate(callback);
          }
          return this;
        },
        close(callback) {
          setImmediate(callback);
        },
      };
    },
  };
  assert.equal(await isPortFree(4341, { net: fakeNet }), true);
});

test('planPort attaches to a matching server', async () => {
  const { probe } = scriptedProbe({
    4173: [{ kind: 'gev-same-root', store: 'env-file', version: '0.3.0' }],
  });
  assert.deepEqual(
    await planPort({ preferred: 4173, probe, isFree: free([]) }),
    { action: 'attach', port: 4173, version: '0.3.0', skipped: [] },
  );
});

test('planPort starts on a free preferred port', async () => {
  const { probe } = scriptedProbe({ 4173: [UNREACHABLE] });
  assert.deepEqual(
    await planPort({ preferred: 4173, probe, isFree: free([4173]) }),
    { action: 'start', port: 4173, skipped: [] },
  );
});

test('planPort moves on when the port belongs to someone else', async () => {
  const { probe } = scriptedProbe({
    4173: [{ kind: 'not-gev' }],
    4174: [UNREACHABLE],
  });
  assert.deepEqual(
    await planPort({ preferred: 4173, probe, isFree: free([4174]) }),
    {
      action: 'start',
      port: 4174,
      skipped: [{ port: 4173, reason: 'in-use' }],
    },
  );
});

test('planPort does not attach to another copy', async () => {
  const { probe } = scriptedProbe({
    4173: [{ kind: 'gev-other-root', store: 'env-file' }],
    4174: [UNREACHABLE],
  });
  assert.deepEqual(
    await planPort({ preferred: 4173, probe, isFree: free([4174]) }),
    {
      action: 'start',
      port: 4174,
      skipped: [{ port: 4173, reason: 'other-gev' }],
    },
  );
});

test('planPort asks a slow port again before giving up on it', async () => {
  const { probe, calls } = scriptedProbe({
    4173: [TIMEOUT, { kind: 'gev-same-root', store: 'env-file', version: '1' }],
  });
  assert.deepEqual(
    await planPort({ preferred: 4173, probe, isFree: free([]) }),
    { action: 'attach', port: 4173, version: '1', skipped: [] },
  );
  const for4173 = calls.filter(([p]) => p === 4173);
  assert.equal(for4173.length, 2);
  assert.deepEqual(for4173[1][1], { timeoutMs: 3000 });
});

test('planPort treats a bound port that stays silent as taken', async () => {
  const { probe, calls } = scriptedProbe({
    4173: [TIMEOUT, TIMEOUT, TIMEOUT],
    4174: [UNREACHABLE],
  });
  const plan = await planPort({ preferred: 4173, probe, isFree: free([4174]) });
  assert.deepEqual(plan, {
    action: 'start',
    port: 4174,
    skipped: [{ port: 4173, reason: 'in-use' }],
  });
  assert.equal(calls.filter(([p]) => p === 4173).length, 3);
});

test('planPort does not wait for a bound port that refuses', async () => {
  const { probe, calls } = scriptedProbe({
    4173: [UNREACHABLE],
    4174: [UNREACHABLE],
  });
  const plan = await planPort({ preferred: 4173, probe, isFree: free([4174]) });
  assert.deepEqual(plan.skipped, [{ port: 4173, reason: 'in-use' }]);
  assert.equal(calls.filter(([p]) => p === 4173).length, 1);
});

test('planPort gives up after the last candidate', async () => {
  const { probe } = scriptedProbe({});
  const plan = await planPort({
    preferred: 4173,
    probe,
    isFree: free([]),
    extra: 2,
  });
  assert.equal(plan.action, 'none');
  assert.equal(plan.skipped.length, 3);
  assert.deepEqual(
    plan.skipped.map((s) => s.port),
    [4173, 4174, 4175],
  );
});

test('planPort survives a probe or a port check that throws', async () => {
  const probe = async (port) => {
    if (port === 4173) throw new Error('boom');
    return UNREACHABLE;
  };
  const isFree = async (port) => {
    if (port === 4173) throw new Error('boom');
    return true;
  };
  assert.deepEqual(await planPort({ preferred: 4173, probe, isFree }), {
    action: 'start',
    port: 4174,
    skipped: [{ port: 4173, reason: 'in-use' }],
  });
});

/** Listens on `host` at a random port; null when the host is not usable. */
async function listenOn(host) {
  const server = net.createServer((socket) => socket.destroy());
  const listened = await new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(0, host, () => resolve(true));
  });
  return listened ? server : null;
}

test('isPortFree counts a listener on 0.0.0.0 as taken', async () => {
  const server = await listenOn('0.0.0.0');
  assert.ok(server);
  const { port } = server.address();
  try {
    assert.equal(await isPortFree(port), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(await isPortFree(port), true);
});

test('isPortFree counts a listener on :: as taken', async (t) => {
  const server = await listenOn('::');
  if (!server) {
    t.skip('no IPv6 on this machine');
    return;
  }
  const { port } = server.address();
  try {
    assert.equal(await isPortFree(port), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('isPortFree gives up on a connection that hangs', async () => {
  const sockets = [];
  const fakeNet = {
    createServer() {
      const handlers = {};
      return {
        once(event, handler) {
          handlers[event] = handler;
          return this;
        },
        listen(options, callback) {
          setImmediate(callback);
          return this;
        },
        close(callback) {
          setImmediate(callback);
        },
      };
    },
    connect() {
      // Never connects and never fails.
      const socket = {
        destroyed: false,
        once() {
          return this;
        },
        destroy() {
          this.destroyed = true;
        },
      };
      sockets.push(socket);
      return socket;
    },
  };
  const started = Date.now();
  assert.equal(
    await isPortFree(4341, { net: fakeNet, connectTimeoutMs: 50 }),
    true,
  );
  assert.ok(Date.now() - started < 1000);
  assert.equal(sockets.length, 2);
  assert.ok(sockets.every((socket) => socket.destroyed));
});

test("planPort attaches to this folder's server on a later port", async () => {
  const { probe } = scriptedProbe({
    4173: [UNREACHABLE],
    4174: [{ kind: 'gev-same-root', store: 'env-file', version: '0.3.0' }],
  });
  const isFree = async (port) => port !== 4174;
  assert.deepEqual(await planPort({ preferred: 4173, probe, isFree }), {
    action: 'attach',
    port: 4174,
    version: '0.3.0',
    skipped: [],
    freePort: 4173,
  });
});

test('planPort probes only the later ports that are taken', async () => {
  const { probe, calls } = scriptedProbe({
    4173: [UNREACHABLE],
    4175: [{ kind: 'gev-other-root', store: 'env-file' }],
    4176: [{ kind: 'not-gev' }],
    4177: [TIMEOUT],
  });
  const taken = [4175, 4176, 4177];
  const isFree = async (port) => !taken.includes(port);
  assert.deepEqual(await planPort({ preferred: 4173, probe, isFree }), {
    action: 'start',
    port: 4173,
    skipped: [],
  });
  assert.deepEqual(
    calls.map(([port]) => port).sort(),
    [4173, 4175, 4176, 4177],
  );
  // A later port is asked once, with the normal limit.
  assert.deepEqual(
    calls.filter(([port]) => port !== 4173).map(([, options]) => options),
    [undefined, undefined, undefined],
  );
});

test('planPort takes the first later port of this folder, in order', async () => {
  const same = (version) => [
    { kind: 'gev-same-root', store: 'env-file', version },
  ];
  const { probe } = scriptedProbe({
    4173: [{ kind: 'not-gev' }],
    4174: [UNREACHABLE],
    4176: same('b'),
    4178: same('c'),
  });
  const isFree = async (port) => ![4173, 4176, 4178].includes(port);
  assert.deepEqual(await planPort({ preferred: 4173, probe, isFree }), {
    action: 'attach',
    port: 4176,
    version: 'b',
    skipped: [{ port: 4173, reason: 'in-use' }],
    freePort: 4174,
  });
});

test('planPort survives a later probe or port check that throws', async () => {
  const probe = async (port) => {
    if (port === 4175) throw new Error('boom');
    return UNREACHABLE;
  };
  const isFree = async (port) => {
    if (port === 4174) throw new Error('boom');
    return port === 4173;
  };
  assert.deepEqual(await planPort({ preferred: 4173, probe, isFree }), {
    action: 'start',
    port: 4173,
    skipped: [],
  });
});
