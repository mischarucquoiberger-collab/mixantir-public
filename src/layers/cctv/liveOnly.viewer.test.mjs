// src/layers/cctv/liveOnly.viewer.test.mjs
// SPEC 22.9: with LIVE ONLY on no still reaches the owner. The big viewer
// (the monitor plane and the panel) never shows or asks a still for a video
// or MJPEG camera, the map shows no still card and no hover card, and the
// word LIVE never stands over a still. With LIVE ONLY off all is as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjection } from './projection.js';
import { createFrames } from './frames.js';
import { createPresentation } from './presentation.js';
import { createHover } from './hover.js';
import { createCards } from './cards.js';
import {
  presentCctvFeed,
  presentCctvSourceBadge,
} from '../../ui/cctvFrames.js';

const START = 1_800_000_000_000;

function installGlobals(t) {
  const had = (k) => Object.prototype.hasOwnProperty.call(globalThis, k);
  const before = { document: globalThis.document, Image: globalThis.Image };
  const present = { document: had('document'), Image: had('Image') };
  const fakeVideo = () => {
    const v = new EventTarget();
    Object.assign(v, {
      videoWidth: 640,
      videoHeight: 360,
      pause() {},
      load() {},
      removeAttribute() {},
      play: () => Promise.resolve(),
    });
    return v;
  };
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? fakeVideo()
        : { width: 0, height: 0, getContext: () => null },
  };
  const images = [];
  globalThis.Image = class {
    constructor() {
      images.push(this);
    }
  };
  t.after(() => {
    for (const k of ['document', 'Image']) {
      if (present[k]) globalThis[k] = before[k];
      else delete globalThis[k];
    }
  });
  return images;
}

function viewer(
  t,
  { feedType = 'hls', hasStill = true, liveOnly = true } = {},
) {
  const images = installGlobals(t);
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: START,
  });
  const sessions = [];
  const stills = [];
  const record = {
    camera: { id: 'cam', name: 'Cam', feedType, hasStill },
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
    _liveOnly: liveOnly,
    _activeCameraId: 'cam',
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
      isVideoFeedType: (v) => v === 'hls' || v === 'mp4',
      planeOrientationFor: () => ({}),
    },
    frames: {
      paintProjectionPlaceholder() {},
      mediaUrlFor: () => '/api/cctv/media/cam?ts=1',
      refreshProjectionImage: (...args) => stills.push(args),
    },
    drawSets: { writePlane() {}, removePlane() {} },
    presentation: { notifyListeners() {} },
    selection: { getActiveRecord: () => record },
  };
  const attachVideo = (video, url, type, options) => {
    const s = { video, url, options, disposed: false };
    sessions.push(s);
    return { dispose: () => (s.disposed = true), ready: Promise.resolve() };
  };
  const projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      media: { attachVideo, random: () => 0.5 },
    },
    parts,
    source: {},
  });
  return { record, state, projection, sessions, stills, images };
}

test('LIVE ONLY: a video camera that lists a still starts as plain video', (t) => {
  const { record, projection, sessions, stills } = viewer(t);
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.liveOnly, true);
  assert.equal(runtime.stillFirst, false);
  assert.equal(runtime.mode, 'video');
  assert.ok(runtime.video, 'the session is the runtime video');
  assert.equal(runtime.image, null);
  assert.equal(runtime.liveState, 'connecting');
  assert.equal(sessions.length, 1);
  assert.equal(stills.length, 0, 'no still asked');
});

test('LIVE ONLY: a failed stream is retried with no still in between', (t) => {
  const { record, projection, sessions, stills } = viewer(t);
  const runtime = projection.ensureProjectionRuntime(record);
  sessions[0].options.onFailure('fatal-error');
  assert.equal(runtime.image, null, 'no still loader');
  assert.equal(stills.length, 0, 'no still asked');
  assert.equal(runtime.liveState, 'retrying');
  assert.ok(runtime.recovery?.timer, 'a retry is planned');
  t.mock.timers.tick(runtime.recovery.nextAt - Date.now());
  assert.equal(sessions.length, 2, 'the retry opens a new session');
  // The relay says off the air (C2): still no still, the probe waits it out.
  sessions[1].options.onFailure('unavailable', { retryAfterMs: 90_000 });
  assert.equal(runtime.liveState, 'down');
  assert.equal(runtime.image, null);
  assert.equal(stills.length, 0);
  t.mock.timers.tick(90_000);
  assert.equal(sessions.length, 3, 'tried again when the wait is over');
  sessions[2].options.onState('playing');
  assert.equal(runtime.liveState, 'playing');
  assert.equal(stills.length, 0);
});

test('LIVE ONLY off: the still first and the fallback to stills stay', (t) => {
  const { record, projection, sessions, stills } = viewer(t, {
    liveOnly: false,
  });
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.liveOnly, false);
  assert.equal(runtime.stillFirst, true);
  assert.equal(stills.length, 1, 'the still is asked at once');
  sessions[0].options.onFailure('fatal-error');
  assert.ok(runtime.image, 'stills stand in');
});

test('LIVE ONLY: a failed MJPEG stream shows no single frame', (t) => {
  const { record, projection, stills } = viewer(t, {
    feedType: 'mjpeg',
    hasStill: true,
  });
  const runtime = projection.ensureProjectionRuntime(record);
  assert.equal(runtime.mode, 'mjpeg');
  const first = runtime.mjpegStream.image;
  first.onerror();
  assert.equal(runtime.image, null, 'no frame loader');
  assert.equal(stills.length, 0, 'no frame asked');
  assert.equal(runtime.liveState, 'retrying');
  t.mock.timers.tick(runtime.recoveryNotBefore - Date.now());
  assert.equal(runtime.mode, 'mjpeg', 'the stream is opened again');
  assert.notEqual(runtime.mjpegStream.image, first);
  assert.equal(stills.length, 0);
});

test('LIVE ONLY off: a failed MJPEG stream falls back to frames as before', (t) => {
  const { record, projection, stills } = viewer(t, {
    feedType: 'mjpeg',
    liveOnly: false,
  });
  const runtime = projection.ensureProjectionRuntime(record);
  runtime.mjpegStream.image.onerror();
  assert.ok(runtime.image);
  assert.equal(stills.length, 1);
});

function frames(t, runtime) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const texts = [];
  const ctx = {
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    fillText: (text) => texts.push(text),
  };
  const record = {
    camera: { id: 'cam', name: 'Cam', city: 'X' },
    projection: { ctx, ...runtime },
  };
  const f = createFrames({
    state: { _activeCameraId: 'cam', _healthById: new Map() },
    services: {},
    parts: { model: { safeNumber: (v, d) => (Number.isFinite(v) ? v : d) } },
    source: { getFrameUrl: () => '/api/cctv/frame/cam' },
  });
  return { f, record, texts };
}

test('LIVE ONLY: refreshProjectionImage never asks a still', (t) => {
  const image = {};
  const { f, record } = frames(t, {
    mode: 'image',
    image,
    liveOnly: true,
    lastImageRefreshAt: 0,
  });
  f.refreshProjectionImage(record, true);
  assert.equal(image.src, undefined);
  record.projection.liveOnly = false;
  f.refreshProjectionImage(record, true);
  assert.match(String(image.src), /^\/api\/cctv\/frame\/cam/);
});

test('LIVE ONLY: the plane of a down stream says LIVE VIDEO UNAVAILABLE', (t) => {
  const { f, record, texts } = frames(t, {
    mode: 'image',
    image: null,
    liveOnly: true,
    liveState: 'retrying',
    drawnImageStamp: -1,
    lastPlaceholderPaintAt: 0,
  });
  f.drawProjectionFrame(record);
  assert.ok(texts.includes('LIVE VIDEO UNAVAILABLE'), texts.join('|'));
  assert.ok(!texts.some((s) => /FRAME/.test(s)));
});

function presentation(
  t,
  { liveOnly = true, camera = {}, projection = null, entry = null } = {},
) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const record = {
    camera: {
      id: 'cam',
      name: 'Cam',
      city: 'X',
      feedType: 'hls',
      rangeM: 100,
      fovDeg: 60,
      ...camera,
    },
    projection,
  };
  const state = {
    _enabled: true,
    _liveOnly: liveOnly,
    _records: [record],
    _pickerRecords: [],
    _cardIds: new Set(),
    _healthById: new Map(entry ? [['cam', entry]] : []),
  };
  const p = createPresentation({
    state,
    services: {},
    parts: {
      selection: { getActiveRecord: () => record },
      model: {
        isVideoFeedCamera: (c) => ['hls', 'mp4', 'webm'].includes(c.feedType),
        isBrowserOverlayCamera: () => false,
        sectorAreaKm2: () => 1,
        currentViewContext: () => 'street:1:2',
      },
      geometry: { coverageNeighborCount: () => 0 },
      calibration: {
        normalizeCalibration: (c) => ({ ...c }),
        deriveCalBadge: () => 'raw-prior',
      },
      frames: {
        frameUrlFor: () => '/api/cctv/frame/cam',
        mediaUrlFor: () => '/m',
      },
    },
    source: {},
  });
  return { p, record };
}

test('LIVE ONLY: the panel gets no frame URL for a video or MJPEG camera', (t) => {
  const { p, record } = presentation(t, {
    projection: {
      mode: 'image',
      liveState: 'retrying',
      fallbackFromVideo: true,
      recovery: { nextAt: START + 12_000 },
    },
  });
  const camera = p.getPublicCameraState(record, 'cam');
  assert.equal(camera.frameUrl, '');
  assert.equal(camera.earlyFrameUrl, '');
  assert.equal(camera.liveOnly, true);
  assert.equal(camera.liveState, 'retrying');
  assert.equal(camera.liveRetryAt, START + 12_000);
  assert.equal(p.activeFeed().liveOnly, true);
  assert.equal(p.activeFeed().earlyFrameUrl, '');
});

test('LIVE ONLY: an MJPEG camera that is down keeps its live state', (t) => {
  const { p, record } = presentation(t, {
    camera: { feedType: 'mjpeg' },
    projection: {
      mjpeg: true,
      mode: 'image',
      liveState: 'retrying',
      mjpegRetryTimer: 1,
      recoveryNotBefore: START + 9000,
    },
  });
  const camera = p.getPublicCameraState(record, 'cam');
  assert.equal(camera.frameUrl, '');
  assert.equal(camera.liveState, 'retrying');
  assert.equal(camera.liveRetryAt, START + 9000);
});

test('LIVE ONLY off: frame URL and fields as before', (t) => {
  const { p, record } = presentation(t, {
    liveOnly: false,
    camera: { feedType: 'mjpeg' },
    projection: {
      mjpeg: true,
      mode: 'image',
      liveState: 'retrying',
      mjpegRetryTimer: 1,
      recoveryNotBefore: START + 9000,
    },
  });
  const camera = p.getPublicCameraState(record, 'cam');
  assert.equal(camera.frameUrl, '/api/cctv/frame/cam');
  assert.equal('liveOnly' in camera, false);
  assert.equal(camera.liveState, '');
  assert.equal(camera.liveRetryAt, null);
});

test('the summary never says SRC LIVE while the picture is not moving', (t) => {
  const { p } = presentation(t, {
    liveOnly: false,
    camera: { feedType: 'mjpeg', headingDeg: 0, lat: 1, lon: 2 },
    projection: { mjpeg: true, mode: 'image', liveState: 'retrying' },
    entry: { sourceKind: 'live', status: 'ok' },
  });
  assert.ok(!/SRC LIVE/.test(p.buildSummaryText()));
});

const LIVE_ONLY_CAMERA = {
  id: 'cam',
  feedType: 'hls',
  isVideo: false,
  liveOnly: true,
  browserMediaUrl: '',
  sourceKind: 'snapshot',
  sourceStatus: 'ok',
  frameKind: '',
  frameState: '',
};
const EMPTY = { hasFrame: false, loading: false, error: false };

test('LIVE ONLY panel words: CONNECTING, LIVE VIDEO, UNAVAILABLE, never a still', (t) => {
  const now = START;
  const say = (fields) => {
    const camera = { ...LIVE_ONLY_CAMERA, ...fields };
    const feed = presentCctvFeed(camera, true, EMPTY, now);
    const label =
      feed.label ?? presentCctvSourceBadge(camera, true, EMPTY).label;
    for (const text of [label, feed.placeholder, feed.note, feed.preview])
      assert.ok(
        !/SNAPSHOT|ACQUIRING|FRAME|LAST FRAME/.test(text),
        `${fields.liveState}: ${text}`,
      );
    return { ...feed, label };
  };
  let feed = say({ liveState: 'connecting' });
  assert.equal(feed.label, 'LIVE · CONNECTING');
  assert.equal(feed.placeholder, 'CONNECTING');
  feed = say({ liveState: '' });
  assert.equal(feed.placeholder, 'CONNECTING');
  feed = say({ liveState: 'retrying', liveRetryAt: now + 12_000 });
  assert.equal(feed.label, 'LIVE VIDEO UNAVAILABLE');
  assert.equal(feed.tone, 'bad');
  assert.equal(feed.placeholder, 'LIVE VIDEO UNAVAILABLE');
  assert.equal(feed.note, 'retrying in 12s');
  feed = say({ liveState: 'down' });
  assert.equal(feed.label, 'LIVE VIDEO UNAVAILABLE');
  assert.equal(feed.note, '');
  feed = say({ liveState: 'playing', isVideo: true, liveBehindMs: 6000 });
  assert.equal(feed.label, 'LIVE VIDEO');
  assert.equal(feed.note, 'shown 6 s behind');
  feed = say({ liveState: 'recovering', isVideo: true });
  assert.equal(feed.placeholder, 'RECONNECTING');
});

test('the word LIVE never stands over a still (an MJPEG row of kind live)', () => {
  const now = START;
  const camera = {
    id: 'tw',
    feedType: 'mjpeg',
    isVideo: false,
    browserMediaUrl: '',
    sourceKind: 'live',
    sourceStatus: 'ok',
    frameKind: '',
    frameState: '',
    liveState: '',
  };
  const frame = {
    hasFrame: true,
    loading: false,
    error: false,
    shownAt: now - 45_000,
    loadedAt: now - 4000,
  };
  const feed = presentCctvFeed(camera, true, frame, now);
  const label = feed.label ?? presentCctvSourceBadge(camera, true, frame).label;
  assert.ok(!/\bLIVE\b/.test(label), label);
  assert.equal(label, 'SNAPSHOT');
  // A still row whose kind is missing does not borrow LIVE either.
  const stale = presentCctvFeed(
    { ...camera, frameState: 'stale' },
    true,
    frame,
    now,
  );
  assert.ok(!/\bLIVE\b/.test(stale.label), stale.label);
});

function hover(t, liveOnly) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const record = { camera: { id: 'tw', feedType: 'mjpeg' } };
  const fetched = [];
  const state = {
    _enabled: true,
    _liveOnly: liveOnly,
    _viewer: { isDestroyed: () => false },
    _hoverLastPickAt: 0,
    _hoverCardId: null,
    _activeCameraId: 'other',
    _cardIds: new Set(),
    _recordById: new Map([['tw', record]]),
    _cardFetchPendingIds: new Set(),
    _cardFetchInFlightCount: 0,
  };
  const h = createHover({
    state,
    services: {},
    parts: {
      rendering: { pickCameraIdAt: () => 'tw' },
      model: {
        isBrowserOverlayCamera: () => false,
        isVideoFeedCamera: () => false,
      },
      cards: {
        pushAmbientCardEntries() {},
        ensureCardFrameSlot: () => ({}),
        fetchCardFrame: (r) => fetched.push(r.camera.id),
      },
    },
    source: {},
  });
  h.handleHoverMove({ x: 1, y: 1 });
  return { state, fetched };
}

test('LIVE ONLY: no hover card (and no still) over an MJPEG camera', (t) => {
  const { state, fetched } = hover(t, true);
  assert.equal(state._hoverCardId, null);
  assert.equal(fetched.length, 0);
});

test('LIVE ONLY off: the hover card over an MJPEG camera stays', (t) => {
  const { state } = hover(t, false);
  assert.equal(state._hoverCardId, 'tw');
});

function cardsOver(t, liveOnly) {
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: START,
  });
  const records = Array.from({ length: 6 }, (_, i) => ({
    camera: {
      id: `tw-${i}`,
      feedType: 'mjpeg',
      lat: 25.04 + i * 0.001,
      lon: 121.5,
    },
    position: { i },
  }));
  const state = {
    _enabled: true,
    _liveOnly: liveOnly,
    _viewer: { isDestroyed: () => false },
    _records: records,
    _viewRecords: records,
    _activeCameraId: null,
    _cardIds: new Set(),
    _cardGraceState: new Map(),
    _cardFrameSlots: new Map(),
    _hoverCardId: null,
    _geoLoading: false,
    _cctvOverlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  };
  const c = createCards({
    state,
    services: {},
    parts: {
      model: {
        eyePose: () => ({ lat: 25.04, lon: 121.5, height: 5000 }),
        haversineKm: () => 1,
        isVideoFeedCamera: () => false,
        isBrowserOverlayCamera: () => false,
      },
      rendering: {
        cardView: () => ({
          width: 1440,
          height: 900,
          screenOf: (p) => ({ x: 200 + p.i * 180, y: 300 + (p.i % 2) * 200 }),
        }),
      },
      frames: { frameUrlFor: () => '/api/cctv/frame/x' },
    },
    source: {},
  });
  try {
    c.refreshAmbientCards();
  } catch {
    // Publishing the entries needs more of the page than this test builds;
    // the selection (state._cardIds) is made before that.
  }
  return state;
}

test('LIVE ONLY: no still card on the map over MJPEG cameras', (t) => {
  assert.equal(cardsOver(t, true)._cardIds.size, 0);
});

test('LIVE ONLY off: MJPEG cameras get still cards as before', (t) => {
  assert.ok(cardsOver(t, false)._cardIds.size > 0);
});
