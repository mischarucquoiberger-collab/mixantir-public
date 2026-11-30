/**
 * The motion sounds: the globe's camera heard as it moves, made in code
 * with Web Audio (no sound file), quiet and layered.
 *
 * 1. The zoom lens: three sines an octave apart whose common pitch follows
 *    the logarithm of the camera's height (one octave per factor of ten,
 *    higher when nearer), each under a fixed bell over frequency centred at
 *    320 Hz, so zooming in seems to rise without end (a Shepard glide).
 *    Their level follows the speed of the log-height (attack 40 ms, release
 *    250 ms). Beside them band-passed noise, its centre 500 Hz to 2.5 kHz
 *    with the speed.
 * 2. Detents: a 30 ms sine ping at every power of ten in kilometres from
 *    10,000 km to 100 m, its pitch naming the level, at most one per 120 ms.
 * 3. Turn and tilt: low-passed noise near 300 Hz following the angular
 *    speed, panned a little to the side the view moves to.
 * 4. Flights: the layers follow by themselves; when a flight of more than
 *    1.2 s ends (still for 150 ms) a soft arrival, a low thump.
 *
 * Manners: one gain and a compressor into the destination; every level
 * change is a curve on the audio clock; the sources start once and stay at
 * zero. Silent while the page is hidden, while another surface owns the
 * screen, and (all but a half-level arrival) while the FOLLOW THE SUN patrol
 * moves the camera. The AudioContext is made at the first press or key only
 * and suspended after 20 s of stillness or of a hidden page; the switch's
 * off closes it, each graph on its own timer. It never sends
 * `mixantir:app-sound` (the music takes that as its cue) and nothing here
 * throws or logs when audio is refused.
 *
 * Contracts: localStorage 'mixantir.sound.motion' ('0' off, else on);
 * window event 'mixantir:sound-settings' (detail.motion).
 * window.__mixantirMotion.state() gives plain data for checks.
 */

export const MOTION_STORAGE_KEY = 'mixantir.sound.motion';
export const SOUND_SETTINGS_EVENT = 'mixantir:sound-settings';

export const MOTION_TIMES = Object.freeze({
  sampleMs: 1000 / 30,
  attackS: 0.04,
  releaseS: 0.25,
  // A level not refreshed this long after its last sample falls by itself.
  staleS: 0.12,
  detentGapMs: 120,
  detentS: 0.03,
  arrivalAfterMs: 1200,
  arrivalStillMs: 150,
  arrivalS: 0.18,
  // The sampler sleeps once the camera stood this long and all is quiet.
  sleepAfterMs: 600,
  suspendAfterMs: 20000,
  closeAfterOffMs: 200,
});

/** Bell centre and the lowest partial: 113 Hz, 226 Hz, 452 Hz at a detent. */
export const BELL_CENTRE_HZ = 320;
export const BELL_SIGMA_OCTAVES = 0.5;
export const PARTIAL_BASE_HZ = BELL_CENTRE_HZ / Math.pow(2, 1.5);
export const PARTIALS = 3;
/** Decades of height per second that give the full lens level. */
export const LENS_FULL_DECADES_PER_S = 1.5;
/** Under this the lens is still (a ground clamp, the ellipsoid's shape). */
export const LENS_DEAD_DECADES_PER_S = 0.02;
export const TURN_FULL_RAD_PER_S = 2.5;
export const TURN_DEAD_RAD_PER_S = 0.03;
export const PAN_MAX = 0.35;
export const AIR_LOW_HZ = 500;
export const AIR_HIGH_HZ = 2500;
export const WIND_HZ = 300;
/** The detents, in log10 of kilometres: 10,000 km down to 100 m. */
export const DETENT_TOP = 4;
export const DETENT_BOTTOM = -1;

/*
 * Levels (linear, before the bus). The bus and compressor are set so the
 * loudest moment (a full-speed zoom with a detent) peaks near -20 dBFS,
 * quieter than the click (-14 dBFS) and far under the music.
 */
const LEVELS = Object.freeze({
  lens: 0.065,
  air: 0.065,
  wind: 0.11,
  detent: 0.04,
  thump: 0.09,
  overtone: 0.01,
  bus: 1,
});
// The compressor is a guard, never in play at these levels: a threshold
// of -10 dB, knee 6, ratio 12. Chrome adds a fixed makeup gain of
// (1 / gain at 0 dBFS)^0.6; the bus takes it back out.
const COMPRESSOR = Object.freeze({
  threshold: -10,
  knee: 6,
  ratio: 12,
  attack: 0.003,
  release: 0.25,
});

// The layer levels (0 to 1) as gains: the lens's level scales partials
// already weighted by LEVELS.lens.
const SCALE = Object.freeze({ lens: 1, air: LEVELS.air, wind: LEVELS.wind });

const clamp01 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const SILENT = 1e-3;

/** The camera height as octaves of the lens: -log10(km), up when nearer. */
export function octavesOf(heightM) {
  return -Math.log10(heightM / 1000);
}

/** The fixed bell over frequency (1 at its centre). */
export function bellWeight(freqHz) {
  const x = Math.log2(freqHz / BELL_CENTRE_HZ) / BELL_SIGMA_OCTAVES;
  return Math.exp(-0.5 * x * x);
}

/**
 * The lens's three partials at a height: `out[0..2]` the frequencies, low
 * to high, an octave apart; `out[3..5]` their weights under the bell,
 * summing to 1. Writes into `out` (a Float64Array(6)) and returns it.
 */
export function lensPartials(heightM, out = new Float64Array(6)) {
  const oct = octavesOf(heightM);
  const frac = oct - Math.floor(oct);
  let sum = 0;
  for (let k = 0; k < PARTIALS; k++) {
    const f = PARTIAL_BASE_HZ * Math.pow(2, k + frac);
    out[k] = f;
    const w = bellWeight(f);
    out[PARTIALS + k] = w;
    sum += w;
  }
  for (let k = 0; k < PARTIALS; k++) out[PARTIALS + k] /= sum;
  return out;
}

/** The lens level for a speed of the log-height (decades per second). */
export function lensLevel(decadesPerS) {
  const v = Math.abs(decadesPerS);
  if (!(v > LENS_DEAD_DECADES_PER_S)) return 0;
  return Math.pow(
    clamp01(
      (v - LENS_DEAD_DECADES_PER_S) /
        (LENS_FULL_DECADES_PER_S - LENS_DEAD_DECADES_PER_S),
    ),
    0.6,
  );
}

/** The air's band centre for a speed of the log-height. */
export function airCentre(decadesPerS) {
  const s = clamp01(Math.abs(decadesPerS) / LENS_FULL_DECADES_PER_S);
  return AIR_LOW_HZ + (AIR_HIGH_HZ - AIR_LOW_HZ) * s;
}

/**
 * The detent crossed going from `prevLog` to `log` (log10 of km): the power
 * of ten reached or passed nearest `log`, from DETENT_TOP to DETENT_BOTTOM,
 * or NaN. A height exactly at a power of ten counts once, on reaching it.
 */
export function detentCrossed(prevLog, log) {
  if (!Number.isFinite(prevLog) || !Number.isFinite(log)) return NaN;
  if (log < prevLog) {
    const n = Math.max(Math.ceil(log), DETENT_BOTTOM);
    return n < prevLog && n <= DETENT_TOP && n >= log ? n + 0 : NaN;
  }
  if (log > prevLog) {
    const n = Math.min(Math.floor(log), DETENT_TOP);
    return n > prevLog && n >= DETENT_BOTTOM && n <= log ? n : NaN;
  }
  return NaN;
}

/** Whether a detent may sound now, the last having sounded at `lastAtMs`. */
export function detentDue(lastAtMs, nowMs) {
  return nowMs - lastAtMs >= MOTION_TIMES.detentGapMs;
}

/** A detent's pitch: a major third up per level nearer (523 Hz at 10,000 km). */
export function detentFrequency(level) {
  return 523.25 * Math.pow(2, ((DETENT_TOP - level) * 4) / 12);
}

/** The wind level for an angular speed (radians per second). */
export function turnLevel(radPerS) {
  const w = Math.abs(radPerS);
  if (!(w > TURN_DEAD_RAD_PER_S)) return 0;
  return Math.pow(
    clamp01(
      (w - TURN_DEAD_RAD_PER_S) / (TURN_FULL_RAD_PER_S - TURN_DEAD_RAD_PER_S),
    ),
    0.7,
  );
}

/**
 * The wind's pan: toward the side the view moves to (`sideRate` along the
 * view's right, positive to the right), at most PAN_MAX, by its share of
 * the whole turn rate.
 */
export function turnPan(sideRate, turnRate) {
  if (!(Math.abs(turnRate) > 0) || !Number.isFinite(sideRate)) return 0;
  const share = Math.max(-1, Math.min(1, sideRate / Math.abs(turnRate)));
  return PAN_MAX * share;
}

/**
 * An envelope as the audio clock runs it: from `from` toward `target` with
 * time constant `tau` from `t0`, and, when `staleAt` is finite, from there
 * toward 0 with the release's constant. Values under 1e-3 read as 0.
 */
export function levelAt(env, t) {
  const toward = (from, target, since, tau) =>
    since <= 0 ? from : target + (from - target) * Math.exp(-since / tau);
  let v;
  if (Number.isFinite(env.staleAt) && t > env.staleAt) {
    const atStale = toward(env.from, env.target, env.staleAt - env.t0, env.tau);
    v = toward(atStale, 0, t - env.staleAt, env.releaseTau);
  } else {
    v = toward(env.from, env.target, t - env.t0, env.tau);
  }
  return v < SILENT ? 0 : v;
}

/** Time constants: 95% of the way within the attack, 99% within the release. */
const ATTACK_TAU = MOTION_TIMES.attackS / 3;
const RELEASE_TAU = MOTION_TIMES.releaseS / 5;

function readMotionSetting(storage) {
  try {
    return storage?.getItem(MOTION_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Start the motion sounds.
 * @param {object} [options]
 * @param {Window} [options.windowRef]
 * @param {Document} [options.documentRef]
 * @param {Storage} [options.storage]
 * @param {Function} [options.createContext] Makes the AudioContext.
 * @param {Function} [options.camera] Returns the camera port (pose, on,
 *   onCommand, flying), or null.
 * @param {Function} [options.frame] Returns the frame port (on), or null.
 * @param {Function} [options.screenOwned] True while another surface owns
 *   the screen (the camera wall, the cockpit...).
 * @param {Function} [options.patrolling] True while the FOLLOW THE SUN
 *   patrol moves the camera.
 * @param {Function} [options.now] Clock in ms.
 * @returns {Function} Removes every listener and closes the context.
 */
export function startMotionSound(options = {}) {
  const win = options.windowRef ?? globalThis.window;
  if (!win?.addEventListener) return () => {};
  const doc = options.documentRef ?? win.document;
  const now = options.now ?? (() => win.performance?.now?.() ?? Date.now());
  const cameraOf = options.camera ?? (() => null);
  const frameOf = options.frame ?? (() => null);
  const screenOwned = options.screenOwned ?? (() => false);
  const patrolling = options.patrolling ?? (() => false);
  const createContext =
    options.createContext ??
    (() => {
      const Ctor = win.AudioContext ?? win.webkitAudioContext;
      return Ctor ? new Ctor({ latencyHint: 'interactive' }) : null;
    });
  let storage = options.storage;
  if (storage === undefined) {
    try {
      storage = win.localStorage;
    } catch {
      storage = null;
    }
  }

  const quiet = (fn) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };

  let enabled = readMotionSetting(storage);
  let gestured = false;
  let broken = false;
  let disposed = false;
  /** The graph: null until the first gesture, again after the switch goes off. */
  let g = null;

  // Counters and the debug readings (plain numbers, kept, never allocated).
  let detents = 0;
  let arrivals = 0;
  let samples = 0;
  let sampleMsSum = 0;
  let sampleMsMax = 0;
  let lastPitchHz = 0;
  let lastOctaves = NaN;
  let lastHeight = NaN;
  let lastPan = 0;
  let silencedBy = 'none';

  // Envelopes the debug state reads, mirroring what the gains were told.
  const envelope = () => ({
    from: 0,
    target: 0,
    t0: 0,
    tau: ATTACK_TAU,
    releaseTau: RELEASE_TAU,
    staleAt: Infinity,
  });
  const env = { lens: envelope(), air: envelope(), wind: envelope() };

  // The sampler's own state: previous eye and height, no objects per sample.
  const prev = new Float64Array(10);
  const partials = new Float64Array(6);
  const lastFreq = new Float64Array(PARTIALS);
  let havePrev = false;
  let prevAt = 0;
  let lastSampleAt = -Infinity;
  let awake = false;
  let movingSince = 0;
  let lastMovedAt = 0;
  let flightSeen = false;
  let lastDetentAt = -Infinity;
  let suspendTimer = null;
  // The graphs the switch let go, each waiting for its own close (timer id
  // to graph): quick flips leave several, and none may run on.
  const closing = new Map();

  const audioTime = () => (g ? g.ctx.currentTime : 0);

  function buildGraph() {
    const ctx = createContext();
    if (!ctx) {
      broken = true;
      return null;
    }
    const made = { ctx, sources: [] };
    const gainAtZero = () => {
      const node = ctx.createGain();
      node.gain.value = 0;
      return node;
    };
    // Bus, guard, destination.
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = COMPRESSOR.threshold;
    compressor.knee.value = COMPRESSOR.knee;
    compressor.ratio.value = COMPRESSOR.ratio;
    compressor.attack.value = COMPRESSOR.attack;
    compressor.release.value = COMPRESSOR.release;
    const bus = ctx.createGain();
    // Take Chrome's makeup gain back out: at 0 dBFS the curve gives
    // threshold + (0 - threshold) / ratio past the knee.
    const fullRange =
      COMPRESSOR.threshold - COMPRESSOR.threshold / COMPRESSOR.ratio;
    bus.gain.value = LEVELS.bus * Math.pow(10, (0.6 * fullRange) / 20);
    bus.connect(compressor);
    compressor.connect(ctx.destination);
    made.bus = bus;
    made.compressor = compressor;

    // Two seconds of white noise, made once, looped by two sources.
    const rate = ctx.sampleRate;
    const length = Math.round(rate * 2);
    const noise = ctx.createBuffer(1, length, rate);
    const data = noise.getChannelData(0);
    let seed = 0x6d6f7469;
    for (let i = 0; i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      data[i] = seed / 2147483648 - 1;
    }

    // 1. The lens.
    const lens = gainAtZero();
    lens.connect(bus);
    made.lens = lens;
    made.partialGains = [];
    made.oscillators = [];
    lensPartials(Number.isFinite(lastHeight) ? lastHeight : 2e7, partials);
    for (let k = 0; k < PARTIALS; k++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = partials[k];
      lastFreq[k] = partials[k];
      const pg = ctx.createGain();
      pg.gain.value = partials[PARTIALS + k] * LEVELS.lens;
      osc.connect(pg);
      pg.connect(lens);
      made.oscillators.push(osc);
      made.partialGains.push(pg);
      made.sources.push(osc);
    }
    // The air through the lens.
    const airSource = ctx.createBufferSource();
    airSource.buffer = noise;
    airSource.loop = true;
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = AIR_LOW_HZ;
    airFilter.Q.value = 1.4;
    const air = gainAtZero();
    airSource.connect(airFilter);
    airFilter.connect(air);
    air.connect(bus);
    made.air = air;
    made.airFilter = airFilter;
    made.sources.push(airSource);

    // 3. The wind.
    const windSource = ctx.createBufferSource();
    windSource.buffer = noise;
    windSource.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = WIND_HZ;
    windFilter.Q.value = 0.7;
    const wind = gainAtZero();
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    windSource.connect(windFilter);
    windFilter.connect(wind);
    if (panner) {
      panner.pan.value = 0;
      wind.connect(panner);
      panner.connect(bus);
    } else {
      wind.connect(bus);
    }
    made.wind = wind;
    made.panner = panner;
    made.sources.push(windSource);

    // Every source starts once, at zero level; the noise loops are read
    // from different places so the two do not match.
    const t = ctx.currentTime;
    for (const osc of made.oscillators) osc.start(t);
    airSource.start(t, 0);
    windSource.start(t, 1.1);
    return made;
  }

  function ensureGraph() {
    if (g || broken || !enabled || !gestured || disposed) return g;
    try {
      g = buildGraph();
      // A new context's clock starts at 0: so do the envelopes.
      if (g)
        for (const e of [env.lens, env.air, env.wind]) {
          e.from = 0;
          e.target = 0;
          e.t0 = 0;
          e.staleAt = Infinity;
        }
    } catch {
      broken = true;
      quiet(() => g?.ctx?.close?.()?.catch?.(() => {}));
      g = null;
    }
    return g;
  }

  function resume() {
    if (!g) return;
    win.clearTimeout(suspendTimer);
    suspendTimer = null;
    if (g.ctx.state === 'suspended')
      quiet(() => g.ctx.resume?.()?.catch?.(() => {}));
  }

  /** Move a param toward `value`: from where it is, on the audio clock. */
  function glide(param, value, tau, t) {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(t);
    } else {
      param.cancelScheduledValues(t);
      param.setValueAtTime(param.value, t);
    }
    param.setTargetAtTime(value, t, tau);
  }

  /**
   * Set one layer's level: up in the attack, down in the release, and
   * falling by itself if no sample refreshes it.
   */
  function setLevel(name, node, target, t, stale = true) {
    const scale = SCALE[name];
    const e = env[name];
    const current = levelAt(e, t);
    if (current === 0 && target === 0 && e.target === 0) return;
    const tau = target > current ? ATTACK_TAU : RELEASE_TAU;
    e.from = current;
    e.target = target;
    e.t0 = t;
    e.tau = tau;
    e.staleAt = stale && target > 0 ? t + MOTION_TIMES.staleS : Infinity;
    if (!node) return;
    quiet(() => {
      glide(node.gain, target * scale, tau, t);
      if (Number.isFinite(e.staleAt))
        node.gain.setTargetAtTime(0, e.staleAt, RELEASE_TAU);
    });
  }

  function silenceAll(reason) {
    silencedBy = reason;
    const t = audioTime();
    setLevel('lens', g?.lens, 0, t, false);
    setLevel('air', g?.air, 0, t, false);
    setLevel('wind', g?.wind, 0, t, false);
  }

  function ping(freq, level, lengthS, t) {
    const ctx = g.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.003);
    gain.gain.setTargetAtTime(0, t + 0.003, lengthS / 4);
    osc.connect(gain);
    gain.connect(g.bus);
    // A sine starts at phase 0: a zero crossing.
    osc.start(t);
    osc.stop(t + lengthS * 1.6);
    osc.onended = () =>
      quiet(() => {
        osc.disconnect();
        gain.disconnect();
      });
    return osc;
  }

  function playDetent(level, t) {
    quiet(() =>
      ping(detentFrequency(level), LEVELS.detent, MOTION_TIMES.detentS, t),
    );
  }

  function playArrival(scale, t) {
    quiet(() => {
      const ctx = g.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(90, t);
      osc.frequency.exponentialRampToValueAtTime(60, t + MOTION_TIMES.arrivalS);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(LEVELS.thump * scale, t + 0.012);
      gain.gain.setTargetAtTime(0, t + 0.012, MOTION_TIMES.arrivalS / 4);
      osc.connect(gain);
      gain.connect(g.bus);
      osc.start(t);
      osc.stop(t + MOTION_TIMES.arrivalS * 1.8);
      osc.onended = () =>
        quiet(() => {
          osc.disconnect();
          gain.disconnect();
        });
      ping(880, LEVELS.overtone * scale, MOTION_TIMES.arrivalS * 0.6, t);
    });
  }

  function quietReason() {
    if (!enabled) return 'off';
    if (doc?.visibilityState === 'hidden' || doc?.hidden) return 'hidden';
    if (quiet(screenOwned)) return 'screen';
    if (quiet(patrolling)) return 'patrol';
    return 'none';
  }

  function armSuspend() {
    if (!g || suspendTimer !== null) return;
    suspendTimer = win.setTimeout(() => {
      suspendTimer = null;
      if (g && !awake && g.ctx.state === 'running')
        quiet(() => g.ctx.suspend?.()?.catch?.(() => {}));
    }, MOTION_TIMES.suspendAfterMs);
  }

  function wake() {
    if (disposed || !enabled) return;
    if (!awake) {
      awake = true;
      havePrev = false;
      lastSampleAt = -Infinity;
    }
    // Awake for a while at least: a flight's first frames may not move yet,
    // and the camera's moveStart has gone by.
    lastMovedAt = now();
    win.clearTimeout(suspendTimer);
    suspendTimer = null;
  }

  function sleep() {
    awake = false;
    havePrev = false;
    movingSince = 0;
    flightSeen = false;
    armSuspend();
  }

  /** One reading of the camera and everything that follows from it. */
  function sample(nowMs) {
    const cam = cameraOf();
    if (!cam) return;
    const pose = cam.pose();
    const h = pose.height;
    if (!(h > 0) || !Number.isFinite(h)) return;
    const p = pose.position;
    const d = pose.direction;
    const u = pose.up;
    const r = pose.right;
    const logH = Math.log10(h / 1000);
    lastHeight = h;
    lastOctaves = -logH;
    if (!havePrev) {
      prev[0] = p.x;
      prev[1] = p.y;
      prev[2] = p.z;
      prev[3] = d.x;
      prev[4] = d.y;
      prev[5] = d.z;
      prev[6] = u.x;
      prev[7] = u.y;
      prev[8] = u.z;
      prev[9] = logH;
      prevAt = nowMs;
      havePrev = true;
      return;
    }
    const dt = (nowMs - prevAt) / 1000;
    if (!(dt > 0)) return;

    // Height: decades per second.
    const vLog = (logH - prev[9]) / dt;
    // Sideways travel, over the height: the ground sweeping past.
    const dpx = p.x - prev[0];
    const dpy = p.y - prev[1];
    const dpz = p.z - prev[2];
    const len = Math.hypot(p.x, p.y, p.z) || 1;
    const nx = p.x / len;
    const ny = p.y / len;
    const nz = p.z / len;
    const radial = dpx * nx + dpy * ny + dpz * nz;
    const lx = dpx - radial * nx;
    const ly = dpy - radial * ny;
    const lz = dpz - radial * nz;
    const lateral = Math.hypot(lx, ly, lz) / h;
    // Turning: the view's own axes.
    const ddx = d.x - prev[3];
    const ddy = d.y - prev[4];
    const ddz = d.z - prev[5];
    const dux = u.x - prev[6];
    const duy = u.y - prev[7];
    const duz = u.z - prev[8];
    const dirTurn = Math.hypot(ddx, ddy, ddz);
    const upTurn = Math.hypot(dux, duy, duz);
    const turnRate = (lateral + Math.max(dirTurn, upTurn)) / dt;
    const sideRate =
      ((lx * r.x + ly * r.y + lz * r.z) / h +
        (ddx * r.x + ddy * r.y + ddz * r.z) +
        (dux * r.x + duy * r.y + duz * r.z)) /
      dt;

    prev[0] = p.x;
    prev[1] = p.y;
    prev[2] = p.z;
    prev[3] = d.x;
    prev[4] = d.y;
    prev[5] = d.z;
    prev[6] = u.x;
    prev[7] = u.y;
    prev[8] = u.z;
    const prevLog = prev[9];
    prev[9] = logH;
    prevAt = nowMs;

    const moved = Math.abs(vLog) > 1e-4 || turnRate > 1e-4;
    if (moved) {
      if (!movingSince) movingSince = nowMs;
      lastMovedAt = nowMs;
      if (cam.flying) flightSeen = true;
    }

    const reason = quietReason();
    const t = audioTime();
    if (reason !== 'none') {
      // Hidden, off, another surface's screen, or the patrol's moves.
      silenceAll(reason);
    } else {
      silencedBy = 'none';
      if (g) resume();
      // 1. The lens.
      const level = lensLevel(vLog);
      lensPartials(h, partials);
      lastPitchHz = partials[1];
      if (g) {
        quiet(() => {
          for (let k = 0; k < PARTIALS; k++) {
            const f = partials[k];
            const param = g.oscillators[k].frequency;
            const ratio = f / lastFreq[k];
            // A partial that wrapped round the octaves jumps at once: its
            // weight there is under 2%.
            if (ratio > 1.5 || ratio < 0.67) {
              param.cancelScheduledValues(t);
              param.setValueAtTime(f, t);
            } else {
              glide(param, f, 0.015, t);
            }
            lastFreq[k] = f;
            glide(
              g.partialGains[k].gain,
              partials[PARTIALS + k] * LEVELS.lens,
              0.015,
              t,
            );
          }
          glide(g.airFilter.frequency, airCentre(vLog), 0.03, t);
        });
      }
      setLevel('lens', g?.lens, level, t);
      setLevel(
        'air',
        g?.air,
        level * (0.4 + 0.6 * clamp01(Math.abs(vLog) / LENS_FULL_DECADES_PER_S)),
        t,
      );
      // 3. The wind, quieter under a zoom.
      const wind = turnLevel(turnRate) * (1 - 0.6 * level);
      setLevel('wind', g?.wind, wind, t);
      const pan = turnPan(sideRate, turnRate);
      if (g?.panner && Math.abs(pan - lastPan) > 0.01)
        quiet(() => glide(g.panner.pan, pan, 0.08, t));
      lastPan = pan;
      // 2. The detents.
      const crossed = detentCrossed(prevLog, logH);
      if (!Number.isNaN(crossed) && g && detentDue(lastDetentAt, nowMs)) {
        lastDetentAt = nowMs;
        detents += 1;
        playDetent(crossed, t);
      }
    }

    // 4. The arrival, once the camera has stood for 150 ms after a flight.
    if (
      !moved &&
      movingSince &&
      nowMs - lastMovedAt >= MOTION_TIMES.arrivalStillMs
    ) {
      const long = lastMovedAt - movingSince > MOTION_TIMES.arrivalAfterMs;
      if (
        long &&
        flightSeen &&
        g &&
        (reason === 'none' || reason === 'patrol')
      ) {
        resume();
        arrivals += 1;
        playArrival(reason === 'patrol' ? 0.5 : 1, t);
      }
      movingSince = 0;
      flightSeen = false;
    }

    if (
      !moved &&
      !movingSince &&
      nowMs - lastMovedAt >= MOTION_TIMES.sleepAfterMs &&
      levelAt(env.lens, t) === 0 &&
      levelAt(env.wind, t) === 0
    )
      sleep();
  }

  function onTick() {
    if (!awake || disposed) return;
    const at = now();
    if (at - lastSampleAt < MOTION_TIMES.sampleMs - 1) return;
    lastSampleAt = at;
    const t0 = now();
    try {
      sample(at);
    } catch {
      // A camera that cannot be read is a quiet one.
    }
    const spent = now() - t0;
    samples += 1;
    sampleMsSum += spent;
    if (spent > sampleMsMax) sampleMsMax = spent;
  }

  // The camera's own events wake the sampler; the frame loop's tick runs
  // it. Both are looked up again every 2 s and at every press: this starts
  // before the renderer binds, and a bound renderer's ports replace the
  // ones built before it (whose listeners then hear nothing more).
  let hookedCamera = null;
  let hookedFrame = null;
  let offMove = null;
  let offCommand = null;
  let offTick = null;
  let hookTimer = null;
  function onCommand(command) {
    if (command?.kind === 'flyTo' || command?.kind === 'flyToBounds') {
      flightSeen = true;
      wake();
    }
  }
  function hook() {
    if (disposed) return;
    const cam = quiet(cameraOf) ?? null;
    if (cam !== hookedCamera) {
      quiet(() => offMove?.());
      quiet(() => offCommand?.());
      offMove = null;
      offCommand = null;
      hookedCamera = cam;
      if (cam) {
        offMove = quiet(() => cam.on('moveStart', wake)) ?? null;
        offCommand = quiet(() => cam.onCommand?.(onCommand)) ?? null;
      }
    }
    const frame = quiet(frameOf) ?? null;
    if (frame !== hookedFrame) {
      quiet(() => offTick?.());
      offTick = null;
      hookedFrame = frame;
      if (frame) offTick = quiet(() => frame.on('preUpdate', onTick)) ?? null;
    }
  }
  function hookLoop() {
    hook();
    if (!disposed) hookTimer = win.setTimeout(hookLoop, 2000);
  }
  hookLoop();

  const onGesture = (event) => {
    if (!event.isTrusted) return;
    gestured = true;
    hook();
    if (!enabled) return;
    if (ensureGraph()) {
      resume();
      if (!awake) armSuspend();
    }
  };
  /** Every source of a graph stopped and its context closed. */
  function stopAndClose(graph) {
    quiet(() => {
      for (const source of graph.sources) quiet(() => source.stop());
    });
    quiet(() => graph.ctx.close?.()?.catch?.(() => {}));
  }

  const applySetting = (on) => {
    if (on === enabled) return;
    enabled = on;
    if (!on) {
      silenceAll('off');
      awake = false;
      const graph = g;
      g = null;
      if (graph) {
        // Faded first, then every node let go and the context closed: on
        // its own timer, which a later off does not cancel.
        const t = graph.ctx.currentTime;
        quiet(() => glide(graph.bus.gain, 0, 0.02, t));
        const id = win.setTimeout(() => {
          closing.delete(id);
          stopAndClose(graph);
        }, MOTION_TIMES.closeAfterOffMs);
        closing.set(id, graph);
      }
    } else {
      silencedBy = 'none';
      if (gestured && ensureGraph() && !awake) armSuspend();
    }
  };
  const onSettings = (event) => {
    const motion = event?.detail?.motion;
    if (typeof motion === 'boolean') applySetting(motion);
  };
  const onStorage = (event) => {
    if (event?.key === MOTION_STORAGE_KEY) applySetting(event.newValue !== '0');
  };
  const onVisibility = () => {
    if (doc?.visibilityState === 'hidden' || doc?.hidden) {
      silenceAll('hidden');
      // A hidden page gives no frames, so the sampler cannot fall asleep by
      // itself: asleep now, the context is suspended 20 s later. The next
      // move wakes it.
      sleep();
    }
  };

  const capture = { capture: true, passive: true };
  const listeners = [
    [win, 'pointerdown', onGesture, capture],
    [win, 'keydown', onGesture, capture],
    [win, SOUND_SETTINGS_EVENT, onSettings, false],
    [win, 'storage', onStorage, false],
    [doc, 'visibilitychange', onVisibility, false],
  ];
  for (const [target, name, fn, opts] of listeners)
    quiet(() => target?.addEventListener(name, fn, opts));

  const debug = Object.freeze({
    state() {
      // With no graph nothing sounds, whatever was last asked.
      const t = audioTime();
      const level = (e) => (g ? levelAt(e, t) : 0);
      return {
        enabled,
        context: g ? String(g.ctx.state) : 'none',
        lens: level(env.lens),
        air: level(env.air),
        wind: level(env.wind),
        pan: lastPan,
        pitchHz: lastPitchHz,
        octaves: Number.isFinite(lastOctaves) ? lastOctaves : null,
        heightM: Number.isFinite(lastHeight) ? lastHeight : null,
        detents,
        arrivals,
        awake,
        silencedBy,
        sources: g ? g.sources.length : 0,
        // Graphs the switch let go that are not closed yet.
        closing: closing.size,
        samples,
        sampleMsAvg: samples ? sampleMsSum / samples : 0,
        sampleMsMax,
      };
    },
  });
  quiet(() => {
    win.__mixantirMotion = debug;
  });

  return function dispose() {
    if (disposed) return;
    disposed = true;
    for (const [target, name, fn, opts] of listeners)
      quiet(() => target?.removeEventListener(name, fn, opts));
    quiet(() => offMove?.());
    quiet(() => offCommand?.());
    quiet(() => offTick?.());
    win.clearTimeout(hookTimer);
    win.clearTimeout(suspendTimer);
    // The graphs still waiting to close are closed now.
    for (const [id, graph] of closing) {
      win.clearTimeout(id);
      stopAndClose(graph);
    }
    closing.clear();
    quiet(() => {
      if (win.__mixantirMotion === debug) delete win.__mixantirMotion;
    });
    const graph = g;
    g = null;
    quiet(() => graph?.ctx?.close?.()?.catch?.(() => {}));
  };
}
