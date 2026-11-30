import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Writable } from 'node:stream';

import {
  collectSecretValues,
  installOutputMask,
  maskErrorInPlace,
  maskValues,
} from '../src/server/outputMask.mjs';

function recordingStream() {
  const calls = [];
  const stream = {
    calls,
    write(chunk, ...rest) {
      calls.push({ chunk, rest });
      const callback = rest.find((arg) => typeof arg === 'function');
      if (callback) callback();
      return true;
    },
  };
  return stream;
}

test('collectSecretValues takes the long values of secret-like names', () => {
  assert.deepEqual(
    collectSecretValues({
      OHGO_API_KEY: 'sk-test-1234567890',
      TFL_APP_KEY: 'short',
      FIRMS_MAP_KEY: 'sk-test-abcdefgh',
      OPENSKY_CLIENT_ID: 'sk-test-client-0001',
      PATH: '/usr/bin:/bin',
      HOME: '/Users/someone',
    }),
    ['sk-test-client-0001', 'sk-test-1234567890', 'sk-test-abcdefgh'],
  );
});

test('collectSecretValues trims, removes duplicates and honours minLength', () => {
  assert.deepEqual(
    collectSecretValues({
      A_TOKEN: '  sk-test-1234567890  ',
      B_TOKEN: 'sk-test-1234567890',
      C_KEY: 'abcd',
      D_KEY: undefined,
    }),
    ['sk-test-1234567890'],
  );
  assert.deepEqual(collectSecretValues({ C_KEY: 'abcd' }, { minLength: 4 }), [
    'abcd',
  ]);
});

test('maskValues replaces a value wherever it stands', () => {
  assert.equal(
    maskValues(
      'GET /api/area/csv/sk-test-abcdefgh/VIIRS and again sk-test-abcdefgh',
      ['sk-test-abcdefgh'],
    ),
    'GET /api/area/csv/***/VIIRS and again ***',
  );
  assert.equal(maskValues('nothing here', []), 'nothing here');
});

test('installOutputMask masks what is written and can be removed', () => {
  const stream = recordingStream();
  const original = stream.write;
  const env = { X_API_KEY: 'sk-test-1234567890' };
  const handle = installOutputMask({ streams: [stream], env });
  assert.notEqual(stream.write, original);

  stream.write('a sk-test-1234567890 b');
  stream.write(Buffer.from('a sk-test-1234567890 b'));
  let called = false;
  const result = stream.write('x', () => {
    called = true;
  });
  assert.equal(result, true);
  assert.equal(called, true);
  assert.deepEqual(
    stream.calls.slice(0, 2).map((call) => call.chunk),
    ['a *** b', 'a *** b'],
  );
  assert.equal(typeof stream.calls[2].rest[0], 'function');
  assert.equal(handle.mask('k=sk-test-1234567890'), 'k=***');

  handle.uninstall();
  assert.equal(stream.write, original);
});

test('installOutputMask restores an inherited write', () => {
  class Stream {
    write() {
      return 'proto';
    }
  }
  const stream = new Stream();
  const original = stream.write;
  const handle = installOutputMask({ streams: [stream], env: {} });
  assert.equal(Object.hasOwn(stream, 'write'), true);
  handle.uninstall();
  assert.equal(Object.hasOwn(stream, 'write'), false);
  assert.equal(stream.write, original);
});

test('a key saved later is masked too', () => {
  const stream = recordingStream();
  const env = {};
  const handle = installOutputMask({ streams: [stream], env, refreshMs: 0 });
  env.NEW_TOKEN = 'sk-test-later-000001';
  stream.write('saved sk-test-later-000001 now');
  assert.equal(stream.calls[0].chunk, 'saved *** now');
  handle.uninstall();
});

test('a mask error withholds the chunk', () => {
  const stream = recordingStream();
  const env = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('broken env');
      },
    },
  );
  const handle = installOutputMask({ streams: [stream], env, refreshMs: 0 });
  stream.write('a secret line');
  assert.equal(
    stream.calls[0].chunk,
    '[desktop-server] one line withheld (mask error)\n',
  );
  handle.uninstall();
});

test('a Buffer written with an encoding argument is written as UTF-8 text', () => {
  const stream = recordingStream();
  const env = { X_API_KEY: 'sk-test-1234567890' };
  const { uninstall } = installOutputMask({ streams: [stream], env });
  stream.write(Buffer.from('café sk-test-1234567890\n'), 'latin1');
  stream.write(Buffer.from('plain\n'), 'buffer');
  uninstall();
  assert.deepEqual(stream.calls, [
    { chunk: 'café ***\n', rest: ['utf8'] },
    { chunk: 'plain\n', rest: ['utf8'] },
  ]);

  const received = [];
  const real = new Writable({
    write(chunk, encoding, callback) {
      received.push(chunk);
      callback();
    },
  });
  const second = installOutputMask({ streams: [real], env });
  assert.doesNotThrow(() => real.write(Buffer.from('ok\n'), 'buffer'));
  real.write(Buffer.from('café\n'), 'latin1');
  second.uninstall();
  assert.equal(Buffer.concat(received).toString('utf8'), 'ok\ncafé\n');
});

test('maskErrorInPlace masks an error without changing what it is', () => {
  const mask = (text) => maskValues(text, ['sk-test-1234567890']);
  const error = new Error('GET /v1/sk-test-1234567890/data');
  error.url = 'https://h/sk-test-1234567890';
  error.code = 'E_FAKE';
  maskErrorInPlace(error, mask);
  assert.equal(error.message, 'GET /v1/***/data');
  assert.equal(error.url, 'https://h/***');
  assert.equal(error.code, 'E_FAKE');
  assert.equal(error.stack.includes('sk-test-1234567890'), false);
  assert.ok(error instanceof Error);

  const frozen = Object.freeze({ message: 'sk-test-1234567890' });
  assert.doesNotThrow(() => maskErrorInPlace(frozen, mask));
  for (const value of [null, undefined, 'text', 42]) {
    assert.doesNotThrow(() => maskErrorInPlace(value, mask));
  }
  assert.doesNotThrow(() =>
    maskErrorInPlace(new Error('x'), () => {
      throw new Error('mask failure');
    }),
  );
});
