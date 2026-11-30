/**
 * The host of the owner's Jarvis orb core inside the app's frame (SPEC
 * 27.3.2). His js/main.js runs unchanged and owns the orb; this file builds
 * window.jarvisHost on his native calls (window.jarvis) only, and places his
 * #orb-slot: nothing of his is wrapped, no draw range is cut, no fraction is
 * passed. The core reads the orb's size only from the slot's box in this
 * document and draws for it (his own look for a small orb).
 *
 * What the host adds besides the pass-through calls:
 *   1. the entrance held at its first (black) frame (his hold() before his
 *      first frame) until play() or skip();
 *   2. place(target, ms): the slot to "stage" (the top 84% of the frame) or to
 *      a rect { x, y, size } (centre and side, CSS px of the frame), with one
 *      CSS transition of ms on his easing;
 *   3. ready that never rejects: false without WebGL2, on an error, and after
 *      READY_TIMEOUT_MS of time the page is shown; a lost drawing context
 *      (his poster shown, his info().ready false) shows as info().ok false.
 * A native call that is missing after a sync is named in info().hooks and
 * degraded, never thrown.
 */

const READY_TIMEOUT_MS = 8000;
/** The easing of his own slot moves (his css/main.css --ease). */
const EASING = 'cubic-bezier(.65, 0, .25, 1)';
/** A move with no transitionend (a hidden page) ends this long after its time. */
const PLACE_GRACE_MS = 100;
/** His native calls this host is built on. */
const NATIVE = Object.freeze([
  'ready',
  'hold',
  'play',
  'skip',
  'time',
  'setMood',
  'setLevel',
  'keystroke',
  'pulse',
  'flashError',
  'info',
]);

/**
 * What each key of info().hooks says (all true while the orb runs):
 *   core:   his main.js loaded and made window.jarvis;
 *   calls:  every one of NATIVE is a function on it;
 *   slot:   #orb-slot is in this page (place() moves it);
 *   poster: #poster is in this page and watched (a lost context shows);
 *   hold:   his entrance was held at its first frame (or a play or skip
 *           came before it, so there was nothing to hold).
 */
const hooks = {
  core: false,
  calls: false,
  slot: false,
  poster: false,
  hold: false,
};
const state = {
  ok: false,
  reason: 'loading',
  error: '',
  asked: null,
  place: { target: 'stage', ms: 0 },
  placeToken: 0,
};

let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});
let settled = false;
function settle(ok, reason) {
  if (settled) return;
  settled = true;
  state.ok = ok;
  state.reason = reason;
  resolveReady({ ok, reason });
}
/** The orb stopped after it was ready (or never ran): the app hides it. */
function lose(reason) {
  settle(false, reason);
  state.ok = false;
  state.reason = reason;
}

const jarvis = () => window.jarvis ?? null;
const call = (name, ...args) => {
  const fn = jarvis()?.[name];
  if (typeof fn !== 'function') return undefined;
  try {
    return fn.apply(jarvis(), args);
  } catch (error) {
    state.error = String(error?.message ?? error);
    return undefined;
  }
};
const hisInfo = () => call('info') ?? null;
const slot = () => document.getElementById('orb-slot');

function hasWebGL2() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

const px = (value) => `${Math.round(Number(value) * 100) / 100}px`;

/** The slot's box for a target: the stage region, or a square about a centre. */
function boxOf(target) {
  if (target === 'stage')
    return { left: '0px', top: '0px', width: '100%', height: '84%' };
  const size = Math.max(1, Number(target?.size) || 0);
  return {
    left: px((Number(target?.x) || 0) - size / 2),
    top: px((Number(target?.y) || 0) - size / 2),
    width: px(size),
    height: px(size),
  };
}

/**
 * Sets the slot's box with one transition of ms (0: at once). A second call
 * during a move starts from where the slot is (the browser's transition from
 * the current value), so a turn-around has no jump. Resolves true at the
 * move's end (its transitionend, or ms and PLACE_GRACE_MS), false when a
 * later place() took over.
 * @param {'stage' | { x: number, y: number, size: number }} target
 * @param {number} [ms]
 */
function place(target, ms = 0) {
  const el = slot();
  const token = (state.placeToken += 1);
  const duration = Math.max(0, Number(ms) || 0);
  const box = boxOf(target);
  state.place = {
    target:
      target === 'stage'
        ? 'stage'
        : {
            x: Number(target?.x),
            y: Number(target?.y),
            size: Number(target?.size),
          },
    ms: duration,
  };
  if (!el) return Promise.resolve(false);
  // The same end box with a new time (a skip that shortens the flight): the
  // browser keeps a running transition whose end value is unchanged, so the
  // slot is held where it is drawn now (its layout box; the slot is fixed at
  // the frame's origin) and moves from there over the new time.
  const sides = ['left', 'top', 'width', 'height'];
  if (duration > 0 && sides.every((name) => el.style[name] === box[name])) {
    const now = el.getBoundingClientRect();
    el.style.transition = 'none';
    for (const name of sides) el.style[name] = `${now[name]}px`;
    void el.getBoundingClientRect();
  }
  el.style.transition =
    duration > 0
      ? sides.map((name) => `${name} ${duration}ms ${EASING}`).join(', ')
      : 'none';
  Object.assign(el.style, box);
  if (duration === 0) {
    // Applied now, so a move set right after starts from here.
    void el.getBoundingClientRect();
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => {
      el.removeEventListener('transitionend', onEnd);
      clearTimeout(timer);
      resolve(token === state.placeToken);
    };
    const onEnd = (event) => {
      if (event.target === el && event.propertyName === 'width') done();
    };
    el.addEventListener('transitionend', onEnd);
    timer = setTimeout(done, duration + PLACE_GRACE_MS);
  });
}

const host = Object.freeze({
  ready,
  /** Holds the entrance at its first (black) frame. */
  hold() {
    call('hold');
  },
  /** Starts the entrance from where it is held (or restarts a live orb's). */
  play() {
    state.asked = 'play';
    call('play');
  },
  /** Ends the entrance into the live orb at once. */
  skip() {
    state.asked = 'skip';
    call('skip');
  },
  /** Seconds on the entrance's clock; -1 before ready. */
  time() {
    if (!state.ok) return -1;
    const t = Number(call('time'));
    return Number.isFinite(t) ? t : -1;
  },
  setMood(name) {
    call('setMood', name ?? null);
  },
  /** level 0 to 1 and up to 12 bands (0 to 1); null ends a level. */
  setLevel(level, bands) {
    call('setLevel', level ?? null, bands);
  },
  keystroke() {
    call('keystroke');
  },
  pulse(strength) {
    if (strength === undefined) call('pulse');
    else call('pulse', strength);
  },
  flashError() {
    call('flashError');
  },
  place,
  info() {
    const his = hisInfo() ?? {};
    // A lost drawing context: his view is gone (his ready false), or his
    // poster shows.
    if (state.ok && his.ready === false) lose('context-lost');
    return {
      ...his,
      ok: state.ok,
      reason: state.reason,
      error: state.error,
      hooks: { ...hooks },
      place: {
        target:
          state.place.target === 'stage' ? 'stage' : { ...state.place.target },
        ms: state.place.ms,
      },
    };
  },
});
window.jarvisHost = host;

addEventListener('error', (event) => {
  state.error = String(event?.message ?? 'error');
  if (!settled) settle(false, `error: ${state.error}`);
});
addEventListener('unhandledrejection', (event) => {
  state.error = String(event?.reason?.message ?? event?.reason ?? 'rejection');
  if (!settled) settle(false, `error: ${state.error}`);
});

// Not ready after READY_TIMEOUT_MS of time with the page shown: a hidden page
// draws no frame, so its time does not count (a step that crosses a hide
// does not either).
(function giveUpWhenShownTooLong() {
  let left = READY_TIMEOUT_MS;
  let last = performance.now();
  let wasShown = !document.hidden;
  const step = () => {
    if (settled) return;
    const at = performance.now();
    const isShown = !document.hidden;
    if (wasShown && isShown) left -= Math.max(0, at - last);
    last = at;
    wasShown = isShown;
    if (left <= 0) settle(false, 'timeout');
    else setTimeout(step, Math.min(left, 250));
  };
  setTimeout(step, 250);
})();

async function start() {
  hooks.slot = Boolean(slot());
  if (!hasWebGL2()) {
    settle(false, 'no-webgl2');
    return;
  }
  // His poster is shown only when the orb cannot run (the bake failed or the
  // context was lost): the app then hides the frame.
  const poster = document.getElementById('poster');
  if (poster) {
    new MutationObserver(() => {
      if (!poster.hidden) lose(state.ok ? 'context-lost' : 'poster');
    }).observe(poster, { attributes: true, attributeFilter: ['hidden'] });
    hooks.poster = true;
  }
  try {
    await import('../js/main.js');
  } catch (error) {
    settle(false, `main: ${error?.message ?? error}`);
    return;
  }
  const his = jarvis();
  hooks.core = Boolean(his);
  hooks.calls = Boolean(his) && NATIVE.every((name) => name in his);
  if (!his || !his.ready || typeof his.ready.then !== 'function') {
    settle(false, 'no window.jarvis');
    return;
  }
  // Before his first frame: his hold() applies at it, before its uniforms.
  // A play() or skip() asked before his page was there is passed on instead
  // (his one pending call).
  call(state.asked ?? 'hold');
  let result;
  try {
    result = await his.ready;
  } catch (error) {
    result = { ok: false, reason: `error: ${error?.message ?? error}` };
  }
  hooks.hold = Boolean(state.asked) || hisInfo()?.mode === 'frozen';
  settle(Boolean(result?.ok), String(result?.reason ?? ''));
}

start();
