// FOLLOW THE SUN: the patrol that flies from one daylight camera to the next,
// one lap, and stops on any touch. Fake clock, fake layer, fake canvas.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_PATROL_ENABLED,
  CAMERA_PATROL_HEAP_CEILING_BYTES,
  CAMERA_PATROL_LAP_MEMORY_SHARE,
  CAMERA_PATROL_OFFLINE_MIN_MS,
  CAMERA_PATROL_OFFLINE_MS,
  CAMERA_PATROL_STOP_MEMORY_SHARE,
  CAMERA_PATROL_TILE_OBJECT_BYTES,
  CAMERA_PATROL_TILES_PER_PLACE,
  createCameraPatrol,
  lapFitsMemory,
  stopFitsMemory,
  tileTreeSizeOf,
  tourStops,
} from './cameraPatrol.js';
import {
  CAMERA_PATROL_FLIGHT_SEC,
  CAMERA_PATROL_GROUND_MS,
} from './cameraPatrol.js';

// ── Fake clock: owns setTimeout, clearTimeout and Date.now ──────────────────
const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  now: Date.now,
};
let clock = null;

function installClock(start = 1_700_000_000_000) {
  const timers = new Map();
  let seq = 0;
  const c = {
    now: start,
    timers,
    maxPending: 0,
    advance(ms) {
      const end = c.now + ms;
      for (;;) {
        let next = null;
        for (const timer of timers.values())
          if (timer.at <= end && (!next || timer.at < next.at)) next = timer;
        if (!next) break;
        timers.delete(next.id);
        c.now = Math.max(c.now, next.at);
        next.fn();
      }
      c.now = end;
    },
    pending: () => timers.size,
  };
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = ++seq;
    timers.set(id, { id, fn, at: c.now + Math.max(0, Number(ms) || 0) });
    c.maxPending = Math.max(c.maxPending, timers.size);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };
  globalThis.setInterval = () => {
    throw new Error('the patrol must not use setInterval');
  };
  Date.now = () => c.now;
  clock = c;
  return c;
}

afterEach(() => {
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  globalThis.setInterval = real.setInterval;
  Date.now = real.now;
  clock = null;
});

/** Let pending promise jobs run (the fake clock does not own them). */
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

// ── Fake event targets that count listeners ─────────────────────────────────
function eventTarget(extra = {}) {
  const listeners = [];
  return {
    ...extra,
    listeners,
    addEventListener(type, fn, options) {
      listeners.push({ type, fn, options });
    },
    removeEventListener(type, fn, options) {
      const capture =
        typeof options === 'boolean' ? options : Boolean(options?.capture);
      const index = listeners.findIndex(
        (entry) =>
          entry.type === type &&
          entry.fn === fn &&
          (typeof entry.options === 'boolean'
            ? entry.options
            : Boolean(entry.options?.capture)) === capture,
      );
      if (index >= 0) listeners.splice(index, 1);
    },
    dispatch(type, event = {}) {
      for (const entry of [...listeners])
        if (entry.type === type) entry.fn({ type, ...event });
    },
    count: () => listeners.length,
  };
}

function fakeDocument({ reducedMotion = false } = {}) {
  const classes = new Set();
  const doc = eventTarget({
    hidden: false,
    visibilityState: 'visible',
    body: {
      classList: {
        contains: (name) => classes.has(name),
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
      },
    },
  });
  doc.reducedMotion = reducedMotion;
  doc.defaultView = {
    matchMedia: (query) => ({
      matches:
        query === '(prefers-reduced-motion: reduce)' && doc.reducedMotion,
    }),
  };
  doc.setHidden = (hidden) => {
    doc.hidden = hidden;
    doc.visibilityState = hidden ? 'hidden' : 'visible';
    doc.dispatch('visibilitychange');
  };
  return doc;
}

const IDS = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'];

function setup({
  ids = IDS,
  enabled = true,
  reducedMotion = false,
  canvas = eventTarget(),
  focusResult = () => 'focused',
  cockpit = false,
  enableFails = false,
  autoPicture = null,
  daylight = () => true,
  stampOwnSteps = false,
  known = null,
  readTileTreeSize = undefined,
  heapLimit = undefined,
} = {}) {
  const c = installClock();
  const documentRef = fakeDocument({ reducedMotion });
  // The page's own ceiling, as Chrome and Electron give it.
  if (heapLimit !== undefined)
    documentRef.defaultView.performance = {
      memory: { jsHeapSizeLimit: heapLimit },
    };
  const calls = {
    sample: [],
    select: [],
    focus: [],
    toasts: [],
    published: [],
    enable: 0,
    deactivate: 0,
    activations: [],
  };
  const state = { enabled, active: null, cockpit };
  const panel = {
    cameraId: '',
    hasFrame: false,
    loading: false,
    feedState: '',
  };
  // What the wall knows (worldSample's `known`): its replacements can be
  // selected as well.
  const selectable = new Set(ids);
  for (const entry of known?.values() ?? [])
    if (entry?.replacedBy?.id) selectable.add(entry.replacedBy.id);
  const layer = {
    worldSample(options) {
      calls.sample.push(options);
      return {
        tiles: ids.map((id, index) => ({
          id,
          name: `Camera ${index}`,
          city: `City ${index}`,
          operator: `op-${index}`,
          lat: 10,
          lon: 100 - index * 20,
          daylight: daylight(index),
          sunDeg: daylight(index) ? 30 : -20,
        })),
        bench: [],
        ...(options?.known ? { known: known ?? new Map() } : {}),
      };
    },
    selectCamera(id) {
      calls.select.push(id);
      if (!selectable.has(id)) return false;
      state.active = id;
      return true;
    },
    focusCamera(id, durationSec) {
      calls.focus.push({ id, durationSec });
      return focusResult(id);
    },
    deactivateActiveCamera() {
      calls.deactivate += 1;
      state.active = null;
    },
  };
  const actions = {
    isLayerEnabled: () => state.enabled,
    async enableLayer() {
      calls.enable += 1;
      await Promise.resolve();
      if (enableFails) return false;
      state.enabled = true;
      return true;
    },
    runExplicitFocus(activate, focus) {
      const cameraId = activate();
      if (!cameraId) return false;
      if (state.cockpit) return false;
      // The shell stamps every explicit navigation before it flies; its
      // camera-handoff listener tells the patrol (yieldToNavigation).
      if (stampOwnSteps) patrol.yieldToNavigation();
      const result = focus(cameraId);
      calls.activations.push({ id: cameraId, at: c.now, result });
      if (autoPicture) autoPicture(cameraId, c.now);
      return result;
    },
    showToast: (message) => calls.toasts.push(message),
    // The memory guard's reader: absent unless a test hands one.
    ...(readTileTreeSize ? { readTileTreeSize } : {}),
  };
  const patrol = createCameraPatrol({
    layer,
    canvas,
    documentRef,
    readPanel: () => ({ ...panel }),
    publish: (next) => calls.published.push(next),
    actions,
  });
  const show = (id, fields = {}) =>
    Object.assign(panel, {
      cameraId: id,
      hasFrame: true,
      loading: false,
      feedState: 'live',
      ...fields,
    });
  const listenerCount = () =>
    documentRef.count() + (canvas ? canvas.count() : 0);
  return {
    clock: c,
    documentRef,
    canvas,
    layer,
    actions,
    patrol,
    calls,
    state,
    panel,
    show,
    listenerCount,
  };
}

function assertClean(env, label = '') {
  assert.equal(env.clock.pending(), 0, `${label}: no timer left`);
  assert.equal(env.listenerCount(), 0, `${label}: no listener left`);
  assert.equal(env.patrol.isRunning(), false, `${label}: not running`);
}

const activationIds = (env) => env.calls.activations.map((a) => a.id);

test('the kill switch constant is exported and on', () => {
  assert.equal(CAMERA_PATROL_ENABLED, true);
});

test('start asks for ten daylight stops, toasts once, publishes running once', async () => {
  const env = setup();
  const started = await env.patrol.start();
  assert.equal(started, true);
  assert.deepEqual(env.calls.sample, [{ count: 10, bench: 0, known: true }]);
  assert.deepEqual(env.calls.toasts, [
    'Following the sun · click the globe to stop',
  ]);
  assert.deepEqual(env.calls.published, [{ running: true }]);
  assert.equal(env.patrol.isRunning(), true);
  assert.deepEqual(activationIds(env), ['c0']);
  assert.deepEqual(env.calls.focus[0], { id: 'c0', durationSec: 3.5 });
  assert.equal(env.calls.enable, 0, 'Cameras already on: not enabled again');
  env.patrol.stop('user');
  assertClean(env, 'after stop');
});

test('stops come in the order given, one lap, then it stops over the last camera', async () => {
  const env = setup({ autoPicture: (id) => env.show(id) });
  await env.patrol.start();
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  assert.equal(env.state.active, 'c9', 'the last camera stays selected');
  assert.equal(env.calls.deactivate, 0);
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  assertClean(env, 'after the lap');
  env.clock.advance(10 * 60_000);
  assert.equal(env.calls.activations.length, 10, 'it never loops');
});

test('at hours with few daylight operators the lap visits only the daylight stops', async () => {
  // The world pick puts daylight first and fills up with night cameras.
  for (const count of [6, 2]) {
    const env = setup({
      daylight: (index) => index < count,
      autoPicture: (id) => env.show(id),
    });
    assert.equal(await env.patrol.start(), true);
    assert.deepEqual(env.calls.sample, [{ count: 10, bench: 0, known: true }]);
    env.clock.advance(20 * 60_000);
    assert.deepEqual(activationIds(env), IDS.slice(0, count), 'shorter lap');
    assert.equal(env.state.active, IDS[count - 1], 'over the last daylight');
    assertClean(env, `after the lap of ${count}`);
  }
});

test('with fewer than two daylight stops the sample is taken as it is', async () => {
  for (const daylight of [(index) => index === 0, () => false]) {
    const env = setup({ daylight, autoPicture: (id) => env.show(id) });
    assert.equal(await env.patrol.start(), true);
    env.clock.advance(20 * 60_000);
    assert.deepEqual(activationIds(env), IDS);
    assertClean(env, 'after the whole sample');
  }
});

test('never two activations inside 15 s, even with instant pictures', async () => {
  const env = setup({ autoPicture: (id) => env.show(id) });
  await env.patrol.start();
  env.clock.advance(20 * 60_000);
  const times = env.calls.activations.map((a) => a.at);
  for (let i = 1; i < times.length; i += 1)
    assert.ok(times[i] - times[i - 1] >= 15_000, `gap ${i} is at least 15 s`);
  assert.ok(env.clock.maxPending <= 1, 'never two timers');
});

test('a picture shown late gives 12 s after the picture', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.clock.advance(8_000);
  env.show('c0');
  env.clock.advance(11_000); // 19 s: not yet
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(1_600); // 20.6 s: 12 s after the picture plus one tick
  assert.equal(env.calls.activations.length, 2);
  const gap = env.calls.activations[1].at - t0;
  assert.ok(gap >= 20_000 && gap <= 20_600, `gap ${gap}`);
  env.patrol.destroy();
  assertClean(env, 'after destroy');
});

test('a picture shown at once still waits for the 15 s floor', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.show('c0');
  env.clock.advance(14_900);
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(700);
  assert.equal(env.calls.activations.length, 2);
  assert.ok(env.calls.activations[1].at - t0 >= 15_000);
  env.patrol.stop();
});

test('a picture of another camera does not count for this stop', async () => {
  const env = setup();
  await env.patrol.start();
  // The panel still shows nothing of c0: the old camera's id is ignored.
  env.show('other', { hasFrame: true });
  env.panel.cameraId = '';
  env.clock.advance(24_000);
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(1_600);
  assert.equal(env.calls.activations.length, 2, 'moved on at the 25 s cap');
  env.patrol.stop();
});

test('no picture at all moves on at the 25 s cap', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.clock.advance(24_900);
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(700);
  assert.equal(env.calls.activations.length, 2);
  const gap = env.calls.activations[1].at - t0;
  assert.ok(gap >= 25_000 && gap <= 25_600, `gap ${gap}`);
  env.patrol.stop();
});

test('a late picture never pushes a stop past 25 s', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.clock.advance(20_000);
  env.show('c0');
  env.clock.advance(5_600);
  assert.equal(env.calls.activations.length, 2);
  assert.ok(env.calls.activations[1].at - t0 <= 25_600);
  env.patrol.stop();
});

test('an offline stop is cut short: 5 s after the panel says so, never sooner than 8 s', () => {
  assert.equal(CAMERA_PATROL_OFFLINE_MS, 5_000);
  assert.equal(CAMERA_PATROL_OFFLINE_MIN_MS, 8_000);
});

for (const feedState of ['offline', 'unavailable']) {
  test(`an ${feedState} camera is left 5 s after the panel says so`, async () => {
    const env = setup();
    await env.patrol.start();
    const t0 = env.calls.activations[0].at;
    // The state arrives late, at 6 s. The offline card is a picture in the
    // panel (hasFrame), so without the no-picture rule this stop would last
    // until 6 s + 12 s = 18 s; an unavailable camera until the 25 s cap.
    env.clock.advance(6_000);
    env.show('c0', { hasFrame: feedState === 'offline', feedState });
    env.clock.advance(4_900); // 10.9 s
    assert.equal(env.calls.activations.length, 1);
    env.clock.advance(700); // 11.6 s: 5 s after the reading plus one tick
    assert.equal(env.calls.activations.length, 2);
    const gap = env.calls.activations[1].at - t0;
    assert.ok(gap >= 11_000 && gap <= 11_600, `gap ${gap}`);
    env.patrol.stop();
  });

  test(`an ${feedState} camera seen at once is still shown for 8 s`, async () => {
    const env = setup({
      autoPicture: (id) =>
        env.show(id, { hasFrame: feedState === 'offline', feedState }),
    });
    await env.patrol.start();
    const t0 = env.calls.activations[0].at;
    env.clock.advance(7_900);
    assert.equal(env.calls.activations.length, 1, 'not before 8 s');
    env.clock.advance(700);
    assert.equal(env.calls.activations.length, 2);
    const gap = env.calls.activations[1].at - t0;
    assert.ok(gap >= 8_000 && gap <= 8_600, `gap ${gap}`);
    env.patrol.stop();
  });
}

test('an offline reading late in a stop never pushes it past 25 s', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.clock.advance(22_000);
  env.show('c0', { hasFrame: false, feedState: 'offline' });
  env.clock.advance(3_600);
  assert.equal(env.calls.activations.length, 2);
  const gap = env.calls.activations[1].at - t0;
  assert.ok(gap >= 25_000 && gap <= 25_600, `gap ${gap}`);
  env.patrol.stop();
});

test('a stop whose camera comes back with a picture keeps the picture timing', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  // Offline for a moment at 1 s, then the picture at 2 s: 15 s floor, as
  // for any stop with a picture (12 s after it would be 14 s).
  env.clock.advance(1_000);
  env.show('c0', { hasFrame: false, feedState: 'offline' });
  env.clock.advance(1_000);
  env.show('c0');
  env.clock.advance(12_900); // 14.9 s
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(700);
  assert.equal(env.calls.activations.length, 2);
  const gap = env.calls.activations[1].at - t0;
  assert.ok(gap >= 15_000 && gap <= 15_600, `gap ${gap}`);
  env.patrol.stop();
});

test('an offline stop paused while hidden keeps its 5 s of visible time', async () => {
  const env = setup();
  await env.patrol.start();
  env.clock.advance(9_000);
  env.show('c0', { hasFrame: false, feedState: 'offline' });
  env.clock.advance(1_000); // 10 s: seen offline at 9 to 9.5 s
  env.documentRef.setHidden(true);
  env.clock.advance(5 * 60_000);
  assert.equal(env.calls.activations.length, 1, 'nothing while hidden');
  env.documentRef.setHidden(false);
  const back = env.clock.now;
  env.clock.advance(3_000);
  assert.equal(env.calls.activations.length, 1, 'not yet: 4 s visible after');
  env.clock.advance(1_600);
  assert.equal(env.calls.activations.length, 2);
  const visibleAfter = env.calls.activations[1].at - back;
  assert.ok(
    visibleAfter >= 3_500 && visibleAfter <= 4_600,
    `visible ${visibleAfter}`,
  );
  env.patrol.stop();
});

const inputs = [
  ['pointerdown on the globe', (env) => env.canvas.dispatch('pointerdown')],
  ['wheel on the globe', (env) => env.canvas.dispatch('wheel')],
  ['Escape', (env) => env.documentRef.dispatch('keydown', { key: 'Escape' })],
];
for (const [name, fire] of inputs) {
  test(`${name} stops it at once and leaves nothing behind`, async () => {
    const env = setup({ autoPicture: (id) => env.show(id) });
    await env.patrol.start();
    env.clock.advance(16_000);
    assert.equal(env.calls.activations.length, 2);
    fire(env);
    assertClean(env, name);
    assert.deepEqual(env.calls.published.at(-1), { running: false });
    assert.equal(env.state.active, 'c1', 'the camera on screen stays');
    env.clock.advance(5 * 60_000);
    assert.equal(env.calls.activations.length, 2, 'no further stop');
  });
}

test('the Escape listener is on the document in the capture phase', async () => {
  const env = setup();
  await env.patrol.start();
  const keydown = env.documentRef.listeners.find((l) => l.type === 'keydown');
  assert.ok(keydown, 'keydown listener present while running');
  assert.equal(
    typeof keydown.options === 'boolean'
      ? keydown.options
      : keydown.options?.capture,
    true,
  );
  env.patrol.stop();
});

test('other keys do not stop it', async () => {
  const env = setup();
  await env.patrol.start();
  env.documentRef.dispatch('keydown', { key: 'h' });
  env.documentRef.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(env.patrol.isRunning(), true);
  env.patrol.stop();
});

test('Cameras switched off stops it within one tick', async () => {
  const env = setup();
  await env.patrol.start();
  env.clock.advance(3_000);
  env.state.enabled = false;
  env.clock.advance(600);
  assertClean(env, 'Cameras off');
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  env.clock.advance(60_000);
  assert.equal(env.calls.activations.length, 1);
});

for (const name of [
  'cockpit-mode',
  'scene-playback-mode',
  'recording-mode',
  'ui-clean-view',
  'stories-mode',
]) {
  test(`${name} on the body stops it within one tick`, async () => {
    const env = setup();
    await env.patrol.start();
    env.clock.advance(2_000);
    env.documentRef.body.classList.add(name);
    env.clock.advance(600);
    assertClean(env, name);
    env.clock.advance(60_000);
    assert.equal(env.calls.activations.length, 1);
  });

  test(`${name} on the body refuses to start`, async () => {
    const env = setup();
    env.documentRef.body.classList.add(name);
    assert.equal(await env.patrol.start(), false);
    assert.equal(env.calls.activations.length, 0);
    assert.deepEqual(env.calls.published, []);
    assert.deepEqual(env.calls.toasts, []);
    assertClean(env, `refused on ${name}`);
  });
}

for (const result of [
  'tracking-holds-view',
  'no-active-camera',
  'cockpit-active',
]) {
  test(`a focus result of ${result} ends the patrol`, async () => {
    const env = setup({
      focusResult: (id) => (id === 'c1' ? result : 'focused'),
      autoPicture: (id) => env.show(id),
    });
    await env.patrol.start();
    env.clock.advance(16_000);
    assert.equal(env.calls.activations.length, 2);
    assertClean(env, result);
    assert.deepEqual(env.calls.published.at(-1), { running: false });
    env.clock.advance(60_000);
    assert.equal(env.calls.activations.length, 2);
  });
}

test('a refusal by the navigation policy (Cockpit) ends it with no toast of its own', async () => {
  const env = setup({ autoPicture: (id) => env.show(id) });
  await env.patrol.start();
  env.state.cockpit = true; // runExplicitFocus returns false, as the shell does
  env.clock.advance(16_000);
  assertClean(env, 'cockpit refusal');
  assert.equal(env.calls.toasts.length, 1, 'only the start toast');
});

test('a first stop that is refused does not start the patrol', async () => {
  const env = setup({ focusResult: () => 'tracking-holds-view' });
  assert.equal(await env.patrol.start(), false);
  assertClean(env, 'refused first stop');
  const runs = env.calls.published.filter((p) => p.running);
  const stops = env.calls.published.filter((p) => !p.running);
  assert.equal(runs.length, stops.length, 'every running: true is undone');
});

test('a camera picked by the person ends the patrol', async () => {
  const env = setup();
  await env.patrol.start();
  env.show('c0');
  env.clock.advance(3_000);
  env.show('someone-else');
  env.clock.advance(600);
  assertClean(env, 'camera changed');
  assert.equal(env.calls.activations.length, 1);
});

test('a navigation that is not the patrol’s own stops it (search, Reset view, compass, voice)', async () => {
  const env = setup({ autoPicture: (id) => env.show(id) });
  await env.patrol.start();
  env.clock.advance(16_000);
  assert.equal(env.calls.activations.length, 2);
  env.patrol.yieldToNavigation();
  assertClean(env, 'another navigation');
  assert.deepEqual(env.calls.published.at(-1), { running: false });
  assert.equal(env.state.active, 'c1', 'the camera on screen stays');
  env.clock.advance(5 * 60_000);
  assert.equal(env.calls.activations.length, 2, 'no stop overrides it');
});

test('the patrol’s own stops are navigations too, and do not stop it', async () => {
  const env = setup({
    stampOwnSteps: true,
    autoPicture: (id) => env.show(id),
  });
  assert.equal(await env.patrol.start(), true, 'the first stop counts not');
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS, 'the whole lap');
  assertClean(env, 'after a lap with stamped stops');
});

test('a navigation during the enable wait starts nothing', async () => {
  const env = setup({ enabled: false });
  const pending = env.patrol.start();
  env.patrol.yieldToNavigation();
  assert.equal(await pending, false);
  await settle();
  assert.equal(env.calls.activations.length, 0);
  assert.deepEqual(env.calls.published, []);
  assertClean(env, 'navigated while enabling');
});

test('a navigation with no patrol running does nothing', () => {
  const env = setup();
  env.patrol.yieldToNavigation();
  assert.deepEqual(env.calls.published, []);
  assertClean(env, 'idle');
});

test('it pauses while the page is hidden and goes on after', async () => {
  const env = setup();
  await env.patrol.start();
  const t0 = env.calls.activations[0].at;
  env.clock.advance(5_000);
  env.documentRef.setHidden(true);
  assert.equal(env.clock.pending(), 0, 'no timer while hidden');
  env.clock.advance(10 * 60_000);
  assert.equal(env.calls.activations.length, 1, 'nothing while hidden');
  assert.equal(env.patrol.isRunning(), true, 'paused, not stopped');
  env.documentRef.setHidden(false);
  const back = env.clock.now;
  env.clock.advance(19_000); // 5 s + 19 s = 24 s of visible time
  assert.equal(env.calls.activations.length, 1);
  env.clock.advance(1_600);
  assert.equal(env.calls.activations.length, 2);
  const visible = env.calls.activations[1].at - back + 5_000;
  assert.ok(visible >= 25_000 && visible <= 25_600, `visible ${visible}`);
  assert.ok(env.calls.activations[1].at - t0 > 10 * 60_000);
  env.patrol.stop();
  assertClean(env, 'after hidden');
});

test('fewer than two stops does not start', async () => {
  for (const ids of [[], ['only']]) {
    const env = setup({ ids });
    assert.equal(await env.patrol.start(), false);
    assert.deepEqual(env.calls.published, []);
    assert.deepEqual(env.calls.toasts, []);
    assert.equal(env.calls.activations.length, 0);
    assertClean(env, `${ids.length} stops`);
  }
});

test('reduced motion does not start', async () => {
  const env = setup({ reducedMotion: true });
  assert.equal(await env.patrol.start(), false);
  assert.deepEqual(env.calls.sample, []);
  assert.deepEqual(env.calls.published, []);
  assertClean(env, 'reduced motion');
});

test('Cameras off: it is switched on with the injected action, then the patrol starts', async () => {
  const env = setup({ enabled: false });
  assert.equal(await env.patrol.start(), true);
  assert.equal(env.calls.enable, 1);
  assert.deepEqual(activationIds(env), ['c0']);
  env.patrol.stop();
  assertClean(env, 'after enable');
});

test('a failed enable does not start', async () => {
  const env = setup({ enabled: false, enableFails: true });
  assert.equal(await env.patrol.start(), false);
  assert.deepEqual(env.calls.published, []);
  assertClean(env, 'failed enable');
});

test('an enable that throws does not start and leaves nothing', async () => {
  const env = setup({ enabled: false });
  env.actions.enableLayer = async () => {
    throw new Error('list down');
  };
  assert.equal(await env.patrol.start(), false);
  assertClean(env, 'enable threw');
});

test('a stop during the enable wait starts nothing', async () => {
  const env = setup({ enabled: false });
  const pending = env.patrol.start();
  env.patrol.stop('user');
  assert.equal(await pending, false);
  await settle();
  assert.equal(env.calls.activations.length, 0);
  assert.deepEqual(env.calls.published, []);
  assertClean(env, 'stopped while enabling');
});

test('a touch during the enable wait starts nothing', async () => {
  const env = setup({ enabled: false });
  const pending = env.patrol.start();
  env.canvas.dispatch('pointerdown');
  assert.equal(await pending, false);
  assert.equal(env.calls.activations.length, 0);
  assertClean(env, 'touched while enabling');
});

test('a second start while running starts no second patrol', async () => {
  const env = setup();
  await env.patrol.start();
  const before = env.listenerCount();
  assert.equal(await env.patrol.start(), true);
  assert.equal(env.listenerCount(), before, 'no second set of listeners');
  assert.equal(env.calls.activations.length, 1);
  assert.equal(env.calls.published.length, 1);
  env.clock.advance(5 * 60_000);
  assert.ok(env.clock.maxPending <= 1, 'never two timers');
  env.patrol.stop();
});

test('two starts at once share one start', async () => {
  const env = setup({ enabled: false });
  const [a, b] = await Promise.all([env.patrol.start(), env.patrol.start()]);
  assert.equal(a, true);
  assert.equal(b, true);
  assert.equal(env.calls.enable, 1);
  assert.equal(env.calls.sample.length, 1);
  assert.equal(env.calls.published.length, 1);
  env.patrol.stop();
  assertClean(env, 'after double start');
});

test('listeners exist only between start and stop', async () => {
  const env = setup();
  assert.equal(env.listenerCount(), 0, 'none before start');
  await env.patrol.start();
  assert.ok(env.canvas.count() >= 2, 'pointerdown and wheel on the canvas');
  assert.ok(env.documentRef.count() >= 2, 'keydown and visibilitychange');
  env.patrol.stop();
  assertClean(env, 'after stop');
  env.patrol.stop();
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
});

test('destroy leaves nothing and a later start is refused', async () => {
  const env = setup();
  await env.patrol.start();
  env.clock.advance(4_000);
  env.patrol.destroy();
  assertClean(env, 'after destroy');
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  assert.equal(await env.patrol.start(), false);
  assertClean(env, 'start after destroy');
  env.patrol.destroy();
});

test('destroy during the enable wait leaves nothing', async () => {
  const env = setup({ enabled: false });
  const pending = env.patrol.start();
  env.patrol.destroy();
  assert.equal(await pending, false);
  assertClean(env, 'destroyed while enabling');
  assert.deepEqual(env.calls.published, []);
});

test('it works without a canvas', async () => {
  const env = setup({ canvas: null });
  assert.equal(await env.patrol.start(), true);
  env.documentRef.dispatch('keydown', { key: 'Escape' });
  assertClean(env, 'no canvas');
});

test('the whole lap is paced at least 15 s after a picture, at least 8 s after an offline stop, and at most 25.5 s per stop', async () => {
  // A mixed lap: some pictures early, some late, one offline, one never.
  const plan = {
    c0: 1_000,
    c1: 9_000,
    c2: 'offline',
    c3: null,
    c4: 2_000,
    c5: 14_000,
    c6: 0,
    c7: 'unavailable',
    c8: 6_000,
    c9: 3_000,
  };
  const env = setup({
    autoPicture: (id) => {
      const what = plan[id];
      if (what === 'offline' || what === 'unavailable')
        env.show(id, { hasFrame: false, feedState: what });
      else if (what === null)
        // Nothing at all: no picture and no word (the previous stop's
        // offline word does not stay on the panel).
        Object.assign(env.panel, {
          cameraId: id,
          hasFrame: false,
          feedState: '',
        });
      else {
        Object.assign(env.panel, {
          cameraId: id,
          hasFrame: false,
          feedState: '',
        });
        setTimeout(() => env.show(id), what);
      }
    },
  });
  await env.patrol.start();
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  const times = env.calls.activations.map((a) => a.at);
  for (let i = 1; i < times.length; i += 1) {
    const gap = times[i] - times[i - 1];
    const left = IDS[i - 1];
    const offline = plan[left] === 'offline' || plan[left] === 'unavailable';
    const floor = offline ? 8_000 : 15_000;
    assert.ok(gap >= floor && gap <= 25_500, `gap ${i}: ${gap}`);
    if (offline) assert.ok(gap <= 8_600, `offline stop ${left} cut: ${gap}`);
  }
  assertClean(env, 'after mixed lap');
});

// ── What the wall already knows (polish round A1) ───────────────────────────

/** A pick as worldSample gives it. */
const pick = (id, lon, daylight = true, operator = `op-${id}`) => ({
  id,
  name: `Camera ${id}`,
  city: `City ${id}`,
  operator,
  lat: 10,
  lon,
  daylight,
  sunDeg: daylight ? 30 : -20,
});

test('a camera the wall found offline is never a stop; one it has no answer for stays', async () => {
  const known = new Map([
    ['c1', { picture: false, replacedBy: null }],
    ['c4', { picture: false, replacedBy: null }],
    ['c0', { picture: true, replacedBy: null }],
  ]);
  const env = setup({ known, autoPicture: (id) => env.show(id) });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(
    activationIds(env),
    IDS.filter((id) => id !== 'c1' && id !== 'c4'),
  );
  assert.ok(!env.calls.select.includes('c1'));
  assert.ok(!env.calls.select.includes('c4'));
  assertClean(env, 'after a lap without the offline cameras');
});

test("the wall's daylight replacement with a picture takes the place, east to west", async () => {
  // c2 (lon 60) gave its box to r2 (lon 75, daylight, a picture): r2 flies
  // between c1 (80) and c2's old neighbour c3 (40).
  const known = new Map([
    ['c2', { picture: false, replacedBy: pick('r2', 75) }],
    ['r2', { picture: true, replacedBy: null }],
  ]);
  const env = setup({ known, autoPicture: (id) => env.show(id) });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), [
    'c0',
    'c1',
    'r2',
    'c3',
    'c4',
    'c5',
    'c6',
    'c7',
    'c8',
    'c9',
  ]);
  assertClean(env, 'after a lap with a replacement');
});

test('a replacement at night, without a picture or with no answer yet does not take the place', () => {
  const tiles = [pick('a', 90), pick('b', 60), pick('c', 30), pick('d', 0)];
  const known = new Map([
    ['a', { picture: false, replacedBy: pick('ra', 80, false) }],
    ['ra', { picture: true, replacedBy: null }],
    ['b', { picture: false, replacedBy: pick('rb', 50) }],
    ['rb', { picture: false, replacedBy: null }],
    ['c', { picture: false, replacedBy: pick('rc', 20) }],
  ]);
  assert.deepEqual(tourStops(tiles, known), ['d']);
});

test("a box's second replacement with a picture takes the place", () => {
  const tiles = [pick('a', 90), pick('b', 60), pick('c', 30)];
  const known = new Map([
    ['b', { picture: false, replacedBy: pick('rb', 50) }],
    ['rb', { picture: false, replacedBy: pick('rb2', 10) }],
    ['rb2', { picture: true, replacedBy: null }],
  ]);
  assert.deepEqual(tourStops(tiles, known), ['a', 'c', 'rb2']);
  // A replacement chain that turns back on itself ends.
  const loop = new Map([
    ['b', { picture: false, replacedBy: pick('rb', 50) }],
    ['rb', { picture: false, replacedBy: pick('b', 60) }],
  ]);
  assert.deepEqual(tourStops(tiles, loop), ['a', 'c']);
});

test('a replacement already among the stops, or of an operator already there, is not added twice', () => {
  const tiles = [pick('a', 90), pick('b', 60), pick('c', 30)];
  const sameId = new Map([
    ['b', { picture: false, replacedBy: pick('c', 30) }],
    ['c', { picture: true, replacedBy: null }],
  ]);
  assert.deepEqual(tourStops(tiles, sameId), ['a', 'c']);
  const sameOperator = new Map([
    ['b', { picture: false, replacedBy: pick('rb', 50, true, 'OP-A ') }],
    ['rb', { picture: true, replacedBy: null }],
  ]);
  const withOperators = tiles.map((tile) => ({
    ...tile,
    operator: `op-${tile.id}`,
  }));
  assert.deepEqual(tourStops(withOperators, sameOperator), ['a', 'c']);
});

test('the day rule applies after the offline cameras are left out', () => {
  // Two daylight places, one of them offline: one daylight stop is left, so
  // the lap takes the sample as it is, without the offline camera.
  const tiles = [
    pick('a', 90),
    pick('b', 60),
    pick('n1', 120, false),
    pick('n2', -30, false),
  ];
  const known = new Map([['b', { picture: false, replacedBy: null }]]);
  assert.deepEqual(tourStops(tiles, known), ['a', 'n1', 'n2']);
  // Without what the wall knows: the two daylight places.
  assert.deepEqual(tourStops(tiles, null), ['a', 'b']);
  assert.deepEqual(tourStops(tiles), ['a', 'b']);
  assert.deepEqual(tourStops(null, known), []);
});

test('with fewer than two stops left the tour flies the pick as it is, each offline stop cut short', async () => {
  // After a short outage the wall can know nearly every camera as offline.
  // The button then still starts a tour (the pick as it is, as before the
  // wall's knowledge was read); each offline stop is left after 8 s.
  const known = new Map(
    IDS.slice(1).map((id) => [id, { picture: false, replacedBy: null }]),
  );
  const env = setup({
    known,
    autoPicture: (id) =>
      id === 'c0'
        ? env.show(id)
        : env.show(id, { hasFrame: true, feedState: 'offline' }),
  });
  assert.equal(await env.patrol.start(), true);
  assert.deepEqual(env.calls.toasts, [
    'Following the sun · click the globe to stop',
  ]);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  const at = env.calls.activations.map((a) => a.at);
  for (let i = 2; i < at.length; i += 1) {
    const gap = at[i] - at[i - 1];
    assert.ok(gap >= 8_000 && gap <= 8_600, `offline stop ${i - 1}: ${gap}`);
  }
  assertClean(env, 'after the lap of the pick as it is');
});

test('with exactly two stops left the tour flies those two only', async () => {
  const known = new Map(
    IDS.slice(2).map((id) => [id, { picture: false, replacedBy: null }]),
  );
  const env = setup({ known, autoPicture: (id) => env.show(id) });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), ['c0', 'c1']);
  assertClean(env, 'after a lap of two');
});

// ── The memory guard (round 2, M1) ──────────────────────────────────────────
// With a Cesium ion token the globe's tile tree grows by about 32,000 tile
// objects of about 2,900 bytes for each new street-level place and is only
// released by a reload. The tour reads its size before a lap and before each
// next stop, through one injected reader; null means unknown (the keyless
// globe) and the tour runs as before.

const MEMORY_TOAST = 'Memory is nearly full · reload the window to tour again';
const START_TOAST = 'Following the sun · click the globe to stop';

test('the guard’s figures are the measured ones, with the 60 % and 70 % shares', () => {
  assert.equal(CAMERA_PATROL_TILE_OBJECT_BYTES, 2_900);
  assert.equal(CAMERA_PATROL_TILES_PER_PLACE, 32_000);
  assert.equal(CAMERA_PATROL_HEAP_CEILING_BYTES, 4 * 1024 ** 3);
  assert.equal(CAMERA_PATROL_LAP_MEMORY_SHARE, 0.6);
  assert.equal(CAMERA_PATROL_STOP_MEMORY_SHARE, 0.7);
});

test('a lap fits while (tiles + stops × 32,000) × 2,900 bytes stays under 60 % of the ceiling', () => {
  const ceiling = 4 * 1024 ** 3;
  // 0.6 × 4 GiB / 2,900 bytes = 888,613.9 tile objects; ten stops add 320,000.
  assert.equal(lapFitsMemory(568_613, 10, ceiling), true);
  assert.equal(lapFitsMemory(568_614, 10, ceiling), false);
  // Fewer stops leave room for a larger tree.
  assert.equal(lapFitsMemory(568_614, 2, ceiling), true);
  // Unknown size: the guard lets it run.
  assert.equal(lapFitsMemory(null, 10, ceiling), true);
});

test('a next stop fits while (tiles + 32,000) × 2,900 bytes stays under 70 % of the ceiling', () => {
  const ceiling = 4 * 1024 ** 3;
  // 0.7 × 4 GiB / 2,900 bytes = 1,036,716.2 tile objects.
  assert.equal(stopFitsMemory(1_004_716, ceiling), true);
  assert.equal(stopFitsMemory(1_004_717, ceiling), false);
  assert.equal(stopFitsMemory(null, ceiling), true);
  // A page with half the ceiling: half the room.
  assert.equal(stopFitsMemory(1_004_716, 2 * 1024 ** 3), false);
});

test('the tile count is read from the tileset’s statistics, hidden or shown; anything else is unknown', () => {
  const tileset = (count, { show = true, destroyed = false } = {}) => ({
    show,
    isDestroyed: () => destroyed,
    statistics: { numberOfTilesTotal: count },
  });
  assert.equal(tileTreeSizeOf(tileset(32_125)), 32_125);
  // A hidden tileset keeps its tree, so it still counts.
  assert.equal(tileTreeSizeOf(tileset(28_449, { show: false })), 28_449);
  assert.equal(tileTreeSizeOf(tileset(0)), 0);
  // A destroyed tileset still answers its old count: its tree is gone.
  assert.equal(tileTreeSizeOf(tileset(90_000, { destroyed: true })), null);
  for (const missing of [null, undefined, {}, { statistics: null }])
    assert.equal(tileTreeSizeOf(missing), null);
  for (const odd of [NaN, -1, Infinity, '125', null])
    assert.equal(tileTreeSizeOf(tileset(odd)), null);
  const throwing = {
    isDestroyed: () => false,
    get statistics() {
      throw new Error('destroyed');
    },
  };
  assert.equal(tileTreeSizeOf(throwing), null);
});

// Review 2026-11-23 (guard, finding 2): the count is CesiumJS's own
// `statistics.numberOfTilesTotal`, which the library marks private. Read
// from the real class, so that a library update that renames it fails here
// instead of switching the guard off in silence.
test('the tile count reads the real CesiumJS tileset', async (t) => {
  // Imported first: its Resource module builds one XMLHttpRequest at load
  // to probe for blob support (it sends nothing).
  const { Cesium3DTileset, Resource } = await import('cesium');
  const requests = [];
  const saved = {
    fetch: globalThis.fetch,
    XMLHttpRequest: globalThis.XMLHttpRequest,
  };
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    throw new Error('no request may be made');
  };
  globalThis.XMLHttpRequest = class {
    constructor() {
      requests.push('xhr');
    }
  };
  t.after(() => {
    globalThis.fetch = saved.fetch;
    globalThis.XMLHttpRequest = saved.XMLHttpRequest;
  });
  const tileset = new Cesium3DTileset({});
  assert.equal(tileTreeSizeOf(tileset), 0, 'a new tileset');
  const box = { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const tile = (children) => ({
    boundingVolume: box,
    geometricError: 1,
    content: { uri: 'tile.glb' },
    ...(children ? { children } : {}),
  });
  // A root with three children, one of them with two: six tile headers.
  const json = {
    asset: { version: '1.1' },
    geometricError: 10,
    root: {
      boundingVolume: box,
      geometricError: 10,
      refine: 'REPLACE',
      children: [tile(), tile(), tile([tile(), tile()])],
    },
  };
  tileset.loadTileset(
    new Resource({ url: 'http://localhost/tileset.json' }),
    json,
  );
  assert.equal(tileTreeSizeOf(tileset), 6, 'six tile headers read');
  tileset.show = false;
  assert.equal(tileTreeSizeOf(tileset), 6, 'a hidden tileset keeps its count');
  tileset.destroy();
  assert.equal(tileTreeSizeOf(tileset), null, 'a destroyed tileset');
  assert.deepEqual(requests, [], 'no request');
});

test('unknown size (no reader, or a reader that answers null): the tour runs as today', async () => {
  for (const readTileTreeSize of [undefined, () => null, () => NaN]) {
    const env = setup({ readTileTreeSize, autoPicture: (id) => env.show(id) });
    assert.equal(await env.patrol.start(), true);
    env.clock.advance(20 * 60_000);
    assert.deepEqual(activationIds(env), IDS);
    assert.deepEqual(env.calls.toasts, [START_TOAST]);
    assertClean(env, 'unknown size');
  }
});

test('a reader that throws is unknown: the tour runs as today', async () => {
  let reads = 0;
  const env = setup({
    readTileTreeSize: () => {
      reads += 1;
      throw new Error('statistics gone');
    },
    autoPicture: (id) => env.show(id),
  });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  assert.deepEqual(env.calls.toasts, [START_TOAST]);
  // Read before the lap and before each of the nine next stops.
  assert.equal(reads, 10);
  assertClean(env, 'throwing reader');
});

test('a small tree runs the whole lap', async () => {
  const env = setup({
    readTileTreeSize: () => 125,
    autoPicture: (id) => env.show(id),
  });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  assert.deepEqual(env.calls.toasts, [START_TOAST]);
  assertClean(env, 'small tree');
});

test('a tree just small enough for the lap starts it', async () => {
  const env = setup({
    readTileTreeSize: () => 568_613,
    autoPicture: (id) => env.show(id),
  });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), IDS);
  assert.deepEqual(env.calls.toasts, [START_TOAST]);
  assertClean(env, 'tree at the lap limit');
});

test('a tree too large for the lap refuses the start and leaves everything as it was', async () => {
  const env = setup({ readTileTreeSize: () => 568_614 });
  env.state.active = 'before';
  assert.equal(await env.patrol.start(), false);
  assert.deepEqual(env.calls.toasts, [MEMORY_TOAST], 'one toast, why');
  assert.deepEqual(env.calls.select, [], 'no camera selected');
  assert.equal(env.calls.activations.length, 0, 'no camera activated');
  assert.equal(env.state.active, 'before', 'the camera on screen stays');
  assert.deepEqual(env.calls.published, [], 'the pill still reads LIVE');
  assertClean(env, 'refused for memory');
  env.clock.advance(5 * 60_000);
  assert.equal(env.calls.activations.length, 0);
  assert.equal(env.calls.toasts.length, 1);
});

test('the start limit counts the stops of this lap', async () => {
  // Two daylight stops (64,000 more tile objects) fit where ten (320,000)
  // would not.
  const env = setup({
    readTileTreeSize: () => 568_614,
    daylight: (index) => index < 2,
    autoPicture: (id) => env.show(id),
  });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), ['c0', 'c1']);
  assertClean(env, 'short lap');
});

test('the page’s own ceiling is used when the browser gives it', async () => {
  // Half the ceiling: the tree that fits under 4 GiB does not fit.
  const env = setup({
    readTileTreeSize: () => 568_613,
    heapLimit: 2 * 1024 ** 3,
  });
  assert.equal(await env.patrol.start(), false);
  assert.deepEqual(env.calls.toasts, [MEMORY_TOAST]);
  assertClean(env, 'smaller ceiling');
  // A ceiling the browser cannot give: 4 GiB.
  for (const heapLimit of [0, NaN, 'big']) {
    const other = setup({ readTileTreeSize: () => 568_613, heapLimit });
    assert.equal(await other.patrol.start(), true);
    other.patrol.stop();
    assertClean(other, `ceiling ${String(heapLimit)}`);
  }
});

test('a tree that grows past the stop limit during the lap ends it at that stop, with one toast', async () => {
  const tree = { size: 125 };
  const env = setup({
    readTileTreeSize: () => tree.size,
    autoPicture: (id) => {
      env.show(id);
      // The third stop's place turns out much larger than a usual one.
      tree.size = id === 'c2' ? 1_004_717 : tree.size + 32_000;
    },
  });
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), ['c0', 'c1', 'c2'], 'ends at c2');
  assert.equal(env.state.active, 'c2', 'the last camera stays selected');
  assert.equal(env.calls.deactivate, 0);
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  assert.deepEqual(env.calls.toasts, [START_TOAST, MEMORY_TOAST]);
  // It ends when the stop is due, as a lap's end does.
  const at = env.calls.activations.map((a) => a.at);
  assert.ok(at[2] - at[1] >= 15_000);
  assertClean(env, 'ended for memory');
  env.clock.advance(10 * 60_000);
  assert.equal(env.calls.toasts.length, 2, 'the toast once');
});

/**
 * One page life: laps of `length` stops, the tree growing 32,000 tile
 * objects per stop from a freshly loaded page (125, as measured).
 */
async function pageLife({ length, start = 125, heapLimit } = {}) {
  const tree = { size: start };
  const env = setup({
    ids: IDS.slice(0, length),
    readTileTreeSize: () => tree.size,
    heapLimit,
    autoPicture: (id) => {
      env.show(id);
      tree.size += 32_000;
    },
  });
  const laps = [];
  for (let lap = 0; lap < 6; lap += 1) {
    const before = env.calls.activations.length;
    const started = await env.patrol.start();
    env.clock.advance(20 * 60_000);
    laps.push({ started, stops: env.calls.activations.length - before });
    assertClean(env, `lap ${lap + 1}`);
    if (!started) break;
  }
  return { env, laps, tree };
}

test('with the measured figures: three full laps of nine stops in one page life, the fourth refused', async () => {
  for (const heapLimit of [undefined, 4_294_705_152]) {
    const { env, laps, tree } = await pageLife({ length: 9, heapLimit });
    assert.deepEqual(laps, [
      { started: true, stops: 9 },
      { started: true, stops: 9 },
      { started: true, stops: 9 },
      { started: false, stops: 0 },
    ]);
    // 864,125 tile objects × 2,900 bytes = about 2.5 GB after three laps.
    assert.equal(tree.size, 864_125);
    assert.deepEqual(env.calls.toasts, [
      START_TOAST,
      START_TOAST,
      START_TOAST,
      MEMORY_TOAST,
    ]);
  }
});

test('laps of ten stops: two full laps, the third refused', async () => {
  const { laps, tree } = await pageLife({ length: 10 });
  assert.deepEqual(laps, [
    { started: true, stops: 10 },
    { started: true, stops: 10 },
    { started: false, stops: 0 },
  ]);
  assert.equal(tree.size, 640_125);
});

test('the guard’s verdict is readable: unknown on the keyless globe, then the figures', () => {
  const keyless = setup();
  assert.deepEqual(keyless.patrol.memoryVerdict(), {
    tiles: null,
    ceilingBytes: 4 * 1024 ** 3,
    lapStops: null,
    lap: true,
    nextStop: true,
  });
  assert.deepEqual(keyless.calls.sample, [], 'no sample for an unknown size');
  const tree = { size: 125 };
  const env = setup({
    readTileTreeSize: () => tree.size,
    heapLimit: 4_294_705_152,
  });
  assert.deepEqual(env.patrol.memoryVerdict(), {
    tiles: 125,
    ceilingBytes: 4_294_705_152,
    lapStops: 10,
    lap: true,
    nextStop: true,
  });
  tree.size = 1_100_000;
  const full = env.patrol.memoryVerdict();
  assert.equal(full.lap, false);
  assert.equal(full.nextStop, false);
  // Reading the verdict changes nothing.
  assert.deepEqual(env.calls.toasts, []);
  assert.equal(env.calls.activations.length, 0);
  assertClean(env, 'after reading the verdict');
  // With Cameras off the lap's stops are not known yet.
  const off = setup({ enabled: false, readTileTreeSize: () => 125 });
  assert.equal(off.patrol.memoryVerdict().lapStops, null);
  assert.deepEqual(off.calls.sample, []);
});

// ── The 3D ground (round 3, G1 to G6) ───────────────────────────────────────
// With Google's 3D tiles the ground of a far place is a blank stand-in for
// some seconds after the jump, and it can hide the camera's picture screen
// in the scene. A stop with a picture then also stays 8 s after the ground
// was first seen settled: two true answers of the injected reader on ticks
// in a row, both at least the 3.5 s flight after the activation. Never past
// 25 s. A reader that is missing, answers null (no 3D tiles) or anything but
// true or false, or throws leaves the stop's timing as it was.

/**
 * Hands the tour a ground reader that answers `answer(ms since the current
 * stop's activation, that stop's index)`; an Error answer is thrown.
 * @returns {{index: number, ms: number, value: *}[]} Every read.
 */
function groundReader(env, answer) {
  const reads = [];
  env.actions.readGroundSettled = () => {
    const last = env.calls.activations.at(-1);
    const index = env.calls.activations.length - 1;
    const ms = last ? env.clock.now - last.at : -1;
    const value = answer(ms, index);
    reads.push({ index, ms, value });
    if (value instanceof Error) throw value;
    return value;
  };
  return reads;
}

/** A ground that settles `atMs` after each activation and stays settled. */
const settlesAt = (atMs) => (ms) => ms >= atMs;

/**
 * What the panel shows at each stop: `plan[id]` is the ms until its picture
 * (0: at once, the default), null for no picture and no word, or
 * `{offline: ms}` for the offline word after that many ms.
 */
function answerPanel(env, plan, id) {
  const what = id in plan ? plan[id] : 0;
  Object.assign(env.panel, {
    cameraId: id,
    hasFrame: false,
    loading: true,
    feedState: '',
  });
  if (what === null) return;
  const show =
    typeof what === 'object'
      ? () => env.show(id, { hasFrame: false, feedState: 'offline' })
      : () => env.show(id);
  const after = typeof what === 'object' ? what.offline : what;
  if (after === 0) show();
  else setTimeout(show, after);
}

/** The ms between each activation and the next. */
const gapsOf = (env) =>
  env.calls.activations
    .slice(1)
    .map((a, i) => a.at - env.calls.activations[i].at);

/**
 * A tour of three cameras with the panel answering as `plan` says and the
 * ground as `answer` says; the first stop's length.
 */
async function firstStop(answer, plan = {}) {
  const env = setup({
    ids: ['c0', 'c1', 'c2'],
    autoPicture: (id) => answerPanel(env, plan, id),
  });
  const reads = answer === undefined ? [] : groundReader(env, answer);
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(30_000);
  assert.ok(env.calls.activations.length >= 2, 'the first stop ended');
  const gap = gapsOf(env)[0];
  env.patrol.stop();
  assertClean(env, 'after the first stop');
  return { env, reads, gap };
}

test('the ground’s figure: a stop stays 8 s after its ground settled, counted from the end of the 3.5 s flight', () => {
  assert.equal(CAMERA_PATROL_GROUND_MS, 8_000);
  assert.equal(CAMERA_PATROL_FLIGHT_SEC, 3.5);
});

test('no ground reader, or one that answers null or anything but true or false: every stop keeps today’s timing', async () => {
  // Picture at once (15 s), at 7.8 s (seen on the 8 s tick: 20 s), none
  // (25 s); the fourth stop ends the lap.
  const plan = { c0: 0, c1: 7_800, c2: null, c3: 0 };
  for (const reader of [
    undefined,
    () => null,
    () => undefined,
    () => 1,
    () => 'true',
    () => NaN,
    () => ({}),
  ]) {
    const env = setup({
      ids: ['c0', 'c1', 'c2', 'c3'],
      autoPicture: (id) => answerPanel(env, plan, id),
    });
    if (reader) env.actions.readGroundSettled = reader;
    assert.equal(await env.patrol.start(), true);
    env.clock.advance(20 * 60_000);
    assert.deepEqual(activationIds(env), ['c0', 'c1', 'c2', 'c3']);
    assert.deepEqual(gapsOf(env), [15_000, 20_000, 25_000], String(reader));
    assertClean(env, `reader ${String(reader)}`);
  }
});

test('a ground settled from the first tick after the flight: 15 s, as today', async () => {
  const { gap, reads } = await firstStop(() => true);
  assert.equal(gap, 15_000);
  assert.equal(reads[0].ms, 500, 'read from the first tick of the stop');
});

test('a ground that settles at 6 s: still 15 s', async () => {
  const { gap } = await firstStop(settlesAt(6_000));
  assert.equal(gap, 15_000);
});

test('a ground that settles at 14 s: the stop ends at 22 s', async () => {
  const { gap } = await firstStop(settlesAt(14_000));
  assert.equal(gap, 22_000);
});

test('a ground that settles at 20 s: the stop ends at the 25 s limit', async () => {
  const { gap } = await firstStop(settlesAt(20_000));
  assert.equal(gap, 25_000);
});

test('a ground that never settles: the stop runs to the 25 s limit', async () => {
  const { gap } = await firstStop(() => false);
  assert.equal(gap, 25_000);
});

test('true on single ticks only, never two in a row: not settled, 25 s', async () => {
  // True at 3.5 s, 4.5 s, 5.5 s ..., false at 4 s, 5 s, 6 s ...
  const { gap, reads } = await firstStop(
    (ms) => ms >= 3_500 && (ms / 500) % 2 === 1,
  );
  assert.ok(reads.some((read) => read.value === true));
  assert.equal(gap, 25_000);
});

test('a true during the flight is the place flown from: it does not count', async () => {
  // True during the flight, false after it.
  const during = await firstStop((ms) => ms < 3_500);
  assert.equal(during.gap, 25_000);
  // True at 3.0 s (in flight) and 3.5 s, false after: the pair needs both
  // ticks at or after the flight's end.
  const straddling = await firstStop((ms) => ms <= 3_500);
  assert.equal(straddling.gap, 25_000);
  // True from the flight's last tick on: settled at 3.5 s, so 15 s.
  const after = await firstStop((ms) => ms >= 3_000);
  assert.equal(after.gap, 15_000);
});

test('the first of the two true answers may be the tick at the flight’s end itself: true at 3.5 s and 4 s only, 15 s', async () => {
  const { gap } = await firstStop((ms) => ms === 3_500 || ms === 4_000);
  assert.equal(gap, 15_000);
});

test('once the ground was seen settled, a later false does not undo it: true at 14 s and 14.5 s only, 22 s', async () => {
  const { gap } = await firstStop((ms) => ms === 14_000 || ms === 14_500);
  assert.equal(gap, 22_000);
});

test('a ground that settles late holds a late picture’s stop to the later of the two', async () => {
  // Picture at 11.8 s (seen at 12 s: 24 s), ground at 14 s (22 s): 24 s.
  const late = await firstStop(settlesAt(14_000), { c0: 11_800 });
  assert.equal(late.gap, 24_000);
  // Picture at 4.8 s (seen at 5 s: 17 s), ground at 12 s (20 s): 20 s.
  const ground = await firstStop(settlesAt(12_000), { c0: 4_800 });
  assert.equal(ground.gap, 20_000);
  // No picture at all: the ground does not shorten the 25 s.
  const none = await firstStop(() => true, { c0: null });
  assert.equal(none.gap, 25_000);
});

test('a null in the middle of a stop: today’s timing for that stop from then on, the next stop reads the ground again', async () => {
  // Loading, then null once at 10 s, then settled from 10.5 s: today's 15 s.
  const once = await firstStop((ms) =>
    ms < 10_000 ? false : ms === 10_000 ? null : true,
  );
  assert.equal(once.gap, 15_000);
  // Settled at 14 s (due at 22 s), null at 18 s: today's due time (15 s)
  // has passed, so it moves on at that tick.
  const late = await firstStop((ms) => (ms === 18_000 ? null : ms >= 14_000));
  assert.equal(late.gap, 18_000);
  // The null counts for its own stop only.
  const env = setup({
    ids: ['c0', 'c1', 'c2'],
    autoPicture: (id) => env.show(id),
  });
  groundReader(env, (ms, index) =>
    index === 0 && ms === 10_000 ? null : false,
  );
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(gapsOf(env), [15_000, 25_000]);
  assertClean(env, 'after a lap with one null');
});

test('a reader that throws counts as null', async () => {
  let reads = 0;
  const always = setup({
    ids: ['c0', 'c1', 'c2', 'c3'],
    autoPicture: (id) => always.show(id),
  });
  always.actions.readGroundSettled = () => {
    reads += 1;
    throw new Error('globe gone');
  };
  assert.equal(await always.patrol.start(), true);
  always.clock.advance(20 * 60_000);
  assert.deepEqual(gapsOf(always), [15_000, 15_000, 15_000]);
  assert.ok(reads > 0, 'it was read');
  assertClean(always, 'after a lap with a throwing reader');
  // Settled at 14 s, a throw at 18 s: today's timing from then on.
  const late = await firstStop((ms) =>
    ms === 18_000 ? new Error('globe gone') : ms >= 14_000,
  );
  assert.equal(late.gap, 18_000);
});

test('an offline stop is not held by the ground: 8 s, or 5 s after the panel says so', async () => {
  // Offline at once, the ground loading all the while: 8 s.
  const atOnce = await firstStop(() => false, { c0: { offline: 0 } });
  assert.equal(atOnce.gap, 8_000);
  // Offline at 5.8 s (seen at 6 s): 11 s.
  const later = await firstStop(() => false, { c0: { offline: 5_800 } });
  assert.equal(later.gap, 11_000);
  // A ground that settles at 4 s does not lengthen it either.
  const settled = await firstStop(settlesAt(4_000), { c0: { offline: 0 } });
  assert.equal(settled.gap, 8_000);
});

test('hidden time does not count for the ground’s 8 seconds', async () => {
  const env = setup({
    ids: ['c0', 'c1', 'c2'],
    autoPicture: (id) => env.show(id),
  });
  const ground = { settled: false };
  const reads = [];
  env.actions.readGroundSettled = () => {
    reads.push(env.clock.now);
    return ground.settled;
  };
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(14_000); // the ticks up to 14 s read the ground loading
  ground.settled = true; // seen at 14.5 s and 15 s: settled at 14.5 s
  env.clock.advance(2_000); // 16 s
  assert.equal(
    env.calls.activations.length,
    1,
    'past 15 s: the ground holds the stop',
  );
  env.documentRef.setHidden(true);
  const readsBefore = reads.length;
  env.clock.advance(5 * 60_000);
  assert.equal(reads.length, readsBefore, 'no read while hidden');
  assert.equal(env.calls.activations.length, 1, 'nothing while hidden');
  env.documentRef.setHidden(false);
  const back = env.clock.now;
  env.clock.advance(6_000);
  assert.equal(env.calls.activations.length, 1, 'not yet: 6 s visible after');
  env.clock.advance(1_000);
  assert.equal(env.calls.activations.length, 2);
  // 22.5 s of visible time in all: 16 s before hiding, 6.5 s after.
  assert.equal(env.calls.activations[1].at - back, 6_500);
  env.patrol.stop();
  assertClean(env, 'after hidden');
});

test('hidden between the two true answers: the hidden time counts for neither', async () => {
  const env = setup({
    ids: ['c0', 'c1', 'c2'],
    autoPicture: (id) => env.show(id),
  });
  const ground = { settled: false };
  env.actions.readGroundSettled = () => ground.settled;
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(13_900);
  ground.settled = true;
  env.clock.advance(100); // the tick at 14 s reads the first true
  env.documentRef.setHidden(true);
  env.clock.advance(60_000);
  env.documentRef.setHidden(false);
  const back = env.clock.now;
  env.clock.advance(30_000);
  assert.ok(env.calls.activations.length >= 2, 'the first stop ended');
  // First true at 14 s of visible time, so due at 22 s: 8 s after the return.
  assert.equal(env.calls.activations[1].at - back, 8_000);
  env.patrol.stop();
  assertClean(env, 'after hidden between the two');
});

test('a lap of three stops with mixed grounds: each stop as the rule says, the lap their sum', async () => {
  // c0: picture at once, ground at 14 s: 22 s.
  // c1: picture at 8.8 s (seen at 9 s), ground at 5 s: 21 s.
  // c2: picture at once, the ground never settles: 25 s, the lap's end.
  const ground = [settlesAt(14_000), settlesAt(5_000), () => false];
  const env = setup({
    ids: ['c0', 'c1', 'c2'],
    autoPicture: (id) => answerPanel(env, { c1: 8_800 }, id),
  });
  groundReader(env, (ms, index) => ground[index](ms));
  assert.equal(await env.patrol.start(), true);
  const t0 = env.calls.activations[0].at;
  env.clock.advance(67_900);
  assert.deepEqual(activationIds(env), ['c0', 'c1', 'c2']);
  assert.deepEqual(gapsOf(env), [22_000, 21_000]);
  assert.equal(env.patrol.isRunning(), true, 'the last stop still runs');
  env.clock.advance(100);
  assert.equal(env.patrol.isRunning(), false, 'the lap ended at 68 s');
  assert.equal(env.clock.now - t0, 22_000 + 21_000 + 25_000);
  assert.equal(env.state.active, 'c2', 'the last camera stays selected');
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  assert.deepEqual(env.calls.toasts, [START_TOAST]);
  assertClean(env, 'after the mixed lap');
});

test('with a ground reader the memory guard still ends the lap at the stop that would overfill, with one toast', async () => {
  const tree = { size: 125 };
  const env = setup({
    readTileTreeSize: () => tree.size,
    autoPicture: (id) => {
      env.show(id);
      tree.size = id === 'c2' ? 1_004_717 : tree.size + 32_000;
    },
  });
  groundReader(env, settlesAt(14_000));
  assert.equal(await env.patrol.start(), true);
  env.clock.advance(20 * 60_000);
  assert.deepEqual(activationIds(env), ['c0', 'c1', 'c2'], 'ends at c2');
  assert.deepEqual(gapsOf(env), [22_000, 22_000]);
  assert.equal(env.state.active, 'c2', 'the last camera stays selected');
  assert.deepEqual(env.calls.published, [
    { running: true },
    { running: false },
  ]);
  assert.deepEqual(env.calls.toasts, [START_TOAST, MEMORY_TOAST]);
  assertClean(env, 'ended for memory');
});

test('with a ground reader a tree too large for the lap still refuses the start, and the ground is not read', async () => {
  const env = setup({ readTileTreeSize: () => 568_614 });
  const reads = groundReader(env, () => false);
  assert.equal(await env.patrol.start(), false);
  assert.deepEqual(env.calls.toasts, [MEMORY_TOAST]);
  assert.equal(env.calls.activations.length, 0);
  assert.deepEqual(env.calls.published, []);
  env.clock.advance(5 * 60_000);
  assert.equal(reads.length, 0);
  assertClean(env, 'refused for memory with a ground reader');
});

for (const [name, fire] of inputs) {
  test(`with the ground still loading, ${name} stops it at once and leaves nothing behind`, async () => {
    const env = setup({ autoPicture: (id) => env.show(id) });
    const reads = groundReader(env, () => false);
    await env.patrol.start();
    env.clock.advance(16_000);
    assert.equal(
      env.calls.activations.length,
      1,
      'the ground holds the first stop past 15 s',
    );
    fire(env);
    assertClean(env, name);
    assert.deepEqual(env.calls.published.at(-1), { running: false });
    assert.equal(env.state.active, 'c0', 'the camera on screen stays');
    const readsAtStop = reads.length;
    env.clock.advance(5 * 60_000);
    assert.equal(env.calls.activations.length, 1, 'no further stop');
    assert.equal(reads.length, readsAtStop, 'no read after the stop');
  });
}

// Last in this file: it registers the DOM that the shell module needs, which
// the tests above do without.
test('the shell hands the tour a reader of the globe’s photoreal tileset, through the renderer’s QA handle', async (t) => {
  await import('../testSupport/registerDom.mjs');
  const { StyleManager } = await import('./applicationShell.js');
  const { useCameraWallStore } = await import('./stores/cameraWall.js');
  const { applicationPinia } = await import('./vueRuntime.js');
  const { bindRenderer } = await import('../render/rendererOf.js');
  const { provideApplicationHooks } =
    await import('../render/applicationHooks.js');
  // The scene object and its renderer, as src/render/cesium/appRenderer.js
  // binds them; its QA handle answers cesiumPhotorealOf(viewer.scene).
  const viewer = {};
  const renderer = {};
  const unbind = bindRenderer(viewer, renderer);
  let tileset = null;
  provideApplicationHooks(renderer, {
    qaHandles: {
      get tileset() {
        return tileset;
      },
    },
  });
  const layer = {
    worldSample: () => ({
      tiles: ['a', 'b', 'c'].map((id, index) => ({
        id,
        operator: `op-${id}`,
        lon: 100 - index * 40,
        daylight: true,
      })),
      bench: [],
      known: new Map(),
    }),
    openWallSession: () => ({ close() {} }),
  };
  const shell = {
    services: { cctvLayer: layer },
    _dataManager: { isEnabled: (id) => id === 'cctv' },
    viewer,
    _showToast: () => {},
  };
  StyleManager.prototype._initCameraWall.call(shell);
  const store = useCameraWallStore(applicationPinia());
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
    store.connect(null);
    store.connectPatrol(null);
    store.publish(null);
    store.publishPatrol(null);
    unbind();
  });
  const patrol = shell._cameraPatrol;
  assert.equal(typeof patrol?.memoryVerdict, 'function');
  // The keyless globe: no photoreal tileset, so the size is unknown.
  assert.equal(patrol.memoryVerdict().tiles, null);
  assert.equal(patrol.memoryVerdict().lap, true);
  // A hidden tileset still holds its tree.
  tileset = {
    show: false,
    isDestroyed: () => false,
    statistics: { numberOfTilesTotal: 28_449 },
  };
  assert.equal(patrol.memoryVerdict().tiles, 28_449);
  assert.equal(patrol.memoryVerdict().lapStops, 3);
  tileset.statistics.numberOfTilesTotal = 1_100_000;
  assert.equal(patrol.memoryVerdict().lap, false);
  tileset.isDestroyed = () => true;
  assert.equal(patrol.memoryVerdict().tiles, null);
});

// It registers the DOM the shell module needs itself, so it also runs alone.
test('the shell hands the tour a ground reader: the globe port’s tiles while the globe is hidden under them, null while the globe itself is shown', async (t) => {
  await import('../testSupport/registerDom.mjs');
  const { StyleManager } = await import('./applicationShell.js');
  const { useCameraWallStore } = await import('./stores/cameraWall.js');
  const { useCctvStore } = await import('./stores/cctv.js');
  const { applicationPinia } = await import('./vueRuntime.js');
  const { bindRenderer } = await import('../render/rendererOf.js');
  // The globe port as src/render/cesium/globe.js gives it. With Google's 3D
  // tiles the globe itself is hidden under them (src/app/scene.js).
  const port = { visible: false, settled: false, asked: [] };
  const globe = {
    isGlobeVisible: () => port.visible,
    isSettled: (kind) => {
      port.asked.push(kind);
      return port.settled;
    },
  };
  const viewer = {};
  const unbind = bindRenderer(viewer, { globe });
  const cctv = useCctvStore(applicationPinia());
  const before = { frame: cctv.frame, feed: cctv.feed };
  const layer = {
    worldSample: () => ({
      tiles: ['a', 'b', 'c'].map((id, index) => ({
        id,
        operator: `op-${id}`,
        lon: 100 - index * 40,
        daylight: true,
      })),
      bench: [],
      known: new Map(),
    }),
    openWallSession: () => ({ close() {} }),
    selectCamera: () => true,
    focusCamera: () => 'focused',
  };
  const activations = [];
  const shell = {
    services: { cctvLayer: layer },
    _dataManager: { isEnabled: (id) => id === 'cctv' },
    viewer,
    _showToast: () => {},
    _runExplicitCctvFocus(activate, focus) {
      const id = activate();
      // The first place has Google's 3D ground, loading; at the others the
      // globe itself is shown (a map style without 3D tiles).
      port.visible = id !== 'a';
      port.settled = false;
      const result = focus(id);
      activations.push({ id, at: Date.now() });
      cctv.setFrame({ cameraId: id, hasFrame: true, loading: false });
      cctv.setFeed({ state: 'live' });
      return result;
    },
  };
  StyleManager.prototype._initCameraWall.call(shell);
  const store = useCameraWallStore(applicationPinia());
  t.after(() => {
    shell._cameraPatrol?.destroy();
    shell._cameraWallControls?.destroy();
    store.connect(null);
    store.connectPatrol(null);
    store.publish(null);
    store.publishPatrol(null);
    // setFrame takes a frame only; the store's state takes null back.
    cctv.frame = before.frame;
    cctv.setFeed(before.feed);
    unbind();
  });
  // The reader itself, as the owner's page check reads it (the wall and the
  // tour are handed one actions object).
  const reader = shell._cameraWallControls?._actions?.readGroundSettled;
  assert.equal(typeof reader, 'function');
  assert.equal(reader(), false, 'the 3D tiles in view are loading');
  port.settled = true;
  assert.equal(reader(), true, 'the 3D tiles in view have loaded');
  port.visible = true;
  assert.equal(reader(), null, 'the globe itself is shown: no 3D tiles');
  port.visible = false;
  port.settled = undefined;
  assert.equal(reader(), null, 'an answer that is not true or false');
  port.settled = true;
  const { isGlobeVisible } = globe;
  delete globe.isGlobeVisible;
  assert.equal(reader(), null, 'a globe port that cannot say');
  globe.isGlobeVisible = isGlobeVisible;
  assert.deepEqual([...new Set(port.asked)], ['tiles']);
  // The tour through the shell: the first stop waits for its ground (seen
  // settled at 14 s: 22 s); the second, with the globe shown, keeps 15 s.
  const clockNow = installClock();
  assert.equal(await shell._cameraPatrol.start(), true);
  assert.deepEqual(
    activations.map((a) => a.id),
    ['a'],
  );
  clockNow.advance(13_900);
  port.settled = true;
  clockNow.advance(9_000);
  assert.deepEqual(
    activations.map((a) => a.id),
    ['a', 'b'],
  );
  assert.equal(activations[1].at - activations[0].at, 22_000);
  clockNow.advance(16_000);
  assert.deepEqual(
    activations.map((a) => a.id),
    ['a', 'b', 'c'],
  );
  assert.equal(activations[2].at - activations[1].at, 15_000);
  shell._cameraPatrol.stop();
});
