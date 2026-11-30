// The MJPEG relay (/api/cctv/media/<id> for a multipart camera, Taiwan's
// Highway Bureau): at most four at once (a fifth gets a clear 503 and the page
// stays on frames), the upstream request ends when the page's connection
// closes, and each relay ends after its time limit (the page connects again).
// A real HTTP server in front of the provider; the upstream is a fake fetch
// whose endless multipart body records its cancel.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cctvProxy } from '../../server/providers/cctv.js';

const PORT = 5753;
const CAMS = [1, 2, 3, 4, 5].map((n) => ({
  id: `tw-${n}`,
  name: `TW ${n}`,
  lat: 25,
  lon: 121,
  feedType: 'mjpeg',
  url: `https://cams.upstream.invalid/${n}.mjpg`,
}));

function multipartUpstream(upstreams) {
  const entry = { cancelled: false, chunks: 0 };
  upstreams.push(entry);
  const body = new ReadableStream({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      entry.chunks += 1;
      controller.enqueue(
        new TextEncoder().encode(
          '--frame\r\nContent-Type: image/jpeg\r\n\r\nJPEGDATA\r\n',
        ),
      );
    },
    cancel() {
      entry.cancelled = true;
    },
  });
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name) =>
        String(name).toLowerCase() === 'content-type'
          ? 'multipart/x-mixed-replace; boundary=frame'
          : null,
    },
    body,
  };
}

async function mount(t, options = {}) {
  const before = {
    json: process.env.CCTV_SOURCES_JSON,
    file: process.env.CCTV_SOURCES_FILE,
    austin: process.env.CCTV_FORCE_AUSTIN,
  };
  process.env.CCTV_SOURCES_JSON = JSON.stringify(CAMS);
  process.env.CCTV_SOURCES_FILE = 'absent-source-file.json';
  process.env.CCTV_FORCE_AUSTIN = '0';
  const nativeFetch = globalThis.fetch;
  const upstreams = [];
  globalThis.fetch = async () => multipartUpstream(upstreams);
  let handler = null;
  cctvProxy(options).configureServer({
    middlewares: {
      use: (_route, fn) => {
        handler = fn;
      },
    },
  });
  const server = http.createServer((req, res) => {
    req.url = req.url.replace(/^\/api\/cctv/, '');
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const open = [];
  t.after(async () => {
    for (const req of open) req.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = nativeFetch;
    for (const [name, value] of [
      ['CCTV_SOURCES_JSON', before.json],
      ['CCTV_SOURCES_FILE', before.file],
      ['CCTV_FORCE_AUSTIN', before.austin],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const get = (id) =>
    new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${PORT}/api/cctv/media/${id}?purpose=viewer`,
        { agent: false },
        (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('error', () => {});
          resolve({ req, res, body: () => body });
        },
      );
      req.on('error', reject);
      open.push(req);
    });
  return { get, upstreams };
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('four relays at once; a fifth is refused clearly, without an upstream request', async (t) => {
  const app = await mount(t);
  const a = await app.get('tw-1');
  const others = [];
  for (const id of ['tw-2', 'tw-3', 'tw-4']) others.push(await app.get(id));
  assert.equal(a.res.statusCode, 200);
  for (const b of others) assert.equal(b.res.statusCode, 200);
  assert.match(a.res.headers['content-type'], /^multipart\/x-mixed-replace/);
  const c = await app.get('tw-5');
  assert.equal(c.res.statusCode, 503);
  assert.equal(c.res.headers['x-cctv-video'], 'busy');
  assert.ok(Number(c.res.headers['retry-after']) > 0);
  await settle(50);
  assert.equal(app.upstreams.length, 4, 'the refused one asked nobody');
});

test('the upstream request ends when the page closes its connection', async (t) => {
  const app = await mount(t);
  const a = await app.get('tw-1');
  await settle(120);
  assert.ok(app.upstreams[0].chunks > 0, 'bytes flow');
  a.req.destroy();
  await settle(150);
  assert.equal(app.upstreams[0].cancelled, true, 'upstream cancelled');
  const chunks = app.upstreams[0].chunks;
  await settle(150);
  assert.ok(app.upstreams[0].chunks <= chunks + 1, 'no more reading');
  // Its slot is free again.
  const b = await app.get('tw-2');
  const c = await app.get('tw-3');
  assert.equal(b.res.statusCode, 200);
  assert.equal(c.res.statusCode, 200);
});

test('a relay ends after its time limit and lets the upstream go', async (t) => {
  const app = await mount(t, { mjpegRelayMaxMs: 200 });
  const a = await app.get('tw-1');
  const closed = new Promise((resolve) => a.res.once('close', resolve));
  await closed;
  await settle(50);
  assert.equal(app.upstreams[0].cancelled, true);
  const again = await app.get('tw-1');
  assert.equal(again.res.statusCode, 200, 'the page simply connects again');
});
