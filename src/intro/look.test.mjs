import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_FINALE,
  FRAME,
  VEIL_BLENDS,
  boxPercent,
  breathKeyframes,
  frameMapping,
  curveAt,
  finaleTarget,
  isLight,
  layerAt,
  maskOf,
  normalizeLook,
  normalizeSides,
  originOf,
  lookTimes,
  progressKeyframes,
  sideBackground,
  transformOf,
  veilGeometry,
  veilInBox,
  veilInKeyframes,
  veilInSteps,
  veilOutKeyframes,
  veilOutMask,
  veilRimBackground,
  wordmarkPaths,
} from './look.js';

const read = (name) =>
  JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));

test('curves are piecewise linear and flat outside their ends', () => {
  const curve = [
    [0.2, 0.1],
    [0.6, 0.5],
    [1, 0.9],
  ];
  assert.equal(curveAt(curve, 0), 0.1);
  assert.equal(curveAt(curve, 0.4), 0.30000000000000004);
  assert.equal(curveAt(curve, 0.6), 0.5);
  assert.equal(curveAt(curve, 2), 0.9);
  assert.equal(curveAt([], 0.5), 1);
});

test('an empty or broken table gets every default', () => {
  for (const raw of [undefined, null, 'x', {}, { layers: 'x', frame: 5 }]) {
    const look = normalizeLook(raw);
    assert.deepEqual(look.frame, FRAME);
    assert.deepEqual(look.layers, []);
    assert.equal(look.audio.gain, 0.6);
    assert.equal(look.video.src, 'media/intro.mp4');
    assert.equal(look.finale.veilOutMs, DEFAULT_FINALE.veilOutMs);
    assert.ok(look.takeoverAt < look.video.fadeStartsAt);
  }
});

test("the takeover's cross-fade always ends before the video's own fade", () => {
  const look = normalizeLook({ takeoverAt: 30, video: { fadeStartsAt: 24.2 } });
  assert.ok(
    look.takeoverAt + 0.15 <= 24.2 - 0.05 + 1e-9,
    String(look.takeoverAt),
  );
  const table = normalizeLook(read('look.json'));
  assert.ok(table.takeoverAt + 0.15 < table.video.fadeStartsAt);
});

test("the lettering is drawn from the table's path data; anything else is dropped", () => {
  const svg = readFileSync(
    new URL('../../public/brand/wordmark.svg', import.meta.url),
    'utf8',
  );
  const viewBox = /viewBox="([^"]+)"/.exec(svg)[1];
  const paths = [...svg.matchAll(/<path\b([^>]*)>/g)].map(([, attrs]) => ({
    letter: /data-letter="([^"]+)"/.exec(attrs)?.[1] ?? '',
    rule: /fill-rule="([^"]+)"/.exec(attrs)?.[1] ?? 'nonzero',
    d: /\bd="([^"]+)"/.exec(attrs)[1],
  }));
  const look = normalizeLook({ wordmark: { viewBox, paths } });
  assert.equal(look.wordmark.viewBox, viewBox);
  assert.equal(look.wordmark.paths.length, paths.length);
  assert.ok(paths.length >= 8, 'eight letters');
  assert.deepEqual(
    wordmarkPaths({ viewBox: '0 0 10 10', paths: [{ d: 'M0 0<script>' }] }),
    { viewBox: null, paths: null },
    'no markup ever',
  );
  assert.deepEqual(
    wordmarkPaths({ viewBox: 'javascript:1', paths: [{ d: 'M0 0L1 1Z' }] }),
    { viewBox: null, paths: null },
  );
  const one = wordmarkPaths({
    viewBox: '0 0 10 10',
    paths: [{ d: 'M0 0L1 1Z', rule: 'weird', letter: 'M' }],
  });
  assert.deepEqual(one.paths, [
    { letter: 'M', rule: 'nonzero', d: 'M0 0L1 1Z' },
  ]);
  assert.deepEqual(normalizeLook({}).wordmark.paths, null);
});

test("the sequence's times come from the table", () => {
  const look = normalizeLook(read('look.json'));
  const times = lookTimes(look);
  assert.equal(times.letteringMs, 700);
  assert.equal(times.bloomMs, look.finale.bloomMs);
  assert.equal(times.veilOutMs, look.finale.veilOutMs);
  assert.equal(look.finale.envelope, 'freeze');
});

test('layers keep what the table says and fill the rest', () => {
  const look = normalizeLook({
    layers: [
      { id: 'a', src: 'a.webp', box: [1, 2, 3, 4], blend: 'plus-lighter' },
      { id: 'b', blend: 'evil', opacity: [[0.5, 2], [0, -1], 'x'] },
      null,
      { src: 'c.png', tile: [256, 256], mask: { shape: 'ellipse', rx: 10 } },
    ],
  });
  assert.equal(look.layers.length, 3);
  const [a, b, c] = look.layers;
  assert.deepEqual(a.box, [1, 2, 3, 4]);
  assert.equal(a.blend, 'plus-lighter');
  assert.equal(b.blend, 'normal');
  assert.deepEqual(b.opacity, [
    [0, 0],
    [0.5, 1],
  ]);
  assert.equal(c.id, 'layer-4');
  assert.deepEqual(c.tile, [256, 256]);
  assert.equal(c.mask, null, 'a mask needs a box');
});

test("the artwork lane's table: at p = 0 only the plate (and the lettering) give light", () => {
  const look = normalizeLook(read('look.json'));
  assert.ok(look.layers.length > 0);
  for (const layer of look.layers) {
    const at0 = layerAt(layer, 0);
    if (!isLight(layer))
      assert.ok(['plate', 'wordmark'].includes(layer.id), layer.id);
    else assert.equal(at0.opacity, 0, layer.id);
  }
  const ids = look.layers.map((layer) => layer.id);
  assert.ok(ids.includes('plate'));
  assert.ok(look.takeoverAt > 21 && look.takeoverAt < 24.17);
});

test('the streak grows in length only: its own vertical curve replaces the scale', () => {
  const layer = normalizeLook({
    layers: [
      {
        id: 'streak',
        scale: [
          [0, 0.2],
          [1, 1],
        ],
        scaleY: [
          [0, 1],
          [1, 1.5],
        ],
      },
    ],
  }).layers[0];
  const half = layerAt(layer, 0.5);
  assert.equal(half.opacity, 1);
  assert.ok(Math.abs(half.sx - 0.6) < 1e-12 && half.sy === 1.25);
  assert.equal(transformOf(layerAt(layer, 0.5)), 'scale(0.6, 1.25)');
  const swell = finaleTarget(
    layer,
    { swell: { streak: 1.25 }, bloomScale: 1.03 },
    { sx: 1, sy: 1.5 },
  );
  assert.deepEqual(swell, { opacity: 1, sx: 1.25, sy: 1.5 });
});

test('the bloom swells by bloomScale; layers the finale does not name stay', () => {
  const [bloom, grain] = normalizeLook({
    layers: [{ id: 'bloom' }, { id: 'grain' }],
  }).layers;
  const finale = { swell: {}, bloomScale: 1.1 };
  assert.deepEqual(finaleTarget(bloom, finale, { sx: 1, sy: 1 }), {
    opacity: 1,
    sx: 1.1,
    sy: 1.1,
  });
  assert.equal(finaleTarget(grain, finale, { sx: 1, sy: 1 }), null);
});

test('boxes become percentages of the frame; masks are relative to their box', () => {
  assert.deepEqual(boxPercent([383.908, 336.024, 511.287, 49.995]), {
    left: 30.0868,
    top: 46.67,
    width: 40.0695,
    height: 6.9438,
  });
  const [gas] = normalizeLook({
    layers: [
      {
        id: 'gas',
        box: [0, 0, 1680, 472],
        mask: { shape: 'ellipse', rx: 760, ry: 236, feather: 0.55 },
      },
    ],
  }).layers;
  assert.equal(
    maskOf(gas),
    'radial-gradient(45.238% 50% at 50% 50%, #000 45%, transparent 100%)',
  );
});

test('progress keyframes follow the layer curve at each sample', () => {
  const [layer] = normalizeLook({
    layers: [
      {
        id: 'x',
        opacity: [
          [0, 0],
          [0.5, 0.2],
          [1, 1],
        ],
      },
    ],
  }).layers;
  const frames = progressKeyframes(layer, [
    { offset: 0, p: 0 },
    { offset: 0.5, p: 0.5 },
    { offset: 1, p: 0.75 },
  ]);
  assert.deepEqual(
    frames.map((f) => [f.offset, f.opacity]),
    [
      [0, 0],
      [0.5, 0.2],
      [1, 0.6],
    ],
  );
  assert.equal(frames[0].transform, 'scale(1, 1)');
  const single = progressKeyframes(layer, [{ offset: 0, p: 1 }]);
  assert.deepEqual(
    single.map((f) => f.offset),
    [0, 1],
  );
});

test('breathing: opacity between 1 - pulse and 1, as long as the song', () => {
  const values = Array.from({ length: 300 }, (_, i) =>
    i % 15 === 0 ? 255 : 0,
  );
  const breath = breathKeyframes({ fps: 30, values }, 0.2, { maxFrames: 100 });
  assert.equal(breath.duration, 10000);
  assert.equal(breath.keyframes.length, 100);
  const opacities = breath.keyframes.map((k) => k.opacity);
  assert.equal(Math.min(...opacities), 0.8);
  assert.equal(Math.max(...opacities), 1);
  assert.equal(
    opacities.filter((o) => o === 1).length,
    20,
    'each beat survives the downsampling',
  );
  assert.equal(breathKeyframes({ fps: 30, values }, 0), null);
  assert.equal(breathKeyframes({}, 0.2), null);
});

test('the table as the artwork lane writes it now: origins, mask stops, finale layers, shaped veils', () => {
  const look = normalizeLook({
    finale: {
      rampMs: 900,
      layers: {
        flare: { opacity: 1, scale: 2.4 },
        bloom: { opacity: 0.3, scale: 1 },
        'streak-l': { scaleMul: 1.35 },
        junk: 'x',
      },
      veilIn: {
        shape: 'ellipse',
        centre: [639.55, 361.02],
        aspect: 1.8,
        softness: 0.5,
        rim: [
          [0, '#ffffff', 1],
          [1, '#d93d12', 0],
          [0.5, 'red', 1],
        ],
      },
      veilOut: { shape: 'circle', centre: [639.55, 361.02], softness: 0.6 },
    },
    layers: [
      {
        id: 'streak-l',
        box: [-528, 329.02, 900, 64],
        origin: [372, 361.02],
        scale: [
          [0, 0.05],
          [1, 0.72],
        ],
        scaleY: [
          [0, 1],
          [1, 1.15],
        ],
      },
      {
        id: 'gas',
        box: [0, 0, 1680, 472.5],
        mask: {
          shape: 'ellipse',
          rx: 690,
          ry: 300,
          stops: [
            [0, 1],
            [0.3, 1],
            [1, 0],
          ],
        },
      },
      {
        id: 'flare',
        opacity: [
          [0, 0],
          [1, 0],
        ],
      },
      { id: 'grain' },
    ],
  });
  assert.equal(look.finale.bloomMs, 900, 'rampMs is the swell time');
  assert.deepEqual(Object.keys(look.finale.layers), [
    'flare',
    'bloom',
    'streak-l',
  ]);
  const [streak, gas, flare, grain] = look.layers;
  assert.equal(
    originOf(streak),
    '100% 50%',
    'the wing grows from the end of the name',
  );
  assert.equal(originOf(gas), null);
  assert.equal(
    maskOf(gas),
    'radial-gradient(41.071% 63.492% at 50% 50%, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) 30%, rgba(0, 0, 0, 0) 100%)',
  );
  const wing = finaleTarget(streak, look.finale, {
    opacity: 1,
    sx: 0.72,
    sy: 1.15,
  });
  assert.ok(Math.abs(wing.sx - 0.972) < 1e-9 && wing.sy === 1.15, 'x only');
  assert.deepEqual(
    finaleTarget(flare, look.finale, { opacity: 0, sx: 1, sy: 1 }),
    {
      opacity: 1,
      sx: 2.4,
      sy: 2.4,
    },
  );
  assert.equal(
    finaleTarget(grain, look.finale, { opacity: 0.14, sx: 1, sy: 1 }),
    null,
    'a layer the finale does not name keeps its values',
  );
  assert.equal(
    look.finale.veilIn.rim.length,
    2,
    'a colour that is not #rrggbb is dropped',
  );
  assert.equal(look.finale.veilOut.aspect, 1);
});

test('shaped veils: the light covers the window when it has grown, the hole opens from the centre', () => {
  const veilIn = normalizeLook({
    finale: {
      veilIn: {
        shape: 'ellipse',
        centre: [638, 360],
        aspect: 2,
        softness: 0.5,
        rim: [
          [0, '#ffffff', 1],
          [0.5, '#e88a34', 0.6],
          [1, '#d93d12', 0],
        ],
      },
    },
  }).finale.veilIn;
  // A 1440x900 window: the frame is 1595 wide at x -77.5, scale 1.25.
  const g = veilGeometry(
    veilIn,
    { x: -77.5, y: 0, scale: 1.25 },
    { w: 1440, h: 900 },
  );
  assert.deepEqual([g.cx, g.cy], [720, 450]);
  assert.equal(g.far, Math.round(Math.hypot(720 / 2, 450) * 100) / 100);
  assert.equal(g.end, Math.round(1.5 * g.far * 100) / 100);
  // At the end the white reaches R - softness * D = D: every corner is white.
  assert.ok(g.end - g.soft >= g.far - 0.01);
  // The light as two ellipses scaled by transform: full size R = end.
  const box = veilInBox(g);
  assert.equal(box.width, Math.round(4 * g.end * 100) / 100, 'rx = aspect * R');
  assert.equal(box.height, Math.round(2 * g.end * 100) / 100);
  assert.ok(Math.abs(box.left + box.width / 2 - 720) < 0.02);
  assert.match(
    veilRimBackground(veilIn),
    /^radial-gradient\(ellipse 50% 50% at 50% 50%, rgba\(255, 255, 255, 1\) 0%, rgba\(232, 138, 52, 0.6\) 50%, rgba\(217, 61, 18, 0\) 100%\)$/,
  );
  // The egg (lens 0): R = easeIn(x) * (1 + softness) * D, the same in x and y.
  const egg = veilInKeyframes({ ...veilIn, lens: 0 }, 4);
  assert.deepEqual(
    egg.rim.map((k) => k.transform),
    [
      'scale(0.0001, 0.0001)',
      'scale(0.0625, 0.0625)',
      'scale(0.25, 0.25)',
      'scale(0.5625, 0.5625)',
      'scale(1, 1)',
    ],
    'R = easeIn(x) * (1 + softness) * D',
  );
  // The core is R - softness * D: none until R passes it, D at the end.
  assert.equal(egg.core[1].transform, 'scale(0.0001, 0.0001)');
  const reach = (1.03 / 0.7) * (1 - 0.5 / 1.5);
  const r5 = (n) => Math.round(n * 1e5) / 1e5;
  assert.equal(egg.core.at(-1).transform, `scale(${r5(reach)}, ${r5(reach)})`);
  // The lens (the default): the same sizes, wide first and then tall.
  assert.equal(veilIn.lens, 0.4, 'the default lens');
  const { rim, core } = veilInKeyframes(veilIn, 4);
  assert.equal(
    rim[2].transform,
    `scale(${r5(0.25 ** 0.6)}, ${r5(0.25 ** 1.4)})`,
  );
  for (let i = 1; i < rim.length - 1; i += 1) {
    const [sx, sy] = rim[i].transform.match(/[\d.]+/g).map(Number);
    assert.ok(sx > sy, `wider than tall while it grows (${i})`);
  }
  assert.equal(rim.at(-1).transform, 'scale(1, 1)', 'round again at the end');
  assert.equal(core.at(-1).transform, `scale(${r5(reach)}, ${r5(reach)})`);
  assert.ok(
    0.7 * reach * g.end >= g.far,
    "at the end the core's pure white reaches past the farthest corner",
  );
  const out = veilGeometry(
    { centre: [638, 360], aspect: 1, softness: 0.6 },
    { x: 0, y: 0, scale: 1 },
    { w: 1276, h: 720 },
  );
  assert.equal(
    veilOutMask(out),
    `radial-gradient(circle at 638px 360px, transparent calc(var(--mx-h) - ${out.soft}px), #000 var(--mx-h))`,
  );
});

test("the reveal's tint: key points, or the older pair; its opacity eases out", () => {
  const now = normalizeLook(read('look.json')).finale.veilOut;
  assert.deepEqual(now.tint[0], [0, '#ffffff']);
  assert.ok(now.tint.length >= 2);
  assert.equal(now.opacityEase, 'outSquare');
  const old = normalizeLook({
    finale: { veilOut: { centre: [1, 2], tint: ['#FFFFFF', '#ffe6cf'] } },
  }).finale.veilOut;
  assert.deepEqual(old.tint, [
    [0, '#ffffff'],
    [1, '#ffe6cf'],
  ]);
  const none = normalizeLook({ finale: { veilOut: { tint: 'red' } } }).finale
    .veilOut;
  assert.deepEqual(none.tint, [[0, '#ffffff']]);
  const ramps = normalizeLook(read('look.json')).finale.layers;
  assert.equal(ramps.flare.rampMs, 900, 'a layer may have its own ramp');
});

test("the finale's white is added light: the table's blend is kept (SPEC 11.9 point 53)", () => {
  const look = normalizeLook(read('look.json'));
  assert.equal(look.finale.veilIn.blend, 'plus-lighter');
  assert.equal(look.finale.veilOut.blend, 'normal');
  const defaults = normalizeLook({
    finale: { veilIn: { centre: [1, 2] }, veilOut: { centre: [1, 2] } },
  }).finale;
  assert.equal(defaults.veilIn.blend, 'plus-lighter', 'the veil-in adds light');
  assert.equal(defaults.veilOut.blend, 'normal');
  const odd = normalizeLook({
    finale: {
      veilIn: { blend: 'multiply' },
      veilOut: { blend: 'screen' },
    },
  }).finale;
  assert.equal(odd.veilIn.blend, 'plus-lighter', 'only light-adding blends');
  assert.equal(odd.veilOut.blend, 'screen');
  assert.deepEqual([...VEIL_BLENDS], ['plus-lighter', 'screen', 'normal']);
  assert.equal(
    normalizeLook({ finale: { veilIn: { lens: 9 } } }).finale.veilIn.lens,
    0.9,
    'the lens stays a lens',
  );
});

test('the frame in the window: cover, with 640 frame pixels kept in a narrow window', () => {
  assert.deepEqual(frameMapping(1440, 900), { x: -77.5, y: 0, scale: 1.25 });
  const narrow = frameMapping(390, 844);
  assert.ok(Math.abs(narrow.scale - 390 / 640) < 1e-9, 'at least 640 px wide');
  assert.ok(Math.abs(narrow.x - (390 - 1276 * narrow.scale) / 2) < 1e-9);
  assert.ok(narrow.y > 0, 'black above and below');
  const wide = frameMapping(2000, 500);
  assert.equal(wide.scale, 2000 / 1276);
});

test("the reveal's keyframes: the hole from the name, the opacity curve, the tint", () => {
  const look = normalizeLook(read('look.json'));
  const geometry = veilGeometry(look.finale.veilOut, frameMapping(1440, 900), {
    w: 1440,
    h: 900,
  });
  const frames = veilOutKeyframes(look.finale.veilOut, geometry);
  assert.equal(frames.mask, veilOutMask(geometry));
  assert.deepEqual(frames.hole, [
    { '--mx-h': '0px' },
    { '--mx-h': `${geometry.end}px` },
  ]);
  assert.deepEqual(frames.opacity, [{ opacity: 1 }, { opacity: 0 }]);
  assert.equal(frames.opacityEasing, 'cubic-bezier(0.333, 0.667, 0.667, 1)');
  assert.deepEqual(
    frames.tint,
    look.finale.veilOut.tint.map(([offset, colour]) => ({
      offset,
      backgroundColor: colour,
    })),
  );
  const plain = veilOutKeyframes(
    normalizeLook({ finale: { veilOut: { opacityEase: 'inSquare' } } }).finale
      .veilOut,
    geometry,
  );
  assert.equal(plain.opacityEasing, 'cubic-bezier(0.333, 0, 0.667, 0.333)');
  assert.equal(plain.tint, null, 'one colour: no tint animation');
});

test('the veil-in as the look table draws it: white to f0, the rim over the rest, f0 = max(0, 1 - softness * D / R)', () => {
  const look = normalizeLook(read('look.json'));
  const veilIn = { ...look.finale.veilIn, lens: 0 };
  const s = veilIn.softness;
  const steps = veilInSteps(veilIn, { steps: 6, count: 48 });
  assert.equal(steps.length, 6);
  // f0 from 0 to its end value 1 / (1 + softness), evenly.
  assert.deepEqual(
    steps.map((step) => step.f0),
    [0, 1, 2, 3, 4, 5].map((k) => Math.round((k / 5 / (1 + s)) * 1e6) / 1e6),
  );
  // Each gradient: white from the centre, then the rim's stops spread over
  // f0..1 (the table's formula with f0 fixed).
  const last = steps.at(-1);
  const f0 = 1 / (1 + s);
  assert.ok(
    last.background.startsWith(
      'radial-gradient(ellipse 50% 50% at 50% 50%, #ffffff 0%, rgba(255, 255, 255, 1) ' +
        `${Math.round(f0 * 1e5) / 1e3}%`,
    ),
    last.background,
  );
  assert.ok(last.background.endsWith('rgba(224, 38, 14, 0) 100%)'));
  // All steps share the rim's scale: R = easeIn(x) * (1 + softness) * D.
  const { rim } = veilInKeyframes(veilIn, 48);
  for (const step of steps)
    assert.deepEqual(
      step.keyframes.map((k) => k.transform),
      rim.map((k) => k.transform),
    );
  // The weights: until R reaches softness * D (x^2 = s / (1 + s)) only the
  // first gradient (f0 = 0) shows; at the end only the last; in between
  // two neighbours whose weights add up to 1 and whose f0 straddle the
  // table's f0 there.
  for (let i = 0; i <= 48; i += 1) {
    const x = i / 48;
    const r = x * x;
    const want = r > 0 ? Math.max(0, 1 - s / ((1 + s) * r)) : 0;
    const weights = steps.map((step) => step.keyframes[i].opacity);
    const sum = weights.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-3, `weights add up to 1 at x ${x}`);
    const shown = steps.reduce((a, step, k) => a + weights[k] * step.f0, 0);
    assert.ok(Math.abs(shown - want) < 1e-3, `f0 ${want} at x ${x}`);
    assert.ok(weights.filter((w) => w > 0).length <= 2);
  }
  assert.equal(steps[0].keyframes[0].opacity, 1);
  assert.equal(steps.at(-1).keyframes.at(-1).opacity, 1);
  // The lens changes only the scale, not the gradients or their weights.
  const lens = veilInSteps({ ...veilIn, lens: 0.4 }, { steps: 6, count: 48 });
  assert.deepEqual(
    lens.map((step) => step.background),
    steps.map((step) => step.background),
  );
  assert.notDeepEqual(
    lens[0].keyframes.map((k) => k.transform),
    steps[0].keyframes.map((k) => k.transform),
  );
});

test('the side lights: numbers from the table, defaults for what is missing, off on enabled: false', () => {
  const sides = normalizeLook(read('look.json')).sides;
  assert.equal(layerAt(sides, 0).opacity, 0);
  assert.equal(layerAt(sides, 1).opacity, 1);
  assert.equal(layerAt(sides, 0).sx, 0.45);
  assert.equal(layerAt(sides, 0.5).sy, 1);
  assert.ok(sides.width > 0.2 && sides.width <= 0.5);
  assert.equal(normalizeSides({ enabled: false }), null);
  const fallback = normalizeSides({ width: 9, colours: { edge: 'red' } });
  assert.equal(fallback.width, 0.5);
  assert.equal(fallback.edge, '#e0260e');
  // Hottest at the very edge, nothing at the inner end.
  const left = sideBackground(sides, 'left');
  assert.ok(left.includes('at 0% 50%') && left.includes('to right'));
  assert.ok(sideBackground(sides, 'right').includes('at 100% 50%'));
});
