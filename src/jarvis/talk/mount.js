/**
 * The mount (SPEC 27.4 and 27.6): the owner's conversation, presenter,
 * listener and gestures in the app's dock, with the host's objects around
 * them. src/jarvis/start.js calls mountTalk once Jarvis is on; it answers
 * { conversation, presenter, listener, state(), remount(), dispose() }.
 *
 * - The conversation mounts on the talk's root (JarvisDock.vue), the
 *   gestures on the dock button (the slot), the omnibar's rows engine on his
 *   line (attachLine); after a row ran (JARVIS_EVENTS.rowRan) the talk
 *   folds.
 * - The presenter speaks through the one voice player start.js made.
 * - The listener is made once the status says listen.ready.
 * - A question from the app ("Ask Jarvis" on a card or the view, the chat
 *   panel's own input) arrives as JARVIS_EVENTS.ask { text } and is asked
 *   in his exchange. One conversation on screen: his talk rising folds the
 *   chat panel (History), the panel opening folds his talk.
 * - A line typed and sent by Enter goes straight to the chat turn: the
 *   attached line's Enter rule already ran under it (brain.js
 *   createTypedMark).
 * - The talk is a visit: once an answer's last word is shown (or its error)
 *   and the line is empty, the line lets go of the focus, so his own rule
 *   folds the talk six seconds later unless the pointer rests on it.
 * - The live conversation (the rows' microphone row) shows as one line in
 *   the rows' place; Escape or a press on the orb ends it; a failure to
 *   start is one sentence in his exchange (liveFailureCode).
 * - A modal surface of the app opening closes the talk as Escape would.
 */
import {
  LISTEN_EVENTS,
  mountConversation,
} from '../snapshot/shell/conversation.js';
// The app's window events have one home (JARVIS_EVENTS, the omnibar store);
// the listener's are his own table (LISTEN_EVENTS).
import { JARVIS_EVENTS } from '../../ui/stores/omnibar.js';
import { attachGestures } from '../snapshot/shell/gestures.js';
import { createPresenter } from '../snapshot/shell/presenter.js';
import { MIME_TYPES, createListener } from '../snapshot/shell/listen.js';
import { createBrain, createChatTurn, createTypedMark } from './brain.js';
import { HOST_WORDS, rowSentence, wordsFor } from './words.js';
import { hostYields, openSurface } from './yields.js';
import {
  SETTINGS_EVENT,
  readSoundSettings,
  writeSoundSetting,
} from '../../audio/soundSettings.js';

/** The talk's open and close as the orb frame moves (orbFrame TALK_MS). */
export const TALK_MOVE_MS = 320;

/** The column keeps this much room from a side panel's inner edge, CSS px. */
export const MEASURE_GAP_PX = 24;
/** The side panels whose inner edges bound the column. */
export const PANEL_SELECTOR = '[data-panel-id]';
/** His column at most, the floor under which the scrim carries it. */
export const MEASURE_MAX = '60ch';
export const MEASURE_MIN = '30ch';
/**
 * His listener's code for a live conversation that failed (SPEC 27.6.2),
 * from the voice control's error: a missing key, a refused or missing
 * microphone; any other failure is his "I could not hear that. Try again."
 * @param {{ missingKey?: boolean, text?: string }} [error]
 */
export function liveFailureCode(error = {}) {
  if (error?.missingKey) return 'key-not-set';
  const text = String(error?.text ?? '');
  if (/permission|not ?allowed/i.test(text)) return 'not-allowed';
  if (
    /device not found|no microphone|microphone support unavailable/i.test(text)
  )
    return 'no-microphone';
  return 'failed';
}

/** Asked when a chat turn failed as NETWORK: does the app's server answer? */
export const REACH_URL = '/api/jarvis/status';
export const REACH_MS = 3000;

/**
 * The free band for his column (SPEC 27, the finisher's V4): the widest
 * column centred on the window that keeps MEASURE_GAP_PX from the inner
 * edge of every side panel beside the talk (a panel counts when it overlaps
 * the band from `top` to `bottom`). Answers null when no panel bounds it
 * (his 60ch stands), else the width in px (0 when a panel covers the centre).
 * @param {{ width: number, top: number, bottom: number,
 *   panels: Array<{ left: number, right: number, top: number, bottom: number }>,
 *   gap?: number }} input
 * @returns {number | null}
 */
export function freeBand({ width, top, bottom, panels, gap = MEASURE_GAP_PX }) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return null;
  const centre = w / 2;
  let left = 0;
  let right = w;
  let bounded = false;
  for (const p of panels ?? []) {
    if (!p || !(p.right > p.left) || !(p.bottom > p.top)) continue;
    if (p.bottom <= top || p.top >= bottom) continue;
    if (p.right <= 0 || p.left >= w) continue;
    bounded = true;
    if ((p.left + p.right) / 2 < centre) left = Math.max(left, p.right);
    else right = Math.min(right, p.left);
  }
  if (!bounded) return null;
  const half = Math.min(centre - left, right - centre) - gap;
  return Math.max(0, Math.floor(2 * half));
}

/**
 * How many lines the hint's words take (1 or 2): the line boxes of its text,
 * counted by their tops, which the box's own height does not change.
 * @param {Element | null} hint
 */
export function hintLines(hint) {
  const text = hint?.firstChild;
  const doc = hint?.ownerDocument;
  if (!text || typeof doc?.createRange !== 'function') return 1;
  try {
    const range = doc.createRange();
    range.selectNodeContents(hint);
    const tops = new Set(
      [...range.getClientRects()]
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => Math.round(r.top)),
    );
    return tops.size > 1 ? 2 : 1;
  } catch {
    return 1;
  }
}

/** The CSS value of --measure for a free band (null: his own 60ch). */
export function measureValue(px) {
  if (px === null || px === undefined) return null;
  return `max(${MEASURE_MIN}, min(${MEASURE_MAX}, ${Math.max(0, Math.floor(px))}px))`;
}

const safe = (fn) => {
  try {
    return fn?.();
  } catch {
    return undefined;
  }
};

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {HTMLElement} options.root The talk's root (#jarvis-talk).
 * @param {HTMLElement} options.slot The dock button.
 * @param {object} options.face The store's face (./face.js).
 * @param {object} options.store The Pinia store "jarvis".
 * @param {() => object|null} options.orb The orb frame, when it draws.
 * @param {object} options.voice The one voice player.
 * @param {Function} options.fetch
 * @param {() => object} options.settings The app's sound settings reader.
 * @param {() => object|null} options.ambience The music's handle.
 * @param {number} options.duck JARVIS_LEVELS.duck.
 * @param {() => object|null} options.status The last /api/jarvis/status answer.
 * @param {object} options.omnibar The omnibar store (attachLine, resolveLine).
 * @param {() => object|null} options.controls The voice controls.
 * @param {() => object|null} [options.voiceView] The voice store's view.
 * @param {(text: string, values?: object) => string} options.t
 * @param {(fn: () => void) => () => void} [options.onLocale]
 * @param {() => boolean} options.entranceRunning
 * @param {() => void} options.skipEntrance
 * @param {() => boolean} [options.soundLocked]
 * @param {() => void} [options.unlockSound]
 * @param {() => boolean} [options.greetingShown] True when this arrival
 *   already said the owner's sentence or an earlier mount had a turn or its
 *   greeting (SPEC 26.5.3): no greeting is written.
 */
export function mountTalk({
  window: win,
  root,
  slot,
  face,
  store,
  orb,
  voice,
  fetch: fetcher,
  settings,
  ambience,
  duck,
  status,
  omnibar,
  controls,
  voiceView = () => null,
  watchVoice = () => () => {},
  t,
  onLocale = () => () => {},
  entranceRunning,
  skipEntrance,
  soundLocked = () => false,
  unlockSound = () => {},
  greetingShown = () => false,
}) {
  const doc = win.document;
  const offs = [];
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    offs.push(() => target.removeEventListener(type, fn, opts));
  };
  const reducedMotion = Boolean(
    safe(() => win.matchMedia('(prefers-reduced-motion: reduce)').matches),
  );
  const touch = Boolean(
    safe(() => win.matchMedia('(hover: none) and (pointer: coarse)').matches),
  );

  // His orb interface over the frame that may come late or be lost: the
  // talk's place is the host's (start.js follows the store's `expanded`).
  const orbFace = {
    talk: () => {},
    setMood: (name) => safe(() => orb()?.setMood?.(name)),
    setLevel: (level, bands) => safe(() => orb()?.setLevel?.(level, bands)),
    keystroke: () => safe(() => orb()?.keystroke?.()),
    pulse: (strength) => safe(() => orb()?.pulse?.(strength)),
    flashError: () => safe(() => orb()?.flashError?.()),
  };

  const presenter = createPresenter({
    window: win,
    fetch: fetcher,
    orb: orbFace,
    store: face,
    settings,
    voice,
    browserVoice: false,
    ambience,
    duck,
  });

  let listener = null;
  const makeListener = () => {
    if (listener || status()?.listen?.ready !== true) return;
    listener = createListener({
      window: win,
      fetch: fetcher,
      status,
      apiBase: '',
    });
  };
  makeListener();
  const listenReady = () => Boolean(safe(() => listener?.ready?.()));
  // Whether this browser could record a take his listener sends: the
  // microphone and a recorder that makes one of his containers (Opus in WebM
  // or Ogg; his MIME_TYPES). A browser that records only MP4 is never heard,
  // key or no key, so it is never told it can hold to talk.
  const canRecord = () =>
    safe(
      () =>
        typeof win.navigator?.mediaDevices?.getUserMedia === 'function' &&
        typeof win.MediaRecorder?.isTypeSupported === 'function' &&
        MIME_TYPES.some(
          (type) =>
            safe(() => win.MediaRecorder.isTypeSupported(type)) === true,
        ),
    ) === true;
  // Holding needs a key the server lacks: the hold is taken and says so,
  // but only where a key would be all that is missing.
  const keyMissing = () =>
    !listenReady() &&
    canRecord() &&
    /key/i.test(String(status()?.listen?.note ?? ''));
  const holdable = () => listenReady() || keyMissing();

  // A turn the chat calls NETWORK is "unreachable" only when the app's own
  // server does not answer now (a 5xx or a reply of the wrong shape reads
  // the same there; SPEC 27.4.4 and the lead's map of failure words).
  const reachable = async () => {
    const stop =
      typeof AbortController === 'function' ? new AbortController() : null;
    const timer = win.setTimeout(() => stop?.abort(), REACH_MS);
    try {
      await fetcher(REACH_URL, { cache: 'no-store', signal: stop?.signal });
      return true;
    } catch {
      return false;
    } finally {
      win.clearTimeout(timer);
    }
  };
  const chat = createChatTurn({ window: win, controls, reachable });
  const typedMark = createTypedMark(win);
  const brain = createBrain({
    resolveLine: (text, options) =>
      omnibar.resolveLine(text, { ...options, waitMs: 1500 }),
    chat,
    sentence: (row) => rowSentence(t, row),
    typed: (text) => typedMark.take(text),
  });

  // Enter under his line that no row took (the omnibar's capture listener
  // on the root runs first and prevents the ones it runs): his line asks at
  // once, and the brain takes this mark in the same task.
  const onLineEnter = (event) => {
    const line = conversation?.line;
    if (!line || event.target !== line || event.defaultPrevented) return;
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.isComposing || event.keyCode === 229) return;
    const text = String(line.value ?? '').trim();
    if (text) typedMark.set(text);
  };

  // The talk is a visit: an answer shown to its last word (or its error)
  // with the line empty lets go of the line's focus; his close rule then
  // folds the talk CLOSE_AFTER_MS later unless the pointer rests on it. A
  // key typed meanwhile goes into his line (his gestures) and holds it.
  let lastTurn = 'none';
  function letGoOfLine() {
    const c = conversation;
    if (!c?.isOpen?.() || doc.activeElement !== c.line) return;
    const turn = safe(() => c.state().turn);
    if ((turn !== 'done' && turn !== 'error') || !c.lineEmpty()) return;
    c.line.blur();
  }
  function noteTurn() {
    const turn = safe(() => conversation?.state?.().turn) ?? 'none';
    if (turn === lastTurn) return;
    lastTurn = turn;
    if (turn === 'done' || turn === 'error') win.setTimeout(letGoOfLine, 0);
  }

  let conversation = null;
  let gestures = null;
  let live = false;
  let liveLine = null;

  // One greeting per arrival (SPEC 26.5.3): once the arrival said his
  // sentence, or a conversation of this mount greeted or had a turn, a
  // conversation mounted again (a change of language) writes none.
  let arrivalSaid = Boolean(face.caption && face.captionWords > 0);
  let talked = false;
  const offSaid = face.subscribe((_face, change) => {
    if (change === 'caption' && face.caption && face.captionWords > 0)
      arrivalSaid = true;
  });
  const noteTalked = () => {
    const s = safe(() => conversation?.state?.());
    if (s && (s.greeted || s.history > 0)) talked = true;
  };
  const said = () =>
    arrivalSaid || talked || Boolean(safe(greetingShown)) || false;

  function mountAll() {
    conversation = mountConversation({
      root,
      orb: orbFace,
      store: face,
      presenter,
      brain,
      words: wordsFor(t),
      window: win,
      listenReady: holdable,
      greetingShown: said,
      reducedMotion,
      touch,
      onChange: () => {
        syncSlot();
        noteTurn();
      },
      heard: () => {
        const v = safe(() => voice?.state?.());
        return v?.speaking && Number.isFinite(v.at)
          ? { at: v.at, text: v.text }
          : null;
      },
    });
    omnibar.attachLine({
      line: conversation.line,
      rows: conversation.rows,
      root: conversation.root,
    });
    conversation.root.addEventListener('keydown', onLineEnter, true);
    lastTurn = 'none';
    gestures = attachGestures({
      window: win,
      slot,
      conversation,
      entranceRunning,
      skipEntrance,
      soundLocked,
      unlockSound,
      listenReady: holdable,
      keepTalkOpen: (target) => Boolean(target.closest?.('[data-keep-talk]')),
      yields,
    });
    syncSlot();
    if (lineSizes && conversation.line) {
      lineSizes.disconnect();
      lineSizes.observe(conversation.line);
    }
  }

  function unmountAll() {
    noteTalked();
    safe(() => root.removeEventListener('keydown', onLineEnter, true));
    safe(() => gestures?.dispose());
    gestures = null;
    safe(() => omnibar.detachLine());
    safe(() => conversation?.dispose());
    conversation = null;
  }

  function yields(event) {
    if (live && event.type === 'keydown' && event.key === 'Escape') {
      event.preventDefault();
      endLive();
      return true;
    }
    return hostYields(event, {
      document: doc,
      talkRoot: root,
      talkOpen: Boolean(conversation?.isOpen()),
    });
  }

  function syncSlot() {
    const open = Boolean(conversation?.isOpen());
    slot.setAttribute('aria-expanded', String(open));
    slot.setAttribute('aria-controls', root.id || '');
    const words = wordsFor(t);
    const label = open ? words.orbLabelOpen : words.orbLabel;
    if (slot.getAttribute('aria-label') !== label)
      slot.setAttribute('aria-label', label);
  }

  // ── One conversation on screen (the lead's rule) ──
  // The chat panel (History) opening folds his talk as Escape's close would;
  // his talk rising folds the panel, without ending a typed turn in flight
  // (chatControl 'chat-fold').
  const panelOpen = () => Boolean(safe(voiceView)?.chat?.open);
  let panelWas = panelOpen();
  function readPanel() {
    const open = panelOpen();
    if (open && !panelWas && conversation?.isOpen()) conversation.close();
    panelWas = open;
  }
  const offPanel = face.subscribe((_face, change) => {
    if (change !== 'expanded' || !face.expanded || !panelOpen()) return;
    safe(() => controls()?.emit?.('chat-fold'));
  });

  // ── The live conversation: one line in the rows' place ──
  function readLive() {
    readPanel();
    const view = safe(voiceView);
    const mode = view?.root?.assistantMode;
    const next = mode === 'voice';
    if (next !== live) {
      live = next;
      if (live) {
        safe(() => presenter.stop());
        if (!liveLine) {
          liveLine = doc.createElement('p');
          liveLine.className = 'status jarvis-live-line';
          liveLine.setAttribute('role', 'status');
          liveLine.setAttribute('dir', 'auto');
        }
        liveLine.textContent = t(HOST_WORDS.live);
        conversation?.rows?.append(liveLine);
        if (conversation && !conversation.isOpen())
          conversation.open({ focus: false });
      } else {
        liveLine?.remove();
        face.setMood('idle');
        safe(() => orb()?.setMood?.('idle'));
      }
    }
    if (live) {
      const speaking = view?.root?.speaker === 'ai';
      const mood = speaking ? 'speaking' : 'listening';
      if (face.mood !== mood) face.setMood(mood);
      safe(() => orb()?.setMood?.(mood));
    }
    readFailure(view);
  }
  // A live conversation that failed (a key missing, a token refused, no
  // microphone) is one plain sentence in his exchange, in his listener's
  // words, as a hold without the key says it. Then the voice control is put
  // to rest as its panel's close would (its error over, its panel closed),
  // so nothing of it is left. A typed turn's fault is his exchange's own.
  let voiceStatus = safe(voiceView)?.root?.status ?? 'idle';
  function readFailure(view) {
    const status = view?.root?.status ?? 'idle';
    const was = voiceStatus;
    voiceStatus = status;
    if (status !== 'error' || was === 'error' || view?.error?.typed) return;
    win.setTimeout(() => {
      const now = safe(voiceView);
      if (!conversation || now?.root?.status !== 'error' || now.error?.typed)
        return;
      win.dispatchEvent(
        new win.CustomEvent(LISTEN_EVENTS.error, {
          detail: { code: liveFailureCode(now.error) },
        }),
      );
      safe(() => controls()?.emit?.('settings-close'));
    }, 0);
  }
  function endLive() {
    safe(() => controls()?.emit?.('button'));
  }
  // A press on the orb while live ends it (before the gestures' own press).
  on(
    slot,
    'click',
    (event) => {
      if (!live) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      endLive();
    },
    { capture: true },
  );

  // ── A hold while the listening key is missing (the owner's point 4): no
  // listener exists to answer it, so the host answers in its place: the
  // talk opens and his sentence for a missing key stands in the exchange.
  // His gestures keep the press a press (a hold is not also a click).
  on(win, LISTEN_EVENTS.holdStart, () => {
    if (listener || !keyMissing()) return;
    win.setTimeout(() => {
      if (!conversation || listener) return;
      win.dispatchEvent(
        new win.CustomEvent(LISTEN_EVENTS.error, {
          detail: { code: 'key-not-set' },
        }),
      );
    }, 0);
  });

  // ── The app's questions go to his exchange ──
  on(win, JARVIS_EVENTS.ask, (event) => {
    const text = String(event?.detail?.text ?? '').trim();
    if (!text || !conversation) return;
    conversation.ask(text);
  });
  // ── History and the voice switch (JarvisDock.vue's text buttons) ──
  const engine = () => {
    const name = status()?.voice?.engine;
    return name === 'elevenlabs' || name === 'openai' ? name : 'none';
  };
  const switchOn = () => safe(() => readSoundSettings(win))?.jarvis !== false;
  const syncVoice = () => {
    const kind = switchOn() ? engine() : 'off';
    if (face.voice !== kind && !(kind !== 'off' && face.voice === 'locked'))
      face.setVoice(kind, status()?.voice?.note || '');
  };
  on(win, SETTINGS_EVENT, () => syncVoice());
  on(win, JARVIS_EVENTS.talkAction, (event) => {
    const action = event?.detail?.action;
    if (action === 'voice') writeSoundSetting(win, 'jarvis', !switchOn());
    else if (action === 'history') {
      if (conversation?.isOpen()) conversation.close();
      safe(() => controls()?.emit?.('chat-restore'));
    }
  });
  // A row ran under his line: the talk folds.
  on(win, JARVIS_EVENTS.rowRan, () => {
    if (conversation?.isOpen()) conversation.close();
  });

  // ── A modal surface of the app opening closes the talk as Escape would ──
  const closeForSurface = () => {
    if (!conversation?.isOpen() || !openSurface(doc)) return;
    conversation.close();
  };
  const observers = [];
  if (typeof win.MutationObserver === 'function') {
    const classes = new win.MutationObserver(closeForSurface);
    classes.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    const dialogs = new win.MutationObserver(closeForSurface);
    dialogs.observe(doc.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'aria-modal', 'hidden'],
    });
    observers.push(classes, dialogs);
  }

  // ── The column's measure and the rows' foot (the finisher's V4, V5) ──
  const visible = (el) =>
    Boolean(
      el?.getBoundingClientRect &&
      (typeof el.checkVisibility !== 'function' ||
        el.checkVisibility({ visibilityProperty: true })),
    );
  const panelRects = () =>
    [...doc.querySelectorAll(PANEL_SELECTOR)]
      .filter((el) => !root.contains(el) && visible(el))
      .map((el) => el.getBoundingClientRect());
  let measured = null;
  let frameAsked = 0;
  const panelSizes =
    typeof win.ResizeObserver === 'function'
      ? new win.ResizeObserver(() => askLayout())
      : null;
  const watched = new Set();
  function layout() {
    frameAsked = 0;
    const box = root.getBoundingClientRect();
    const panels = [];
    for (const el of doc.querySelectorAll(PANEL_SELECTOR)) {
      if (panelSizes && !watched.has(el)) {
        watched.add(el);
        panelSizes.observe(el);
      }
    }
    for (const rect of panelRects()) panels.push(rect);
    // The group: the talk and the two text buttons under it.
    const value = measureValue(
      freeBand({
        width: win.innerWidth,
        top: box.top,
        bottom: box.bottom + 40,
        panels,
      }),
    );
    if (value !== measured) {
      measured = value;
      if (value) root.style.setProperty('--measure', value);
      else root.style.removeProperty('--measure');
    }
    // The hint in the column's measure: two centred lines when one does not
    // fit, and the talk grows by that line (jarvis.css data-hint-lines).
    const lines = hintLines(root.querySelector('.jarvis-talk__hint'));
    if (root.dataset.hintLines !== String(lines))
      root.dataset.hintLines = String(lines);
    const form = conversation?.line?.closest?.('.jarvis-talk__line');
    if (form) {
      const foot = Math.max(
        0,
        Math.round(box.bottom - form.getBoundingClientRect().top),
      );
      root.style.setProperty('--jarvis-rows-bottom', `${foot}px`);
    }
  }
  // Closed, nothing is laid out: the talk's opening lays out once.
  function askLayout() {
    if (frameAsked || !conversation?.isOpen()) return;
    frameAsked =
      typeof win.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame(() => layout())
        : (layout(), 0);
  }
  on(win, 'resize', () => askLayout());
  const lineSizes =
    typeof win.ResizeObserver === 'function'
      ? new win.ResizeObserver(() => askLayout())
      : null;
  if (typeof win.MutationObserver === 'function') {
    const panelsChanged = new win.MutationObserver(() => askLayout());
    panelsChanged.observe(doc.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    observers.push(panelsChanged);
  }
  const offMeasure = face.subscribe((_face, change) => {
    if (change === 'expanded' && face.expanded) layout();
  });

  mountAll();
  layout();
  syncVoice();
  const offLocale = onLocale(() => remount());
  const offVoice = watchVoice(() => readLive());
  readLive();

  /**
   * A change of language (SPEC 27.4.5): the talk is mounted again only when
   * it is closed and idle (no turn, no voice, no ear); else the change waits
   * for that moment. The new mount greets no one twice (said()).
   */
  let wantRemount = false;
  const idle = () =>
    !conversation.isOpen() &&
    !conversation.busy() &&
    !safe(() => presenter.speaking?.()) &&
    !safe(() => voice?.speaking?.());
  function remount() {
    if (!conversation) return false;
    if (!idle()) {
      wantRemount = true;
      return false;
    }
    wantRemount = false;
    unmountAll();
    mountAll();
    return true;
  }
  // The moment comes when the talk closes or the orb's mood falls idle (a
  // turn or the voice ended with the talk closed).
  const offRemount = face.subscribe((_face, change) => {
    if (!wantRemount) return;
    if (
      (change === 'expanded' && !face.expanded) ||
      (change === 'mood' && face.mood === 'idle')
    )
      win.setTimeout(() => {
        if (wantRemount) remount();
      }, 0);
  });

  return {
    get conversation() {
      return conversation;
    },
    presenter,
    get listener() {
      return listener;
    },
    /** The status answered again: a listener once listening is ready. */
    statusChanged: () => {
      makeListener();
      syncVoice();
    },
    voiceChanged: () => readLive(),
    live: () => live,
    remount,
    /** Whether a greeting would be one too many (an earlier one, a turn). */
    greetingShown: () => {
      noteTalked();
      return said();
    },
    state() {
      const s = conversation?.state?.() ?? null;
      return {
        open: Boolean(s?.open),
        line: s?.line ?? '',
        turn: s?.turn ?? 'none',
        words: s?.words ?? 0,
        listening: s?.listening ?? 'none',
        rows:
          conversation?.rows?.querySelectorAll?.('.omnibar-item').length ?? 0,
        live,
        listenReady: listenReady(),
        timers: s?.timers ?? 0,
        lastAnswer: s?.lastAnswer ?? null,
        history: s?.history ?? 0,
      };
    },
    /** Lays out the column's measure and the rows' foot now. */
    layout: () => layout(),
    dispose() {
      safe(offMeasure);
      safe(offSaid);
      safe(offPanel);
      safe(() => panelSizes?.disconnect());
      safe(() => lineSizes?.disconnect());
      if (frameAsked) safe(() => win.cancelAnimationFrame?.(frameAsked));
      safe(offLocale);
      safe(offVoice);
      safe(offRemount);
      for (const o of observers) safe(() => o.disconnect());
      for (const off of offs) safe(off);
      offs.length = 0;
      safe(() => chat.stop());
      liveLine?.remove();
      unmountAll();
      safe(() => presenter.dispose());
      safe(() => listener?.dispose());
      listener = null;
      delete root.dataset.hintLines;
    },
  };
}
