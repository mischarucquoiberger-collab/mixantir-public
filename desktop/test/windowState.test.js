import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SIZE,
  MIN_SIZE,
  captureWindowState,
  parseWindowState,
  resolveWindowBounds,
  serializeWindowState,
} from '../src/core/windowState.js';

const LAPTOP = [{ workArea: { x: 0, y: 25, width: 1728, height: 1055 } }];
const flags = { maximized: false, fullScreen: false };

test('the sizes are the spec numbers, frozen', () => {
  assert.deepEqual({ ...DEFAULT_SIZE }, { width: 1440, height: 900 });
  assert.deepEqual({ ...MIN_SIZE }, { width: 480, height: 360 });
  assert.ok(Object.isFrozen(DEFAULT_SIZE));
  assert.ok(Object.isFrozen(MIN_SIZE));
});

test('resolveWindowBounds restores a visible window', () => {
  const saved = { x: 120, y: 140, width: 1111, height: 777, ...flags };
  assert.deepEqual(resolveWindowBounds(saved, LAPTOP), saved);
});

test('resolveWindowBounds passes the flags through with a usable state', () => {
  const saved = {
    x: 120,
    y: 140,
    width: 1111,
    height: 777,
    maximized: true,
    fullScreen: true,
  };
  assert.deepEqual(resolveWindowBounds(saved, LAPTOP), saved);
});

test('resolveWindowBounds drops a window that is off every screen', () => {
  const result = resolveWindowBounds(
    {
      x: 5000,
      y: 140,
      width: 1111,
      height: 777,
      maximized: true,
      fullScreen: true,
    },
    LAPTOP,
  );
  assert.deepEqual(result, {
    width: 1440,
    height: 900,
    maximized: false,
    fullScreen: false,
  });
  assert.equal('x' in result, false);
  assert.equal('y' in result, false);
});

test('resolveWindowBounds needs an overlap of 100 x 100', () => {
  // 99 px visible at the right edge: not enough to grab the window.
  const sliver = { x: 1629, y: 140, width: 800, height: 600, ...flags };
  assert.equal('x' in resolveWindowBounds(sliver, LAPTOP), false);
  // 100 px visible: kept.
  const edge = { x: 1628, y: 140, width: 800, height: 600, ...flags };
  assert.equal(resolveWindowBounds(edge, LAPTOP).width, 800);
});

test('resolveWindowBounds fits a window larger than the screen', () => {
  const result = resolveWindowBounds(
    { x: 0, y: 25, width: 3000, height: 2000, ...flags },
    LAPTOP,
  );
  assert.equal(result.width, 1728);
  assert.equal(result.height, 1055);
  assert.equal(result.x, 0);
  assert.equal(result.y, 25);
});

test('resolveWindowBounds limits the default to a small screen', () => {
  const small = [{ workArea: { x: 0, y: 0, width: 1280, height: 720 } }];
  assert.deepEqual(resolveWindowBounds(null, small), {
    width: 1280,
    height: 720,
    maximized: false,
    fullScreen: false,
  });
  assert.deepEqual(resolveWindowBounds(null, LAPTOP), {
    width: 1440,
    height: 900,
    maximized: false,
    fullScreen: false,
  });
});

test('resolveWindowBounds enforces the minimum', () => {
  const result = resolveWindowBounds(
    { x: 120, y: 140, width: 200, height: 100, ...flags },
    LAPTOP,
  );
  assert.equal(result.width, 480);
  assert.equal(result.height, 360);
});

test('resolveWindowBounds uses a second display', () => {
  const two = [
    LAPTOP[0],
    { workArea: { x: -2560, y: -200, width: 2560, height: 1415 } },
  ];
  const saved = { x: -2000, y: 0, width: 1600, height: 1000, ...flags };
  assert.deepEqual(resolveWindowBounds(saved, two), saved);
});

test('resolveWindowBounds survives no displays and junk', () => {
  assert.deepEqual(resolveWindowBounds(null, []), {
    width: 1440,
    height: 900,
    maximized: false,
    fullScreen: false,
  });
  assert.deepEqual(resolveWindowBounds({ x: 'a' }, undefined), {
    width: 1440,
    height: 900,
    maximized: false,
    fullScreen: false,
  });
});

test('parseWindowState rejects junk', () => {
  assert.equal(parseWindowState('{'), null);
  assert.equal(parseWindowState('{"width":"x"}'), null);
  assert.equal(parseWindowState(''), null);
  assert.equal(parseWindowState('null'), null);
  assert.equal(parseWindowState('[]'), null);
  assert.equal(parseWindowState(undefined), null);
  assert.equal(
    parseWindowState(
      '{"x":1,"y":2,"width":0,"height":10,"maximized":false,"fullScreen":false}',
    ),
    null,
  );
});

test('a serialized state round-trips', () => {
  const state = {
    x: -300,
    y: 140,
    width: 1111,
    height: 777,
    maximized: true,
    fullScreen: false,
  };
  const text = serializeWindowState(state, Date.UTC(2026, 10, 20));
  assert.equal(typeof text, 'string');
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(parseWindowState(text), state);
});

test('captureWindowState saves the normal size, not the full-screen size', () => {
  const input = {
    normalBounds: { x: 120, y: 140, width: 1111, height: 777 },
    maximized: false,
    fullScreen: true,
    htmlFullScreen: false,
  };
  assert.deepEqual(captureWindowState(input), {
    x: 120,
    y: 140,
    width: 1111,
    height: 777,
    maximized: false,
    fullScreen: true,
  });
  assert.equal(captureWindowState({ ...input, htmlFullScreen: true }), null);
  assert.equal(captureWindowState({ ...input, normalBounds: null }), null);
});
