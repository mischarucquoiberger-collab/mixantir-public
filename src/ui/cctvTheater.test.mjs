// src/ui/cctvTheater.test.mjs — the camera theater's rules: the zoom stays
// in 1x to 5x, the picture never leaves its frame, a zoom at a point keeps
// that point where it is, the keys, what the picture is, and how large the
// live canvas is drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEATER_DOUBLE_ZOOM,
  THEATER_MAX_ZOOM,
  THEATER_MIN_ZOOM,
  THEATER_ZOOM_LADDER,
  clampPan,
  clampZoom,
  cctvVideoDrawWidth,
  doubleClickZoom,
  fitPicture,
  panBy,
  stepZoom,
  theaterKeyAction,
  theaterKind,
  wheelZoom,
  zoomAt,
} from './cctvTheater.js';

// A 16:9 picture in a wide stage: letterboxed left and right.
const STAGE = { width: 1600, height: 700 };
const LAYOUT = { stage: STAGE, picture: fitPicture(STAGE, 16 / 9) };

test('the zoom stays inside 1x and 5x', () => {
  assert.equal(THEATER_MIN_ZOOM, 1);
  assert.equal(THEATER_MAX_ZOOM, 5);
  assert.equal(clampZoom(0.2), 1);
  assert.equal(clampZoom(9), 5);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(NaN), 1);
  assert.equal(clampZoom('x'), 1);
  assert.equal(clampZoom(1.004), 1, 'a hair above 1x is 1x');
  assert.equal(stepZoom(1, 1), 1.5);
  assert.equal(stepZoom(1, -1), 1);
  assert.equal(stepZoom(4, 1), 5);
  assert.equal(stepZoom(5, 1), 5);
  assert.equal(doubleClickZoom(1), THEATER_DOUBLE_ZOOM);
  assert.equal(doubleClickZoom(1.7), 1);
  assert.equal(doubleClickZoom(5), 1);
});

test('ZOOM IN and OUT climb a ladder of tidy rungs, from anywhere', () => {
  assert.deepEqual([...THEATER_ZOOM_LADDER], [1, 1.5, 2, 3, 4, 5]);
  assert.equal(THEATER_ZOOM_LADDER[0], THEATER_MIN_ZOOM);
  assert.equal(THEATER_ZOOM_LADDER.at(-1), THEATER_MAX_ZOOM);
  // From every rung, one rung up and one rung down; the limits hold.
  const up = THEATER_ZOOM_LADDER.map((rung) => stepZoom(rung, 1));
  const down = THEATER_ZOOM_LADDER.map((rung) => stepZoom(rung, -1));
  assert.deepEqual(up, [1.5, 2, 3, 4, 5, 5]);
  assert.deepEqual(down, [1, 1, 1.5, 2, 3, 4]);
  // Pressed three times from 1x: 3x, never 3.375x.
  assert.equal(stepZoom(stepZoom(stepZoom(1, 1), 1), 1), 3);
  // From a wheel's value between rungs: the next rung that way.
  for (const [from, upTo, downTo] of [
    [1.2, 1.5, 1],
    [1.7, 2, 1.5],
    [2.4, 3, 2],
    [2.5, 3, 2],
    [3.6, 4, 3],
    [4.7, 5, 4],
  ]) {
    assert.equal(stepZoom(from, 1), upTo, `${from} up`);
    assert.equal(stepZoom(from, -1), downTo, `${from} down`);
  }
  // A hair off a rung counts as that rung: the press moves a whole rung.
  assert.equal(stepZoom(2.0004, 1), 3);
  assert.equal(stepZoom(2.0004, -1), 1.5);
  assert.equal(stepZoom(2.9996, 1), 4);
  assert.equal(stepZoom(2.9996, -1), 2);
  // Outside the limits, or not a number: clamped first.
  assert.equal(stepZoom(9, 1), 5);
  assert.equal(stepZoom(9, -1), 4);
  assert.equal(stepZoom(0.3, -1), 1);
  assert.equal(stepZoom(NaN, 1), 1.5);
});

test('the picture fits in its own proportions, never stretched or cut', () => {
  assert.deepEqual(fitPicture(STAGE, 16 / 9), {
    width: (700 * 16) / 9,
    height: 700,
  });
  // A tall stage: bars above and below.
  assert.deepEqual(fitPicture({ width: 400, height: 800 }, 4 / 3), {
    width: 400,
    height: 300,
  });
  // No proportion known: the stage.
  assert.deepEqual(fitPicture(STAGE, 0), STAGE);
});

test('at 1x the picture is centred; zoomed, its edge never comes inside', () => {
  assert.deepEqual(clampPan({ zoom: 1, panX: 300, panY: -90 }, LAYOUT), {
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const picture = LAYOUT.picture;
  const view = clampPan({ zoom: 3, panX: 99_999, panY: -99_999 }, LAYOUT);
  assert.equal(view.panX, (picture.width * 3 - STAGE.width) / 2);
  assert.equal(view.panY, -(picture.height * 3 - STAGE.height) / 2);
  // The right edge of the picture is at the right edge of the stage.
  const right = view.panX - (picture.width * 3) / 2;
  assert.equal(Math.abs(right + STAGE.width / 2) < 1e-9, true);
  // At 1.2x the picture is still narrower than the stage: no move sideways.
  assert.equal(clampPan({ zoom: 1.2, panX: 50, panY: 0 }, LAYOUT).panX, 0);
  assert.equal(
    panBy({ zoom: 3, panX: 0, panY: 0 }, 1e6, 1e6, LAYOUT).panX,
    view.panX,
  );
});

test('a zoom at a point keeps the picture under that point', () => {
  const point = { x: 200, y: -100 };
  const before = { zoom: 1, panX: 0, panY: 0 };
  const after = zoomAt(before, 2, point, LAYOUT);
  assert.equal(after.zoom, 2);
  // The picture point under the pointer: (point - pan) / zoom.
  const under = (view) => [
    (point.x - view.panX) / view.zoom,
    (point.y - view.panY) / view.zoom,
  ];
  assert.deepEqual(under(after), under(before));
  // Out again to 1x: centred.
  assert.deepEqual(zoomAt(after, 1, point, LAYOUT), {
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  // Past the edge the limits win over the point.
  // (A zoom at the right edge moves the picture left, to its limit.)
  const corner = zoomAt(before, 5, { x: 99_999, y: 0 }, LAYOUT);
  assert.equal(corner.panX, -clampPan({ ...corner, panX: 1e9 }, LAYOUT).panX);
});

test('the wheel zooms in upwards and out downwards, inside the limits', () => {
  assert.ok(wheelZoom(1, { deltaY: -100 }) > 1);
  assert.equal(wheelZoom(1, { deltaY: 100 }), 1);
  assert.ok(wheelZoom(3, { deltaY: 100 }) < 3);
  assert.equal(wheelZoom(5, { deltaY: -1000 }), 5);
  // One notch is a bounded step, whatever the device reports.
  assert.ok(wheelZoom(1, { deltaY: -100_000 }) < 2);
  // Lines are mouse notches; a pinch (ctrlKey) moves faster per pixel.
  assert.ok(
    wheelZoom(1, { deltaY: -3, deltaMode: 1 }) >
      wheelZoom(1, { deltaY: -3, deltaMode: 0 }),
  );
  assert.ok(
    wheelZoom(1, { deltaY: -10, ctrlKey: true }) >
      wheelZoom(1, { deltaY: -10 }),
  );
});

test('the keys while open', () => {
  const key = (k, extra = {}, options) =>
    theaterKeyAction({ key: k, ...extra }, options);
  assert.equal(key('Escape'), 'close');
  assert.equal(key('ArrowLeft'), 'prev');
  assert.equal(key('ArrowRight'), 'next');
  assert.equal(key('ArrowLeft', {}, { rtl: true }), 'next');
  assert.equal(key('ArrowRight', {}, { rtl: true }), 'prev');
  assert.equal(key('+'), 'zoomIn');
  assert.equal(key('='), 'zoomIn');
  assert.equal(key('-'), 'zoomOut');
  assert.equal(key('0'), 'reset');
  assert.equal(key('f'), null, 'no F without FULL SCREEN');
  assert.equal(key('f', {}, { fullscreen: true }), 'fullscreen');
  assert.equal(key('F', {}, { fullscreen: true }), 'fullscreen');
  assert.equal(key('+', { metaKey: true }), null, 'Cmd + is the browser’s');
  assert.equal(key('k', { metaKey: true }), null);
  assert.equal(key('ArrowLeft', { isComposing: true }), null);
  assert.equal(key('h'), null);
});

test('what the picture is', () => {
  assert.equal(theaterKind({ live: true, feedType: 'hls' }), 'video');
  assert.equal(theaterKind({ live: true, feedType: 'mjpeg' }), 'mjpeg');
  assert.equal(theaterKind({ live: false, still: true }), 'still');
  assert.equal(theaterKind({ live: false, still: false }), 'none');
  assert.equal(theaterKind(), 'none');
});

test('the live canvas is drawn at the size it is shown, up to the source', () => {
  const hd = { videoWidth: 1280, videoHeight: 720 };
  // The panel: about 280 px wide, 2x screen: today's 640.
  assert.equal(
    cctvVideoDrawWidth({ ...hd, shown: { width: 280, height: 158 }, dpr: 2 }),
    640,
  );
  // Not shown (a collapsed panel): 640.
  assert.equal(
    cctvVideoDrawWidth({ ...hd, shown: { width: 0, height: 0 } }),
    640,
  );
  // The theater at 1x on a 1x screen, the picture 1000 px wide: 1024.
  assert.equal(
    cctvVideoDrawWidth({
      ...hd,
      shown: { width: 1400, height: 562.5 },
      dpr: 1,
    }),
    1024,
  );
  // Larger than the source: the source's own width, never more.
  assert.equal(
    cctvVideoDrawWidth({
      ...hd,
      shown: { width: 1400, height: 787.5 },
      dpr: 2,
    }),
    1280,
  );
  // A small source is drawn at its own size, never blown up.
  assert.equal(
    cctvVideoDrawWidth({
      videoWidth: 352,
      videoHeight: 240,
      shown: { width: 1400, height: 900 },
      dpr: 2,
    }),
    352,
  );
  assert.equal(
    cctvVideoDrawWidth({
      videoWidth: 7680,
      videoHeight: 4320,
      shown: { width: 4000, height: 2250 },
      dpr: 2,
    }),
    3840,
  );
  assert.equal(cctvVideoDrawWidth({ videoWidth: 0, videoHeight: 0 }), 0);
});
