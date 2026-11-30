// An internal error in the picture route still answers with the offline card,
// and its rate-limited information line now carries the error's reason: the
// message without any URL, name=value pair, word after Bearer/APIKEY/Basic or
// key-shaped run of 24 characters, cut to 120 characters, through the line's
// safe-character filter. No address or key reaches the log.
//
// Run with: node --import=./build/registerVue.js --test src/data/cctvFrameErrorLog.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cctvProxy } from '../../server/providers/cctv.js';
import {
  createFrameFailureLog,
  logSafeMessage,
} from '../../server/providers/cctv/frameBroker.js';

const FAKE_KEY = 'AIzaFAKEerrorlogkey0123456789';
const STILL = {
  id: 'still-a',
  name: 'Main St',
  city: 'Austin',
  provider: 'Fixture DOT',
  lat: 30.27,
  lon: -97.74,
  feedType: 'image',
  url: 'https://cams.upstream.invalid/a.jpg',
};

function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function capture(t) {
  const lines = [];
  const keep = (...args) => lines.push(args.map(String).join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'warn', keep);
  t.mock.method(console, 'error', keep);
  return lines;
}

/** Mount the provider; the first writeHead of a call may throw `error`. */
function mount(t) {
  withEnv(t, {
    WSDOT_API_KEY: undefined,
    OHGO_API_KEY: undefined,
    ONTARIO_511_API_KEY: undefined,
    TFL_APP_KEY: undefined,
    OTTAWA_CAMERA_CERTIFICATE: undefined,
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: JSON.stringify([STILL]),
    CCTV_FORCE_AUSTIN: '0',
    CCTV_PREFER_AUSTIN: '0',
    CCTV_MAX_SOURCES: undefined,
  });
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).startsWith('https://cams.upstream.invalid/')
      ? new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), {
          headers: { 'content-type': 'image/jpeg' },
        })
      : new Response('down', { status: 503 }),
  );
  let handler = null;
  cctvProxy().configureServer({
    middlewares: {
      use(_route, fn) {
        handler = fn;
      },
    },
  });
  return async (url, error) => {
    let writes = 0;
    let finished;
    const done = new Promise((resolve) => {
      finished = resolve;
    });
    const res = {
      writeHead(status, headers) {
        writes += 1;
        if (error && writes === 1) throw error;
        res.status = status;
        res.headers = headers;
      },
      end(body) {
        res.body = body;
        finished();
      },
    };
    await handler({ url, method: 'GET' }, res);
    await done;
    return res;
  };
}

test('an error in the picture route logs its reason without URL or key', async (t) => {
  const lines = capture(t);
  const call = mount(t);
  const error = new Error(
    `upstream refused https://maps.googleapis.com/maps/api/streetview?location=1,2&key=${FAKE_KEY} while sending certificate=CERT999 token="abc def" headers`,
  );
  const res = await call(`/frame/${STILL.id}`, error);
  assert.equal(res.status, 200);
  assert.equal(res.headers['X-CCTV-Source'], 'synthetic');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  assert.match(String(res.body), /^<svg /);
  const frameLines = lines.filter((line) =>
    line.startsWith('[CCTV] camera frame unavailable: id=still-a '),
  );
  assert.equal(frameLines.length, 1);
  assert.equal(
    frameLines[0],
    '[CCTV] camera frame unavailable: id=still-a pack=unknown reason=exception-Error failures=1 message=upstream_refused_while_sending_headers',
  );
  for (const line of lines) {
    assert.ok(!line.includes(FAKE_KEY), line);
    assert.ok(!line.includes('CERT999'), line);
    assert.ok(!line.includes('googleapis'), line);
    assert.ok(!line.includes('://'), line);
    assert.ok(!line.includes('key='), line);
    assert.ok(!line.includes('abc'), line);
  }
  // The line keeps its limit: the same camera is not logged again at once.
  await call(`/frame/${STILL.id}`, new Error('second failure'));
  assert.equal(
    lines.filter((line) =>
      line.startsWith('[CCTV] camera frame unavailable: id=still-a '),
    ).length,
    1,
  );
});

test('an error message is cut to 120 characters and kept to the safe alphabet', () => {
  assert.equal(
    logSafeMessage(`Cannot read properties of undefined (reading 'x')`),
    'Cannot_read_properties_of_undefined_?reading_?x??',
  );
  assert.equal(logSafeMessage(''), '');
  assert.equal(logSafeMessage(undefined), '');
  assert.equal(logSafeMessage('see http://a.example/x and ftp://b'), 'see_and');
  assert.equal(logSafeMessage('www.example.com/path broke'), 'broke');
  assert.equal(logSafeMessage('a=1 b=2;c=3&d=4 kept'), 'kept');
  assert.equal(logSafeMessage('line\nbreak\ttab'), 'line_break_tab');
  // (A 500-character run of one letter is key-shaped and dropped whole, see
  // below; the cut is shown on words.)
  const long = logSafeMessage('xxxxxxx '.repeat(70));
  assert.equal(long.length, 120);
  assert.equal(long, 'xxxxxxx_'.repeat(15));
  // Cut to 120 characters of the cleaned text, not of the raw message.
  const tail = logSafeMessage(`${'https://h.example/' + 'q'.repeat(300)} end`);
  assert.equal(tail, 'end');
  for (const message of [
    `token=${FAKE_KEY}`,
    `https://h.example/?key=${FAKE_KEY}`,
    `key:${FAKE_KEY}=x`,
  ])
    assert.ok(!logSafeMessage(message).includes(FAKE_KEY), message);
});

test('the failure log adds the message only when one is given', () => {
  const lines = [];
  const log = createFrameFailureLog({
    now: () => 0,
    log: (line) => lines.push(line),
  });
  log.note({
    cameraId: 'a',
    pack: 'p',
    reason: 'http',
    status: 503,
    failures: 2,
  });
  log.note({
    cameraId: 'b',
    pack: 'unknown',
    reason: 'exception-TypeError',
    failures: 1,
    message: 'boom at https://x.example/?key=1',
  });
  log.note({
    cameraId: 'c',
    pack: 'unknown',
    reason: 'exception-Error',
    failures: 1,
    message: 'key=only',
  });
  assert.deepEqual(lines, [
    '[CCTV] camera frame unavailable: id=a pack=p reason=http-503 failures=2',
    '[CCTV] camera frame unavailable: id=b pack=unknown reason=exception-TypeError failures=1 message=boom_at',
    '[CCTV] camera frame unavailable: id=c pack=unknown reason=exception-Error failures=1',
  ]);
});

test('a configured key value in an error message never reaches the line', async (t) => {
  const lines = capture(t);
  const call = mount(t);
  withEnv(t, {
    GOOGLE_MAPS_SERVER_API_KEY: FAKE_KEY,
    TFL_APP_KEY: 'tfl-fake-key-42',
  });
  await call(
    `/frame/${STILL.id}`,
    new TypeError(`bad header value ${FAKE_KEY} for tfl-fake-key-42 request`),
  );
  const line = lines.find((entry) =>
    entry.startsWith('[CCTV] camera frame unavailable: id=still-a '),
  );
  assert.equal(
    line,
    '[CCTV] camera frame unavailable: id=still-a pack=unknown reason=exception-TypeError failures=1 message=bad_header_value_for_request',
  );
});

test('a long message is cut to 2,000 characters before the patterns run', () => {
  // The text after the first 2,000 characters is never looked at: here it
  // would have been the only word left.
  assert.equal(
    logSafeMessage(`https://a.example/${'q'.repeat(1990)} tail`),
    '',
  );
  assert.equal(
    logSafeMessage(`https://a.example/${'q'.repeat(1960)} tail`),
    'tail',
  );
  // A word cut through at 2,000 is dropped, so no short piece of a key is left.
  const cut = `https://h.example/${'q'.repeat(1970)} ${FAKE_KEY}`;
  assert.ok(cut.indexOf(FAKE_KEY) < 2000 && cut.length > 2000);
  assert.equal(logSafeMessage(cut), '');
  // 'ab' ends at character 2,000 and stays; one character later it is cut.
  assert.equal(
    logSafeMessage(`https://h.example/${'q'.repeat(1979)} ab cd`),
    'ab',
  );
  assert.equal(
    logSafeMessage(`https://h.example/${'q'.repeat(1980)} ab cd`),
    '',
  );
  // 100,000 characters without whitespace took seconds before the cut.
  for (const make of [
    (n) => 'a'.repeat(n),
    (n) => 'a.'.repeat(n / 2),
    (n) => '?'.repeat(n),
  ]) {
    const text = make(100_000);
    const started = performance.now();
    logSafeMessage(text);
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `${text.slice(0, 4)}...: ${Math.round(ms)} ms`);
  }
});

test('the word after Bearer, APIKEY or Basic is dropped', () => {
  assert.equal(
    logSafeMessage('Authorization: Bearer abc123 rejected'),
    'Authorization:_Bearer_rejected',
  );
  assert.equal(
    logSafeMessage('Authorization: APIKEY k9-short rejected'),
    'Authorization:_APIKEY_rejected',
  );
  assert.equal(
    logSafeMessage('header Basic dTpw== refused'),
    'header_Basic_refused',
  );
  assert.equal(logSafeMessage('bearer\nxyz end'), 'bearer_end');
  assert.equal(logSafeMessage('apikey: k1 end'), 'apikey:_k1_end');
  assert.equal(logSafeMessage('Bearer'), 'Bearer');
  assert.equal(logSafeMessage('Bearerish word kept'), 'Bearerish_word_kept');
});

test('a run of 24 or more key characters is dropped whole', () => {
  assert.equal(logSafeMessage(`bad value ${FAKE_KEY} here`), 'bad_value_here');
  assert.equal(
    logSafeMessage(`${'a'.repeat(23)} kept`),
    `${'a'.repeat(23)}_kept`,
  );
  assert.equal(logSafeMessage(`${'a'.repeat(24)} gone`), 'gone');
  assert.equal(logSafeMessage('x'.repeat(500)), '');
  // Every character of the run: letters, digits and _ - + / = %.
  assert.equal(
    logSafeMessage('value Zm9vK2Jhci9iYXo9PQ+/fake== end'),
    'value_end',
  );
  assert.equal(logSafeMessage('q aB3_-+/=%aB3_-+/=%aB3_-+/=% z'), 'q_z');
  const B64 = Buffer.from(`u:${FAKE_KEY}`).toString('base64');
  for (const message of [
    `bad query key%3D${FAKE_KEY}%26x`,
    `upstream said {"key":"${FAKE_KEY}","code":403}`,
    `x-api-key: ${FAKE_KEY} rejected`,
    `key = ${FAKE_KEY} rejected`,
    `invalid token '${FAKE_KEY}'`,
    `GET api.example/v1/${FAKE_KEY}/cams failed`,
    `Authorization: Basic ${B64}`,
    `value ${encodeURIComponent('Zm9vK2Jhci9iYXo9PQ+/fake==')} end`,
  ]) {
    const said = logSafeMessage(message);
    assert.ok(!said.includes(FAKE_KEY.slice(0, 12)), `${message} -> ${said}`);
    assert.ok(!said.includes('Zm9vK2Jhci9'), `${message} -> ${said}`);
    assert.ok(!said.includes(B64.slice(0, 12)), `${message} -> ${said}`);
  }
});
