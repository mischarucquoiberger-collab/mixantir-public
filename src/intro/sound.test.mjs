// The song as it is heard (src/intro/sound.js; SPEC 12.5 and 12.6), with a
// stand-in window: its media element, its Web Audio graph and its clock.
// The filter opens with the light on the audio clock; the guard hands a
// song that plays into silence to a plain element at the same place; the
// song enters where it was told to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSong, watchClock, watchSongs } from './sound.js';
import { normalizeSongOpens } from './songSound.js';

function fakeWindow({
  webAudio = true,
  level = 0.2,
  latency = 0.02,
  stampAfterMs = 0,
} = {}) {
  const win = {
    t: 1000,
    level,
    latency,
    stampAfterMs,
    made: [],
    contexts: [],
    timers: [],
    nextId: 1,
  };
  class FakeAudio extends EventTarget {
    constructor() {
      super();
      this.paused = true;
      this.muted = false;
      this.volume = 1;
      this.readyState = 0;
      this.duration = Number.NaN;
      this.src = '';
      this.loop = false;
      this.preload = '';
      this.plays = 0;
      this.loads = 0;
      this.stored = 0;
      this.since = null;
      win.made.push(this);
    }
    get currentSrc() {
      return this.src;
    }
    get currentTime() {
      if (this.paused || this.since === null) return this.stored;
      return this.stored + (win.t - this.since) / 1000;
    }
    set currentTime(value) {
      this.stored = value;
      this.since = this.paused ? null : win.t;
      this.seeks = (this.seeks ?? 0) + 1;
    }
    play() {
      this.plays += 1;
      if (this.paused) {
        this.paused = false;
        this.since = win.t;
      }
      if (this.readyState < 4) this.readyState = 4;
      return Promise.resolve();
    }
    pause() {
      if (!this.paused) {
        this.stored = this.currentTime;
        this.paused = true;
        this.since = null;
      }
    }
    load() {
      this.loads += 1;
    }
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    }
    metadata(duration) {
      this.readyState = 1;
      this.duration = duration;
      this.dispatchEvent(new Event('loadedmetadata'));
    }
  }
  class Param {
    constructor(value) {
      this.value = value;
      this.calls = [];
    }
    setValueAtTime(value, at) {
      this.calls.push(['set', value, at]);
      this.value = value;
    }
    linearRampToValueAtTime(value, at) {
      this.calls.push(['linear', value, at]);
    }
    exponentialRampToValueAtTime(value, at) {
      this.calls.push(['exp', value, at]);
    }
    setValueCurveAtTime(curve, at, seconds) {
      this.calls.push(['curve', curve.length, at, seconds]);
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
      this.state = 'running';
      this.currentTime = 50;
      this.sampleRate = 48000;
      this.edges = [];
      this.nodes = [];
      // The sound heard now (page time win.t) left the graph at 49.98 s.
      this.latency = win.latency;
      // Like Chrome, no timestamp until sound flows: zeros before then.
      this.stampFrom = win.t + win.stampAfterMs;
      this.destination = this.node('destination');
      win.contexts.push(this);
    }
    node(kind) {
      const context = this;
      const made = {
        kind,
        connect(next) {
          context.edges.push([kind, next.kind]);
          return next;
        },
        disconnect() {},
      };
      this.nodes.push(made);
      return made;
    }
    createMediaElementSource(element) {
      const made = this.node('source');
      made.element = element;
      return made;
    }
    createGain() {
      const made = this.node('gain');
      made.gain = new Param(1);
      return made;
    }
    createBiquadFilter() {
      const made = this.node('filter');
      made.type = 'lowpass';
      made.frequency = new Param(350);
      made.Q = new Param(1);
      return made;
    }
    createAnalyser() {
      const made = this.node('analyser');
      made.fftSize = 2048;
      made.getFloatTimeDomainData = (buffer) => buffer.fill(win.level);
      return made;
    }
    getOutputTimestamp() {
      if (win.t < this.stampFrom) return { contextTime: 0, performanceTime: 0 };
      return {
        contextTime: this.currentTime - this.latency,
        performanceTime: win.t,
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
  const add = (fn, ms, every) => {
    const id = win.nextId;
    win.nextId += 1;
    win.timers.push({ id, at: win.t + Math.max(0, ms), fn, every });
    return id;
  };
  const clear = (id) => {
    win.timers = win.timers.filter((timer) => timer.id !== id);
  };
  win.window = {
    document: { createElement: () => new FakeAudio() },
    AudioContext: webAudio ? FakeContext : undefined,
    performance: { now: () => win.t },
    setTimeout: (fn, ms) => add(fn, ms, null),
    clearTimeout: clear,
    setInterval: (fn, ms) => add(fn, ms, Math.max(1, ms)),
    clearInterval: clear,
  };
  /** Runs the clock forward; the context's clock goes with it. */
  win.advance = async (ms) => {
    const end = win.t + ms;
    for (;;) {
      win.timers.sort((a, b) => a.at - b.at);
      const next = win.timers[0];
      if (!next || next.at > end) break;
      const step = next.at - win.t;
      win.t = next.at;
      for (const context of win.contexts)
        if (context.state === 'running') context.currentTime += step / 1000;
      if (next.every) next.at += next.every;
      else clear(next.id);
      next.fn();
      await Promise.resolve();
    }
    const rest = end - win.t;
    for (const context of win.contexts)
      if (context.state === 'running') context.currentTime += rest / 1000;
    win.t = end;
    await Promise.resolve();
  };
  return win;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const OPENS = normalizeSongOpens({});

test('Web Audio: the song runs through the filter and its gain; the analyser listens before both', async () => {
  const win = fakeWindow();
  const ways = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
    onWay: (way, detail) => ways.push([way, detail]),
  });
  song.start(1400);
  await settle();
  const [context] = win.contexts;
  assert.ok(context, 'one context');
  assert.deepEqual(context.edges, [
    ['source', 'filter'],
    ['filter', 'gain'],
    ['gain', 'destination'],
    ['source', 'analyser'],
  ]);
  const filter = context.nodes.find((n) => n.kind === 'filter');
  assert.equal(filter.type, 'lowpass');
  assert.equal(filter.Q.value, OPENS.resonance);
  // No progress yet: the corner stands at progress 0.
  assert.equal(filter.frequency.value, 420);
  // The analyser hears the song: Web Audio is the way, said once.
  await win.advance(100);
  assert.deepEqual(
    ways.map(([way]) => way),
    ['webaudio'],
  );
  // Heard at the guard's first look, 25 ms after the graph was made.
  assert.equal(ways[0][1].heardMs, 25);
  await win.advance(1000);
  assert.equal(ways.length, 1);
  assert.equal(song.way, 'webaudio');
  song.release();
});

test("the corner follows the light's progress at the light's own times, on the audio clock", async () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
  });
  // The light's stretch, in page ms: from now (1000) for 2 s.
  song.follow([
    { atMs: 1000, p: 0 },
    { atMs: 2000, p: 0.45 },
    { atMs: 3000, p: 1 },
  ]);
  song.start(1400);
  await settle();
  const [context] = win.contexts;
  const filter = context.nodes.find((n) => n.kind === 'filter');
  const calls = filter.frequency.calls;
  const ramps = calls.filter(([kind]) => kind === 'exp');
  assert.equal(ramps.length, 2, JSON.stringify(calls));
  // Heard at page 2000 ms: 1 s after now; what the graph makes now is
  // heard 0.02 s later, so it is made that much earlier.
  assert.ok(
    Math.abs(ramps[0][2] - (50 + 1 - 0.02)) < 1e-6,
    String(ramps[0][2]),
  );
  assert.ok(Math.abs(ramps[0][1] - Math.sqrt(420 * 24000)) < 1e-6);
  assert.ok(Math.abs(ramps[1][2] - (50 + 2 - 0.02)) < 1e-6);
  assert.equal(ramps[1][1], 24000, 'fully open: the Nyquist frequency');
  // A new stretch replaces the old one from where it is.
  await win.advance(500);
  filter.frequency.calls.length = 0;
  song.follow([
    { atMs: 1500, p: 0.2 },
    { atMs: 2500, p: 0.9 },
  ]);
  const again = filter.frequency.calls;
  assert.equal(again[0][0], 'hold');
  assert.equal(again[1][0], 'set');
  assert.equal(again.at(-1)[0], 'exp');
  assert.equal(again.at(-1)[1], 24000);
  song.release();
});

test('open(): fully open over the given time, and the light no longer moves it', async () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
  });
  song.start(1400);
  await settle();
  const [context] = win.contexts;
  const filter = context.nodes.find((n) => n.kind === 'filter');
  filter.frequency.calls.length = 0;
  song.open(400);
  const calls = filter.frequency.calls;
  assert.deepEqual(calls.at(-1), ['exp', 24000, context.currentTime + 0.4]);
  calls.length = 0;
  song.follow([{ atMs: 1000, p: 0 }]);
  assert.deepEqual(calls, [], 'open stays open');
  song.release();
});

test('a song opened before its graph exists starts fully open', async () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
  });
  song.open(400);
  song.start(1400);
  await settle();
  const filter = win.contexts[0].nodes.find((n) => n.kind === 'filter');
  assert.equal(filter.frequency.value, 24000);
  song.release();
});

test('without a filter look the song plays through its gain alone', async () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
  });
  song.start(1400);
  await settle();
  assert.deepEqual(win.contexts[0].edges, [
    ['source', 'gain'],
    ['gain', 'destination'],
    ['source', 'analyser'],
  ]);
  song.follow([{ atMs: 1000, p: 0.5 }]);
  song.open(100);
  song.release();
});

test('the guard: a song that plays into silence for 500 ms goes on in a plain element at the same place', async () => {
  const win = fakeWindow({ level: 0 });
  const ways = [];
  const times = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
    onTime: (ms) => times.push(ms),
    onWay: (way, detail) => ways.push([way, detail]),
  });
  const first = song.audio;
  song.start(1400);
  await settle();
  await win.advance(450);
  assert.deepEqual(ways, [], 'not yet: under 500 ms');
  assert.equal(song.audio, first);
  await win.advance(120);
  await settle();
  assert.deepEqual(ways, [['element', { why: 'silent' }]]);
  const second = song.audio;
  assert.notEqual(second, first, 'a second element');
  assert.equal(first.paused, true, 'the first is stopped');
  assert.equal(first.src, '', 'and lets go of its file');
  assert.equal(second.src, 'song.mp3');
  assert.equal(second.loop, true);
  assert.equal(second.paused, false, 'the second plays');
  assert.ok(
    Math.abs(second.currentTime - first.currentTime) < 0.1,
    `${second.currentTime} vs ${first.currentTime}`,
  );
  assert.equal(win.contexts[0].state, 'closed', 'the graph is closed');
  assert.equal(song.way, 'element');
  // Its events reach the song: its time is reported, its fade goes on.
  second.dispatchEvent(new Event('timeupdate'));
  assert.ok(times.length > 0);
  await win.advance(1500);
  assert.ok(
    second.volume > 0.55 && second.volume <= 0.6,
    String(second.volume),
  );
  // Released: the second element lets go too.
  song.release();
  assert.equal(second.paused, true);
  assert.equal(second.src, '');
});

test('the guard counts only time the song really plays: paused, muted or a suspended graph do not count', async () => {
  const win = fakeWindow({ level: 0 });
  const ways = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    onWay: (way) => ways.push(way),
  });
  song.setMuted(true);
  song.start(1400);
  await settle();
  await win.advance(2000);
  assert.deepEqual(ways, [], 'muted: nothing to hear, nothing decided');
  song.setMuted(false);
  win.contexts[0].state = 'suspended';
  await win.advance(2000);
  assert.deepEqual(ways, [], 'a suspended graph is not a silent song');
  win.contexts[0].state = 'running';
  song.audio.pause();
  await win.advance(2000);
  assert.deepEqual(ways, [], 'a paused song is not a silent song');
  song.release();
});

test('the plain element by request, or without Web Audio: said once when it plays', async () => {
  for (const [options, why] of [
    [{ mode: 'element' }, 'asked'],
    [{ mode: 'webaudio', webAudio: false }, 'unsupported'],
  ]) {
    const win = fakeWindow({ webAudio: options.webAudio !== false });
    const ways = [];
    const song = createSong({
      window: win.window,
      src: 'song.mp3',
      gain: 0.6,
      mode: options.mode,
      filter: OPENS,
      onWay: (way, detail) => ways.push([way, detail]),
    });
    song.start(1400);
    await settle();
    await win.advance(600);
    assert.deepEqual(ways, [['element', { why }]], why);
    assert.equal(win.contexts.length, 0);
    song.follow([{ atMs: 1000, p: 0.5 }]);
    song.open(100);
    song.release();
  }
});

test('the entry: the song begins where it was told, once its length is known and fits', async () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    entry: { at: 32.05, duration: 81.608 },
  });
  song.start(1400);
  assert.equal(song.audio.currentTime, 0, 'not before its length is known');
  song.audio.metadata(81.6);
  assert.equal(song.audio.currentTime, 32.05);
  song.release();
  // Another song (its length does not fit): from the top.
  const other = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    entry: { at: 32.05, duration: 81.608 },
  });
  other.audio.metadata(120);
  other.start(1400);
  assert.equal(other.audio.currentTime, 0);
  other.release();
  // At the top: nothing to seek.
  const top = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    entry: { at: 0, duration: 81.608 },
  });
  top.audio.metadata(81.6);
  top.start(1400);
  assert.equal(top.audio.seeks ?? 0, 0);
  top.release();
});

// SPEC 17.2 point 12: the song is loaded and placed at its entry before it
// is due (prepare), so that its start does not wait for the seek.
test('prepare loads the song and seeks to its entry before the start; the start does not seek again', () => {
  const win = fakeWindow();
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    entry: { at: 32.05, duration: 81.608 },
  });
  song.prepare();
  assert.equal(song.audio.loads, 1);
  assert.equal(song.audio.plays, 0, 'nothing plays yet');
  song.audio.metadata(81.6);
  assert.equal(song.audio.currentTime, 32.05, 'placed before it is due');
  assert.equal(song.audio.seeks, 1);
  song.start(1400);
  assert.equal(song.audio.seeks, 1, 'the start does not seek again');
  assert.equal(song.audio.plays, 1);
  song.release();
  // Another song's length: prepared at the top, and it starts there.
  const other = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    entry: { at: 32.05, duration: 81.608 },
  });
  other.prepare();
  other.audio.metadata(120);
  other.start(1400);
  assert.equal(other.audio.currentTime, 0);
  other.release();
});

// SPEC 12.9 point 2: the light follows what is heard. The output's latency
// is read from the context's output timestamp (the filter's timing uses the
// same value) when the song starts and after every resume.

test('the output latency is read when the song starts: the value the filter is timed by, told once, and with the way the song is heard', async () => {
  const win = fakeWindow();
  const latencies = [];
  const ways = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
    onLatency: (ms) => latencies.push(ms),
    onWay: (way, detail) => ways.push([way, detail]),
  });
  assert.equal(song.latencyMs, 0, 'nothing heard yet: 0');
  song.start(1400);
  await settle();
  assert.deepEqual(latencies, [20]);
  assert.equal(song.latencyMs, 20);
  await win.advance(100);
  assert.deepEqual(ways, [['webaudio', { heardMs: 25, latencyMs: 20 }]]);
  await win.advance(2000);
  assert.deepEqual(latencies, [20], 'once');
  song.release();
});

test('no timestamp yet: the latency is read once there is one, and the way is told then; none within 1.5 s counts as 0', async () => {
  const win = fakeWindow({ latency: 0.03, stampAfterMs: 200 });
  const latencies = [];
  const ways = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
    onLatency: (ms) => latencies.push(ms),
    onWay: (way, detail) => ways.push([way, detail]),
  });
  song.start(1400);
  await settle();
  await win.advance(100);
  assert.deepEqual(latencies, [], 'not yet');
  assert.deepEqual(ways, [], 'heard, but told with the latency');
  await win.advance(150);
  assert.deepEqual(latencies, [30]);
  assert.deepEqual(ways, [['webaudio', { heardMs: 25, latencyMs: 30 }]]);
  song.release();
  // A context that never gives a timestamp.
  const never = fakeWindow({ stampAfterMs: Infinity });
  const none = [];
  const quiet = createSong({
    window: never.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    onLatency: (ms) => none.push(ms),
  });
  quiet.start(1400);
  await settle();
  await never.advance(1400);
  assert.deepEqual(none, []);
  await never.advance(200);
  assert.deepEqual(none, [0], 'missing counts as 0');
  assert.equal(quiet.latencyMs, 0);
  quiet.release();
});

test('the limits: a latency above 300 ms or below 0 counts as 0; 300 ms counts', async () => {
  for (const [latency, used] of [
    [0.45, 0],
    [-0.01, 0],
    [0.3, 300],
    [0.152, 152],
  ]) {
    const win = fakeWindow({ latency });
    const latencies = [];
    const song = createSong({
      window: win.window,
      src: 'song.mp3',
      gain: 0.6,
      mode: 'webaudio',
      onLatency: (ms) => latencies.push(ms),
    });
    song.start(1400);
    await settle();
    assert.deepEqual(latencies, [used], String(latency));
    assert.equal(song.latencyMs, used);
    song.release();
  }
});

test('the latency is read again after every resume, and the filter follows the new value', async () => {
  const win = fakeWindow();
  const latencies = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    filter: OPENS,
    onLatency: (ms) => latencies.push(ms),
  });
  song.start(1400);
  await settle();
  await win.advance(500);
  song.pause(300);
  await win.advance(400);
  // Wireless headphones came on meanwhile.
  const [context] = win.contexts;
  context.latency = 0.18;
  song.resume(300);
  await settle();
  assert.deepEqual(latencies, [20, 180]);
  assert.equal(song.latencyMs, 180);
  // The corner is timed by the same value: what the light shows at page
  // time T is heard at T, so the graph makes it 180 ms earlier.
  const filter = context.nodes.find((n) => n.kind === 'filter');
  filter.frequency.calls.length = 0;
  const t0 = context.currentTime;
  song.follow([
    { atMs: win.t, p: 0 },
    { atMs: win.t + 1000, p: 1 },
  ]);
  const ramp = filter.frequency.calls.filter(([kind]) => kind === 'exp')[0];
  assert.ok(Math.abs(ramp[2] - (t0 + 1 - 0.18)) < 1e-6, String(ramp[2]));
  // A resume with the same latency tells nothing new.
  song.pause(300);
  await win.advance(400);
  song.resume(300);
  await settle();
  assert.deepEqual(latencies, [20, 180]);
  song.release();
});

test('the plain element has no such number: 0, also after the guard hands the song over', async () => {
  const win = fakeWindow();
  const latencies = [];
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
    onLatency: (ms) => latencies.push(ms),
  });
  song.start(1400);
  await settle();
  assert.deepEqual(latencies, [0]);
  assert.equal(song.latencyMs, 0);
  song.release();
  const deaf = fakeWindow({ level: 0 });
  const heard = [];
  const ways = [];
  const handed = createSong({
    window: deaf.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'webaudio',
    onLatency: (ms) => heard.push(ms),
    onWay: (way, detail) => ways.push([way, detail]),
  });
  handed.start(1400);
  await settle();
  await deaf.advance(600);
  await settle();
  assert.deepEqual(ways, [['element', { why: 'silent' }]]);
  assert.deepEqual(heard, [20, 0]);
  assert.equal(handed.latencyMs, 0);
  handed.release();
});

// SPEC 13.2 point 13a: after a pause the light is in step from its first
// frame: the song's light starts again only when the song's clock really
// moves (play() gives 'playing' some time before the time advances).

test('watchClock: the light waits until the song clock really moves, then once', async () => {
  const win = fakeWindow();
  let clock = 41.234;
  const moved = [];
  const watch = watchClock({
    window: win.window,
    read: () => clock,
    onMoved: (at) => moved.push([win.t, at]),
  });
  await win.advance(200);
  assert.deepEqual(moved, [], 'nothing while the clock stands');
  clock = 41.25;
  await win.advance(30);
  assert.equal(moved.length, 1, 'once it moves');
  assert.equal(moved[0][1], 41.25, 'with the clock it read');
  assert.ok(moved[0][0] - 1200 <= 20, 'within a tick');
  clock = 42;
  await win.advance(200);
  assert.equal(moved.length, 1, 'only once');
  watch.look();
  assert.equal(moved.length, 1, 'a look after the move says nothing');
  watch.stop();
  // A look between two ticks (a time event) sees the move at once.
  clock = 7;
  const now = [];
  const quick = watchClock({
    window: win.window,
    read: () => clock,
    onMoved: (at) => now.push(at),
  });
  clock = 7.02;
  quick.look();
  assert.deepEqual(now, [7.02]);
});

test('watchClock: stopped, it says nothing; a clock that never moves gives way after its limit', async () => {
  const win = fakeWindow();
  const moved = [];
  const stopped = watchClock({
    window: win.window,
    read: () => 3,
    onMoved: () => moved.push('stopped'),
  });
  stopped.stop();
  await win.advance(3000);
  assert.deepEqual(moved, []);
  watchClock({
    window: win.window,
    read: () => 3,
    onMoved: (at) => moved.push(at),
    limitMs: 800,
  });
  await win.advance(700);
  assert.deepEqual(moved, []);
  await win.advance(200);
  assert.deepEqual(moved, [3]);
  // A clock that cannot be read counts as not moving.
  const broken = [];
  watchClock({
    window: win.window,
    read: () => Number.NaN,
    onMoved: (at) => broken.push(at),
    limitMs: 100,
  });
  await win.advance(150);
  assert.equal(broken.length, 1);
});

test('finish with a tail: its own last seconds fade out (equal power); every song is announced', async () => {
  const win = fakeWindow({ webAudio: false });
  const seen = [];
  const stop = watchSongs((made) => seen.push(made));
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
  });
  assert.equal(seen.at(-1), song, 'the new song is announced');
  song.audio.metadata(20);
  song.start(0);
  await settle();
  await win.advance(100);
  song.audio.currentTime = 10;
  song.finish(() => {}, 4000);
  assert.equal(song.finishing, true);
  await win.advance(5900); // 15.9 s: more than 4 s left
  assert.equal(song.tail, null);
  assert.ok(Math.abs(song.audio.volume - 0.6) < 1e-9, 'full level before');
  await win.advance(200); // 16.1 s: the tail began at 16.0 s
  const tail = song.tail;
  assert.ok(tail && Math.abs(tail.atS - 16) < 0.06, JSON.stringify(tail));
  assert.ok(Math.abs(tail.ms - 4000) <= 60);
  // Half way through the tail the level is cos(pi/4) of full, not half.
  await win.advance(18000 - 16100 - 50 + (tail.atS - 16) * 1000);
  const expected = 0.6 * Math.cos(Math.PI / 4);
  assert.ok(
    Math.abs(song.audio.volume - expected) < 0.02,
    `${song.audio.volume} vs ${expected}`,
  );
  assert.equal(song.over, false);
  song.release();
  assert.equal(song.over, true);
  stop();
  const told = seen.length;
  // A song made after the watcher stopped is not told to it.
  const other = createSong({
    window: win.window,
    src: 'b.mp3',
    gain: 0.6,
    mode: 'element',
  });
  assert.equal(seen.length, told);
  other.release();
});

test('a stop and a tail say themselves at once: stopping { atMs, ms, curve } while the stop fades, and the watchers are told (the music crosses from then)', async () => {
  const win = fakeWindow({ webAudio: false });
  const seen = [];
  const off = watchSongs((made, what) => seen.push([made, what]));
  const song = createSong({
    window: win.window,
    src: 'song.mp3',
    gain: 0.6,
    mode: 'element',
  });
  assert.deepEqual(seen.at(-1), [song, 'new']);
  song.audio.metadata(80);
  song.start(0);
  await settle();
  await win.advance(100);
  assert.equal(song.stopping, null);
  const at = win.t;
  song.stop(300);
  assert.deepEqual(song.stopping, { atMs: at, ms: 300, curve: 'linear' });
  assert.deepEqual(seen.at(-1), [song, 'stop'], 'told as the fade begins');
  await win.advance(400);
  assert.equal(song.over, true);
  assert.equal(song.stopping, null);

  const other = createSong({
    window: win.window,
    src: 'b.mp3',
    gain: 0.6,
    mode: 'element',
  });
  other.audio.metadata(20);
  other.start(0);
  await settle();
  await win.advance(100);
  other.audio.currentTime = 15;
  other.finish(() => {}, 4000);
  await win.advance(1100);
  assert.ok(other.tail, 'the tail began');
  assert.deepEqual(seen.at(-1), [other, 'tail'], 'told as the tail begins');
  other.release();
  off();
});
