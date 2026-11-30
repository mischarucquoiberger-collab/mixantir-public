/**
 * The app's click sound: a short soft body under a tiny bright transient,
 * made in code once and played as one buffer source per click.
 *
 * Contracts with the music and the sound control (SPEC 23.2):
 * - localStorage 'mixantir.sound.clicks': '0' is off, anything else is on.
 * - window event 'mixantir:sound-settings' (detail { music, clicks }).
 * - window event 'mixantir:app-sound' (detail { kind: 'click' }) is sent
 *   immediately before every sound.
 * - A control inside [data-click-sound="own"] sounds its own click: its
 *   presses are left alone here, and it sends the window event
 *   'mixantir:click-request' once it has done what it does, which plays one
 *   click if clicks are on by then. The CLICK SOUNDS switch is one
 *   (src/ui/views/panels/SoundControl.vue): turning clicks off is silent,
 *   turning them on is one click.
 */

export const CLICK_STORAGE_KEY = 'mixantir.sound.clicks';
export const SOUND_SETTINGS_EVENT = 'mixantir:sound-settings';
export const APP_SOUND_EVENT = 'mixantir:app-sound';
export const CLICK_REQUEST_EVENT = 'mixantir:click-request';
export const OWN_CLICK_SELECTOR = '[data-click-sound="own"]';

const LENGTH_S = 0.05;
const BODY_S = 0.045;
const TRANSIENT_S = 0.008;
const PEAK_DBFS = -14;
const MOVE_LIMIT_PX = 6;
const PRESS_LIMIT_MS = 600;
const MIN_GAP_MS = 25;
const RATE_SPREAD = 0.04;
const LEVEL_SPREAD_DB = 1;

/** Small seeded generator, so the sound is the same on every load. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cosine taper from 1 to 0 over the last `tail` seconds before `end`. */
function taper(t, end, tail) {
  if (t >= end) return 0;
  if (t <= end - tail) return 1;
  return 0.5 + 0.5 * Math.cos((Math.PI * (t - (end - tail))) / tail);
}

/**
 * Render the click into samples at `sampleRate`: about 50 ms, peak at
 * -14 dBFS, mean zero, silent first and last sample.
 * @param {number} sampleRate
 * @returns {Float32Array}
 */
export function renderClickSamples(sampleRate) {
  const n = Math.max(2, Math.round(LENGTH_S * sampleRate));
  const out = new Float64Array(n);

  // Body: a sine falling from 190 Hz to 120 Hz, starting at phase 0 (a zero
  // crossing), with a 1.5 ms soft attack and an exponential decay that ends
  // on a short taper.
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    if (t >= BODY_S) break;
    const freq = 190 * Math.pow(120 / 190, t / BODY_S);
    const attack = Math.min(1, t / 0.0015);
    const env =
      Math.sin((Math.PI / 2) * attack) ** 2 *
      Math.exp(-t / 0.011) *
      taper(t, BODY_S, 0.006);
    out[i] = Math.sin(phase) * env;
    phase += (2 * Math.PI * freq) / sampleRate;
  }

  // Transient: white noise through a band-pass near 3.5 kHz (RBJ biquad),
  // about 8 ms, rising from zero and tapering to zero.
  const random = seeded(0x6d697861);
  const w0 = (2 * Math.PI * 3500) / sampleRate;
  const alpha = Math.sin(w0) / (2 * 1.4);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const noise = new Float64Array(n);
  let noisePeak = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    if (t >= TRANSIENT_S) break;
    const x = random() * 2 - 1;
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    const attack = Math.min(1, t / 0.0004);
    const env =
      Math.sin((Math.PI / 2) * attack) ** 2 *
      Math.exp(-t / 0.0018) *
      taper(t, TRANSIENT_S, 0.003);
    noise[i] = y * env;
    noisePeak = Math.max(noisePeak, Math.abs(noise[i]));
  }
  const noiseGain = noisePeak > 0 ? 0.32 / noisePeak : 0;
  for (let i = 0; i < n; i++) out[i] += noise[i] * noiseGain;

  // No DC offset: take the mean out with a Hann-shaped correction, which is
  // zero at both ends, so the first and last samples stay silent.
  let sum = 0;
  let windowSum = 0;
  const hann = (i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  for (let i = 0; i < n; i++) {
    sum += out[i];
    windowSum += hann(i);
  }
  const k = sum / windowSum;
  for (let i = 0; i < n; i++) out[i] -= k * hann(i);

  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const scale = peak > 0 ? Math.pow(10, PEAK_DBFS / 20) / peak : 0;
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = out[i] * scale;
  return samples;
}

function readClicksSetting(storage) {
  try {
    return storage?.getItem(CLICK_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Play the click sound on every click anywhere in the app that is not a drag
 * or a long press, keyboard activation of a control included.
 * @param {object} [options]
 * @param {Window} [options.windowRef]
 * @param {Document} [options.documentRef]
 * @param {Storage} [options.storage]
 * @param {Function} [options.createContext] Makes the AudioContext.
 * @param {Function} [options.now] Clock in ms.
 * @param {Function} [options.random] Numbers in [0, 1) for the variation.
 * @returns {Function} Removes every listener and closes the context.
 */
export function startClickSound(options = {}) {
  const win = options.windowRef ?? globalThis.window;
  if (!win?.addEventListener) return () => {};
  const doc = options.documentRef ?? win.document;
  const now = options.now ?? (() => win.performance?.now?.() ?? Date.now());
  const random = options.random ?? Math.random;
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

  let enabled = readClicksSetting(storage);
  let context = null;
  let buffer = null;
  let broken = false;
  let press = null;
  let lastPlay = -Infinity;
  let started = 0;

  const quiet = (fn) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };

  const ensureContext = () => {
    if (broken || !enabled) return null;
    try {
      if (!context) {
        context = createContext();
        if (!context) {
          broken = true;
          return null;
        }
        const samples = renderClickSamples(context.sampleRate);
        buffer = context.createBuffer(1, samples.length, context.sampleRate);
        buffer.getChannelData(0).set(samples);
      }
      if (context.state === 'suspended') {
        const resumed = context.resume?.();
        resumed?.catch?.(() => {});
      }
      return context;
    } catch {
      broken = true;
      return null;
    }
  };

  const play = () => {
    if (!enabled || doc?.visibilityState === 'hidden' || doc?.hidden) return;
    const time = now();
    if (time - lastPlay < MIN_GAP_MS) return;
    const ctx = ensureContext();
    if (!ctx || !buffer) return;
    lastPlay = time;
    quiet(() =>
      win.dispatchEvent(
        new win.CustomEvent(APP_SOUND_EVENT, { detail: { kind: 'click' } }),
      ),
    );
    quiet(() => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = 1 + (random() * 2 - 1) * RATE_SPREAD;
      const gain = ctx.createGain();
      gain.gain.value = Math.pow(
        10,
        ((random() * 2 - 1) * LEVEL_SPREAD_DB) / 20,
      );
      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () =>
        quiet(() => {
          source.disconnect();
          gain.disconnect();
        });
      source.start(0);
      started += 1;
    });
  };

  const onPointerDown = (event) => {
    if (!event.isTrusted || event.button !== 0 || event.isPrimary === false) {
      press = null;
      return;
    }
    press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      t: now(),
      moved: false,
    };
    ensureContext();
  };
  // A press on a control that sounds its own click.
  const ownsClick = (event) =>
    Boolean(quiet(() => event.target?.closest?.(OWN_CLICK_SELECTOR)));
  const movedFar = (event) =>
    Math.hypot(event.clientX - press.x, event.clientY - press.y) >
    MOVE_LIMIT_PX;
  const onPointerMove = (event) => {
    if (press && event.pointerId === press.id && movedFar(event)) {
      press.moved = true;
    }
  };
  const onPointerUp = (event) => {
    if (!press || event.pointerId !== press.id) return;
    const tap =
      event.isTrusted &&
      event.button === 0 &&
      !press.moved &&
      !movedFar(event) &&
      now() - press.t <= PRESS_LIMIT_MS;
    press = null;
    if (tap && !ownsClick(event)) play();
  };
  const onPointerCancel = () => {
    press = null;
  };
  // Pointer presses sound at their release; a click with no pointer behind
  // it (detail 0: Enter or Space on a control) sounds here.
  const onClick = (event) => {
    if (!event.isTrusted || event.detail !== 0 || event.button !== 0) return;
    if (ownsClick(event)) return;
    play();
  };
  const onRequest = () => play();
  // Off: the context is suspended (no running context for nothing); the
  // next press once on resumes it (ensureContext).
  const setEnabled = (on) => {
    enabled = on;
    if (!on && context?.state === 'running')
      quiet(() => context.suspend?.()?.catch?.(() => {}));
  };
  const onSettings = (event) => {
    const clicks = event?.detail?.clicks;
    if (typeof clicks === 'boolean') setEnabled(clicks);
  };
  const onStorage = (event) => {
    if (event?.key === CLICK_STORAGE_KEY) setEnabled(event.newValue !== '0');
  };

  const capture = { capture: true, passive: true };
  const listeners = [
    ['pointerdown', onPointerDown, capture],
    ['pointermove', onPointerMove, capture],
    ['pointerup', onPointerUp, capture],
    ['pointercancel', onPointerCancel, capture],
    ['click', onClick, capture],
    [SOUND_SETTINGS_EVENT, onSettings, false],
    [CLICK_REQUEST_EVENT, onRequest, false],
    ['storage', onStorage, false],
  ];
  for (const [name, fn, opts] of listeners)
    win.addEventListener(name, fn, opts);

  const debug = Object.freeze({ count: () => started });
  quiet(() => {
    win.__mixantirClicks = debug;
  });

  let disposed = false;
  return function dispose() {
    if (disposed) return;
    disposed = true;
    for (const [name, fn, opts] of listeners) {
      win.removeEventListener(name, fn, opts);
    }
    quiet(() => {
      if (win.__mixantirClicks === debug) delete win.__mixantirClicks;
    });
    const ctx = context;
    context = null;
    buffer = null;
    quiet(() => ctx?.close?.()?.catch?.(() => {}));
  };
}
