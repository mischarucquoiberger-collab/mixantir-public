import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  MAX_LINE_LENGTH,
  VIEW_LINE_LENGTH,
  clipLinesForView,
  createLineSplitter,
  createRedactor,
  createRotatingLog,
  createTail,
  stripAnsi,
} from '../src/core/logs.js';
import { isSecretName } from '../src/server/secretNames.mjs';

const redact = createRedactor(isSecretName);

const PROJECT_KEY_NAMES = [
  'GOOGLE_MAPS_API_KEY',
  'GOOGLE_MAPS_SERVER_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'AISSTREAM_API_KEY',
  'FIRMS_MAP_KEY',
  'LIVEUAMAP_API_KEY',
  'WORLDNEWSAPI_KEY',
  'TOMTOM_API_KEY',
  'CESIUM_ION_TOKEN',
  'OPENSKY_CLIENT_ID',
  'OPENSKY_CLIENT_SECRET',
  'MAPILLARY_CLIENT_TOKEN',
  'LL2_API_TOKEN',
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'ONTARIO_511_API_KEY',
  'TFL_APP_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
];

async function tempDir(t) {
  const dir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'gev-desktop-test-'),
  );
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('stripAnsi removes colour codes', () => {
  assert.equal(stripAnsi('\u001b[32m➜\u001b[39m  Local'), '➜  Local');
  assert.equal(stripAnsi('\u001b[1;33mwarn\u001b[0m'), 'warn');
  assert.equal(stripAnsi('plain'), 'plain');
});

test('isSecretName covers every key variable of the project', () => {
  for (const name of [
    ...PROJECT_KEY_NAMES,
    'key',
    'MAP_KEY',
    'app_key',
    'api-key',
    'x-api-key',
    'AccessCode',
    'access_token',
    'Authorization',
    'Set-Cookie',
    'sig',
    'auth',
    'apikey',
    'subscription-key',
    'proxy-authorization',
    'cookie',
    'password',
    'passwd',
    'signature',
    'clientid',
  ]) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of [
    'monkey',
    'turkey',
    'hotkey',
    'port',
    'HOST',
    'PATH',
    'keyboard',
    'CCTV_PREFER_AUSTIN',
    '',
    'city',
    'HOME',
  ]) {
    assert.equal(isSecretName(name), false, name);
  }
  assert.equal(isSecretName(undefined), false);
  assert.equal(isSecretName(null), false);
});

test('the redactor masks key-like values', () => {
  const cases = [
    [
      'GET https://api.example.com/v1?key=ABC123&x=1',
      'GET https://api.example.com/v1?key=***&x=1',
    ],
    [
      'https://h/x?app_key=abc&AccessCode=xyz',
      'https://h/x?app_key=***&AccessCode=***',
    ],
    ['ONTARIO_511_API_KEY=abcdef', 'ONTARIO_511_API_KEY=***'],
    ['FIRMS_MAP_KEY=abcdef', 'FIRMS_MAP_KEY=***'],
    ['https://h/status/?MAP_KEY=abc&x=1', 'https://h/status/?MAP_KEY=***&x=1'],
    ['api-key=Q1&ok=1', 'api-key=***&ok=1'],
    ['Authorization: Bearer abc.def-ghi', 'Authorization: ***'],
    ['Authorization: Token abc', 'Authorization: ***'],
    ['Authorization: APIKEY abc-def', 'Authorization: ***'],
    ['x-api-key: Q1W2E3', 'x-api-key: ***'],
    ['{"api_key":"abc","city":"Paris"}', '{"api_key":"***","city":"Paris"}'],
    [
      "headers: { 'subscription-key': 'abc' }",
      "headers: { 'subscription-key': '***' }",
    ],
    ['sent with Bearer abc.def', 'sent with Bearer ***'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(redact(input), expected, input);
  }
});

test('the redactor masks every line of a multi-line text', () => {
  assert.equal(
    redact('token=abc\nplain line\nx-api-key: Q1'),
    'token=***\nplain line\nx-api-key: ***',
  );
});

test('the redactor leaves ordinary text alone', () => {
  for (const line of [
    'monkey=banana turkey=1 port=4173',
    'hotkey: ctrl+k',
    '12:30:01 PM [vite] page reload src/main.js',
    '  ➜  Local:   http://localhost:4173/',
    '{"city":"Paris","count":3}',
    '',
  ]) {
    assert.equal(redact(line), line);
  }
});

test('the redactor masks quoted assignment values', () => {
  const cases = [
    ['key="V1234"', 'key="***"'],
    ["key='V1234'", "key='***'"],
    ['TFL_APP_KEY="V1234" next', 'TFL_APP_KEY="***" next'],
    ['token="a\\"b" ok', 'token="***" ok'],
    ['key="unclosed', 'key="***'],
    ['city="Paris" key=""', 'city="Paris" key=""'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(redact(input), expected, input);
  }
});

test('the redactor needs a rule, and a rule that fails counts as secret', () => {
  assert.throws(() => createRedactor(undefined), TypeError);
  assert.throws(() => createRedactor(null), TypeError);
  const failing = createRedactor(() => {
    throw new Error('rule failure');
  });
  assert.equal(
    failing('ONTARIO_511_API_KEY=abcdef'),
    'ONTARIO_511_API_KEY=***',
  );
});

test('the redactor takes linear time on a long unbroken token', () => {
  for (const input of [
    'a'.repeat(100000),
    'a.b-c_'.repeat(20000),
    `x="${'a'.repeat(100000)}`,
    'a="'.repeat(30000),
    '"a":"'.repeat(20000),
  ]) {
    const started = performance.now();
    redact(input);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 200, `${input.slice(0, 6)}: ${Math.round(elapsed)} ms`);
  }
});

test('createLineSplitter joins partial lines', () => {
  const splitter = createLineSplitter();
  assert.deepEqual(splitter.feed('a\nb'), ['a']);
  assert.deepEqual(splitter.feed('c\n'), ['bc']);
  assert.deepEqual(splitter.flush(), []);
  splitter.feed('tail');
  assert.deepEqual(splitter.flush(), ['tail']);
  assert.deepEqual(splitter.flush(), []);
});

test('createLineSplitter handles CRLF and characters split across buffers', () => {
  const splitter = createLineSplitter();
  const bytes = Buffer.from('➜ ok\r\n');
  assert.deepEqual(splitter.feed(bytes.subarray(0, 1)), []);
  assert.deepEqual(splitter.feed(bytes.subarray(1)), ['➜ ok']);
});

test('createLineSplitter delivers an endless line in pieces', () => {
  assert.equal(MAX_LINE_LENGTH, 64 * 1024);
  const splitter = createLineSplitter();
  const lines = [];
  for (let i = 0; i < 10; i += 1) {
    lines.push(...splitter.feed('x'.repeat(30000)));
  }
  assert.deepEqual(
    lines.map((line) => line.length),
    [MAX_LINE_LENGTH, MAX_LINE_LENGTH, MAX_LINE_LENGTH, MAX_LINE_LENGTH],
  );
  assert.deepEqual(
    splitter.flush().map((line) => line.length),
    [300000 - 4 * MAX_LINE_LENGTH],
  );

  const small = createLineSplitter({ maxLineLength: 4 });
  assert.deepEqual(small.feed('abcdefghij\nxy'), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(small.feed('z\r\n'), ['xyz']);
  assert.deepEqual(small.feed('abc😀d'), ['abc']);
  assert.deepEqual(small.flush(), ['😀d']);
});

test('createTail keeps the newest lines', () => {
  const tail = createTail(3);
  for (const line of ['1', '2', '3', '4', '5']) tail.push(line);
  assert.deepEqual(tail.lines(), ['3', '4', '5']);
  assert.deepEqual(tail.lines(2), ['4', '5']);
  assert.equal(createTail().lines().length, 0);
});

test('createRotatingLog starts each session with a fresh file', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'server.log');
  fs.writeFileSync(file, 'old');
  const log = createRotatingLog({
    file,
    maxBytes: 100,
    keep: 2,
    now: () => new Date('2026-11-20T10:00:00.000Z'),
  });
  log.write('hello');
  log.close();
  assert.equal(log.path, file);
  assert.equal(fs.readFileSync(path.join(dir, 'server.1.log'), 'utf8'), 'old');
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    '2026-11-20T10:00:00.000Z hello\n',
  );
});

test('createRotatingLog creates its folder and leaves a fresh start alone', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'Logs', 'desktop.log');
  const log = createRotatingLog({ file });
  log.write('first');
  log.close();
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['desktop.log']);
});

test('createRotatingLog rotates by size and keeps only "keep" old files', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'server.log');
  let rotations = 0;
  const countingFs = {
    ...fs,
    renameSync(from, to) {
      if (from === file) rotations += 1;
      return fs.renameSync(from, to);
    },
  };
  const log = createRotatingLog({
    file,
    maxBytes: 100,
    keep: 2,
    fs: countingFs,
  });
  let n = 0;
  while (rotations < 3) {
    n += 1;
    log.write(String(n).padStart(40, 'x'));
    assert.ok(n < 50, 'no rotation happened');
  }
  log.close();
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'server.1.log',
    'server.2.log',
    'server.log',
  ]);
  assert.match(
    fs.readFileSync(path.join(dir, 'server.1.log'), 'utf8'),
    new RegExp(`${String(n - 1).padStart(40, 'x')}\\n$`),
  );
  for (const name of fs.readdirSync(dir)) {
    assert.ok(fs.statSync(path.join(dir, name)).size <= 100, name);
  }
});

test('createRotatingLog splits a multi-line text into stamped lines and ignores writes after close', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'desktop.log');
  const log = createRotatingLog({
    file,
    now: () => new Date('2026-11-20T10:00:00.000Z'),
  });
  log.write('a\nb\n');
  log.close();
  log.write('late');
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    '2026-11-20T10:00:00.000Z a\n2026-11-20T10:00:00.000Z b\n',
  );
});

// T16: what the server log window gets (the full text stays in server.log).
test('clipLinesForView cuts long lines for the log window and marks the cut', () => {
  assert.equal(VIEW_LINE_LENGTH, 2000);
  const short = 'ready on http://localhost:4173/';
  const long = 'x'.repeat(MAX_LINE_LENGTH);
  const shown = clipLinesForView([short, long, 'y'.repeat(VIEW_LINE_LENGTH)]);
  assert.equal(shown.length, 3);
  assert.equal(shown[0], short);
  assert.equal(shown[1], `${'x'.repeat(VIEW_LINE_LENGTH)} …`);
  assert.equal(shown[2], 'y'.repeat(VIEW_LINE_LENGTH));
  // 200 of the longest lines the splitter gives stay well under 1 MB.
  const worst = clipLinesForView(Array(200).fill(long));
  assert.ok(worst.join('\n').length < 410_000);
});

test('clipLinesForView never splits a surrogate pair and takes no input as given', () => {
  const line = `${'a'.repeat(VIEW_LINE_LENGTH - 1)}😀tail`;
  const [shown] = clipLinesForView([line]);
  assert.equal(shown, `${'a'.repeat(VIEW_LINE_LENGTH - 1)} …`);
  assert.deepEqual(clipLinesForView(null), []);
  assert.deepEqual(clipLinesForView([42]), ['42']);
});
