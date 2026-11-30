// src/layers/cctv/projection.liveState.test.mjs
// C6: a video runtime says whether its stream is connecting, playing or down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjection } from './projection.js';

function fakeVideo() {
  const v = new EventTarget();
  Object.assign(v, {
    videoWidth: 640,
    videoHeight: 360,
    pause() {},
    load() {},
    removeAttribute() {},
    canPlayType: () => '',
    play: () => Promise.resolve(),
  });
  return v;
}

function installGlobals(t) {
  const hadDocument = Object.prototype.hasOwnProperty.call(
    globalThis,
    'document',
  );
  const beforeDocument = globalThis.document;
  const hadImage = Object.prototype.hasOwnProperty.call(globalThis, 'Image');
  const beforeImage = globalThis.Image;
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? fakeVideo()
        : { width: 0, height: 0, getContext: () => null },
  };
  globalThis.Image = class {};
  t.after(() => {
    if (hadDocument) globalThis.document = beforeDocument;
    else delete globalThis.document;
    if (hadImage) globalThis.Image = beforeImage;
    else delete globalThis.Image;
  });
}

function setup(t, { feedType = 'hls', media = true } = {}) {
  installGlobals(t);
  const sessions = [];
  const stills = [];
  const notes = [];
  const attachVideo = (video, url, type, options) => {
    const s = { video, url, feedType: type, options, disposed: false };
    sessions.push(s);
    return {
      dispose() {
        s.disposed = true;
      },
      ready: Promise.resolve(),
    };
  };
  const record = {
    camera: { id: 'cam', name: 'Cam', feedType },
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
    _activeCameraId: 'cam',
    _showProjection: true,
    _records: [record],
    _projectionEntities: [],
    _projectionOverlayOwnerId: null,
    _cctvOverlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
    },
  };
  const parts = {
    model: {
      isBrowserOverlayCamera: () => false,
      normalizeFeedType: (v) => v,
      isVideoFeedType: (v) => v === 'hls' || v === 'mp4',
      planeOrientationFor: () => ({}),
    },
    frames: {
      paintProjectionPlaceholder() {},
      mediaUrlFor: () => '/api/cctv/media/cam?ts=1',
      refreshProjectionImage: (...args) => stills.push(args),
    },
    drawSets: { writePlane() {}, removePlane() {} },
    presentation: { notifyListeners: () => notes.push(1) },
    selection: { getActiveRecord: () => record },
  };
  const services = {
    render: { holdContinuousRender() {}, releaseContinuousRender() {} },
  };
  if (media) services.media = { attachVideo };
  const projection = createProjection({
    state,
    services,
    parts,
    source: {},
  });
  return { projection, record, sessions, stills, notes };
}

test('a video camera starts as connecting', (t) => {
  const { projection, record, sessions } = setup(t);
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.mode, 'video');
  assert.equal(runtime.liveState, 'connecting');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].video, runtime.video);
  assert.equal(typeof sessions[0].options.onState, 'function');
});

test('the first moving picture makes it playing and tells the panel once', (t) => {
  const { projection, record, sessions, notes } = setup(t);
  const runtime = projection.ensureProjectionRuntime(record);
  const before = notes.length;
  sessions[0].options.onState('playing');
  assert.equal(runtime.liveState, 'playing');
  assert.equal(notes.length, before + 1);
  sessions[0].options.onState('playing');
  assert.equal(notes.length, before + 1);
});

test('a failed stream shows stills and plans a retry', (t) => {
  const { projection, record, sessions, stills, notes } = setup(t);
  const runtime = projection.ensureProjectionRuntime(record);
  const before = notes.length;
  sessions[0].options.onFailure();
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.video, null);
  assert.equal(runtime.liveState, 'retrying');
  assert.equal(stills.length, 1);
  assert.equal(stills[0][1], true);
  assert.ok(notes.length > before);
});

test('a still camera has no live state and no session', (t) => {
  const { projection, record, sessions } = setup(t, { feedType: 'image' });
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.liveState, '');
  assert.equal(sessions.length, 0);
});

test('a state from a session the runtime no longer has is ignored', (t) => {
  {
    const { projection, record, sessions } = setup(t);
    const runtime = projection.ensureProjectionRuntime(record);
    sessions[0].options.onFailure();
    sessions[0].options.onState('playing');
    assert.equal(runtime.liveState, 'retrying');
  }
  {
    const { projection, record, sessions, notes } = setup(t);
    const runtime = projection.ensureProjectionRuntime(record);
    projection.destroyProjectionRuntime(runtime);
    const before = notes.length;
    sessions[0].options.onState('playing');
    assert.equal(runtime.liveState, 'connecting');
    assert.equal(notes.length, before);
  }
});

test('without the test seam the real session is used', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { projection, record } = setup(t, { feedType: 'mp4', media: false });
  const runtime = projection.ensureProjectionRuntime(record);
  t.after(() => projection.destroyProjectionRuntime(runtime));
  assert.equal(runtime.liveState, 'connecting');
  runtime.video.dispatchEvent(new Event('playing'));
  assert.equal(runtime.liveState, 'playing');
});

test('the big viewer asks the relay for a viewer session', (t) => {
  const { projection, record, sessions } = setup(t);
  projection.ensureProjectionRuntime(record);
  assert.equal(sessions[0].options.purpose, 'viewer');
});

test('the delay behind real time is kept while the video plays', (t) => {
  const { projection, record, sessions, notes } = setup(t);
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.liveBehindMs, null, 'unknown at first');
  sessions[0].options.onLatency(12_000);
  assert.equal(runtime.liveBehindMs, null, 'not before it plays');
  sessions[0].options.onState('playing');
  const before = notes.length;
  sessions[0].options.onLatency(12_000);
  assert.equal(runtime.liveBehindMs, 12_000);
  assert.equal(notes.length, before + 1);
  sessions[0].options.onLatency(12_000);
  assert.equal(notes.length, before + 1, 'the same number tells nobody');
  sessions[0].options.onLatency(-5);
  assert.equal(runtime.liveBehindMs, 0, 'never negative');
  for (const junk of [Number.NaN, Infinity, '7', null]) {
    sessions[0].options.onLatency(junk);
    assert.equal(runtime.liveBehindMs, 0, String(junk));
  }
  sessions[0].options.onState('stalled');
  assert.equal(runtime.liveBehindMs, null, 'a standstill has no delay');
  sessions[0].options.onState('playing');
  sessions[0].options.onLatency(9_000);
  assert.equal(runtime.liveBehindMs, 9_000);
  sessions[0].options.onFailure('stalled');
  assert.equal(runtime.liveBehindMs, null, 'stills have no video delay');
  sessions[0].options.onLatency(3_000);
  assert.equal(runtime.liveBehindMs, null, 'an ended session is ignored');
});
