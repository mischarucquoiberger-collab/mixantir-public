// SPEC 18 point 1: the dark ending in the overlay. The light draws back
// (the side lights to the window's edges, every box of light and the grain
// out), the plate and the sharp lettering stay; the black veil does not
// come up. Without the lettering on the screen it falls back to the black.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStage } from './stage.js';
import { normalizeLook } from './look.js';

const look = normalizeLook(
  JSON.parse(
    readFileSync(new URL('./data/look.json', import.meta.url), 'utf8'),
  ),
);

function recorded() {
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
      cancelled: false,
      cancel() {
        this.cancelled = true;
        this.playState = 'idle';
      },
      play() {
        this.playState = 'running';
      },
      addEventListener() {},
      finished: Promise.resolve(),
    };
    made.push(animation);
    return animation;
  };
  return { made, stop: () => (Element.prototype.animate = real) };
}

function stage(extra = {}) {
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
    motion: true,
    ...extra,
  });
}

const lastOpacity = (animation) =>
  animation.keyframes[animation.keyframes.length - 1].opacity;

test('the black finale draws the light back and keeps the name', () => {
  const rec = recorded();
  try {
    const s = stage();
    rec.made.length = 0;
    s.finale({
      colour: 'black',
      times: { ...look.finale, veilInMs: 500 },
      reduced: false,
      p: 1,
      stretch: 1.2,
    });
    // Nothing touches the veil: no fade to black.
    assert.ok(!rec.made.some((a) => a.target === s.veil));
    const word = s.layers.find((entry) => entry.wordmark);
    const plate = s.layers.find((entry) => entry.layer.id === 'plate');
    // The lettering's box, the lettering and the plate are not faded out.
    for (const animation of rec.made) {
      if (lastOpacity(animation) !== 0) continue;
      assert.ok(!animation.target.contains(word.outer), 'the name stays');
      assert.ok(!animation.target.contains(plate.outer), 'the plate stays');
    }
    // Every light layer lies in something that goes out, over the stretched time.
    const outs = rec.made.filter((a) => lastOpacity(a) === 0);
    for (const entry of s.layers.filter((entry) => entry.light))
      assert.ok(
        outs.some((a) => a.target.contains(entry.outer)),
        `${entry.layer.id} goes out`,
      );
    for (const a of outs) assert.equal(a.options.duration, 600);
    // The side lights shrink back to their edges as they go out.
    assert.equal(s.sides.length, 2);
    for (const side of s.sides) {
      const anim = outs.find((a) => a.target === side.outer);
      assert.ok(anim, `${side.side} goes out`);
      assert.match(anim.keyframes[1].transform, /^scale\(0\.2, /);
    }
  } finally {
    rec.stop();
  }
});

test('the end of the overlay with the film still showing: the black comes up', () => {
  const rec = recorded();
  try {
    const video = document.createElement('video');
    const s = stage({ video });
    rec.made.length = 0;
    s.retire(400);
    const veil = rec.made.find((a) => a.target === s.veil);
    assert.ok(veil, 'the veil comes up');
    assert.equal(veil.options.duration, 400);
    assert.equal(lastOpacity(veil), 1);
  } finally {
    rec.stop();
  }
});

// Seen in the real app on 2026-11-29: after the dark ending the overlay's
// page kept its eight endless breathing animations running, its view
// already taken away, for as long as the song played on. The breathing must
// stop as in the white finale, and rest at 1: the plate and the name stay
// as they are (the page's cover draws them without breathing).
test('the black finale stops the breathing for good: the plate and the name rest', () => {
  const rec = recorded();
  try {
    const envelope = JSON.parse(
      readFileSync(new URL('./data/envelope.json', import.meta.url), 'utf8'),
    );
    const s = stage({ envelope });
    rec.made.length = 0;
    s.breathe(1000);
    const breaths = rec.made.filter(
      (a) =>
        a.options?.iterations === Infinity &&
        a.target.className === 'mx-breath',
    );
    assert.ok(breaths.length > 0, 'the light breathes before the finale');
    s.finale({
      colour: 'black',
      times: { ...look.finale, veilInMs: 500 },
      reduced: false,
      p: 1,
      stretch: 1,
    });
    for (const breath of breaths)
      assert.ok(breath.cancelled, 'a breathing animation still runs');
    // The song's clock goes on: the breathing does not start again.
    rec.made.length = 0;
    s.breathe(2000);
    s.breathe(3000, { force: true });
    assert.equal(
      rec.made.filter((a) => a.options?.iterations === Infinity).length,
      0,
      'the breathing started again after the finale',
    );
  } finally {
    rec.stop();
  }
});

// The same start, after the breathing had stopped: the drift of the gas and
// the heat (also endless) still ran. Their boxes are out after the retire,
// so the drift stops then (not before: it would snap while the light draws
// back).
test('the black finale stops the drift once the light it moves has gone out', async () => {
  const rec = recorded();
  try {
    const s = stage();
    s.showLogo(0);
    const drifts = rec.made.filter(
      (a) =>
        a.options?.iterations === Infinity && a.target.className === 'mx-drift',
    );
    assert.ok(drifts.length > 0, 'the gas drifts before the finale');
    s.finale({
      colour: 'black',
      times: { ...look.finale, veilInMs: 500 },
      reduced: false,
      p: 1,
      stretch: 1,
    });
    assert.ok(
      drifts.every((a) => !a.cancelled),
      'the drift stopped while the light was still drawing back',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const drift of drifts)
      assert.ok(drift.cancelled, 'a drift still runs after the retire');
  } finally {
    rec.stop();
  }
});
