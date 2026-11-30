import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOTION_STORAGE_KEY,
  MOTION_TIMES,
  PAN_MAX,
  SOUND_SETTINGS_EVENT,
  airCentre,
  bellWeight,
  detentCrossed,
  detentDue,
  detentFrequency,
  lensLevel,
  lensPartials,
  levelAt,
  octavesOf,
  startMotionSound,
  turnLevel,
  turnPan,
} from './motionSound.js';

const near = (a, b, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

test('the lens: one octave per factor of ten in height, higher when nearer', () => {
  near(octavesOf(1e6) - octavesOf(1e7), 1);
  assert.ok(octavesOf(5e5) > octavesOf(2.3e7));
  // A quarter decade nearer lifts every partial by a quarter octave.
  const far = lensPartials(1e6 * Math.pow(10, 0.6));
  const nearer = lensPartials(1e6 * Math.pow(10, 0.35));
  for (let k = 0; k < 3; k++) near(nearer[k] / far[k], Math.pow(2, 0.25), 1e-9);
  // Partials an octave apart; a whole decade gives the same set again.
  const a = lensPartials(3.7e6);
  near(a[1] / a[0], 2);
  near(a[2] / a[1], 2);
  const b = lensPartials(3.7e5);
  for (let k = 0; k < 3; k++) near(a[k], b[k], 1e-6);
});

test('the bell: centred at 320 Hz, its weights sum to 1 at every height', () => {
  near(bellWeight(320), 1);
  assert.ok(bellWeight(320 / Math.pow(2, 1.5)) < 0.02);
  assert.ok(bellWeight(320 * Math.pow(2, 1.5)) < 0.02);
  const out = new Float64Array(6);
  for (let h = 50; h < 4e7; h *= 1.37) {
    lensPartials(h, out);
    near(out[3] + out[4] + out[5], 1, 1e-12);
    for (let k = 0; k < 3; k++) {
      assert.ok(out[k] >= 113 - 1e-6 && out[k] <= 905 + 1e-6, `${out[k]}`);
    }
  }
  assert.equal(lensPartials(1e6, out), out, 'writes into what it is given');
});

test('the lens level follows the speed; attack 40 ms, release 250 ms', () => {
  assert.equal(lensLevel(0), 0);
  assert.equal(lensLevel(0.01), 0, 'a crawl is still');
  assert.ok(lensLevel(0.3) > 0.1);
  assert.ok(lensLevel(1) > lensLevel(0.3));
  near(lensLevel(-1.5), 1);
  near(lensLevel(9), 1);
  assert.equal(airCentre(0), 500);
  assert.equal(airCentre(1.5), 2500);
  assert.equal(airCentre(-30), 2500);

  const rise = {
    from: 0,
    target: 1,
    t0: 0,
    tau: 0.04 / 3,
    releaseTau: 0.25 / 5,
    staleAt: Infinity,
  };
  assert.ok(levelAt(rise, 0.04) >= 0.95);
  assert.equal(levelAt(rise, 0), 0);
  const fall = {
    from: 1,
    target: 0,
    t0: 0,
    tau: 0.25 / 5,
    releaseTau: 0.25 / 5,
    staleAt: Infinity,
  };
  assert.ok(levelAt(fall, 0.25) <= 0.02);
  assert.equal(levelAt(fall, 0.4), 0, 'under 1e-3 reads as silence');
  // A level nobody refreshes falls by itself.
  const stale = { ...rise, staleAt: 0.12 };
  assert.ok(levelAt(stale, 0.1) > 0.9);
  assert.equal(levelAt(stale, 0.12 + 0.45), 0);
});

test('detents: exactly at the powers of ten, both ways, once', () => {
  assert.equal(detentCrossed(4.1, 4), 4, 'reaching 10,000 km going in');
  assert.ok(
    Number.isNaN(detentCrossed(4, 3.9)),
    'leaving it is not a second one',
  );
  assert.equal(detentCrossed(3.9, 4), 4, 'reaching it going out');
  assert.ok(Number.isNaN(detentCrossed(4, 4.1)));
  assert.equal(detentCrossed(Math.log10(23000), 3.9), 4);
  assert.equal(detentCrossed(0.2, -0.3), 0, '1 km');
  assert.equal(detentCrossed(-0.5, -1), -1, '100 m');
  assert.ok(Number.isNaN(detentCrossed(-1, -1.5)), 'nothing under 100 m');
  assert.ok(Number.isNaN(detentCrossed(5.5, 4.5)), 'nothing over 10,000 km');
  assert.equal(detentCrossed(3.5, 5.5), 4, 'the nearest one in range');
  assert.equal(detentCrossed(2.5, 0.5), 1, 'the last one passed');
  assert.ok(Number.isNaN(detentCrossed(3, 3)));
  assert.ok(Number.isNaN(detentCrossed(Number.NaN, 3)));
  assert.equal(detentDue(-Infinity, 0), true);
  assert.equal(detentDue(1000, 1119), false);
  assert.equal(detentDue(1000, 1120), true);
  assert.ok(detentFrequency(-1) > detentFrequency(4), 'higher when nearer');
  near(detentFrequency(4), 523.25);
});

test('the wind: level with the turn rate, panned to the side the view moves to', () => {
  assert.equal(turnLevel(0), 0);
  assert.equal(turnLevel(0.01), 0);
  assert.ok(turnLevel(0.5) > 0);
  near(turnLevel(-10), 1);
  assert.ok(turnPan(1, 2) > 0);
  assert.ok(turnPan(-1, 2) < 0);
  assert.equal(turnPan(0, 0), 0);
  near(turnPan(50, 2), PAN_MAX);
  near(turnPan(-50, 2), -PAN_MAX);
});

// ---- The engine, with a fake AudioContext, camera, frame loop and window.

function fakeParam(name, log, node) {
  let value = 0;
  const param = {
    calls: [],
    get value() {
      return value;
    },
    set value(v) {
      if (node.connected) log.push(`set-after-connect:${name}`);
      value = v;
    },
  };
  for (const method of [
    'setValueAtTime',
    'linearRampToValueAtTime',
    'exponentialRampToValueAtTime',
    'setTargetAtTime',
    'cancelScheduledValues',
    'cancelAndHoldAtTime',
  ]) {
    param[method] = (...args) => {
      param.calls.push([method, ...args]);
      if (method === 'setTargetAtTime' || method === 'setValueAtTime')
        param.last = args[0];
      return param;
    };
  }
  return param;
}

function fakeContext(log, { failBuild = false } = {}) {
  const ctx = {
    sampleRate: 8000,
    state: 'running',
    currentTime: 0,
    destination: { name: 'destination' },
    nodes: [],
    resume() {
      log.push('resume');
      this.state = 'running';
      return Promise.resolve();
    },
    suspend() {
      log.push('suspend');
      this.state = 'suspended';
      return Promise.resolve();
    },
    close() {
      log.push('close');
      this.state = 'closed';
      return Promise.resolve();
    },
  };
  const node = (kind, params) => {
    const n = {
      kind,
      connected: false,
      started: 0,
      stopped: 0,
      connect() {
        n.connected = true;
      },
      disconnect() {},
      start() {
        n.started += 1;
      },
      stop() {
        n.stopped += 1;
      },
    };
    for (const p of params) n[p] = fakeParam(`${kind}.${p}`, log, n);
    ctx.nodes.push(n);
    return n;
  };
  ctx.createGain = () => node('gain', ['gain']);
  ctx.createOscillator = () => {
    if (failBuild) throw new Error('no output device');
    return node('oscillator', ['frequency']);
  };
  ctx.createBufferSource = () => node('buffer', ['playbackRate']);
  ctx.createBiquadFilter = () => node('biquad', ['frequency', 'Q']);
  ctx.createStereoPanner = () => node('panner', ['pan']);
  ctx.createDynamicsCompressor = () =>
    node('compressor', ['threshold', 'knee', 'ratio', 'attack', 'release']);
  ctx.createBuffer = (channels, length, rate) => {
    const data = new Float32Array(length);
    return { channels, length, rate, getChannelData: () => data };
  };
  return ctx;
}

const R = 6371000;
function fakeCamera() {
  const cam = {
    height: 2.3e7,
    lon: 0,
    heading: 0,
    flying: false,
    handlers: {},
    commandHooks: [],
    on(event, cb) {
      (cam.handlers[event] ??= []).push(cb);
      return () => {
        cam.handlers[event] = cam.handlers[event].filter((f) => f !== cb);
      };
    },
    onCommand(cb) {
      cam.commandHooks.push(cb);
      return () => {};
    },
    emit(event) {
      for (const cb of cam.handlers[event] ?? []) cb();
    },
    pose() {
      const r = R + cam.height;
      const c = Math.cos(cam.lon);
      const s = Math.sin(cam.lon);
      const ch = Math.cos(cam.heading);
      const sh = Math.sin(cam.heading);
      // Over the equator looking down: east is (-s, c, 0), north is z.
      return {
        height: cam.height,
        position: { x: r * c, y: r * s, z: 0 },
        direction: { x: -c, y: -s, z: 0 },
        up: { x: -s * sh, y: c * sh, z: ch },
        right: { x: -s * ch, y: c * ch, z: -sh },
      };
    },
  };
  return cam;
}

function fixture({
  stored = null,
  createContext,
  hidden = false,
  camera,
} = {}) {
  const listeners = new Map();
  const log = [];
  let clock = 1000;
  let timers = [];
  let timerId = 0;
  const contexts = [];
  const ports = { cam: fakeCamera() };
  const ticks = [];
  const frame = {
    on(phase, cb) {
      assert.equal(phase, 'preUpdate');
      ticks.push(cb);
      return () => ticks.splice(ticks.indexOf(cb), 1);
    },
  };
  const doc = {
    visibilityState: hidden ? 'hidden' : 'visible',
    hidden,
    listeners: new Map(),
    addEventListener(name, fn) {
      this.listeners.set(name, fn);
    },
    removeEventListener(name) {
      this.listeners.delete(name);
    },
  };
  const win = {
    document: doc,
    performance: { now: () => clock },
    localStorage: {
      getItem: (key) => (key === MOTION_STORAGE_KEY ? stored : null),
    },
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    setTimeout(fn, ms) {
      timers.push({ id: ++timerId, at: clock + ms, fn });
      return timerId;
    },
    clearTimeout(id) {
      timers = timers.filter((t) => t.id !== id);
    },
  };
  const state = { patrol: false, screen: false };
  const dispose = startMotionSound({
    windowRef: win,
    documentRef: doc,
    camera: camera ?? (() => ports.cam),
    frame: () => frame,
    patrolling: () => state.patrol,
    screenOwned: () => state.screen,
    createContext:
      createContext ??
      (() => {
        const ctx = fakeContext(log);
        contexts.push(ctx);
        return ctx;
      }),
  });
  const advance = (ms, each) => {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 1000 / 60);
      for (const ctx of contexts)
        if (ctx.state === 'running') ctx.currentTime = clock / 1000;
      each?.(clock);
      for (const cb of [...ticks]) cb({ now: clock });
      const due = timers.filter((t) => t.at <= clock);
      timers = timers.filter((t) => t.at > clock);
      for (const t of due) t.fn();
    }
  };
  const fire = (name, event = {}) =>
    listeners.get(name)?.({ isTrusted: true, ...event });
  const motion = () => win.__mixantirMotion.state();
  return {
    // The frame loop's listeners: a hidden page gives no frames.
    ticks,
    win,
    doc,
    get cam() {
      return ports.cam;
    },
    ports,
    log,
    contexts,
    advance,
    fire,
    motion,
    state,
    dispose,
  };
}

/** Zoom from `from` to `to` metres over `ms`, log-even, then stand. */
function zoom(f, from, to, ms) {
  f.cam.emit('moveStart');
  const start = f.win.performance.now();
  f.advance(ms, (now) => {
    const s = Math.min(1, (now - start) / ms);
    f.cam.height = from * Math.pow(to / from, s);
  });
}

test('no audio node is made before a press; then sources start once', () => {
  const f = fixture();
  zoom(f, 2.3e7, 5e5, 1500);
  assert.equal(f.contexts.length, 0, 'nothing before a gesture');
  assert.equal(f.motion().context, 'none');
  assert.equal(f.motion().detents, 0, 'nothing played, nothing counted');
  f.fire('pointerdown');
  assert.equal(f.contexts.length, 1);
  const sources = f.contexts[0].nodes.filter((n) =>
    ['oscillator', 'buffer'].includes(n.kind),
  );
  assert.equal(sources.length, 5);
  for (const n of sources) assert.equal(n.started, 1);
  f.fire('pointerdown');
  assert.equal(f.contexts.length, 1, 'one context');
  f.dispose();
  assert.equal(f.contexts[0].state, 'closed');
  assert.equal(f.win.__mixantirMotion, undefined);
});

test('a zoom: the lens sounds, the pitch rises, two detents, silence 400 ms after', () => {
  const f = fixture();
  f.fire('pointerdown');
  f.cam.emit('moveStart');
  const start = f.win.performance.now();
  let during = 0;
  let firstOctaves = null;
  f.advance(1500, (now) => {
    const s = Math.min(1, (now - start) / 1500);
    f.cam.height = 2.3e7 * Math.pow(5e5 / 2.3e7, s);
    const m = f.motion();
    if (s > 0.2 && s < 0.9) during = Math.max(during, m.lens);
    if (firstOctaves === null && m.octaves !== null) firstOctaves = m.octaves;
  });
  assert.ok(during > 0.1, `lens ${during}`);
  assert.ok(f.motion().octaves > firstOctaves, 'the pitch rose');
  assert.equal(f.motion().detents, 2, '10,000 km and 1,000 km');
  assert.ok(f.motion().air > 0);
  f.advance(400);
  assert.equal(f.motion().lens, 0);
  assert.equal(f.motion().air, 0);
  // Levels only by ramps: no gain value set once its node was connected.
  assert.deepEqual(
    f.log.filter((l) => l.startsWith('set-after-connect')),
    [],
  );
  const lens = f.contexts[0].nodes.find(
    (n) =>
      n.kind === 'gain' && n.gain.calls.some((c) => c[0] === 'setTargetAtTime'),
  );
  assert.ok(lens, 'levels go through setTargetAtTime');
  f.dispose();
});

test('detents never twice within 120 ms', () => {
  const f = fixture();
  f.fire('pointerdown');
  f.cam.emit('moveStart');
  // 10,000 km to 100 km in 100 ms: two powers of ten, one ping.
  const start = f.win.performance.now();
  f.advance(100, (now) => {
    const s = Math.min(1, (now - start) / 100);
    f.cam.height = 1.05e7 * Math.pow(0.95e5 / 1.05e7, s);
  });
  assert.equal(f.motion().detents, 1);
  f.dispose();
});

test('a turn at one height: wind, no lens, panned to the side it moves to', () => {
  const f = fixture();
  f.fire('pointerdown');
  f.cam.emit('moveStart');
  let wind = 0;
  let lens = 0;
  let pan = 0;
  f.advance(600, () => {
    f.cam.lon += 0.01;
    wind = Math.max(wind, f.motion().wind);
    lens = Math.max(lens, f.motion().lens);
    pan = f.motion().pan;
  });
  assert.ok(wind > 0, `wind ${wind}`);
  assert.equal(lens, 0);
  assert.ok(pan > 0, 'moving east is moving right here');
  f.advance(500);
  assert.equal(f.motion().wind, 0);
  f.dispose();
});

test('a flight over 1.2 s ends in one arrival; the patrol is heard only so, at half', () => {
  const f = fixture();
  f.fire('pointerdown');
  for (const cb of f.cam.commandHooks) cb({ kind: 'flyTo' });
  f.cam.flying = true;
  const start = f.win.performance.now();
  f.advance(2000, (now) => {
    const s = Math.min(1, (now - start) / 2000);
    f.cam.height = 3e6 * Math.pow(2.3e7 / 3e6, s);
    if (s >= 1) f.cam.flying = false;
  });
  f.advance(300);
  assert.equal(f.motion().arrivals, 1);
  // A short move does not arrive.
  f.cam.emit('moveStart');
  f.advance(400, () => {
    f.cam.lon += 0.001;
  });
  f.advance(300);
  assert.equal(f.motion().arrivals, 1);

  f.state.patrol = true;
  const detentsBefore = f.motion().detents;
  for (const cb of f.cam.commandHooks) cb({ kind: 'flyTo' });
  const before = f.contexts[0].nodes.length;
  let lens = 0;
  const s0 = f.win.performance.now();
  f.advance(2000, (now) => {
    const s = Math.min(1, (now - s0) / 2000);
    f.cam.height = 2.3e7 * Math.pow(4e5 / 2.3e7, s);
    lens = Math.max(lens, f.motion().lens);
  });
  f.advance(300);
  assert.equal(lens, 0, 'no lens under the patrol');
  assert.equal(f.motion().detents, detentsBefore);
  assert.equal(f.motion().arrivals, 2);
  const thump = f.contexts[0].nodes
    .slice(before)
    .filter((n) => n.kind === 'gain')
    .map(
      (n) => n.gain.calls.find((c) => c[0] === 'linearRampToValueAtTime')?.[1],
    )
    .filter((v) => v !== undefined);
  assert.ok(thump.length >= 1);
  near(Math.max(...thump), 0.045, 1e-9);
  f.dispose();
});

test('silent while hidden or while another surface owns the screen', () => {
  const f = fixture();
  f.fire('pointerdown');
  f.doc.visibilityState = 'hidden';
  f.doc.hidden = true;
  f.doc.listeners.get('visibilitychange')();
  zoom(f, 2.3e7, 5e5, 1200);
  let m = f.motion();
  assert.equal(m.lens + m.air + m.wind, 0);
  assert.equal(m.detents, 0);
  assert.equal(m.silencedBy, 'hidden');
  f.doc.visibilityState = 'visible';
  f.doc.hidden = false;
  f.state.screen = true;
  zoom(f, 5e5, 2.3e7, 1200);
  m = f.motion();
  assert.equal(m.lens + m.air + m.wind, 0);
  assert.equal(m.silencedBy, 'screen');
  f.dispose();
});

test('the switch: off fades, stops every source and closes; on again builds anew', () => {
  const f = fixture();
  f.fire('pointerdown');
  zoom(f, 2.3e7, 5e5, 600);
  f.fire(SOUND_SETTINGS_EVENT, {
    detail: { music: true, clicks: true, motion: false },
  });
  f.advance(300);
  const m = f.motion();
  assert.equal(m.enabled, false);
  assert.equal(m.lens + m.air + m.wind, 0);
  assert.equal(m.context, 'none');
  assert.equal(f.contexts[0].state, 'closed');
  const sources = f.contexts[0].nodes.filter((n) =>
    ['oscillator', 'buffer'].includes(n.kind),
  );
  for (const n of sources.slice(0, 5)) assert.equal(n.stopped, 1);
  zoom(f, 5e5, 2.3e7, 600);
  assert.equal(f.contexts.length, 1, 'nothing made while off');
  f.fire(SOUND_SETTINGS_EVENT, {
    detail: { music: true, clicks: true, motion: true },
  });
  assert.equal(f.contexts.length, 2, 'the switch press was the gesture');
  f.dispose();

  const off = fixture({ stored: '0' });
  off.fire('pointerdown');
  zoom(off, 2.3e7, 5e5, 600);
  assert.equal(off.contexts.length, 0, 'kept off');
  off.fire('storage', { key: MOTION_STORAGE_KEY, newValue: '1' });
  off.fire('pointerdown');
  assert.equal(off.contexts.length, 1);
  off.dispose();
});

// Bug pass 2 (SPEC 22.14): one shared close timer let an "off" that came
// within 200 ms of an off-on pair cancel the earlier graph's close, so its
// context ran for ever. Holding Enter on the switch repeats it about every
// 90 ms (macOS key repeat).
test('quick flips of the switch, 90 ms apart: every graph closes itself', () => {
  const f = fixture();
  f.fire('pointerdown');
  let on = true;
  const waiting = [];
  for (let i = 0; i < 8; i++) {
    on = !on;
    f.fire(SOUND_SETTINGS_EVENT, { detail: { motion: on } });
    waiting.push(f.motion().closing);
    f.advance(90);
  }
  assert.equal(f.contexts.length, 5, 'the first graph and one per on');
  f.advance(3000);
  const open = f.contexts.filter((c) => c.state !== 'closed');
  assert.equal(open.length, 1, 'only the graph of the last on');
  assert.equal(f.motion().context, 'running');
  for (const ctx of f.contexts.slice(0, -1)) {
    const sources = ctx.nodes.filter((n) =>
      ['oscillator', 'buffer'].includes(n.kind),
    );
    for (const n of sources.slice(0, 5)) assert.equal(n.stopped, 1);
  }
  // state() counts the graphs waiting to close: each off leaves one waiting
  // its 200 ms, and the one before it is still waiting 90 ms later.
  assert.deepEqual(waiting, [1, 1, 2, 1, 2, 1, 2, 1]);
  assert.equal(f.motion().closing, 0, 'none waits any more');
  f.dispose();
  assert.deepEqual(
    f.contexts.map((c) => c.state),
    ['closed', 'closed', 'closed', 'closed', 'closed'],
    'every context the module made is closed after dispose',
  );
});

test('dispose closes at once the graphs still waiting to close', () => {
  const f = fixture();
  f.fire('pointerdown');
  const flip = (motion) => f.fire(SOUND_SETTINGS_EVENT, { detail: { motion } });
  flip(false);
  f.advance(50);
  flip(true);
  f.advance(50);
  flip(false);
  const debug = f.win.__mixantirMotion;
  const before = debug.state();
  f.dispose();
  assert.deepEqual(
    f.contexts.map((c) => c.state),
    ['closed', 'closed'],
  );
  for (const ctx of f.contexts) {
    const sources = ctx.nodes.filter((n) =>
      ['oscillator', 'buffer'].includes(n.kind),
    );
    for (const n of sources.slice(0, 5)) assert.equal(n.stopped, 1);
  }
  assert.equal(before.context, 'none');
  assert.equal(before.closing, 2, 'two graphs were waiting to close');
  assert.equal(debug.state().closing, 0);
  // Their timers are gone with them: nothing is closed or stopped twice.
  f.advance(1000);
  assert.equal(f.log.filter((l) => l === 'close').length, 2);
});

// Bug pass 2 (SPEC 22.14): only sleep() armed the 20 s suspend, and a hidden
// page gives no frames, so a page hidden while the sampler was awake kept
// its context running until it was shown again.
test('hidden while awake: the sampler sleeps and the context is suspended 20 s later', () => {
  const f = fixture();
  f.fire('pointerdown');
  f.cam.emit('moveStart');
  f.advance(300, () => {
    f.cam.height *= 0.95;
  });
  assert.equal(f.motion().awake, true);
  f.doc.visibilityState = 'hidden';
  f.doc.hidden = true;
  f.doc.listeners.get('visibilitychange')();
  const frames = f.ticks.splice(0);
  assert.equal(f.motion().awake, false, 'asleep once hidden');
  assert.equal(f.motion().silencedBy, 'hidden');
  f.advance(MOTION_TIMES.suspendAfterMs - 1000);
  assert.equal(f.motion().context, 'running');
  f.advance(6000);
  assert.equal(f.motion().context, 'suspended', '25 s after it was hidden');
  assert.equal(f.log.filter((l) => l === 'suspend').length, 1);
  // Shown again, the next move wakes it as before.
  f.ticks.push(...frames);
  f.doc.visibilityState = 'visible';
  f.doc.hidden = false;
  f.doc.listeners.get('visibilitychange')();
  zoom(f, 5e5, 1e5, 400);
  assert.ok(f.log.lastIndexOf('resume') > f.log.indexOf('suspend'));
  assert.equal(f.motion().context, 'running');
  assert.ok(f.motion().samples > 0);
  f.dispose();
});

test('suspended after 20 s of stillness, resumed by the next move', () => {
  const f = fixture();
  f.fire('pointerdown');
  zoom(f, 2.3e7, 5e5, 500);
  f.advance(MOTION_TIMES.sleepAfterMs + 100);
  assert.equal(f.motion().awake, false, 'the sampler sleeps');
  f.advance(MOTION_TIMES.suspendAfterMs - 1000);
  assert.ok(!f.log.includes('suspend'));
  f.advance(1200);
  assert.ok(f.log.includes('suspend'));
  assert.equal(f.motion().context, 'suspended');
  zoom(f, 5e5, 1e5, 400);
  assert.ok(f.log.lastIndexOf('resume') > f.log.indexOf('suspend'));
  f.dispose();
});

test('the sampler reads the camera 30 times a second at most and sleeps when still', () => {
  const f = fixture();
  f.fire('pointerdown');
  zoom(f, 2.3e7, 5e5, 1000);
  const n = f.motion().samples;
  assert.ok(n >= 28 && n <= 31, `${n} samples in 1 s`);
  f.advance(2000);
  const asleep = f.motion().samples;
  f.advance(2000);
  assert.equal(f.motion().samples, asleep, 'nothing read while still');
  f.dispose();
});

test('refused or broken audio is silent: nothing throws, nothing is logged', () => {
  const said = [];
  const original = {
    error: console.error,
    warn: console.warn,
    log: console.log,
  };
  console.error = console.warn = console.log = (...args) => said.push(args);
  try {
    const none = fixture({ createContext: () => null });
    none.fire('pointerdown');
    zoom(none, 2.3e7, 5e5, 600);
    assert.equal(none.motion().context, 'none');
    none.dispose();

    const throws = fixture({
      createContext: () => {
        throw new Error('NotAllowedError');
      },
    });
    throws.fire('pointerdown');
    zoom(throws, 2.3e7, 5e5, 600);
    throws.dispose();

    const log = [];
    const broken = fixture({
      createContext: () => fakeContext(log, { failBuild: true }),
    });
    broken.fire('pointerdown');
    zoom(broken, 2.3e7, 5e5, 600);
    assert.equal(broken.motion().context, 'none');
    broken.dispose();

    const noCamera = startMotionSound({
      windowRef: {
        addEventListener() {},
        removeEventListener() {},
        setTimeout: () => 1,
        clearTimeout() {},
      },
      documentRef: null,
      camera: () => {
        throw new Error('no renderer');
      },
      frame: () => null,
    });
    noCamera();
    assert.equal(typeof startMotionSound({ windowRef: null }), 'function');
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(said, []);
});

test('a camera port bound later replaces the first: its moves are heard', () => {
  const f = fixture();
  f.fire('pointerdown');
  const first = f.cam;
  f.ports.cam = fakeCamera();
  f.advance(2100);
  assert.equal((first.handlers.moveStart ?? []).length, 0, 'the first let go');
  assert.equal(f.cam.handlers.moveStart.length, 1);
  for (const cb of f.cam.commandHooks) cb({ kind: 'flyTo' });
  f.cam.flying = true;
  const start = f.win.performance.now();
  f.advance(1800, (now) => {
    f.cam.height =
      3e6 * Math.pow(2.3e7 / 3e6, Math.min(1, (now - start) / 1800));
  });
  f.cam.flying = false;
  f.advance(300);
  assert.equal(f.motion().arrivals, 1);
  f.dispose();
});

test('a flight that stands still for its first frames is still heard to its end', () => {
  const f = fixture();
  f.fire('pointerdown');
  for (const cb of f.cam.commandHooks) cb({ kind: 'flyTo' });
  f.cam.emit('moveStart');
  f.cam.flying = true;
  f.advance(120);
  const start = f.win.performance.now();
  let lens = 0;
  f.advance(1800, (now) => {
    f.cam.height =
      7e5 * Math.pow(2.3e7 / 7e5, Math.min(1, (now - start) / 1800));
    lens = Math.max(lens, f.motion().lens);
  });
  f.cam.flying = false;
  f.advance(300);
  assert.ok(lens > 0.1, `lens ${lens}`);
  assert.equal(f.motion().arrivals, 1);
  f.dispose();
});

test('it never tells the music that the app sounds', () => {
  const f = fixture();
  const sent = [];
  f.win.dispatchEvent = (event) => sent.push(event);
  f.fire('pointerdown');
  zoom(f, 2.3e7, 5e5, 1500);
  f.advance(500);
  assert.deepEqual(sent, []);
  f.dispose();
});
