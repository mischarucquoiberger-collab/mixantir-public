// The app's bubbling shortcuts (SPEC 27.4.6): a key another handler already
// took (`defaultPrevented`) runs no shortcut, so a surface that reads keys
// first (the Jarvis talk, a line's rows) keeps the key it took.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindApplicationShortcuts } from './applicationShortcuts.js';

function shortcuts() {
  const listeners = new Set();
  const documentRef = {
    addEventListener: (type, listener) => listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
  };
  const calls = [];
  const names = [
    'setStyle',
    'dismissSearch',
    'toggleHud',
    'toggleOrbit',
    'toggleCleanView',
    'toggleLayers',
    'cycleDetection',
    'toggleCctv',
  ];
  const actions = Object.fromEntries(
    names.map((name) => [name, (...args) => calls.push([name, ...args])]),
  );
  const controller = bindApplicationShortcuts({
    documentRef,
    searchInput: null,
    actions,
  });
  const press = (key, rest = {}) => {
    for (const listener of [...listeners])
      listener({ key, target: { matches: () => false }, ...rest });
  };
  return { calls, controller, press };
}

test('a key another handler took runs no shortcut', () => {
  const f = shortcuts();
  for (const key of ['1', '6', 'h', 'O', 'v', 'f', 'd', 'c', 'Escape'])
    f.press(key, { defaultPrevented: true });
  assert.deepEqual(f.calls, []);
  f.controller.destroy();
});

test('the same keys, not taken, still run their shortcuts', () => {
  const f = shortcuts();
  for (const key of ['1', 'h', 'Escape'])
    f.press(key, { defaultPrevented: false });
  assert.deepEqual(f.calls, [
    ['setStyle', 'normal'],
    ['toggleHud'],
    ['dismissSearch'],
  ]);
  f.controller.destroy();
});
