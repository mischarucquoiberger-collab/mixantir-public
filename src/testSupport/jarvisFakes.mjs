// Fakes for Jarvis's tests: a clock that runs only when told, an orb and a
// voice that record what they are asked and make no sound, and a music
// handle. Nothing here starts a real timer, a frame or a sound.

/** Lets every pending promise callback run. */
export const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A clock that moves only on advance(ms). */
export function fakeClock(start = 0) {
  let time = start;
  let seq = 0;
  const timers = new Map();
  const clock = {
    now: () => time,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: time + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => timers.size,
    /** Runs every timer due within ms, in order, letting promises settle. */
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        await flush();
        let next = null;
        for (const [id, entry] of timers)
          if (entry.at <= end && (!next || entry.at < next[1].at))
            next = [id, entry];
        if (!next) break;
        timers.delete(next[0]);
        time = next[1].at;
        next[1].fn();
      }
      time = end;
      await flush();
    },
    /** Advances to an absolute time. */
    async to(at) {
      await clock.advance(Math.max(0, at - time));
    },
  };
  return clock;
}

/** A promise with its resolve at hand. */
export function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

/** An orb with the orbFrame interface (SPEC 24.5) that only records. */
export function fakeOrb({ ready = { ok: true }, dock } = {}) {
  const calls = [];
  const log = (...entry) => calls.push(entry);
  const orb = {
    calls,
    element: globalThis.document?.createElement?.('div') ?? {},
    ready() {
      log('ready');
      return ready && typeof ready.then === 'function'
        ? ready
        : Promise.resolve(ready);
    },
    stage: () => log('stage'),
    play: () => log('play'),
    time: () => 0,
    skip: () => log('skip'),
    setMood: (name) => log('mood', name),
    setLevel: (level) => log('level', level),
    dock(rect, ms) {
      log('dock', rect, ms);
      return dock ? dock(rect, ms) : Promise.resolve();
    },
    show: () => log('show'),
    hide: () => log('hide'),
    info: () => ({}),
    dispose: () => log('dispose'),
    // The orb's talk interface (SPEC 27.3.1).
    talk(open, ms) {
      log('talk', open, ms);
      return Promise.resolve();
    },
    setTalkPlace: (rect, ms) => log('talkPlace', rect, ms),
    keystroke: () => log('keystroke'),
    pulse: (strength) => log('pulse', strength),
    flashError: () => log('flashError'),
    /** The calls named `name`. */
    named: (name) => calls.filter(([each]) => each === name),
  };
  return orb;
}

/**
 * A silent voice with the voicePlayer interface: play() runs the clip's
 * word timings on `clock` and ends after the last word. As the real player:
 * onStart as it sounds, onEnd in every outcome (a clip that cannot play
 * too), and stop() answers with the clip's length.
 */
export function fakeVoice(clock, { canSound = true, played = true } = {}) {
  const calls = [];
  let current = null;
  const voice = {
    calls,
    canSound() {
      calls.push(['canSound']);
      return Promise.resolve(canSound);
    },
    play(clip, { onStart, onLevel, onWord, onEnd } = {}) {
      calls.push(['play', clip.text]);
      if (played !== true) {
        if (played instanceof Error) return Promise.reject(played);
        onEnd?.();
        return Promise.resolve({
          played: false,
          reason: 'decode',
          durationMs: 0,
        });
      }
      const words = clip.words || [];
      const durationMs = Math.round(
        1000 * (words.length ? words[words.length - 1].e : 3.2),
      );
      return new Promise((resolve) => {
        const ids = [];
        words.forEach((word, index) =>
          ids.push(clock.setTimeout(() => onWord?.(index), word.s * 1000)),
        );
        for (let at = 0; at < durationMs; at += 100)
          ids.push(clock.setTimeout(() => onLevel?.(0.5, null), at));
        const end = clock.setTimeout(() => {
          current = null;
          onEnd?.();
          resolve({ played: true, reason: 'ended', durationMs });
        }, durationMs);
        current = { ids: [...ids, end], resolve, onEnd, durationMs };
        onStart?.();
      });
    },
    stop(fadeMs = 150) {
      calls.push(['stop', fadeMs]);
      if (!current) return;
      for (const id of current.ids) clock.clearTimeout(id);
      const { resolve, onEnd, durationMs } = current;
      current = null;
      onEnd?.();
      resolve({ played: true, reason: 'stopped', durationMs });
    },
    speaking: () => Boolean(current),
    state: () => (current ? 'speaking' : 'idle'),
    dispose: () => calls.push(['dispose']),
  };
  return voice;
}

/** The music's handle: records its bed and dip. */
export function fakeAmbience() {
  const calls = [];
  return {
    calls,
    setBed: (level, ms) => calls.push(['bed', level, ms]),
    setDuck: (level, ms) => calls.push(['duck', level, ms]),
  };
}

/** The greeting's clip as the server answers it, with word timings. */
export function greetingClip(text) {
  const words = text.split(/\s+/).map((w, index) => ({
    w,
    s: index * 0.3,
    e: index * 0.3 + 0.28,
  }));
  return {
    ok: true,
    id: 'greeting',
    text,
    engine: 'elevenlabs',
    voice: 'v',
    model: 'm',
    mime: 'audio/mpeg',
    audio: 'AAAA',
    words,
    cached: true,
  };
}
