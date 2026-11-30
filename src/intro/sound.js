/**
 * The loading page's song, with fades, in one of two modes the host picks:
 * - `webaudio`: once the element may play, it plays through a low-pass
 *   filter and a GainNode; fades are ramps on the audio clock, so a busy
 *   main thread cannot make them step. The AudioContext is made only after
 *   the browser has let the element play (or after a key or pointer
 *   press), so a page without a gesture gets no blocked context and no
 *   warning.
 * - `element`: fades change the element's volume from a timer; no filter.
 * Every play() refusal is caught and nothing is logged: a refused song is
 * silence until unlock() (a key or pointer press) lets it start; it then
 * comes in over 0.3 s.
 * Fades are linear, except the finale's ('out'): the level falls as
 * (1 - x)^2, so most of the drop is in the first half.
 * onAudible(true|false) says whether the song can be heard (playing, not
 * muted, its level not on its way to zero): the light breathes only then.
 *
 * The sound opens with the light (SPEC 12.5): with a `filter` look
 * (songSound.js normalizeSongOpens) the filter's corner follows the shown
 * progress that follow() is given, at the light's own times, scheduled on
 * the audio clock; open() opens it fully.
 * What is heard comes a little after the graph makes it, and after the
 * song's clock passed it (SPEC 12.9 point 2): `latencyMs`, the output's
 * latency from the context's output timestamp, read when the song starts
 * through the graph and again after every resume (songSound.js outputLag,
 * usableLatency: missing, not a number, negative or above 300 ms is 0; the
 * plain element has no such number: 0). The filter is timed by this value
 * and the host shifts the light's clock by it: one value for everything.
 * onLatency(ms) says when it is read with a new value (the first time
 * always).
 * The guard: an analyser listens to the song before the filter and the
 * gain. A song that plays but gives it nothing for 500 ms (the graph cannot
 * read the file) is handed to a second, plain element at the same place, so
 * the song is never lost. onWay(way, detail) says once which way the song
 * is heard: 'webaudio' ({ heardMs, latencyMs }, told once the latency
 * is read) or 'element' ({ why: 'silent' | 'asked' | 'unsupported' |
 * 'failed' }).
 * `entry` ({ at, duration }, seconds) is where the song begins (SPEC 12.6),
 * once its length is known and only if it is the song the data was made
 * for (within a second).
 * The app's music (SPEC 23.2, src/audio/ambience.js) takes over from the
 * song: watchSongs() tells it of every song this page makes, and
 * finish(onEnd, tailMs) lets the song fade out over its own last `tailMs`
 * (an equal-power fade, 'cos'), so the music can cross-fade in over the
 * same seconds. A song's `finishing`, `tail`, `stopping` and `over` say
 * where it is, and the watchers are told at the moment its tail or a
 * stop's fade begins (listener(song, 'tail' | 'stop')), so the music can
 * cross in from that very moment.
 */
import {
  cornerAt,
  outputLag,
  songWay,
  usableLatency,
  SONG_SILENT_LIMIT_MS,
} from './songSound.js';

const TICK_MS = 20;
const UNLOCK_FADE_MS = 300;
const CURVE_POINTS = 48;
// How often the guard looks at the analyser.
const GUARD_TICK_MS = 25;
// Smaller than this is no sound (a stray rounding is not the song).
const SILENT_LEVEL = 1e-6;
// A seek that is off by more than this is made again once the length is known.
const SEEK_SLACK_S = 0.25;
// How long the song looks for the output's timestamp after it starts or
// resumes through the graph (Chrome gives one 0.1 to 0.35 s after the start).
const LATENCY_READ_MS = 1500;

// How often a finishing song with a tail looks for its tail's start.
const TAIL_TICK_MS = 50;

// The songs this page makes, for the app's music (SPEC 23.2).
const songWatchers = new Set();
let lastSong = null;
/**
 * `listener(song, what)` hears of the last song this page made (at once)
 * and of every new one (what: 'new'), and of the moment a song's tail
 * ('tail') or a stop's fade ('stop') begins. Returns a function that stops
 * it.
 */
export function watchSongs(listener) {
  if (typeof listener !== 'function') return () => {};
  songWatchers.add(listener);
  if (lastSong) listener(lastSong, 'new');
  return () => songWatchers.delete(listener);
}
function announceSong(song, what = 'new') {
  if (what === 'new') lastSong = song;
  for (const listener of songWatchers) {
    try {
      listener(song, what);
    } catch {
      // The listener's business.
    }
  }
}

// How often the clock watch looks, and how long it waits for a clock that
// does not move before it gives way.
const CLOCK_TICK_MS = 10;
const CLOCK_WAIT_MS = 1000;

/**
 * Watches the song's clock (SPEC 13.2 point 13a): `onMoved(seconds)` once
 * the clock `read()` gives has moved from where it stood when the watch
 * began (play() reports 'playing' a little before the time advances: a
 * light started then runs ahead of what is heard), or after `limitMs` with
 * a clock that does not move. look() looks at once (the song's own time
 * events); stop() ends it without a word.
 */
export function watchClock({
  window,
  read,
  onMoved,
  tickMs = CLOCK_TICK_MS,
  limitMs = CLOCK_WAIT_MS,
}) {
  const now = () => window.performance.now();
  const begun = now();
  const readNow = () => {
    try {
      const value = read();
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  };
  const from = readNow();
  let timer = null;
  const stop = () => {
    window.clearInterval(timer);
    timer = null;
  };
  const look = () => {
    const at = readNow();
    const moved = at !== null && from !== null && at !== from;
    if (!moved && now() - begun < limitMs) return;
    stop();
    try {
      onMoved(at);
    } catch {
      // The host's business.
    }
  };
  timer = window.setInterval(look, tickMs);
  return {
    stop,
    look: () => {
      if (timer !== null) look();
    },
  };
}

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {string} options.src address of the song
 * @param {number} options.gain level of the song at full fade (0..1)
 * @param {'webaudio'|'element'} options.mode
 * @param {(timeMs: number) => void} [options.onTime] the song's time, on play, seek and time updates
 * @param {(audible: boolean) => void} [options.onAudible]
 * @param {{ fromHz: number, openAt: number, resonance: number }|null} [options.filter]
 * @param {{ at: number, duration: number }|null} [options.entry]
 * @param {(way: 'webaudio'|'element', detail: object) => void} [options.onWay]
 * @param {(latencyMs: number) => void} [options.onLatency]
 * @param {number} [options.silentLimitMs]
 */
export function createSong({
  window,
  src,
  gain,
  mode,
  onTime = null,
  onAudible = null,
  filter = null,
  entry = null,
  onWay = null,
  onLatency = null,
  silentLimitMs = SONG_SILENT_LIMIT_MS,
}) {
  const asked = mode;
  // Playing on to its own end (finish): no loop, `ended` lets it go.
  let finishing = false;
  let onFinished = null;
  // The fade over the song's own last seconds while finishing (SPEC 23.2).
  let tailMs = 0;
  let tailing = null;
  let tailTimer = null;
  // A stop's fade under way: { atMs, ms, curve } (page ms), else null.
  let stopped = null;
  let audio = makeElement();
  audio.volume = 0;
  audio.src = src;
  let context = null;
  let node = null;
  let filterNode = null;
  let analyser = null;
  let target = 0;
  let wanted = false;
  // Fading out towards its release (a later stop may cut it shorter).
  let stopping = false;
  let locked = false;
  let failed = false;
  let released = false;
  let ramp = null;
  let pauseTimer = null;
  let stopTimer = null;
  let audible = false;
  // The level along the fade now (0..1, the song's gain included).
  let fade = { from: 0, to: 0, start: 0, ms: 0, curve: 'linear' };
  // The light's progress for the filter: [{ atMs, p }] in page ms.
  let plan = [];
  let opened = false;
  let way = null;
  // The way 'webaudio' heard, told once the latency is read.
  let heardWay = null;
  let guard = null;
  // The output's latency (ms) the filter and the light go by.
  let latencyMs = 0;
  let latencyKnown = false;
  let latencyTold = false;
  let latencyTimer = null;
  let entryDone = !(entry && entry.at > 0);
  let whyElement = asked === 'element' ? 'asked' : null;

  function makeElement() {
    const element = window.document.createElement('audio');
    element.preload = 'auto';
    element.loop = !finishing;
    return element;
  }

  /**
   * Tell the host when the song starts or stops being heard: playing, not
   * muted, its level not on its way to zero, and in webaudio mode through
   * a running AudioContext (a context made without a key or pointer press
   * stays suspended: the element then plays into silence).
   */
  function hearing() {
    const through =
      mode === 'webaudio'
        ? context !== null && context.state === 'running'
        : audio.volume > 0 || target > 0;
    const now =
      !released &&
      wanted &&
      !audio.paused &&
      !audio.muted &&
      target > 0 &&
      through;
    if (now === audible) return;
    audible = now;
    onAudible?.(now);
  }
  const report = () => {
    hearing();
    checkTail();
    if (audible) onTime?.(audio.currentTime * 1000);
  };
  /** Finishing with a tail: its last `tailMs` fade out (equal power). */
  function checkTail() {
    if (!finishing || !(tailMs > 0) || tailing || released || stopping) return;
    if (!wanted || audio.paused) return;
    const length = audio.duration;
    if (!Number.isFinite(length) || length <= 0) return;
    const left = length - audio.currentTime;
    if (!(left > 0) || left > tailMs / 1000) return;
    tailing = { atS: audio.currentTime, ms: Math.round(left * 1000) };
    window.clearInterval(tailTimer);
    tailTimer = null;
    apply(left * 1000, 'cos', 0);
    announceSong(api, 'tail');
  }
  const failedOnce = () => {
    failed = true;
  };
  const EVENTS = ['playing', 'seeked', 'timeupdate', 'pause', 'volumechange'];
  function wire(element, on) {
    const change = on ? 'addEventListener' : 'removeEventListener';
    element[change]('error', failedOnce);
    element[change]('ended', endedOnce);
    for (const name of EVENTS) element[change](name, report);
  }

  /** The song reached its end while finishing: it is let go, then told. */
  function endedOnce() {
    if (!finishing || !onFinished) return;
    const done = onFinished;
    onFinished = null;
    release();
    try {
      done();
    } catch {
      // The host's business.
    }
  }
  wire(audio, true);

  /**
   * Which way the song is heard: said once; Web Audio once the latency is
   * read too, so the shell hears both in one message.
   */
  function decide(value, detail) {
    if (way) return;
    if (value === 'webaudio' && !latencyKnown) {
      heardWay ??= detail;
      return;
    }
    heardWay = null;
    way = value;
    try {
      onWay?.(value, value === 'webaudio' ? { ...detail, latencyMs } : detail);
    } catch {
      // The host's business.
    }
  }

  // The output's latency (SPEC 12.9 point 2) ---------------------------------
  /** The value the filter and the light go by: told when it is new. */
  function setLatency(ms) {
    latencyKnown = true;
    const fresh = !latencyTold || ms !== latencyMs;
    latencyMs = ms;
    if (fresh) {
      latencyTold = true;
      schedule();
      try {
        onLatency?.(ms);
      } catch {
        // The host's business.
      }
    }
    if (heardWay && !way) decide('webaudio', heardWay);
  }

  function stopLatency() {
    window.clearInterval(latencyTimer);
    latencyTimer = null;
  }

  /**
   * Read the latency from the context's output timestamp, now or as soon as
   * the context gives one (it gives zeros until sound flows); none within
   * LATENCY_READ_MS counts as 0. Until then the value read before stays.
   */
  function measureLatency() {
    stopLatency();
    if (mode !== 'webaudio' || !context) {
      setLatency(0);
      return;
    }
    const began = now();
    const look = () => {
      if (released || mode !== 'webaudio' || !context) {
        stopLatency();
        return true;
      }
      let lag = null;
      try {
        lag = outputLag({
          stamp: context.getOutputTimestamp?.(),
          contextTime: context.currentTime,
          now: now(),
        });
      } catch {
        lag = null;
      }
      if (lag === null && now() - began < LATENCY_READ_MS) return false;
      stopLatency();
      setLatency(usableLatency(lag));
      return true;
    };
    if (!look()) latencyTimer = window.setInterval(look, GUARD_TICK_MS);
  }

  // Where the song begins (SPEC 12.6) ------------------------------------------
  /** Seek `element` to `at` s now, and again once its length is known. */
  function seekTo(element, at) {
    try {
      element.currentTime = at;
    } catch {
      // Not yet: when its length is known.
    }
    const again = () => {
      if (Math.abs(element.currentTime - at) > SEEK_SLACK_S)
        try {
          element.currentTime = at;
        } catch {
          // Gone.
        }
    };
    if (element.readyState < 1)
      element.addEventListener('loadedmetadata', again, { once: true });
  }

  function enter() {
    if (entryDone) return;
    const element = audio;
    const set = () => {
      if (entryDone || element !== audio || element.readyState < 1)
        return false;
      entryDone = true;
      const length = element.duration;
      if (Number.isFinite(length) && Math.abs(length - entry.duration) <= 1)
        try {
          element.currentTime = entry.at;
        } catch {
          // Stays at the top.
        }
      return true;
    };
    if (!set()) element.addEventListener('loadedmetadata', set, { once: true });
  }

  // The graph --------------------------------------------------------------------
  /** The gain graph, once the element is allowed to play (webaudio only). */
  function connect() {
    if (mode !== 'webaudio' || context || released) return;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) {
      mode = 'element';
      whyElement = 'unsupported';
      return;
    }
    try {
      context = new Context();
      const source = context.createMediaElementSource(audio);
      node = context.createGain();
      node.gain.value = 0;
      // source -> filter -> gain -> speakers (no filter: source -> gain).
      if (filter) {
        filterNode = context.createBiquadFilter();
        filterNode.type = 'lowpass';
        filterNode.Q.value = filter.resonance;
        filterNode.frequency.value = opened
          ? nyquist()
          : cornerAt(filter, progressAt(now()), nyquist());
        source.connect(filterNode);
        filterNode.connect(node);
      } else source.connect(node);
      node.connect(context.destination);
      // The guard listens before the filter and the gain (a fade-in from
      // silence is not a silent song).
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      audio.volume = 1;
      context.addEventListener?.('statechange', () => {
        hearing();
        // The graph runs again (a press woke it): the latency anew.
        if (context?.state === 'running') measureLatency();
        else schedule();
      });
      context.resume?.().catch?.(() => {});
      // Read at once if the context can tell (then the corner is scheduled
      // with it), else scheduled now and again once it is read.
      measureLatency();
      if (!latencyTold) schedule();
      watch();
    } catch {
      // The element plays on by itself; the context is not needed.
      try {
        context?.close?.()?.catch?.(() => {});
      } catch {
        // Closed already.
      }
      context = null;
      node = null;
      filterNode = null;
      analyser = null;
      mode = 'element';
      whyElement = 'failed';
    }
  }

  const now = () => window.performance.now();
  const nyquist = () => (context ? context.sampleRate / 2 : 24000);

  // The filter ---------------------------------------------------------------------
  /** The light's progress at page time `ms` (the plan's straight lines). */
  function progressAt(ms) {
    if (!plan.length) return 0;
    if (ms <= plan[0].atMs) return plan[0].p;
    for (let i = 1; i < plan.length; i += 1) {
      const b = plan[i];
      if (ms <= b.atMs) {
        const a = plan[i - 1];
        const span = b.atMs - a.atMs;
        return span > 0 ? a.p + ((b.p - a.p) * (ms - a.atMs)) / span : b.p;
      }
    }
    return plan[plan.length - 1].p;
  }

  /**
   * The audio clock against the page's: what the graph makes at audio time
   * `currentTime` is heard at page time `heardAt`, the output's latency
   * later (the value the light goes by too).
   */
  function clocks() {
    return { t0: context.currentTime, heardAt: now() + latencyMs };
  }

  /** The corner along the plan, from now on, on the audio clock. */
  function schedule() {
    if (!filterNode || !context || released || opened) return;
    if (context.state !== 'running') return;
    const top = nyquist();
    const param = filterNode.frequency;
    const { t0, heardAt } = clocks();
    holdGain(param, t0);
    param.setValueAtTime(cornerAt(filter, progressAt(heardAt), top), t0);
    for (const point of plan) {
      const at = t0 + (point.atMs - heardAt) / 1000;
      if (at <= t0 + 0.001) continue;
      param.exponentialRampToValueAtTime(cornerAt(filter, point.p, top), at);
    }
  }

  // Fades ----------------------------------------------------------------------------
  /** Hold a parameter where it is now, whatever was scheduled (a curve too). */
  function holdGain(param, at) {
    const from = param.value;
    try {
      if (typeof param.cancelAndHoldAtTime === 'function')
        param.cancelAndHoldAtTime(at);
      else param.cancelScheduledValues(0);
      param.setValueAtTime(from, at);
    } catch {
      param.cancelScheduledValues(0);
      param.setValueAtTime(from, at);
    }
    return from;
  }

  /**
   * The level along a fade: linear, (1 - x)^2 towards zero ('out'), or
   * equal power ('cos': cos down, sin up).
   */
  const along = (from, to, u, curve) => {
    if (curve === 'cos')
      return to < from
        ? to + (from - to) * Math.cos((u * Math.PI) / 2)
        : from + (to - from) * Math.sin((u * Math.PI) / 2);
    return curve === 'out' && to < from
      ? to + (from - to) * (1 - u) * (1 - u)
      : from + (to - from) * u;
  };

  /** Where the fade is now (0..1 of full scale, the song's gain included). */
  function levelNow() {
    const u =
      fade.ms > 0
        ? Math.min(1, Math.max(0, (now() - fade.start) / fade.ms))
        : 1;
    return Math.max(0, Math.min(1, along(fade.from, fade.to, u, fade.curve)));
  }

  /** Move the output towards the target level over `ms`. */
  function apply(ms, curve = 'linear', level = target) {
    window.clearInterval(ramp);
    ramp = null;
    const value = Math.max(0, Math.min(1, level)) * gain;
    hearing();
    if (node && context) {
      const at = context.currentTime;
      const param = node.gain;
      const from = holdGain(param, at);
      const seconds = Math.max(0, ms) / 1000;
      fade = { from, to: value, start: now(), ms: Math.max(0, ms), curve };
      if (
        (curve === 'out' || curve === 'cos') &&
        value < from &&
        seconds > 0.05
      ) {
        // On the audio clock, so a busy page cannot make it step.
        const points = new Float32Array(CURVE_POINTS);
        for (let i = 0; i < CURVE_POINTS; i += 1)
          points[i] = along(from, value, i / (CURVE_POINTS - 1), curve);
        param.setValueCurveAtTime(points, at + 0.001, seconds);
      } else param.linearRampToValueAtTime(value, at + seconds);
      return;
    }
    if (mode === 'webaudio') return; // Not allowed to play yet: silent.
    const from = audio.volume;
    const start = now();
    fade = { from, to: value, start, ms: Math.max(0, ms), curve };
    // The volume is computed from the time passed at every tick, so a slow
    // or late tick never stretches the fade.
    const step = () => {
      const u = ms > 0 ? Math.min(1, (now() - start) / ms) : 1;
      audio.volume = Math.max(0, Math.min(1, along(from, value, u, curve)));
      if (u >= 1) {
        window.clearInterval(ramp);
        ramp = null;
      }
    };
    if (ms <= 0) step();
    else ramp = window.setInterval(step, TICK_MS);
  }

  // The guard ----------------------------------------------------------------------
  /** Listen until the analyser hears the song, or hand it to a plain element. */
  function watch() {
    if (guard || way || !analyser) return;
    const buffer = new Float32Array(analyser.fftSize || 2048);
    let silentMs = 0;
    let last = null;
    // From when the song played through the graph (made right after its
    // play() was allowed) to the look that heard it; the guard looks every
    // 25 ms. A song that stopped playing in between counts from its return.
    let liveSince = now();
    guard = window.setInterval(() => {
      if (released || way || !analyser || !context) {
        stopWatching();
        return;
      }
      const at = now();
      const time = audio.currentTime;
      // Only while the song really plays: its time moves, it is not muted,
      // the graph runs.
      const live =
        context.state === 'running' &&
        !audio.paused &&
        !audio.muted &&
        audio.readyState >= 2;
      if (!live) {
        last = null;
        liveSince = null;
        return;
      }
      if (last !== null && time > last.time) silentMs += at - last.at;
      last = { at, time };
      liveSince ??= at;
      let heard = false;
      try {
        analyser.getFloatTimeDomainData(buffer);
        for (let i = 0; i < buffer.length; i += 1)
          if (Math.abs(buffer[i]) > SILENT_LEVEL) {
            heard = true;
            break;
          }
      } catch {
        heard = false;
      }
      const verdict = songWay({ heard, silentMs, limitMs: silentLimitMs });
      if (verdict === 'webaudio') {
        stopWatching();
        decide('webaudio', { heardMs: Math.round(at - liveSince) });
      } else if (verdict === 'element') {
        stopWatching();
        handOver('silent');
      }
    }, GUARD_TICK_MS);
  }

  function stopWatching() {
    window.clearInterval(guard);
    guard = null;
  }

  /**
   * The graph hears nothing of a playing song: a second, plain element
   * takes it on at the same place and the same level; the first lets go.
   */
  function handOver(why) {
    if (released || mode !== 'webaudio') return;
    const old = audio;
    const at = old.currentTime;
    const level = levelNow();
    const fadeLeft = Math.max(0, fade.start + fade.ms - now());
    const next = makeElement();
    next.muted = old.muted;
    next.volume = level;
    next.src = old.currentSrc || old.src || src;
    wire(old, false);
    try {
      old.pause();
      old.removeAttribute('src');
      old.load();
    } catch {
      // Gone already.
    }
    try {
      context?.close?.()?.catch?.(() => {});
    } catch {
      // Closed already.
    }
    context = null;
    node = null;
    filterNode = null;
    analyser = null;
    mode = 'element';
    whyElement = why;
    audio = next;
    wire(next, true);
    entryDone = true;
    seekTo(next, at);
    stopLatency();
    setLatency(0);
    decide('element', { why });
    if (!wanted) {
      hearing();
      return;
    }
    // The fade goes on where it was, over what was left of it.
    fade = { ...fade, from: level, start: now(), ms: fadeLeft };
    const ms = fadeLeft;
    const curve = fade.curve;
    let attempt;
    try {
      attempt = next.play();
    } catch {
      locked = true;
      return;
    }
    Promise.resolve(attempt).then(
      () => {
        if (released || next !== audio) return;
        if (!wanted) {
          next.pause();
          return;
        }
        apply(ms, curve);
      },
      () => {
        locked = true;
      },
    );
  }

  function play(fadeMs) {
    if (failed || released) return;
    let attempt;
    try {
      attempt = audio.play();
    } catch {
      locked = true;
      return;
    }
    const element = audio;
    Promise.resolve(attempt).then(
      () => {
        locked = false;
        if (released || element !== audio) return;
        if (!wanted) {
          audio.pause();
          return;
        }
        connect();
        if (mode === 'element') {
          if (!latencyTold) setLatency(0);
          decide('element', { why: whyElement });
        }
        apply(fadeMs);
      },
      () => {
        // Refused (no gesture yet) or no file: silence until unlock().
        locked = true;
      },
    );
  }

  function release() {
    if (released) return;
    released = true;
    wanted = false;
    stopping = false;
    window.clearInterval(ramp);
    window.clearTimeout(pauseTimer);
    window.clearTimeout(stopTimer);
    window.clearInterval(tailTimer);
    tailTimer = null;
    stopWatching();
    stopLatency();
    // Heard, but released before the latency was read: told as it is.
    if (heardWay && !way) {
      latencyKnown = true;
      decide('webaudio', heardWay);
    }
    wire(audio, false);
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      // Already gone.
    }
    context?.close?.().catch?.(() => {});
    context = null;
    node = null;
    filterNode = null;
    analyser = null;
    hearing();
  }

  const api = {
    /** The element that carries the song now (a second one after a hand-over). */
    get audio() {
      return audio;
    },
    get playing() {
      return wanted && !audio.paused;
    },
    get audible() {
      return audible;
    },
    /** Playing on to its own end (finish). */
    get finishing() {
      return finishing;
    },
    /** Its own last seconds fading out: { atS, ms }, or null. */
    get tail() {
      return tailing ? { ...tailing } : null;
    },
    /** A stop's fade under way: { atMs, ms, curve } (page ms), or null. */
    get stopping() {
      return stopped && !released ? { ...stopped } : null;
    },
    /** Let go (stopped, ended or failed): it sounds no more. */
    get over() {
      return released;
    },
    /** Refused, or playing into a suspended context: a press would help. */
    get locked() {
      return (
        locked || (wanted && context !== null && context.state !== 'running')
      );
    },
    get failed() {
      return failed;
    },
    /** 'webaudio' | 'element' once decided, else null. */
    get way() {
      return way;
    },
    /** The output's latency the light is shifted by (ms; 0 for the element). */
    get latencyMs() {
      return latencyMs;
    },
    /**
     * Load now and place the song at its entry, so that it can start the
     * moment it is due: its start then waits neither for the file's length
     * nor for the seek (SPEC 17.2 point 12).
     */
    prepare() {
      if (released) return;
      audio.load();
      enter();
    },
    /** Fade in from silence over `fadeMs`, from when it really plays. */
    start(fadeMs) {
      if (released) return;
      wanted = true;
      target = 1;
      window.clearTimeout(pauseTimer);
      if (!node) audio.volume = 0;
      enter();
      play(fadeMs);
    },
    pause(fadeMs) {
      if (!wanted || released) return;
      wanted = false;
      target = 0;
      // A tail cut by a pause starts again from where it is on resume.
      tailing = null;
      apply(fadeMs);
      window.clearTimeout(pauseTimer);
      pauseTimer = window.setTimeout(() => {
        if (!wanted) audio.pause();
      }, fadeMs);
    },
    resume(fadeMs) {
      if (released) return;
      wanted = true;
      target = 1;
      window.clearTimeout(pauseTimer);
      if (audio.paused) play(fadeMs);
      else apply(fadeMs);
      // After every resume the latency anew (SPEC 12.9 point 2).
      if (context) measureLatency();
    },
    /**
     * Fade out ('linear' or 'out'), then stop and let go of everything. A
     * stop during that fade cuts it short from where it is.
     */
    stop(fadeMs, curve = 'linear') {
      onFinished = null;
      if (released) return;
      const was = wanted || stopping;
      wanted = false;
      target = 0;
      if (!was || audio.paused) {
        release();
        return;
      }
      stopping = true;
      apply(fadeMs, curve);
      window.clearTimeout(stopTimer);
      stopTimer = window.setTimeout(release, Math.max(0, fadeMs) + 50);
      stopped = { atMs: now(), ms: Math.max(0, fadeMs), curve };
      announceSong(api, 'stop');
    },
    /**
     * Play on at its level to the song's own end, without looping (even if
     * it looped before), then let go and call `onEnd` once. A song that is
     * not playing ends at once. A later stop() still cuts it short (and
     * then `onEnd` is not called: the stop's own end lets it go).
     */
    finish(onEnd, tail = 0) {
      finishing = true;
      onFinished = typeof onEnd === 'function' ? onEnd : null;
      tailMs = Number.isFinite(tail) && tail > 0 ? tail : 0;
      if (tailMs > 0 && tailTimer === null && !released)
        tailTimer = window.setInterval(checkTail, TAIL_TICK_MS);
      try {
        audio.loop = false;
      } catch {
        // Gone already.
      }
      if (released || failed || !wanted || audio.paused || audio.ended)
        endedOnce();
    },
    /** A key or pointer press: a refused start may play now (over 0.3 s). */
    unlock(fadeMs = UNLOCK_FADE_MS) {
      if (released) return;
      if (context && context.state !== 'running') {
        // The context comes alive with the press: fade in from silence.
        const resumed = context.resume?.();
        if (node && wanted) {
          holdGain(node.gain, context.currentTime);
          node.gain.setValueAtTime(0, context.currentTime);
          apply(fadeMs);
        }
        resumed?.then?.(hearing, () => {});
      }
      if (wanted && (locked || audio.paused)) play(fadeMs);
    },
    /**
     * The light's progress from now on ([{ atMs, p }], page ms): the
     * filter's corner follows it (no filter: nothing to do).
     */
    follow(points) {
      if (released || !filter || !Array.isArray(points)) return;
      plan = points
        .filter(
          (point) => Number.isFinite(point?.atMs) && Number.isFinite(point?.p),
        )
        .map((point) => ({ atMs: point.atMs, p: point.p }));
      schedule();
    },
    /** Fully open over `ms` (the finale, an early end): it stays open. */
    open(ms = 0) {
      if (released || !filter || opened) return;
      opened = true;
      if (!filterNode || !context) return;
      const param = filterNode.frequency;
      const at = context.currentTime;
      holdGain(param, at);
      param.exponentialRampToValueAtTime(
        nyquist(),
        at + Math.max(0.005, ms / 1000),
      );
    },
    setMuted(muted) {
      audio.muted = Boolean(muted);
      hearing();
    },
    release,
  };
  announceSong(api);
  return api;
}
