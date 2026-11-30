// src/layers/cctv/projection.mjpeg.test.mjs
// A multipart MJPEG camera (Taiwan's Highway Bureau) is live video: while it
// is the active camera its runtime keeps one image element open on the
// relay (/api/cctv/media/<id>?purpose=viewer). No new picture for a few
// seconds, or the element's error, falls back to single frames and the
// stream is tried again later with the reconnect back-off. The stream is
// closed (src '') the moment the camera is no longer the active one.
// Taiwan's camera host ends every stream after about half a minute (seen
// 2026-11-29: 30 to 34 s, cut mid-picture); a stream that played that long
// connects again at once instead of going through frames. To keep the
// picture moving through that cut, a stream that has played 20 s gets a
// second live image beside it (the standby); the standby's first picture
// takes over and the old image is closed at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as projectionModule from './projection.js';
import { createProjection, MJPEG_STALL_MS } from './projection.js';

const START = 1_800_000_000_000;

function setup(t) {
  const hadDocument = Object.prototype.hasOwnProperty.call(
    globalThis,
    'document',
  );
  const beforeDocument = globalThis.document;
  const beforeImage = globalThis.Image;
  const images = [];
  globalThis.document = {
    hidden: false,
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
  globalThis.Image = class {
    constructor() {
      this.src = '';
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      images.push(this);
    }
  };
  t.after(() => {
    if (hadDocument) globalThis.document = beforeDocument;
    else delete globalThis.document;
    globalThis.Image = beforeImage;
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const stills = [];
  const notes = [];
  const record = {
    camera: { id: 'tw-1', name: 'TW', feedType: 'mjpeg' },
    projection: null,
    frustumGeometry: { halfW: 1, halfH: 1 },
    frustumPositions: {
      label: { x: 0, y: 0, z: 0 },
      capCenter: { x: 0, y: 0, z: 0 },
    },
  };
  const state = {
    _viewer: {},
    _enabled: true,
    _activeCameraId: 'tw-1',
    _showProjection: true,
    _records: [record],
    _projectionEntities: [],
    _projectionOverlayOwnerId: null,
    _cctvOverlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  };
  const parts = {
    model: {
      isBrowserOverlayCamera: () => false,
      normalizeFeedType: (v) => v,
      isVideoFeedType: (v) => v === 'hls',
      planeOrientationFor: () => ({}),
    },
    frames: {
      paintProjectionPlaceholder() {},
      mediaUrlFor: (camera) => `/api/cctv/media/${camera.id}`,
      refreshProjectionImage: (...args) => stills.push(args),
    },
    drawSets: { writePlane() {}, removePlane() {} },
    presentation: { notifyListeners: () => notes.push(Date.now()) },
    selection: { getActiveRecord: () => record },
  };
  const projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      media: { random: () => 0.5 },
    },
    parts,
    source: {},
  });
  const runtime = projection.ensureProjectionRuntime(record);
  return { projection, record, state, runtime, images, stills, notes };
}

/** The images open on the camera's live stream route. */
const media = (h) =>
  h.images.filter((img) => /^\/api\/cctv\/media\//.test(img.src));

/** The live stream shows a new picture once a second for `seconds`. */
function play(t, h, seconds) {
  for (let s = 0; s < seconds; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
}

/** An image shows its first picture (its load fires, its size is known). */
function showPicture(t, img) {
  img.naturalWidth = 352;
  img.naturalHeight = 240;
  img.onload?.();
  t.mock.timers.tick(100);
}

test('an mjpeg camera opens one live image on the viewer relay', (t) => {
  const h = setup(t);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'connecting');
  const live = h.runtime.image;
  assert.equal(live.crossOrigin, 'anonymous');
  assert.equal(live.src, '/api/cctv/media/tw-1?purpose=viewer');
  assert.equal(h.stills.length, 0, 'no single frame is asked for');
});

test('new pictures make it play; the panel can paint the live image', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  live.naturalWidth = 352;
  live.naturalHeight = 240;
  h.projection.noteMjpegPicture(h.record);
  assert.equal(h.runtime.liveState, 'playing');
  const surface = h.projection.getActiveVideoElement();
  assert.equal(surface, live);
  assert.equal(surface.videoWidth, 352);
  assert.equal(surface.videoHeight, 240);
  assert.ok(surface.readyState >= 2);
  const first = surface.currentTime;
  h.projection.noteMjpegPicture(h.record);
  assert.notEqual(surface.currentTime, first, 'each picture is a new frame');
});

test('no new picture for a while falls back to frames, then retries', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  h.projection.noteMjpegPicture(h.record);
  t.mock.timers.tick(MJPEG_STALL_MS);
  assert.equal(live.src, '', 'the stalled stream is closed');
  assert.equal(h.runtime.mode, 'image');
  assert.notEqual(h.runtime.image, live);
  assert.equal(h.runtime.liveState, 'retrying');
  assert.equal(h.stills.length, 1);
  assert.equal(h.stills[0][1], true, 'one forced still');
  assert.equal(h.projection.getActiveVideoElement(), null);
  t.mock.timers.tick(5000);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'connecting');
  assert.equal(h.runtime.image.src, '/api/cctv/media/tw-1?purpose=viewer');
});

test('an error on the live image falls back at once', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  live.onerror();
  assert.equal(live.src, '');
  assert.equal(h.runtime.mode, 'image');
  assert.equal(h.runtime.liveState, 'retrying');
});

test('a stream that never starts falls back too', (t) => {
  const h = setup(t);
  t.mock.timers.tick(MJPEG_STALL_MS * 2);
  assert.equal(h.runtime.mode, 'image');
});

test('a stream that played long simply connects again when it ends', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  for (let s = 0; s < 120; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
  t.mock.timers.tick(MJPEG_STALL_MS);
  assert.equal(live.src, '');
  assert.equal(h.runtime.mode, 'mjpeg', 'no detour through frames');
  assert.notEqual(h.runtime.image, live);
  assert.equal(h.runtime.image.src, '/api/cctv/media/tw-1?purpose=viewer');
  assert.equal(h.stills.length, 0);
});

test('a stream the host cuts off after its usual half minute connects again at once', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  for (let s = 0; s < 30; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
  h.projection.endMjpegStream(h.record);
  assert.equal(live.src, '', 'the cut stream is closed');
  assert.equal(h.runtime.mode, 'mjpeg', 'no detour through frames');
  assert.notEqual(h.runtime.image, live);
  assert.equal(h.runtime.liveState, 'connecting');
  assert.equal(h.runtime.image.src, '/api/cctv/media/tw-1?purpose=viewer');
  assert.equal(h.stills.length, 0);
});

test('a half-minute run counts as healthy: the next failure waits the shortest time', (t) => {
  const h = setup(t);
  for (const wait of [5000, 10_000, 20_000]) {
    h.runtime.image.onerror();
    assert.equal(h.runtime.recoveryNotBefore - Date.now(), wait);
    t.mock.timers.tick(wait);
    assert.equal(h.runtime.mode, 'mjpeg');
  }
  for (let s = 0; s < 30; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
  h.projection.endMjpegStream(h.record);
  assert.equal(h.runtime.mode, 'mjpeg');
  h.runtime.image.onerror();
  assert.equal(h.runtime.recoveryNotBefore - Date.now(), 5000);
});

test('a stream that played 25 s and then froze connects again at once', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  for (let s = 0; s < 25; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
  t.mock.timers.tick(MJPEG_STALL_MS);
  assert.equal(live.src, '');
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.stills.length, 0);
});

test('a stream cut off after a short run falls back to frames and retries', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  for (let s = 0; s < 3; s += 1) {
    h.projection.noteMjpegPicture(h.record);
    t.mock.timers.tick(1000);
  }
  h.projection.endMjpegStream(h.record);
  assert.equal(live.src, '');
  assert.equal(h.runtime.mode, 'image');
  assert.equal(h.runtime.liveState, 'retrying');
  assert.equal(h.stills.length, 1);
});

test('an end reported before the first picture changes nothing', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  h.projection.endMjpegStream(h.record);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'connecting');
  assert.equal(h.runtime.image, live);
  assert.equal(live.src, '/api/cctv/media/tw-1?purpose=viewer');
});

test('the stream closes the moment the viewer is closed (no camera active)', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  h.projection.noteMjpegPicture(h.record);
  h.state._activeCameraId = null;
  h.projection.pauseInactiveProjectionFeeds(null);
  assert.equal(live.src, '');
  assert.equal(h.record.projection, null);
  assert.equal(h.runtime.disposed, true);
  t.mock.timers.tick(60_000);
  assert.equal(live.src, '', 'no timer reopens it');
});

test('the stream closes the moment the camera is no longer active', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  h.state._activeCameraId = 'other';
  h.projection.pauseInactiveProjectionFeeds('other');
  assert.equal(live.src, '');
  assert.equal(h.record.projection, null);
  assert.equal(h.runtime.disposed, true);
  t.mock.timers.tick(60_000);
  assert.equal(live.src, '', 'no timer reopens it');
});

test('a retry that comes due while the camera is not shown does nothing', (t) => {
  const h = setup(t);
  h.runtime.image.onerror();
  const runtime = h.runtime;
  h.state._activeCameraId = 'other';
  h.projection.pauseInactiveProjectionFeeds('other');
  t.mock.timers.tick(60_000);
  assert.equal(runtime.disposed, true);
  assert.ok(!h.images.some((img) => /media/.test(img.src)));
});

// Make-before-break renewal: Taiwan's host ends every stream after 30 to 40
// s, so a stream that has played MJPEG_RENEW_MS is replaced before then.

test('a stream that has played 20 s opens a standby beside it', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  assert.equal(projectionModule.MJPEG_RENEW_MS, 20_000);
  play(t, h, 19);
  assert.deepEqual(media(h), [live], 'nothing before 20 s of play');
  play(t, h, 1);
  const open = media(h);
  assert.equal(open.length, 2, 'the standby is open beside the stream');
  const standby = open.find((img) => img !== live);
  assert.equal(standby.crossOrigin, 'anonymous');
  assert.ok(standby.src.startsWith(`${live.src}&`), standby.src);
  assert.notEqual(standby.src, live.src, 'a new cache-buster');
  assert.equal(h.runtime.image, live, 'the playing stream stays');
  assert.equal(h.projection.getActiveVideoElement(), live);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'playing');
  assert.equal(h.stills.length, 0);
});

test("the standby's first picture takes over and closes the old stream at once", (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  const notes = h.notes.length;
  showPicture(t, standby);
  assert.equal(live.src, '', 'the old stream is closed');
  assert.equal(live.onerror, null);
  assert.equal(live.onload ?? null, null);
  assert.deepEqual(media(h), [standby]);
  assert.equal(h.runtime.image, standby);
  assert.equal(h.projection.getActiveVideoElement(), standby);
  assert.ok(standby.readyState >= 2, 'the panel can paint it at once');
  assert.equal(standby.videoWidth, 352);
  assert.equal(h.runtime.mode, 'mjpeg', 'no mode change');
  assert.equal(h.runtime.liveState, 'playing');
  assert.equal(h.stills.length, 0, 'no still is asked');
  assert.ok(h.notes.length - notes <= 1, 'at most one notification');
  // It is the stream now: its error fails it as the stream's would.
  standby.onerror();
  assert.equal(standby.src, '');
});

test('a failed standby leaves the stream alone; one more follows 1 s later, then none', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const first = media(h).find((img) => img !== live);
  const notes = h.notes.length;
  first.onerror();
  assert.equal(first.src, '', 'the failed standby is closed');
  assert.deepEqual(media(h), [live]);
  assert.equal(h.runtime.image, live);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'playing');
  t.mock.timers.tick(999);
  assert.deepEqual(media(h), [live], 'not before 1 s');
  t.mock.timers.tick(1);
  const second = media(h).find((img) => img !== live);
  assert.ok(second && second !== first, 'one more standby 1 s later');
  // The second shows no picture within 4 s.
  play(t, h, 4);
  assert.equal(second.src, '', 'no picture in time: closed');
  assert.deepEqual(media(h), [live]);
  play(t, h, 60);
  assert.deepEqual(media(h), [live], 'no third standby');
  assert.equal(h.runtime.image, live);
  assert.equal(h.runtime.liveState, 'playing');
  assert.equal(h.stills.length, 0);
  assert.equal(h.notes.length, notes, 'quietly');
});

test('the stream ending while the standby connects hands over to the standby', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  h.projection.endMjpegStream(h.record);
  assert.equal(live.src, '', 'the ended stream is closed');
  assert.deepEqual(media(h), [standby], 'the standby is kept');
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'playing');
  assert.equal(h.stills.length, 0);
  showPicture(t, standby);
  assert.equal(h.runtime.image, standby);
  assert.equal(h.projection.getActiveVideoElement(), standby);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'playing');
  assert.equal(h.stills.length, 0);
  assert.deepEqual(media(h), [standby]);
});

test('the stream stalling while the standby connects hands over too', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 14);
  t.mock.timers.tick(6000);
  const standby = media(h).find((img) => img !== live);
  assert.ok(standby, 'the standby opened at 20 s');
  t.mock.timers.tick(1000);
  assert.equal(live.src, '', 'the stalled stream is closed');
  assert.deepEqual(media(h), [standby]);
  assert.equal(h.stills.length, 0);
  showPicture(t, standby);
  assert.equal(h.runtime.image, standby);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.stills.length, 0);
});

test('a standby that fails after the stream ended runs the usual fail path', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  h.projection.endMjpegStream(h.record);
  standby.onerror();
  assert.equal(standby.src, '');
  // 20 s of play is a long run: it is opened again at once.
  const open = media(h);
  assert.equal(open.length, 1);
  assert.ok(open[0] !== live && open[0] !== standby);
  assert.equal(open[0].src, '/api/cctv/media/tw-1?purpose=viewer');
  assert.equal(h.runtime.image, open[0]);
  assert.equal(h.runtime.mode, 'mjpeg');
  assert.equal(h.runtime.liveState, 'connecting');
  assert.equal(h.stills.length, 0);
});

test('leaving the camera closes the stream and its standby; nothing reopens them', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  h.state._activeCameraId = 'other';
  h.projection.pauseInactiveProjectionFeeds('other');
  assert.equal(live.src, '');
  assert.equal(standby.src, '');
  assert.equal(h.runtime.disposed, true);
  t.mock.timers.tick(120_000);
  assert.deepEqual(media(h), []);
});

test('closing the viewer between two standby tries leaves nothing to reopen', (t) => {
  const h = setup(t);
  play(t, h, 20);
  const live = h.runtime.image;
  media(h)
    .find((img) => img !== live)
    .onerror();
  h.state._activeCameraId = null;
  h.projection.pauseInactiveProjectionFeeds(null);
  assert.deepEqual(media(h), []);
  t.mock.timers.tick(120_000);
  assert.deepEqual(media(h), []);
});

test('destroying the runtime closes both images', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  h.projection.destroyProjectionRuntime(h.runtime);
  assert.equal(live.src, '');
  assert.equal(standby.src, '');
  t.mock.timers.tick(120_000);
  assert.deepEqual(media(h), []);
});

test('no standby before the first picture: 20 s are counted from it', (t) => {
  const h = setup(t);
  t.mock.timers.tick(5000);
  assert.deepEqual(media(h).length, 1);
  play(t, h, 19);
  assert.equal(media(h).length, 1, '24 s open but 19 s of play');
  play(t, h, 1);
  assert.equal(media(h).length, 2, '20 s after the first picture');
});

test('after a swap the next renewal comes 20 s after the swap', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  showPicture(t, standby);
  play(t, h, 19);
  assert.deepEqual(media(h), [standby], 'none 19 s after the swap');
  play(t, h, 1);
  const open = media(h);
  assert.equal(open.length, 2, 'the next one 20 s after the swap');
  assert.equal(h.runtime.image, standby);
});

test('a cut 5 s after a swap still counts as a long run', (t) => {
  const h = setup(t);
  const live = h.runtime.image;
  play(t, h, 20);
  const standby = media(h).find((img) => img !== live);
  showPicture(t, standby);
  play(t, h, 5);
  h.projection.endMjpegStream(h.record);
  assert.equal(standby.src, '');
  assert.equal(h.runtime.mode, 'mjpeg', 'no detour through frames');
  const open = media(h);
  assert.equal(open.length, 1);
  assert.ok(open[0] !== live && open[0] !== standby, 'opened again at once');
  assert.equal(h.runtime.image, open[0]);
  assert.equal(h.stills.length, 0);
});
