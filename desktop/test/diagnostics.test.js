import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  DIAGNOSTIC_FIELDS,
  buildDiagnostics,
  copyDiagnostics,
} from '../src/core/diagnostics.js';
import { createRedactor } from '../src/core/logs.js';
import { isSecretName } from '../src/server/secretNames.mjs';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const redact = createRedactor(isSecretName);

/** The exact-value mask, loaded by its real path as main.js loads it. */
const loadOutputMask = () =>
  import(pathToFileURL(path.join(DESK, 'src/server/outputMask.mjs')).href);

const FULL_INFO = Object.freeze({
  appVersion: '0.1.0',
  electron: '45.4.1',
  chrome: '156.0.8078.100',
  macos: '26.5.0',
  mode: 'owned',
  port: 4173,
  preferredPort: 4173,
  runtime: 'system',
  node: '26.9.0',
  projectRoot: '/Users/x/gods-eye-view',
  projectVersion: '1.2.3',
  logsDir: '/Users/x/Library/Logs/Mixantir',
  lastFailure: null,
});

test('buildDiagnostics lists what it is given, in order', () => {
  const text = buildDiagnostics({ ...FULL_INFO, extra: 'do-not-show' });
  const lines = text.split('\n');
  assert.equal(lines.length, 13);
  assert.equal(lines[0], 'appVersion: 0.1.0');
  assert.ok(lines.includes('lastFailure: none'));
  assert.equal(text.includes('extra'), false);
  assert.equal(text.includes('do-not-show'), false);
  assert.deepEqual(
    lines.map((line) => line.slice(0, line.indexOf(':'))),
    [...DIAGNOSTIC_FIELDS],
  );
  assert.ok(lines.includes('mode: owned'));
  assert.ok(lines.includes('port: 4173'));
});

test('buildDiagnostics passes every line through the mask', () => {
  const text = buildDiagnostics(
    { ...FULL_INFO, projectRoot: '/x?key=sk-test-1234567890' },
    redact,
  );
  assert.ok(text.includes('key=***'));
  assert.equal(text.includes('sk-test-1234567890'), false);

  const seen = [];
  buildDiagnostics(FULL_INFO, (line) => {
    seen.push(line);
    return line;
  });
  assert.equal(seen.length, 13);
});

test('buildDiagnostics also takes the exact-value mask (a key with no name next to it)', async () => {
  const { collectSecretValues, maskValues } = await loadOutputMask();
  const value = 'sk-' + 'test-exactvalue-0001';
  const env = { SOME_PROVIDER_TOKEN: value, PATH: '/usr/bin' };
  const info = {
    ...FULL_INFO,
    projectRoot: `/Users/x/${value}/gods-eye-view`,
    lastFailure: `server-exited ${value}`,
  };
  // The name mask alone cannot see it: nothing names it.
  assert.ok(buildDiagnostics(info, redact).includes(value));
  // main.js composes both masks for Copy Diagnostics.
  const both = (line) => redact(maskValues(line, collectSecretValues(env)));
  const text = buildDiagnostics(info, both);
  assert.equal(text.includes(value), false);
  assert.ok(text.includes('projectRoot: /Users/x/***/gods-eye-view'));
  assert.equal(text.split('\n').length, 13);
});

test('buildDiagnostics prints none for what is missing and keeps one line per field', () => {
  const text = buildDiagnostics({
    appVersion: '0.1.0',
    port: undefined,
    node: '',
    lastFailure: 'page-crashed\nsecond line',
  });
  const lines = text.split('\n');
  assert.equal(lines.length, 13);
  assert.ok(lines.includes('port: none'));
  assert.ok(lines.includes('node: none'));
  assert.ok(lines.includes('macos: none'));
  assert.ok(lines.includes('lastFailure: page-crashed second line'));
  assert.equal(buildDiagnostics(undefined).split('\n').length, 13);
});

test('buildDiagnostics withholds a line the mask cannot handle', () => {
  const text = buildDiagnostics(FULL_INFO, (line) => {
    if (line.startsWith('projectRoot:')) throw new Error('boom');
    return line;
  });
  assert.ok(text.includes('projectRoot: withheld'));
  assert.equal(text.includes('/Users/x/gods-eye-view'), false);
  assert.equal(text.split('\n').length, 13);
});

function recorder() {
  const calls = { file: [], clipboard: [], message: [], log: [] };
  return {
    calls,
    deps: {
      writeFile: (text) => {
        calls.file.push(text);
        return true;
      },
      writeClipboard: (text) => calls.clipboard.push(text),
      showMessage: async (options) => calls.message.push(options),
      log: (line) => calls.log.push(line),
    },
  };
}

test('copyDiagnostics in E2E mode writes the file and touches no clipboard', async () => {
  const { calls, deps } = recorder();
  const result = await copyDiagnostics({
    info: { ...FULL_INFO, projectRoot: '/x?token=sk-test-1234567890' },
    redact,
    e2e: true,
    ...deps,
  });
  assert.equal(result, 'file');
  assert.equal(calls.file.length, 1);
  assert.equal(calls.clipboard.length, 0);
  assert.equal(calls.message.length, 0);
  assert.deepEqual(calls.log, ['note diagnostics-written']);
  assert.ok(calls.file[0].endsWith('\n'));
  assert.equal(calls.file[0].trimEnd().split('\n').length, 13);
  assert.ok(calls.file[0].includes('token=***'));
  assert.equal(calls.file[0].includes('sk-test-1234567890'), false);
});

test('copyDiagnostics outside E2E copies, says so, and writes no file', async () => {
  const { calls, deps } = recorder();
  const result = await copyDiagnostics({
    info: FULL_INFO,
    redact,
    e2e: false,
    ...deps,
  });
  assert.equal(result, 'clipboard');
  assert.equal(calls.file.length, 0);
  assert.deepEqual(calls.clipboard, [buildDiagnostics(FULL_INFO, redact)]);
  assert.equal(calls.message.length, 1);
  assert.equal(calls.message[0].message, 'Diagnostics copied');
  assert.deepEqual(calls.log, ['note diagnostics-copied']);
});

test('copyDiagnostics reports a file it could not write', async () => {
  const { calls, deps } = recorder();
  const result = await copyDiagnostics({
    info: FULL_INFO,
    redact,
    e2e: true,
    ...deps,
    writeFile: () => false,
  });
  assert.equal(result, 'failed');
  assert.deepEqual(calls.log, ['note diagnostics-not-written']);
  assert.equal(calls.clipboard.length, 0);
});

// When the masks could not be loaded, nothing unmasked is copied, and the
// reader (or the log) says why instead of the item doing nothing.
test('copyDiagnostics without a mask copies nothing and says so', async () => {
  for (const e2e of [false, true]) {
    const { calls, deps } = recorder();
    const result = await copyDiagnostics({
      info: { ...FULL_INFO, projectRoot: '/x?token=sk-test-1234567890' },
      redact: null,
      e2e,
      ...deps,
    });
    assert.equal(result, 'unavailable');
    assert.equal(calls.file.length, 0);
    assert.equal(calls.clipboard.length, 0);
    assert.deepEqual(calls.log, ['note diagnostics-unavailable']);
    // A box outside E2E mode only (D23), and it holds no part of the text.
    assert.equal(calls.message.length, e2e ? 0 : 1);
    if (!e2e) {
      assert.equal(calls.message[0].message, 'Diagnostics are not available');
      assert.equal(JSON.stringify(calls.message).includes('sk-test'), false);
    }
  }
});
