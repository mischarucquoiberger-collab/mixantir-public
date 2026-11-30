// src/ui/displayBindings.sound.test.mjs — who owns the screen for the motion
// sounds: the camera wall, the camera theater (SPEC 25.2) and the surfaces
// of the body classes keep them quiet; nothing else does.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { screenOwnedForSound } from './displayBindings.js';
import { useCameraWallStore } from './stores/cameraWall.js';
import { useCctvTheaterStore } from './stores/cctvTheater.js';
import { applicationPinia } from './vueRuntime.js';

test('the camera theater keeps the motion sounds quiet while it is open', () => {
  const theater = useCctvTheaterStore(applicationPinia());
  document.body.className = '';
  assert.equal(screenOwnedForSound(), false, 'nothing owns the screen');
  theater.setOpen(true);
  assert.equal(screenOwnedForSound(), true, 'the theater');
  theater.setOpen(false);
  assert.equal(screenOwnedForSound(), false, 'closed again');
});

test('the wall and the screen-owning surfaces still do', () => {
  const wall = useCameraWallStore(applicationPinia());
  wall.publish({ open: true, phase: 'loading', tiles: [] });
  assert.equal(screenOwnedForSound(), true, 'the wall');
  wall.publish(null);
  for (const name of ['cockpit-mode', 'stories-mode', 'jarvis-mode']) {
    document.body.className = name;
    assert.equal(screenOwnedForSound(), true, name);
  }
  document.body.className = '';
  assert.equal(screenOwnedForSound(), false);
});
