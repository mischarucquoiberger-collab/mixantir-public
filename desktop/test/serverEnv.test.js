import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REMOVED_ENV,
  buildServerEnv,
  extraPathDirs,
} from '../src/core/serverEnv.js';

const home = '/Users/x';

test('the removed names are the launcher-owned ones', () => {
  assert.deepEqual(REMOVED_ENV, [
    'HOST',
    'PORT',
    'GEV_LAUNCHER',
    'GEV_KEY_SETUP_EXTERNAL_KEYS',
  ]);
  assert.equal(Object.isFrozen(REMOVED_ENV), true);
  assert.deepEqual(extraPathDirs(home), [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/Users/x/.local/bin',
  ]);
});

test('launcher-owned and launcher-private names are removed', () => {
  const result = buildServerEnv(
    {
      HOST: 'arm64-apple-darwin20.0.0',
      PORT: '9999',
      GEV_LAUNCHER: 'pinokio',
      GEV_KEY_SETUP_EXTERNAL_KEYS: 'OPENAI_API_KEY',
      GEV_DESKTOP_PORT: '4311',
      GEV_DESKTOP_E2E: '1',
      PATH: '/usr/bin:/bin',
    },
    { home },
  );
  for (const name of [
    'HOST',
    'PORT',
    'GEV_LAUNCHER',
    'GEV_KEY_SETUP_EXTERNAL_KEYS',
    'GEV_DESKTOP_PORT',
    'GEV_DESKTOP_E2E',
  ]) {
    assert.equal(Object.hasOwn(result, name), false, name);
  }
});

test('everything else passes through untouched', () => {
  const input = {
    OPENAI_API_KEY: 'sk-test',
    CCTV_PREFER_AUSTIN: '0',
    HOME: '/Users/x',
    GEV_OTHER: 'kept',
  };
  const result = buildServerEnv(input, { home });
  for (const [name, value] of Object.entries(input)) {
    assert.equal(result[name], value, name);
  }
  for (const name of Object.keys(result)) {
    assert.ok(Object.hasOwn(input, name) || name === 'PATH', name);
  }
});

test('PATH gains the usual tool folders once', () => {
  assert.equal(
    buildServerEnv({ PATH: '/usr/bin:/bin' }, { home }).PATH,
    '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/x/.local/bin',
  );
  assert.equal(
    buildServerEnv({ PATH: '/opt/homebrew/bin:/usr/bin' }, { home }).PATH,
    '/opt/homebrew/bin:/usr/bin:/usr/local/bin:/Users/x/.local/bin',
  );
  const full =
    '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/x/.local/bin';
  assert.equal(buildServerEnv({ PATH: full }, { home }).PATH, full);
});

test('a missing PATH gets the system default first', () => {
  assert.equal(
    buildServerEnv({}, { home }).PATH,
    '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Users/x/.local/bin',
  );
});

test('the input object is not modified', () => {
  const input = {
    HOST: 'h',
    GEV_DESKTOP_PORT: '1',
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'sk-test',
  };
  const copy = structuredClone(input);
  const result = buildServerEnv(input, { home });
  assert.deepEqual(input, copy);
  assert.notEqual(result, input);
});
