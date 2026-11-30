// The song seen in the light, as the stage builds it (SPEC 12.10 points 6
// and 8, 13.2 points 13 and 13a): the light that hugs the letters stays out
// of the swell; one strength number scales the whole pulse; a kick light
// makes the glow plainly pulse on the beat; the letters' lights are made and
// drawn once before they are needed; a pause keeps their animations, so a
// resume only sets them to the song's clock again. The stage runs in
// happy-dom with recorded animations.
import '../testSupport/registerDom.mjs';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStage } from './stage.js';
import { normalizeLook } from './look.js';
import { normalizeSongData, normalizeSongLook } from './songLook.js';

const read = (name) =>
  JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));
const LOOK_RAW = read('look.json');
const look = normalizeLook(LOOK_RAW);
const data = normalizeSongData(read('song.json'));

function recordAnimations() {
  const made = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const animation = {
      id: '',
      target: this,
      keyframes,
      options,
      startTime: 0,
      currentTime: 0,
      playState: 'running',
      effect: {
        getTiming: () => ({ delay: options?.delay ?? 0 }),
        setKeyframes: (next) => (animation.keyframes = next),
        updateTiming: () => {},
      },
      play() {
        this.playState = 'running';
      },
      pause() {
        this.playState = 'paused';
      },
      cancel() {
        this.playState = 'idle';
      },
      addEventListener() {},
      finished: Promise.resolve(),
    };
    made.push(animation);
    return animation;
  };
  return { made, stop: () => (Element.prototype.animate = real) };
}

// Every stage a test made is destroyed after it, also when the test fails
// (a stage left behind keeps its observers alive).
const stages = [];
afterEach(() => {
  for (const made of stages.splice(0)) made.destroy();
});

function stage(songLook = {}) {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.appendChild(root);
  const made = createStage({
    document,
    root,
    look,
    url: (name) => `data:,${name}`,
    wordmarkUrl: 'data:,wordmark.svg',
    lights: true,
    motion: true,
    song: {
      data,
      look: normalizeSongLook({ ...LOOK_RAW.song, ...songLook }),
    },
  });
  stages.push(made);
  return made;
}

const songAnimations = (made) =>
  made.filter((a) => typeof a.id === 'string' && a.id.startsWith('mx-song-'));
// DOM nodes are never compared in an assertion (a failure would print the
// whole page): only whether they are there.
const layer = (id) => document.querySelector(`[data-mx-layer="${id}"]`);

test('the light that hugs the letters stays out of the swell (SPEC 12.10 point 6)', () => {
  const rec = recordAnimations();
  try {
    const s = stage();
    assert.ok(Boolean(layer('ember').closest('.mx-swell')), 'the ember swells');
    assert.equal(
      Boolean(layer('bloom').closest('.mx-swell')),
      false,
      'the bloom does not',
    );
    assert.ok(
      Boolean(layer('bloom').closest('.mx-canvas')),
      'it stays in its box',
    );
    // The letters' lights are not in a swell either.
    assert.equal(
      Boolean(document.querySelector('.mx-voices').closest('.mx-swell')),
      false,
    );
    // The look says which layers stay out.
    stage({ thump: { scale: 0.01, leave: [] } });
    assert.ok(Boolean(layer('bloom').closest('.mx-swell')));
    s.destroy();
  } finally {
    rec.stop();
  }
});

test('one strength scales the pulse: the letters, the kick light, the swell, the sparks (SPEC 12.10 point 8)', () => {
  const rec = recordAnimations();
  try {
    const strengthOf = () =>
      [
        ...document.querySelectorAll('.mx-voice feComposite[data-mx-strength]'),
      ].map((node) => Number(node.getAttribute('k2')));
    const s = stage({ strength: 1.4 });
    const scaled = strengthOf();
    assert.equal(scaled.length, document.querySelectorAll('.mx-voice').length);
    assert.ok(scaled.every((k) => Math.abs(k - 1.4) < 1e-9));
    s.warmSong(40000);
    const kick = songAnimations(rec.made).filter((a) =>
      a.id.startsWith('mx-song-kick'),
    );
    assert.ok(kick.length >= 1, 'a kick light follows the kick');
    const gain = normalizeSongLook(LOOK_RAW.song).kick;
    const id = kick[0].id.replace('mx-song-kick-', '');
    const top = Math.max(...kick[0].keyframes.opacity);
    assert.ok(
      Math.abs(top - Math.min(1, gain.layers[id] * 1.4)) < 0.01,
      `the kick light's top ${top}`,
    );
    const thump = songAnimations(rec.made).find((a) =>
      a.id.startsWith('mx-song-thump'),
    );
    const widest = Math.max(
      ...thump.keyframes.transform.map((t) =>
        Number(/scale\(([\d.]+)\)/.exec(t)[1]),
      ),
    );
    const scale = normalizeSongLook(LOOK_RAW.song).thump.scale;
    assert.ok(Math.abs(widest - (1 + scale * 1.4)) < 1e-4, `swell ${widest}`);
    s.destroy();
    // Strength 0: no song light at all (the plain look; the song still plays).
    rec.made.length = 0;
    const off = stage({ strength: 0 });
    assert.equal(Boolean(document.querySelector('.mx-voices')), false);
    assert.equal(Boolean(document.querySelector('.mx-kick')), false);
    assert.equal(Boolean(document.querySelector('.mx-swell')), false);
    off.warmSong(40000);
    off.breathe(41000);
    assert.equal(songAnimations(rec.made).length, 0);
    off.destroy();
  } finally {
    rec.stop();
  }
});

test('the letters are made and drawn before they are needed: warmSong makes every song animation at once, the light start re-uses them (SPEC 13.2 point 13)', () => {
  const rec = recordAnimations();
  try {
    const s = stage();
    assert.equal(songAnimations(rec.made).length, 0, 'nothing before');
    s.warmSong(32050);
    const warm = songAnimations(rec.made);
    assert.ok(warm.length >= 24, `made at once (${warm.length})`);
    // The gates can be drawn: a tiny opacity, nobody can see it.
    for (const gate of document.querySelectorAll('.mx-voices, .mx-kick-gate')) {
      const value = Number(gate.style.opacity);
      assert.ok(value > 0 && value <= 0.002, `gate ${value}`);
    }
    // The light begins; the song is heard: the same animations, set to its clock.
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    s.breathe(33000);
    assert.equal(
      songAnimations(rec.made).length,
      warm.length,
      'none made again',
    );
    assert.ok(warm.every((a) => a.playState === 'running'));
    s.destroy();
  } finally {
    rec.stop();
  }
});

test('a pause keeps the song animations; a resume sets them to the clock again (SPEC 13.2 point 13a)', () => {
  const rec = recordAnimations();
  try {
    const s = stage();
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    s.breathe(33000);
    const first = songAnimations(rec.made);
    assert.ok(first.length >= 24);
    assert.equal(s.songLive, true);
    s.restBreath(300);
    assert.equal(s.songLive, false);
    assert.ok(
      first.every((a) => a.playState !== 'running'),
      'paused',
    );
    s.breathe(36000);
    assert.equal(s.songLive, true);
    assert.equal(
      songAnimations(rec.made).length,
      first.length,
      'none made again',
    );
    for (const a of first) {
      assert.equal(a.playState, 'running');
      const d = a.options.duration;
      assert.ok(
        Math.abs(a.currentTime - (36000 % d)) <= 100,
        `${a.id} at the clock`,
      );
    }
    s.destroy();
  } finally {
    rec.stop();
  }
});

test("the stretch the light really shows is given back, so the song's filter opens with it (a late light catches up from nothing)", () => {
  const rec = recordAnimations();
  try {
    const s = stage();
    const first = [
      { offset: 0, p: 0 },
      { offset: 1, p: 0.5 },
    ];
    assert.deepEqual(s.progress(first, 2000, 0), {
      samples: first,
      duration: 2000,
    });
    // Never on screen yet (no start time): the next stretch starts from 0.
    for (const a of rec.made) a.startTime = null;
    const shown = s.progress(
      [
        { offset: 0, p: 0.4 },
        { offset: 1, p: 0.6 },
      ],
      1000,
      0,
    );
    assert.equal(shown.samples[0].p, 0, 'from nothing');
    assert.ok(shown.duration >= 600, `over ${shown.duration} ms`);
    assert.ok(Math.abs(shown.samples.at(-1).p - 0.6) < 1e-9);
    s.destroy();
  } finally {
    rec.stop();
  }
});

// The browser's own way with play(): a paused animation that is played is
// "pending" and holds its current time until the compositor has taken it
// (about three frames, longer while the app starts), and then runs that far
// behind the song. A start time set on the document's timeline runs it at
// once (SPEC 15.1 point 3). These animations do both as Chrome does.
function timedAnimations(timeline) {
  const made = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    let start = timeline.currentTime;
    let hold = null;
    const animation = {
      id: '',
      target: this,
      keyframes,
      options,
      playState: 'running',
      pending: false,
      viaPlay: 0,
      get startTime() {
        return hold === null ? start : null;
      },
      set startTime(value) {
        start = value;
        hold = null;
        this.pending = false;
        if (this.playState !== 'idle') this.playState = 'running';
      },
      get currentTime() {
        return hold ?? timeline.currentTime - start;
      },
      set currentTime(value) {
        if (this.playState === 'running' && !this.pending)
          start = timeline.currentTime - value;
        else hold = value;
      },
      effect: {
        getTiming: () => ({ delay: options?.delay ?? 0 }),
        setKeyframes: (next) => (animation.keyframes = next),
        updateTiming: () => {},
      },
      play() {
        if (this.playState !== 'running' || this.pending) {
          hold ??= this.currentTime;
          this.pending = true;
        }
        this.playState = 'running';
        this.viaPlay += 1;
      },
      pause() {
        hold = this.currentTime;
        this.playState = 'paused';
      },
      cancel() {
        this.playState = 'idle';
      },
      addEventListener() {},
      finished: Promise.resolve(),
    };
    made.push(animation);
    return animation;
  };
  return { made, stop: () => (Element.prototype.animate = real) };
}

test("the song's light runs from the song's time at once, with no pending hold, at its start and after a resume; the breathing too (SPEC 15.1 point 3)", async () => {
  const timeline = { currentTime: performance.now() };
  Object.defineProperty(document, 'timeline', {
    configurable: true,
    get: () => timeline,
  });
  const rec = timedAnimations(timeline);
  try {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.appendChild(root);
    const s = createStage({
      document,
      root,
      look,
      envelope: read('envelope.json'),
      url: (name) => `data:,${name}`,
      wordmarkUrl: 'data:,wordmark.svg',
      lights: true,
      motion: true,
      song: { data, look: normalizeSongLook(LOOK_RAW.song) },
    });
    stages.push(s);
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    // As the song's first moment finds them: made before (the warm-up at
    // the video's black cut) and paused once it was drawn.
    s.warmSong(32050);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(
      songAnimations(rec.made).every((a) => a.playState === 'paused'),
      'resting after the warm-up',
    );
    // The song's animations and the breathing that follows the song (the
    // current ones: a rest cancels the breathing and eases it back to 1).
    const following = () => [
      ...songAnimations(rec.made),
      ...rec.made.filter(
        (a) =>
          a.target?.classList?.contains('mx-breath') &&
          a.options?.iterations === Infinity &&
          a.playState !== 'idle',
      ),
    ];
    const inStep = (songMs, label) => {
      timeline.currentTime = performance.now();
      const list = following();
      assert.ok(list.length >= 24, `${label}: the lights are there`);
      for (const a of list) {
        assert.equal(a.playState, 'running', `${label}: ${a.id} runs`);
        assert.equal(a.pending, false, `${label}: ${a.id} not pending`);
        const d = a.options.duration;
        const away = Math.abs((((a.currentTime % d) + d) % d) - (songMs % d));
        assert.ok(
          Math.min(away, d - away) <= 20,
          `${label}: ${a.id} at the song's time (${Math.round(away)} ms away)`,
        );
      }
    };
    timeline.currentTime = performance.now();
    s.breathe(33000, { force: true });
    inStep(33000, 'the light starts');
    s.restBreath(300);
    timeline.currentTime = performance.now();
    s.breathe(41000, { force: true });
    inStep(41000, 'after a resume');
    s.destroy();
  } finally {
    rec.stop();
    delete document.timeline;
  }
});

// A stall: the page is busy for 400 ms, so no frame is made and the
// document's timeline (the time of the last frame) stands still while
// performance.now() goes on; a time update comes before the next frame. The
// song went on meanwhile, and so did the lights: a sync must leave them where
// they are. The song critic saw the lights jump 300 ms ahead of the music for
// a quarter of a second, the breathing 400 ms (SPEC 16 point 1).
test("after a stall the song's light and the breathing stay on the song: a timeline that stands still for 400 ms moves no start time, in a sync and in a forced one (SPEC 16 point 1)", () => {
  const timeline = { currentTime: performance.now() };
  Object.defineProperty(document, 'timeline', {
    configurable: true,
    get: () => timeline,
  });
  const rec = timedAnimations(timeline);
  try {
    document.body.replaceChildren();
    const root = document.createElement('div');
    document.body.appendChild(root);
    const s = createStage({
      document,
      root,
      look,
      envelope: read('envelope.json'),
      url: (name) => `data:,${name}`,
      wordmarkUrl: 'data:,wordmark.svg',
      lights: true,
      motion: true,
      song: { data, look: normalizeSongLook(LOOK_RAW.song) },
    });
    stages.push(s);
    s.progress(
      [
        { offset: 0, p: 0 },
        { offset: 1, p: 0.5 },
      ],
      2000,
      0,
    );
    // Made before, as the page does at the video's black cut (making them
    // is the costly part, and it would make the first placement late here).
    s.warmSong(33000);
    // The song plays on: its time is 33 s at t0 and goes on with the clock.
    const t0 = performance.now();
    const songNow = () => 33000 + (performance.now() - t0);
    timeline.currentTime = t0;
    s.breathe(songNow(), { force: true });
    const list = [
      ...songAnimations(rec.made),
      ...rec.made.filter(
        (a) =>
          a.target?.classList?.contains('mx-breath') &&
          a.options?.iterations === Infinity &&
          a.playState !== 'idle',
      ),
    ];
    const isLight = (a) => a.id.startsWith('mx-song-');
    assert.ok(
      list.filter(isLight).length >= 24,
      `the lights are there (${list.length})`,
    );
    assert.ok(
      list.some((a) => !isLight(a)),
      'the breathing is there',
    );
    const startOf = new Map(list.map((a) => [a, a.startTime]));
    const rounds = [];
    for (const force of [false, true]) {
      // A frame is made, then the page is busy for 400 ms.
      timeline.currentTime = performance.now();
      const until = timeline.currentTime + 400;
      while (performance.now() < until) {
        // Busy: no frame, the timeline stands still.
      }
      s.breathe(songNow(), { force });
      const worst = { lights: 0, breathing: 0 };
      for (const a of list) {
        const name = a.id || 'the breathing';
        assert.equal(a.playState, 'running', `${name} runs`);
        assert.equal(a.pending, false, `${name} not pending`);
        const d = a.options.duration;
        const moved = (((a.startTime - startOf.get(a)) % d) + d) % d;
        const kind = isLight(a) ? 'lights' : 'breathing';
        worst[kind] = Math.max(worst[kind], Math.min(moved, d - moved));
      }
      rounds.push({ force, ...worst });
    }
    assert.ok(
      rounds.every((r) => r.lights <= 30 && r.breathing <= 30),
      `start times moved after the stall by at most 30 ms; ${rounds
        .map(
          (r) =>
            `${r.force ? 'a forced sync' : 'a sync'}: the lights ${Math.round(r.lights)} ms, the breathing ${Math.round(r.breathing)} ms`,
        )
        .join('; ')}`,
    );
    s.destroy();
  } finally {
    rec.stop();
    delete document.timeline;
  }
});

test('the side lights flare on the kick, about a third brighter, in step with the song; no sparks at peak 0', () => {
  const rec = recordAnimations();
  try {
    const s = stage();
    s.warmSong(40000);
    const sides = songAnimations(rec.made).filter((a) =>
      a.id.startsWith('mx-song-side-'),
    );
    assert.deepEqual(sides.map((a) => a.id).sort(), [
      'mx-song-side-left',
      'mx-song-side-right',
    ]);
    const top = Math.max(...sides[0].keyframes.opacity);
    assert.ok(Math.abs(top - look.sides.kick.gain) < 0.01, `top ${top}`);
    assert.ok(Math.min(...sides[0].keyframes.opacity) === 0);
    // The look as it stands has the sparks off: none is made.
    assert.equal(document.querySelectorAll('.mx-spark').length, 0);
    s.destroy();
  } finally {
    rec.stop();
  }
});
