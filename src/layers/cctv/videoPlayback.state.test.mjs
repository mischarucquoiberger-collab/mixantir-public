// src/layers/cctv/videoPlayback.state.test.mjs
// C6: a live session reports its first moving picture, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCctvVideo } from './videoPlayback.js';

function video() {
  const v = new EventTarget();
  Object.assign(v, {
    src: '',
    pause() {},
    load() {},
    removeAttribute() {},
    play: () => Promise.resolve(),
  });
  return v;
}

/** Every session has a real 30 s start deadline: always dispose it. */
function attach(t, options) {
  const v = video();
  const session = attachCctvVideo(v, '/m', 'mp4', options);
  t.after(() => session.dispose());
  return { v, session };
}

test('the first moving picture is reported once', (t) => {
  const states = [];
  const { v } = attach(t, { onState: (state) => states.push(state) });
  v.dispatchEvent(new Event('playing'));
  v.dispatchEvent(new Event('playing'));
  assert.deepEqual(states, ['playing']);
});

test('nothing is reported after dispose', (t) => {
  const states = [];
  const { v, session } = attach(t, {
    onState: (state) => states.push(state),
  });
  session.dispose();
  v.dispatchEvent(new Event('playing'));
  assert.deepEqual(states, []);
});

test('a callback that throws does not end the session', (t) => {
  let failures = 0;
  const { v } = attach(t, {
    onState: () => {
      throw new Error('x');
    },
    onFailure: () => {
      failures += 1;
    },
  });
  assert.doesNotThrow(() => v.dispatchEvent(new Event('playing')));
  assert.equal(failures, 0);
});

test('a session without the option behaves as before', (t) => {
  const { v } = attach(t, {});
  assert.doesNotThrow(() => v.dispatchEvent(new Event('playing')));
});
