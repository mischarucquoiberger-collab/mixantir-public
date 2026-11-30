// The dark ending's name going home (SPEC 18): the numbers, the glide's
// arithmetic from the lettering's box to the header title's ink, and the
// cases where it gives way to an even fade.
import './../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import lookTable from './data/look.json' with { type: 'json' };
import { frameMapping } from './look.js';
import {
  DEFAULT_HOME,
  arriveOf,
  drawName,
  glideKeyframes,
  homeBlocked,
  homeTimes,
  landKeyframes,
  nameBox,
  nameHome,
  plateBox,
  titleInk,
} from './hosts/nameHome.js';

const close = (actual, expected, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} vs ${expected}`);

test('finale.home: the table numbers, defaults for missing or bad ones', () => {
  assert.deepEqual(lookTable.finale.home, {
    retireMs: 500,
    holdMs: 200,
    dissolveMs: 600,
    glideMs: 800,
    landMs: 200,
    glowMs: 400,
  });
  const times = homeTimes();
  assert.equal(times.glideMs, 800);
  assert.equal(times.limitMs, 1500);
  assert.deepEqual(
    homeTimes({ glideMs: -5, dissolveMs: Number.NaN, holdMs: '9' }),
    { ...DEFAULT_HOME },
  );
  // The land never starts before the glide does.
  assert.equal(homeTimes({ glideMs: 100, landMs: 300 }).landMs, 100);
});

test('the overlay draws its light back over exactly the time it is covered at', () => {
  // stage.js runs the draw-back over finale.veilInMs, after which the
  // overlay says it is covered; the table's retireMs says the same.
  assert.equal(lookTable.finale.home.retireMs, lookTable.finale.veilInMs);
});

test('the lettering box follows the frame cover rule, wide and narrow', () => {
  const { x, y, w, h } = lookTable.wordmark;
  // A window of the frame's own shape: frame px are window px times 1.5.
  const wide = nameBox(1914, 1080);
  close(wide.x, x * 1.5);
  close(wide.y, y * 1.5);
  close(wide.w, w * 1.5);
  close(wide.h, h * 1.5);
  // A narrow window: the same mapping the overlay's frame has.
  for (const [W, H] of [
    [600, 900],
    [1440, 900],
    [1200, 1200],
  ]) {
    const map = frameMapping(W, H, lookTable.frame);
    const box = nameBox(W, H);
    close(box.x, map.x + x * map.scale);
    close(box.y, map.y + y * map.scale);
    close(box.w, w * map.scale);
    const plate = plateBox(W, H);
    close(plate.w, lookTable.frame.w * map.scale);
    close(plate.x, map.x);
  }
});

test("the title's ink: measured capitals, else a share of the font size", () => {
  const rect = { left: 36, top: 40, width: 196, height: 31 };
  const measured = titleInk(rect, {
    fontSize: 26,
    letterSpacing: 8,
    metrics: { fontAscent: 24, ascent: 18.5, descent: 0 },
  });
  assert.deepEqual(measured, { x: 36, y: 45.5, w: 188, h: 18.5 });
  const guessed = titleInk(rect, { fontSize: 26, letterSpacing: 8 });
  close(guessed.h, 26 * 0.72);
  close(guessed.y + guessed.h / 2, rect.top + rect.height / 2);
  assert.equal(guessed.w, 188);
  // Half-measured metrics are not trusted.
  assert.deepEqual(
    titleInk(rect, { fontSize: 26, metrics: { fontAscent: 24 } }),
    titleInk(rect, { fontSize: 26 }),
  );
});

test('the glide moves the lettering box onto the ink box, arriving early', () => {
  const from = { x: 500, y: 400, w: 800, h: 80 };
  const to = { x: 36, y: 45.5, w: 188, h: 18.5 };
  const frames = glideKeyframes(
    from,
    to,
    arriveOf({ glideMs: 800, landMs: 200 }),
  );
  assert.deepEqual(
    frames.map((frame) => frame.offset),
    [0, 0.875, 1],
  );
  assert.equal(frames[0].transform, 'translate(0px, 0px) scale(1, 1)');
  assert.equal(frames[0].easing, 'cubic-bezier(0.65, 0, 0.35, 1)');
  assert.equal(frames[1].transform, frames[2].transform);
  const [, dx, dy, sx, sy] =
    /translate\((.+)px, (.+)px\) scale\((.+), (.+)\)/.exec(frames[1].transform);
  // About the top left corner: x' = x + dx + (X - x) * sx.
  close(from.x + Number(dx), to.x, 1e-3);
  close(from.y + Number(dy), to.y, 1e-3);
  close(from.w * Number(sx), to.w, 1e-3);
  close(from.h * Number(sy), to.h, 1e-3);
  // Without a land it arrives at the end.
  assert.equal(glideKeyframes(from, to).length, 2);
  assert.equal(arriveOf({ glideMs: 0, landMs: 0 }), 1);
});

test('the gliding lettering stays whole until the last landMs, then fades', () => {
  assert.deepEqual(landKeyframes({ glideMs: 800, landMs: 200 }), [
    { opacity: 1, offset: 0 },
    { opacity: 1, offset: 0.75 },
    { opacity: 0, offset: 1 },
  ]);
  assert.equal(landKeyframes({ glideMs: 0, landMs: 0 })[1].offset, 0);
});

test('when the name cannot go home it says why (the page fades evenly)', () => {
  const view = { w: 1440, h: 900 };
  const title = {
    left: 36,
    top: 32,
    right: 232,
    bottom: 63,
    width: 196,
    height: 31,
  };
  const ok = { reduced: false, title, view, drawn: true, animates: true };
  assert.equal(homeBlocked(ok), null);
  assert.equal(homeBlocked({ ...ok, reduced: true }), 'reduced-motion');
  assert.equal(homeBlocked({ ...ok, drawn: false }), 'no-lettering');
  assert.equal(homeBlocked({ ...ok, animates: false }), 'no-animations');
  assert.equal(homeBlocked({ ...ok, title: null }), 'no-title');
  assert.equal(
    homeBlocked({ ...ok, title: { ...title, width: 0, right: 36 } }),
    'no-title',
  );
  assert.equal(
    homeBlocked({
      ...ok,
      title: { ...title, left: 1500, right: 1700 },
    }),
    'title-unseen',
  );
});

test('the black cover gets the lettering; without a title the glide gives way', async () => {
  const root = document.createElement('div');
  root.style.background = '#000000';
  document.documentElement.appendChild(root);
  await drawName(root, window);
  const black = root.querySelector('[data-mx-cover="black"]');
  const name = root.querySelector('[data-mx-cover="name"]');
  assert.ok(black && name, 'the black and the lettering are on the cover');
  assert.equal(root.style.background, 'transparent');
  assert.equal(
    name.querySelectorAll('path').length,
    lookTable.wordmark.paths.length,
  );
  const box = nameBox(window.innerWidth, window.innerHeight);
  close(parseFloat(name.style.left), box.x, 1e-3);
  close(parseFloat(name.style.width), box.w, 1e-3);
  // No title in the page: nothing glides, the caller fades evenly.
  assert.equal(nameHome(root, window), 0);
  // A cover that went meanwhile is left alone.
  const other = document.createElement('div');
  await drawName(other, window, () => false);
  assert.equal(other.children.length, 0);
  root.remove();
});

test('the title is hidden on the way and always shown again', async () => {
  const root = document.createElement('div');
  document.documentElement.appendChild(root);
  await drawName(root, window);
  const title = document.createElement('span');
  title.id = 'title-wordmark';
  title.textContent = 'TITLE';
  document.body.appendChild(title);
  title.getBoundingClientRect = () => ({
    left: 36,
    top: 32,
    right: 232,
    bottom: 63,
    width: 196,
    height: 31,
  });
  const runs = [];
  const fake = (element) => (keyframes, options) => {
    runs.push({ element, keyframes, options });
    return { finished: new Promise(() => {}), cancel() {} };
  };
  const name = root.querySelector('[data-mx-cover="name"]');
  name.animate = fake(name);
  root.querySelector('[data-mx-cover="black"]').animate = fake('black');
  title.animate = fake(title);
  const realTimeout = window.setTimeout;
  const timers = [];
  window.setTimeout = (callback, ms) => timers.push([callback, ms]);
  let ms;
  try {
    ms = nameHome(root, window, { coveredAt: window.performance.now() });
  } finally {
    window.setTimeout = realTimeout;
  }
  // The hold, then the longer of the dissolve and the glide.
  assert.ok(ms > 800 && ms <= 1000, String(ms));
  assert.equal(title.style.opacity, '0');
  const glide = runs.find(
    (run) => run.element === name && run.keyframes[1].transform,
  );
  assert.equal(glide.options.duration, 800);
  assert.equal(glide.keyframes[0].easing, 'cubic-bezier(0.65, 0, 0.35, 1)');
  // The limit puts the title back even when no animation ever finishes.
  const [limit] = timers;
  assert.ok(limit[1] >= 1500);
  limit[0]();
  assert.equal(title.style.opacity, '');
  title.remove();
  root.remove();
});
