import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { JARVIS_CACHE_DIR, defaultJarvisDir } from './dir.js';
import * as jarvis from '../jarvis.js';

// The folder is worked out from the repository root, and this file sits one
// folder deeper than jarvis.js did, so the place is pinned here from the
// repository itself: a wrong number of steps up would move the owner's
// ledgers somewhere his own server never reads.
const REPOSITORY_JARVIS = fileURLToPath(
  new URL('../../../.gev-cache/jarvis', import.meta.url),
);

test('Jarvis keeps its files in <repository>/.gev-cache/jarvis', () => {
  assert.equal(JARVIS_CACHE_DIR, REPOSITORY_JARVIS);
  assert.equal(defaultJarvisDir({}), REPOSITORY_JARVIS);
  assert.equal(defaultJarvisDir({ MIXANTIR_NO_SPEND: '0' }), REPOSITORY_JARVIS);
});

test('under the unit tests guard nothing has a folder: null, in memory', () => {
  assert.equal(defaultJarvisDir({ MIXANTIR_NO_SPEND: '1' }), null);
  // The runner sets the guard for the whole process, so the default reading
  // of the process's own environment answers null as well.
  assert.equal(process.env.MIXANTIR_NO_SPEND, '1');
  assert.equal(defaultJarvisDir(), null);
});

test('jarvis.js exports the same folder and function again', () => {
  // Its importers keep using jarvis.js, so both names must be the very same
  // values the chat providers take from dir.js.
  assert.equal(jarvis.JARVIS_CACHE_DIR, JARVIS_CACHE_DIR);
  assert.equal(jarvis.defaultJarvisDir, defaultJarvisDir);
});
