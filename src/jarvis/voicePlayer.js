/**
 * Jarvis's voice player (SPEC 24.3 point 4, 24.5): plays one spoken clip
 * through Web Audio and tells its loudness, its 12 bands and its words.
 * - Web Audio only: base64 to an ArrayBuffer, decodeAudioData, a buffer
 *   source, its own fade gain, one analyser, one fixed output gain, the
 *   speakers. Never an audio element and never the events `gev:app-sound` or
 *   `mixantir:app-sound`: the app's music gives way (fades out and pauses)
 *   to every sounding element and to those events (src/audio/ambience.js),
 *   and under Jarvis it must only dip (its setDuck, asked by the caller).
 * - canSound() makes the context once and asks it to run; it answers false
 *   while the browser refuses (no press yet: the installed Mac app until its
 *   shell is rebuilt). A refused resume() may stay pending for ever (the
 *   Web Audio rule), so the answer waits at most `resumeWaitMs`.
 * - play(clip, hooks): onStart() once, as the clip starts to sound (never
 *   for a clip that cannot sound); onLevel(level, bands) about 60 times a second while
 *   the clip sounds (the RMS of the analyser's last 2048 samples in dBFS,
 *   mapped -48..-8 dB to 0..1, with a 10 ms attack and a 120 ms release:
 *   normal speech moves between about 0.25 and 0.9; bands: 12 bands
 *   log-spaced from 80 Hz to 6 kHz, each 0..1, the same attack and release),
 *   and once more with 0 when it is over; onWord(index) at each word's start
 *   as heard (clip.words, `s` and `e` in seconds, or estimated from the
 *   clip's speech and the words' lengths when words is null); onEnd()
 *   once, in every outcome, just before the promise answers
 *   `{ played, reason, durationMs }` (reason: 'ended', 'stopped',
 *   'replaced', 'locked', 'decode', 'empty', 'unsupported', 'disposed';
 *   durationMs: the clip's length, 0 when it could not be decoded).
 * - One clip at a time: a new play fades the old one out over 150 ms (its
 *   promise answers 'replaced'). stop(fadeMs = 150) fades the clip out.
 * - VOICE_GAIN (0.9, -0.9 dB): see its comment.
 * Never throws; the hooks' own errors are theirs.
 */

/**
 * The fixed output gain. Both voices (ElevenLabs mp3, OpenAI speech) come
 * mastered with peaks near -1 dBFS and a loudness of about -16 to -20 LUFS
 * (typical figures, not measured here: no clip may be fetched). 0.9 keeps the
 * voice's peaks at about -2 dBFS, so the voice plus the music under it
 * (MUSIC_GAIN 0.705 x bed 0.25 x duck 0.5 = 0.088, -21 dB: its peaks at
 * about -22 dBFS) stays under full scale without a limiter, while the voice
 * sits about 15 LU over the dipped bed (the music is -12.9 LUFS at full
 * scale: -34 LUFS dipped) and about 10 LU over the bed alone.
 */
export const VOICE_GAIN = 0.9;
export const VOICE_TIMES = Object.freeze({
  tickMs: 16,
  replaceFadeMs: 150,
  stopFadeMs: 150,
  // A clip starts with a fade this short, so its first sample never clicks.
  startFadeMs: 8,
  attackMs: 10,
  releaseMs: 120,
  resumeWaitMs: 300,
});
export const VOICE_BANDS = 12;
export const BAND_LOW_HZ = 80;
export const BAND_HIGH_HZ = 6000;
/** The loudness's mapping: RMS in dBFS from floor (0) to ceiling (1). */
export const LEVEL_DB = Object.freeze({ floor: -48, ceiling: -8 });
/**
 * The bands' mapping: the analyser's dB from floor to ceiling, after a tilt
 * of `tiltPerOctave` dB for every octave over 80 Hz (speech has less energy
 * up high; without it the top bands would hardly move).
 */
export const BAND_DB = Object.freeze({
  floor: -90,
  ceiling: -35,
  tiltPerOctave: 3,
});
const FFT_SIZE = 2048;
// Speech starts where a 10 ms window first passes this RMS (-45 dBFS).
const SPEECH_RMS = 10 ** (-45 / 20);
const SPEECH_WINDOW_S = 0.01;

const unit = (value) => Math.min(1, Math.max(0, value));

/** The 13 edges (Hz) of `count` bands log-spaced from `low` to `high`. */
export function bandEdges(
  count = VOICE_BANDS,
  low = BAND_LOW_HZ,
  high = BAND_HIGH_HZ,
) {
  const edges = new Float64Array(count + 1);
  for (let i = 0; i <= count; i += 1)
    edges[i] = low * (high / low) ** (i / count);
  return edges;
}

/** The RMS of a block of samples. */
export function rmsOf(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** An RMS (0..1 full scale) as the orb's loudness, 0..1. */
export function levelFromRms(rms) {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return unit((db - LEVEL_DB.floor) / (LEVEL_DB.ceiling - LEVEL_DB.floor));
}

/**
 * The 12 bands (0..1) from the analyser's frequency data (dB per bin) into
 * `out`: the mean power of the bins in each band (the nearest bin for a band
 * narrower than one), tilted, mapped.
 */
export function bandsFrom(
  frequencyDb,
  sampleRate,
  fftSize,
  out = new Float32Array(VOICE_BANDS),
) {
  const edges = bandEdges(out.length);
  const binHz = sampleRate / fftSize;
  const bins = frequencyDb?.length ?? 0;
  for (let band = 0; band < out.length; band += 1) {
    const low = edges[band];
    const high = edges[band + 1];
    let first = Math.ceil(low / binHz);
    let last = Math.ceil(high / binHz) - 1;
    if (last < first) first = last = Math.round(Math.sqrt(low * high) / binHz);
    let power = 0;
    let count = 0;
    for (let k = Math.max(0, first); k <= Math.min(bins - 1, last); k += 1) {
      const db = frequencyDb[k];
      if (!Number.isFinite(db)) continue;
      power += 10 ** (db / 10);
      count += 1;
    }
    if (!count || !(power > 0)) {
      out[band] = 0;
      continue;
    }
    const octaves = Math.log2(Math.sqrt(low * high) / BAND_LOW_HZ);
    const db = 10 * Math.log10(power / count) + BAND_DB.tiltPerOctave * octaves;
    out[band] = unit((db - BAND_DB.floor) / (BAND_DB.ceiling - BAND_DB.floor));
  }
  return out;
}

/** One step of a meter: fast up, slow down (time constants in ms). */
export function follow(value, target, dtMs, times = VOICE_TIMES) {
  const tau = target > value ? times.attackMs : times.releaseMs;
  const a = 1 - Math.exp(-Math.max(0, dtMs) / Math.max(1, tau));
  return value + (target - value) * a;
}

/**
 * Where the speech of a decoded clip is (seconds): from the first to the
 * last 10 ms window over -45 dBFS; the whole clip when none is.
 */
export function speechSpan(buffer) {
  const duration = Number.isFinite(buffer?.duration) ? buffer.duration : 0;
  const whole = { start: 0, end: duration };
  let data;
  try {
    data = buffer.getChannelData(0);
  } catch {
    return whole;
  }
  const rate = buffer.sampleRate || data.length / Math.max(duration, 1e-9);
  const size = Math.max(1, Math.round(rate * SPEECH_WINDOW_S));
  let start = -1;
  let end = -1;
  for (let at = 0; at < data.length; at += size) {
    let sum = 0;
    const stop = Math.min(data.length, at + size);
    for (let i = at; i < stop; i += 1) sum += data[i] * data[i];
    if (Math.sqrt(sum / (stop - at)) < SPEECH_RMS) continue;
    if (start < 0) start = at;
    end = stop;
  }
  if (start < 0) return whole;
  return { start: start / rate, end: end / rate };
}

/**
 * Words with no timings: each word's share of the speech is its letters
 * plus a gap, and a pause after a comma (3) or a full stop (5).
 */
export function estimateWords(text, span) {
  const words = String(text ?? '')
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [];
  const sizes = words.map((word) => {
    const letters = (word.match(/[\p{L}\p{N}]/gu) ?? []).length || 1;
    const pause = /[.!?]["')\]]*$/u.test(word)
      ? 5
      : /[,;:]["')\]]*$/u.test(word)
        ? 3
        : 0;
    return { letters, pause };
  });
  const total = sizes.reduce(
    (sum, size, i) =>
      sum + size.letters + (i < sizes.length - 1 ? 1 + size.pause : 0),
    0,
  );
  const start = Number.isFinite(span?.start) ? span.start : 0;
  const end = Number.isFinite(span?.end) ? span.end : start;
  const unitS = Math.max(0, end - start) / Math.max(1, total);
  const out = [];
  let at = start;
  for (let i = 0; i < words.length; i += 1) {
    const s = at;
    const e = s + sizes[i].letters * unitS;
    out.push({ w: words[i], s, e });
    at = e + (1 + sizes[i].pause) * unitS;
  }
  return out;
}

/**
 * The clip's words in seconds, by their start. Timings that only fit
 * milliseconds (the last end past the clip by more than a second, and
 * within its length in ms) are read as milliseconds.
 */
export function wordsOf(clip, buffer) {
  const duration = Number.isFinite(buffer?.duration) ? buffer.duration : 0;
  const given = Array.isArray(clip?.words)
    ? clip.words.filter(
        (word) =>
          word && Number.isFinite(word.s) && Number.isFinite(word.e ?? word.s),
      )
    : [];
  if (given.length) {
    const latest = Math.max(...given.map((word) => word.e ?? word.s));
    const scale =
      duration > 0 && latest > duration + 1 && latest <= duration * 1000 + 1000
        ? 1 / 1000
        : 1;
    return given
      .map((word) => ({
        w: String(word.w ?? ''),
        s: word.s * scale,
        e: (word.e ?? word.s) * scale,
      }))
      .sort((a, b) => a.s - b.s);
  }
  return estimateWords(clip?.text, speechSpan(buffer));
}

/** base64 (or a data: URL) to an ArrayBuffer; null when there is none. */
export function decodeBase64(text, atob = globalThis.atob) {
  if (typeof text !== 'string' || !text || typeof atob !== 'function')
    return null;
  try {
    const comma = text.startsWith('data:') ? text.indexOf(',') : -1;
    const binary = atob(text.slice(comma + 1).replace(/\s+/g, ''));
    if (!binary.length) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

const safe = (fn) =>
  typeof fn === 'function'
    ? (...args) => {
        try {
          fn(...args);
        } catch {
          // The hook's business.
        }
      }
    : () => {};

function hold(param, at) {
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(at);
      return;
    }
  } catch {
    // The plain way below.
  }
  const value = param.value;
  param.cancelScheduledValues(at);
  param.setValueAtTime(value, at);
}

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {number} [options.gain] VOICE_GAIN
 * @param {object} [options.times] VOICE_TIMES
 */
export function createVoicePlayer({
  window,
  gain = VOICE_GAIN,
  times = VOICE_TIMES,
} = {}) {
  const win = window ?? globalThis;
  const Context = win?.AudioContext ?? win?.webkitAudioContext ?? null;
  const now = () => win?.performance?.now?.() ?? Date.now();
  const atob = win?.atob ?? globalThis.atob;
  let context = null;
  let out = null;
  let analyser = null;
  let timeData = null;
  let freqData = null;
  let current = null;
  let ticker = null;
  let lastTick = null;
  let level = 0;
  const bands = new Float32Array(VOICE_BANDS);
  const targets = new Float32Array(VOICE_BANDS);
  let plays = 0;
  let last = null;
  let disposed = false;

  /** The context and the fixed part of the graph, once. */
  function ensure() {
    if (context || !Context || disposed) return context;
    try {
      context = new Context();
      out = context.createGain();
      out.gain.value = gain;
      analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0;
      analyser.connect(out);
      out.connect(context.destination);
      timeData = new Float32Array(analyser.fftSize);
      freqData = new Float32Array(analyser.frequencyBinCount ?? FFT_SIZE / 2);
    } catch {
      context = null;
      out = null;
      analyser = null;
    }
    return context;
  }

  const wait = (ms) =>
    new Promise((resolve) => {
      try {
        win.setTimeout(resolve, ms);
      } catch {
        resolve();
      }
    });

  async function canSound() {
    const ctx = ensure();
    if (!ctx) return false;
    if (ctx.state === 'running') return true;
    try {
      const resumed = Promise.resolve(ctx.resume?.()).catch(() => {});
      await Promise.race([resumed, wait(times.resumeWaitMs)]);
    } catch {
      // Refused.
    }
    return ctx.state === 'running';
  }

  function decode(data) {
    return new Promise((resolve, reject) => {
      let answer;
      try {
        answer = context.decodeAudioData(data, resolve, reject);
      } catch (error) {
        reject(error);
        return;
      }
      answer?.then?.(resolve, reject);
    });
  }

  const latency = () => {
    const value = context?.outputLatency;
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  /** Seconds of the clip heard so far. */
  const heardOf = (job) =>
    context && job.startedAt !== null
      ? context.currentTime - job.startedAt - latency()
      : 0;

  function startTicker() {
    if (ticker !== null) return;
    lastTick = null;
    ticker = win.setInterval(tick, times.tickMs);
  }
  function stopTicker() {
    if (ticker === null) return;
    win.clearInterval(ticker);
    ticker = null;
  }

  function tick() {
    const job = current;
    if (!job?.source || !analyser) return;
    const t = now();
    const dt = lastTick === null ? times.tickMs : t - lastTick;
    lastTick = t;
    let target = 0;
    try {
      analyser.getFloatTimeDomainData(timeData);
      target = levelFromRms(rmsOf(timeData));
      analyser.getFloatFrequencyData(freqData);
      bandsFrom(freqData, context.sampleRate, analyser.fftSize, targets);
    } catch {
      targets.fill(0);
    }
    level = follow(level, target, dt, times);
    for (let i = 0; i < bands.length; i += 1)
      bands[i] = follow(bands[i], targets[i], dt, times);
    if (!job.ending) job.hooks.onLevel(level, Float32Array.from(bands));
    announceWords(job, heardOf(job));
    if (!job.ending && heardOf(job) >= job.durationS + 0.05)
      finish(job, true, 'ended');
  }

  function announceWords(job, heard) {
    if (job.ending) return;
    while (
      job.word + 1 < job.words.length &&
      job.words[job.word + 1].s <= heard
    ) {
      job.word += 1;
      job.hooks.onWord(job.word);
    }
  }

  /** The clip is over: told once, its graph let go. */
  function finish(job, played, reason) {
    if (job.done) return;
    job.done = true;
    win.clearTimeout?.(job.endTimer);
    if (job.source) {
      job.source.onended = null;
      try {
        job.source.stop();
      } catch {
        // Over already.
      }
      try {
        job.source.disconnect();
        job.fade?.disconnect();
      } catch {
        // Gone.
      }
    }
    // A clip that played to its end shows all its words.
    if (reason === 'ended' && job.words)
      while (job.word + 1 < job.words.length) {
        job.word += 1;
        job.hooks.onWord(job.word);
      }
    if (current === job) {
      current = null;
      stopTicker();
      level = 0;
      bands.fill(0);
      if (played) job.hooks.onLevel(0, new Float32Array(VOICE_BANDS));
    }
    const result = { played, reason, durationMs: job.durationMs };
    last = { ...result, text: String(job.clip?.text ?? '') };
    job.hooks.onEnd();
    job.resolve(result);
  }

  /** Fade a clip out over `fadeMs` and let it go then. */
  function end(job, reason, fadeMs) {
    if (job.done || job.ending) return;
    if (!job.source) {
      finish(job, false, reason);
      return;
    }
    job.ending = reason;
    const ms = Math.max(0, Number.isFinite(fadeMs) ? fadeMs : times.stopFadeMs);
    const at = context.currentTime;
    try {
      const param = job.fade.gain;
      hold(param, at);
      param.linearRampToValueAtTime(0, at + Math.max(0.005, ms / 1000));
      job.source.stop(at + Math.max(0.005, ms / 1000) + 0.01);
    } catch {
      // Stopped below.
    }
    job.endTimer = win.setTimeout(() => finish(job, true, reason), ms + 20);
  }

  async function begin(job) {
    if (disposed) return finish(job, false, 'disposed');
    if (!ensure()) return finish(job, false, 'unsupported');
    const data = decodeBase64(job.clip?.audio, atob);
    if (!data) return finish(job, false, 'empty');
    let buffer;
    try {
      buffer = await decode(data);
    } catch {
      buffer = null;
    }
    if (job.done) return undefined;
    if (!buffer || !(buffer.duration > 0)) return finish(job, false, 'decode');
    job.durationS = buffer.duration;
    job.durationMs = Math.round(buffer.duration * 1000);
    job.words = wordsOf(job.clip, buffer);
    if (!(await canSound())) {
      if (!job.done) finish(job, false, 'locked');
      return undefined;
    }
    if (job.done || disposed) return undefined;
    try {
      const fade = context.createGain();
      fade.gain.value = 0;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(fade);
      fade.connect(analyser);
      const at = context.currentTime;
      fade.gain.setValueAtTime(0, at);
      fade.gain.linearRampToValueAtTime(1, at + times.startFadeMs / 1000);
      source.onended = () => {
        if (!job.done) finish(job, true, job.ending || 'ended');
      };
      source.start(at);
      job.source = source;
      job.fade = fade;
      job.startedAt = at;
    } catch {
      return finish(job, false, 'decode');
    }
    startTicker();
    job.hooks.onStart();
    return undefined;
  }

  return {
    canSound,
    /**
     * Play `clip` ({ audio (base64), mime, text, words }); the clip playing
     * now fades out over 150 ms first.
     */
    play(clip, hooks = {}) {
      const job = {
        clip,
        hooks: {
          onStart: safe(hooks?.onStart),
          onLevel: safe(hooks?.onLevel),
          onWord: safe(hooks?.onWord),
          onEnd: safe(hooks?.onEnd),
        },
        done: false,
        ending: null,
        source: null,
        fade: null,
        startedAt: null,
        durationS: 0,
        durationMs: 0,
        words: [],
        word: -1,
        endTimer: null,
        resolve: null,
      };
      plays += 1;
      const settled = new Promise((resolve) => {
        job.resolve = resolve;
      });
      job.settled = settled;
      const old = current;
      current = job;
      if (old) end(old, 'replaced', times.replaceFadeMs);
      begin(job);
      return settled;
    },
    /** Fade the clip out over `fadeMs`; answers once it is quiet. */
    stop(fadeMs = times.stopFadeMs) {
      const job = current;
      if (!job) return Promise.resolve();
      end(job, 'stopped', fadeMs);
      return job.settled.then(() => undefined);
    },
    /** A clip sounds now (not fading out). */
    speaking() {
      return Boolean(current?.source && !current.ending && !current.done);
    },
    /** Plain data for checks; changes nothing. */
    state() {
      const job = current;
      return {
        context: context ? context.state : null,
        gain,
        speaking: Boolean(job?.source && !job.ending),
        text: job ? String(job.clip?.text ?? '') : null,
        durationMs: job ? job.durationMs : null,
        at: job?.source ? Math.max(0, heardOf(job)) : null,
        word: job ? job.word : null,
        words: job ? job.words.length : null,
        level,
        bands: Array.from(bands),
        plays,
        last,
      };
    },
    dispose() {
      if (disposed) return;
      const job = current;
      disposed = true;
      if (job) finish(job, Boolean(job.source), 'disposed');
      stopTicker();
      try {
        context?.close?.()?.catch?.(() => {});
      } catch {
        // Gone.
      }
    },
  };
}
