import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  isProbeablePath,
  probeServer,
  projectFsUrl,
} from '../src/core/probe.js';
import { createFakeProject } from './helpers/fakeProject.js';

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

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

/** Starts the fake project's stub Vite in this process and records requests. */
async function fixtureServer(t) {
  const project = await createFakeProject();
  t.after(project.cleanup);
  const port = await freePort();
  const stub = await import(
    pathToFileURL(
      path.join(project.root, 'node_modules/vite/dist/node/index.js'),
    ).href
  );
  const server = await stub.createServer({
    root: project.root,
    server: { host: 'localhost', port, strictPort: true },
  });
  const requests = [];
  server.httpServer.on('request', (req) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
  });
  await server.listen();
  t.after(() => server.close());
  return { root: project.root, port, requests };
}

/** A plain HTTP server for the impostor cases. */
async function httpFixture(t, handler) {
  const server = http.createServer(handler);
  const port = await listen(server);
  t.after(() => closeServer(server));
  return port;
}

test('projectFsUrl encodes the path the way the route decodes it', () => {
  assert.equal(
    projectFsUrl('http://localhost:4173', '/Users/x/My Projects/gods-eye-view'),
    'http://localhost:4173/@fs/Users/x/My%20Projects/gods-eye-view/package.json',
  );
  assert.equal(
    projectFsUrl('http://localhost:4173', '/Users/x/R&D + notes/gods-eye-view'),
    'http://localhost:4173/@fs/Users/x/R&D%20+%20notes/gods-eye-view/package.json',
  );
});

test('isProbeablePath', () => {
  assert.equal(isProbeablePath('/Users/x/gods-eye-view'), true);
  assert.equal(isProbeablePath('/Users/x/a#b/g'), false);
  assert.equal(isProbeablePath('/Users/x/what?/g'), false);
  assert.equal(isProbeablePath('/Users/x/a:b/g'), false);
  assert.equal(isProbeablePath(null), false);
  assert.equal(isProbeablePath(''), false);
});

test("probeServer recognises this project's server", async (t) => {
  const { root, port } = await fixtureServer(t);
  assert.deepEqual(await probeServer({ port, projectRoot: root }), {
    kind: 'gev-same-root',
    store: 'env-file',
    version: '0.0.0-test',
  });
});

test('probeServer recognises another copy', async (t) => {
  const { port } = await fixtureServer(t);
  assert.deepEqual(
    await probeServer({ port, projectRoot: '/somewhere/else' }),
    { kind: 'gev-other-root', store: 'env-file' },
  );
});

test('probeServer without a folder stops after the first request', async (t) => {
  const { port, requests } = await fixtureServer(t);
  assert.deepEqual(await probeServer({ port, projectRoot: null }), {
    kind: 'gev-other-root',
    store: 'env-file',
  });
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/setup/status'],
  );
});

test('probeServer is not fooled by a page that answers 200 to everything', async (t) => {
  const port = await httpFixture(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>hello</title>');
  });
  assert.deepEqual(await probeServer({ port, projectRoot: '/x/gev' }), {
    kind: 'not-gev',
  });
});

test('probeServer is not fooled by JSON of the wrong shape', async (t) => {
  const port = await httpFixture(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  assert.deepEqual(await probeServer({ port, projectRoot: '/x/gev' }), {
    kind: 'not-gev',
  });
});

test('probeServer is not fooled by an error status or broken JSON', async (t) => {
  const port404 = await httpFixture(t, (req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"keys":[],"store":"env-file"}');
  });
  assert.deepEqual(await probeServer({ port: port404, projectRoot: null }), {
    kind: 'not-gev',
  });
  const portBroken = await httpFixture(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"keys":[');
  });
  assert.deepEqual(await probeServer({ port: portBroken, projectRoot: null }), {
    kind: 'not-gev',
  });
});

test('probeServer asks only for the two documented paths', async (t) => {
  const { root, port, requests } = await fixtureServer(t);
  const result = await probeServer({ port, projectRoot: root });
  assert.equal(result.kind, 'gev-same-root');
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/setup/status', `/@fs${encodeURI(root)}/package.json`],
  );
  for (const request of requests) {
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.origin, undefined);
    assert.ok(!request.url.startsWith('/api/cctv'));
  }
  assert.match(requests[0].headers.accept, /application\/json/);
});

test('probeServer does not ask for a folder the route cannot carry', async (t) => {
  const { port, requests } = await fixtureServer(t);
  assert.deepEqual(await probeServer({ port, projectRoot: '/a#b' }), {
    kind: 'gev-other-root',
    store: 'env-file',
  });
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/api/setup/status'],
  );
});

test('probeServer says why a port did not answer', async (t) => {
  const released = await freePort();
  assert.deepEqual(await probeServer({ port: released, projectRoot: null }), {
    kind: 'unreachable',
    reason: 'refused',
  });

  const sockets = new Set();
  const silent = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
  });
  const port = await listen(silent);
  t.after(
    () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        silent.close(() => resolve());
      }),
  );
  const t0 = Date.now();
  assert.deepEqual(
    await probeServer({ port, projectRoot: null, timeoutMs: 200 }),
    { kind: 'unreachable', reason: 'timeout' },
  );
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
});

test('probeServer gives up on headers followed by silence', async (t) => {
  const port = await httpFixture(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.flushHeaders();
  });
  const t0 = Date.now();
  assert.deepEqual(
    await probeServer({ port, projectRoot: null, timeoutMs: 300 }),
    { kind: 'unreachable', reason: 'timeout' },
  );
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});

test('probeServer gives up on an endless body', async (t) => {
  let closed = false;
  const timers = new Set();
  const port = await httpFixture(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"keys":[');
    const timer = setInterval(() => {
      res.write(`${'"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",'.repeat(32)}`);
    }, 5);
    timers.add(timer);
    res.on('close', () => {
      closed = true;
      clearInterval(timer);
    });
  });
  t.after(() => {
    for (const timer of timers) clearInterval(timer);
  });
  const t0 = Date.now();
  assert.deepEqual(
    await probeServer({
      port,
      projectRoot: null,
      maxBytes: 4096,
      timeoutMs: 2000,
    }),
    { kind: 'not-gev' },
  );
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  const end = Date.now() + 1000;
  while (!closed && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(closed, true, 'the server saw the connection closed');
});

test('probeServer treats a slow second answer as another copy', async (t) => {
  const port = await httpFixture(t, (req, res) => {
    if (req.url === '/api/setup/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"keys":[],"setCount":0,"total":0,"store":"env-file"}');
      return;
    }
    // The /@fs request never gets an answer.
  });
  assert.deepEqual(
    await probeServer({ port, projectRoot: '/x/gev', timeoutMs: 300 }),
    { kind: 'gev-other-root', store: 'env-file' },
  );
});

test('probeServer never throws', async () => {
  const failing = async () => {
    throw new TypeError('fetch failed');
  };
  assert.deepEqual(
    await probeServer({ port: 4341, projectRoot: null, fetchImpl: failing }),
    { kind: 'unreachable', reason: 'error' },
  );
  const refused = async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    });
  };
  assert.deepEqual(
    await probeServer({ port: 4341, projectRoot: null, fetchImpl: refused }),
    { kind: 'unreachable', reason: 'refused' },
  );
});
