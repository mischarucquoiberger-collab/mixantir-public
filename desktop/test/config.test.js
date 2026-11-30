import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PORT,
  DEFAULT_RUNTIME,
  PROJECT_PACKAGE_NAME,
  parseUserConfig,
  resolveRuntime,
  resolveSettings,
  satisfiesNodeRange,
  serializeUserConfig,
} from '../src/core/config.js';

const RANGE = '>=24.14.0 <25 || >=26 <27';
const BUILD_NODE = {
  node: { path: '/opt/homebrew/bin/node', version: '26.9.0', engines: RANGE },
};

test('the constants match the web version', () => {
  assert.equal(DEFAULT_PORT, 4173);
  assert.equal(PROJECT_PACKAGE_NAME, 'gods-eye-view');
  assert.equal(DEFAULT_RUNTIME, 'system');
});

test('parseUserConfig keeps only known, valid fields', () => {
  const text =
    '{"projectRoot":"/Users/x/gods-eye-view","port":5000,"runtime":"builtin","nodePath":"/opt/homebrew/bin/node","extra":true}';
  assert.deepEqual(parseUserConfig(text), {
    config: {
      projectRoot: '/Users/x/gods-eye-view',
      port: 5000,
      runtime: 'builtin',
      nodePath: '/opt/homebrew/bin/node',
    },
    error: null,
  });
});

test('parseUserConfig drops what it cannot use', () => {
  const text =
    '{"projectRoot":"gods-eye-view","port":80,"runtime":"deno","nodePath":"node"}';
  assert.deepEqual(parseUserConfig(text), { config: {}, error: null });
});

test('parseUserConfig reports invalid JSON without throwing', () => {
  assert.deepEqual(parseUserConfig('{'), {
    config: {},
    error: 'config.json is not valid JSON',
  });
});

test('parseUserConfig refuses a file that is not an object, without throwing', () => {
  for (const text of ['[]', 'null', '42', '"x"']) {
    const result = parseUserConfig(text);
    assert.deepEqual(result.config, {});
    assert.equal(typeof result.error, 'string');
  }
});

test('serializeUserConfig writes pretty JSON with a final newline and round-trips', () => {
  const config = { projectRoot: '/Users/x/gods-eye-view', port: 4341 };
  const text = serializeUserConfig(config);
  assert.equal(text, `${JSON.stringify(config, null, 2)}\n`);
  assert.deepEqual(parseUserConfig(text), { config, error: null });
});

test('resolveSettings prefers env, then the user file, then the build', () => {
  const env = { GEV_DESKTOP_PROJECT_ROOT: '/e', GEV_DESKTOP_PORT: '4341' };
  const userConfig = { projectRoot: '/u', port: 5000 };
  const buildInfo = { projectRoot: '/b' };

  let s = resolveSettings({ env, userConfig, buildInfo });
  assert.equal(s.projectRoot, '/e');
  assert.equal(s.projectRootSource, 'env');
  assert.equal(s.port, 4341);
  assert.equal(s.portSource, 'env');

  s = resolveSettings({ userConfig, buildInfo });
  assert.equal(s.projectRoot, '/u');
  assert.equal(s.projectRootSource, 'user-config');
  assert.equal(s.port, 5000);
  assert.equal(s.portSource, 'user-config');

  s = resolveSettings({ buildInfo });
  assert.equal(s.projectRoot, '/b');
  assert.equal(s.projectRootSource, 'build');
  assert.equal(s.port, 4173);
  assert.equal(s.portSource, 'default');

  s = resolveSettings({ devFallbackRoot: '/d' });
  assert.equal(s.projectRoot, '/d');
  assert.equal(s.projectRootSource, 'dev');

  s = resolveSettings({});
  assert.equal(s.projectRoot, null);
  assert.equal(s.projectRootSource, 'none');
  assert.equal(resolveSettings().projectRootSource, 'none');
});

test('resolveSettings ignores a malformed port', () => {
  const s = resolveSettings({ env: { GEV_DESKTOP_PORT: 'abc' } });
  assert.equal(s.port, 4173);
  assert.equal(s.portSource, 'default');
  for (const bad of ['80', '65536', '4341.5', '', ' 4341x']) {
    assert.equal(
      resolveSettings({ env: { GEV_DESKTOP_PORT: bad } }).portSource,
      'default',
      bad,
    );
  }
});

test('resolveSettings picks the runtime and the Node to try', () => {
  let s = resolveSettings({ buildInfo: BUILD_NODE });
  assert.equal(s.runtime, 'system');
  assert.equal(s.runtimeSource, 'default');
  assert.equal(s.nodePath, '/opt/homebrew/bin/node');
  assert.equal(s.nodeRange, RANGE);

  s = resolveSettings({
    buildInfo: BUILD_NODE,
    userConfig: { runtime: 'builtin' },
  });
  assert.equal(s.runtime, 'builtin');
  assert.equal(s.runtimeSource, 'user-config');

  s = resolveSettings({
    buildInfo: BUILD_NODE,
    userConfig: { runtime: 'builtin' },
    env: { GEV_DESKTOP_RUNTIME: 'system' },
  });
  assert.equal(s.runtime, 'system');
  assert.equal(s.runtimeSource, 'env');

  s = resolveSettings({
    buildInfo: BUILD_NODE,
    userConfig: { nodePath: '/usr/local/bin/node' },
  });
  assert.equal(s.nodePath, '/usr/local/bin/node');

  s = resolveSettings({ buildInfo: { projectRoot: '/b' } });
  assert.equal(s.nodePath, null);
  assert.equal(s.nodeRange, null);
});

test('resolveSettings reads the test-only switches', () => {
  let s = resolveSettings({});
  assert.equal(s.viteCacheDir, null);
  assert.equal(s.downloadDir, null);
  assert.equal(s.e2e, false);

  s = resolveSettings({
    env: {
      GEV_DESKTOP_VITE_CACHE_DIR: '/tmp/cache',
      GEV_DESKTOP_DOWNLOAD_DIR: '/tmp/downloads',
      GEV_DESKTOP_E2E: '1',
      GEV_DESKTOP_RUNTIME: 'deno',
    },
  });
  assert.equal(s.viteCacheDir, '/tmp/cache');
  assert.equal(s.downloadDir, '/tmp/downloads');
  assert.equal(s.e2e, true);
  assert.equal(s.runtime, 'system');
  assert.equal(s.runtimeSource, 'default');

  assert.equal(resolveSettings({ env: { GEV_DESKTOP_E2E: 'yes' } }).e2e, false);
});

test('satisfiesNodeRange', () => {
  assert.equal(satisfiesNodeRange('26.9.0', RANGE), true);
  assert.equal(satisfiesNodeRange('v26.9.0', RANGE), true);
  assert.equal(satisfiesNodeRange('24.22.3', RANGE), true);
  assert.equal(satisfiesNodeRange('24.13.9', RANGE), false);
  assert.equal(satisfiesNodeRange('25.1.0', RANGE), false);
  assert.equal(satisfiesNodeRange('27.0.0', RANGE), false);
  assert.equal(satisfiesNodeRange('24.22.3', '^24'), false);
  assert.equal(satisfiesNodeRange('24.22.3', ''), false);
  assert.equal(satisfiesNodeRange('abc', RANGE), false);
  assert.equal(satisfiesNodeRange('24.22.3', null), false);
  assert.equal(satisfiesNodeRange('24.22.3', '24.22.3'), true);
  assert.equal(satisfiesNodeRange('24.22.3', '=24.22'), false);
  assert.equal(satisfiesNodeRange('24.0.0', '24'), true);
  assert.equal(satisfiesNodeRange('24.22.3', '>=24 <=24.22.3'), true);
  assert.equal(satisfiesNodeRange('24.22.3', '>24.22.3'), false);
  assert.equal(satisfiesNodeRange('24.22.3', '~24.22'), false);
  assert.equal(satisfiesNodeRange('24.22.3', '24.x'), false);
  assert.equal(satisfiesNodeRange('24.22.3', '24 - 26'), false);
});

function fakeExec(result) {
  const calls = [];
  const impl = async (file, args, options) => {
    calls.push({ file, args, options });
    if (result instanceof Error || result?.reject)
      throw result.reject ?? result;
    return result;
  };
  return { impl, calls };
}

test('resolveRuntime uses the recorded Node when it answers with a fitting version', async () => {
  const exec = fakeExec({ stdout: 'v26.9.0\n' });
  const result = await resolveRuntime(
    { runtime: 'system', nodePath: '/opt/homebrew/bin/node', nodeRange: RANGE },
    { execFileImpl: exec.impl },
  );
  assert.deepEqual(result, {
    kind: 'system',
    execPath: '/opt/homebrew/bin/node',
    version: '26.9.0',
  });
  assert.equal(exec.calls.length, 1);
  assert.equal(exec.calls[0].file, '/opt/homebrew/bin/node');
  assert.deepEqual(exec.calls[0].args, ['--version']);
  assert.equal(exec.calls[0].options.timeout, 3000);
});

test('resolveRuntime falls back to the built-in Node and says why', async () => {
  const base = {
    runtime: 'system',
    nodePath: '/opt/homebrew/bin/node',
    nodeRange: RANGE,
  };

  let exec = fakeExec({ stdout: 'v26.9.0\n' });
  assert.deepEqual(
    await resolveRuntime(
      { ...base, runtime: 'builtin' },
      { execFileImpl: exec.impl },
    ),
    { kind: 'builtin', version: null, reason: 'chosen' },
  );
  assert.equal(exec.calls.length, 0);

  exec = fakeExec({ stdout: 'v26.9.0\n' });
  assert.deepEqual(
    await resolveRuntime(
      { ...base, nodePath: null },
      { execFileImpl: exec.impl },
    ),
    { kind: 'builtin', version: null, reason: 'no-node-recorded' },
  );
  assert.equal(exec.calls.length, 0);

  exec = fakeExec({
    reject: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
  });
  assert.deepEqual(await resolveRuntime(base, { execFileImpl: exec.impl }), {
    kind: 'builtin',
    version: null,
    reason: 'node-not-runnable',
  });

  exec = fakeExec({ reject: { code: 'ENOENT' } });
  assert.equal(
    (await resolveRuntime(base, { execFileImpl: exec.impl })).reason,
    'node-not-runnable',
  );

  exec = fakeExec({ stdout: 'hello' });
  assert.equal(
    (await resolveRuntime(base, { execFileImpl: exec.impl })).reason,
    'node-not-runnable',
  );

  exec = fakeExec({ stdout: 'v27.1.0\n' });
  assert.deepEqual(await resolveRuntime(base, { execFileImpl: exec.impl }), {
    kind: 'builtin',
    version: null,
    reason: 'node-version-outside-range',
  });
});

test('resolveRuntime never throws', async () => {
  const throwing = () => {
    throw new Error('sync failure');
  };
  const result = await resolveRuntime(
    { runtime: 'system', nodePath: '/x/node', nodeRange: RANGE },
    { execFileImpl: throwing },
  );
  assert.equal(result.reason, 'node-not-runnable');
  assert.equal((await resolveRuntime()).reason, 'no-node-recorded');
  assert.equal((await resolveRuntime(null)).reason, 'no-node-recorded');
  assert.equal((await resolveRuntime({}, null)).reason, 'no-node-recorded');
});

test('resolveRuntime runs the real Node of this test', async () => {
  const result = await resolveRuntime({
    runtime: 'system',
    nodePath: process.execPath,
    nodeRange: `>=${process.versions.node.split('.')[0]}`,
  });
  assert.deepEqual(result, {
    kind: 'system',
    execPath: process.execPath,
    version: process.versions.node,
  });
});
