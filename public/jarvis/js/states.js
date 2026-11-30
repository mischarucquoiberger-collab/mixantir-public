// Orb states as smoothly blended uniforms. Nothing snaps: every value eases
// toward its state's target at its own rate.
import { EQ_BANDS, MAX_RIPPLES } from "./shaders.js";

/** Per-state targets. spread is in multiples of the grain edge. */
const TARGETS = {
  idle:      { morph: 0, spread: 0.6,  listen: 0, think: 0, speak: 0, rate: 1.0, bloom: 0.42 },
  listening: { morph: 0, spread: 0.55, listen: 1, think: 0, speak: 0, rate: 1.15, bloom: 0.48 },
  thinking:  { morph: 1, spread: 1.6,  listen: 0, think: 1, speak: 0, rate: 2.6, bloom: 0.5 },
  speaking:  { morph: 0, spread: 0.35, listen: 0, think: 0, speak: 1, rate: 1.25, bloom: 0.58 },
};

/** Seconds-scale responsiveness for each channel (higher = faster). */
const RATES = { morph: 1.6, spread: 3.0, listen: 4.0, think: 2.5, speak: 3.0, rate: 1.5, bloom: 2.0 };

const ERROR_MS = 900;
const LISTEN_HOLD_MS = 1400;
/** An outside level is followed this fast (1/s): quick, but no 1-frame steps. */
const LEVEL_FOLLOW = 28;
/** Without a pulse or a level for this long, a speaking orb makes its own pulses. */
const SELF_PULSE_AFTER_MS = 600;

const clamp01 = (x) => Math.min(1, Math.max(0, Number(x) || 0));

export class OrbStates {
  constructor({ calm = false } = {}) {
    this.calm = calm;
    this.chat = "idle";        // driven by setChat (kept for hosts that use it)
    this.forced = null;        // ?state=, jarvis.setState() / setMood()
    this.typingUntil = 0;
    this.errorUntil = 0;
    this.errorAt = 0;          // when the last error began (performance.now ms): the jolt's clock
    this.v = { ...TARGETS.idle };
    this.env = 0;
    this.bands = new Float32Array(EQ_BANDS);
    this.ripples = new Float32Array(MAX_RIPPLES * 4);
    this.rippleAmp = new Float32Array(MAX_RIPPLES);
    this.rippleNext = 0;
    this.error = 0;
    /** Outside loudness (0..1) or null: the orb's own pulses. */
    this.level = null;
    this.levelBands = new Float32Array(EQ_BANDS);
    this.lastPulseAt = -Infinity;
  }

  /**
   * The state shown now. The error flash wins over everything; a forced
   * "idle" still lets a keystroke show the listening nudge.
   */
  get name() {
    const now = performance.now();
    if (now < this.errorUntil) return "error";
    if (this.forced && this.forced !== "idle") return this.forced;
    if (this.chat !== "idle") return this.chat;
    if (now < this.typingUntil) return "listening";
    return "idle";
  }

  /** @param {"idle"|"thinking"|"speaking"|"error"} s */
  setChat(s) {
    if (s === "error") {
      this.errorAt = performance.now();
      this.errorUntil = this.errorAt + ERROR_MS;
      this.chat = "idle";
      return;
    }
    this.chat = s;
  }

  /** The short error flash. */
  flashError() { this.setChat("error"); }

  keystroke() { this.typingUntil = performance.now() + LISTEN_HOLD_MS; }

  /** Speaking envelope pulse (word boundary, synthetic 4 Hz, or text delta). */
  pulse(strength) {
    const s = clamp01(strength);
    this.lastPulseAt = performance.now();
    this.env = Math.max(this.env, s);
    for (let i = 0; i < EQ_BANDS; i++) {
      // a voice-like spread: mid latitudes carry most of the energy
      const mid = 1 - Math.abs(i - (EQ_BANDS - 1) / 2) / (EQ_BANDS / 2);
      const level = s * (0.25 + 0.75 * Math.random()) * (0.45 + 0.55 * mid);
      this.bands[i] = Math.max(this.bands[i], level);
    }
  }

  /**
   * A ripple on the shell at a local direction (unit vector, orb space).
   * @param {number[]} dir @param {number} amp @param {number} clock seconds
   */
  ripple(dir, amp, clock) {
    const i = this.rippleNext;
    this.rippleNext = (i + 1) % MAX_RIPPLES;
    this.ripples.set([dir[0], dir[1], dir[2], clock], i * 4);
    this.rippleAmp[i] = amp * (this.calm ? 0.4 : 1);
  }

  /**
   * Loudness from outside: the voice while speaking, the microphone while
   * listening. null gives the orb its own pulses back.
   * @param {number|null} level 0..1
   * @param {ArrayLike<number>} [bands] up to EQ_BANDS values 0..1; without
   *   them a voice-like spread of the level (mid latitudes carry the most)
   */
  setLevel(level, bands) {
    if (level === null || level === undefined || !Number.isFinite(Number(level))) {
      this.level = null;
      return;
    }
    this.level = clamp01(level);
    const given = bands && typeof bands.length === "number" ? bands : null;
    for (let i = 0; i < EQ_BANDS; i++) {
      const mid = 1 - Math.abs(i - (EQ_BANDS - 1) / 2) / (EQ_BANDS / 2);
      this.levelBands[i] = given && i < given.length ? clamp01(given[i]) : this.level * (0.45 + 0.55 * mid);
    }
  }

  /** True while a speaking orb has had neither a pulse nor a level for a while. */
  wantsSelfPulse() {
    return this.name === "speaking" && this.level === null
      && performance.now() - this.lastPulseAt > SELF_PULSE_AFTER_MS;
  }

  /**
   * Hosts may wrap this and write env / bands after it: whatever they write
   * is what the frame loop reads.
   * @param {number} dt seconds
   */
  update(dt) {
    const name = this.name;
    const target = TARGETS[name === "error" ? "idle" : name];
    for (const k of Object.keys(RATES)) {
      const a = 1 - Math.exp(-dt * RATES[k]);
      this.v[k] += (target[k] - this.v[k]) * a;
    }
    if (this.level !== null) {
      const a = 1 - Math.exp(-dt * LEVEL_FOLLOW);
      this.env += (this.level - this.env) * a;
      for (let i = 0; i < EQ_BANDS; i++) this.bands[i] += (this.levelBands[i] - this.bands[i]) * a;
    } else {
      this.env *= Math.exp(-dt * 8);
      const bd = Math.exp(-dt * 6);
      for (let i = 0; i < EQ_BANDS; i++) this.bands[i] *= bd;
    }
    const errTarget = name === "error" ? 1 : 0;
    this.error += (errTarget - this.error) * (1 - Math.exp(-dt * (errTarget ? 30 : 8)));
  }

  /** Clock rate for idle motion: calmer under reduced motion. */
  get rate() { return this.v.rate * (this.calm ? 0.35 : 1); }

  /** Snap to a state's targets (used after seeking or forcing). */
  snap() {
    const name = this.name;
    Object.assign(this.v, TARGETS[name === "error" ? "idle" : name]);
  }
}
