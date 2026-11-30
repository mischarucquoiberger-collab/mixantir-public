// The app's music (src/audio/ambience.js; SPEC 23.2) with a stand-in window:
// fake audio elements whose clocks run with a fake clock, a fake Web Audio
// graph that records its curves, and fake storage. A 20 s stand-in song
// proves the loop's arithmetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAmbience,
  equalPower,
  fadeCurve,
  riseAgainst,
  loopDue,
  placeToResume,
  serializePlace,
  startAmbience,
  MUSIC_GAIN,
  MUSIC_MARK_KIND,
  MUSIC_TIMES,
  PLACE_KEY,
  smoothAt,
} from './ambience.js';
import {
  CLICKS_KEY,
  JARVIS_KEY,
  MOTION_KEY,
  MUSIC_KEY,
  SETTINGS_EVENT,
  readSoundSettings,
  writeSoundSetting,
} from './soundSettings.js';

const near = (a, b, eps = 0.01) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

// `locked`: the page has no user activation yet (the Mac app's
// document-user-activation-required): its AudioContext starts 'suspended',
// its clock stands still, and resume() is refused until `win.press()`.
// `startDelayMs`: an element tells 'playing' that long after play(), as a
// streamed song does when its data comes late; 0 tells it at once.
function fakeWindow({
  webAudio = false,
  duration = 20,
  shell = null,
  locked = false,
  startDelayMs = 0,
} = {}) {
  const win = new EventTarget();
  win.activated = false;
  let t = 0;
  let id = 0;
  let timers = [];
  const made = [];
  const contexts = [];
  class FakeAudio extends EventTarget {
    constructor() {
      super();
      this.paused = true;
      this.muted = false;
      this.volume = 1;
      this.duration = Number.NaN;
      this.stored = 0;
      this.since = null;
      this.plays = 0;
      made.push(this);
    }
    get currentTime() {
      if (this.paused || this.starting) return this.stored;
      return Math.min(this.duration, this.stored + (t - this.since) / 1000);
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
        const sounds = () => {
          this.starting = false;
          this.since = t;
          this.dispatchEvent(new Event('playing'));
        };
        if (startDelayMs > 0) {
          this.starting = true;
          win.setTimeout(() => {
            if (!this.paused && this.starting) sounds();
          }, startDelayMs);
        } else sounds();
      }
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.stored = this.currentTime;
      this.paused = true;
      this.starting = false;
    }
    metadata(length) {
      this.duration = length;
      this.dispatchEvent(new Event('loadedmetadata'));
    }
  }
  class Param {
    constructor() {
      this.value = 1;
      this.calls = [];
    }
    setValueAtTime(value, at) {
      this.calls.push(['set', value, at]);
    }
    linearRampToValueAtTime(value, at) {
      this.calls.push(['linear', value, at]);
    }
    setValueCurveAtTime(curve, at, seconds) {
      this.calls.push(['curve', Array.from(curve), at, seconds]);
    }
    cancelScheduledValues(at) {
      this.calls.push(['cancel', at]);
    }
    cancelAndHoldAtTime(at) {
      this.calls.push(['hold', at]);
    }
  }
  class FakeContext {
    constructor() {
      this.state = locked && !win.activated ? 'suspended' : 'running';
      this.currentTime = 0;
      this.destination = { kind: 'destination' };
      this.gains = [];
      this.sources = [];
      contexts.push(this);
    }
    createGain() {
      // `connectedAt`: its level when it was first connected.
      const node = {
        gain: new Param(),
        connectedAt: null,
        connect() {
          node.connectedAt ??= node.gain.value;
        },
      };
      this.gains.push(node);
      return node;
    }
    createMediaElementSource(element) {
      const node = { element, connect() {} };
      this.sources.push(node);
      return node;
    }
    resume() {
      if (this.state !== 'running' && locked && !win.activated)
        return Promise.reject(new Error('NotAllowedError'));
      this.resumes = (this.resumes ?? 0) + 1;
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }
  const store = new Map();
  const htmlAttrs = new Map(shell ? [['data-mx-shell', shell]] : []);
  // Observers of <html>'s attributes, told at the next microtask as in a
  // browser.
  const observers = new Set();
  const html = {
    getAttribute: (name) => htmlAttrs.get(name) ?? null,
    setAttribute: (name, value) => {
      htmlAttrs.set(name, String(value));
      for (const observer of observers) {
        if (observer.filter && !observer.filter.includes(name)) continue;
        queueMicrotask(() => {
          if (observers.has(observer))
            observer.callback([{ type: 'attributes', attributeName: name }]);
        });
      }
    },
  };
  const doc = new EventTarget();
  doc.documentElement = html;
  doc.visibilityState = 'visible';
  doc.createElement = () => new FakeAudio();
  doc.elements = new Map();
  doc.getElementById = (name) => doc.elements.get(name) ?? null;
  doc.querySelectorAll = () => [];
  Object.assign(win, {
    document: doc,
    AudioContext: webAudio ? FakeContext : undefined,
    performance: { now: () => t },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
    CustomEvent: globalThis.CustomEvent,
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
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.filter = null;
      }
      observe(target, options) {
        if (target !== html) return;
        this.filter = options?.attributeFilter ?? null;
        observers.add(this);
      }
      disconnect() {
        observers.delete(this);
      }
    },
  });
  win.clearInterval = win.clearTimeout;
  win.made = made;
  win.contexts = contexts;
  win.store = store;
  win.html = html;
  win.observers = observers;
  /** An attribute of <html> changes; its observers have been told. */
  win.flip = async (name, value) => {
    html.setAttribute(name, value);
    await Promise.resolve();
  };
  win.now = () => t;
  win.duration = duration;
  /** The clock runs on; elements that pass their end stop there. */
  win.advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      const step = next.at - t;
      t = next.at;
      for (const context of contexts)
        if (context.state === 'running') context.currentTime += step / 1000;
      for (const element of made)
        if (!element.paused && element.currentTime >= element.duration) {
          element.stored = element.duration;
          element.paused = true;
        }
      if (next.every) next.at += next.every;
      else timers = timers.filter((timer) => timer !== next);
      next.fn();
      await Promise.resolve();
    }
    for (const context of contexts)
      if (context.state === 'running') context.currentTime += (end - t) / 1000;
    t = end;
    await Promise.resolve();
  };
  /** A real press: the page gets its user activation, then the event. */
  win.press = async (name = 'pointerdown') => {
    win.activated = true;
    win.dispatchEvent(new Event(name));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return win;
}

test('equal power: the two levels of a cross-fade keep their summed power', () => {
  for (let u = 0; u <= 1.0001; u += 0.125) {
    const rising = equalPower(0, 1, u);
    const falling = equalPower(1, 0, u);
    near(rising * rising + falling * falling, 1, 1e-9);
  }
  assert.equal(equalPower(0, 1, 0), 0);
  assert.equal(equalPower(0, 1, 1), 1);
  near(equalPower(1, 0, 0.5), Math.cos(Math.PI / 4), 1e-12);
  const curve = fadeCurve(0, 1);
  assert.equal(curve.length, 32);
  assert.equal(curve[0], 0);
  near(curve[31], 1, 1e-6);
});

test('the level is matched about 2 LU under the splash song', () => {
  // loading.mp3 from 32 s: -9.5 LUFS at gain 0.6; ambient.m4a: -12.9 LUFS.
  const splashHeard = -9.5 + 20 * Math.log10(0.6);
  const musicHeard = -12.9 + 20 * Math.log10(MUSIC_GAIN);
  near(splashHeard - musicHeard, 2, 0.05);
});

test('the loop: a 20 s song cross-fades its last 6 s into its start', () => {
  assert.equal(loopDue(13.9, 20, 6), null);
  assert.equal(loopDue(14, 20, 6), 6);
  near(loopDue(17.5, 20, 6), 2.5, 1e-9);
  assert.equal(loopDue(20, 20, 6), 0);
  assert.equal(loopDue(5, Number.NaN, 6), null, 'length not known yet');
  assert.equal(loopDue(5, 10, 6), null, 'too short to loop so');
});

test('its place: kept with its length, the next load goes on 2 s before', () => {
  const text = serializePlace(1234.567, 3740.97);
  assert.deepEqual(JSON.parse(text), { at: 1234.57, length: 3740.97 });
  near(placeToResume(text, 3740.97), 1232.57, 1e-9);
  assert.equal(placeToResume(text, 120), 0, 'another song');
  assert.equal(placeToResume(serializePlace(1, 3740.97), 3740.97), 0);
  assert.equal(placeToResume(serializePlace(3736, 3740.97), 3740.97), 0);
  assert.equal(placeToResume('not json', 3740.97), 0);
  assert.equal(placeToResume(null, 3740.97), 0);
});

test('the switches: on by default, kept as 1 or 0, every change told', () => {
  const win = fakeWindow();
  assert.deepEqual(readSoundSettings(win), {
    music: true,
    clicks: true,
    motion: true,
    jarvis: true,
  });
  const told = [];
  win.addEventListener(SETTINGS_EVENT, (event) => told.push(event.detail));
  writeSoundSetting(win, 'music', false);
  assert.equal(win.store.get(MUSIC_KEY), '0');
  writeSoundSetting(win, 'clicks', false);
  assert.equal(win.store.get(CLICKS_KEY), '0');
  writeSoundSetting(win, 'music', true);
  assert.equal(win.store.get(MUSIC_KEY), '1');
  writeSoundSetting(win, 'motion', false);
  assert.equal(win.store.get(MOTION_KEY), '0');
  writeSoundSetting(win, 'jarvis', false);
  assert.equal(win.store.get(JARVIS_KEY), '0');
  assert.equal(JARVIS_KEY, 'mixantir.sound.jarvis');
  assert.deepEqual(told, [
    { music: false, clicks: true, motion: true, jarvis: true },
    { music: false, clicks: false, motion: true, jarvis: true },
    { music: true, clicks: false, motion: true, jarvis: true },
    { music: true, clicks: false, motion: false, jarvis: true },
    { music: true, clicks: false, motion: false, jarvis: false },
  ]);
  assert.deepEqual(readSoundSettings(win), {
    music: true,
    clicks: false,
    motion: false,
    jarvis: false,
  });
  const broken = { localStorage: null, dispatchEvent() {} };
  assert.deepEqual(readSoundSettings(broken), {
    music: true,
    clicks: true,
    motion: true,
    jarvis: true,
  });
});

test('the takeover fades in as sin over the splash song tail (element volumes)', async () => {
  const win = fakeWindow();
  const music = createAmbience({ window: win, mode: 'element' });
  win.made[0].metadata(20);
  assert.equal(music.state().phase, 'waiting');
  music.takeover({ trigger: 'splash-tail', fadeMs: 4000 });
  assert.equal(music.takeover({ trigger: 'again', fadeMs: 1 }), false);
  await win.advance(2000);
  const element = win.made[0];
  assert.equal(element.paused, false);
  near(element.volume, MUSIC_GAIN * Math.sin(Math.PI / 4), 0.02);
  await win.advance(2050);
  near(element.volume, MUSIC_GAIN, 1e-6);
  const state = music.state();
  assert.equal(state.phase, 'playing');
  assert.equal(state.trigger, 'splash-tail');
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state, 'plain data');
  music.dispose();
});

test('the loop runs for ever on two elements, with an equal-power cross', async () => {
  const win = fakeWindow();
  const music = createAmbience({ window: win, mode: 'element' });
  const [first, second] = [win.made[0], null];
  first.metadata(20);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await win.advance(100);
  const other = win.made[1];
  other.metadata(20);
  void second;
  await win.advance(13950); // 14.05 s into the song: the cross began
  assert.equal(music.state().crossing, true);
  assert.equal(other.paused, false);
  assert.ok(other.currentTime < 0.2, 'the other element starts at the top');
  await win.advance(3000); // half way
  const a = first.volume / MUSIC_GAIN;
  const b = other.volume / MUSIC_GAIN;
  near(a * a + b * b, 1, 0.02);
  near(a, Math.cos(Math.PI / 4), 0.05);
  await win.advance(3200); // past 20 s
  assert.equal(music.state().crossing, false);
  assert.equal(first.paused, true);
  near(other.volume, MUSIC_GAIN, 1e-6);
  assert.equal(music.state().loops, 1);
  // And again from the second element into the first.
  await win.advance(14000);
  assert.equal(music.state().loops, 2);
  assert.equal(first.paused, false);
  music.dispose();
});

test('it gives way, hides and follows its switch, with the asked fades', async () => {
  const win = fakeWindow();
  const music = createAmbience({ window: win, mode: 'element' });
  const element = win.made[0];
  element.metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await win.advance(100);
  // An app sound: out over 1 s, then paused; back over 2 s.
  music.setYield(true);
  await win.advance(500);
  near(element.volume, MUSIC_GAIN * Math.cos(Math.PI / 4), 0.02);
  await win.advance(600);
  assert.equal(element.paused, true);
  const at = element.currentTime;
  music.setYield(false);
  await win.advance(1000);
  assert.equal(element.paused, false);
  near(element.volume, MUSIC_GAIN * Math.sin(Math.PI / 4), 0.02);
  assert.ok(element.currentTime >= at, 'it goes on from where it was');
  await win.advance(1100);
  near(element.volume, MUSIC_GAIN, 1e-6);
  // Hidden: 0.6 s out; shown: 1.2 s back.
  music.setHidden(true);
  await win.advance(700);
  assert.equal(element.paused, true);
  music.setHidden(false);
  await win.advance(600);
  near(element.volume, MUSIC_GAIN * Math.sin(Math.PI / 4), 0.02);
  await win.advance(650);
  // The switch: 0.6 s both ways.
  music.setMusic(false);
  await win.advance(300);
  near(element.volume, MUSIC_GAIN * Math.cos(Math.PI / 4), 0.02);
  await win.advance(400);
  assert.equal(element.paused, true);
  assert.equal(music.state().phase, 'quiet');
  music.setMusic(true);
  await win.advance(650);
  near(element.volume, MUSIC_GAIN, 1e-6);
  music.dispose();
});

test('its place is kept every 5 s and the next start goes on there less 2 s', async () => {
  const win = fakeWindow();
  const music = createAmbience({ window: win, mode: 'element' });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await win.advance(12000);
  const kept = JSON.parse(win.store.get(PLACE_KEY));
  assert.equal(kept.length, 3740);
  assert.ok(kept.at >= 9.9 && kept.at <= 12.1, String(kept.at));
  music.dispose();
  const next = createAmbience({ window: win, mode: 'element' });
  const element = win.made.at(-1);
  element.metadata(3740);
  near(element.currentTime, kept.at - 2, 1e-9);
  next.dispose();
});

test('Web Audio: every level change is a curve on the audio clock', async () => {
  const win = fakeWindow({ webAudio: true });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'splash-tail', fadeMs: 4000 });
  const [context] = win.contexts;
  assert.equal(context.sources.length, 2, 'two elements into the graph');
  const masterGain = context.gains[0].gain;
  const curve = masterGain.calls.find((call) => call[0] === 'curve');
  assert.ok(curve, 'the takeover is a curve');
  assert.equal(curve[3], 4);
  near(curve[1][16], Math.sin(((16 / 31) * Math.PI) / 2), 1e-6);
  await win.advance(2000);
  near(music.state().master, Math.sin(Math.PI / 4), 0.01);
  assert.equal(music.state().context, 'running');
  music.dispose();
});

test('startAmbience on the web: the takeover rides the splash song tail', async () => {
  const win = fakeWindow();
  const splashElement = { duration: 81.6, currentTime: 70 };
  const splash = {
    audio: splashElement,
    finishing: true,
    tail: null,
    over: false,
  };
  const music = startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: (listener) => listener(splash),
  });
  await win.advance(200);
  assert.equal(music.started, false, 'more than 4 s of the splash song left');
  splashElement.currentTime = 78.1;
  splash.tail = { atS: 77.6, ms: 4000 };
  await win.advance(100);
  const state = win.__mixantirSound.state();
  assert.equal(state.trigger, 'splash-tail');
  assert.equal(state.host, 'web');
  music.dispose();
});

test('startAmbience on the web: no splash song, the music comes in once the app is shown', async () => {
  const win = fakeWindow();
  const loading = { classList: { contains: (name) => name === 'hidden' } };
  win.document.elements.set('mx-intro', {});
  win.document.elements.set('loading-screen', loading);
  const music = startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: () => {},
  });
  await win.advance(500);
  assert.equal(music.started, false, 'the opening still covers the app');
  win.document.elements.delete('mx-intro');
  await win.advance(100);
  assert.equal(win.__mixantirSound.state().trigger, 'no-splash');
  music.dispose();
});

// The <html> attributes of the app's page in the owner's installed Mac app,
// read 3 s after the opening was removed (SPEC 23.3).
const REAL_APP_ATTRS = {
  'data-mx-shell': 'overlay',
  'data-mx-intro': 'shell',
  'data-mx-state': 'done',
  'data-mx-alive': '1',
  'data-mx-boot': 'settled',
  'data-mx-handoff': 'go',
  'data-mx-veil': 'up',
};
const startIn = (win) =>
  startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: () => {},
  });
/** A #loading-screen that gets the class hidden at `hide()`. */
function loadingScreen(win) {
  let hidden = false;
  win.document.elements.set('loading-screen', {
    classList: { contains: (name) => name === 'hidden' && hidden },
  });
  return {
    hide() {
      hidden = true;
    },
  };
}

test('startAmbience in the Mac app, its real attributes (overlay, handoff "go"): the music 2.5 s on', async () => {
  const win = fakeWindow();
  for (const [name, value] of Object.entries(REAL_APP_ATTRS))
    win.html.setAttribute(name, value);
  const music = startIn(win);
  assert.ok(music, 'the app page under the overlay has its music');
  assert.equal(win.__mixantirSound.state().host, 'mac');
  win.made[0].metadata(3740);
  await win.advance(2490);
  assert.equal(music.started, false);
  await win.advance(20);
  assert.equal(music.started, true);
  assert.equal(win.__mixantirSound.state().trigger, 'app-reveal');
  await win.advance(500);
  assert.equal(win.made[0].paused, false, 'it sounds');
  music.dispose();
});

test('startAmbience under the overlay: silent until the reveal, then 2.5 s after "go" or "gone", whichever comes first', async () => {
  const pairs = [
    [
      ['data-mx-handoff', 'go'],
      ['data-mx-shell', 'gone'],
    ],
    [
      ['data-mx-shell', 'gone'],
      ['data-mx-handoff', 'go'],
    ],
  ];
  for (const [first, then] of pairs) {
    const win = fakeWindow({ shell: 'overlay' });
    win.html.setAttribute('data-mx-intro', 'shell');
    win.html.setAttribute('data-mx-boot', 'settled');
    // The page has settled under the overlay: its own loading page is
    // gone, but the opening still covers it.
    loadingScreen(win).hide();
    const music = startIn(win);
    win.made[0].metadata(3740);
    await win.advance(6000);
    assert.equal(music.started, false, 'the opening still covers the page');
    assert.equal(win.made[0].paused, true, 'no sound yet');
    await win.flip('data-mx-handoff', 'cover-dark');
    await win.advance(3000);
    assert.equal(music.started, false, 'a cover is not the reveal');
    await win.flip(...first);
    await win.advance(1000);
    await win.flip(...then);
    await win.advance(1490);
    assert.equal(music.started, false, `${first[1]}: not before 2.5 s`);
    await win.advance(20);
    assert.equal(music.started, true, `${first[1]}: 2.5 s after it`);
    const state = win.__mixantirSound.state();
    assert.equal(state.trigger, 'app-reveal');
    assert.equal(state.host, 'mac');
    assert.equal(win.observers.size, 0, 'nothing is left watching');
    music.dispose();
  }
});

test('startAmbience after a reload of the app page: a reveal already said starts the clock at the load', async () => {
  const win = fakeWindow({ shell: 'gone' });
  const music = startIn(win);
  await win.advance(2490);
  assert.equal(music.started, false);
  await win.advance(20);
  assert.equal(win.__mixantirSound.state().trigger, 'app-reveal');
  music.dispose();
});

test('startAmbience in the Mac app: the first app sound starts it before the reveal', async () => {
  const win = fakeWindow({ shell: 'overlay' });
  const music = startIn(win);
  await win.advance(1000);
  assert.equal(music.started, false, 'not revealed yet');
  win.dispatchEvent(new Event('mixantir:app-sound'));
  assert.equal(win.__mixantirSound.state().trigger, 'app-sound');
  assert.equal(win.observers.size, 0, 'nothing is left watching');
  await win.flip('data-mx-handoff', 'go');
  await win.advance(3000);
  assert.equal(win.__mixantirSound.state().trigger, 'app-sound');
  music.dispose();
});

test('startAmbience in the Mac app with no overlay ("off", "page"): 2.5 s after the app is shown', async () => {
  for (const shell of ['off', 'page']) {
    const win = fakeWindow({ shell });
    const loading = loadingScreen(win);
    if (shell === 'page') win.document.elements.set('mx-intro', {});
    const music = startIn(win);
    win.made[0].metadata(3740);
    await win.advance(5000);
    assert.equal(music.started, false, `${shell}: its loading page is up`);
    loading.hide();
    if (shell === 'page') {
      await win.advance(1000);
      assert.equal(music.started, false, 'its short loading page is up');
      win.document.elements.delete('mx-intro');
    }
    // The tick sees the app shown within 50 ms; the music comes 2.5 s on.
    await win.advance(2400);
    assert.equal(music.started, false, `${shell}: not before 2.5 s`);
    await win.advance(200);
    assert.equal(music.started, true, `${shell}: 2.5 s after it is shown`);
    const state = win.__mixantirSound.state();
    assert.equal(state.trigger, 'app-shown');
    assert.equal(state.host, 'mac');
    music.dispose();
  }
});

test('startAmbience: the app own sounds make it give way; a click sound does not', async () => {
  const win = fakeWindow();
  const titleBar = { classList: { contains: () => radio } };
  let radio = false;
  win.document.elements.set('title-bar', titleBar);
  const music = startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: () => {},
  });
  win.made[0].metadata(3740);
  await win.advance(2700);
  assert.equal(music.state().phase, 'playing');
  win.dispatchEvent(new Event('mixantir:app-sound'));
  assert.equal(music.state().yielded, false, 'a click is not such a sound');
  win.dispatchEvent(new Event('gev:app-sound'));
  radio = true;
  await win.advance(1100);
  assert.equal(music.state().yielded, true);
  assert.equal(win.made[0].paused, true);
  radio = false;
  await win.advance(2100);
  assert.equal(music.state().yielded, false, 'back once the radio is quiet');
  // A hidden page.
  win.document.visibilityState = 'hidden';
  win.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(music.state().hidden, true);
  // The switch, told by the control.
  writeSoundSetting(win, 'music', false);
  assert.equal(music.state().music, false);
  music.dispose();
  assert.deepEqual(Object.keys(MUSIC_TIMES).includes('loopMs'), true);
});

test('a pause the browser makes on its own while it should play is played again', async () => {
  const win = fakeWindow();
  const music = createAmbience({ window: win, mode: 'element' });
  const element = win.made[0];
  element.metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await win.advance(500);
  const plays = element.plays;
  element.pause();
  element.dispatchEvent(new Event('pause'));
  assert.equal(element.paused, false);
  assert.equal(element.plays, plays + 1);
  assert.equal(music.state().kicks, 1);
  // Its own pause (giving way) is not undone.
  music.setYield(true);
  await win.advance(1100);
  assert.equal(element.paused, true);
  element.dispatchEvent(new Event('pause'));
  assert.equal(element.paused, true);
  assert.equal(music.state().kicks, 1);
  music.dispose();
});

test('with the music off at the start its kept place is left as it was', async () => {
  const win = fakeWindow();
  win.store.set(PLACE_KEY, serializePlace(1000, 3740));
  const music = createAmbience({ window: win, mode: 'element', music: false });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 2500 });
  await win.advance(7000);
  music.save();
  assert.equal(JSON.parse(win.store.get(PLACE_KEY)).at, 1000);
  assert.equal(win.made[0].paused, true);
  music.setMusic(true);
  await win.advance(700);
  near(win.made[0].currentTime, 998.7, 0.05);
  music.dispose();
});

// The fades of the takeover against the splash song (verifier, 2026-11-30):
// equal power at every moment, never both quiet.

/** A recorded setValueCurveAtTime call's value at audio time `at` (s). */
function curveAt(call, at) {
  const [, points, start, seconds] = call;
  const x = Math.min(1, Math.max(0, (at - start) / seconds));
  const index = x * (points.length - 1);
  const low = Math.floor(index);
  const high = Math.min(points.length - 1, low + 1);
  return points[low] + (points[high] - points[low]) * (index - low);
}
const power = (a, b) => a * a + b * b;
function assertCrossed(splash, music, what) {
  assert.ok(
    !(splash < 0.05 && music < 0.05),
    `${what}: both quiet (${splash}, ${music})`,
  );
  const sum = power(splash, music);
  assert.ok(sum >= 0.97 && sum <= 1.03, `${what}: summed power ${sum}`);
}

test('riseAgainst: the complement of a linear fall is sqrt(2x - x^2), of cos is sin', () => {
  for (let i = 0; i <= 20; i += 1) {
    const x = i / 20;
    near(riseAgainst('linear', x), Math.sqrt(2 * x - x * x), 1e-12);
    near(power(1 - x, riseAgainst('linear', x)), 1, 1e-12);
    near(riseAgainst('cos', x), Math.sin((x * Math.PI) / 2), 1e-12);
    near(power((1 - x) * (1 - x), riseAgainst('out', x)), 1, 1e-12);
  }
});

test('the Mac app, its real attributes: the takeover rises over 1 s as sqrt(2x - x^2) against the shell fading the splash song out linearly over 1 s', async () => {
  const win = fakeWindow({ webAudio: true });
  for (const [name, value] of Object.entries(REAL_APP_ATTRS))
    win.html.setAttribute(name, value);
  const music = startAmbience({ window: win, watchSongsImpl: () => {} });
  win.made[0].metadata(3740);
  await win.advance(2500);
  assert.equal(music.started, true, '2.5 s after the reveal');
  const state = win.__mixantirSound.state();
  assert.equal(state.trigger, 'app-reveal');
  assert.deepEqual(state.takeoverFade, { ms: 1000, against: 'linear' });
  const [context] = win.contexts;
  const curve = context.gains[0].gain.calls.find((call) => call[0] === 'curve');
  assert.ok(curve, 'a curve on the audio clock');
  assert.equal(curve[3], 1, 'over 1 s');
  assert.ok(curve[1].length >= 64, 'with enough points');
  for (let i = 0; i <= 10; i += 1) {
    const x = i / 10;
    // The shell's fade of the splash song, linear over the same 1 s.
    const splash = 1 - x;
    const scheduled = curveAt(curve, curve[2] + x * curve[3]);
    assertCrossed(splash, scheduled, `scheduled at ${x}`);
    assertCrossed(splash, music.state().master, `level at ${x}`);
    if (i < 10) await win.advance(100);
  }
  near(music.state().master, 1, 1e-9);
  near(curve[1].at(-1), 1, 1e-6);
  music.dispose();
});

test('the Mac app: the first app sound within 50 s rises over 1 s too; after 50 s, or with no splash song ("off"), the 2.5 s sine stays', async () => {
  const soon = fakeWindow({ shell: 'overlay' });
  const first = startIn(soon);
  await soon.advance(1000);
  soon.dispatchEvent(new Event('mixantir:app-sound'));
  assert.deepEqual(soon.__mixantirSound.state().takeoverFade, {
    ms: 1000,
    against: 'linear',
  });
  first.dispose();

  for (const how of ['reveal', 'app-sound']) {
    const win = fakeWindow({ shell: 'overlay' });
    const music = startIn(win);
    win.made[0].metadata(3740);
    await win.advance(51000);
    if (how === 'reveal') {
      await win.flip('data-mx-handoff', 'go');
      await win.advance(2500);
    } else win.dispatchEvent(new Event('mixantir:app-sound'));
    assert.equal(music.started, true, how);
    assert.deepEqual(
      win.__mixantirSound.state().takeoverFade,
      { ms: 2500, against: null },
      `${how} after 50 s`,
    );
    await win.advance(1250);
    near(music.state().master, Math.sin(Math.PI / 4), 0.01);
    music.dispose();
  }

  const off = fakeWindow({ shell: 'off' });
  loadingScreen(off).hide();
  const third = startIn(off);
  await off.advance(2600);
  assert.equal(third.started, true);
  assert.deepEqual(off.__mixantirSound.state().takeoverFade, {
    ms: 2500,
    against: null,
  });
  third.dispose();
});

/** A stand-in splash song as src/intro/sound.js makes it, and its watcher. */
function splashSong({ at = 40, finishing = false } = {}) {
  const splash = {
    audio: { duration: 81.6, currentTime: at },
    finishing,
    tail: null,
    stopping: null,
    over: false,
  };
  let tell = () => {};
  const watchSongsImpl = (listener) => {
    tell = listener;
    listener(splash, 'new');
  };
  return { splash, watchSongsImpl, tell: (what) => tell(splash, what) };
}

test('the web, the splash song planned end: the music crosses from the very moment its 4 s tail begins, never both quiet', async () => {
  const win = fakeWindow();
  const song = splashSong({ at: 70, finishing: true });
  const music = startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: song.watchSongsImpl,
  });
  win.made[0].metadata(3740);
  await win.advance(1000);
  assert.equal(music.started, false, 'more than 4 s left');
  song.splash.audio.currentTime = 77.6;
  song.splash.tail = { atS: 77.6, ms: 4000 };
  song.tell('tail');
  assert.equal(music.started, true, 'at the tail first moment');
  assert.equal(win.__mixantirSound.state().trigger, 'splash-tail');
  for (let i = 0; i <= 40; i += 1) {
    const x = i / 40;
    // The splash song's tail: cos over the same 4 s (src/intro/sound.js).
    assertCrossed(Math.cos((x * Math.PI) / 2), music.state().master, `${x}`);
    if (i < 40) await win.advance(100);
  }
  near(music.state().master, 1, 1e-9);
  music.dispose();
});

test('the web, a stop nobody planned (a failure 250 ms, Escape 300 ms, the app own sound 1 s, all linear): the music rises against it from the moment it begins, never both quiet', async () => {
  for (const ms of [250, 300, 1000]) {
    const win = fakeWindow();
    const song = splashSong();
    const music = startAmbience({
      window: win,
      createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
      watchSongsImpl: song.watchSongsImpl,
    });
    win.made[0].metadata(3740);
    await win.advance(1000);
    assert.equal(music.started, false, 'the splash song plays');
    song.splash.stopping = { atMs: win.now(), ms, curve: 'linear' };
    song.tell('stop');
    assert.equal(music.started, true, `${ms}: at the stop first moment`);
    const state = win.__mixantirSound.state();
    assert.equal(state.trigger, 'splash-stop');
    assert.deepEqual(state.takeoverFade, { ms, against: 'linear' });
    const step = ms / 10;
    for (let i = 0; i <= 10; i += 1) {
      const x = i / 10;
      assertCrossed(1 - x, music.state().master, `${ms} at ${x}`);
      if (i < 10) await win.advance(step);
    }
    song.splash.stopping = null;
    song.splash.over = true;
    await win.advance(500);
    near(music.state().master, 1, 1e-9);
    music.dispose();
  }
});

test('the web, a stop the tick sees first: the music rises over what is left of the stop', async () => {
  const win = fakeWindow();
  const song = splashSong();
  const music = startAmbience({
    window: win,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: song.watchSongsImpl,
  });
  win.made[0].metadata(3740);
  await win.advance(1000);
  song.splash.stopping = { atMs: win.now() - 20, ms: 1000, curve: 'linear' };
  await win.advance(50);
  assert.equal(music.started, true);
  const fade = win.__mixantirSound.state().takeoverFade;
  assert.equal(fade.against, 'linear');
  assert.ok(fade.ms > 900 && fade.ms <= 980, JSON.stringify(fade));
  music.dispose();
});

test('every gain node of the music is at 0 before it is connected', async () => {
  const win = fakeWindow({ webAudio: true });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 2500 });
  const [context] = win.contexts;
  assert.equal(
    context.gains.length,
    4,
    'a master, the last node and two voices',
  );
  for (const node of context.gains) assert.equal(node.connectedAt, 0);
  music.dispose();
});

// The Mac app's window allows no audio before the first click or key press
// (autoplayPolicy 'document-user-activation-required'): the takeover is
// decided at the reveal, but the music sounds only at that press.

test('the Mac app, locked until the first press: its fade is chosen when the music really sounds (within 50 s 1 s against the shell, later 2.5 s from silence)', async () => {
  const cases = [
    { pressAt: 90000, fade: { ms: 2500, against: null } },
    { pressAt: 66000, fade: { ms: 2500, against: null } },
    { pressAt: 20000, fade: { ms: 1000, against: 'linear' } },
  ];
  for (const { pressAt, fade } of cases) {
    const what = `press at ${pressAt / 1000} s`;
    const win = fakeWindow({ webAudio: true, locked: true });
    for (const [name, value] of Object.entries(REAL_APP_ATTRS))
      win.html.setAttribute(name, value);
    const music = startAmbience({ window: win, watchSongsImpl: () => {} });
    win.made[0].metadata(3740);
    await win.advance(2600);
    assert.equal(music.started, true, `${what}: taken over at the reveal`);
    let state = win.__mixantirSound.state();
    assert.equal(state.phase, 'locked', what);
    assert.equal(state.context, 'suspended', what);
    assert.equal(state.master, 0, what);
    await win.advance(pressAt - win.now());
    assert.equal(win.__mixantirSound.state().master, 0, `${what}: silent`);
    await win.press();
    state = win.__mixantirSound.state();
    assert.equal(state.phase, 'playing', what);
    assert.equal(state.context, 'running', what);
    assert.equal(win.made[0].paused, false, `${what}: it sounds`);
    assert.deepEqual(state.takeoverFade, fade, what);
    const [context] = win.contexts;
    const curves = context.gains[0].gain.calls.filter(
      (call) => call[0] === 'curve',
    );
    assert.equal(curves.length, 1, `${what}: one rise`);
    assert.equal(curves[0][3], fade.ms / 1000, `${what}: its length`);
    await win.advance(100);
    const x = 100 / fade.ms;
    const expected = fade.against
      ? Math.sqrt(2 * x - x * x)
      : Math.sin((x * Math.PI) / 2);
    near(win.__mixantirSound.state().master, expected, 0.02);
    if (!fade.against)
      assert.ok(
        win.__mixantirSound.state().master < 0.1,
        `${what}: a calm rise from silence`,
      );
    music.dispose();
  }
});

test('a rise waits until the music sounds: an element that starts 3 s late still rises from silence', async () => {
  const win = fakeWindow({ webAudio: true, startDelayMs: 3000 });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 2500 });
  await win.advance(2950);
  assert.equal(music.state().master, 0, 'nothing rises while it is silent');
  await win.advance(50 + 1250);
  near(music.state().master, Math.sin(Math.PI / 4), 0.02);
  await win.advance(1500);
  near(music.state().master, 1, 1e-9);
  // Off (0.6 s out, then paused) and on again: the 0.6 s rise waits too.
  music.setMusic(false);
  await win.advance(700);
  assert.equal(win.made[0].paused, true);
  music.setMusic(true);
  // Its context resumes first (suspended while off), then it plays.
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await win.advance(2950);
  near(music.state().master, 0, 1e-9);
  await win.advance(50 + 300);
  near(music.state().master, Math.sin(Math.PI / 4), 0.02);
  music.dispose();
});

test('a press that does not unlock (Escape: no user activation) logs nothing and leaves it waiting for the next press', async () => {
  const win = fakeWindow({ webAudio: true, locked: true });
  for (const [name, value] of Object.entries(REAL_APP_ATTRS))
    win.html.setAttribute(name, value);
  const errors = [];
  const keep = { error: console.error, warn: console.warn };
  console.error = (...args) => errors.push(args);
  console.warn = (...args) => errors.push(args);
  try {
    const music = startAmbience({ window: win, watchSongsImpl: () => {} });
    win.made[0].metadata(3740);
    await win.advance(3000);
    win.dispatchEvent(new Event('keydown'));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    await win.advance(1000);
    assert.equal(win.__mixantirSound.state().phase, 'locked');
    assert.equal(win.__mixantirSound.state().master, 0);
    await win.press('keydown');
    assert.equal(win.__mixantirSound.state().phase, 'playing');
    music.dispose();
  } finally {
    console.error = keep.error;
    console.warn = keep.warn;
  }
  assert.deepEqual(errors, []);
});

test('switched off, the music stops its context once faded out; a press leaves it so, the switch starts it again', async () => {
  const win = fakeWindow({ webAudio: true });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await win.advance(500);
  const [context] = win.contexts;
  assert.equal(context.state, 'running');
  music.setMusic(false);
  await win.advance(300);
  assert.equal(context.state, 'running', 'still fading out');
  await win.advance(400);
  assert.equal(win.made[0].paused, true);
  assert.equal(context.state, 'suspended', 'no running context while off');
  const resumes = context.resumes ?? 0;
  music.unlock();
  await win.advance(100);
  assert.equal(context.state, 'suspended', 'a press while off changes nothing');
  assert.equal(context.resumes ?? 0, resumes);
  music.setMusic(true);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.equal(context.state, 'running');
  assert.equal(win.made[0].paused, false);
  await win.advance(300);
  near(music.state().master, Math.sin(Math.PI / 4), 0.02);
  // Off from the start: the context it makes at the takeover stops too.
  const off = fakeWindow({ webAudio: true });
  const quiet = createAmbience({ window: off, music: false });
  off.made[0].metadata(3740);
  quiet.takeover({ trigger: 'no-splash', fadeMs: 2500 });
  await off.advance(700);
  assert.equal(off.contexts[0].state, 'suspended');
  music.dispose();
  quiet.dispose();
});

// The last node (SPEC 24.3 point 5, 24.5): MUSIC_GAIN x bed x duck after the
// master, and the takeover with Jarvis on.

test('Web Audio: the last node carries MUSIC_GAIN (it played at 1 before), then x bed x duck as S-curves on the audio clock', async () => {
  const win = fakeWindow({ webAudio: true });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  assert.equal(music.state().out, MUSIC_GAIN, 'before the graph: the product');
  music.takeover({ trigger: 'no-splash', fadeMs: 2500 });
  const [context] = win.contexts;
  const last = context.gains[1].gain;
  assert.equal(last.calls.find((call) => call[0] === 'set')[1], MUSIC_GAIN);
  await win.advance(3000);
  let state = music.state();
  assert.equal(state.out, MUSIC_GAIN);
  assert.equal(state.bed, 1);
  assert.equal(state.duck, 1);
  near(state.master, 1, 1e-9);
  // The bed: 1 to 0.25 over 2 s, one curve from where it is.
  music.setBed(0.25, 2000);
  const bedCurve = last.calls.at(-1);
  assert.equal(bedCurve[0], 'curve');
  assert.equal(bedCurve[3], 2);
  near(bedCurve[1][0], MUSIC_GAIN, 1e-6);
  near(bedCurve[1].at(-1), MUSIC_GAIN * 0.25, 1e-6);
  const middle = curveAt(bedCurve, bedCurve[2] + 1);
  near(middle, MUSIC_GAIN * smoothAt(1, 0.25, 0.5), 1e-3);
  // S-shaped: flat at both ends (no corner, no click).
  const step = (i) => Math.abs(bedCurve[1][i + 1] - bedCurve[1][i]);
  assert.ok(step(0) < step(Math.floor(bedCurve[1].length / 2)) / 10);
  await win.advance(1000);
  state = music.state();
  near(state.bed, 0.625, 1e-6);
  near(state.out, MUSIC_GAIN * 0.625, 1e-6);
  assert.equal(state.bedTo, 0.25);
  await win.advance(1000);
  near(music.state().out, MUSIC_GAIN * 0.25, 1e-9);
  // The dip while a voice speaks: 0.5 over 300 ms, the product again.
  music.setDuck(0.5, 300);
  const duckCurve = last.calls.at(-1);
  near(duckCurve[3], 0.3, 1e-9);
  near(duckCurve[1].at(-1), MUSIC_GAIN * 0.125, 1e-6);
  await win.advance(150);
  near(music.state().duck, 0.75, 1e-6);
  // Both at once: one curve to the end of the later fade, sampled product.
  music.setBed(1, 1000);
  const both = last.calls.at(-1);
  near(both[3], 1, 1e-9);
  near(both[1][0], MUSIC_GAIN * 0.25 * 0.75, 1e-6);
  near(both[1].at(-1), MUSIC_GAIN * 0.5, 1e-6);
  await win.advance(1000);
  near(music.state().out, MUSIC_GAIN * 0.5, 1e-9);
  // Without a fade: at once.
  music.setDuck(1, 0);
  assert.equal(last.calls.at(-1)[0], 'linear');
  near(last.calls.at(-1)[1], MUSIC_GAIN, 1e-9);
  near(music.state().out, MUSIC_GAIN, 1e-9);
  // Out of range or not a number: held to 0..1, nothing is 1.
  music.setBed(7, 0);
  assert.equal(music.state().bed, 1);
  music.setDuck(Number.NaN, 0);
  assert.equal(music.state().duck, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(music.state())), music.state());
  music.dispose();
});

test('the bed and the dip hold through giving way, hiding, the switch and the loop (Web Audio and element volumes)', async () => {
  // Web Audio: whatever else moves, the last node is only ever set to the
  // product it already has.
  const win = fakeWindow({ webAudio: true, duration: 20 });
  const music = createAmbience({ window: win });
  win.made[0].metadata(20);
  music.takeover({ trigger: 'no-splash', fadeMs: 0 });
  music.setBed(0.25, 0);
  music.setDuck(0.5, 0);
  await win.advance(100);
  const last = win.contexts[0].gains[1].gain;
  const before = last.calls.length;
  const product = MUSIC_GAIN * 0.125;
  music.setYield(true);
  await win.advance(1100);
  music.setYield(false);
  await win.advance(2100);
  music.setHidden(true);
  await win.advance(700);
  music.setHidden(false);
  await win.advance(1300);
  music.setMusic(false);
  await win.advance(700);
  music.setMusic(true);
  await win.advance(700);
  // On through the loop's cross-fade (the song's last 6 s).
  await win.advance(14000);
  assert.ok(music.state().loops >= 1, 'it looped');
  for (const call of last.calls.slice(before))
    if (call[0] !== 'hold' && call[0] !== 'cancel')
      for (const value of call[0] === 'curve' ? call[1] : [call[1]])
        near(value, product, 1e-9);
  near(music.state().out, product, 1e-9);
  music.dispose();

  // Element mode: the same product on the element volumes.
  const plain = fakeWindow({ duration: 20 });
  const other = createAmbience({ window: plain, mode: 'element' });
  plain.made[0].metadata(20);
  other.takeover({ trigger: 'no-splash', fadeMs: 0 });
  await plain.advance(100);
  near(plain.made[0].volume, MUSIC_GAIN, 1e-6);
  other.setBed(0.25, 0);
  await plain.advance(60);
  near(plain.made[0].volume, MUSIC_GAIN * 0.25, 1e-6);
  other.setDuck(0.5, 1000);
  await plain.advance(500);
  near(plain.made[0].volume, MUSIC_GAIN * 0.25 * 0.75, 0.01);
  await plain.advance(600);
  near(plain.made[0].volume, MUSIC_GAIN * 0.125, 1e-6);
  other.setYield(true);
  await plain.advance(1100);
  other.setYield(false);
  await plain.advance(2100);
  near(plain.made[0].volume, MUSIC_GAIN * 0.125, 1e-6);
  // Into the loop's cross: the two voices' volumes are the product times
  // their own equal-power levels.
  await plain.advance(11000);
  const state = other.state();
  assert.equal(state.crossing, true);
  for (const voice of state.voices)
    near(voice.volume, MUSIC_GAIN * 0.125 * state.master * voice.level, 0.002);
  other.dispose();
});

test('a bed asked while the context stands still (locked) is where it should be once the music sounds', async () => {
  const win = fakeWindow({ webAudio: true, locked: true });
  const music = createAmbience({ window: win });
  win.made[0].metadata(3740);
  music.takeover({ trigger: 'app-reveal', fadeMs: 1000, against: 'linear' });
  music.setBed(0.25, 1500);
  await win.advance(3000);
  assert.equal(music.state().phase, 'locked');
  const last = win.contexts[0].gains[1].gain;
  // The first press (startAmbience's listener calls unlock()).
  win.activated = true;
  music.unlock();
  await win.advance(10);
  assert.equal(music.state().phase, 'playing');
  const sets = last.calls.filter((call) => call[0] === 'set');
  near(sets.at(-1)[1], MUSIC_GAIN * 0.25, 1e-9);
  assert.equal(last.calls.at(-1)[0], 'linear', 'no fade left to run late');
  near(last.calls.at(-1)[1], MUSIC_GAIN * 0.25, 1e-9);
  music.dispose();
});

const JARVIS = { on: true, markMs: 3000, bed: 0.25 };

test('Jarvis in the Mac app: the takeover at the mark (3 s after the reveal, not 2.5 s), at the bed, with the same rise against the shell', async () => {
  const win = fakeWindow({ webAudio: true });
  for (const [name, value] of Object.entries(REAL_APP_ATTRS))
    win.html.setAttribute(name, value);
  const music = startAmbience({
    window: win,
    jarvis: JARVIS,
    watchSongsImpl: () => {},
  });
  win.made[0].metadata(3740);
  await win.advance(2990);
  assert.equal(music.started, false, 'not at 2.5 s');
  assert.equal(win.__mixantirSound.state().bed, 1);
  await win.advance(20);
  const state = win.__mixantirSound.state();
  assert.equal(music.started, true);
  assert.equal(state.trigger, 'app-reveal');
  assert.deepEqual(state.takeoverFade, { ms: 1000, against: 'linear' });
  assert.deepEqual(state.jarvis, {
    on: true,
    markMs: 3000,
    bed: 0.25,
    marked: true,
  });
  assert.equal(state.bed, 0.25, 'at the bed at once: it comes in there');
  near(state.out, MUSIC_GAIN * 0.25, 1e-9);
  const [context] = win.contexts;
  const rise = context.gains[0].gain.calls.find((call) => call[0] === 'curve');
  assert.equal(rise[3], 1, 'the master rises over 1 s');
  near(curveAt(rise, rise[2] + 0.5), Math.sqrt(2 * 0.5 - 0.25), 0.01);
  await win.advance(1000);
  near(music.state().master, 1, 1e-9);
  near(music.state().out, MUSIC_GAIN * 0.25, 1e-9);
  music.dispose();
});

test('Jarvis in the Mac app: a press before the mark brings the music in at the full level; at the mark it goes to the bed', async () => {
  for (const pressBeforeReveal of [false, true]) {
    const win = fakeWindow();
    if (!pressBeforeReveal)
      for (const [name, value] of Object.entries(REAL_APP_ATTRS))
        win.html.setAttribute(name, value);
    else win.html.setAttribute('data-mx-shell', 'overlay');
    const music = startAmbience({
      window: win,
      jarvis: JARVIS,
      createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
      watchSongsImpl: () => {},
    });
    win.made[0].metadata(3740);
    await win.advance(1000);
    win.dispatchEvent(new Event('mixantir:app-sound'));
    await win.advance(1100);
    assert.equal(music.started, true);
    assert.equal(win.__mixantirSound.state().trigger, 'app-sound');
    near(win.made[0].volume, MUSIC_GAIN, 1e-6, 'the full level');
    if (pressBeforeReveal) {
      await win.advance(5000);
      assert.equal(music.state().bed, 1, 'no reveal, no mark');
      await win.flip('data-mx-handoff', 'go');
    }
    const revealAt = pressBeforeReveal ? win.now() : 0;
    await win.advance(revealAt + 3000 - win.now() + 10);
    let state = win.__mixantirSound.state();
    assert.equal(state.jarvis.marked, true, `${pressBeforeReveal}`);
    assert.equal(state.bedTo, 0.25);
    assert.ok(state.bed > 0.9, 'fading, from where it was');
    await win.advance(MUSIC_TIMES.bedFadeMs);
    state = win.__mixantirSound.state();
    near(state.bed, 0.25, 1e-9);
    await win.advance(60);
    near(win.made[0].volume, MUSIC_GAIN * 0.25, 1e-6);
    music.dispose();
  }
});

test('Jarvis off (or no jarvis): the Mac takeover stays at 2.5 s and the bed at 1', async () => {
  for (const jarvis of [null, { on: false, markMs: 3000, bed: 0.25 }]) {
    const win = fakeWindow();
    for (const [name, value] of Object.entries(REAL_APP_ATTRS))
      win.html.setAttribute(name, value);
    const music = startAmbience({
      window: win,
      jarvis,
      createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
      watchSongsImpl: () => {},
    });
    win.made[0].metadata(3740);
    await win.advance(2510);
    assert.equal(music.started, true);
    await win.advance(5000);
    const state = win.__mixantirSound.state();
    assert.equal(state.bed, 1);
    assert.equal(state.out, MUSIC_GAIN);
    assert.equal(state.jarvis.on, false);
    assert.equal(state.jarvis.marked, false);
    music.dispose();
  }
});

test('Jarvis on the web: a splash song still playing at the mark is stopped by the opening (1 s, its own-sound rule); the music rises against it at the bed and does not give way', async () => {
  for (const director of [true, false]) {
    const win = fakeWindow();
    const song = splashSong({ at: 40 });
    // The opening's director: another sound of the page fades its song out
    // over 1 s (src/intro/sequence.js 'own-sound', src/intro/sound.js stop).
    const heard = [];
    const stop = (ms, curve) => {
      song.splash.stopping = { atMs: win.now(), ms, curve };
      song.tell('stop');
    };
    song.splash.stop = (ms, curve) => {
      heard.push(['song.stop', ms, curve]);
      stop(ms, curve);
    };
    if (director)
      win.addEventListener('gev:app-sound', (event) => {
        heard.push(['gev:app-sound', event.detail?.kind]);
        song.splash.stop(1000, 'linear');
      });
    const music = startAmbience({
      window: win,
      jarvis: JARVIS,
      createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
      watchSongsImpl: song.watchSongsImpl,
    });
    win.made[0].metadata(3740);
    await win.advance(3000);
    assert.equal(
      music.started,
      false,
      'the splash song plays on till the mark',
    );
    await win.advance(60);
    assert.deepEqual(
      heard,
      director
        ? [
            ['gev:app-sound', MUSIC_MARK_KIND],
            ['song.stop', 1000, 'linear'],
          ]
        : [['song.stop', 1000, 'linear']],
    );
    const state = win.__mixantirSound.state();
    assert.equal(state.trigger, 'splash-stop');
    assert.equal(state.takeoverFade.against, 'linear');
    assert.ok(state.takeoverFade.ms > 900 && state.takeoverFade.ms <= 1000);
    assert.equal(state.bed, 0.25, 'in at the bed');
    assert.equal(state.yielded, false, 'its own word is no app sound');
    await win.advance(1100);
    near(win.made[0].volume, MUSIC_GAIN * 0.25, 1e-6);
    assert.equal(music.state().yielded, false);
    music.dispose();
  }
});

test('Jarvis on the web: no splash song, the music waits for the mark and comes in from silence at the bed; a tail before the mark is taken over at the full level, then the bed', async () => {
  const win = fakeWindow();
  const music = startAmbience({
    window: win,
    jarvis: JARVIS,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: () => {},
  });
  win.made[0].metadata(3740);
  await win.advance(2900);
  assert.equal(music.started, false, 'the app is shown, the mark not yet');
  await win.advance(200);
  let state = win.__mixantirSound.state();
  assert.equal(state.trigger, 'no-splash');
  assert.equal(state.bed, 0.25);
  await win.advance(MUSIC_TIMES.silentFadeMs + 100);
  near(win.made[0].volume, MUSIC_GAIN * 0.25, 1e-6);
  music.dispose();

  const tailWin = fakeWindow();
  const song = splashSong({ at: 70, finishing: true });
  const other = startAmbience({
    window: tailWin,
    jarvis: JARVIS,
    createImpl: (options) => createAmbience({ ...options, mode: 'element' }),
    watchSongsImpl: song.watchSongsImpl,
  });
  tailWin.made[0].metadata(3740);
  await tailWin.advance(1000);
  song.splash.audio.currentTime = 77.6;
  song.splash.tail = { atS: 77.6, ms: 4000 };
  song.tell('tail');
  assert.equal(other.started, true);
  assert.equal(tailWin.__mixantirSound.state().bed, 1, 'the full level');
  await tailWin.advance(2100);
  state = tailWin.__mixantirSound.state();
  assert.equal(state.bedTo, 0.25, 'the mark');
  await tailWin.advance(MUSIC_TIMES.bedFadeMs + 100);
  near(tailWin.__mixantirSound.state().bed, 0.25, 1e-9);
  other.dispose();
});
