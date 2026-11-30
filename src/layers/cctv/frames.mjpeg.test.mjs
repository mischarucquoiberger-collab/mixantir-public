// src/layers/cctv/frames.mjpeg.test.mjs
// An MJPEG runtime draws from its live image: each new picture (the frame
// signature changed) lands on the canvas and is reported to the projection,
// at most once per sample interval; no single frame is asked for meanwhile.
// A stream that had pictures and now has none was cut off mid-picture (the
// element fires no event for that), and is ended at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrames, MJPEG_SAMPLE_MS } from './frames.js';

const START = 1_800_000_000_000;

function setup(t) {
  const hadDocument = Object.prototype.hasOwnProperty.call(
    globalThis,
    'document',
  );
  const beforeDocument = globalThis.document;
  let pixels = new Uint8ClampedArray([1, 2, 3, 255]);
  globalThis.document = {
    hidden: false,
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect() {},
        drawImage() {},
        getImageData: () => ({ data: pixels }),
      }),
    }),
  };
  t.after(() => {
    if (hadDocument) globalThis.document = beforeDocument;
    else delete globalThis.document;
  });
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const pictures = [];
  const ended = [];
  const frameUrls = [];
  const draws = [];
  const record = {
    camera: { id: 'tw-1', name: 'TW', feedType: 'mjpeg' },
    projection: {
      mode: 'mjpeg',
      mjpegStream: {},
      image: { naturalWidth: 352, naturalHeight: 240 },
      ctx: {
        fillRect() {},
        clearRect() {},
        drawImage: (...args) => draws.push(args),
      },
      canvasStamp: 1,
      drawnImageStamp: -1,
      lastFrameSignature: null,
      lastPlaceholderPaintAt: 0,
    },
  };
  record.projection.mjpegStream.image = record.projection.image;
  const frames = createFrames({
    state: { _healthById: new Map(), _activeCameraId: 'tw-1' },
    services: {},
    parts: {
      model: { safeNumber: (v, d) => (Number.isFinite(v) ? v : d) },
      projection: {
        noteMjpegPicture: (r) => pictures.push(r),
        endMjpegStream: (r) => ended.push(r),
      },
    },
    source: {
      getFrameUrl: (...args) => {
        frameUrls.push(args);
        return '/api/cctv/frame/tw-1';
      },
    },
  });
  return {
    frames,
    record,
    pictures,
    ended,
    frameUrls,
    draws,
    setPixels: (next) => {
      pixels = new Uint8ClampedArray(next);
    },
  };
}

test('a new live picture is drawn and reported; an unchanged one is not', (t) => {
  const h = setup(t);
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 1);
  assert.equal(h.draws.length, 1);
  const stamp = h.record.projection.canvasStamp;
  t.mock.timers.tick(MJPEG_SAMPLE_MS);
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 1, 'same pixels: no new picture');
  assert.equal(h.record.projection.canvasStamp, stamp);
  h.setPixels([9, 9, 9, 255]);
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 1, 'not before the next sample');
  t.mock.timers.tick(MJPEG_SAMPLE_MS);
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 2);
  assert.ok(h.record.projection.canvasStamp > stamp);
  assert.deepEqual(h.frameUrls, [], 'no single frame while streaming');
});

test('nothing is drawn before the stream has a picture', (t) => {
  const h = setup(t);
  h.record.projection.image.naturalWidth = 0;
  // A picture was drawn before, so no placeholder is painted either.
  h.record.projection.drawnImageStamp = 0;
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 0);
  assert.equal(h.ended.length, 0, 'a stream still connecting is not ended');
  assert.deepEqual(h.frameUrls, []);
});

test('a stream that showed pictures and now has none is ended at once', (t) => {
  const h = setup(t);
  h.frames.drawProjectionFrame(h.record);
  assert.equal(h.pictures.length, 1);
  // Taiwan's host ends each stream after about half a minute, mid-picture:
  // the live image then reads 0 wide, and fires no error or load event.
  h.record.projection.mjpegStream.playingSince = START;
  h.record.projection.image.naturalWidth = 0;
  t.mock.timers.tick(MJPEG_SAMPLE_MS);
  h.frames.drawProjectionFrame(h.record);
  assert.deepEqual(h.ended, [h.record]);
  assert.equal(h.pictures.length, 1, 'no picture is reported for it');
  assert.equal(h.draws.length, 1, 'the last picture stays on the canvas');
  assert.deepEqual(h.frameUrls, []);
});
