// Jarvis's voice player (src/jarvis/voicePlayer.js; SPEC 24.5) with a stand-in
// window: a fake clock, a fake Web Audio context whose clock runs with it, a
// fake decoder (the "audio" is base64 of a small JSON: the clip's length, its
// silent lead and tail), and a fake analyser that reads a signal the test
// sets as a function of the audio clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bandEdges,
  bandsFrom,
  createVoicePlayer,
  decodeBase64,
  estimateWords,
  follow,
  levelFromRms,
  rmsOf,
  speechSpan,
  wordsOf,
  BAND_HIGH_HZ,
  BAND_LOW_HZ,
  VOICE_BANDS,
  VOICE_GAIN,
  VOICE_TIMES,
} from './voicePlayer.js';

const near = (a, b, eps = 0.01) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

/** A clip whose fake audio decodes to `duration` s with `lead` s of silence. */
function clip({
  duration = 2,
  lead = 0,
  tail = 0,
  text = '',
  words = null,
} = {}) {
  const audio = Buffer.from(JSON.stringify({ duration, lead, tail })).toString(
    'base64',
  );
  return { audio, mime: 'audio/mpeg', text, words };
}

const SAMPLE_RATE = 48000;

function fakeWindow({ locked = false, pending = false, webAudio = true } = {}) {
  const win = new EventTarget();
  let t = 0;
  let id = 0;
  let timers = [];
  const contexts = [];
  win.activated = false;
  // The signal the analyser hears: (audioTime) => { rms, spectrum(hz) dB }.
  win.signal = () => ({ rms: 0, spectrum: () => -200 });
  class Param {
    constructor(value = 1) {
      this.value = value;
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
      this.sampleRate = SAMPLE_RATE;
      this.destination = { kind: 'destination' };
      this.gains = [];
      this.sources = [];
      this.analysers = [];
      this.decodes = 0;
      contexts.push(this);
    }
    createGain() {
      const node = {
        gain: new Param(1),
        connect(to) {
          node.to = to;
        },
        disconnect() {
          node.to = null;
        },
      };
      this.gains.push(node);
      return node;
    }
    createAnalyser() {
      const context = this;
      const node = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        get frequencyBinCount() {
          return node.fftSize / 2;
        },
        connect(to) {
          node.to = to;
        },
        getFloatTimeDomainData(array) {
          const { rms } = win.signal(context.currentTime);
          // A square wave of that RMS.
          for (let i = 0; i < array.length; i += 1)
            array[i] = i % 2 ? rms : -rms;
        },
        getFloatFrequencyData(array) {
          const { spectrum } = win.signal(context.currentTime);
          const binHz = context.sampleRate / node.fftSize;
          for (let k = 0; k < array.length; k += 1)
            array[k] = spectrum(k * binHz);
        },
      };
      this.analysers.push(node);
      return node;
    }
    createBufferSource() {
      const context = this;
      const node = {
        buffer: null,
        onended: null,
        startedAt: null,
        stoppedAt: null,
        connect(to) {
          node.to = to;
        },
        disconnect() {
          node.to = null;
        },
        start(at = 0) {
          node.startedAt = at;
        },
        stop(at = context.currentTime) {
          node.stoppedAt ??= at;
        },
      };
      this.sources.push(node);
      return node;
    }
    decodeAudioData(data) {
      this.decodes += 1;
      const text = Buffer.from(data).toString();
      let shape;
      try {
        shape = JSON.parse(text);
      } catch {
        return Promise.reject(new Error('EncodingError'));
      }
      const length = Math.round(shape.duration * SAMPLE_RATE);
      return Promise.resolve({
        duration: shape.duration,
        sampleRate: SAMPLE_RATE,
        length,
        numberOfChannels: 1,
        getChannelData: () => {
          const samples = new Float32Array(length);
          const from = Math.round(shape.lead * SAMPLE_RATE);
          const to = length - Math.round((shape.tail ?? 0) * SAMPLE_RATE);
          for (let i = from; i < to; i += 1) samples[i] = i % 2 ? 0.2 : -0.2;
          return samples;
        },
      });
    }
    resume() {
      if (this.state !== 'running' && locked && !win.activated)
        return pending
          ? new Promise(() => {})
          : Promise.reject(new Error('NotAllowedError'));
      this.state = 'running';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }
  const told = [];
  const doc = new EventTarget();
  doc.createElement = (name) => {
    told.push(['createElement', name]);
    return {};
  };
  const dispatch = (where) => (event) => {
    told.push([where, event.type]);
    return true;
  };
  win.dispatchEvent = dispatch('window');
  doc.dispatchEvent = dispatch('document');
  Object.assign(win, {
    document: doc,
    AudioContext: webAudio ? FakeContext : undefined,
    performance: { now: () => t },
    atob: globalThis.atob,
    setTimeout: (fn, ms) => {
      timers.push({ id: ++id, at: t + Math.max(0, ms), fn, every: 0 });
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
  win.contexts = contexts;
  win.told = told;
  win.now = () => t;
  /** Sources that pass their buffer's end or their stop time end then. */
  const endSources = () => {
    for (const context of contexts)
      for (const source of context.sources) {
        if (source.startedAt === null || source.ended) continue;
        const endAt = Math.min(
          source.stoppedAt ?? Infinity,
          source.startedAt + (source.buffer?.duration ?? 0),
        );
        if (context.currentTime >= endAt) {
          source.ended = true;
          source.onended?.();
        }
      }
  };
  // Lets the player's own awaits (decode, resume) run before time moves.
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  };
  win.advance = async (ms) => {
    await settle();
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      const step = next.at - t;
      t = next.at;
      for (const context of contexts)
        if (context.state === 'running') context.currentTime += step / 1000;
      endSources();
      if (next.every) next.at += next.every;
      else timers = timers.filter((timer) => timer !== next);
      next.fn();
      await settle();
    }
    for (const context of contexts)
      if (context.state === 'running') context.currentTime += (end - t) / 1000;
    t = end;
    endSources();
    await settle();
  };
  win.settle = settle;
  return win;
}

/** The hooks, recording each call with the fake clock's time. */
function recorder(win) {
  const log = { levels: [], words: [], ends: 0 };
  return {
    log,
    hooks: {
      onLevel: (level, bands) =>
        log.levels.push({ at: win.now(), level, bands: Array.from(bands) }),
      onWord: (index) => log.words.push({ at: win.now(), index }),
      onEnd: () => {
        log.ends += 1;
      },
    },
  };
}

test('the loudness: RMS in dBFS mapped -48..-8 dB to 0..1, so speech moves between about 0.25 and 0.9', () => {
  assert.equal(levelFromRms(0), 0);
  near(levelFromRms(10 ** (-48 / 20)), 0, 1e-9);
  near(levelFromRms(10 ** (-8 / 20)), 1, 1e-9);
  // A quiet consonant (-38 dBFS) and a loud vowel (-12 dBFS).
  near(levelFromRms(10 ** (-38 / 20)), 0.25, 1e-9);
  near(levelFromRms(10 ** (-12 / 20)), 0.9, 1e-9);
  assert.equal(levelFromRms(1), 1, 'full scale is held at 1');
  near(rmsOf(Float32Array.from([0.5, -0.5, 0.5, -0.5])), 0.5, 1e-9);
});

test('the meter: fast attack, about 120 ms release', () => {
  // Up: within two ticks (32 ms) nearly all the way.
  let value = 0;
  value = follow(value, 1, 16);
  value = follow(value, 1, 16);
  assert.ok(value > 0.9, `${value}`);
  // Down: a 1/e fall in 120 ms, whatever the tick.
  let down = 1;
  for (let i = 0; i < 12; i += 1) down = follow(down, 0, 10);
  near(down, Math.exp(-1), 1e-9);
  near(follow(1, 0, 120), Math.exp(-1), 1e-9);
});

test('the bands: 12, log-spaced from 80 Hz to 6 kHz, a tone lights its own band', () => {
  const edges = bandEdges();
  assert.equal(edges.length, VOICE_BANDS + 1);
  near(edges[0], BAND_LOW_HZ, 1e-9);
  near(edges[VOICE_BANDS], BAND_HIGH_HZ, 1e-6);
  const ratio = edges[1] / edges[0];
  for (let i = 1; i < VOICE_BANDS; i += 1)
    near(edges[i + 1] / edges[i], ratio, 1e-9);
  // A 1.5 kHz tone at -40 dB in the analyser (bin 64 exactly), nothing else.
  const fft = 2048;
  const data = new Float32Array(fft / 2).fill(-200);
  const binHz = SAMPLE_RATE / fft;
  data[Math.round(1500 / binHz)] = -40;
  const out = bandsFrom(data, SAMPLE_RATE, fft);
  const lit = edges.findIndex((edge, i) => edge <= 1500 && edges[i + 1] > 1500);
  for (let i = 0; i < VOICE_BANDS; i += 1) {
    assert.ok(out[i] >= 0 && out[i] <= 1);
    if (i === lit) assert.ok(out[i] > 0.5, `band ${i}: ${out[i]}`);
    else assert.equal(out[i], 0, `band ${i} is dark`);
  }
  // The lowest band is narrower than two bins: it still reads one.
  data.fill(-200);
  data[Math.round(95 / binHz)] = -50;
  assert.ok(bandsFrom(data, SAMPLE_RATE, fft)[0] > 0);
});

test('words: given timings in seconds are kept, timings in ms are read as ms, none are estimated from the speech and the words lengths', () => {
  const buffer = { duration: 3 };
  assert.deepEqual(
    wordsOf(
      {
        words: [
          { w: 'b', s: 1, e: 1.5 },
          { w: 'a', s: 0.2, e: 0.6 },
        ],
      },
      buffer,
    ),
    [
      { w: 'a', s: 0.2, e: 0.6 },
      { w: 'b', s: 1, e: 1.5 },
    ],
  );
  assert.deepEqual(
    wordsOf(
      {
        words: [
          { w: 'a', s: 200, e: 600 },
          { w: 'b', s: 1000, e: 2500 },
        ],
      },
      buffer,
    ),
    [
      { w: 'a', s: 0.2, e: 0.6 },
      { w: 'b', s: 1, e: 2.5 },
    ],
  );
  const words = estimateWords("Hi, I'm Jarvis.", { start: 0.5, end: 2.5 });
  assert.deepEqual(
    words.map((word) => word.w),
    ['Hi,', "I'm", 'Jarvis.'],
  );
  near(words[0].s, 0.5, 1e-9);
  near(words[2].e, 2.5, 1e-9, 'the last word ends with the speech');
  // Letters: 2, 2, 6 (+1 gap after each but the last, +3 after the comma).
  const unitS = 2 / (2 + 1 + 3 + 2 + 1 + 6);
  near(words[1].s, 0.5 + (2 + 1 + 3) * unitS, 1e-9);
  near(words[2].s, 0.5 + (2 + 1 + 3 + 2 + 1) * unitS, 1e-9);
  assert.deepEqual(estimateWords('', { start: 0, end: 1 }), []);
  // The speech of a decoded clip: from its first to its last sound.
  const samples = new Float32Array(48000);
  for (let i = 4800; i < 43200; i += 1) samples[i] = 0.1;
  const span = speechSpan({
    duration: 1,
    sampleRate: 48000,
    getChannelData: () => samples,
  });
  near(span.start, 0.1, 0.011);
  near(span.end, 0.9, 0.011);
});

test('base64 to bytes, a data: URL too; nothing when there is nothing', () => {
  const bytes = new Uint8Array(
    decodeBase64(Buffer.from('RIFF').toString('base64')),
  );
  assert.deepEqual(Array.from(bytes), [82, 73, 70, 70]);
  const url = `data:audio/wav;base64,${Buffer.from('ab').toString('base64')}`;
  assert.equal(new Uint8Array(decodeBase64(url)).length, 2);
  assert.equal(decodeBase64(''), null);
  assert.equal(decodeBase64(null), null);
  assert.equal(decodeBase64('%%%'), null);
});

test('a clip plays through Web Audio: buffer source, analyser, the fixed gain, the speakers; levels about 60 times a second, words at their starts, onEnd once', async () => {
  const win = fakeWindow();
  const player = createVoicePlayer({ window: win });
  // -20 dBFS speech from 0.3 s to 1.7 s of the audio clock, a peak at 500 Hz.
  win.signal = (time) =>
    time >= 0.3 && time < 1.7
      ? { rms: 0.1, spectrum: (hz) => (Math.abs(hz - 500) < 30 ? -45 : -95) }
      : { rms: 0, spectrum: () => -200 };
  const words = [
    { w: 'Hi,', s: 0.3, e: 0.6 },
    { w: 'there.', s: 0.9, e: 1.6 },
  ];
  const { log, hooks } = recorder(win);
  const played = player.play(
    clip({ duration: 2, text: 'Hi, there.', words }),
    hooks,
  );
  await win.settle();
  const [context] = win.contexts;
  assert.equal(context.sources.length, 1, 'one buffer source');
  const [source] = context.sources;
  const [analyser] = context.analysers;
  const out = context.gains[0];
  const fade = context.gains[1];
  assert.equal(source.to, fade, 'source into its own fade');
  assert.equal(fade.to, analyser, 'the fade into the analyser');
  assert.equal(analyser.to, out, 'the analyser into the fixed gain');
  assert.equal(out.to, context.destination, 'and the speakers');
  assert.equal(out.gain.value, VOICE_GAIN);
  assert.equal(analyser.smoothingTimeConstant, 0, 'its own attack and release');
  assert.equal(player.speaking(), true);
  await win.advance(1000);
  const perSecond = log.levels.length;
  assert.ok(perSecond >= 55 && perSecond <= 65, `${perSecond} levels in 1 s`);
  // In the speech the level reads -20 dBFS: (−20 + 48) / 40 = 0.7.
  const mid = log.levels.find((entry) => entry.at >= 600);
  near(mid.level, 0.7, 0.01);
  assert.equal(mid.bands.length, VOICE_BANDS);
  const edges = bandEdges();
  const bandOf500 = edges.findIndex(
    (edge, i) => edge <= 500 && edges[i + 1] > 500,
  );
  const loudest = mid.bands.indexOf(Math.max(...mid.bands));
  assert.equal(loudest, bandOf500, 'the band of 500 Hz is the loudest');
  for (const value of mid.bands) assert.ok(value >= 0 && value <= 1);
  // Before the speech: 0. The words at their own starts (one tick late at most).
  assert.equal(log.levels[0].level, 0);
  assert.equal(log.words.length, 2);
  assert.equal(log.words[0].index, 0);
  assert.ok(
    log.words[0].at >= 300 && log.words[0].at < 300 + 17,
    `${log.words[0].at}`,
  );
  assert.ok(log.words[1].at >= 900 && log.words[1].at < 900 + 17);
  // The release after the speech ends at 1.7 s: about 1/e at 1.82 s.
  await win.advance(820);
  const after = log.levels
    .filter((entry) => entry.at > 1700 && entry.at <= 1820)
    .at(-1);
  near(after.level, 0.7 * Math.exp(-(after.at - 1700) / 120), 0.03);
  await win.advance(500);
  const result = await played;
  assert.deepEqual(result, { played: true, reason: 'ended', durationMs: 2000 });
  assert.equal(log.ends, 1);
  assert.equal(log.levels.at(-1).level, 0, 'a last 0 when it is over');
  assert.equal(player.speaking(), false);
  assert.equal(player.state().last.reason, 'ended');
  assert.deepEqual(JSON.parse(JSON.stringify(player.state())), player.state());
  assert.deepEqual(win.told, [], 'no element, no event: the music only dips');
  player.dispose();
});

test('words: null words are estimated from the clip speech and the words lengths', async () => {
  const win = fakeWindow();
  const player = createVoicePlayer({ window: win });
  const { log, hooks } = recorder(win);
  const text = "Hi, I'm Jarvis, your personal assistant.";
  const played = player.play(
    clip({ duration: 4, lead: 0.4, tail: 0.6, text }),
    hooks,
  );
  await win.advance(4200);
  await played;
  const estimate = estimateWords(text, { start: 0.4, end: 3.4 });
  assert.equal(log.words.length, 6);
  log.words.forEach((entry, i) => {
    assert.equal(entry.index, i);
    const due = estimate[i].s * 1000;
    assert.ok(
      entry.at >= due - 0.001 && entry.at < due + 17,
      `${i}: ${entry.at} vs ${due}`,
    );
  });
  near(log.words[0].at, 400, 17);
  player.dispose();
});

test('one clip at a time: a new play fades the old one out over 150 ms; stop fades as asked', async () => {
  const win = fakeWindow();
  const player = createVoicePlayer({ window: win });
  const first = recorder(win);
  const second = recorder(win);
  const a = player.play(clip({ duration: 5, text: 'one' }), first.hooks);
  await win.advance(500);
  const [context] = win.contexts;
  const [sourceA] = context.sources;
  const fadeA = context.gains[1];
  const b = player.play(clip({ duration: 3, text: 'two' }), second.hooks);
  const levelsOfA = first.log.levels.length;
  // The old fade: held where it is, a straight line to 0 over 0.15 s.
  const ramp = fadeA.gain.calls.at(-1);
  assert.equal(fadeA.gain.calls.at(-2)[0], 'hold');
  assert.deepEqual(ramp.slice(0, 2), ['linear', 0]);
  near(ramp[2] - context.currentTime, 0.15, 1e-9);
  near(sourceA.stoppedAt - context.currentTime, 0.16, 1e-9);
  await win.advance(200);
  assert.deepEqual(await a, {
    played: true,
    reason: 'replaced',
    durationMs: 5000,
  });
  assert.equal(first.log.ends, 1);
  assert.equal(
    first.log.levels.length,
    levelsOfA,
    'the old clip is no longer told levels',
  );
  assert.equal(context.sources.length, 2);
  assert.equal(player.state().text, 'two');
  assert.ok(second.log.levels.length > 5);
  // stop(400): the same fade over 0.4 s, then quiet.
  const stopped = player.stop(400);
  const fadeB = context.gains[2];
  near(fadeB.gain.calls.at(-1)[2] - context.currentTime, 0.4, 1e-9);
  assert.equal(player.speaking(), false, 'fading out is not speaking');
  await win.advance(450);
  await stopped;
  assert.deepEqual(await b, {
    played: true,
    reason: 'stopped',
    durationMs: 3000,
  });
  assert.equal(second.log.ends, 1);
  // A play replaced while it is still decoding never sounds.
  const c = player.play(clip({ duration: 1 }), {});
  const d = player.play(clip({ duration: 1 }), {});
  assert.deepEqual(await c, {
    played: false,
    reason: 'replaced',
    durationMs: 0,
  });
  await win.advance(1100);
  assert.equal((await d).reason, 'ended');
  assert.equal(context.sources.length, 3, 'the replaced clip made no source');
  player.dispose();
});

test('a refused context: canSound answers false (a rejected or a pending resume), play answers locked and sounds nothing', async () => {
  for (const pending of [false, true]) {
    const win = fakeWindow({ locked: true, pending });
    const player = createVoicePlayer({ window: win });
    const asked = player.canSound();
    await win.advance(VOICE_TIMES.resumeWaitMs + 10);
    assert.equal(await asked, false, `pending ${pending}`);
    const { log, hooks } = recorder(win);
    const played = player.play(clip({ duration: 2 }), hooks);
    await win.advance(VOICE_TIMES.resumeWaitMs + 10);
    assert.deepEqual(await played, {
      played: false,
      reason: 'locked',
      durationMs: 2000,
    });
    assert.equal(log.ends, 1);
    assert.equal(log.levels.length, 0);
    assert.equal(win.contexts[0].sources.length, 0, 'nothing was started');
    // After a press the same player sounds.
    win.activated = true;
    assert.equal(await player.canSound(), true);
    player.dispose();
  }
});

test('nothing to play: no Web Audio, no audio, audio that does not decode; all answer once', async () => {
  const none = fakeWindow({ webAudio: false });
  const player = createVoicePlayer({ window: none });
  assert.equal(await player.canSound(), false);
  const ends = [];
  assert.deepEqual(await player.play(clip(), { onEnd: () => ends.push(1) }), {
    played: false,
    reason: 'unsupported',
    durationMs: 0,
  });
  const win = fakeWindow();
  const other = createVoicePlayer({ window: win });
  assert.equal(
    (await other.play({ audio: '', text: 'x', words: null })).reason,
    'empty',
  );
  const bad = {
    audio: Buffer.from('not json').toString('base64'),
    text: 'x',
    words: null,
  };
  assert.equal(
    (await other.play(bad, { onEnd: () => ends.push(2) })).reason,
    'decode',
  );
  assert.deepEqual(ends, [1, 2]);
  // A throwing hook is the hook's business.
  const played = other.play(clip({ duration: 0.5 }), {
    onLevel: () => {
      throw new Error('hook');
    },
    onEnd: () => {
      throw new Error('hook');
    },
  });
  await win.advance(700);
  assert.equal((await played).reason, 'ended');
  other.dispose();
  assert.equal((await other.play(clip())).reason, 'disposed');
  assert.deepEqual(win.told, []);
});
