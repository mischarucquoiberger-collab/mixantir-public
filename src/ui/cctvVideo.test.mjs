import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvVideoSurface } from './cctvVideo.js';
test('second surface uses shared decoder, caps draws, clears switch and cancels teardown', () => {
  let callback;
  let draws = 0;
  let clears = 0;
  let cancelled = 0;
  const canvas = {
    width: 1,
    height: 1,
    getContext: () => ({ drawImage: () => draws++, clearRect: () => clears++ }),
  };
  let v = {
    readyState: 2,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime: 1,
  };
  const surface = createCctvVideoSurface(canvas, () => v, {
    requestFrame: (fn) => {
      callback = fn;
      return 1;
    },
    cancelFrame: () => cancelled++,
  });
  callback(0);
  callback(20);
  callback(80);
  assert.equal(draws, 1);
  assert.equal(canvas.width, 640);
  v = { ...v };
  callback(160);
  assert.equal(draws, 2);
  assert.equal(clears, 2);
  surface.stop();
  callback(200);
  assert.equal(cancelled, 1);
  assert.equal(draws, 2);
});

test('a new element is painted in the frame that clears the old one', () => {
  // An MJPEG stream renewed under the panel hands it a new element at any
  // moment, often within the 15 fps step of the last paint.
  let callback;
  let draws = 0;
  const canvas = {
    width: 1,
    height: 1,
    getContext: () => ({ drawImage: () => draws++, clearRect: () => {} }),
  };
  let v = { readyState: 4, videoWidth: 352, videoHeight: 240, currentTime: 9 };
  createCctvVideoSurface(canvas, () => v, {
    requestFrame: (fn) => {
      callback = fn;
      return 1;
    },
    cancelFrame: () => {},
  });
  callback(0);
  assert.equal(draws, 1);
  v = { ...v, currentTime: 1 };
  callback(20);
  assert.equal(draws, 2, 'no blank frame between the two elements');
});

test('the canvas follows the width it is shown at, repainting a new size at once', () => {
  // The camera theater shows the same canvas large: it asks for a wider
  // drawing (never wider than the source) and a faster pace; a new size is
  // painted in the same frame, also when no new picture came (no blank).
  let callback;
  const draws = [];
  const canvas = {
    width: 1,
    height: 1,
    getContext: () => ({
      drawImage: (_v, _x, _y, w, h) => draws.push([w, h]),
      clearRect: () => {},
    }),
  };
  const v = {
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
    currentTime: 3,
  };
  let wanted = 640;
  let fps = 15;
  createCctvVideoSurface(canvas, () => v, {
    requestFrame: (fn) => {
      callback = fn;
      return 1;
    },
    cancelFrame: () => {},
    drawWidth: () => wanted,
    frameRate: () => fps,
  });
  callback(0);
  assert.deepEqual(draws, [[640, 360]]);
  // Shown larger: a 1024 drawing at once, the same picture.
  wanted = 1024;
  callback(10);
  assert.deepEqual(draws.at(-1), [1024, 576]);
  assert.equal(canvas.width, 1024);
  assert.equal(draws.length, 2);
  // Asked beyond the source: the source's width.
  wanted = 4096;
  callback(20);
  assert.equal(canvas.width, 1280);
  assert.equal(draws.length, 3);
  // The same size and the same picture: nothing drawn.
  callback(200);
  assert.equal(draws.length, 3);
  // 30 fps: a new picture 40 ms after the last paint is drawn (15 fps: not).
  fps = 30;
  v.currentTime = 4;
  callback(240);
  assert.equal(draws.length, 4);
  fps = 15;
  v.currentTime = 5;
  callback(280);
  assert.equal(draws.length, 4, '15 fps waits 66 ms');
  // A video without a picture keeps the old drawing and its size.
  v.readyState = 1;
  wanted = 640;
  callback(400);
  assert.equal(canvas.width, 1280);
});
