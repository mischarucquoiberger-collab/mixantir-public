// The one switch for Jarvis (SPEC 24.3, decision 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JARVIS_ENABLED,
  jarvisEnabled,
  setJarvisEnabledForTests,
} from './enabled.js';

test('the switch is on, and the test seam goes back to it', () => {
  assert.equal(JARVIS_ENABLED, true);
  assert.equal(jarvisEnabled(), true);
  setJarvisEnabledForTests(false);
  assert.equal(jarvisEnabled(), false);
  setJarvisEnabledForTests('no');
  assert.equal(jarvisEnabled(), true, 'anything but a boolean goes back');
  setJarvisEnabledForTests(false);
  setJarvisEnabledForTests(null);
  assert.equal(jarvisEnabled(), true);
});
