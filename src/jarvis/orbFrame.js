/**
 * The owner's Jarvis orb in the app (SPEC 24.3, 27.3). His orb core runs
 * unchanged in an inert frame of our own host page (public/jarvis/host/),
 * laid over the app with mix-blend-mode: screen: his canvas is opaque black,
 * so black vanishes and the orb only adds light.
 *
 * The frame is made from srcdoc, not src: the dev and preview servers send
 * X-Frame-Options: DENY and frame-ancestors 'none' with every document
 * (build/vite.js BROWSER_HEADERS), public/ included, so no page of the app
 * can be framed by its address. A srcdoc frame has no response and therefore
 * no such headers; it inherits the app's origin and its content security
 * policy, under which the host page runs (no inline script, no import map).
 *
 * The frame never takes focus or pointer events (inert, tabindex -1,
 * pointer-events none), so his key and pointer handlers never see the app's
 * input.
 *
 * The orb's places (SPEC 27.3.3): his core centres the orb in #orb-slot's
 * box and draws it for that box's size (his own look for a small orb), so
 * the frame is never scaled: every move is the slot's, inside the frame, one
 * CSS transition on his easing (jarvisHost.place). The frame's box is the
 * whole window for the stage and the flight. At rest it is FRAME_TECHNIQUE:
 * "column" swaps once, at rest, to a small box at the bottom centre that
 * holds both the dock and the talk place (the slot moves inside it between
 * the two), so the core draws a small canvas; "window" keeps the whole
 * window. The choice was made by measurement (the builder's report of
 * 2026-11-30, the globe's frames a second and info().renderMs).
 *
 * While his field of grains swirls (from play() to his implosion) the frame's
 * light is held at FIELD_LIGHT: under the screen blend the app's own light
 * adds to his, so the full-window field would read brighter than on his own
 * page. The ignition and the orb keep his full light.
 *
 * ready() waits READY_TIMEOUT_MS of time the page is shown: a hidden page
 * draws no frame, so an orb made in a hidden page is not given up for it.
 */

/** Above the app and its dialogs' layers, below the opening (#mx-intro 9000). */
export const ORB_Z_INDEX = 8010;
/** ready() answers false after this much time with the page shown. */
export const READY_TIMEOUT_MS = 8000;
/**
 * The frame's opacity while his field swirls (from play() to FIELD_END_S).
 * Measured on the page (mean brightness at his 1.4 s): his own page 129.7
 * at 1220x756 and 94.1 at 1728x1117; ours at full light 140.5 and 97.1; at
 * 0.9, 126.8 and 87.6 (0.7 would be 99.4 and 68.9, darker than his own).
 */
export const FIELD_LIGHT = 0.9;
/** His implosion (orb time, s): from here his full light comes back. */
export const FIELD_END_S = 4.1;
/** The full light comes back over this. */
export const LIGHT_BACK_MS = 200;
/** The cap is let go this long after play() if his clock never gets there. */
const LIGHT_CAP_LONGEST_MS = 10000;
const LIGHT_POLL_MS = 40;
const SHOWN_STEP_MS = 100;
/** The orb's region on the stage: the top share of the frame (host.css). */
export const STAGE_SLOT_FRACTION = 0.84;
/** His main.js keeps the orb's footprint this many px inside its region. */
export const FOOTPRINT_MARGIN_PX = 8;
/**
 * The dock's disc and ring fade in under the orb in the flight's last
 * LAND_MS (jarvis.css, the phase "settling"). The orb itself keeps its full
 * light: his core draws the same orb all the way down.
 */
export const LAND_MS = 250;
/**
 * A dock at 0 ms while the flight is running or before it (a press or key
 * skips the entrance while the big orb plays or greets): the orb goes to
 * the dock from where it is over this long, one continuous movement
 * instead of a jump (SPEC 27.3.3).
 */
export const SKIP_LAND_MS = 120;
/** The easing of his own slot moves (his main.css --ease). */
export const DOCK_EASING = 'cubic-bezier(.65, 0, .25, 1)';
/** The move between the dock and the talk place (his 320 ms). */
export const TALK_MS = 320;
/** His talk orb: clamp(132px, 19vmin, 184px) (his page.css --talk-orb). */
export const TALK_SIZE = Object.freeze({ min: 132, vmin: 0.19, max: 184 });
/** The talk place's centre above the dock's centre, until one is given. */
export const TALK_LIFT_PX = 300;
/** The frame's box at rest: "column" (a small box) or "window". */
export const FRAME_TECHNIQUE = 'column';
/** The column's room around the two places, for the orb's glow. */
export const COLUMN_PAD_PX = 32;
/** A move with no end from the host (a hidden page) ends this long after its time. */
const MOVE_GRACE_MS = 150;
const POLL_MS = 25;

/**
 * Where the orb stands on the stage, as his core places it in the host's
 * region: centred across, in the middle of the top 84%, its footprint (the
 * outer ring) fitted with the margin to spare.
 * @param {{ width: number, height: number }} viewport CSS px
 * @returns {{ x: number, y: number, radius: number }} centre and footprint radius
 */
export function stageOrb({ width, height }) {
  const slot = Math.max(1, height) * STAGE_SLOT_FRACTION;
  const radius = Math.max(
    8,
    Math.min(slot / 2, Math.max(1, width) / 2) - FOOTPRINT_MARGIN_PX,
  );
  return { x: Math.max(1, width) / 2, y: slot / 2, radius };
}

/**
 * The talk place until the dock component gives one: his talk orb's size,
 * TALK_LIFT_PX above the dock's centre, kept inside the window.
 * @param {{ x: number, y: number, size: number }} dock
 * @param {{ width: number, height: number }} viewport
 */
export function defaultTalkPlace(dock, { width, height }) {
  const vmin = Math.min(Math.max(1, width), Math.max(1, height));
  const size = Math.min(
    TALK_SIZE.max,
    Math.max(TALK_SIZE.min, vmin * TALK_SIZE.vmin),
  );
  const y = Math.max(size / 2 + FOOTPRINT_MARGIN_PX, dock.y - TALK_LIFT_PX);
  return { x: dock.x, y, size };
}

/**
 * The frame's box at rest for the column: both places with COLUMN_PAD_PX
 * around them, in whole CSS px, kept inside the window.
 * @param {Array<{ x: number, y: number, size: number }>} places
 * @param {{ width: number, height: number }} viewport
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function columnBox(places, { width, height }, pad = COLUMN_PAD_PX) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const p of places) {
    const half = Math.max(1, Number(p.size) || 0) / 2 + pad;
    left = Math.min(left, p.x - half);
    top = Math.min(top, p.y - half);
    right = Math.max(right, p.x + half);
    bottom = Math.max(bottom, p.y + half);
  }
  const W = Math.max(1, width);
  const H = Math.max(1, height);
  const l = Math.max(0, Math.floor(left));
  const t = Math.max(0, Math.floor(top));
  const r = Math.min(Math.ceil(W), Math.ceil(right));
  const b = Math.min(Math.ceil(H), Math.ceil(bottom));
  return {
    left: l,
    top: t,
    width: Math.max(1, r - l),
    height: Math.max(1, b - t),
  };
}

const px = (value) => `${Math.round(value * 100) / 100}px`;
const sameRect = (a, b) =>
  Boolean(a && b) && a.x === b.x && a.y === b.y && a.size === b.size;
const sameBox = (a, b) =>
  a === b ||
  (Boolean(a && b) &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);
const rectOf = (r) => ({
  x: Number(r?.x) || 0,
  y: Number(r?.y) || 0,
  size: Math.max(1, Number(r?.size) || 0),
});

/** The host page with a base address, so its relative paths resolve. */
export function hostDocument(html, baseHref) {
  const base = `<base href="${String(baseHref).replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}">`;
  const text = String(html);
  return /<head[^>]*>/i.test(text)
    ? text.replace(/<head[^>]*>/i, (head) => `${head}${base}`)
    : `${base}${text}`;
}

function realWebGL2(doc) {
  try {
    const gl = doc.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{ document: Document, window: Window, src?: string,
 *   fetch?: typeof fetch, webgl2?: () => boolean,
 *   hostOf?: (frame: HTMLIFrameElement) => object | null,
 *   readyTimeoutMs?: number, technique?: 'column' | 'window' }} options
 *   fetch, webgl2 and hostOf replace the real ones in tests.
 */
export function createOrbFrame({
  document: doc,
  window: win,
  src = '/jarvis/host/index.html',
  fetch: fetchFn = (...args) => win.fetch(...args),
  webgl2 = () => realWebGL2(doc),
  hostOf = (frame) => frame.contentWindow?.jarvisHost ?? null,
  readyTimeoutMs = READY_TIMEOUT_MS,
  technique = FRAME_TECHNIQUE,
}) {
  const element = doc.createElement('div');
  const frame = doc.createElement('iframe');
  const timers = new Map();
  let endDisposed;
  const disposedSignal = new Promise((resolve) => {
    endDisposed = resolve;
  });
  let host = null;
  let readyResult = null;
  let disposed = false;
  let mode = 'waiting';
  let shown = true;
  let staged = false;
  let moveToken = 0;
  let light = 1;
  let lightToken = 0;
  let gaveUp = false;
  /** Where the slot was last sent: 'stage' or a rect in the page's CSS px. */
  let target = 'stage';
  let targetMs = 0;
  /** The frame's box: null is the whole window, else page CSS px. */
  let box = null;
  let dockRect = null;
  let talkRect = null;
  let talkOpen = false;
  /** At rest: the flight is over and the box may be the column. */
  let resting = false;
  const wanted = {
    mood: null,
    level: undefined,
    bands: null,
    play: false,
    skip: false,
  };

  element.className = 'jarvis-orb-frame';
  element.setAttribute('aria-hidden', 'true');
  element.setAttribute('inert', '');
  element.dataset.jarvisOrb = mode;
  Object.assign(element.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    zIndex: String(ORB_Z_INDEX),
    pointerEvents: 'none',
    mixBlendMode: 'screen',
    opacity: '0',
    overflow: 'hidden',
  });
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('inert', '');
  frame.setAttribute('tabindex', '-1');
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    border: '0',
    display: 'block',
    pointerEvents: 'none',
    background: '#000',
  });
  element.append(frame);
  doc.body.append(element);

  // Every wait ends at once when the frame is disposed.
  const wait = (ms) =>
    new Promise((resolve) => {
      if (disposed) return resolve();
      const id = win.setTimeout(() => {
        timers.delete(id);
        resolve();
      }, ms);
      timers.set(id, resolve);
    });
  const setMode = (next) => {
    mode = next;
    element.dataset.jarvisOrb = next;
  };
  const visible = () =>
    readyResult?.ok && staged && !disposed
      ? shown
        ? String(light)
        : '0'
      : '0';
  const applyOpacity = () => {
    element.style.opacity = visible();
    element.style.visibility = shown ? 'visible' : 'hidden';
  };
  const viewport = () => ({
    width: win.innerWidth || doc.documentElement?.clientWidth || 1,
    height: win.innerHeight || doc.documentElement?.clientHeight || 1,
  });
  const callHost = (name, ...args) => {
    try {
      return host?.[name]?.(...args);
    } catch {
      return undefined;
    }
  };
  const pageHidden = () => {
    try {
      return doc.visibilityState === 'hidden' || doc.hidden === true;
    } catch {
      return false;
    }
  };

  /** Waits `ms` of time with the page shown (a step that crosses a hide does not count). */
  async function shownFor(ms) {
    let left = ms;
    let last = Date.now();
    let wasShown = !pageHidden();
    while (!disposed && left > 0) {
      await wait(Math.min(left, SHOWN_STEP_MS));
      const at = Date.now();
      const isShown = !pageHidden();
      if (wasShown && isShown) left -= Math.max(0, at - last);
      last = at;
      wasShown = isShown;
    }
  }

  /** The full light again: at once, or over ms while on the stage. */
  function fullLight(ms = 0) {
    lightToken += 1;
    if (light === 1) {
      if (ms === 0) element.style.transition = 'none';
      return;
    }
    light = 1;
    element.style.transition =
      ms > 0 && mode === 'stage' ? `opacity ${ms}ms linear` : 'none';
    applyOpacity();
  }

  /** His field swirls: the light is held at FIELD_LIGHT until his implosion. */
  async function capLight() {
    const token = (lightToken += 1);
    light = FIELD_LIGHT;
    element.style.transition = 'none';
    applyOpacity();
    const until = Date.now() + LIGHT_CAP_LONGEST_MS;
    while (!disposed && token === lightToken && Date.now() < until) {
      const t = Number(callHost('time'));
      if (Number.isFinite(t) && t >= FIELD_END_S) break;
      await wait(LIGHT_POLL_MS);
    }
    if (disposed || token !== lightToken) return;
    fullLight(LIGHT_BACK_MS);
  }

  /** The frame's box: the whole window (null) or a rect of page CSS px. */
  function setBox(next) {
    box = next ? { ...next } : null;
    Object.assign(
      element.style,
      box
        ? {
            left: px(box.left),
            top: px(box.top),
            width: px(box.width),
            height: px(box.height),
          }
        : { left: '0', top: '0', width: '100%', height: '100%' },
    );
  }

  /** The slot to a place (page CSS px) over ms, in the frame's own px. */
  function slotTo(place, ms = 0) {
    target = place === 'stage' ? 'stage' : rectOf(place);
    targetMs = ms;
    const inFrame =
      target === 'stage'
        ? 'stage'
        : {
            x: target.x - (box?.left ?? 0),
            y: target.y - (box?.top ?? 0),
            size: target.size,
          };
    const moved = callHost('place', inFrame, ms);
    if (ms <= 0) return Promise.resolve(true);
    // The host's move ends at its transitionend; a host without place() (or
    // a hidden page) ends by the clock.
    return Promise.race([
      Promise.resolve(moved).catch(() => true),
      wait(ms + MOVE_GRACE_MS).then(() => true),
    ]);
  }

  const talkPlace = () =>
    talkRect ?? (dockRect ? defaultTalkPlace(dockRect, viewport()) : null);
  /** Where the orb rests now: the talk place when the talk is open. */
  const restPlace = () => (talkOpen ? talkPlace() : dockRect);

  /** The box at rest: the column about both places, or the whole window. */
  function restBox() {
    if (technique !== 'column' || !dockRect) return null;
    const talk = talkPlace();
    return columnBox(talk ? [dockRect, talk] : [dockRect], viewport());
  }

  /**
   * The rest: the box (one swap, when it changes) and the slot at its
   * place in the same step, so the orb stays where it is on the screen.
   */
  function settle() {
    resting = true;
    const next = restBox();
    if (!sameBox(next, box)) {
      setBox(next);
      slotTo(target === 'stage' ? restPlace() : target, 0);
    }
  }

  function connect(next) {
    host = next;
    if (wanted.mood !== null) callHost('setMood', wanted.mood);
    if (wanted.level !== undefined)
      callHost('setLevel', wanted.level, wanted.bands);
    if (staged) slotTo(target, 0);
    if (wanted.play) callHost('play');
    if (wanted.skip) callHost('skip');
  }

  async function findHost() {
    while (!disposed && !gaveUp) {
      const found = hostOf(frame);
      if (found && typeof found.info === 'function') return found;
      await wait(POLL_MS);
    }
    return null;
  }

  const readyPromise = (async () => {
    const work = (async () => {
      if (!webgl2()) return { ok: false, reason: 'no-webgl2' };
      const address = new URL(src, win.location.href).href;
      const response = await fetchFn(address, {
        credentials: 'same-origin',
        cache: 'no-cache',
      });
      if (!response?.ok)
        return { ok: false, reason: `host page: HTTP ${response?.status}` };
      const html = await response.text();
      if (disposed) return { ok: false, reason: 'disposed' };
      frame.srcdoc = hostDocument(html, address);
      const found = await findHost();
      if (!found)
        return { ok: false, reason: disposed ? 'disposed' : 'timeout' };
      connect(found);
      const result = await found.ready;
      return { ok: Boolean(result?.ok), reason: String(result?.reason ?? '') };
    })().catch((error) => ({
      ok: false,
      reason: `error: ${error?.message ?? error}`,
    }));
    const timeout = shownFor(readyTimeoutMs).then(() => {
      gaveUp = true;
      return { ok: false, reason: disposed ? 'disposed' : 'timeout' };
    });
    readyResult = await Promise.race([
      work,
      timeout,
      disposedSignal.then(() => ({ ok: false, reason: 'disposed' })),
    ]);
    if (disposed) readyResult = { ok: false, reason: 'disposed' };
    gaveUp = true;
    applyOpacity();
    return readyResult;
  })();

  /** Moves the orb to where it rests now over ms (dock or talk place). */
  async function moveToRest(ms) {
    const place = restPlace();
    if (!place) return;
    const token = (moveToken += 1);
    settle();
    const duration = Math.max(0, Number(ms) || 0);
    if (duration > 0) setMode('moving');
    await slotTo(place, duration);
    if (disposed || token !== moveToken) return;
    setMode(talkOpen ? 'talk' : 'docked');
  }

  return {
    element,
    /** Never rejects: false without WebGL2, on an error, after 8 s. */
    ready: () => readyPromise,
    /** Full window, held at the entrance's first (black) frame. */
    stage() {
      if (disposed) return;
      moveToken += 1;
      lightToken += 1;
      light = 1;
      wanted.skip = false;
      resting = false;
      staged = true;
      element.style.transition = 'none';
      setBox(null);
      slotTo('stage', 0);
      setMode('stage');
      applyOpacity();
    },
    /** His entrance plays; the frame's light is capped while his field swirls. */
    play() {
      wanted.play = true;
      callHost('play');
      if (!disposed && mode === 'stage') capLight();
    },
    time() {
      const t = Number(callHost('time'));
      return Number.isFinite(t) ? t : -1;
    },
    /** His entrance ends at once in the live orb, with his full light. */
    skip() {
      wanted.skip = true;
      callHost('skip');
      fullLight(0);
    },
    setMood(name) {
      wanted.mood = name;
      callHost('setMood', name);
    },
    /** level 0 to 1 and up to 12 bands; null ends a level (his own pulses). */
    setLevel(level, bands) {
      wanted.level = level ?? null;
      wanted.bands = bands ?? null;
      callHost('setLevel', level ?? null, bands);
    },
    /** The listening nudge and a ripple at the front pole (a typed key). */
    keystroke() {
      callHost('keystroke');
    },
    /** One speaking pulse (a word, when there is no audio level). */
    pulse(strength) {
      if (strength === undefined) callHost('pulse');
      else callHost('pulse', strength);
    },
    /** The short error flash. */
    flashError() {
      callHost('flashError');
    },
    /**
     * From the stage to the dock, a circle of size px centred at x, y (page
     * CSS px), over ms: the slot flies inside the whole-window frame, then
     * the frame rests. Called again it moves the resting orb's dock (ms 0
     * at once: a window resize); with the talk open the orb stays at the
     * talk place and only the box follows.
     */
    async dock(rect, ms = 0) {
      if (disposed) return;
      dockRect = rectOf(rect);
      let duration = Math.max(0, Number(ms) || 0);
      // A skip lands from where the orb is, never in one jump: mid-flight,
      // and before it (the big orb playing or greeting on the stage).
      if (duration === 0 && (mode === 'flying' || mode === 'stage'))
        duration = SKIP_LAND_MS;
      staged = true;
      fullLight(0);
      applyOpacity();
      if (resting) return moveToRest(duration);
      const token = (moveToken += 1);
      if (duration === 0) {
        slotTo(dockRect, 0);
        settle();
        setMode(talkOpen ? 'talk' : 'docked');
        if (talkOpen) slotTo(talkPlace(), 0);
        return;
      }
      setMode('flying');
      await slotTo(dockRect, duration);
      if (disposed || token !== moveToken) return;
      settle();
      setMode('docked');
      if (talkOpen) await moveToRest(TALK_MS);
    },
    /**
     * The talk place, a circle like the dock's (page CSS px), given by the
     * dock component; null goes back to TALK_LIFT_PX above the dock. With
     * the talk open the orb moves there over ms (0: at once, a resize).
     */
    setTalkPlace(rect, ms = 0) {
      if (disposed) return undefined;
      talkRect = rect ? rectOf(rect) : null;
      if (!resting) return undefined;
      if (talkOpen) return moveToRest(ms);
      settle();
      return undefined;
    },
    /**
     * To the talk place (open) or back to the dock, over ms. Called during a
     * move it turns around from where the orb is. Before the orb rests it
     * only records the wish (the flight's end takes it there).
     */
    talk(open, ms = TALK_MS) {
      if (disposed) return Promise.resolve();
      talkOpen = Boolean(open);
      if (!resting) return Promise.resolve();
      return moveToRest(ms);
    },
    show() {
      shown = true;
      applyOpacity();
    },
    hide() {
      shown = false;
      applyOpacity();
    },
    info() {
      const own = {
        mode,
        shown,
        staged,
        ready: readyResult,
        technique,
        box: box ? { ...box } : null,
        target: target === 'stage' ? 'stage' : { ...target },
        ms: targetMs,
        dock: dockRect ? { ...dockRect } : null,
        talk: { open: talkOpen, place: talkPlace() },
      };
      const hostInfo = callHost('info');
      return hostInfo
        ? { ...hostInfo, frame: own }
        : {
            ok: false,
            reason: disposed ? 'disposed' : (readyResult?.reason ?? 'loading'),
            hooks: {},
            frame: own,
          };
    },
    /** Removes everything; his frame loop stops with its document. */
    dispose() {
      if (disposed) return;
      disposed = true;
      moveToken += 1;
      lightToken += 1;
      for (const [id, resolve] of timers) {
        win.clearTimeout(id);
        resolve();
      }
      timers.clear();
      endDisposed();
      host = null;
      setMode('disposed');
      frame.remove();
      element.remove();
    },
  };
}
