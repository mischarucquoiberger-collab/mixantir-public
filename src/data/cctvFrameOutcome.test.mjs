import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchCctvImageFromUpstream,
  fetchTxdotSnapshot,
} from '../../server/providers/cctv/media.js';

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const JPEG_B64 = JPEG_BYTES.toString('base64');
const TXDOT_URL =
  'https://its.txdot.gov/its/DistrictIts/GetCctvSnapshotByIcdId?icdId=x&districtCode=AUS';

/** Collect every outcome a call reports. */
function recorder() {
  const calls = [];
  return { calls, onOutcome: (outcome) => calls.push(outcome) };
}

/** A fetch double that waits for its abort signal and rejects with its reason. */
function hangingFetch() {
  return (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {
        once: true,
      });
    });
}

function imageResponse(bytes, contentType = 'image/jpeg', status = 200) {
  return new Response(Uint8Array.from(bytes), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

function jsonResponse(body, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function image(url, options) {
  const rec = recorder();
  const result = await fetchCctvImageFromUpstream(url, {
    timeoutMs: 100,
    ...options,
    onOutcome: rec.onOutcome,
  });
  return { result, calls: rec.calls };
}

async function txdot(url, options) {
  const rec = recorder();
  const result = await fetchTxdotSnapshot(url, {
    timeoutMs: 100,
    ...options,
    onOutcome: rec.onOutcome,
  });
  return { result, calls: rec.calls };
}

test('image fetcher: a good frame reports ok once and returns the image', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    fetchImpl: async () => imageResponse([1, 2, 3]),
  });
  assert.deepEqual(calls, [{ ok: true }]);
  assert.equal(result?.ok, true);
  assert.equal(result?.contentType, 'image/jpeg');
  assert.deepEqual(result?.body, Buffer.from([1, 2, 3]));
});

test('image fetcher: a missing or non-http URL reports no-url', async () => {
  for (const url of ['', undefined, 'ftp://example.com/x.jpg']) {
    let fetched = 0;
    const { result, calls } = await image(url, {
      fetchImpl: async () => {
        fetched += 1;
        return imageResponse([1]);
      },
    });
    assert.equal(result, null);
    assert.deepEqual(calls, [{ ok: false, reason: 'no-url' }]);
    assert.equal(fetched, 0);
  }
});

test('image fetcher: an off-host redirect reports redirect', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://elsewhere.example/frame.jpg' },
      }),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'redirect' }]);
});

test('image fetcher: an HTTP error reports http with the status', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    fetchImpl: async () => imageResponse([1], 'image/jpeg', 503),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'http', status: 503 }]);
});

test('image fetcher: a non-raster answer reports type', async () => {
  for (const [contentType, allowMjpeg] of [
    ['text/html', false],
    ['multipart/x-mixed-replace; boundary=frame', false],
    ['text/html', true],
  ]) {
    const { result, calls } = await image('https://example.com/frame.jpg', {
      allowMjpeg,
      fetchImpl: async () => imageResponse([1], contentType),
    });
    assert.equal(result, null);
    assert.deepEqual(calls, [{ ok: false, reason: 'type' }], contentType);
  }
});

test('image fetcher: an image/jpg label (City of Ottawa) is a JPEG, relayed as image/jpeg', async () => {
  // Measured 2026-11-21: the Ottawa Traffic Camera Images API answers a real
  // JPEG (ffd8ffe0) with the non-standard type `image/jpg`.
  for (const contentType of ['image/jpg', 'IMAGE/JPG; charset=binary']) {
    const { result, calls } = await image('https://example.com/frame.jpg', {
      fetchImpl: async () => imageResponse(JPEG_BYTES, contentType),
    });
    assert.deepEqual(calls, [{ ok: true }], contentType);
    assert.equal(result?.contentType, 'image/jpeg', contentType);
    assert.deepEqual(result?.body, JPEG_BYTES, contentType);
  }
});

test('image fetcher: an empty image body reports type and is no picture', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    fetchImpl: async () =>
      new Response('', { headers: { 'Content-Type': 'image/jpeg' } }),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'type' }]);
});

test('image fetcher: a body over the cap reports size', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    maxBytes: 2,
    fetchImpl: async () => imageResponse([1, 2, 3]),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'size' }]);
});

test('image fetcher: an MJPEG answer without a first frame reports mjpeg', async () => {
  const { result, calls } = await image('https://example.com/stream.mjpg', {
    allowMjpeg: true,
    fetchImpl: async () =>
      new Response(
        '--frame\r\nContent-Type: text/plain\r\n\r\nhello\r\n--frame\r\n',
        {
          status: 200,
          headers: {
            'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
          },
        },
      ),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'mjpeg' }]);
});

test('image fetcher: a good MJPEG first frame reports ok', async () => {
  const part = Buffer.concat([
    Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n'),
    JPEG_BYTES,
    Buffer.from('\r\n--frame\r\n'),
  ]);
  const { result, calls } = await image('https://example.com/stream.mjpg', {
    allowMjpeg: true,
    fetchImpl: async () =>
      new Response(part, {
        status: 200,
        headers: {
          'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        },
      }),
  });
  assert.deepEqual(calls, [{ ok: true }]);
  assert.deepEqual(result?.body, JPEG_BYTES);
});

test('image fetcher: a deadline reports timeout', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    timeoutMs: 20,
    fetchImpl: hangingFetch(),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'timeout' }]);
});

test('image fetcher: a deadline while reading the body reports timeout', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    timeoutMs: 20,
    fetchImpl: async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal.addEventListener(
              'abort',
              () => controller.error(init.signal.reason),
              { once: true },
            );
          },
        }),
        { headers: { 'content-type': 'image/jpeg' } },
      ),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'timeout' }]);
});

test('image fetcher: any other throw reports network', async () => {
  const { result, calls } = await image('https://example.com/frame.jpg', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'network' }]);
});

test('TxDOT: a good snapshot reports ok once and returns the image', async () => {
  const { result, calls } = await txdot(TXDOT_URL, {
    fetchImpl: async () => jsonResponse({ snippet: JPEG_B64 }),
  });
  assert.deepEqual(calls, [{ ok: true }]);
  assert.equal(result?.ok, true);
  assert.deepEqual(result?.body, JPEG_BYTES);
});

test('TxDOT: a missing URL reports no-url', async () => {
  const { result, calls } = await txdot('', {
    fetchImpl: async () => jsonResponse({ snippet: JPEG_B64 }),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'no-url' }]);
});

test('TxDOT: an origin or path outside the pin reports pin', async () => {
  for (const url of [
    'https://evil.example/its/DistrictIts/GetCctvSnapshotByIcdId?icdId=x',
    'https://its.txdot.gov/its/DistrictIts/Other?icdId=x',
    'http://[',
  ]) {
    let fetched = 0;
    const { result, calls } = await txdot(url, {
      fetchImpl: async () => {
        fetched += 1;
        return jsonResponse({ snippet: JPEG_B64 });
      },
    });
    assert.equal(result, null);
    assert.deepEqual(calls, [{ ok: false, reason: 'pin' }], url);
    assert.equal(fetched, 0);
  }
});

test('TxDOT: an HTTP error reports http with the status', async () => {
  const { result, calls } = await txdot(TXDOT_URL, {
    fetchImpl: async () => jsonResponse({ snippet: JPEG_B64 }, 502),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'http', status: 502 }]);
});

test('TxDOT: an envelope over the cap reports size', async () => {
  const { result, calls } = await txdot(TXDOT_URL, {
    maxBytes: 1,
    fetchImpl: async () => jsonResponse({ snippet: 'A'.repeat(8192) }),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'size' }]);
});

test('TxDOT: a bad JSON, base64 or JPEG payload reports payload', async () => {
  for (const body of [
    'not json',
    { snippet: '' },
    { snippet: '!!!!' },
    { snippet: Buffer.from('plain text, no jpeg').toString('base64') },
  ]) {
    const { result, calls } = await txdot(TXDOT_URL, {
      fetchImpl: async () => jsonResponse(body),
    });
    assert.equal(result, null);
    assert.deepEqual(
      calls,
      [{ ok: false, reason: 'payload' }],
      JSON.stringify(body),
    );
  }
});

test('TxDOT: a deadline reports timeout', async () => {
  const { result, calls } = await txdot(TXDOT_URL, {
    timeoutMs: 20,
    fetchImpl: hangingFetch(),
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'timeout' }]);
});

test('TxDOT: any other throw reports network', async () => {
  const { result, calls } = await txdot(TXDOT_URL, {
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(result, null);
  assert.deepEqual(calls, [{ ok: false, reason: 'network' }]);
});

test('a throwing onOutcome does not change the result', async () => {
  const boom = () => {
    throw new Error('observer failed');
  };
  const good = await fetchCctvImageFromUpstream(
    'https://example.com/frame.jpg',
    {
      timeoutMs: 100,
      fetchImpl: async () => imageResponse([1, 2, 3]),
      onOutcome: boom,
    },
  );
  assert.deepEqual(good?.body, Buffer.from([1, 2, 3]));
  const bad = await fetchCctvImageFromUpstream(
    'https://example.com/frame.jpg',
    {
      timeoutMs: 100,
      fetchImpl: async () => imageResponse([1], 'image/jpeg', 404),
      onOutcome: boom,
    },
  );
  assert.equal(bad, null);
  const tx = await fetchTxdotSnapshot(TXDOT_URL, {
    timeoutMs: 100,
    fetchImpl: async () => jsonResponse({ snippet: JPEG_B64 }),
    onOutcome: boom,
  });
  assert.deepEqual(tx?.body, JPEG_BYTES);
  const txBad = await fetchTxdotSnapshot(TXDOT_URL, {
    timeoutMs: 100,
    fetchImpl: async () => jsonResponse({}, 500),
    onOutcome: boom,
  });
  assert.equal(txBad, null);
});

test('without onOutcome both fetchers behave as before', async () => {
  const good = await fetchCctvImageFromUpstream(
    'https://example.com/frame.jpg',
    {
      timeoutMs: 100,
      fetchImpl: async () => imageResponse([1, 2, 3]),
    },
  );
  assert.equal(good?.ok, true);
  assert.equal(await fetchCctvImageFromUpstream(''), null);
  assert.equal(await fetchTxdotSnapshot(''), null);
});
