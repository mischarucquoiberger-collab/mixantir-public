// src/layers/cctv/presentation.feed.test.mjs
// C6: the layer says what the active camera shows (feed fields), and the quick
// read the panel's ticker uses agrees with the full camera state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPresentation, nextEarlyFrame } from './presentation.js';
import { parseHealthRow, STILL_SOURCE_KINDS } from './health.js';
import { NO_LIVE_CAMERA_NOTE } from './catalog.js';
import { presentCctvPanel } from '../../ui/cctvPresentation.js';

const NOW = 1_000_000;

function setup(t, { entry = null, camera = {}, projection = null } = {}) {
  const clock = { now: NOW };
  t.mock.method(Date, 'now', () => clock.now);
  const record = {
    camera: {
      id: 'cam',
      name: 'Cam',
      city: 'Austin',
      feedType: 'image',
      rangeM: 100,
      fovDeg: 60,
      lat: 1,
      lon: 2,
      headingDeg: 3,
      ...camera,
    },
    projection,
  };
  const selection = { getActiveRecord: () => record };
  const parts = {
    selection,
    model: {
      isVideoFeedCamera: (c) => ['hls', 'mp4', 'webm'].includes(c.feedType),
      sectorAreaKm2: () => 1,
      currentViewContext: () => 'street:1:2',
    },
    geometry: { coverageNeighborCount: () => 0 },
    calibration: {
      normalizeCalibration: (c) => ({ ...c }),
      deriveCalBadge: () => 'raw-prior',
    },
    frames: { frameUrlFor: () => '/f', mediaUrlFor: () => '/m' },
  };
  const state = {
    _enabled: true,
    _records: [record],
    _pickerRecords: [],
    _cardIds: new Set(),
    _coverageMode: 'on',
    _healthById: new Map(entry ? [['cam', entry]] : []),
  };
  const presentation = createPresentation({
    state,
    services: {},
    parts,
    source: {},
  });
  return { clock, record, state, selection, presentation, parts };
}

const STALE_ROW = {
  status: 'degraded',
  sourceKind: 'snapshot',
  label: 'P',
  message: 'Serving last snapshot; refresh failed',
  state: 'stale',
  staleReason: 'failed',
  frameAgeMs: 130_000,
  lastOkAt: NOW - 130_000,
  nextRetryAt: NOW + 20_000,
  failures: 2,
};

test("a still reports the server's frame state", (t) => {
  const entry = parseHealthRow(STALE_ROW, NOW, NOW);
  const { record, presentation } = setup(t, { entry });
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameKind, 'snapshot');
  assert.equal(camera.frameState, 'stale');
  assert.equal(camera.frameStaleReason, 'failed');
  assert.equal(camera.frameAt, 870000);
  assert.equal(camera.frameLastOkAt, 870000);
  assert.equal(camera.frameRetryAt, 1020000);
  assert.equal(camera.frameFailures, 2);
  assert.equal(camera.liveState, '');
  assert.equal(camera.liveRetryAt, null);
  assert.equal(camera.sourceKind, 'snapshot');
  assert.equal(camera.sourceStatus, 'degraded');
});

test('every still kind the health parser knows marks the still row', (t) => {
  assert.deepEqual([...STILL_SOURCE_KINDS].sort(), [
    'snapshot',
    'streetview',
    'synthetic',
  ]);
  for (const sourceKind of STILL_SOURCE_KINDS) {
    const entry = parseHealthRow({ ...STALE_ROW, sourceKind }, NOW, NOW);
    const { record, presentation } = setup(t, { entry });
    const camera = presentation.getPublicCameraState(record);
    assert.equal(camera.frameKind, sourceKind, sourceKind);
    assert.equal(camera.frameState, 'stale', sourceKind);
  }
});

test('a row written by the stream route says nothing about the still', (t) => {
  const entry = parseHealthRow(
    {
      status: 'degraded',
      sourceKind: 'fallback',
      state: 'offline',
      frameAgeMs: 5,
    },
    NOW,
    NOW,
  );
  const { record, presentation } = setup(t, {
    entry,
    camera: { feedType: 'hls' },
    projection: { mode: 'video', liveState: 'connecting' },
  });
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameKind, '');
  assert.equal(camera.frameState, '');
  assert.equal(camera.frameAt, null);
  assert.equal(camera.sourceKind, 'fallback');
  assert.equal(camera.isVideo, true);
  assert.equal(camera.liveState, 'connecting');
});

// Breaker must-fix 4: a video camera whose still stands in while its first
// session connects is a still to the panel, with the still's own row.
test('a still-first video camera is a still until its video plays', (t) => {
  const still = parseHealthRow(
    { sourceKind: 'snapshot', status: 'ok', state: 'live', frameAgeMs: 0 },
    NOW,
    NOW,
  );
  const entry = parseHealthRow(
    { sourceKind: 'hls', status: 'ok', state: 'live' },
    NOW + 1000,
    NOW + 1000,
    still,
  );
  const { record, presentation } = setup(t, {
    entry,
    camera: { feedType: 'hls', hasStill: true },
    projection: { mode: 'image', stillFirst: true, liveState: 'connecting' },
  });
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.isVideo, false);
  assert.equal(camera.liveState, 'connecting');
  assert.equal(camera.frameKind, 'snapshot');
  assert.equal(camera.frameState, 'live');
  assert.equal(presentation.activeFeed().frameKind, 'snapshot');
});

test('no row, no claim', (t) => {
  const { record, presentation } = setup(t);
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameState, '');
  assert.equal(camera.frameFailures, 0);
  assert.equal(camera.sourceStatus, 'unknown');
});

test('stills behind a failed stream keep their state while a stream attempt overwrites the row', (t) => {
  const first = parseHealthRow(
    { sourceKind: 'snapshot', status: 'ok', state: 'live', frameAgeMs: 2000 },
    NOW,
    NOW,
  );
  const entry = parseHealthRow(
    { sourceKind: 'fallback', status: 'degraded', state: 'offline' },
    NOW + 4000,
    NOW + 4000,
    first,
  );
  const { clock, record, presentation } = setup(t, {
    entry,
    camera: { feedType: 'hls' },
    projection: {
      mode: 'image',
      fallbackFromVideo: true,
      liveState: 'retrying',
      recovery: { nextAt: 123 },
    },
  });
  clock.now = NOW + 5000;
  let camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameKind, 'snapshot');
  assert.equal(camera.frameState, 'live');
  assert.equal(camera.frameAt, 998000);
  assert.equal(camera.sourceKind, 'fallback');
  assert.equal(camera.isVideo, false);
  assert.equal(camera.liveState, 'retrying');
  assert.equal(camera.liveRetryAt, 123);
  clock.now = NOW + 30_000;
  camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameState, 'live');
  clock.now = NOW + 30_001;
  camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameState, '');

  clock.now = NOW + 5000;
  record.projection = { mode: 'video', liveState: 'playing' };
  camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameState, '');
});

test('the quick read agrees with the full state', (t) => {
  const entry = parseHealthRow(STALE_ROW, NOW, NOW);
  const { record, state, selection, presentation } = setup(t, { entry });
  const feed = presentation.activeFeed();
  assert.deepEqual(Object.keys(feed), [
    'id',
    'sourceKind',
    'sourceStatus',
    'sourceMessage',
    'sourceLabel',
    'frameKind',
    'frameState',
    'frameStaleReason',
    'frameAt',
    'frameLastOkAt',
    'frameRetryAt',
    'frameFailures',
    'pictureAt',
    'pictureAgeSource',
    'periodMs',
    'nextDueAt',
    'liveState',
    'liveRetryAt',
    'liveBehindMs',
    'earlyFrameUrl',
  ]);
  assert.equal(feed.id, 'cam');
  const camera = presentation.getPublicCameraState(record);
  for (const key of Object.keys(feed)) {
    if (key === 'id') continue;
    assert.deepEqual(feed[key], camera[key], key);
  }
  state._enabled = false;
  assert.equal(presentation.activeFeed(), null);
  state._enabled = true;
  selection.getActiveRecord = () => null;
  assert.equal(presentation.activeFeed(), null);
});

// Contract C3: the picture's own age, the camera's rhythm and when the next
// picture is due, from /api/cctv/health (pictureAgeMs, pictureAgeSource,
// periodMs; nextDueMs when the server sends it).
test("a still carries its picture's own age and rhythm", (t) => {
  const row = {
    sourceKind: 'snapshot',
    status: 'ok',
    state: 'live',
    frameAgeMs: 4000,
    pictureAgeMs: 326_000,
    pictureAgeSource: 'last-modified',
    periodMs: 300_000,
  };
  const entry = parseHealthRow(row, NOW, NOW);
  const { record, presentation } = setup(t, { entry });
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameAt, NOW - 4000);
  assert.equal(camera.pictureAt, NOW - 326_000);
  assert.equal(camera.pictureAgeSource, 'last-modified');
  assert.equal(camera.periodMs, 300_000);
  // Due when the rhythm says: 326 s old with a 300 s rhythm is overdue.
  assert.equal(camera.nextDueAt, NOW - 26_000);
  const told = parseHealthRow({ ...row, nextDueMs: 9000 }, NOW, NOW);
  assert.equal(told.still.nextDueAt, NOW + 9000);
});

test('an older server sends no picture facts: none are made up', (t) => {
  const entry = parseHealthRow(
    { sourceKind: 'snapshot', status: 'ok', state: 'live', frameAgeMs: 4000 },
    NOW,
    NOW,
  );
  const { record, presentation } = setup(t, { entry });
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.frameAt, NOW - 4000);
  assert.equal(camera.pictureAt, null);
  assert.equal(camera.pictureAgeSource, '');
  assert.equal(camera.periodMs, null);
  assert.equal(camera.nextDueAt, null);
});

test('odd picture facts read as not known', () => {
  const entry = parseHealthRow(
    {
      sourceKind: 'snapshot',
      state: 'live',
      pictureAgeMs: -5,
      pictureAgeSource: 'guess',
      periodMs: 0,
      nextDueMs: 'soon',
    },
    NOW,
    NOW,
  );
  assert.equal(entry.still.pictureAt, null);
  assert.equal(entry.still.pictureAgeSource, '');
  assert.equal(entry.still.periodMs, null);
  assert.equal(entry.still.nextDueAt, null);
  const unknown = parseHealthRow(
    { sourceKind: 'snapshot', state: 'live', pictureAgeSource: 'UNKNOWN' },
    NOW,
    NOW,
  );
  assert.equal(unknown.still.pictureAgeSource, 'unknown');
});

test('playing video says how far behind it is when the player knows', (t) => {
  const { record, presentation } = setup(t, {
    camera: { feedType: 'hls' },
    projection: { mode: 'video', liveState: 'playing', liveBehindMs: 14_000 },
  });
  assert.equal(presentation.getPublicCameraState(record).liveBehindMs, 14_000);
  assert.equal(presentation.activeFeed().liveBehindMs, 14_000);
  record.projection = { mode: 'video', liveState: 'playing' };
  assert.equal(presentation.getPublicCameraState(record).liveBehindMs, null);
  record.projection = { mode: 'video', liveBehindMs: Number.NaN };
  assert.equal(presentation.getPublicCameraState(record).liveBehindMs, null);
});

// Design task 5: the active camera asks for its next picture 1.5 s after it is
// due when that is sooner than its normal interval, never sooner than 2 s
// after the last answer, once per picture.
test('the early request: due + 1.5 s, at least 2 s after the answer, once per picture', () => {
  const C = 10_000;
  // The last answer came just after a normal request (NOW is on a tick).
  const row = {
    pictureAt: NOW - 296_000,
    nextDueAt: NOW + 4000,
    frameAt: NOW + 500,
  };
  // Not yet time.
  assert.equal(nextEarlyFrame(null, row, NOW + 5499, C), null);
  const early = nextEarlyFrame(null, row, NOW + 5500, C);
  assert.deepEqual(early, { key: NOW - 296_000, at: NOW + 5500 });
  // Fired once for this picture (a health read moves pictureAt a few ms).
  const again = { ...row, pictureAt: NOW - 295_990, frameAt: NOW + 5600 };
  assert.equal(nextEarlyFrame(early, again, NOW + 9000, C), early);
  // Overdue: 2 s after the last answer, not at once.
  const overdue = {
    pictureAt: NOW - 400_000,
    nextDueAt: NOW - 100_000,
    frameAt: NOW + 100,
  };
  assert.equal(nextEarlyFrame(null, overdue, NOW + 2099, C), null);
  assert.equal(nextEarlyFrame(null, overdue, NOW + 2100, C).at, NOW + 2100);
  // The server fetched before the page's own last request (NOW): the early
  // request still counts from the page's request.
  assert.equal(
    nextEarlyFrame(null, { ...row, frameAt: NOW - 500 }, NOW + 5500, C).at,
    NOW + 5500,
  );
  // Due + 1.5 s only after the next normal request: the normal interval stays.
  const later = { ...row, nextDueAt: NOW + 9000 };
  assert.equal(nextEarlyFrame(null, later, NOW + 9999, C), null);
  // Nothing known, nothing scheduled.
  assert.equal(nextEarlyFrame(null, { frameAt: NOW }, NOW + 5000, C), null);
  assert.equal(nextEarlyFrame(null, null, NOW + 5000, C), null);
});

// Breaker should-fix 9: while the server answers from its held picture its
// fetch time stands still, so the early request counts from the page's own
// last request (the normal ticks, or the last early request).
test('the early request counts from the page, not the server fetch', () => {
  const C = 10_000;
  const F = NOW + 500;
  const run = (row, untilMs) => {
    let early = null;
    const made = [];
    for (let now = F; now <= F + untilMs; now += 250) {
      const next = nextEarlyFrame(early, row, now, C);
      if (next !== early && next) made.push(next.at - F);
      early = next;
    }
    return made;
  };
  // A picture due 100 s after the fetch: asked once, 1.5 s after it is due.
  assert.deepEqual(
    run(
      { pictureAt: F - 200_000, nextDueAt: F + 100_000, frameAt: F },
      130_000,
    ),
    [101_500],
  );
  // Due 4 s after the fetch: asked 5.5 s after it.
  assert.deepEqual(
    run({ pictureAt: F - 296_000, nextDueAt: F + 4000, frameAt: F }, 30_000),
    [5500],
  );
  // Due 1 s after a normal request: 2 s after that request, not sooner.
  assert.deepEqual(
    run({ pictureAt: F - 99_000, nextDueAt: NOW + 50_000, frameAt: F }, 60_000),
    [NOW + 52_000 - F],
  );
});

test('the active still gets an early frame URL once its next picture is due', (t) => {
  const row = {
    sourceKind: 'snapshot',
    status: 'ok',
    state: 'live',
    frameAgeMs: 0,
    pictureAgeMs: 296_500,
    pictureAgeSource: 'last-modified',
    periodMs: 300_000,
  };
  // Read 0.5 s after a normal request: the picture is due at NOW + 4 s.
  const entry = parseHealthRow(row, NOW + 500, NOW + 500);
  const { clock, record, presentation, parts } = setup(t, { entry });
  parts.frames.frameUrlFor = (camera, refreshMs, phaseMs = 0) =>
    `/f?${refreshMs}&${phaseMs}`;
  assert.equal(presentation.activeFeed().earlyFrameUrl, '');
  assert.equal(
    presentation.getPublicCameraState(record).frameUrl,
    '/f?10000&0',
  );
  clock.now = NOW + 5499;
  assert.equal(presentation.activeFeed().earlyFrameUrl, '');
  clock.now = NOW + 5500;
  const feed = presentation.activeFeed();
  assert.equal(record.frameEarly.at, NOW + 5500);
  assert.equal(feed.earlyFrameUrl, `/f?10000&${NOW + 5500}`);
  const camera = presentation.getPublicCameraState(record);
  assert.equal(camera.earlyFrameUrl, feed.earlyFrameUrl);
  // The normal URL is the same one, so the next notification asks nothing more.
  assert.equal(camera.frameUrl, feed.earlyFrameUrl);
  // A provider minimum above the normal interval (Ottawa, floored packs):
  // no early request ever.
  record.frameEarly = null;
  record.camera.frameRefreshMs = 60_000;
  assert.equal(presentation.activeFeed().earlyFrameUrl, '');
  assert.equal(record.frameEarly, null);
});

// A multipart MJPEG camera (Taiwan) is live video while its stream plays,
// and a still (with the still's own words) while it does not.
test('an mjpeg camera is live video only while its stream plays', async (t) => {
  const { presentCctvFeed } = await import('../../ui/cctvFrames.js');
  const { record, presentation } = setup(t, {
    camera: { feedType: 'mjpeg' },
    projection: { mode: 'mjpeg', mjpeg: true, liveState: 'playing' },
  });
  const playing = presentation.getPublicCameraState(record);
  assert.equal(playing.isVideo, true);
  assert.equal(playing.liveState, 'playing');
  assert.equal(presentation.activeFeed().liveState, 'playing');
  const badge = presentCctvFeed(playing, true, {});
  assert.equal(badge.label, 'LIVE VIDEO');
  assert.equal(badge.tone, 'live');
  for (const projection of [
    { mode: 'mjpeg', mjpeg: true, liveState: 'connecting' },
    { mode: 'image', mjpeg: true, liveState: 'retrying' },
  ]) {
    record.projection = projection;
    const still = presentation.getPublicCameraState(record);
    assert.equal(still.isVideo, false, projection.liveState);
    assert.equal(still.liveState, '', projection.liveState);
    assert.equal(presentation.activeFeed().liveState, '');
    assert.notEqual(
      presentCctvFeed(still, true, { hasFrame: true }).label,
      'LIVE VIDEO',
    );
  }
});

// Bug pass 2026-11-30 (viewer lens): LIVE ONLY switched off (a still was
// asked, so the server's row became the snapshot's) and on again. While
// LIVE ONLY holds for a video camera no snapshot word shows: the meta line
// and SRC word the video path, though the server's row stays the still's.
const SNAPSHOT_ROW = {
  status: 'ok',
  sourceKind: 'snapshot',
  label: 'Caltrans',
  message: 'Upstream snapshot active',
};

function snapshotRowWords(t, liveOnly) {
  const entry = parseHealthRow(SNAPSHOT_ROW, NOW, NOW);
  const { record, state, presentation } = setup(t, {
    entry,
    camera: { feedType: 'hls', provider: 'Caltrans', sourceKind: 'caltrans' },
    projection: { liveState: 'connecting' },
  });
  state._liveOnly = liveOnly;
  const camera = presentation.getPublicCameraState(record);
  const view = presentCctvPanel(
    { activeCamera: camera, activeCameraId: 'cam', count: 1 },
    true,
  );
  return {
    camera,
    feed: presentation.activeFeed(),
    meta: view.meta,
    summary: presentation.buildSummaryText(),
  };
}

test('LIVE ONLY on: a video camera with a snapshot row shows no snapshot word in the meta line or SRC', (t) => {
  const { camera, feed, meta, summary } = snapshotRowWords(t, true);
  assert.equal(camera.liveOnly, true);
  assert.doesNotMatch(meta, /snapshot/i);
  assert.match(meta, /Caltrans/);
  assert.doesNotMatch(summary, /SNAPSHOT/);
  assert.match(summary, /SRC HLS/);
  for (const fields of [camera, feed]) {
    assert.equal(fields.sourceMessage, '');
    assert.equal(fields.sourceKind, 'caltrans');
  }
});

test('LIVE ONLY off: the same row keeps its snapshot words', (t) => {
  const { camera, meta, summary } = snapshotRowWords(t, false);
  assert.equal(camera.liveOnly, undefined);
  assert.match(meta, /Upstream snapshot active/);
  assert.match(summary, /SRC SNAPSHOT/);
  assert.equal(camera.sourceKind, 'snapshot');
});

// Bug pass 2026-11-30 (viewer lens, nit): with LIVE ONLY on and no camera on
// air the summary says what the note says, not "No cameras available in
// catalog.".
test('an empty live list: the summary says NO LIVE CAMERA ON AIR like its note', (t) => {
  const { state, selection, presentation } = setup(t);
  selection.getActiveRecord = () => null;
  state._records = [];
  state._liveOnly = true;
  state._packNotes = Object.freeze([NO_LIVE_CAMERA_NOTE]);
  assert.equal(presentation.buildSummaryText(), 'NO LIVE CAMERA ON AIR');
  // A list that is empty for another reason keeps the catalog sentence.
  state._packNotes = Object.freeze([]);
  assert.equal(
    presentation.buildSummaryText(),
    'No cameras available in catalog.',
  );
});

// Fixer report (lane motion): an empty live list the server has not finished
// checking says the CHECKING words in the summary too, like its note and the
// meta line (SPEC 22.14).
test('an empty live list not yet checked: the summary says CHECKING WHICH CAMERAS ARE ON AIR', (t) => {
  const { state, selection, presentation } = setup(t);
  selection.getActiveRecord = () => null;
  state._records = [];
  state._liveOnly = true;
  state._packNotes = Object.freeze([]);
  state._liveCensus = { ready: false, complete: false };
  assert.equal(
    presentation.buildSummaryText(),
    'CHECKING WHICH CAMERAS ARE ON AIR',
  );
  // Checked and empty: the note's words again.
  state._liveCensus = { ready: true, complete: true };
  state._packNotes = Object.freeze([NO_LIVE_CAMERA_NOTE]);
  assert.equal(presentation.buildSummaryText(), 'NO LIVE CAMERA ON AIR');
  // LIVE ONLY off: no live words.
  state._liveOnly = false;
  state._liveCensus = { ready: false, complete: false };
  state._packNotes = Object.freeze([]);
  assert.equal(
    presentation.buildSummaryText(),
    'No cameras available in catalog.',
  );
});
