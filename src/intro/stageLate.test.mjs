// SPEC 13.1 point 2: a light whose first animation never reached the screen
// (a busy main thread on a cold start kept it waiting for a frame) must not
// come up at the clock's value in one frame when the next stretch of
// progress arrives: it starts from nothing and catches up. The stage runs
// in happy-dom with animations that stay pending until a test says they
// were drawn.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStage } from './stage.js';
import { layerAt, normalizeLook } from './look.js';
import { CATCH_UP_MS } from './progress.js';

const look = normalizeLook(
  JSON.parse(
    readFileSync(new URL('./data/look.json', import.meta.url), 'utf8'),
  ),
);
// The light layers whose opacity follows progress.
const EMBER = look.layers.find((layer) => layer.id === 'ember');

function pendingAnimations() {
  const made = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const animation = {
      target: this,
      keyframes,
      options,
      startTime: null,
      currentTime: 0,
      playState: 'running',
      effect: {
        getTiming: () => ({ delay: options?.delay ?? 0 }),
        setKeyframes: (next) => (animation.keyframes = next),
        updateTiming: () => {},
      },
      cancel() {
        this.playState = 'idle';
      },
      addEventListener() {},
      finished: Promise.resolve(),
    };
    made.push(animation);
    return animation;
  };
  return { made, stop: () => (Element.prototype.animate = real) };
}

function stage() {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.appendChild(root);
  return createStage({
    document,
    root,
    look,
    url: (name) => `data:,${name}`,
    wordmarkUrl: 'data:,wordmark.svg',
    lights: true,
    motion: false,
  });
}

/** The ember's progress animations, newest last. */
const emberOf = (made) =>
  made.filter(
    (a) =>
      a.target.closest?.('[data-mx-layer="ember"]') &&
      a.options?.fill === 'both' &&
      a.playState === 'running',
  );

test('a late light starts from nothing: a stretch from 0.4 over a light never drawn begins at progress 0', () => {
  const rec = pendingAnimations();
  try {
    const s = stage();
    // The light begins (from 0), then a stage arrives before any frame.
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    s.progress(
      [
        { offset: 0, p: 0.4 },
        { offset: 1, p: 0.6 },
      ],
      1000,
      0,
    );
    const last = emberOf(rec.made).at(-1);
    assert.ok(last, 'the ember moves with progress');
    const first = Number(last.keyframes[0].opacity);
    assert.ok(
      Math.abs(first - layerAt(EMBER, 0).opacity) < 1e-6,
      `starts at the light's zero (${first}), not at progress 0.4`,
    );
    assert.ok(last.options.duration >= CATCH_UP_MS);
    const end = Number(last.keyframes.at(-1).opacity);
    assert.ok(Math.abs(end - layerAt(EMBER, 0.6).opacity) < 1e-6);
    s.destroy();
  } finally {
    rec.stop();
  }
});

test('a light that is on screen takes the new stretch as it is (no catch-up)', () => {
  const rec = pendingAnimations();
  try {
    const s = stage();
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    // Drawn: a start time, and past its delay.
    for (const a of rec.made) {
      a.startTime = 0;
      a.currentTime = 500;
    }
    s.progress(
      [
        { offset: 0, p: 0.4 },
        { offset: 1, p: 0.6 },
      ],
      1000,
      0,
    );
    const last = emberOf(rec.made).at(-1);
    const first = Number(last.keyframes[0].opacity);
    assert.ok(
      Math.abs(first - layerAt(EMBER, 0.4).opacity) < 1e-6,
      `from where the clock is (${first})`,
    );
    s.destroy();
  } finally {
    rec.stop();
  }
});

test('the side lights: one at each window edge, above the plate and under the lettering, at nothing at progress 0, full at 1', () => {
  const rec = pendingAnimations();
  try {
    const s = stage();
    const sides = [...document.querySelectorAll('.mx-side')];
    assert.deepEqual(
      sides.map((el) => el.dataset.mxSide),
      ['left', 'right'],
    );
    assert.equal(s.sides.length, 2);
    for (const el of sides) {
      assert.equal(Number(el.style.opacity), 0, 'nothing at progress 0');
      // In the root, against the window's edges, not in the frame.
      assert.equal(el.parentNode === s.frame.parentNode, true);
      assert.equal(Boolean(el.closest('.mx-frame')), false);
      assert.ok(el.style.width.endsWith('%'));
      // After the frame (the plate), before the lettering's box.
      const over = document.querySelector('.mx-over');
      assert.ok(
        s.frame.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      assert.ok(
        el.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 1 },
      ],
      2000,
      0,
    );
    const left = rec.made.filter((a) => a.target === sides[0]).at(-1);
    assert.equal(Number(left.keyframes[0].opacity), 0);
    assert.equal(left.keyframes[0].transform, 'scale(0.45, 1)');
    assert.equal(Number(left.keyframes.at(-1).opacity), 1);
    assert.equal(left.keyframes.at(-1).transform, 'scale(1, 1)');
    s.destroy();
  } finally {
    rec.stop();
  }
});
