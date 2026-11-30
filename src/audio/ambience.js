/**
 * The app's music (SPEC 23.2): the owner's song under the app, after the
 * splash song, looping for ever.
 * - Streamed: two audio elements, each through createMediaElementSource
 *   into its own GainNode (the loop's cross-fade), both into one master
 *   GainNode (taking over, giving way, hiding, the switch), and that into
 *   the last node (SPEC 24.3 point 5), which carries MUSIC_GAIN x bed x
 *   duck: the music's level, its lasting background level (setBed, 1 until
 *   asked) and its dip while a voice speaks (setDuck, 1 when none). Nothing
 *   else touches the last node, so the bed and the dip hold through giving
 *   way, hiding, the switch and the loop. Never decoded whole. Every level
 *   change is a curve on the audio clock. Without Web Audio the same
 *   product drives the elements' volume from a timer.
 * - Every fade is equal power: a level rises as sin and falls as cos, so
 *   two sounds crossing keep their summed power; a rise against a partner
 *   that falls another way (linear) follows that fall's complement.
 * - Every gain node is made at 0 before it is connected (a new node is 1).
 * - The takeover (who calls takeover() is startAmbience below): on the web
 *   over the splash song's own last 4 s (the song fades itself out over
 *   them: src/intro/sound.js finish's tail); on the web when the splash
 *   song is stopped early (a failure, Escape, a media key, the app's own
 *   sound), from the moment its stop's fade begins and over what is left
 *   of it, rising as the complement of its fall (`against`), so the two
 *   keep their summed power; in the Mac app 2.5 s after the reveal or at
 *   the first `mixantir:app-sound`. Since the shell's Jarvis change (SPEC
 *   24.3, decision 6) the Mac app's own windows may play sound without a
 *   click, so the takeover sounds when it is due; an installed app built
 *   before that change allows no audio before the first click or key
 *   press, so there the music may sound only at that press, long after the
 *   takeover: its fade is chosen when it really sounds. Within 50 s of the page's start the shell may still
 *   play the splash song and fades it out linearly over 1 s the moment
 *   this page sounds (desktop/src/core/songSession.js), so the music rises
 *   over the same 1 s as sqrt(2x - x^2), the complement of a linear fall;
 *   later, or with no splash song ('off'), from silence over 2.5 s as sin.
 *   On the web with no splash song (or one gone without a fade), from
 *   silence over 2.5 s once the app is shown.
 * - A rise waits until the element tells that it plays ('playing'): a
 *   ramp run on a silent element would be over before the first sound.
 * - The loop: the last 6 s of the song cross-fade into its start, played by
 *   the other element.
 * - Its place is kept (every 5 s and at pagehide) and the next load goes on
 *   2 s before it.
 * - It gives way (1 s out, then paused; 2 s back) to the app's own sounds
 *   (the radio, a voice session, a video with sound: `gev:app-sound` and
 *   media of the page playing with sound), pauses while the page is hidden
 *   (0.6 s out, 1.2 s back), and follows the music switch (0.6 s both ways,
 *   src/audio/soundSettings.js; once faded out under the switch its
 *   context is suspended). A click sound is not such a sound.
 * - A refused start (no gesture yet) waits for the first pointer or key
 *   press.
 * - With Jarvis on (startAmbience's `jarvis`, SPEC 24.3 point 5) the
 *   takeover waits for the mark (`markMs` after the app is shown, 3 s) and
 *   comes in at the bed: see startAmbience.
 * window.__mixantirSound.state() gives plain data for checks; nothing there
 * changes anything.
 */
import { watchSongs } from '../intro/sound.js';
import { readSoundSettings, SETTINGS_EVENT } from './soundSettings.js';

export const MUSIC_SRC = '/intro/media/ambient.m4a';
/**
 * The music's level. Integrated loudness (ffmpeg ebur128): loading.mp3 from
 * 32 s on is -9.5 LUFS and plays at its look gain 0.6 (-4.4 dB), so it is
 * heard at -13.9 LUFS; ambient.m4a whole is -12.9 LUFS. 2 LU under the
 * splash song is -15.9 LUFS: 10^((-15.9 + 12.9) / 20) = 0.705.
 */
export const MUSIC_GAIN = 0.705;
export const MUSIC_TIMES = Object.freeze({
  webTakeoverMs: 4000,
  appDelayMs: 2500,
  appFadeMs: 2500,
  // The Mac app: music that first sounds this soon after the page's start
  // may meet the splash song (it plays 18 to 50 s from the app's start),
  // which the shell fades out linearly over 1 s.
  shellSongWithinMs: 50000,
  shellSongFadeMs: 1000,
  silentFadeMs: 2500,
  loopMs: 6000,
  yieldOutMs: 1000,
  yieldInMs: 2000,
  hideOutMs: 600,
  hideInMs: 1200,
  switchMs: 600,
  saveEveryMs: 5000,
  placeBackS: 2,
  tickMs: 50,
  pollMs: 1000,
  // An app sound announced but never seen playing lets go after this.
  yieldHoldMs: 15000,
  // The bed and the dip (setBed, setDuck) when no fade is asked.
  bedFadeMs: 1500,
  duckFadeMs: 250,
});
/**
 * Jarvis (SPEC 24.3 point 5, 24.5 JARVIS_TIMES.markMs and JARVIS_LEVELS.bed):
 * the mark is this long after the app is shown, and the bed is this level,
 * when the caller gives none.
 */
export const JARVIS_MUSIC = Object.freeze({ markMs: 3000, bed: 0.25 });
export const PLACE_KEY = 'mixantir.sound.musicPlace';
export const APP_SOUND_EVENT = 'mixantir:app-sound';
export const OWN_SOUND_EVENT = 'gev:app-sound';
/**
 * The detail kind of the one `gev:app-sound` the music sends itself (the web,
 * Jarvis on, at the mark): the opening's director hears it as another sound
 * of the page and fades its splash song out over its own 1 s (src/intro/
 * sequence.js 'own-sound'); the music does not give way to it.
 */
export const MUSIC_MARK_KIND = 'music-mark';

const CURVE_POINTS = 32;
// A rise against a linear fall is steep at its start (sqrt): more points.
const AGAINST_POINTS = 128;

const unit = (u) => Math.min(1, Math.max(0, Number.isFinite(u) ? u : 1));

/** Equal power: rising as sin, falling as cos, `u` from 0 to 1. */
export function equalPower(from, to, u) {
  const x = unit(u);
  return to >= from
    ? from + (to - from) * Math.sin((x * Math.PI) / 2)
    : to + (from - to) * Math.cos((x * Math.PI) / 2);
}

/** How a partner falls from 1 to 0 (src/intro/sound.js's curves). */
const FALLS = {
  linear: (x) => 1 - x,
  cos: (x) => Math.cos((x * Math.PI) / 2),
  out: (x) => (1 - x) * (1 - x),
};

/**
 * The rise (0 to 1) that keeps the summed power of a partner falling from 1
 * to 0 by `fall` over the same time: sqrt(1 - fall(u)^2). Against a linear
 * fall that is sqrt(2u - u^2); against cos it is sin.
 */
export function riseAgainst(fall, u) {
  const down = (FALLS[fall] ?? FALLS.cos)(unit(u));
  return Math.sqrt(Math.max(0, 1 - down * down));
}

/**
 * A level along a fade: equal power, or (rising, `against` a partner's
 * fall) that fall's complement.
 */
export function fadeAt(from, to, u, against = null) {
  if (against && to > from) return from + (to - from) * riseAgainst(against, u);
  return equalPower(from, to, u);
}

/** The fade from `from` to `to` as points for setValueCurveAtTime. */
export function fadeCurve(from, to, points = CURVE_POINTS, against = null) {
  const curve = new Float32Array(Math.max(2, points));
  for (let i = 0; i < curve.length; i += 1)
    curve[i] = fadeAt(from, to, i / (curve.length - 1), against);
  return curve;
}

/**
 * An S-curve (a raised cosine) from `from` to `to`, `u` from 0 to 1: flat at
 * both ends, so a level that moves this way never has a corner. The bed and
 * the dip move so (no two sounds cross there: equal power has no meaning).
 */
export function smoothAt(from, to, u) {
  const x = unit(u);
  return from + ((to - from) * (1 - Math.cos(Math.PI * x))) / 2;
}

/** A level 0..1 from anything: not a number is 1 (no bed, no dip). */
const levelOf = (value) =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;

/**
 * A factor of the last node (the bed, the dip): 1 until asked, moving on an
 * S-curve, read from `now()` (page ms) at any moment.
 */
function createFactor(now) {
  let fade = { from: 1, to: 1, start: now(), ms: 0 };
  const at = (ms) =>
    smoothAt(fade.from, fade.to, fade.ms > 0 ? (ms - fade.start) / fade.ms : 1);
  return {
    at,
    get value() {
      return at(now());
    },
    get to() {
      return fade.to;
    },
    get endsAt() {
      return fade.start + fade.ms;
    },
    ramp(to, ms) {
      const start = now();
      fade = { from: at(start), to, start, ms: Math.max(0, ms) };
    },
  };
}

/**
 * The loop: seconds left of the song once `time` is within its last
 * `loopS`, else null (the cross-fade into its start is due then).
 */
export function loopDue(time, duration, loopS) {
  if (!Number.isFinite(duration) || duration <= loopS * 2) return null;
  if (!Number.isFinite(time) || time < duration - loopS) return null;
  return Math.max(0, duration - time);
}

/** The kept place: `{ at, length }` as text. */
export function serializePlace(atS, length) {
  if (!Number.isFinite(atS) || !Number.isFinite(length) || length <= 0)
    return null;
  return JSON.stringify({
    at: Math.round(Math.max(0, atS) * 100) / 100,
    length: Math.round(length * 100) / 100,
  });
}

/**
 * Where the next load starts: the kept place less `backS`, for the same
 * song only (its length within a second), never inside the loop's last
 * seconds; else the top.
 */
export function placeToResume(text, length, { backS = 2, loopS = 6 } = {}) {
  if (!text || !Number.isFinite(length) || length <= 0) return 0;
  let place;
  try {
    place = JSON.parse(text);
  } catch {
    return 0;
  }
  if (!Number.isFinite(place?.at) || !Number.isFinite(place?.length)) return 0;
  if (Math.abs(place.length - length) > 1) return 0;
  const at = place.at - backS;
  if (!(at > 0) || at >= length - loopS - 1) return 0;
  return at;
}

/** A level that fades, read from `clock()` (ms), scheduled on `param`. */
function createLevel(clock, param, startAt) {
  let fade = { from: 0, to: 0, start: clock(), ms: 0, against: null };
  if (param) {
    try {
      param.value = 0;
      param.setValueAtTime(0, startAt());
    } catch {
      param.value = 0;
    }
  }
  return {
    get value() {
      const u = fade.ms > 0 ? (clock() - fade.start) / fade.ms : 1;
      return fadeAt(fade.from, fade.to, u, fade.against);
    },
    get to() {
      return fade.to;
    },
    /** The fade now: { ms, against } (against: null for equal power). */
    get fade() {
      return { ms: fade.ms, against: fade.against };
    },
    /** To `to` over `ms`; rising `against` a partner's fall (or null). */
    ramp(to, ms, against = null) {
      const from = this.value;
      fade = { from, to, start: clock(), ms: Math.max(0, ms), against };
      if (!param) return;
      const at = startAt();
      try {
        if (typeof param.cancelAndHoldAtTime === 'function')
          param.cancelAndHoldAtTime(at);
        else param.cancelScheduledValues(0);
      } catch {
        param.cancelScheduledValues(0);
      }
      param.setValueAtTime(from, at);
      if (ms < 10 || from === to) param.linearRampToValueAtTime(to, at + 0.005);
      else
        param.setValueCurveAtTime(
          fadeCurve(
            from,
            to,
            against && to > from ? AGAINST_POINTS : CURVE_POINTS,
            against,
          ),
          at + 0.001,
          ms / 1000,
        );
    },
  };
}

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {string} [options.src]
 * @param {number} [options.gain]
 * @param {object} [options.times] MUSIC_TIMES
 * @param {'webaudio'|'element'} [options.mode]
 * @param {boolean} [options.music] the switch at the start
 */
export function createAmbience({
  window,
  src = MUSIC_SRC,
  gain = MUSIC_GAIN,
  times = MUSIC_TIMES,
  mode: asked = 'webaudio',
  music: musicOn = true,
}) {
  const document = window.document;
  const now = () => window.performance?.now?.() ?? Date.now();
  const Context = window.AudioContext ?? window.webkitAudioContext ?? null;
  const mode = asked === 'webaudio' && Context ? 'webaudio' : 'element';
  let context = null;
  let master = null;
  let voices = [];
  let active = 0;
  let crossing = null;
  let started = false;
  let by = null;
  let music = musicOn !== false;
  let yielded = false;
  let hidden = false;
  let locked = false;
  let wantPlay = false;
  let pauseTimer = null;
  let lastSave = 0;
  let placed = false;
  let loops = 0;
  let disposed = false;
  // The takeover's fade: { ms, against }, for checks; once the music has
  // sounded, the fade it really came in with.
  let takeoverFade = null;
  // A rise asked while the music is silent: { ms, against }, run when the
  // element tells that it plays.
  let rise = null;
  // The takeover's own choice of its fade (a function), asked when the
  // music first sounds; and whether it has sounded yet.
  let entrance = null;
  let sounded = false;
  // The elements that have told 'playing' since their last play().
  const sounding = new WeakSet();
  // A pause the browser made on its own while the music should play (seen
  // in Chrome after a pause and a play): played again at once, and counted.
  let kicks = 0;
  // Kept places are written only once the music has played this load.
  let played = false;
  let kickTimes = [];
  const ownPauses = new WeakSet();
  // The last node (Web Audio) and its two factors (SPEC 24.3 point 5).
  let last = null;
  const bed = createFactor(now);
  const duck = createFactor(now);
  const outAt = (ms) => gain * bed.at(ms) * duck.at(ms);

  const storage = (() => {
    try {
      return window.localStorage ?? null;
    } catch {
      return null;
    }
  })();
  const clock = () => (context ? context.currentTime * 1000 : now());
  const audioAt = () => (context ? context.currentTime : 0);

  function makeElement() {
    const element = document.createElement('audio');
    element.preload = 'auto';
    element.loop = false;
    element.src = src;
    element.addEventListener?.('playing', () => {
      sounding.add(element);
      if (rise && element === voices[active]?.element) startRise();
    });
    for (const name of ['ended', 'emptied'])
      element.addEventListener?.(name, () => sounding.delete(element));
    element.addEventListener?.('pause', () => {
      sounding.delete(element);
      if (ownPauses.has(element)) {
        ownPauses.delete(element);
        return;
      }
      if (!wantPlay || !wanted() || element.ended || disposed) return;
      const playing =
        voices[active]?.element === element ||
        (crossing && voices[crossing.from]?.element === element);
      if (!playing) return;
      const at = now();
      kickTimes = kickTimes.filter((time) => at - time < 1000);
      if (kickTimes.length >= 3) return;
      kickTimes.push(at);
      kicks += 1;
      playVoice({ element });
    });
    return element;
  }

  function makeVoice(index) {
    const element = voices[index]?.element ?? makeElement();
    let node = null;
    if (context) {
      const source = context.createMediaElementSource(element);
      node = context.createGain();
      // Silent before it is connected (a new GainNode is at 1).
      node.gain.value = 0;
      source.connect(node);
      node.connect(master.node);
      element.volume = 1;
    }
    const level = createLevel(clock, node?.gain ?? null, audioAt);
    return { element, node, level };
  }

  /** The graph (Web Audio) or the plain levels, once, at the first play. */
  function build() {
    if (master) return;
    if (mode === 'webaudio') {
      try {
        context = new Context();
        const node = context.createGain();
        node.gain.value = 0;
        // The last node, made at 0 too; it takes its level below, once the
        // master (at 0) is connected to it.
        const out = context.createGain();
        out.gain.value = 0;
        out.connect(context.destination);
        node.connect(out);
        last = out;
        master = { node, level: createLevel(clock, node.gain, audioAt) };
      } catch {
        context = null;
        last = null;
      }
    }
    if (!master)
      master = { node: null, level: createLevel(clock, null, audioAt) };
    voices = [makeVoice(0), makeVoice(1)];
    voices[0].level.ramp(1, 0);
    scheduleOut();
  }

  /**
   * The last node follows MUSIC_GAIN x bed x duck from now to the end of
   * the later of their fades: one curve on the audio clock (a value at once
   * when nothing moves). Element mode: the volumes follow at once.
   */
  function scheduleOut() {
    apply();
    const param = last?.gain;
    if (!param || !context) return;
    const t = now();
    const at = context.currentTime;
    const ms = Math.max(bed.endsAt, duck.endsAt) - t;
    const from = outAt(t);
    try {
      if (typeof param.cancelAndHoldAtTime === 'function')
        param.cancelAndHoldAtTime(at);
      else param.cancelScheduledValues(0);
    } catch {
      param.cancelScheduledValues(0);
    }
    param.setValueAtTime(from, at);
    if (!(ms >= 10)) {
      param.linearRampToValueAtTime(outAt(t + Math.max(0, ms)), at + 0.005);
      return;
    }
    const points = Math.min(256, Math.max(8, Math.round(ms / 20) + 1));
    const curve = new Float32Array(points);
    for (let i = 0; i < points; i += 1)
      curve[i] = outAt(t + (ms * i) / (points - 1));
    param.setValueCurveAtTime(curve, at + 0.001, ms / 1000);
  }

  // The first element exists from the start so its length is known early.
  voices = [{ element: makeElement() }, null];

  const duration = () => voices[active]?.element?.duration;

  function placeFirst() {
    if (placed) return;
    const element = voices[0].element;
    const length = element.duration;
    if (!Number.isFinite(length) || length <= 0) return;
    placed = true;
    let text = null;
    try {
      text = storage?.getItem(PLACE_KEY) ?? null;
    } catch {
      text = null;
    }
    const at = placeToResume(text, length, {
      backS: times.placeBackS,
      loopS: times.loopMs / 1000,
    });
    if (at > 0) {
      try {
        element.currentTime = at;
      } catch {
        // From the top.
      }
    }
  }
  voices[0].element.addEventListener?.('loadedmetadata', placeFirst);

  const wanted = () => started && music && !yielded && !hidden && !disposed;

  function playVoice(voice) {
    try {
      if (voice.element.paused) sounding.delete(voice.element);
      const played = voice.element.play();
      played?.catch?.(() => {
        locked = true;
      });
    } catch {
      locked = true;
    }
  }

  function playAll() {
    placeFirst();
    if (context && context.state !== 'running') {
      locked = true;
      try {
        context.resume()?.then?.(
          () => {
            if (context?.state === 'running') {
              locked = false;
              if (wanted()) playAll();
            }
          },
          () => {},
        );
      } catch {
        // Waits for a press.
      }
      return;
    }
    locked = false;
    wantPlay = true;
    played = true;
    playVoice(voices[active]);
    if (crossing) playVoice(voices[crossing.from]);
    // An element that plays already tells no new 'playing'.
    startRise();
  }

  /** The music sounds now: its element plays, its context runs. */
  function soundsNow() {
    const element = voices[active]?.element;
    return (
      Boolean(element) &&
      sounding.has(element) &&
      !element.paused &&
      (!context || context.state === 'running')
    );
  }

  /** Run the waiting rise (the music sounds): the takeover's fade first. */
  function startRise() {
    if (!rise || !master || !wanted() || !soundsNow()) return;
    let { ms, against } = rise;
    rise = null;
    if (!sounded && entrance) {
      let chosen = null;
      try {
        chosen = entrance();
      } catch {
        chosen = null;
      }
      if (chosen) {
        ms = Math.max(0, chosen.fadeMs);
        against = chosen.against ?? null;
        takeoverFade = { ms, against };
      }
    }
    sounded = true;
    entrance = null;
    // The last node again from where its factors are now: a fade asked while
    // the context stood still (locked, switched off) would run late.
    scheduleOut();
    master.level.ramp(1, ms, against);
    apply();
  }

  function pauseAll() {
    wantPlay = false;
    for (const voice of voices) {
      try {
        if (voice?.element && !voice.element.paused)
          ownPauses.add(voice.element);
        voice?.element?.pause();
      } catch {
        // Gone.
      }
    }
  }

  /**
   * Move the master level where the switches say, over `inMs`/`outMs` (a
   * rise `against` a partner's fall: see takeover).
   */
  function settle(inMs, outMs, against = null) {
    if (!master) return;
    window.clearTimeout(pauseTimer);
    pauseTimer = null;
    if (wanted()) {
      // The rise runs once the element plays (at once if it does already).
      rise = { ms: inMs, against };
      playAll();
      startRise();
      apply();
      return;
    }
    rise = null;
    master.level.ramp(0, outMs);
    apply();
    pauseTimer = window.setTimeout(() => {
      pauseTimer = null;
      if (!wanted()) {
        save();
        pauseAll();
        // Switched off: its context stops too, until the switch is on again.
        if (!music && context?.state === 'running') {
          try {
            context.suspend?.()?.catch?.(() => {});
          } catch {
            // Left running.
          }
        }
      }
    }, outMs + 50);
  }

  /** Element mode: the volumes follow the levels. */
  function apply() {
    if (context || !master) return;
    for (const voice of voices) {
      if (!voice?.level) continue;
      const value = outAt(now()) * master.level.value * voice.level.value;
      try {
        voice.element.volume = Math.max(0, Math.min(1, value));
      } catch {
        // Gone.
      }
    }
  }

  function save() {
    const voice = voices[active];
    const text = serializePlace(voice?.element?.currentTime, duration());
    if (!text || !started || !played) return;
    try {
      storage?.setItem(PLACE_KEY, text);
    } catch {
      // Not kept.
    }
  }

  function loop() {
    if (!wantPlay || !master) return;
    const voice = voices[active];
    if (crossing) {
      if (clock() >= crossing.endsAt) {
        const old = voices[crossing.from];
        try {
          if (!old.element.paused) ownPauses.add(old.element);
          old.element.pause();
          old.element.currentTime = 0;
        } catch {
          // Gone.
        }
        crossing = null;
      }
      return;
    }
    const left = loopDue(
      voice.element.currentTime,
      voice.element.duration,
      times.loopMs / 1000,
    );
    if (left === null) return;
    const next = 1 - active;
    const incoming = voices[next];
    try {
      incoming.element.currentTime = 0;
    } catch {
      // At its start already.
    }
    const ms = left * 1000;
    incoming.level.ramp(1, ms);
    voice.level.ramp(0, ms);
    crossing = { from: active, endsAt: clock() + ms + 100 };
    active = next;
    loops += 1;
    playVoice(incoming);
  }

  const ticker = window.setInterval(() => {
    if (disposed) return;
    loop();
    apply();
    const at = now();
    if (wantPlay && at - lastSave >= times.saveEveryMs) {
      lastSave = at;
      save();
    }
  }, times.tickMs);

  return {
    mode,
    /**
     * Begin (once): fade in over `fadeMs`; `trigger` says what began it;
     * `against`: the fall of the sound it takes over from ('linear',
     * 'cos', 'out'), whose complement it rises as (null: as sin).
     * `refade`: a function giving `{ fadeMs, against }`, asked again when
     * the music first really sounds (the Mac app: at the first press), whose
     * answer then replaces `fadeMs` and `against`.
     */
    takeover({ trigger, fadeMs, against = null, refade = null }) {
      if (started || disposed) return false;
      started = true;
      by = trigger;
      build();
      entrance = typeof refade === 'function' ? refade : null;
      takeoverFade = { ms: Math.max(0, fadeMs), against: against ?? null };
      settle(Math.max(0, fadeMs), times.switchMs, against ?? null);
      return true;
    },
    setMusic(on) {
      if (music === Boolean(on)) return;
      music = Boolean(on);
      settle(times.switchMs, times.switchMs);
    },
    setYield(on) {
      if (yielded === Boolean(on)) return;
      yielded = Boolean(on);
      settle(times.yieldInMs, times.yieldOutMs);
    },
    setHidden(on) {
      if (hidden === Boolean(on)) return;
      hidden = Boolean(on);
      settle(times.hideInMs, times.hideOutMs);
    },
    /**
     * The lasting background level (0..1; 1 until asked), over `fadeMs` on
     * an S-curve: the last node carries it, so it holds through everything
     * else (SPEC 24.5).
     */
    setBed(level, fadeMs = times.bedFadeMs ?? 1500) {
      if (disposed) return;
      bed.ramp(levelOf(level), Number.isFinite(fadeMs) ? fadeMs : 0);
      scheduleOut();
    },
    /** The dip while a voice speaks (0..1; 1 when none), as setBed. */
    setDuck(level, fadeMs = times.duckFadeMs ?? 250) {
      if (disposed) return;
      duck.ramp(levelOf(level), Number.isFinite(fadeMs) ? fadeMs : 0);
      scheduleOut();
    },
    /** A pointer or key press: a refused start may sound now. */
    unlock() {
      // Nothing to start while it should be quiet (switched off: its
      // context stays stopped).
      if (!started || disposed || !wanted()) return;
      if (context && context.state !== 'running') {
        try {
          context.resume()?.then?.(
            () => {
              if (wanted()) playAll();
            },
            () => {},
          );
        } catch {
          // Still refused.
        }
      }
      if (wanted() && (locked || !wantPlay)) playAll();
    },
    save,
    get started() {
      return started;
    },
    /** It has really sounded (its takeover's rise ran). */
    get sounded() {
      return sounded;
    },
    state() {
      const voice = (index) => {
        const v = voices[index];
        if (!v) return null;
        return {
          time: v.element?.currentTime ?? null,
          duration: Number.isFinite(v.element?.duration)
            ? v.element.duration
            : null,
          paused: v.element?.paused ?? true,
          level: v.level ? v.level.value : 0,
          volume: v.element?.volume ?? null,
          error: v.element?.error?.code ?? null,
          network: v.element?.networkState ?? null,
          ready: v.element?.readyState ?? null,
        };
      };
      return {
        phase: disposed
          ? 'gone'
          : !started
            ? 'waiting'
            : locked
              ? 'locked'
              : wanted()
                ? 'playing'
                : 'quiet',
        mode,
        trigger: by,
        takeoverFade,
        // A rise waits for the element to play.
        riseWaits: Boolean(rise),
        sounded,
        gain,
        master: master ? master.level.value : 0,
        masterTo: master ? master.level.to : 0,
        // The last node: MUSIC_GAIN x bed x duck (SPEC 24.5).
        bed: bed.value,
        bedTo: bed.to,
        duck: duck.value,
        duckTo: duck.to,
        out: outAt(now()),
        music,
        yielded,
        hidden,
        active,
        crossing: Boolean(crossing),
        loops,
        kicks,
        context: context ? context.state : null,
        audioTime: context ? context.currentTime : null,
        voices: [voice(0), voice(1)],
      };
    },
    dispose() {
      disposed = true;
      window.clearInterval(ticker);
      window.clearTimeout(pauseTimer);
      pauseAll();
      context?.close?.()?.catch?.(() => {});
    },
  };
}

/** The app's own sound plays now (the radio, a voice session, a video). */
export function appSoundPlaying(document, voiceLive = () => false) {
  try {
    if (
      document
        .getElementById('title-bar')
        ?.classList.contains('radio-broadcasting')
    )
      return true;
    for (const element of document.querySelectorAll('audio, video'))
      if (!element.paused && !element.muted && element.volume > 0) return true;
    return Boolean(voiceLive());
  } catch {
    return false;
  }
}

/** The app is shown: no opening over it, its loading screen gone. */
export function appShown(document) {
  if (document.getElementById('mx-intro')) return false;
  const loading = document.getElementById('loading-screen');
  return !loading || loading.classList.contains('hidden');
}

/**
 * Start the app's music in this page (main.js). Returns the music, or null
 * (no document).
 * - The Mac app: every page of it carries data-mx-shell on <html>, written
 *   by its preload before any page script (desktop/src/preload/
 *   appPreload.cjs): 'overlay' in the launch window, whose opening the
 *   shell shows as an overlay above this page; 'page' in a later window
 *   while the opening is on; 'off' without the opening; 'gone' once the
 *   shell says the overlay is gone. Any value is the app's page: the
 *   opening's own page never loads main.js.
 * - Its reveal: under the overlay ('overlay'), data-mx-handoff="go" or
 *   data-mx-shell="gone", whichever comes first, also when the page loads
 *   with it already said (a reload after the handoff). Only the launch
 *   window is told of a reveal, so a window with no overlay above it
 *   ('page', 'off') is revealed once the app is shown (appShown: its own
 *   loading page gone), as on the web.
 * - Without the attribute: the web.
 * - Jarvis (`jarvis.on`, SPEC 24.3 point 5; off: all of the above exactly):
 *   the mark is `markMs` after the reveal (the Mac app) or after the app is
 *   shown (the web). At the mark the music takes its bed (`bed`): over
 *   `bedFadeMs` if it already sounds, else at once, so that it comes in at
 *   the bed. The Mac app: the takeover is at the mark instead of 2.5 s
 *   after the reveal (still earlier at the first `mixantir:app-sound`,
 *   then at the full level until the mark), with the same rise against the
 *   shell's 1 s fall. The web: a splash song still playing at the mark is
 *   stopped with the opening's own 1 s fade for another sound of the page
 *   (a `gev:app-sound` of kind MUSIC_MARK_KIND, which the opening's
 *   director hears and the music ignores; the song's own stop() if no
 *   director answers), and the music rises against that stop as it does
 *   at every stop; with no splash song the music comes in from silence at
 *   the mark. A splash song that ends or is stopped before the mark is
 *   taken over at the full level as before, and goes to the bed at the
 *   mark.
 * @param {object} [options]
 * @param {Window} [options.window]
 * @param {() => boolean} [options.voiceLive] a voice session sounds
 * @param {{ on: boolean, markMs?: number, bed?: number, bedFadeMs?: number }} [options.jarvis]
 * @param {Function} [options.createImpl] for tests
 * @param {Function} [options.watchSongsImpl] for tests
 */
export function startAmbience({
  window = globalThis,
  voiceLive = () => false,
  jarvis = null,
  createImpl = createAmbience,
  watchSongsImpl = watchSongs,
  times = MUSIC_TIMES,
} = {}) {
  const document = window.document;
  const html = document?.documentElement;
  if (!html) return null;
  const mac = html.getAttribute('data-mx-shell') !== null;
  const settings = readSoundSettings(window);
  const music = createImpl({ window, times, music: settings.music });
  const listen = (target, name, handler, options) =>
    target.addEventListener(name, handler, options);

  // Jarvis: the mark and the bed (SPEC 24.3 point 5).
  const jarvisOn = jarvis?.on === true;
  const markMs =
    Number.isFinite(jarvis?.markMs) && jarvis.markMs >= 0
      ? jarvis.markMs
      : JARVIS_MUSIC.markMs;
  const bedLevel = Number.isFinite(jarvis?.bed)
    ? Math.min(1, Math.max(0, jarvis.bed))
    : JARVIS_MUSIC.bed;
  const bedFadeMs =
    Number.isFinite(jarvis?.bedFadeMs) && jarvis.bedFadeMs >= 0
      ? jarvis.bedFadeMs
      : (times.bedFadeMs ?? MUSIC_TIMES.bedFadeMs);
  let marked = false;
  /** The mark: the bed, faded if the music sounds already, else at once. */
  const takeBed = () => {
    marked = true;
    music.setBed?.(bedLevel, music.sounded ? bedFadeMs : 0);
  };

  listen(window, SETTINGS_EVENT, (event) => {
    if (typeof event?.detail?.music === 'boolean')
      music.setMusic(event.detail.music);
  });
  const isHidden = () => document.visibilityState === 'hidden';
  music.setHidden(isHidden());
  listen(document, 'visibilitychange', () => music.setHidden(isHidden()));
  listen(window, 'pagehide', () => music.save());

  // Giving way to the app's own sounds.
  const now = () => window.performance?.now?.() ?? Date.now();
  let holdUntil = 0;
  let seen = false;
  let quiet = 0;
  const yieldNow = () => {
    seen = false;
    quiet = 0;
    holdUntil = now() + times.yieldHoldMs;
    music.setYield(true);
  };
  listen(window, OWN_SOUND_EVENT, (event) => {
    // The music's own word to the opening at the mark is no app sound.
    if (event?.detail?.kind === MUSIC_MARK_KIND) return;
    yieldNow();
  });
  listen(
    document,
    'play',
    (event) => {
      const target = event.target;
      if (!target || target.muted || !(target.volume > 0)) return;
      yieldNow();
      seen = true;
    },
    true,
  );
  const poll = window.setInterval(() => {
    const state = music.state();
    // A voice session counts once it was announced (gev:app-sound): its
    // status alone may be a text chat, which has no sound.
    const playing = appSoundPlaying(
      document,
      () => state.yielded && voiceLive(),
    );
    if (playing) {
      seen = true;
      quiet = 0;
      if (!state.yielded) music.setYield(true);
      return;
    }
    quiet += 1;
    if (state.yielded && ((seen && quiet >= 2) || (!seen && now() > holdUntil)))
      music.setYield(false);
  }, times.pollMs);

  // A refused start sounds at the first press. Not every press can: the
  // browser does not count Escape (nor a modifier key alone) as a user
  // activation, so after an Escape the context's resume() is refused again,
  // quietly (both refusals are caught in unlock() and playAll()), and the
  // next click or other key starts the music.
  const press = () => music.unlock();
  for (const name of ['pointerdown', 'keydown'])
    listen(window, name, press, { capture: true, passive: true });

  let watchTimer = null;
  if (mac) {
    // The shell plays the splash song (none with 'off'). The takeover's
    // clock starts at the reveal (see above): the attributes are watched as
    // they change, and a tick looks for the app being shown.
    const shellSong = html.getAttribute('data-mx-shell') !== 'off';
    // The splash song plays at most 50 s: music that first sounds within
    // 50 s of the page's start may meet it, and the shell then fades it out
    // linearly over 1 s as this page sounds; the music rises against that
    // fall. Asked at the takeover and again when the music really sounds
    // (refade): with no activation yet, that is the first press.
    const fade = () =>
      shellSong && now() <= times.shellSongWithinMs
        ? { fadeMs: times.shellSongFadeMs, against: 'linear' }
        : { fadeMs: times.appFadeMs, against: null };
    let revealTimer = null;
    let observer = null;
    const revealedBy = () => {
      const shell = html.getAttribute('data-mx-shell');
      if (html.getAttribute('data-mx-handoff') === 'go' || shell === 'gone')
        return 'app-reveal';
      if (shell !== 'overlay' && appShown(document)) return 'app-shown';
      return null;
    };
    const stopWatching = () => {
      observer?.disconnect();
      observer = null;
      window.clearInterval(watchTimer);
      watchTimer = null;
    };
    const check = () => {
      // With Jarvis the reveal is watched for its mark even once an app
      // sound has started the music.
      if (revealTimer !== null || (!jarvisOn && music.started)) {
        stopWatching();
        return;
      }
      const trigger = revealedBy();
      if (!trigger) return;
      stopWatching();
      revealTimer = window.setTimeout(
        () => {
          if (jarvisOn) takeBed();
          music.takeover({ trigger, ...fade(), refade: fade });
        },
        jarvisOn ? markMs : times.appDelayMs,
      );
    };
    check();
    if (revealTimer === null) {
      if (typeof window.MutationObserver === 'function') {
        observer = new window.MutationObserver(check);
        observer.observe(html, {
          attributes: true,
          attributeFilter: ['data-mx-handoff', 'data-mx-shell'],
        });
      }
      watchTimer = window.setInterval(check, times.tickMs);
    }
    listen(window, APP_SOUND_EVENT, () => {
      if (
        music.takeover({ trigger: 'app-sound', ...fade(), refade: fade }) &&
        !jarvisOn
      ) {
        window.clearTimeout(revealTimer);
        stopWatching();
      }
      music.unlock();
    });
  } else {
    // The page owns the splash song: take over over its own last seconds,
    // or from the moment a stop's fade begins (the song tells its watchers
    // then, and a tick looks too).
    let splash = null;
    // Jarvis: when the app was first seen shown, and the mark's timer.
    let shownAt = null;
    const atMark = () => {
      takeBed();
      if (music.started) return;
      const plays = () => splash && !splash.over && !splash.stopping;
      if (plays()) {
        // The opening's own 1 s fade for another sound of the page.
        try {
          const Event = window.CustomEvent ?? globalThis.CustomEvent;
          window.dispatchEvent(
            new Event(OWN_SOUND_EVENT, { detail: { kind: MUSIC_MARK_KIND } }),
          );
        } catch {
          // No events here: the song's own stop below.
        }
        // No director heard it (a song without its opening): the song's own
        // stop, over the same 1 s.
        if (plays()) {
          try {
            splash.stop?.(MUSIC_TIMES.shellSongFadeMs, 'linear');
          } catch {
            // Its business.
          }
        }
      }
      watch();
    };
    const watch = () => {
      if (jarvisOn && shownAt === null && appShown(document)) {
        shownAt = now();
        window.setTimeout(atMark, markMs);
      }
      if (music.started) {
        if (!jarvisOn || shownAt !== null) window.clearInterval(watchTimer);
        return;
      }
      if (splash && !splash.over) {
        const stop = splash.stopping;
        if (stop && stop.ms >= 50) {
          const left = stop.ms - (now() - stop.atMs);
          if (left > 0)
            music.takeover({
              trigger: 'splash-stop',
              fadeMs: left,
              against: stop.curve ?? 'linear',
            });
          return;
        }
        const element = splash.audio;
        const length = element?.duration;
        const left = Number.isFinite(length)
          ? length - element.currentTime
          : Infinity;
        if (
          splash.tail ||
          (splash.finishing && left <= times.webTakeoverMs / 1000)
        )
          music.takeover({
            trigger: 'splash-tail',
            fadeMs: Math.max(0, Math.min(times.webTakeoverMs, left * 1000)),
          });
        return;
      }
      if (!appShown(document)) return;
      // With Jarvis the music comes in from silence at the mark, at the bed.
      if (jarvisOn && !marked) return;
      music.takeover({
        trigger: splash ? 'splash-gone' : 'no-splash',
        fadeMs: times.silentFadeMs,
      });
    };
    watchSongsImpl((song, what) => {
      splash = song;
      if (what === 'tail' || what === 'stop') watch();
    });
    watchTimer = window.setInterval(watch, times.tickMs);
  }

  try {
    Object.defineProperty(window, '__mixantirSound', {
      configurable: true,
      value: Object.freeze({
        state: () => ({
          ...music.state(),
          host: mac ? 'mac' : 'web',
          jarvis: { on: jarvisOn, markMs, bed: bedLevel, marked },
        }),
      }),
    });
  } catch {
    // No debug surface.
  }
  void poll;
  return music;
}
