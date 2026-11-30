// The Mac overlay page's side of SPEC sections 10 and 11, run in happy-dom
// with a stand-in shell: messages in order, numbers as whole numbers,
// commands before init kept, the finale's tone, abort releases, a failed
// page left to the shell.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runOverlay } from './hosts/overlayRun.js';
import { songContinuing } from './songSound.js';

const look = JSON.parse(
  readFileSync(new URL('./data/look.json', import.meta.url), 'utf8'),
);
const envelope = JSON.parse(
  readFileSync(new URL('./data/envelope.json', import.meta.url), 'utf8'),
);

function shell() {
  const sent = [];
  let listener = null;
  const waiters = [];
  return {
    sent,
    names: () => sent.map((message) => message.name),
    host: {
      send(name, detail) {
        sent.push(detail === undefined ? { name } : { name, detail });
        for (const waiter of [...waiters])
          if (waiter.name === name) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve();
          }
      },
      onCommand(callback) {
        listener = callback;
      },
    },
    command: (value) => listener(value),
    when(name, ms = 15000) {
      if (sent.some((message) => message.name === name))
        return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${name}`)), ms);
        waiters.push({
          name,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        });
      });
    },
  };
}

function page() {
  document.body.replaceChildren();
  const html = document.documentElement;
  for (const name of ['data-mx-state', 'data-mx-progress'])
    html.removeAttribute(name);
  // data: addresses, so that nothing is requested from a server.
  html.setAttribute('data-mx-assets', 'data:,');
  html.setAttribute('data-mx-media', 'data:,');
  html.setAttribute('data-mx-brand', 'data:,');
}

test('overlay, loading mode: hello, first-frame, video-done right after play, covered, released', async () => {
  page();
  const s = shell();
  const run = runOverlay(window, {
    look,
    envelope,
    host: s.host,
    fetchText: null,
  });
  assert.deepEqual(s.names(), ['hello'], 'hello at once');
  assert.ok(run.root.querySelector('video'), 'the video loads before init');
  assert.ok(
    run.root.querySelector('img.mx-poster'),
    'frame 0 as a picture under it',
  );
  s.command({ type: 'init', mode: 'loading', sound: false, phase: 'wait' });
  assert.equal(
    run.root.querySelector('video'),
    null,
    'no video in loading mode',
  );
  await s.when('first-frame');
  assert.equal(document.documentElement.getAttribute('data-mx-state'), 'logo');
  s.command({ type: 'play' });
  assert.deepEqual(s.sent.at(-1), {
    name: 'video-done',
    detail: { reason: 'skipped', dropped: 0, total: 0, waits: 0, gap: 0 },
  });
  for (const stage of [
    'server',
    'page',
    'boot',
    'ready',
    'uncovered',
    'settled',
  ])
    s.command({ type: 'stage', stage });
  await s.when('released');
  assert.deepEqual(
    s.sent.find((m) => m.name === 'covered'),
    { name: 'covered', detail: { tone: 'light' } },
  );
  assert.deepEqual(s.names(), [
    'hello',
    'first-frame',
    'video-done',
    'covered',
    'released',
  ]);
  assert.equal(document.documentElement.getAttribute('data-mx-state'), 'done');
  assert.ok(run.root.isConnected, 'the shell removes the view, not the page');
});

test('overlay: commands before init wait for it; abort fades in 250 ms and releases', async () => {
  page();
  const s = shell();
  runOverlay(window, { look, envelope, host: s.host, fetchText: null });
  s.command({ type: 'play' });
  s.command({ type: 'stage', stage: 'server' });
  s.command({ type: 'init', mode: 'loading', sound: true, phase: 'wait' });
  assert.equal(
    document.documentElement.getAttribute('data-mx-state'),
    'logo',
    'the queued play started the loading page (the lettering first)',
  );
  assert.deepEqual(s.names(), ['hello', 'video-done']);
  const before = Date.now();
  s.command({ type: 'abort' });
  await s.when('released', 3000);
  assert.ok(Date.now() - before >= 240);
  assert.ok(!s.names().includes('covered'));
});

test("overlay: unknown commands and stages are ignored; a failed page is the shell's business; the dark tone", async () => {
  page();
  const s = shell();
  runOverlay(window, { look, envelope, host: s.host, fetchText: null });
  s.command({ type: 'nonsense' });
  s.command(null);
  s.command({
    type: 'init',
    mode: 'loading',
    sound: false,
    phase: 'logo',
    finale: 'dark',
  });
  // A reload in the logo: the loading page at once, no second video-done.
  assert.notEqual(
    document.documentElement.getAttribute('data-mx-state'),
    'video',
  );
  s.command({ type: 'stage', stage: 'Not a stage' });
  s.command({ type: 'stage', stage: 'failed' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(!s.names().includes('error'));
  assert.ok(!s.names().includes('released'), 'it goes on until the shell acts');
  s.command({ type: 'finale' });
  await s.when('released', 12000);
  assert.deepEqual(
    s.sent.find((m) => m.name === 'covered'),
    { name: 'covered', detail: { tone: 'dark' } },
  );
  assert.ok(!s.names().includes('video-done'));
});

// SPEC 11.6 point 41 and 11.8 point 48: `first-frame` means a picture is
// painted. A window that gets no frames (macOS gives a window that is not
// on screen no display refresh) must not report one from a timer: the
// shell then shows it by its own limit and says so.
test('overlay: first-frame only once a frame is painted, never from a timer alone', async () => {
  const realRaf = window.requestAnimationFrame;
  const pending = [];
  window.requestAnimationFrame = (callback) => {
    pending.push(callback);
    return pending.length;
  };
  const paint = () => {
    for (const callback of pending.splice(0)) callback(performance.now());
  };
  try {
    for (const mode of ['loading', 'video']) {
      page();
      const s = shell();
      const run = runOverlay(window, {
        look,
        envelope,
        host: s.host,
        fetchText: null,
      });
      s.command({ type: 'init', mode, sound: false, phase: 'wait' });
      const poster = run.root.querySelector('img.mx-poster');
      // The poster has arrived (as far as the page knows).
      poster?.dispatchEvent(new Event('load'));
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.ok(
        !s.names().includes('first-frame'),
        `${mode}: no first-frame without a painted frame (${s.names()})`,
      );
      // Frames come: two of them, and the picture is on screen.
      paint();
      await new Promise((resolve) => setTimeout(resolve, 0));
      paint();
      await s.when('first-frame', 2000);
      s.command({ type: 'abort' });
      await s.when('released', 3000);
    }
  } finally {
    window.requestAnimationFrame = realRaf;
  }
});

// Where the page has paint timing (Chromium), first-frame waits for the
// first contentful paint to have been presented: a frame drawn but not yet
// on the screen (the window still at opacity 0 shows black when it is made
// opaque) does not count.
test('overlay: with paint timing, first-frame waits for the presented first paint', async () => {
  const realObserver = window.PerformanceObserver;
  const observers = [];
  class PaintObserver {
    static supportedEntryTypes = ['paint', 'mark'];
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(options) {
      this.options = options;
    }
    disconnect() {
      this.gone = true;
    }
  }
  window.PerformanceObserver = PaintObserver;
  // The video says its frame was handed to the compositor: with paint
  // timing that is not yet "on the screen" either.
  const proto = window.HTMLVideoElement.prototype;
  const realFrameCallback = proto.requestVideoFrameCallback;
  proto.requestVideoFrameCallback = function (callback) {
    setTimeout(() => callback(performance.now(), { presentedFrames: 1 }), 10);
    return 1;
  };
  const present = (name) => {
    for (const o of observers)
      if (!o.gone && o.options?.type === 'paint')
        o.callback({ getEntries: () => [{ name, startTime: 1 }] });
  };
  try {
    for (const mode of ['loading', 'video']) {
      observers.length = 0;
      page();
      const s = shell();
      const run = runOverlay(window, {
        look,
        envelope,
        host: s.host,
        fetchText: null,
      });
      s.command({ type: 'init', mode, sound: false, phase: 'wait' });
      run.root.querySelector('img.mx-poster')?.dispatchEvent(new Event('load'));
      // Frames are drawn (happy-dom runs animation frames), nothing presented
      // yet (the grace for a missing paint report is longer).
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.ok(
        !s.names().includes('first-frame'),
        `${mode}: not before the paint is presented (${s.names()})`,
      );
      assert.ok(
        observers.some((o) => o.options?.buffered === true),
        'buffered: a paint presented before the observer counts',
      );
      present('first-paint');
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(
        !s.names().includes('first-frame'),
        'first-paint is not content',
      );
      present('first-contentful-paint');
      await s.when('first-frame', 2000);
      assert.equal(s.names().filter((n) => n === 'first-frame').length, 1);
      s.command({ type: 'abort' });
      await s.when('released', 3000);
    }
    // No paint report at all while frames are drawn: first-frame after a
    // short grace, never before it. No frames at all: never.
    for (const frames of [true, false]) {
      observers.length = 0;
      const realRaf = window.requestAnimationFrame;
      if (!frames) window.requestAnimationFrame = () => 0;
      try {
        page();
        const s = shell();
        runOverlay(window, { look, envelope, host: s.host, fetchText: null });
        const began = Date.now();
        s.command({
          type: 'init',
          mode: 'loading',
          sound: false,
          phase: 'wait',
        });
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.ok(!s.names().includes('first-frame'), 'not within the grace');
        if (frames) {
          await s.when('first-frame', 2000);
          assert.ok(Date.now() - began >= 150, 'after the grace');
        } else {
          await new Promise((resolve) => setTimeout(resolve, 700));
          assert.ok(!s.names().includes('first-frame'), 'never without frames');
        }
        s.command({ type: 'abort' });
        await s.when('released', 3000);
      } finally {
        window.requestAnimationFrame = realRaf;
      }
    }
  } finally {
    window.PerformanceObserver = realObserver;
    if (realFrameCallback) proto.requestVideoFrameCallback = realFrameCallback;
    else delete proto.requestVideoFrameCallback;
  }
});

// SPEC 12.5 to 12.7: the shell hears which way the song went; init's
// switches; the place of the song kept for the next start.
const songData = JSON.parse(
  readFileSync(new URL('./data/song.json', import.meta.url), 'utf8'),
);
const PLACE_KEY = 'gev:intro-song-at:v1';

/** The overlay on its loading page with the song started. */
async function songOverlay(init) {
  page();
  window.localStorage.removeItem(PLACE_KEY);
  const s = shell();
  const run = runOverlay(window, {
    look,
    envelope,
    song: songData,
    host: s.host,
    fetchText: null,
  });
  s.command({
    type: 'init',
    mode: 'loading',
    sound: true,
    phase: 'wait',
    ...init,
  });
  s.command({ type: 'play' });
  await s.when('song-audio', 4000);
  return { s, run };
}

/** The song's element at a place of the song the data was made for. */
function placeSong(run, seconds) {
  const audio = run.director.song.audio;
  Object.defineProperty(audio, 'duration', { value: songData.duration });
  Object.defineProperty(audio, 'currentTime', {
    value: seconds,
    writable: true,
  });
}

test('overlay: the way the song is heard goes to the shell once, as validated data', async () => {
  const { s, run } = await songOverlay({});
  const said = s.sent.filter((m) => m.name === 'song-audio');
  // happy-dom has no Web Audio: the plain element, and why.
  assert.deepEqual(said, [
    { name: 'song-audio', detail: { way: 'element', why: 'unsupported' } },
  ]);
  assert.equal(
    document.documentElement.getAttribute('data-mx-song-audio'),
    'element',
  );
  s.command({ type: 'abort' });
  await s.when('released', 3000);
  assert.equal(s.sent.filter((m) => m.name === 'song-audio').length, 1);
  assert.ok(run.root);
});

// SPEC 17.2 point 6: released comes with the picture and says that the
// song plays on (where it is, how long it is); song-ended when it is over.
test('overlay: the song plays on after covered; released at once with it; its place kept only when it stops', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  s.command({ type: 'finale' });
  await s.when('covered', 6000);
  await s.when('released', 3000);
  assert.deepEqual(s.sent.find((m) => m.name === 'released').detail, {
    song: true,
    at: 40,
    length: songData.duration,
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(window.localStorage.getItem(PLACE_KEY), null, 'still playing');
  assert.equal(
    s.sent.some((m) => m.name === 'song-ended'),
    false,
  );
  // Cut short (abort): the place where it was is kept.
  run.director.song.audio.currentTime = 52;
  s.command({ type: 'abort' });
  await s.when('song-ended', 3000);
  assert.deepEqual(s.sent.at(-1), {
    name: 'song-ended',
    detail: { reason: 'stopped' },
  });
  const kept = JSON.parse(window.localStorage.getItem(PLACE_KEY));
  assert.equal(kept.of, Math.round(songData.duration * 1000) / 1000);
  assert.ok(kept.at >= 52 && kept.at <= 52.5, String(kept.at));
});

test("overlay: after its picture the shell's words hold and end the song (song-pause, song-resume, song-stop)", async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  s.command({ type: 'finale' });
  await s.when('released', 6000);
  const song = run.director.song;
  const calls = [];
  for (const name of ['pause', 'resume', 'stop']) {
    const real = song[name];
    song[name] = (...args) => {
      calls.push([name, ...args]);
      return real.apply(song, args);
    };
  }
  s.command({ type: 'song-pause', fadeMs: 300 });
  s.command({ type: 'song-resume', fadeMs: 300 });
  run.director.song.audio.currentTime = 60;
  s.command({ type: 'song-stop', fadeMs: 250 });
  await s.when('song-ended', 3000);
  assert.deepEqual(calls, [
    ['pause', 300],
    ['resume', 300],
    ['stop', 250, 'linear'],
  ]);
  assert.deepEqual(s.sent.at(-1).detail, { reason: 'stopped' });
  // Stop Music keeps the place where the fade ends.
  const kept = JSON.parse(window.localStorage.getItem(PLACE_KEY));
  assert.ok(kept.at >= 60.2 && kept.at <= 60.3, String(kept.at));
});

test('overlay: a song that plays to its own end does not loop, released with the picture, song-ended at its end; the next start enters at firstStart', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  s.command({ type: 'finale' });
  await s.when('covered', 6000);
  const audio = run.director.song.audio;
  assert.equal(audio.loop, false, 'no loop after the reveal');
  await s.when('released', 3000);
  assert.equal(
    s.sent.some((m) => m.name === 'song-ended'),
    false,
  );
  audio.dispatchEvent(new window.Event('ended'));
  await s.when('song-ended', 3000);
  assert.deepEqual(s.sent.at(-1).detail, { reason: 'ended' });
  const stored = window.localStorage.getItem(PLACE_KEY);
  assert.ok(stored, 'a place is kept');
  const next = songContinuing({
    data: songData,
    look: look.song,
    stored,
    continues: true,
  });
  const fresh = songContinuing({
    data: songData,
    look: look.song,
    stored: null,
    continues: true,
  });
  assert.equal(next.entry.at, fresh.entry.at, 'as the very first start');
});

test('overlay: songContinues false keeps no place; songEffects false gives no light of the song', async () => {
  const { s, run } = await songOverlay({
    songEffects: false,
    songContinues: false,
  });
  placeSong(run, 40);
  assert.equal(
    document.querySelectorAll('.mx-voice, .mx-voices, .mx-spark, .mx-swell')
      .length,
    0,
    'no light of the song',
  );
  s.command({ type: 'finale' });
  await s.when('covered', 6000);
  assert.equal(window.localStorage.getItem(PLACE_KEY), null);
  // No stretch for the beat without the song's effects.
  assert.equal(document.documentElement.getAttribute('data-mx-beat'), '0');
  s.command({ type: 'abort' });
});

// SPEC 12.9 points 1 and 2: the finale the shell forces never waits; its
// first part is stretched so that full white falls on the nearest beat of
// what is heard, and through Web Audio what is heard is the song's clock
// less the output's latency.

/** The change (ms) that puts full white on the song's nearest beat. */
function toNearestBeat(whiteMs) {
  const period = 60000 / songData.beat.bpm;
  const first = songData.beat.firstAt * 1000;
  const k = Math.round((whiteMs - first) / period);
  return first + k * period - whiteMs;
}

/** Every animation the page makes from now on: [class, keyframes, options]. */
function recordAnimations() {
  const made = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    made.push([
      String(this.className?.baseVal ?? this.className),
      keyframes,
      options,
    ]);
    return real.call(this, keyframes, options);
  };
  return { made, stop: () => (Element.prototype.animate = real) };
}

test("overlay: the shell's finale starts at once, stretched so that full white falls on the nearest beat", async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  const html = document.documentElement;
  const record = recordAnimations();
  let sentAt;
  try {
    sentAt = performance.now();
    s.command({ type: 'finale' });
  } finally {
    record.stop();
  }
  // At once, no timer in between.
  assert.equal(html.getAttribute('data-mx-state'), 'finale');
  // 40 s + 1.1 s is 41.1 s of the song; the nearest beat is about 41.05 s.
  const change = toNearestBeat(41100);
  assert.ok(change < -40 && change > -60, String(change));
  assert.equal(html.getAttribute('data-mx-beat'), String(Math.round(change)));
  assert.equal(html.getAttribute('data-mx-latency'), '0', 'the plain element');
  const factor = (1100 + change) / 1100;
  const rims = record.made.filter(([name]) => name.includes('mx-veil-rim'));
  assert.ok(rims.length > 0, 'the veil-in');
  for (const [, , options] of rims) {
    assert.equal(options.delay, Math.round(600 * factor));
    assert.equal(options.duration, Math.round(500 * factor));
  }
  const durations = record.made.map(([, , options]) => options?.duration);
  // The flare's own ramp (900 ms) and the other ramps (600 ms) go with it.
  assert.ok(durations.includes(Math.round(900 * factor)), String(durations));
  assert.ok(durations.includes(Math.round(600 * factor)));
  await s.when('covered', 4000);
  const coveredAt = performance.now() - sentAt;
  const white = 1100 + change;
  assert.ok(
    coveredAt >= white - 5 && coveredAt < white + 400,
    String(coveredAt),
  );
  s.command({ type: 'abort' });
});

/** A stand-in Web Audio for happy-dom: it hears the song, with a latency. */
function fakeWebAudio(latencyS) {
  const param = (value) => ({
    value,
    setValueAtTime(v) {
      this.value = v;
    },
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setValueCurveAtTime() {},
    cancelScheduledValues() {},
    cancelAndHoldAtTime() {},
  });
  class Context {
    constructor() {
      this.state = 'running';
      this.sampleRate = 48000;
      this.began = performance.now();
      this.destination = { connect() {} };
    }
    get currentTime() {
      return 1 + (performance.now() - this.began) / 1000;
    }
    node(extra) {
      return { connect: (next) => next, disconnect() {}, ...extra };
    }
    createMediaElementSource() {
      return this.node();
    }
    createGain() {
      return this.node({ gain: param(0) });
    }
    createBiquadFilter() {
      return this.node({ type: '', frequency: param(350), Q: param(1) });
    }
    createAnalyser() {
      return this.node({
        fftSize: 2048,
        getFloatTimeDomainData: (buffer) => buffer.fill(0.2),
      });
    }
    getOutputTimestamp() {
      return {
        contextTime: this.currentTime - latencyS,
        performanceTime: performance.now(),
      };
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    addEventListener() {}
  }
  const ready = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'readyState',
  );
  window.AudioContext = Context;
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4,
  });
  return () => {
    delete window.AudioContext;
    if (ready)
      Object.defineProperty(HTMLMediaElement.prototype, 'readyState', ready);
    else delete HTMLMediaElement.prototype.readyState;
  };
}

test('overlay: through Web Audio the light and the beat follow what is heard: the output latency, told to the shell once', async () => {
  const restore = fakeWebAudio(0.15);
  try {
    const { s, run } = await songOverlay({});
    const said = s.sent.filter((m) => m.name === 'song-audio');
    assert.equal(said.length, 1);
    assert.equal(said[0].detail.way, 'webaudio');
    assert.equal(said[0].detail.latencyMs, 150);
    assert.ok(Number.isInteger(said[0].detail.heardMs));
    const html = document.documentElement;
    assert.equal(html.getAttribute('data-mx-latency'), '150');
    assert.equal(run.director.song.latencyMs, 150);
    // The light's clock: the song's time less 150 ms.
    placeSong(run, 40);
    const seen = [];
    const stage = run.director.stage;
    const breathe = stage.breathe;
    stage.breathe = (ms, options) => {
      seen.push(ms);
      return breathe.call(stage, ms, options);
    };
    run.director.song.audio.dispatchEvent(new Event('timeupdate'));
    stage.breathe = breathe;
    assert.deepEqual(seen, [40000 - 150]);
    // The beat: what is heard at the finale is 39.85 s, full white at
    // 40.95 s, the nearest beat about 41.05 s: about 100 ms longer.
    const change = toNearestBeat(40950);
    assert.ok(change > 90 && change < 110, String(change));
    s.command({ type: 'finale' });
    assert.equal(html.getAttribute('data-mx-beat'), String(Math.round(change)));
    s.command({ type: 'abort' });
    await s.when('released', 4000);
  } finally {
    restore();
  }
});

// SPEC 13.1 point 11b (and 11.10 point 58): a held Escape repeats; the
// repeats are not presses. In the overlay page they never silence the song.
test('overlay: a repeated Escape keydown sends no skip; a new press on the loading page does', async () => {
  const { s, run } = await songOverlay({});
  // Past the quiet second after the takeover (the skip of loading mode).
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(run.director.state.phase, 'loading');
  const press = (repeat) => {
    const event = new window.KeyboardEvent('keydown', {
      key: 'Escape',
      repeat,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event;
  };
  for (let i = 0; i < 5; i += 1) {
    const held = press(true);
    assert.equal(held.defaultPrevented, true, 'still not the Stop key');
  }
  assert.equal(
    run.director.state.silenced,
    false,
    'the repeats of a held key leave the song on',
  );
  press(false);
  assert.equal(run.director.state.silenced, true, 'a real press silences');
  s.command({ type: 'abort' });
  await s.when('released', 3000);
});

// SPEC 17.2 point 7: a page that only plays the song (`?only=song`): no
// picture, nothing of the film asked for; init mode 'song' plays the song
// from the kept place, unfiltered, 0.6 s in, to its end.
test('a song-only page: nothing of the film, the song from the kept place, song-start, song-ended', async () => {
  page();
  const realSearch = window.location.search;
  window.history.replaceState(null, '', '?only=song');
  try {
    // A place kept by an earlier start: the entry at the strong bar start
    // before it.
    window.localStorage.setItem(
      PLACE_KEY,
      JSON.stringify({ at: 45, of: songData.duration }),
    );
    const s = shell();
    const run = runOverlay(window, {
      look,
      envelope,
      song: songData,
      host: s.host,
      fetchText: null,
    });
    assert.deepEqual(s.names(), ['hello']);
    assert.equal(document.querySelector('video') === null, true, 'no video');
    assert.equal(document.querySelector('img') === null, true, 'no picture');
    assert.equal(run.root.isConnected, false);
    assert.equal(run.root.querySelector('video') === null, true);
    s.command({
      type: 'init',
      mode: 'song',
      sound: true,
      songContinues: true,
      phase: 'wait',
    });
    const song = run.songOnly.song;
    const expected = songContinuing({
      data: songData,
      look: look.song,
      stored: JSON.stringify({ at: 45, of: songData.duration }),
      continues: true,
    });
    // The strong bar start before 45 s, not the top.
    assert.ok(
      expected.entry.at > 32 && expected.entry.at <= 45,
      String(expected.entry.at),
    );
    await s.when('song-start', 4000);
    const started = s.sent.find((m) => m.name === 'song-start').detail;
    assert.ok(started.at >= 0);
    assert.equal(song.audio.loop, false, 'no loop');
    assert.equal(
      document.documentElement.getAttribute('data-mx-state'),
      'song',
    );
    // Its own end: the place kept is the end (the next start enters at
    // firstStart), then song-ended.
    song.audio.dispatchEvent(new window.Event('ended'));
    await s.when('song-ended', 2000);
    assert.deepEqual(s.sent.at(-1).detail, { reason: 'ended' });
    const kept = JSON.parse(window.localStorage.getItem(PLACE_KEY));
    assert.ok(kept.at >= songData.duration - 1, String(kept.at));
    // Words after the end do nothing.
    s.command({ type: 'song-stop', fadeMs: 250 });
    assert.equal(s.sent.filter((m) => m.name === 'song-ended').length, 1);
  } finally {
    window.history.replaceState(null, '', realSearch || '?');
    window.localStorage.removeItem(PLACE_KEY);
  }
});

test('a song-only page: song-stop fades and ends it, sound off ends it', async () => {
  page();
  window.localStorage.removeItem(PLACE_KEY);
  const begin = (init = {}) => {
    const s = shell();
    const run = runOverlay(window, {
      look,
      envelope,
      song: songData,
      host: s.host,
      fetchText: null,
    });
    s.command({ type: 'init', mode: 'song', sound: true, ...init });
    return { s, run };
  };
  const one = begin();
  await one.s.when('song-start', 4000);
  one.s.command({ type: 'song-stop', fadeMs: 250 });
  await one.s.when('song-ended', 2000);
  assert.deepEqual(one.s.sent.at(-1).detail, { reason: 'stopped' });
  const two = begin();
  await two.s.when('song-start', 4000);
  two.s.command({ type: 'sound', on: false });
  await two.s.when('song-ended', 2000);
  assert.deepEqual(two.s.sent.at(-1).detail, { reason: 'stopped' });
  // Opening Sound off from the start: over at once.
  const three = begin({ sound: false });
  await three.s.when('song-ended', 1000);
  assert.deepEqual(three.s.sent.at(-1).detail, { reason: 'stopped' });
  assert.equal(three.s.names().includes('song-start'), false);
});

test('a song-only page whose song never sounds says failed after its limit', async () => {
  const { runSong, START_LIMIT_MS } = await import('./hosts/songRun.js');
  assert.equal(START_LIMIT_MS, 4000);
  const said = [];
  let audible = null;
  const fake = {
    audio: { duration: 81.6, currentTime: 0, loop: true },
    setMuted() {},
    start(ms) {
      said.push(['start', ms]);
    },
    finish() {},
    stop() {},
    pause() {},
    resume() {},
    release() {
      said.push(['release']);
    },
  };
  const timers = [];
  const win = {
    navigator: {},
    setTimeout: (fn, ms) => timers.push([fn, ms]),
    clearTimeout: () => {},
  };
  runSong({
    window: win,
    src: 'x',
    gain: 0.6,
    sound: true,
    send: (name, detail) => said.push([name, detail]),
    keep: () => {},
    createSongImpl: (options) => {
      audible = options.onAudible;
      return fake;
    },
  });
  assert.deepEqual(said, [['start', 600]], 'fades in over 0.6 s');
  assert.equal(fake.audio.loop, false);
  assert.equal(timers[0][1], START_LIMIT_MS);
  timers[0][0]();
  assert.deepEqual(said.slice(1), [
    ['release'],
    ['song-ended', { reason: 'failed' }],
  ]);
  // Sounding after that changes nothing.
  audible(true);
  assert.equal(said.filter(([name]) => name === 'song-start').length, 0);
});

// SPEC 17.2 point 5: the film off, the shell says so in the address.
test('overlay loaded with ?mode=loading: nothing of the film before init, then the loading page', async () => {
  page();
  const realSearch = window.location.search;
  window.history.replaceState(null, '', '?mode=loading');
  try {
    const s = shell();
    const run = runOverlay(window, {
      look,
      envelope,
      host: s.host,
      fetchText: null,
    });
    assert.deepEqual(s.names(), ['hello']);
    assert.ok(run.root.isConnected, 'the root is there');
    // (Booleans: a failed equal on an element builds a diff for minutes.)
    assert.equal(
      run.root.querySelector('video') === null,
      true,
      `no video (${window.location.search})`,
    );
    assert.equal(run.root.querySelector('img') === null, true, 'no frame 0');
    s.command({ type: 'init', mode: 'loading', sound: false, phase: 'wait' });
    await s.when('first-frame', 4000);
    s.command({ type: 'play' });
    await s.when('video-done', 2000);
    s.command({ type: 'abort' });
    await s.when('released', 3000);
  } finally {
    window.history.replaceState(null, '', realSearch || '?');
  }
});

// The overlay's picture stays until the shell takes the view away and
// closes the page: its white (or the name on black) must hold over the
// window until the removal (17.1 let it go at covered, and the shell's
// window showed black between the white and the app). The page cannot tell
// the removal: in the real app it says "visible" to the end, so the stage
// is let go only with the page itself (dispose), and a hidden page keeps it
// too.
const hideFor = (fn) => {
  const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'hidden',
  });
  try {
    document.dispatchEvent(new window.Event('visibilitychange'));
    fn();
  } finally {
    if (own) Object.defineProperty(document, 'visibilityState', own);
    else delete document.visibilityState;
    document.dispatchEvent(new window.Event('visibilitychange'));
  }
};
const countDestroy = (stage) => {
  const real = stage.destroy;
  const count = { n: 0 };
  stage.destroy = () => {
    count.n += 1;
    return real.call(stage);
  };
  return count;
};

test('overlay: the covered picture is kept while the song plays on, hidden or not, and goes with the page', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  const destroyed = countDestroy(run.director.stage);
  s.command({ type: 'finale' });
  await s.when('released', 6000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(destroyed.n, 0, 'still white while the view is in the window');
  hideFor(() => {
    assert.equal(destroyed.n, 0, 'a hidden page keeps it as it is');
  });
  s.command({ type: 'song-stop', fadeMs: 0 });
  await s.when('song-ended', 2000);
  assert.equal(
    destroyed.n,
    0,
    'the song over: the page is closed by the shell',
  );
  run.director.dispose();
  assert.equal(destroyed.n, 1, 'let go with the page');
});

test('overlay: the dark ending keeps the name on black until the page is let go, once', async () => {
  page();
  const s = shell();
  const run = runOverlay(window, {
    look,
    envelope,
    host: s.host,
    fetchText: null,
  });
  s.command({
    type: 'init',
    mode: 'loading',
    sound: false,
    phase: 'logo',
    finale: 'dark',
  });
  const destroyed = countDestroy(run.director.stage);
  s.command({ type: 'finale' });
  await s.when('released', 12000);
  assert.equal(run.director.state.visualDone, true, 'the picture is over');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(destroyed.n, 0, 'not while the covered page can be seen');
  hideFor(() => {
    assert.equal(destroyed.n, 0, 'nor when the page says hidden');
  });
  run.director.dispose();
  assert.equal(destroyed.n, 1, 'the page let go: the stage goes');
  run.director.dispose();
  assert.equal(destroyed.n, 1, 'once only');
});

// SPEC 17.2 point 9 on the web page (the director is the same there): the
// song gives way to the app's own sound. A media element of the page that
// plays muted or at volume 0 is not heard (the camera and news videos), so
// it does not count until it is unmuted while it plays. The app's sounds
// that play from outside the document (the radio's `new Audio()`, the
// voice session) say so with the window event `gev:app-sound`, as a play
// event of an element outside the document reaches no listener.
function spyStops(song) {
  const calls = [];
  const real = song.stop;
  song.stop = (...args) => {
    calls.push(args[0]);
    return real.apply(song, args);
  };
  return calls;
}

test('the song gives way to an audible element of the page; a muted one or one at volume 0 does not count', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  s.command({ type: 'finale' });
  await s.when('released', 6000);
  const stops = spyStops(run.director.song);
  const quiet = document.createElement('video');
  quiet.muted = true;
  document.body.appendChild(quiet);
  quiet.dispatchEvent(new window.Event('play'));
  const low = document.createElement('audio');
  low.volume = 0;
  document.body.appendChild(low);
  low.dispatchEvent(new window.Event('play'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(stops, [], 'a muted video is not heard');
  // Unmuted while paused: still nothing heard.
  quiet.muted = false;
  quiet.dispatchEvent(new window.Event('volumechange'));
  assert.deepEqual(stops, [], 'a paused video is silent');
  // Unmuted while it plays: the song gives way over 1 s.
  Object.defineProperty(quiet, 'paused', { value: false, configurable: true });
  quiet.dispatchEvent(new window.Event('volumechange'));
  assert.deepEqual(stops, [1000], 'an unmuted video is heard');
  await s.when('song-ended', 3000);
  quiet.remove();
  low.remove();
  run.director.dispose();
});

test('the app sound event (the radio, a voice session) ends the song as another sound of the page does', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 40);
  s.command({ type: 'finale' });
  await s.when('released', 6000);
  const stops = spyStops(run.director.song);
  window.dispatchEvent(new window.Event('gev:app-sound'));
  assert.deepEqual(stops, [1000]);
  await s.when('song-ended', 3000);
  run.director.dispose();
  // Let go: the event reaches nothing any more.
  const later = await songOverlay({});
  const laterStops = spyStops(later.run.director.song);
  later.run.director.dispose();
  window.dispatchEvent(new window.Event('gev:app-sound'));
  assert.deepEqual(laterStops, []);
});

// SPEC 12.6 on the web page: a reload or a closed tab cuts the song; its
// place is kept as at a stop, so the next load goes on from there (the Mac
// app keeps it at Stop Music and at quit). A place a stop or the song's own
// end kept already is not overwritten.
test('pagehide keeps the place of a song that still plays, once; a place kept by a stop stays', async () => {
  const { s, run } = await songOverlay({});
  placeSong(run, 47);
  s.command({ type: 'finale' });
  await s.when('released', 6000);
  assert.equal(window.localStorage.getItem(PLACE_KEY), null, 'still playing');
  window.dispatchEvent(new window.Event('pagehide'));
  const kept = JSON.parse(window.localStorage.getItem(PLACE_KEY));
  assert.ok(kept && kept.at >= 47 && kept.at <= 47.1, String(kept?.at));
  run.director.dispose();
  // Stopped first: the stop's place stays.
  const other = await songOverlay({});
  placeSong(other.run, 50);
  other.s.command({ type: 'finale' });
  await other.s.when('released', 6000);
  other.s.command({ type: 'song-stop', fadeMs: 250 });
  await other.s.when('song-ended', 3000);
  const stopped = window.localStorage.getItem(PLACE_KEY);
  other.run.director.song.audio.currentTime = 58;
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(window.localStorage.getItem(PLACE_KEY), stopped);
  other.run.director.dispose();
});
