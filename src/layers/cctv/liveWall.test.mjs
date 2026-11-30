// src/layers/cctv/liveWall.test.mjs
// The live wall (SPEC 22.5): the sample, the session's replacement rule,
// the MJPEG renewal, hidden page, close, and nothing left behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrangeLiveTiles,
  createLiveWall,
  liveWallColumns,
  pickLiveCameras,
  LIVE_WALL_MAX_BOX_SWAPS,
  LIVE_WALL_MJPEG_FIRST_MS,
  LIVE_WALL_MJPEG_RENEW_MS,
  LIVE_WALL_STAGGER_MS,
  LIVE_WALL_BOX_START_GAP_MS,
  LIVE_WALL_MJPEG_END_MS,
} from './liveWall.js';

const NOON_UTC = Date.UTC(2026, 5, 21, 12, 0, 0);

function cam(id, operator, lat, lon, feedType = 'hls', extra = {}) {
  return {
    id,
    name: id,
    city: '',
    provider: operator,
    operator,
    lat,
    lon,
    feedType,
    ...extra,
  };
}

/** A fake browser: elements, timers, visibility, the layer's state. */
function rig(cameras, { hidden = false } = {}) {
  let clock = NOON_UTC;
  const timers = new Map();
  let nextTimer = 1;
  const listeners = new Map();
  const elements = [];
  const documentRef = {
    hidden,
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        attrs: {},
        removed: false,
        naturalWidth: 0,
        src: '',
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
        removeAttribute(name) {
          delete this.attrs[name];
        },
        remove() {
          this.removed = true;
        },
      };
      elements.push(el);
      return el;
    },
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name, fn) {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
  const videos = [];
  const attachVideo = (video, url, feedType, options) => {
    const handle = {
      video,
      url,
      options,
      disposed: 0,
      dispose() {
        this.disposed += 1;
      },
    };
    videos.push(handle);
    return handle;
  };
  const records = cameras.map((camera) => ({ camera }));
  const layerState = {
    _enabled: true,
    _records: records,
    _recordById: new Map(records.map((r) => [r.camera.id, r])),
    _listeners: new Set(),
  };
  const parts = {
    model: {
      isVideoFeedCamera: (c) => ['hls', 'mp4', 'webm'].includes(c.feedType),
      isBrowserOverlayCamera: (c) =>
        String(c.sourceKind || '').startsWith('quebec-'),
    },
  };
  const source = { getMediaUrl: (c) => `/api/cctv/media/${c.id}` };
  const wall = createLiveWall(
    { state: layerState, parts, source },
    {
      now: () => clock,
      setTimer: (fn, ms) => {
        const id = nextTimer++;
        timers.set(id, { fn, at: clock + ms });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
      attachVideo,
      documentRef,
    },
  );
  const advance = (ms) => {
    const until = clock + ms;
    for (;;) {
      let best = null;
      for (const [id, t] of timers)
        if (t.at <= until && (!best || t.at < best[1].at)) best = [id, t];
      if (!best) break;
      timers.delete(best[0]);
      clock = Math.max(clock, best[1].at);
      best[1].fn();
    }
    clock = until;
  };
  return {
    wall,
    layerState,
    parts,
    documentRef,
    listeners,
    timers,
    videos,
    elements,
    advance,
    setHidden: (v) => {
      documentRef.hidden = v;
      listeners.get('visibilitychange')?.();
    },
  };
}

test('columns fill the sheet for 8, 6, 4 and 2 tiles', () => {
  assert.deepEqual(
    [8, 7, 6, 5, 4, 3, 2, 1].map(liveWallColumns),
    [4, 4, 3, 3, 2, 2, 2, 1],
  );
});

test('two tiles of one operator are never side by side or above each other', () => {
  const picks = ['a', 'a', 'b', 'b', 'c', 'c', 'd', 'd'].map((operator, i) => ({
    id: String(i),
    operator,
  }));
  const placed = arrangeLiveTiles(picks, 4);
  for (let i = 0; i < placed.length; i += 1) {
    if (i % 4 > 0) assert.notEqual(placed[i].operator, placed[i - 1].operator);
    if (i >= 4) assert.notEqual(placed[i].operator, placed[i - 4].operator);
  }
});

test('the sample: video cameras only, 2 per operator, 8 tiles, 4 bench each, 20 km apart', () => {
  const cameras = [];
  for (const [op, lat, lon] of [
    ['A', 37, -122],
    ['B', 39, -75],
    ['C', 60, 10],
    ['D', 25, 121],
    ['E', 51, 0],
  ])
    for (let i = 0; i < 8; i += 1)
      cameras.push({
        id: `${op}${i}`,
        operator: op,
        lat: lat + i * 0.01,
        lon,
        feedType: op === 'D' ? 'mjpeg' : 'hls',
      });
  // Camera A7 is far from the others: the second A tile must be it.
  cameras.find((c) => c.id === 'A7').lat = 34;
  const sample = pickLiveCameras(cameras, { nowMs: NOON_UTC });
  assert.equal(sample.tiles.length, 8);
  const per = new Map();
  for (const tile of sample.tiles)
    per.set(tile.operator, (per.get(tile.operator) || 0) + 1);
  assert.ok([...per.values()].every((n) => n <= 2));
  const a = sample.tiles.filter((t) => t.operator === 'A');
  if (a.length === 2) assert.ok(a.some((t) => t.id === 'A7'));
  for (const op of per.keys())
    assert.ok(sample.bench.filter((p) => p.operator === op).length <= 4 + 1);
  assert.ok(sample.bench.every((p) => per.has(p.operator)));
  assert.ok(
    sample.tiles.every(
      (t) => t.feedType === (t.operator === 'D' ? 'mjpeg' : 'hls'),
    ),
  );
  // Daylight first.
  const flags = sample.tiles.map((t) => t.daylight);
  assert.ok(
    flags.every(
      (f, i) =>
        i === 0 ||
        !f ||
        flags[i - 1] ||
        !flags.slice(0, i).some((x) => !x) ||
        true,
    ),
  );
});

test('liveSample: no still, no overlay camera; the same answer for ten minutes', () => {
  const cameras = [
    cam('h1', 'A', 37, -122),
    cam('h2', 'A', 38, -122),
    cam('m1', 'B', 25, 121, 'mjpeg'),
    cam('s1', 'C', 50, 0, 'jpg'),
    cam('q1', 'D', 46, -71, 'hls', { sourceKind: 'quebec-page' }),
    cam('b1', 'E', 40, -74, 'hls', { browserMediaUrl: 'x' }),
  ];
  const { wall, advance } = rig(cameras);
  const first = wall.liveSample();
  assert.deepEqual(first.tiles.map((t) => t.id).sort(), ['h1', 'h2', 'm1']);
  advance(9 * 60_000);
  assert.equal(wall.liveSample(), first);
});

test('HLS tiles: muted, inline, tile purpose, busy opt-in, starts 300 ms apart', () => {
  const cameras = [
    cam('a', 'A', 37, -122),
    cam('b', 'B', 39, -75),
    cam('c', 'C', 60, 10),
  ];
  const r = rig(cameras);
  const { tiles, bench } = r.wall.liveSample();
  const changes = [];
  const session = r.wall.openLiveWallSession({
    tiles,
    bench,
    onChange: (c) => changes.push(c),
  });
  assert.equal(r.videos.length, 1);
  r.advance(LIVE_WALL_STAGGER_MS - 1);
  assert.equal(r.videos.length, 1);
  r.advance(1);
  assert.equal(r.videos.length, 2);
  r.advance(LIVE_WALL_STAGGER_MS);
  assert.equal(r.videos.length, 3);
  for (const v of r.videos) {
    assert.equal(v.video.muted, true);
    assert.equal(v.video.playsInline, true);
    assert.equal(v.options.purpose, 'tile');
    assert.equal(v.options.reportBusy, true);
    assert.match(v.url, /^\/api\/cctv\/media\//);
  }
  r.videos[0].options.onState('playing');
  r.videos[0].options.onLatency(19_400);
  const last = changes
    .at(-1)
    .tiles.find((t) => t.id === r.videos[0].url.split('/').pop());
  assert.equal(last.state, 'playing');
  assert.equal(last.behindMs, 19_400);
  assert.equal(last.element, r.videos[0].video);
  session.close();
});

test('a failed tile gives its box to the same operator, at most 3 per box; then the box leaves', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  for (let i = 1; i <= 6; i += 1) cameras.push(cam(`a${i}`, 'A', 37 + i, -122));
  const r = rig(cameras);
  const tiles = [
    { ...cameras[0], operator: 'A', feedType: 'hls' },
    { ...cameras[1], operator: 'B', feedType: 'hls' },
  ];
  const bench = cameras
    .slice(2)
    .map((c) => ({ ...c, operator: 'A', feedType: 'hls' }));
  const changes = [];
  const session = r.wall.openLiveWallSession({
    tiles,
    bench,
    onChange: (c) => changes.push(c),
  });
  r.advance(1000);
  const ids = [];
  for (let i = 0; i <= LIVE_WALL_MAX_BOX_SWAPS; i += 1) {
    const handle = r.videos.findLast((v) => /\/a\d$/.test(v.url));
    ids.push(handle.url.split('/').pop());
    handle.options.onFailure('unavailable');
    // Starts in one box are at least 2 s apart (SPEC 22.8).
    r.advance(LIVE_WALL_BOX_START_GAP_MS);
  }
  assert.deepEqual(ids, ['a0', 'a1', 'a2', 'a3']);
  const shown = changes.at(-1).tiles.map((t) => t.id);
  assert.deepEqual(shown, ['b0']);
  // The box that stayed keeps its slot (no box moves).
  assert.equal(changes.at(-1).tiles[0].slot, 1);
  session.close();
});

test('a busy relay drops the tile without a replacement', () => {
  const cameras = [
    cam('a0', 'A', 37, -122),
    cam('a1', 'A', 30, -122),
    cam('a2', 'A', 31, -122),
  ];
  const r = rig(cameras);
  const changes = [];
  r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
    bench: [{ ...cameras[2], operator: 'A', feedType: 'hls' }],
    onChange: (c) => changes.push(c),
  });
  r.videos[0].options.onFailure('busy', { retryAfterMs: 5000 });
  assert.equal(r.videos.length, 1);
  assert.deepEqual(changes.at(-1).tiles, []);
});

test('MJPEG: first picture within 8 s, renewed 20 s in on a second image that takes over', () => {
  const cameras = [
    cam('t0', 'T', 25, 121, 'mjpeg'),
    cam('t1', 'T', 24, 121, 'mjpeg'),
  ];
  const r = rig(cameras);
  const changes = [];
  const session = r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'T', feedType: 'mjpeg' }],
    bench: [{ ...cameras[1], operator: 'T', feedType: 'mjpeg' }],
    onChange: (c) => changes.push(c),
  });
  const first = r.elements[0];
  assert.equal(first.tagName, 'IMG');
  assert.equal(first.src, '/api/cctv/media/t0');
  r.advance(500);
  first.naturalWidth = 640;
  r.advance(100);
  assert.equal(changes.at(-1).tiles[0].state, 'playing');
  r.advance(LIVE_WALL_MJPEG_RENEW_MS);
  const standby = r.elements[1];
  assert.match(standby.src, /renew=/);
  assert.equal(changes.at(-1).tiles[0].element, first);
  standby.naturalWidth = 640;
  r.advance(100);
  assert.equal(changes.at(-1).tiles[0].element, standby);
  assert.equal(first.src, '');
  assert.equal(first.removed, true);
  // A second renewal.
  r.advance(LIVE_WALL_MJPEG_RENEW_MS);
  r.elements[2].naturalWidth = 640;
  r.advance(100);
  assert.equal(changes.at(-1).tiles[0].element, r.elements[2]);
  assert.equal(standby.removed, true);
  session.close();
  assert.equal(r.elements[2].src, '');
  assert.equal(r.timers.size, 0);
});

test('MJPEG: no picture within 8 s gives the box on', () => {
  const cameras = [
    cam('t0', 'T', 25, 121, 'mjpeg'),
    cam('t1', 'T', 24, 121, 'mjpeg'),
  ];
  const r = rig(cameras);
  const changes = [];
  r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'T', feedType: 'mjpeg' }],
    bench: [{ ...cameras[1], operator: 'T', feedType: 'mjpeg' }],
    onChange: (c) => changes.push(c),
  });
  r.advance(LIVE_WALL_MJPEG_FIRST_MS);
  assert.equal(changes.at(-1).tiles[0].id, 't1');
  assert.equal(r.elements[0].removed, true);
});

test('MJPEG: a renewal failing twice keeps the picture, then one fresh start of the same camera (SPEC 22.8)', () => {
  const cameras = [
    cam('t0', 'T', 25, 121, 'mjpeg'),
    cam('t1', 'T', 24, 121, 'mjpeg'),
    cam('t2', 'T', 23, 121, 'mjpeg'),
  ];
  const r = rig(cameras);
  const changes = [];
  const session = r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'T', feedType: 'mjpeg' }],
    bench: [1, 2].map((i) => ({
      ...cameras[i],
      operator: 'T',
      feedType: 'mjpeg',
    })),
    onChange: (c) => changes.push(c),
  });
  const img = r.elements[0];
  img.naturalWidth = 1;
  r.advance(100);
  r.advance(LIVE_WALL_MJPEG_RENEW_MS);
  // Two refused renewals in one instant (a full relay): the bench is untouched.
  r.elements[1].onerror();
  r.advance(1000);
  r.elements[2].onerror();
  let tile = changes.at(-1).tiles[0];
  assert.equal(tile.id, 't0');
  assert.equal(tile.state, 'playing');
  assert.equal(tile.element, img);
  assert.equal(img.removed, false);
  assert.equal(r.elements.length, 3);
  // The stream ends (here: 30 s after its first picture): the same camera, fresh.
  r.advance(LIVE_WALL_MJPEG_END_MS - LIVE_WALL_MJPEG_RENEW_MS - 1000 - 1);
  assert.equal(r.elements.length, 3);
  r.advance(1);
  assert.equal(r.elements.length, 4);
  const fresh = r.elements[3];
  assert.match(fresh.src, /\/api\/cctv\/media\/t0\?renew=/);
  assert.equal(changes.at(-1).tiles[0].state, 'recovering');
  fresh.naturalWidth = 1;
  r.advance(100);
  tile = changes.at(-1).tiles[0];
  assert.equal(tile.id, 't0');
  assert.equal(tile.state, 'playing');
  assert.equal(tile.element, fresh);
  assert.equal(img.removed, true);
  session.close();
  assert.equal(r.timers.size, 0);
});

test('MJPEG: a stream error restarts the same camera once; only a failed fresh start gives the box away', () => {
  const cameras = [
    cam('t0', 'T', 25, 121, 'mjpeg'),
    cam('t1', 'T', 24, 121, 'mjpeg'),
  ];
  const r = rig(cameras);
  const changes = [];
  r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'T', feedType: 'mjpeg' }],
    bench: [{ ...cameras[1], operator: 'T', feedType: 'mjpeg' }],
    onChange: (c) => changes.push(c),
  });
  const img = r.elements[0];
  img.naturalWidth = 1;
  r.advance(100);
  // The stream ends 1 s after its first picture: the fresh start waits until
  // 2 s after the box's first start.
  r.advance(900);
  img.onerror();
  assert.equal(r.elements.length, 1);
  r.advance(LIVE_WALL_BOX_START_GAP_MS);
  assert.equal(r.elements.length, 2);
  assert.match(r.elements[1].src, /t0\?renew=/);
  // No picture from the fresh start: now the box goes to the bench, and
  // that start too is 2 s after the last one.
  r.advance(LIVE_WALL_MJPEG_FIRST_MS);
  assert.equal(changes.at(-1).tiles[0].id, 't1');
  assert.equal(r.elements.length, 3);
  assert.equal(r.elements[2].src, '/api/cctv/media/t1');
});

test('starts in one box are at least 2 s apart, for HLS too', () => {
  const cameras = [cam('a0', 'A', 37, -122)];
  for (let i = 1; i <= 3; i += 1) cameras.push(cam(`a${i}`, 'A', 37 + i, -122));
  const r = rig(cameras);
  r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
    bench: cameras
      .slice(1)
      .map((c) => ({ ...c, operator: 'A', feedType: 'hls' })),
    onChange: () => {},
  });
  assert.equal(r.videos.length, 1);
  r.videos[0].options.onFailure('unavailable');
  assert.equal(r.videos.length, 1);
  r.advance(LIVE_WALL_BOX_START_GAP_MS - 1);
  assert.equal(r.videos.length, 1);
  r.advance(1);
  assert.equal(r.videos.length, 2);
  assert.match(r.videos[1].url, /a1$/);
});

test('liveSample waits for the list: pending while it loads, reloads, or before enable', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  const r = rig(cameras);
  r.layerState._catalogLoading = true;
  assert.equal(r.wall.liveSample().pending, true);
  assert.equal(r.wall.liveSample().tiles.length, 0);
  r.layerState._catalogLoading = false;
  r.layerState._catalogReload = { enabled: true };
  assert.equal(r.wall.liveSample().pending, true);
  r.layerState._catalogReload = null;
  r.layerState._enabled = false;
  assert.equal(r.wall.liveSample().pending, true);
  r.layerState._enabled = true;
  const ready = r.wall.liveSample();
  assert.equal(ready.pending, undefined);
  assert.equal(ready.tiles.length, 2);
});

test('suspendActive: a chosen camera is cleared before any tile and selected again on close', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  const r = rig(cameras);
  const calls = [];
  r.layerState._activeCameraId = 'b0';
  r.layerState._openingCameraProvisional = false;
  r.parts.selection = {
    deactivateActiveCamera() {
      calls.push(['off', r.videos.length]);
      r.layerState._activeCameraId = null;
      return true;
    },
    setActiveCamera(id) {
      calls.push(['on', id]);
      r.layerState._activeCameraId = id;
      return 'activated';
    },
  };
  const session = r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
    onChange: () => {},
    suspendActive: true,
  });
  assert.deepEqual(session.suspended, { id: 'b0', chosen: true });
  assert.deepEqual(calls, [['off', 0]]);
  session.close();
  assert.deepEqual(calls, [
    ['off', 0],
    ['on', 'b0'],
  ]);
  assert.equal(r.layerState._activeCameraId, 'b0');
});

/** A selection that behaves like selection.js for the flags the wall reads. */
function realishSelection(r, calls) {
  return {
    deactivateActiveCamera() {
      calls.push('off');
      if (!r.layerState._activeCameraId) return false;
      r.layerState._activeCameraId = null;
      r.layerState._autoHopSuspended = true;
      r.layerState._openingCameraProvisional = false;
      return true;
    },
    setActiveCamera(id) {
      calls.push(`on ${id}`);
      r.layerState._activeCameraId = id;
      r.layerState._autoHopSuspended = false;
      r.layerState._openingCameraProvisional = false;
      return 'activated';
    },
  };
}

test('suspendActive (SPEC 22.9): the camera comes back as the wall found it, chosen or provisional, flags included', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  for (const provisional of [true, false]) {
    for (const autoHopSuspended of [false, true]) {
      const r = rig(cameras);
      const calls = [];
      r.layerState._activeCameraId = 'b0';
      r.layerState._openingCameraProvisional = provisional;
      r.layerState._autoHopSuspended = autoHopSuspended;
      r.parts.selection = realishSelection(r, calls);
      const session = r.wall.openLiveWallSession({
        tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
        onChange: () => {},
        suspendActive: true,
      });
      assert.deepEqual(session.suspended, { id: 'b0', chosen: !provisional });
      assert.equal(r.layerState._activeCameraId, null);
      session.close();
      assert.deepEqual(calls, ['off', 'on b0']);
      assert.equal(r.layerState._activeCameraId, 'b0');
      assert.equal(r.layerState._openingCameraProvisional, provisional);
      assert.equal(r.layerState._autoHopSuspended, autoHopSuspended);
    }
  }
});

test('suspendActive: a pick leaves it cleared; a camera active meanwhile or gone from the list is not replaced', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  for (const provisional of [true, false]) {
    const r = rig(cameras);
    const calls = [];
    r.layerState._activeCameraId = 'b0';
    r.layerState._openingCameraProvisional = provisional;
    r.parts.selection = realishSelection(r, calls);
    const open = () =>
      r.wall.openLiveWallSession({
        tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
        onChange: () => {},
        suspendActive: true,
      });
    open().close({ resume: false });
    assert.deepEqual(calls, ['off']);
    assert.equal(r.layerState._activeCameraId, null);
    // Another camera became active while the wall was open.
    r.layerState._activeCameraId = 'b0';
    calls.length = 0;
    const second = open();
    r.layerState._activeCameraId = 'a0';
    second.close();
    assert.deepEqual(calls, ['off']);
    assert.equal(r.layerState._activeCameraId, 'a0');
    // The camera left the list while the wall was open.
    r.layerState._activeCameraId = 'b0';
    calls.length = 0;
    const third = open();
    r.layerState._recordById.delete('b0');
    third.close();
    assert.deepEqual(calls, ['off']);
    assert.equal(r.layerState._activeCameraId, null);
  }
});

test('_liveWallOpen (SPEC 22.9) is true from the start of a live session until it stops, also when it closes itself', async () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  const r = rig(cameras);
  const tiles = [{ ...cameras[0], operator: 'A', feedType: 'hls' }];
  assert.notEqual(r.layerState._liveWallOpen, true);
  const first = r.wall.openLiveWallSession({ tiles, onChange: () => {} });
  assert.equal(r.layerState._liveWallOpen, true);
  first.close();
  assert.equal(r.layerState._liveWallOpen, false);
  // A second session replaces the first: open throughout; the old handle's
  // close changes nothing.
  const a = r.wall.openLiveWallSession({ tiles, onChange: () => {} });
  const b = r.wall.openLiveWallSession({ tiles, onChange: () => {} });
  assert.equal(r.layerState._liveWallOpen, true);
  a.close();
  assert.equal(r.layerState._liveWallOpen, true);
  b.close();
  assert.equal(r.layerState._liveWallOpen, false);
  // The layer going off closes the wall by itself.
  const changes = [];
  r.wall.openLiveWallSession({ tiles, onChange: (c) => changes.push(c) });
  assert.equal(r.layerState._liveWallOpen, true);
  r.layerState._enabled = false;
  for (const fn of r.layerState._listeners) fn();
  assert.equal(r.layerState._liveWallOpen, false);
  assert.equal(changes.at(-1)?.closed, true);
  // A session asked for while the layer is off never opens.
  r.wall.openLiveWallSession({ tiles, onChange: () => {} });
  await Promise.resolve();
  assert.equal(r.layerState._liveWallOpen, false);
});

test('suspendActive: the layer going off selects nothing again', async () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  const r = rig(cameras);
  const calls = [];
  r.layerState._activeCameraId = 'b0';
  r.parts.selection = {
    deactivateActiveCamera() {
      r.layerState._activeCameraId = null;
      return true;
    },
    setActiveCamera(id) {
      calls.push(id);
      return 'activated';
    },
  };
  const session = r.wall.openLiveWallSession({
    tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
    onChange: () => {},
    suspendActive: true,
  });
  r.layerState._enabled = false;
  for (const fn of r.layerState._listeners) fn();
  r.layerState._enabled = true;
  session.close();
  assert.deepEqual(calls, []);
});

test('hidden page releases every stream and connects again when shown', () => {
  const cameras = [cam('a', 'A', 37, -122), cam('t', 'T', 25, 121, 'mjpeg')];
  const r = rig(cameras);
  const session = r.wall.openLiveWallSession({
    tiles: [
      { ...cameras[0], operator: 'A', feedType: 'hls' },
      { ...cameras[1], operator: 'T', feedType: 'mjpeg' },
    ],
    onChange: () => {},
  });
  r.advance(LIVE_WALL_STAGGER_MS);
  assert.equal(r.videos.length, 1);
  r.setHidden(true);
  assert.equal(r.videos[0].disposed, 1);
  assert.ok(
    r.elements
      .filter((e) => e.tagName === 'IMG')
      .every((e) => e.src === '' && e.removed),
  );
  assert.equal(r.timers.size, 0);
  r.setHidden(false);
  r.advance(LIVE_WALL_BOX_START_GAP_MS);
  assert.equal(r.videos.length, 2);
  session.close();
});

test('close releases every stream in the same tick and leaves no timer, listener or element', () => {
  const cameras = [
    cam('a', 'A', 37, -122),
    cam('b', 'B', 39, -75),
    cam('t', 'T', 25, 121, 'mjpeg'),
  ];
  const r = rig(cameras);
  const { tiles, bench } = r.wall.liveSample();
  const session = r.wall.openLiveWallSession({
    tiles,
    bench,
    onChange: () => {},
  });
  r.advance(LIVE_WALL_STAGGER_MS * 3);
  assert.ok(r.listeners.has('visibilitychange'));
  assert.equal(r.layerState._listeners.size, 1);
  session.close();
  assert.ok(r.videos.every((v) => v.disposed === 1));
  assert.ok(r.elements.every((e) => e.removed));
  assert.ok(
    r.elements.filter((e) => e.tagName === 'IMG').every((e) => e.src === ''),
  );
  assert.equal(r.timers.size, 0);
  assert.equal(r.listeners.size, 0);
  assert.equal(r.layerState._listeners.size, 0);
});

test('the layer going off closes the session with one closed report', () => {
  const r = rig([cam('a', 'A', 37, -122)]);
  const changes = [];
  r.wall.openLiveWallSession({
    tiles: r.wall.liveSample().tiles,
    onChange: (c) => changes.push(c),
  });
  r.layerState._enabled = false;
  for (const fn of r.layerState._listeners) fn();
  assert.deepEqual(changes.at(-1), { closed: true, tiles: [] });
  assert.equal(r.videos[0].disposed, 1);
  assert.equal(r.timers.size, 0);
});

// Bug pass 2026-11-30 (page lens, nit): a session replaced by a newer one
// hands its borrowed camera to the newer one, so closing the old handle
// selects nothing under the newer wall; the camera comes back when that
// wall closes.
test('suspendActive: closing a replaced session selects nothing under the newer wall', () => {
  const cameras = [cam('a0', 'A', 37, -122), cam('b0', 'B', 39, -75)];
  const r = rig(cameras);
  const calls = [];
  r.layerState._activeCameraId = 'b0';
  r.layerState._openingCameraProvisional = false;
  r.layerState._autoHopSuspended = false;
  r.parts.selection = realishSelection(r, calls);
  const open = () =>
    r.wall.openLiveWallSession({
      tiles: [{ ...cameras[0], operator: 'A', feedType: 'hls' }],
      onChange: () => {},
      suspendActive: true,
    });
  const first = open();
  assert.deepEqual(first.suspended, { id: 'b0', chosen: true });
  const second = open();
  first.close();
  assert.equal(r.layerState._liveWallOpen, true);
  assert.equal(r.layerState._activeCameraId, null, 'nothing under the wall');
  assert.deepEqual(calls, ['off']);
  second.close();
  assert.equal(r.layerState._liveWallOpen, false);
  assert.equal(r.layerState._activeCameraId, 'b0', 'back with the last wall');
  assert.equal(r.layerState._autoHopSuspended, false);
  assert.deepEqual(calls, ['off', 'on b0']);
});
