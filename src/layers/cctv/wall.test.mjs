// src/layers/cctv/wall.test.mjs
// The LIVE wall's engine (plan A1, track T1, contract C2): the world sample
// and the wall session that loads twelve pictures. Provider load is the
// point (R4): on a fake clock with a fake network these tests prove that a
// camera is never asked again inside its own refresh time (never under 60 s),
// that at most 4 requests are in flight during the first fill and 1 after,
// and that nothing is asked after close(), while the page is hidden, or when
// the layer is off.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWall,
  decodeWallFrame,
  WALL_FILL_FILTER,
  WALL_SLOW_MS,
  WALL_MAX_BOX_SWAPS,
  WALL_MAX_SWAPS,
  WALL_MEMORY_MAX,
  WALL_FRAME_WIDTH,
  WALL_FRAME_HEIGHT,
} from './wall.js';
import { createModel } from './model.js';
import { createLifecycle } from './lifecycle.js';
import { createCctvSource } from './source.js';
import { staticFrameRefreshMs } from '../../data/cctvLod.js';
import { CARD_FRAME_TIMEOUT_MS } from './policy.js';
import { pickWorldCameras } from '../../data/cctvWorldPick.js';

const MINUTE = 60_000;

// ─── Fakes ─────────────────────────────────────────────────────────────────

/** Let every pending promise chain run (fetch -> blob -> decode -> settle). */
async function flush() {
  for (let i = 0; i < 8; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

/**
 * A fake clock with two timer queues on one time line: the wall's own timers
 * (counted for the "zero timers" checks) and the fake network's answer delays.
 */
function fakeClock(start = 1_700_000_000_000) {
  let now = start;
  let seq = 0;
  const appTimers = new Map();
  const netTimers = new Map();
  const add = (queue, fn, ms) => {
    seq += 1;
    queue.set(seq, { at: now + Math.max(0, Number(ms) || 0), seq, fn });
    return seq;
  };
  const next = (end) => {
    let best = null;
    for (const queue of [appTimers, netTimers])
      for (const [id, timer] of queue)
        if (
          timer.at <= end &&
          (!best ||
            timer.at < best.timer.at ||
            (timer.at === best.timer.at && timer.seq < best.timer.seq))
        )
          best = { id, timer, queue };
    return best;
  };
  return {
    now: () => now,
    setTimer: (fn, ms) => add(appTimers, fn, ms),
    clearTimer: (id) => {
      appTimers.delete(id);
    },
    netTimer: (fn, ms) => add(netTimers, fn, ms),
    get appTimerCount() {
      return appTimers.size;
    },
    async advance(ms) {
      const end = now + ms;
      await flush();
      for (;;) {
        const due = next(end);
        if (!due) break;
        due.queue.delete(due.id);
        now = due.timer.at;
        due.timer.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

/** A fake frame route: answers by camera id, records every request. */
function fakeNetwork(clock) {
  const calls = [];
  const net = {
    calls,
    inFlight: 0,
    maxInFlight: 0,
    onCall: null,
    behaviour: () => ({}),
    async fetchImpl(url, options = {}) {
      const id = decodeURIComponent(
        String(url).split('/api/cctv/frame/')[1].split('?')[0],
      );
      const call = { id, url, options, at: clock.now(), done: false };
      calls.push(call);
      net.inFlight += 1;
      net.maxInFlight = Math.max(net.maxInFlight, net.inFlight);
      net.onCall?.(call, net.inFlight);
      const plan = net.behaviour(id, call) || {};
      return new Promise((resolve, reject) => {
        const finish = (fn) => {
          if (call.done) return;
          call.done = true;
          net.inFlight -= 1;
          fn();
        };
        const signal = options.signal;
        const onAbort = () =>
          finish(() =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        if (plan.hang) return;
        clock.netTimer(
          () => finish(() => resolve(responseFor(id, plan))),
          plan.delayMs ?? 100,
        );
      });
    },
  };
  return net;
}

function responseFor(id, plan) {
  const status = plan.status ?? 200;
  const headers = new Map([
    ['content-type', plan.type ?? 'image/jpeg'],
    ['x-cctv-frame-state', plan.state ?? 'live'],
  ]);
  if (plan.ageMs != null)
    headers.set('x-cctv-frame-age-ms', String(plan.ageMs));
  if (plan.pictureAgeMs != null)
    headers.set('x-cctv-picture-age-ms', String(plan.pictureAgeMs));
  if (plan.pictureAgeSource != null)
    headers.set('x-cctv-picture-age-source', plan.pictureAgeSource);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    blob: async () => ({ id, bad: Boolean(plan.bad), size: 10 }),
    body: { cancel: async () => {} },
  };
}

/** A fake decoder: a "canvas" per picture, or a failure for bad bytes. */
function fakeDecoder() {
  const decoder = {
    count: 0,
    async decodeFrame(blob) {
      if (blob.bad) throw new Error('undecodable');
      decoder.count += 1;
      return { width: 480, height: 270, from: blob.id, n: decoder.count };
    },
  };
  return decoder;
}

/** A fake document with a hidden flag and visibilitychange listeners. */
function fakeDocument({ hidden = false } = {}) {
  const listeners = new Map();
  return {
    hidden,
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ type });
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function camera(id, provider, extra = {}) {
  const n = Number(String(id).replace(/\D+/g, '')) || 0;
  return {
    id,
    name: `Camera ${id}`,
    city: `City ${n}`,
    provider,
    lat: -50 + n * 8,
    lon: -170 + n * 28,
    headingDeg: 90,
    fovDeg: 60,
    pitchDeg: -10,
    feedType: 'image',
    sourceKind: 'upstream-image',
    browserMediaUrl: '',
    ...extra,
  };
}

/** Twelve still cameras of twelve operators with assorted refresh times. */
function twelve() {
  const cameras = [];
  for (let i = 0; i < 12; i += 1) {
    const extra =
      i % 4 === 0
        ? { frameRefreshMs: 60_000 }
        : i % 4 === 1
          ? { frameRefreshMs: 30_000 } // clamps to 60 s
          : {};
    const provider =
      i % 4 === 2
        ? `Operator ${i}`
        : i === 3
          ? 'Transport for London'
          : `Op ${i}`;
    cameras.push(camera(`cam-${i}`, provider, extra));
  }
  return cameras;
}

function pickOf(cam) {
  return {
    id: cam.id,
    name: cam.name,
    city: cam.city,
    operator: cam.provider,
    lat: cam.lat,
    lon: cam.lon,
    daylight: true,
    sunDeg: 20,
    sunUp: true,
  };
}

/** A wall over a fake layer state, with the real model and real URL builder. */
function setup({ cameras = twelve(), hidden = false, enabled = true } = {}) {
  const clock = fakeClock();
  const net = fakeNetwork(clock);
  const decoder = fakeDecoder();
  const doc = fakeDocument({ hidden });
  const state = {
    _enabled: enabled,
    _records: cameras.map((cam) => ({ camera: cam })),
    _recordById: new Map(),
    _listeners: new Set(),
  };
  for (const record of state._records)
    state._recordById.set(record.camera.id, record);
  const urlCalls = [];
  const real = createCctvSource({ fetchImpl: net.fetchImpl });
  const source = {
    ...real,
    getFrameUrl(cam, refreshMs) {
      urlCalls.push({ camera: cam, refreshMs, at: Date.now() });
      return real.getFrameUrl(cam, refreshMs);
    },
  };
  const parts = {};
  const context = { state, services: { focus: {} }, parts, source };
  parts.model = createModel(context);
  // The wall must never build the public state of every camera.
  parts.presentation = {
    uiState() {
      return {
        get cameras() {
          throw new Error('the wall read uiState().cameras');
        },
      };
    },
  };
  const wall = createWall(context, {
    fetchImpl: net.fetchImpl,
    decodeFrame: decoder.decodeFrame,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    documentRef: doc,
  });
  const changes = [];
  const onChange = (change) => changes.push(change);
  const last = () => changes.at(-1);
  /** Simulates the layer's notifyListeners with a payload that must not be read. */
  const notify = () => {
    const payload = {
      get cameras() {
        throw new Error('the wall read uiState().cameras');
      },
    };
    for (const listener of [...state._listeners]) listener(payload);
  };
  return {
    wall,
    state,
    clock,
    net,
    decoder,
    doc,
    urlCalls,
    changes,
    onChange,
    last,
    notify,
    cameras,
  };
}

function open(env, { tiles = env.cameras.slice(0, 12), bench = [] } = {}) {
  return env.wall.openWallSession({
    tiles: tiles.map(pickOf),
    bench: bench.map(pickOf),
    onChange: env.onChange,
  });
}

/** Request times per camera id. */
function timesById(calls) {
  const byId = new Map();
  for (const call of calls) {
    if (!byId.has(call.id)) byId.set(call.id, []);
    byId.get(call.id).push(call.at);
  }
  return byId;
}

// ─── The world sample ──────────────────────────────────────────────────────

test('the world sample is empty while the layer is off', () => {
  const env = setup({ enabled: false });
  assert.deepEqual(env.wall.worldSample(), { tiles: [], bench: [] });
});

test('the world sample takes still cameras only: no video, no browser video, no Québec camera', () => {
  const cameras = [];
  for (let i = 0; i < 20; i += 1) {
    const extra =
      i % 4 === 0
        ? { feedType: 'hls' }
        : i % 4 === 1
          ? { sourceKind: 'quebec-511-browser' }
          : i % 4 === 2
            ? { browserMediaUrl: 'https://example.invalid/v.mp4' }
            : {};
    cameras.push(camera(`w-${i}`, `Operator ${i}`, extra));
  }
  const env = setup({ cameras });
  const { tiles, bench } = env.wall.worldSample({
    nowMs: Date.UTC(2026, 10, 22, 12),
  });
  const picked = [...tiles, ...bench];
  assert.ok(picked.length > 0);
  for (const pick of picked) {
    const n = Number(pick.id.replace(/\D+/g, ''));
    assert.equal(n % 4, 3, `${pick.id} is not a plain still camera`);
  }
});

// Design task 7: a video camera that also has a still (Caltrans and Norway
// list the still beside the stream; the catalog says hasStill) is shown on
// the wall by its still; one without a still (Delaware) stays out.
test('a video camera with a still joins the world sample; one without stays out', () => {
  const cameras = [];
  for (let i = 0; i < 20; i += 1) {
    const extra =
      i % 2 === 0
        ? { feedType: 'hls', hasStill: true }
        : { feedType: 'hls', hasStill: false };
    cameras.push(camera(`v-${i}`, `Operator ${i}`, extra));
  }
  const env = setup({ cameras });
  const { tiles, bench } = env.wall.worldSample({
    nowMs: Date.UTC(2026, 10, 22, 12),
  });
  const picked = [...tiles, ...bench];
  assert.ok(picked.length > 0);
  for (const pick of picked) {
    const n = Number(pick.id.replace(/\D+/g, ''));
    assert.equal(n % 2, 0, `${pick.id} has no still`);
  }
  // A browser video stays out whatever it says.
  const env2 = setup({
    cameras: [
      camera('q-1', 'Q', {
        sourceKind: 'quebec-511-browser',
        hasStill: true,
      }),
    ],
  });
  assert.deepEqual(env2.wall.worldSample().tiles, []);
});

test('the world sample passes count and bench through', () => {
  const cameras = [];
  for (let i = 0; i < 24; i += 1)
    cameras.push(
      camera(`s-${i}`, `Operator ${i}`, {
        lat: -60 + i * 5,
        lon: -175 + i * 15,
      }),
    );
  const env = setup({ cameras });
  const ten = env.wall.worldSample({ count: 10, bench: 0 });
  assert.equal(ten.tiles.length, 10);
  assert.equal(ten.bench.length, 0);
  const full = env.wall.worldSample();
  assert.equal(full.tiles.length, 12);
  assert.equal(full.bench.length, 6);
});

// ─── The wall session ──────────────────────────────────────────────────────

test("every picture URL carries lastGood=1 and the camera's staticFrameRefreshMs bucket", async () => {
  const env = setup();
  const session = open(env);
  await env.clock.advance(5 * MINUTE);
  assert.ok(env.net.calls.length >= 12);
  assert.equal(env.urlCalls.length, env.net.calls.length);
  for (const { camera: cam, refreshMs } of env.urlCalls) {
    assert.equal(refreshMs, staticFrameRefreshMs(cam));
    assert.ok(refreshMs >= 60_000);
  }
  for (let i = 0; i < env.net.calls.length; i += 1) {
    const call = env.net.calls[i];
    const { camera: cam, refreshMs, at } = env.urlCalls[i];
    const params = new URL(call.url, 'http://x').searchParams;
    assert.equal(params.get('lastGood'), '1');
    assert.equal(params.get('ts'), String(Math.floor(at / refreshMs)));
    assert.equal(call.id, cam.id);
    assert.equal(call.options.cache, 'no-store');
    assert.ok(call.options.signal, 'every request can be aborted');
  }
  session.close();
});

test('the first fill keeps at most 4 requests in flight, 250 ms apart', async () => {
  const env = setup();
  env.net.behaviour = () => ({ delayMs: 2_000 });
  const launches = [];
  env.net.onCall = (call) => launches.push(call.at);
  const session = open(env);
  await env.clock.advance(20_000);
  assert.equal(env.net.calls.length, 12);
  assert.equal(env.net.maxInFlight, 4);
  for (let i = 1; i < launches.length; i += 1)
    assert.ok(launches[i] - launches[i - 1] >= 250, `launch gap ${i}`);
  assert.ok(env.last().tiles.every((tile) => tile.state === 'live'));
  session.close();
});

test('after the first fill at most 1 request is in flight, at least 1 s apart', async () => {
  const env = setup();
  // Slow answers make overlapping requests visible if the gate let them.
  env.net.behaviour = () => ({ delayMs: 4_000 });
  const session = open(env);
  await env.clock.advance(30_000);
  assert.equal(env.net.calls.length, 12);
  let refreshMax = 0;
  const refreshLaunches = [];
  env.net.onCall = (call, inFlight) => {
    refreshMax = Math.max(refreshMax, inFlight);
    refreshLaunches.push(call.at);
  };
  await env.clock.advance(10 * MINUTE);
  assert.ok(refreshLaunches.length > 12, 'refreshes did happen');
  assert.equal(refreshMax, 1);
  for (let i = 1; i < refreshLaunches.length; i += 1)
    assert.ok(refreshLaunches[i] - refreshLaunches[i - 1] >= 1_000);
  session.close();
});

test('over 10 simulated minutes no camera is asked again inside its refresh time, never under 60 s', async () => {
  const env = setup();
  // cam-5 fails every time (a 500): its failure backoff must not shorten the
  // wait under its refresh time either.
  env.net.behaviour = (id) => (id === 'cam-5' ? { status: 500 } : {});
  const session = open(env);
  await env.clock.advance(10 * MINUTE);
  const byId = timesById(env.net.calls);
  assert.equal(byId.size, 12);
  for (const [id, times] of byId) {
    const cam = env.cameras.find((c) => c.id === id);
    const refreshMs = staticFrameRefreshMs(cam);
    for (let i = 1; i < times.length; i += 1) {
      const gap = times[i] - times[i - 1];
      assert.ok(gap >= refreshMs, `${id}: ${gap} ms < ${refreshMs} ms`);
      assert.ok(gap >= 60_000, `${id}: ${gap} ms`);
    }
  }
  // A 60-s camera is refreshed about once a minute (not never).
  assert.ok(byId.get('cam-0').length >= 9);
  // A 5-min camera twice or three times in ten minutes.
  assert.ok(byId.get('cam-2').length >= 2 && byId.get('cam-2').length <= 3);
  // The failing camera: 60 s, then 60 s, then the backoff (15 s * 2^n)
  // takes over once it is longer than the refresh time.
  const failing = byId.get('cam-5');
  assert.ok(failing.length >= 3 && failing.length <= 7, String(failing.length));
  session.close();
});

test('a picture is drawn as a canvas with live state, a stamp and its time', async () => {
  const env = setup();
  env.net.behaviour = (id) =>
    id === 'cam-1' ? { state: 'stale', ageMs: 30_000 } : {};
  const session = open(env);
  await env.clock.advance(10_000);
  const tiles = env.last().tiles;
  assert.equal(tiles.length, 12);
  assert.equal(env.last().closed, false);
  const tile0 = tiles[0];
  assert.deepEqual(Object.keys(tile0).sort(), [
    'city',
    'daylight',
    'frame',
    'frameAt',
    'id',
    'name',
    'operator',
    'pictureAt',
    'slot',
    'stamp',
    'state',
    'sunUp',
  ]);
  assert.equal(tile0.slot, 0);
  assert.equal(tile0.id, 'cam-0');
  assert.equal(tile0.operator, env.cameras[0].provider);
  assert.equal(tile0.state, 'live');
  assert.equal(tile0.frame.from, 'cam-0');
  assert.ok(tile0.stamp > 0);
  assert.ok(tile0.frameAt > 0 && tile0.frameAt <= env.clock.now());
  const stale = tiles[1];
  assert.equal(stale.state, 'stale');
  assert.ok(stale.frame);
  assert.ok(Math.abs(env.clock.now() - stale.frameAt - 30_000) < 10_000);
  session.close();
});

// Truly live (owner, 2026-11-25): a still tile read LIVE and its age was the
// time since the app fetched the picture, while the picture itself was
// minutes old. The tile now carries the picture's own time (the server's
// X-CCTV-Picture-Age-Ms), or null when the server cannot say: never the
// fetch age in its place.
test("a tile carries the picture's own time, apart from the fetch time", async () => {
  const env = setup();
  env.net.behaviour = (id) =>
    id === 'cam-0'
      ? {
          ageMs: 4_000,
          pictureAgeMs: 326_000,
          pictureAgeSource: 'last-modified',
        }
      : id === 'cam-1'
        ? { ageMs: 4_000, pictureAgeMs: 9_000, pictureAgeSource: 'unknown' }
        : { ageMs: 4_000 };
  const session = open(env);
  await env.clock.advance(10_000);
  const [own, unknown, none] = env.last().tiles;
  assert.equal(own.state, 'live');
  assert.ok(Math.abs(env.clock.now() - own.pictureAt - 326_000) < 10_000);
  assert.ok(Math.abs(env.clock.now() - own.frameAt - 4_000) < 10_000);
  assert.equal(unknown.pictureAt, null, 'an unknown source gives no time');
  assert.equal(none.pictureAt, null, 'no header gives no time');
  assert.ok(none.frameAt > 0);
  session.close();
  // A reopened wall shows the kept picture with its own time.
  const again = open(env);
  await env.clock.advance(1_000);
  assert.equal(env.last().tiles[0].pictureAt, own.pictureAt);
  again.close();
});

test('every tile starts as loading with no frame', () => {
  const env = setup();
  const session = open(env);
  const first = env.changes[0];
  assert.equal(first.closed, false);
  assert.equal(first.tiles.length, 12);
  for (const tile of first.tiles) {
    assert.equal(tile.state, 'loading');
    assert.equal(tile.frame, null);
  }
  session.close();
});

test('an answer that says offline gives state offline and no frame', async () => {
  const env = setup();
  env.net.behaviour = (id) =>
    id === 'cam-2' ? { state: 'offline', type: 'image/svg+xml' } : {};
  const session = open(env);
  await env.clock.advance(10_000);
  const tile = env.last().tiles[2];
  assert.equal(tile.id, 'cam-2');
  assert.equal(tile.state, 'offline');
  assert.equal(tile.frame, null);
  session.close();
});

test('a 500, a non-image answer, an unknown state or bytes that do not decode give failed', async () => {
  const env = setup();
  env.net.behaviour = (id) =>
    ({
      'cam-0': { status: 500 },
      'cam-1': { type: 'text/html' },
      'cam-2': { state: 'waiting' },
      'cam-3': { bad: true },
    })[id] || {};
  const session = open(env);
  await env.clock.advance(10_000);
  const tiles = env.last().tiles;
  for (let i = 0; i < 4; i += 1) {
    assert.equal(tiles[i].state, 'failed', tiles[i].id);
    assert.equal(tiles[i].frame, null);
  }
  assert.ok(tiles.slice(4).every((tile) => tile.state === 'live'));
  session.close();
});

test('a camera missing from the list fails without a request', async () => {
  const env = setup();
  const ghost = camera('ghost-1', 'Nobody');
  const session = env.wall.openWallSession({
    tiles: [pickOf(ghost), pickOf(env.cameras[0])],
    bench: [],
    onChange: env.onChange,
  });
  await env.clock.advance(10_000);
  assert.ok(env.net.calls.every((call) => call.id !== 'ghost-1'));
  assert.equal(env.last().tiles[0].state, 'failed');
  assert.equal(env.last().tiles[1].state, 'live');
  session.close();
});

test('a tile whose first answer fails is replaced by the bench, never by a shown operator, at most 6 times', async () => {
  const cameras = [];
  for (let i = 0; i < 12; i += 1)
    cameras.push(camera(`t-${i}`, `Tile op ${i}`));
  // Bench: one camera of an operator already shown (must be skipped), then
  // nine fresh operators; b-1 fails too, so its box gets a second
  // replacement (polish round A3: at most two per box).
  const bench = [camera('b-0', 'Tile op 11')];
  for (let i = 1; i < 10; i += 1) bench.push(camera(`b-${i}`, `Bench op ${i}`));
  const env = setup({ cameras: [...cameras, ...bench] });
  const failing = new Set([
    't-0',
    't-1',
    't-2',
    't-3',
    't-4',
    't-5',
    't-6',
    't-7',
    'b-1',
  ]);
  env.net.behaviour = (id) =>
    failing.has(id)
      ? id === 't-1'
        ? { state: 'offline' }
        : { status: 500 }
      : {};
  const session = open(env, { tiles: cameras, bench });
  await env.clock.advance(30_000);
  const tiles = env.last().tiles;
  const shownIds = tiles.map((tile) => tile.id);
  const replaced = tiles.filter((tile) => tile.id.startsWith('b-'));
  assert.equal(WALL_MAX_SWAPS, 6);
  assert.equal(WALL_MAX_BOX_SWAPS, 2);
  // Six replacements in all: b-1 (which failed and gave its box to b-2),
  // then b-2 to b-6; the bench beyond them is never asked.
  const benchAsked = [
    ...new Set(
      env.net.calls.filter((c) => c.id.startsWith('b-')).map((c) => c.id),
    ),
  ];
  assert.deepEqual(benchAsked, ['b-1', 'b-2', 'b-3', 'b-4', 'b-5', 'b-6']);
  assert.ok(!shownIds.includes('b-0'), 'a shown operator is never brought in');
  // Swaps take the bench in order, skipping the shown operator.
  assert.deepEqual(
    replaced.map((tile) => tile.id),
    ['b-2', 'b-3', 'b-4', 'b-5', 'b-6'],
  );
  // The slot keeps its place; the replacement takes the bench camera's words.
  assert.equal(tiles[0].slot, 0);
  assert.equal(tiles[0].id, 'b-2');
  assert.equal(tiles[0].operator, 'Bench op 2');
  // b-1 failed too, so box 0 took a second bench camera, which works.
  assert.equal(tiles[0].state, 'live');
  assert.equal(
    env.net.calls.filter((call) => call.id === 'b-1').length,
    1,
    'the failed replacement is not asked again',
  );
  // The two failures beyond the cap stay as they are.
  assert.equal(tiles[6].id, 't-6');
  assert.equal(tiles[6].state, 'failed');
  assert.equal(tiles[7].id, 't-7');
  const operators = tiles.map((tile) => tile.operator.toLowerCase());
  assert.equal(new Set(operators).size, operators.length);
  session.close();
});

test('a box whose replacements fail as well takes at most two bench cameras', async () => {
  const cameras = twelve();
  const bench = [];
  for (let i = 1; i <= 4; i += 1) bench.push(camera(`b-${i}`, `Bench op ${i}`));
  const env = setup({ cameras: [...cameras, ...bench] });
  // cam-0 is offline, its first replacement b-1 fails, its second b-2 is
  // offline too: the box keeps b-2 and asks no third bench camera.
  env.net.behaviour = (id) =>
    id === 'cam-0' || id === 'b-2'
      ? { state: 'offline' }
      : id === 'b-1'
        ? { status: 500 }
        : {};
  const session = open(env, { tiles: cameras, bench });
  await env.clock.advance(30_000);
  const tiles = env.last().tiles;
  assert.equal(tiles[0].id, 'b-2');
  assert.equal(tiles[0].state, 'offline');
  assert.equal(tiles[0].slot, 0);
  const asked = timesById(env.net.calls);
  assert.equal(asked.get('b-1')?.length, 1);
  assert.equal(asked.get('b-2')?.length, 1);
  assert.equal(asked.has('b-3'), false, 'no third replacement for one box');
  assert.ok(tiles.slice(1).every((tile) => tile.state === 'live'));
  session.close();
});

test('a reopen gives a box its second bench camera at once, in the order of the failures, asking nothing', async () => {
  const env = setup();
  const bench = addBench(env, 3);
  // Box 2: cam-2 is offline and its first replacement b-1 hangs (given up
  // at 20 s); meanwhile cam-6 is offline and takes b-2, so box 2 ends with
  // b-3. A reopen must give each box the camera it had: b-1's failure came
  // after cam-6's, so b-2 goes to box 6 first.
  env.net.behaviour = (id) =>
    id === 'cam-2' || id === 'cam-6'
      ? { state: 'offline' }
      : id === 'b-1'
        ? { hang: true }
        : {};
  await openFor(env, CARD_FRAME_TIMEOUT_MS + 5_000, { bench });
  const opened = env.last().tiles.map((tile) => tile.id);
  assert.deepEqual([opened[2], opened[6]], ['b-3', 'b-2']);
  await env.clock.advance(2_000);
  const calls = env.net.calls.length;
  const reopened = await openFor(env, 2_000, { bench });
  assert.deepEqual(
    reopened.tiles.map((tile) => tile.id),
    opened,
    'every box shows the camera it had',
  );
  assert.equal(reopened.tiles[2].frame?.from, 'b-3');
  assert.equal(env.net.calls.length, calls, 'nothing asked on the reopen');
});

/** The tour's view of a camera: what the pick says at that moment. */
function judgedAt(cam, nowMs) {
  return pickWorldCameras([{ ...cam, still: true }], {
    nowMs,
    count: 1,
    bench: 0,
  }).tiles[0];
}

test('the sample tells the tour what the wall knows only when asked (known)', async () => {
  const env = setup();
  const bench = addBench(env, 1);
  env.net.behaviour = (id) => (id === 'cam-2' ? { state: 'offline' } : {});
  await openFor(env, 8_000, { bench });
  const plain = env.wall.worldSample();
  assert.equal('known' in plain, false, 'no knowledge without the option');
  const nowMs = env.clock.now();
  const sample = env.wall.worldSample({ known: true });
  assert.ok(sample.known instanceof Map);
  // Every camera the wall asked, and nothing else.
  assert.deepEqual(
    [...sample.known.keys()].sort(),
    [...env.cameras.map((cam) => cam.id), 'b-1'].sort(),
  );
  assert.deepEqual(sample.known.get('cam-0'), {
    picture: true,
    replacedBy: null,
  });
  // cam-2 answered offline and gave its box to b-1, which has a picture.
  const cam2 = sample.known.get('cam-2');
  assert.equal(cam2.picture, false);
  assert.deepEqual(cam2.replacedBy, judgedAt(bench[0], nowMs));
  assert.deepEqual(sample.known.get('b-1'), {
    picture: true,
    replacedBy: null,
  });
  // The tiles and the bench are the same as without the option.
  assert.deepEqual(sample.tiles, plain.tiles);
  assert.deepEqual(sample.bench, plain.bench);
});

test('a failed answer with no picture counts as no picture; a later picture clears the replacement', async () => {
  const env = setup();
  const bench = addBench(env, 1);
  let failing = true;
  env.net.behaviour = (id) =>
    failing && id === 'cam-1' ? { status: 503 } : {};
  await openFor(env, 8_000, { bench });
  let known = env.wall.worldSample({ known: true }).known;
  assert.equal(known.get('cam-1').picture, false);
  assert.equal(known.get('cam-1').replacedBy?.id, 'b-1');
  // Due again after its refresh time: a new first try, and a picture.
  failing = false;
  await env.clock.advance(MINUTE);
  await openFor(env, 8_000, { bench });
  known = env.wall.worldSample({ known: true }).known;
  assert.deepEqual(known.get('cam-1'), { picture: true, replacedBy: null });
});

// Second polish pass (N1): a tile's Day or Night tag follows the sun above
// the horizon (the pick's sunUp); the order flag stays the pick's daylight
// (8 degrees), which FOLLOW THE SUN reads.
test('a tile says sunUp (its tag) apart from daylight (the order)', () => {
  const env = setup();
  const picks = env.cameras.slice(0, 12).map(pickOf);
  picks[0] = { ...picks[0], daylight: false, sunUp: true, sunDeg: 4 };
  picks[1] = { ...picks[1], daylight: false, sunUp: false, sunDeg: -3 };
  const session = env.wall.openWallSession({
    tiles: picks,
    bench: [],
    onChange: env.onChange,
  });
  const [low, night, day] = env.last().tiles;
  assert.deepEqual([low.daylight, low.sunUp], [false, true]);
  assert.deepEqual([night.daylight, night.sunUp], [false, false]);
  assert.deepEqual([day.daylight, day.sunUp], [true, true]);
  session.close();
});

test("a replacement is judged day or night at the tour's own time", async () => {
  const env = setup();
  // b-1 lies at 42 S, 142 W: daylight near 21 UTC, night near 09 UTC.
  const bench = addBench(env, 1);
  env.net.behaviour = (id) => (id === 'cam-2' ? { state: 'offline' } : {});
  await openFor(env, 8_000, { bench });
  const day = Date.UTC(2026, 10, 22, 21);
  const night = Date.UTC(2026, 10, 22, 9);
  const at = (nowMs) =>
    env.wall.worldSample({ nowMs, known: true }).known.get('cam-2').replacedBy;
  assert.equal(at(day).daylight, true);
  assert.equal(at(night).daylight, false);
  assert.deepEqual(at(day), judgedAt(bench[0], day));
  // A replacement that is no longer in the list is no replacement.
  env.state._recordById.delete('b-1');
  assert.equal(at(day), null);
});

test('the knowledge goes with the memory: empty while the layer is off and after Cameras off', async () => {
  const env = setup();
  const bench = addBench(env, 1);
  env.net.behaviour = (id) => (id === 'cam-2' ? { state: 'offline' } : {});
  await openFor(env, 8_000, { bench });
  assert.equal(env.wall.worldSample({ known: true }).known.size, 13);
  env.state._enabled = false;
  assert.deepEqual(env.wall.worldSample({ known: true }), {
    tiles: [],
    bench: [],
    known: new Map(),
  });
  env.state._enabled = true;
  assert.equal(env.wall.worldSample({ known: true }).known.size, 0);
});

test('a tile that already showed a picture is not replaced when a later answer fails', async () => {
  const env = setup();
  const bench = [camera('b-1', 'Bench op')];
  env.state._records.push({ camera: bench[0] });
  env.state._recordById.set('b-1', env.state._records.at(-1));
  let fail = false;
  env.net.behaviour = (id) => (fail && id === 'cam-0' ? { status: 500 } : {});
  const session = open(env, { bench });
  await env.clock.advance(10_000);
  fail = true;
  await env.clock.advance(2 * MINUTE);
  const tile = env.last().tiles[0];
  assert.equal(tile.id, 'cam-0');
  assert.equal(tile.state, 'stale', 'the last picture is kept, marked stale');
  assert.ok(tile.frame);
  session.close();
});

test('a hanging first request reads slow after 3 s and is given up at 20 s', async () => {
  const env = setup();
  env.net.behaviour = (id) => (id === 'cam-0' ? { hang: true } : {});
  const session = open(env);
  await env.clock.advance(WALL_SLOW_MS - 100);
  assert.equal(env.last().tiles[0].state, 'loading');
  await env.clock.advance(200);
  assert.equal(env.last().tiles[0].state, 'slow');
  assert.equal(env.last().tiles[0].frame, null);
  const hung = env.net.calls.find((call) => call.id === 'cam-0');
  assert.equal(hung.options.signal.aborted, false);
  await env.clock.advance(CARD_FRAME_TIMEOUT_MS - WALL_SLOW_MS);
  assert.equal(CARD_FRAME_TIMEOUT_MS, 20_000);
  assert.equal(hung.options.signal.aborted, true, 'the deadline aborts it');
  assert.equal(env.last().tiles[0].state, 'failed');
  assert.equal(env.net.inFlight, 0);
  session.close();
});

test('a refresh that hangs is aborted at 20 s and the last picture is kept', async () => {
  const env = setup();
  let hang = false;
  env.net.behaviour = (id) => (hang && id === 'cam-0' ? { hang: true } : {});
  const session = open(env);
  await env.clock.advance(10_000);
  const before = env.last().tiles[0];
  assert.equal(before.state, 'live');
  hang = true;
  // cam-0 refreshes every 60 s.
  await env.clock.advance(MINUTE);
  const refresh = env.net.calls.filter((call) => call.id === 'cam-0').at(-1);
  assert.equal(refresh.done, false);
  await env.clock.advance(WALL_SLOW_MS + 500);
  assert.equal(
    env.last().tiles[0].state,
    'live',
    'a picture on show is not marked slow',
  );
  await env.clock.advance(CARD_FRAME_TIMEOUT_MS);
  assert.equal(refresh.options.signal.aborted, true);
  const after = env.last().tiles[0];
  assert.equal(after.state, 'stale');
  assert.equal(after.frame, before.frame);
  assert.equal(after.stamp, before.stamp);
  session.close();
});

test('a hidden page launches nothing, and the wall starts when the page shows again', async () => {
  const env = setup({ hidden: true });
  const session = open(env);
  await env.clock.advance(10 * MINUTE);
  assert.equal(env.net.calls.length, 0);
  assert.equal(env.clock.appTimerCount, 0, 'no timer runs while hidden');
  env.doc.hidden = false;
  env.doc.dispatch('visibilitychange');
  await env.clock.advance(10_000);
  assert.equal(env.net.calls.length, 12);
  session.close();
});

test('hiding the page in the middle stops every launch until it shows again', async () => {
  const env = setup();
  const session = open(env);
  await env.clock.advance(10_000);
  const before = env.net.calls.length;
  env.doc.hidden = true;
  env.doc.dispatch('visibilitychange');
  await env.clock.advance(10 * MINUTE);
  assert.equal(env.net.calls.length, before);
  env.doc.hidden = false;
  env.doc.dispatch('visibilitychange');
  await env.clock.advance(5_000);
  assert.ok(env.net.calls.length > before);
  session.close();
});

test('the layer switched off closes the session at once, with closed: true', async () => {
  const env = setup();
  env.net.behaviour = () => ({ delayMs: 5_000 });
  open(env);
  await env.clock.advance(600);
  const inFlight = env.net.calls.filter((call) => !call.done);
  assert.ok(inFlight.length > 0);
  env.state._enabled = false;
  env.notify();
  assert.deepEqual(env.last(), { closed: true, tiles: [] });
  await flush();
  assert.ok(inFlight.every((call) => call.options.signal.aborted));
  assert.equal(env.net.inFlight, 0);
  assert.equal(env.clock.appTimerCount, 0);
  assert.equal(env.state._listeners.size, 0);
  assert.equal(env.doc.count('visibilitychange'), 0);
  const count = env.changes.length;
  const calls = env.net.calls.length;
  await env.clock.advance(10 * MINUTE);
  assert.equal(env.net.calls.length, calls);
  assert.equal(env.changes.length, count);
});

test('the layer off without a notice is found by the next tick, which closes the session', async () => {
  const env = setup();
  open(env);
  await env.clock.advance(10_000);
  const calls = env.net.calls.length;
  env.state._enabled = false;
  await env.clock.advance(10 * MINUTE);
  assert.equal(env.net.calls.length, calls);
  assert.deepEqual(env.last(), { closed: true, tiles: [] });
  assert.equal(env.clock.appTimerCount, 0);
});

test('a session opened while the layer is off reports closed and asks nothing', async () => {
  const env = setup({ enabled: false });
  const session = open(env);
  assert.equal(typeof session.close, 'function');
  await env.clock.advance(MINUTE);
  assert.equal(env.net.calls.length, 0);
  assert.deepEqual(env.last(), { closed: true, tiles: [] });
  assert.equal(env.clock.appTimerCount, 0);
});

test('after close() there are zero timers, zero requests in flight and nothing more is asked', async () => {
  const env = setup();
  env.net.behaviour = () => ({ delayMs: 5_000 });
  const session = open(env);
  await env.clock.advance(800);
  const pending = env.net.calls.filter((call) => !call.done);
  assert.ok(pending.length >= 3);
  assert.ok(env.clock.appTimerCount > 0);
  assert.equal(env.state._listeners.size, 1);
  assert.equal(env.doc.count('visibilitychange'), 1);
  const changes = env.changes.length;
  session.close();
  assert.equal(env.clock.appTimerCount, 0);
  await flush();
  assert.equal(env.net.inFlight, 0);
  assert.ok(pending.every((call) => call.options.signal.aborted));
  assert.equal(env.state._listeners.size, 0);
  assert.equal(env.doc.count('visibilitychange'), 0);
  const calls = env.net.calls.length;
  await env.clock.advance(10 * MINUTE);
  assert.equal(env.net.calls.length, calls);
  assert.equal(env.changes.length, changes, 'no word after close()');
  assert.doesNotThrow(() => session.close());
});

test('a second session closes the first one: one session at a time', async () => {
  const env = setup();
  env.net.behaviour = () => ({ delayMs: 5_000 });
  const first = open(env);
  await env.clock.advance(600);
  const firstCalls = env.net.calls.filter((call) => !call.done);
  const secondChanges = [];
  const second = env.wall.openWallSession({
    tiles: env.cameras.slice(0, 2).map(pickOf),
    bench: [],
    onChange: (change) => secondChanges.push(change),
  });
  await flush();
  assert.ok(firstCalls.every((call) => call.options.signal.aborted));
  assert.equal(env.state._listeners.size, 1);
  assert.equal(env.doc.count('visibilitychange'), 1);
  await env.clock.advance(20_000);
  assert.equal(secondChanges.at(-1).tiles.length, 2);
  assert.ok(secondChanges.at(-1).tiles.every((tile) => tile.state === 'live'));
  first.close(); // closing a replaced session leaves the new one alone
  await env.clock.advance(2 * MINUTE);
  assert.ok(env.net.calls.filter((call) => call.id === 'cam-0').length >= 2);
  second.close();
  assert.equal(env.clock.appTimerCount, 0);
});

test('the wall never reads uiState().cameras', async () => {
  const env = setup();
  const session = open(env);
  await env.clock.advance(10_000);
  // A layer notification hands the listener a payload whose cameras getter throws.
  assert.doesNotThrow(() => env.notify());
  await env.clock.advance(3 * MINUTE);
  assert.equal(env.last().closed, false);
  assert.ok(env.last().tiles.every((tile) => tile.state === 'live'));
  assert.doesNotThrow(() => env.wall.worldSample());
  session.close();
});

test('an onChange that throws does not stop the wall', async () => {
  const env = setup();
  const session = env.wall.openWallSession({
    tiles: env.cameras.slice(0, 3).map(pickOf),
    onChange: () => {
      throw new Error('view failed');
    },
  });
  await env.clock.advance(10_000);
  assert.equal(env.net.calls.length, 3);
  session.close();
  assert.equal(env.clock.appTimerCount, 0);
});

test('a session with no tiles asks nothing and arms nothing', async () => {
  const env = setup();
  const session = env.wall.openWallSession({
    tiles: [],
    onChange: env.onChange,
  });
  await env.clock.advance(MINUTE);
  assert.equal(env.net.calls.length, 0);
  assert.equal(env.clock.appTimerCount, 0);
  assert.deepEqual(env.last(), { closed: false, tiles: [] });
  session.close();
});

// ─── Across openings (fix round M6) ────────────────────────────────────────
// The refresh rule held only while the wall stayed open: a closed and
// reopened wall asked the same twelve cameras again at once. The wall now
// keeps each camera's last answer (picture and the time it was asked) for at
// most 18 cameras, so a reopened wall shows the kept pictures at once and
// asks a camera only when it is due.

/** One opening of `ms`, then closed; returns the opening's first change. */
async function openFor(env, ms, options) {
  const from = env.changes.length;
  const session = open(env, options);
  const first = env.changes[from];
  await env.clock.advance(ms);
  session.close();
  return first;
}

test('three openings inside 30 s ask each camera once, and a reopened wall shows the kept pictures at once', async () => {
  const env = setup();
  const firsts = [];
  for (let round = 0; round < 3; round += 1) {
    firsts.push(await openFor(env, 8_000));
    await env.clock.advance(2_000);
  }
  assert.equal(env.clock.now() - 1_700_000_000_000, 30_000);
  const byId = timesById(env.net.calls);
  assert.equal(byId.size, 12);
  for (const [id, times] of byId) assert.equal(times.length, 1, id);
  assert.ok(firsts[0].tiles.every((tile) => tile.frame === null));
  for (const first of firsts.slice(1)) {
    assert.equal(first.tiles.length, 12);
    for (const tile of first.tiles) {
      assert.equal(tile.state, 'live', tile.id);
      assert.equal(
        tile.frame?.from,
        tile.id,
        `${tile.id} shows its kept picture`,
      );
    }
  }
  assert.equal(env.clock.appTimerCount, 0);
});

test('after its refresh time a reopened wall asks a camera again, showing the kept picture as the last frame until then', async () => {
  const env = setup();
  await openFor(env, 8_000);
  await env.clock.advance(MINUTE);
  const before = env.net.calls.length;
  assert.equal(before, 12);
  const first = await openFor(env, 10_000);
  const due = new Set(
    env.cameras
      .filter((cam) => staticFrameRefreshMs(cam) <= MINUTE)
      .map((cam) => cam.id),
  );
  assert.ok(due.size > 0 && due.size < 12, String(due.size));
  // The kept pictures show at once; one older than its refresh time is
  // worded as the last frame until its new answer comes.
  for (const tile of first.tiles) {
    assert.equal(tile.frame?.from, tile.id, tile.id);
    assert.equal(tile.state, due.has(tile.id) ? 'stale' : 'live', tile.id);
  }
  const again = env.net.calls.slice(before).map((call) => call.id);
  assert.deepEqual([...again].sort(), [...due].sort());
  for (const [id, times] of timesById(env.net.calls)) {
    const cam = env.cameras.find((c) => c.id === id);
    for (let i = 1; i < times.length; i += 1)
      assert.ok(times[i] - times[i - 1] >= staticFrameRefreshMs(cam), id);
  }
});

test('Cameras switched off empties the memory: the next wall asks every camera again', async () => {
  // Off while the wall is open.
  const env = setup();
  open(env);
  await env.clock.advance(8_000);
  env.state._enabled = false;
  env.notify();
  assert.equal(env.wall._keptForTest().entries, 0);
  env.state._enabled = true;
  await openFor(env, 8_000);
  assert.equal(env.net.calls.length, 24);
  // A session asked for while the layer is off empties it too.
  assert.equal(env.wall._keptForTest().entries, 12);
  env.state._enabled = false;
  open(env);
  assert.equal(env.wall._keptForTest().entries, 0);
  env.state._enabled = true;
  await openFor(env, 8_000);
  assert.equal(env.net.calls.length, 36);
  // So does forget(), which the layer calls when Cameras is switched off.
  env.wall.forget();
  assert.equal(env.wall._keptForTest().entries, 0);
  await openFor(env, 8_000);
  assert.equal(env.net.calls.length, 48);
});

test("Cameras switched off while the wall is closed empties the memory: the layer's disable() forgets it", async () => {
  const env = setup();
  await openFor(env, 8_000);
  assert.equal(env.wall._keptForTest().entries, 12);
  const noop = () => {};
  const lifecycle = createLifecycle({
    state: env.state,
    services: {
      activation: {},
      picking: { unregisterPickOwner: noop },
      focus: {},
      render: { releaseContinuousRender: noop },
    },
    parts: {
      wall: env.wall,
      projection: { stopProjectionLoop: noop },
      geometryQueue: { stopGeometryLoadQueue: noop },
      cards: { teardownAmbientCards: noop },
      rendering: { hideCctvVisuals: noop },
      presentation: { notifyListeners: noop },
    },
  });
  lifecycle.methods.disable();
  assert.equal(env.state._enabled, false);
  assert.equal(env.wall._keptForTest().entries, 0);
  env.state._enabled = true;
  await openFor(env, 8_000);
  assert.equal(env.net.calls.length, 24);
});

test('the end of the layer run (destroy or a new init) empties the memory', async () => {
  const env = setup();
  env.state._sourceAbort = new AbortController();
  await openFor(env, 8_000);
  assert.equal(env.wall._keptForTest().entries, 12);
  env.state._sourceAbort.abort();
  assert.equal(env.wall._keptForTest().entries, 0);
  env.state._sourceAbort = new AbortController();
  await openFor(env, 8_000);
  assert.equal(env.net.calls.length, 24);
});

test('the memory never holds more than 18 cameras; the cameras of the last wall stay', async () => {
  const cameras = [];
  for (let i = 0; i < 30; i += 1)
    cameras.push(camera(`m-${i}`, `Memory op ${i}`));
  const env = setup({ cameras });
  assert.equal(WALL_MEMORY_MAX, 18);
  const peak = { entries: 0, pictures: 0 };
  const watch = () => {
    const kept = env.wall._keptForTest();
    peak.entries = Math.max(peak.entries, kept.entries);
    peak.pictures = Math.max(peak.pictures, kept.pictures);
  };
  env.net.onCall = watch;
  const a = cameras.slice(0, 12);
  const b = cameras.slice(12, 24);
  const c = cameras.slice(18, 30);
  for (const tiles of [a, b, c, a]) {
    await openFor(env, 8_000, { tiles });
    watch();
  }
  assert.equal(peak.entries, 18);
  assert.ok(peak.pictures <= 18);
  // The last wall's twelve are all kept: reopened, it asks nothing.
  const calls = env.net.calls.length;
  await openFor(env, 8_000, { tiles: a });
  assert.equal(env.net.calls.length, calls);
});

test('a camera whose first answer failed is not asked again on a reopen; its box takes the bench camera at once', async () => {
  const env = setup();
  const bench = [camera('b-1', 'Bench op')];
  env.state._records.push({ camera: bench[0] });
  env.state._recordById.set('b-1', env.state._records.at(-1));
  env.net.behaviour = (id) => (id === 'cam-2' ? { state: 'offline' } : {});
  await openFor(env, 8_000, { bench });
  assert.equal(env.net.calls.length, 13);
  await env.clock.advance(2_000);
  const first = await openFor(env, 8_000, { bench });
  assert.equal(env.net.calls.length, 13, 'nothing asked on the reopen');
  assert.equal(first.tiles[2].id, 'b-1');
  assert.equal(first.tiles[2].frame?.from, 'b-1');
  assert.ok(first.tiles.every((tile) => tile.state === 'live'));
});

test('a camera that failed first and showed a picture later keeps its box on the next reopen', async () => {
  const env = setup();
  const bench = [camera('b-1', 'Bench op')];
  env.state._records.push({ camera: bench[0] });
  env.state._recordById.set('b-1', env.state._records.at(-1));
  let offline = true;
  env.net.behaviour = (id) =>
    offline && id === 'cam-0' ? { state: 'offline' } : {};
  // No bench at first: the failing camera keeps its box.
  await openFor(env, 8_000);
  offline = false;
  // Reopened after its refresh time (60 s): asked again, a picture now.
  await env.clock.advance(MINUTE);
  await openFor(env, 8_000);
  const asked = env.net.calls.filter((call) => call.id === 'cam-0').length;
  assert.equal(asked, 2);
  // With a bench now, it is not replaced: it has shown a picture.
  const first = await openFor(env, 8_000, { bench });
  assert.equal(first.tiles[0].id, 'cam-0');
  assert.equal(first.tiles[0].frame?.from, 'cam-0');
  assert.ok(env.net.calls.every((call) => call.id !== 'b-1'));
});

/** Adds bench cameras to the fake layer's list; returns them. */
function addBench(env, count) {
  const bench = [];
  for (let i = 1; i <= count; i += 1) {
    const cam = camera(`b-${i}`, `Bench op ${i}`);
    env.state._records.push({ camera: cam });
    env.state._recordById.set(cam.id, env.state._records.at(-1));
    bench.push(cam);
  }
  return bench;
}

test('a camera whose first answer failed gets a new first try at a reopen once it is due again, and keeps its box when the picture comes', async () => {
  const env = setup();
  const bench = addBench(env, 1);
  // cam-1 (refresh time 60 s) fails once (a 503), then works.
  let failing = true;
  env.net.behaviour = (id) =>
    failing && id === 'cam-1' ? { status: 503 } : {};
  await openFor(env, 8_000, { bench });
  failing = false;
  const askedCam1 = () =>
    env.net.calls.filter((call) => call.id === 'cam-1').length;
  assert.equal(askedCam1(), 1);
  // Inside its refresh time a reopen still gives the box to the bench.
  await env.clock.advance(2_000);
  const early = await openFor(env, 8_000, { bench });
  assert.equal(early.tiles[1].id, 'b-1');
  assert.equal(askedCam1(), 1, 'not asked inside its refresh time');
  // After its refresh time: a new first try, in its own box.
  await env.clock.advance(MINUTE);
  const from = env.changes.length;
  const session = open(env, { bench });
  assert.equal(env.changes[from].tiles[1].id, 'cam-1');
  await env.clock.advance(8_000);
  assert.equal(askedCam1(), 2, 'asked again once it is due');
  const shown = env.last().tiles[1];
  assert.equal(shown.id, 'cam-1', 'it keeps its box');
  assert.equal(shown.state, 'live');
  assert.equal(shown.frame?.from, 'cam-1');
  session.close();
  // Its picture is kept: the next reopen shows it at once, asking nothing.
  const calls = env.net.calls.length;
  const next = await openFor(env, 8_000, { bench });
  assert.equal(next.tiles[1].id, 'cam-1');
  assert.equal(next.tiles[1].frame?.from, 'cam-1');
  assert.equal(env.net.calls.length, calls);
  assert.equal(
    env.net.calls.filter((call) => call.id === 'b-1').length,
    1,
    'the bench camera was asked once, in the first opening',
  );
});

test('a camera that kept failing is not asked at a reopen inside its failure backoff', async () => {
  const env = setup();
  // cam-0 (refresh time 60 s) is always offline and there is no bench: it
  // keeps its box and is retried with a growing backoff (15 s doubling per
  // failure, capped at 5 min), so its asks grow further apart than 60 s.
  env.net.behaviour = (id) => (id === 'cam-0' ? { state: 'offline' } : {});
  await openFor(env, 10 * MINUTE);
  const times = timesById(env.net.calls).get('cam-0');
  assert.ok(times.length >= 4, String(times.length));
  const lastAsk = times.at(-1);
  // After its last ask (failure number times.length) the backoff is at least
  // 2 min, so a reopen 70 s after that ask, past its 60 s refresh time, must
  // not ask it yet.
  const backoffMs = Math.min(5 * MINUTE, 15_000 * 2 ** times.length);
  assert.ok(backoffMs >= 2 * MINUTE, String(backoffMs));
  await env.clock.advance(lastAsk + 70_000 - env.clock.now());
  const calls = env.net.calls.length;
  const first = await openFor(env, 5_000);
  assert.equal(first.tiles[0].id, 'cam-0');
  assert.equal(env.net.calls.length, calls, 'nothing asked inside the backoff');
});

test('a reopen gives each replaced box the bench camera it had before', async () => {
  const env = setup();
  const bench = addBench(env, 3);
  // cam-4 hangs (given up at 20 s), cam-6 is offline and cam-8 fails at once:
  // in the first opening boxes 6 and 8 take b-1 and b-2, box 4 takes b-3.
  env.net.behaviour = (id) =>
    id === 'cam-4'
      ? { hang: true }
      : id === 'cam-6'
        ? { state: 'offline' }
        : id === 'cam-8'
          ? { status: 500 }
          : {};
  await openFor(env, CARD_FRAME_TIMEOUT_MS + 2_000, { bench });
  const opened = env.last().tiles.map((tile) => tile.id);
  assert.deepEqual(
    [opened[4], opened[6], opened[8]],
    ['b-3', 'b-1', 'b-2'],
    'the first opening fills the boxes in the order of the failures',
  );
  await env.clock.advance(2_000);
  const calls = env.net.calls.length;
  const reopened = await openFor(env, 2_000, { bench });
  assert.deepEqual(
    reopened.tiles.map((tile) => tile.id),
    opened,
    'every camera is back in its box',
  );
  for (const slot of [4, 6, 8])
    assert.equal(
      reopened.tiles[slot].frame?.from,
      opened[slot],
      `box ${slot} shows its kept picture`,
    );
  assert.equal(env.net.calls.length, calls, 'nothing asked on the reopen');
});

test('every wall picture request asks for no Street View stand-in (standIn=0)', async () => {
  const env = setup();
  env.net.behaviour = (id) => (id === 'cam-4' ? { state: 'offline' } : {});
  const session = open(env);
  await env.clock.advance(10 * MINUTE);
  assert.ok(env.net.calls.length > 12);
  for (const call of env.net.calls) {
    const params = new URL(call.url, 'http://x').searchParams;
    assert.equal(params.get('standIn'), '0', call.url);
    assert.equal(params.getAll('standIn').length, 1, call.url);
    assert.equal(params.get('lastGood'), '1', call.url);
  }
  session.close();
});

// ─── The picture decoder ───────────────────────────────────────────────────

/** Fake browser pieces for the real decoder: object URLs, Image, canvas. */
function fakeBrowser({ width = 1280, height = 960, fail = false } = {}) {
  const log = { created: [], revoked: [], draws: [], filters: [], fills: 0 };
  const urlApi = {
    createObjectURL(blob) {
      const url = `blob:fake/${log.created.length}`;
      log.created.push({ url, blob });
      return url;
    },
    revokeObjectURL(url) {
      log.revoked.push(url);
    },
  };
  class ImageImpl {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
    }
    set src(url) {
      this._src = url;
      // The URL is still alive while the picture loads.
      log.aliveAtLoad = !log.revoked.includes(url);
      queueMicrotask(() => {
        if (fail) return this.onerror?.();
        this.naturalWidth = width;
        this.naturalHeight = height;
        this.onload?.();
      });
    }
    get src() {
      return this._src;
    }
  }
  const documentRef = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          filter: 'none',
          fillRect: () => {
            log.fills += 1;
          },
          drawImage(...args) {
            log.draws.push(args.slice(1));
            log.filters.push(this.filter);
          },
        }),
      };
    },
  };
  return { log, runtime: { urlApi, ImageImpl, documentRef } };
}

test('the decoder draws the picture into one 480x270 canvas and revokes its object URL at once', async () => {
  const { log, runtime } = fakeBrowser({ width: 1280, height: 960 });
  const canvas = await decodeWallFrame({ size: 5 }, runtime);
  assert.equal(WALL_FRAME_WIDTH, 480);
  assert.equal(WALL_FRAME_HEIGHT, 270);
  assert.equal(canvas.width, 480);
  assert.equal(canvas.height, 270);
  assert.equal(log.created.length, 1);
  assert.equal(log.aliveAtLoad, true);
  assert.deepEqual(log.revoked, [log.created[0].url]);
  // A 4:3 picture is fitted whole, centred, not stretched, and drawn last,
  // without a filter.
  assert.equal(log.draws.length, 2);
  const [x, y, w, h] = log.draws[1];
  assert.equal(h, 270);
  assert.equal(w, 360);
  assert.equal(x, 60);
  assert.equal(y, 0);
  assert.equal(log.filters[1], 'none');
  // Bring-up: the bars beside it were flat black in the real wall. Under it
  // a dark, blurred copy covers the whole canvas (480x360, centred).
  assert.deepEqual(log.draws[0], [0, -45, 480, 360]);
  assert.equal(log.filters[0], WALL_FILL_FILTER);
  assert.match(WALL_FILL_FILTER, /blur\(\d+px\)/);
  assert.match(WALL_FILL_FILTER, /brightness\(0\.\d+\)/);
});

test('a 16:9 picture fills the canvas and needs no blurred copy', async () => {
  const { log, runtime } = fakeBrowser({ width: 1280, height: 720 });
  await decodeWallFrame({ size: 5 }, runtime);
  assert.deepEqual(log.draws, [[0, 0, 480, 270]]);
  assert.deepEqual(log.filters, ['none']);
});

test('bytes that do not decode reject, and the object URL is revoked all the same', async () => {
  const { log, runtime } = fakeBrowser({ fail: true });
  await assert.rejects(decodeWallFrame({ size: 5 }, runtime));
  assert.deepEqual(log.revoked, [log.created[0].url]);
  assert.equal(log.draws.length, 0);
});

test('without a browser the decoder gives nothing instead of failing', async () => {
  assert.equal(
    await decodeWallFrame(
      {},
      { urlApi: null, ImageImpl: null, documentRef: null },
    ),
    null,
  );
});
