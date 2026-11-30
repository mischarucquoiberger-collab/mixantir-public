// startMusic (src/audio/startMusic.js): the options reach the music
// (src/audio/ambience.js startAmbience, here a stand-in), a window alone is
// still taken, and getAmbience() gives the handle it made, or null.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAmbience, MUSIC_GAIN, startAmbience } from './ambience.js';
import { MUSIC_KEY } from './soundSettings.js';
import { getAmbience, LATE_BED_MS, startMusic } from './startMusic.js';

const near = (a, b, eps = 0.01) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

test('startMusic passes the window and Jarvis to the music, and getAmbience gives its handle', () => {
  assert.equal(getAmbience(), null, 'before the start');
  const win = { document: {} };
  const jarvis = { on: true, markMs: 3000, bed: 0.25 };
  const seen = [];
  const handle = { setBed() {}, setDuck() {}, state: () => ({}) };
  const startImpl = (options) => {
    seen.push(options);
    return handle;
  };
  assert.equal(startMusic({ window: win, jarvis, startImpl }), handle);
  assert.equal(getAmbience(), handle);
  assert.equal(seen[0].window, win);
  assert.equal(seen[0].jarvis, jarvis);
  assert.equal(seen[0].voiceLive(), false, 'no voice session');

  // A window alone, as main.js called it before, is the window (taken as
  // options it would start on this test's own window instead): this one
  // has no <html>, so the real music gives none.
  assert.equal(startMusic({ document: {} }), null);
  assert.equal(getAmbience(), null);
  assert.equal(seen.length, 1);

  // A music that cannot start: none, and no handle.
  assert.equal(
    startMusic({
      window: win,
      startImpl: () => {
        throw new Error('no audio here');
      },
    }),
    null,
  );
  assert.equal(getAmbience(), null);
  startMusic({ window: win, startImpl: () => null });
  assert.equal(getAmbience(), null);
});

/** A window with its own timers and press listeners, run by hand. */
function waitingWindow() {
  const timers = new Map();
  const listeners = new Map();
  let seq = 0;
  return {
    document: {},
    timers,
    listeners,
    setTimeout(fn, ms) {
      timers.set(++seq, { fn, ms });
      return seq;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    runTimers() {
      for (const [id, { fn }] of [...timers]) {
        timers.delete(id);
        fn();
      }
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("with jarvis.decided the music waits for the server's word on Jarvis", async () => {
  for (const [word, expected] of [
    [true, { on: true, markMs: 3000, bed: 0.25 }],
    [false, null],
  ]) {
    const win = waitingWindow();
    const seen = [];
    const handle = { unlock() {}, state: () => ({}) };
    let answer;
    const decided = new Promise((resolve) => (answer = resolve));
    const jarvis = { on: true, markMs: 3000, bed: 0.25, decided };
    const startImpl = (options) => {
      seen.push(options);
      return handle;
    };
    assert.equal(startMusic({ window: win, jarvis, startImpl }), null);
    assert.equal(seen.length, 0, 'nothing before the word');
    answer(word);
    await settle();
    assert.equal(seen.length, 1);
    // On: the Jarvis rules without the promise; off: exactly as before.
    assert.deepEqual(seen[0].jarvis, expected);
    assert.equal(getAmbience(), handle);
    assert.equal(win.timers.size, 0, 'the wait is over');
    assert.equal(win.listeners.size, 0, 'no listener left');
  }
});

test('no word in time: the music starts as before; a press while waiting is passed on', async () => {
  const win = waitingWindow();
  const seen = [];
  let unlocked = 0;
  const handle = { unlock: () => (unlocked += 1), state: () => ({}) };
  const jarvis = {
    on: true,
    markMs: 3000,
    bed: 0.25,
    decided: new Promise(() => {}),
  };
  startMusic({
    window: win,
    jarvis,
    startImpl: (options) => {
      seen.push(options);
      return handle;
    },
  });
  assert.deepEqual([...win.listeners.keys()].sort(), [
    'keydown',
    'pointerdown',
  ]);
  win.listeners.get('pointerdown')();
  assert.equal(seen.length, 0);
  win.runTimers();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].jarvis, null, 'the old rules');
  assert.equal(unlocked, 1, 'the press reaches the music');
  assert.equal(win.listeners.size, 0);
});

// The word on Jarvis that comes late (after DECIDE_WAIT_MS), with the real
// music (src/audio/ambience.js, element volumes) on a fake clock: the web
// with no splash song, its loading screen hidden at `shownAtMs`. An
// element's volume is what reaches the speakers: MUSIC_GAIN x bed x duck x
// master x its own level.
function clockWindow({ shownAtMs = 0, music = true } = {}) {
  const win = new EventTarget();
  let t = 0;
  let id = 0;
  let timers = [];
  const made = [];
  class FakeAudio extends EventTarget {
    constructor() {
      super();
      this.paused = true;
      this.volume = 1;
      this.duration = 3740;
      this.stored = 0;
      this.since = 0;
      this.plays = 0;
      made.push(this);
    }
    get currentTime() {
      return this.paused ? this.stored : this.stored + (t - this.since) / 1000;
    }
    set currentTime(value) {
      this.stored = value;
      this.since = t;
    }
    play() {
      this.plays += 1;
      if (this.paused) {
        this.paused = false;
        this.since = t;
        this.dispatchEvent(new Event('playing'));
      }
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.stored = this.currentTime;
      this.paused = true;
    }
  }
  const loading = {
    classList: { contains: (name) => name === 'hidden' && t >= shownAtMs },
  };
  const doc = new EventTarget();
  doc.documentElement = { getAttribute: () => null };
  doc.visibilityState = 'visible';
  doc.createElement = () => new FakeAudio();
  doc.getElementById = (name) => (name === 'loading-screen' ? loading : null);
  doc.querySelectorAll = () => [];
  const store = new Map(music ? [] : [[MUSIC_KEY, '0']]);
  Object.assign(win, {
    document: doc,
    performance: { now: () => t },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
    setTimeout: (fn, ms) => {
      timers.push({ id: ++id, at: t + ms, fn, every: 0 });
      return id;
    },
    setInterval: (fn, ms) => {
      timers.push({ id: ++id, at: t + ms, fn, every: Math.max(1, ms) });
      return id;
    },
    clearTimeout: (which) => {
      timers = timers.filter((timer) => timer.id !== which);
    },
  });
  win.clearInterval = win.clearTimeout;
  win.made = made;
  win.now = () => t;
  /** The clock runs on to `end`, its timers in order. */
  win.runTo = async (end) => {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      t = next.at;
      if (next.every) next.at += next.every;
      else timers = timers.filter((timer) => timer !== next);
      next.fn();
      await settle();
    }
    t = end;
    await settle();
  };
  return win;
}

/**
 * startMusic with the real music; the word on Jarvis (`word`) at `wordAtMs`
 * (null: never). Gives the loudest volume, the volume and the state at
 * every 50 ms up to `untilMs`, and every setBed the music was asked.
 */
async function lateWord({
  word = true,
  wordAtMs = null,
  shownAtMs = 0,
  untilMs = 12000,
  music = true,
}) {
  const win = clockWindow({ shownAtMs, music });
  const beds = [];
  let made = null;
  let answer;
  const decided = new Promise((resolve) => (answer = resolve));
  startMusic({
    window: win,
    jarvis: { on: true, markMs: 3000, bed: 0.25, decided },
    startImpl: (options) =>
      startAmbience({
        ...options,
        createImpl: (createOptions) => {
          made = createAmbience({ ...createOptions, mode: 'element' });
          const setBed = made.setBed;
          made.setBed = (...args) => {
            beds.push(args);
            return setBed(...args);
          };
          return made;
        },
        watchSongsImpl: () => {},
      }),
  });
  const samples = [];
  for (let at = 0; at <= untilMs; at += 50) {
    if (wordAtMs !== null && wordAtMs > at - 50 && wordAtMs <= at) {
      await win.runTo(wordAtMs);
      answer(word);
      await settle();
    }
    await win.runTo(at);
    samples.push({
      at,
      volume: win.made[0]?.paused === false ? win.made[0].volume : 0,
      state: made?.state() ?? null,
    });
  }
  const loudest = Math.max(...samples.map((sample) => sample.volume));
  return { win, made, beds, samples, loudest };
}

const BED = MUSIC_GAIN * 0.25;

test('a late true (3.5 s, the app shown at 5.3 s): the music never sounds above the bed', async () => {
  const run = await lateWord({ wordAtMs: 3500, shownAtMs: 5300 });
  const first = run.samples.find((sample) => sample.volume > 0);
  assert.ok(first, 'it sounds');
  assert.ok(
    first.at >= 5300,
    `it comes in when the app is shown (${first.at})`,
  );
  assert.ok(run.loudest <= BED + 1e-9, `loudest ${run.loudest}`);
  near(run.samples.at(-1).volume, BED, 1e-6);
  // The old rules' time, only at the bed: set at once, before it sounds.
  assert.deepEqual(run.beds, [[0.25, 0]]);
  assert.equal(run.made.state().trigger, 'no-splash');
  assert.equal(run.win.made[0].plays, 1);
  run.made.dispose();
});

test('a true in time (1 s): exactly as before, the takeover at the mark, at the bed', async () => {
  const run = await lateWord({ wordAtMs: 1000, shownAtMs: 2000 });
  const first = run.samples.find((sample) => sample.volume > 0);
  assert.ok(first.at > 5000, `from silence at the mark (${first.at})`);
  assert.ok(run.loudest <= BED + 1e-9, `loudest ${run.loudest}`);
  near(run.samples.at(-1).volume, BED, 1e-6);
  assert.deepEqual(run.beds, [[0.25, 0]], "the mark's own bed, nothing more");
  run.made.dispose();
});

test('a false late (4 s) or no word at all: the full level, as before', async () => {
  for (const wordAtMs of [4000, null]) {
    const run = await lateWord({ word: false, wordAtMs, shownAtMs: 1000 });
    near(run.loudest, MUSIC_GAIN, 1e-6);
    near(run.samples.at(-1).volume, MUSIC_GAIN, 1e-6);
    assert.deepEqual(run.beds, [], String(wordAtMs));
    run.made.dispose();
  }
});

test('a true after the music sounds at full (shown 1 s, word 6 s): one short ramp to the bed, no restart', async () => {
  const run = await lateWord({ wordAtMs: 6000, shownAtMs: 1000 });
  const at = (ms) => run.samples.find((sample) => sample.at === ms);
  near(at(6000).volume, MUSIC_GAIN, 1e-6);
  assert.deepEqual(run.beds, [[0.25, LATE_BED_MS]]);
  // S-curve down over 300 ms, never up, then the bed for good.
  for (let ms = 6050; ms <= 6400; ms += 50)
    assert.ok(at(ms).volume <= at(ms - 50).volume + 1e-9, `${ms}`);
  assert.ok(at(6150).volume > BED && at(6150).volume < MUSIC_GAIN);
  near(at(6300).volume, BED, 1e-6);
  for (const sample of run.samples.filter((s) => s.at >= 6300))
    near(sample.volume, BED, 1e-6);
  // The same song on: one play, its time running on, one takeover.
  assert.equal(run.win.made[0].plays, 1);
  assert.ok(run.win.made.slice(1).every((element) => element.plays === 0));
  // It began at the wait's end (2.5 s, the next tick): 9.5 s of song.
  near(run.win.made[0].currentTime, (12000 - 2500) / 1000, 0.1);
  assert.equal(run.made.state().trigger, 'no-splash');
  run.made.dispose();
});

test('a late true throws nothing without the music, with a music that refuses, or with the music switched off', async () => {
  const late = async (startImpl, win = waitingWindow()) => {
    let answer;
    const decided = new Promise((resolve) => (answer = resolve));
    startMusic({
      window: win,
      jarvis: { on: true, markMs: 3000, bed: 0.25, decided },
      startImpl,
    });
    win.runTimers();
    answer(true);
    await settle();
  };
  await late(() => null);
  await late(() => {
    throw new Error('no audio here');
  });
  await late(() => ({ state: () => ({}) }));
  await late(() => ({
    sounded: true,
    setBed() {
      throw new Error('gone');
    },
  }));
  assert.equal(getAmbience()?.sounded, true);

  // The switch off: silent all along, the bed taken for when it is on.
  const run = await lateWord({ wordAtMs: 6000, shownAtMs: 1000, music: false });
  assert.equal(run.loudest, 0);
  assert.deepEqual(run.beds, [[0.25, 0]]);
  assert.equal(run.made.state().bedTo, 0.25);
  run.made.dispose();
});
