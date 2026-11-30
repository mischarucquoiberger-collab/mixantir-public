// The talk: one centred column under the orb. From the bottom up: the line
// ("Ask Jarvis anything", a hairline, Send / Stop), a place for a host's
// rows, and the exchange (a block of fixed height whose top dissolves; the
// orb above it never moves while words arrive). It asks the brain, hands the
// answer to the presenter and reveals each word as it is spoken. It listens
// to the listener's window events (hold to talk) and shows their sentences.
// mountConversation builds everything inside `root`; nothing acts at import time.

import { layoutAnswer, typesetStatic } from "../js/typeset.js";
import { WORDS, canRetry, failureSentence, greetingSentence, listenSentence } from "./words.js";

export { WORDS };

/** The talk closes by itself this long after the last word, when nothing holds it. */
export const CLOSE_AFTER_MS = 6000;
/** A keystroke shows the orb listening ("typing") this long. */
export const TYPING_MS = 1400;
/** At most this many messages go to the brain (the newest). */
export const HISTORY_LIMIT = 24;
/** The listener's window events (MX workflows/mx-orb-talk.js). */
export const LISTEN_EVENTS = Object.freeze({
  holdStart: "mixantir:jarvis-hold-start",
  holdEnd: "mixantir:jarvis-hold-end",
  state: "mixantir:jarvis-listen-state",
  level: "mixantir:jarvis-listen-level",
  heard: "mixantir:jarvis-heard",
  error: "mixantir:jarvis-listen-error",
});

const LINE_MAX_PX = 140; // the line grows to about four lines, then scrolls

/**
 * @param {{
 *   root: HTMLElement,
 *   orb: ReturnType<import("./orb.js").createOrb>,
 *   store: ReturnType<import("./store.js").createStore>,
 *   presenter: { present: Function, stop: Function, speaking: () => boolean, canSound?: () => Promise<boolean> },
 *   brain: { ask: Function, kind?: () => string },
 *   words?: Record<string, string>,
 *   window: Window,
 *   listenReady?: () => boolean,
 *   greetingShown?: () => boolean,   (default: the store's caption showed words: the arrival said the owner's sentence)
 *   reducedMotion?: boolean,
 *   touch?: boolean,
 *   onChange?: () => void,
 *   heard?: () => number | null,
 * }} options
 *   heard answers the voice's own clock (seconds of the clip heard), only for the read-out.
 *   A `settings` a host passes is not read: the voice switch is the presenter's and the page's.
 */
export function mountConversation({
  root,
  orb,
  store,
  presenter,
  brain,
  words: given = WORDS,
  window: win,
  listenReady = () => Boolean(win.__mixantirListen?.ready?.()),
  greetingShown = null,
  reducedMotion = false,
  touch = false,
  onChange = () => {},
  heard = () => null,
}) {
  const words = { ...WORDS, ...(given || {}) };
  const doc = root.ownerDocument;
  const timers = new Set();
  const offs = [];

  // ---- DOM ----
  // .jarvis-ui carries the tokens and the type of talk.css; a host needs no markup of its own.
  const addedUi = !root.classList.contains("jarvis-ui");
  root.classList.add("jarvis-talk", "jarvis-ui");
  root.dataset.open = "false";
  root.inert = true;
  const el = (tag, cls, attrs = {}) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const exchange = el("div", "jarvis-talk__exchange", {
    role: "log",
    "aria-live": "polite",
    "aria-label": words.exchangeLabel,
    tabindex: "-1",
  });
  const column = el("div", "column jarvis-talk__column");
  exchange.append(column);
  const rows = el("div", "jarvis-talk__rows", { "data-jarvis-rows": "" });
  const form = el("form", "jarvis-talk__line", { autocomplete: "off" });
  const lineId = `jarvis-line-${Math.random().toString(36).slice(2, 8)}`;
  const label = el("label", "visually-hidden", { for: lineId });
  label.textContent = words.lineLabel;
  const line = el("textarea", "jarvis-talk__input", {
    id: lineId,
    rows: "1",
    placeholder: words.placeholder,
    dir: "auto",
    spellcheck: "true",
    enterkeyhint: "send",
    "data-assistant": "",
  });
  const send = el("button", "text-button jarvis-talk__send", { type: "submit" });
  send.textContent = words.send;
  send.hidden = true;
  form.append(label, line, send);
  const hint = el("p", "jarvis-talk__hint", { "aria-hidden": "true" });
  hint.textContent = touch ? words.lineHintTouch : words.lineHint;
  // Listening and "One moment…" are read out by assistive technology, not only shown as a placeholder.
  const spoken = el("p", "visually-hidden", { role: "status" });
  root.replaceChildren(exchange, rows, form, hint, spoken);
  const say = (text) => { if (spoken.textContent !== text) spoken.textContent = text; };

  // ---- state ----
  const history = [];
  let open = false;
  let turn = "none";
  let held = false; // a hold is in progress (between hold-start and hold-end)
  let forgotten = false; // the take being sent was forgotten (Stop or Escape): its words are not asked
  let listening = "idle"; // the listener's state
  let typingTimer = 0; // while set, the orb listens to the keys ("typing")
  let arrivalSaid = false;
  offs.push(store.subscribe((s, change) => {
    if (change === "caption" && s.caption && s.captionWords > 0) arrivalSaid = true;
  }));
  let greeted = false;
  let closeTimer = 0;
  let pointerIn = false;
  let follow = true;
  let lastTarget = -1;
  let disposed = false;

  const later = (fn, ms) => {
    const id = win.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  };
  const cancel = (id) => { if (id) { win.clearTimeout(id); timers.delete(id); } };
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    offs.push(() => target.removeEventListener(type, fn, opts));
  };

  const setTurn = (next) => {
    turn = next;
    root.dataset.turn = next;
    changed();
  };
  const mood = (name) => {
    store.setMood(name);
    orb.setMood(name);
  };
  function changed() {
    syncSend();
    syncHint();
    review();
    try { onChange(); } catch { /* the host's business */ }
  }

  // ---- the line ----
  function syncSend() {
    const busy = Boolean(current) || listening === "sending";
    send.textContent = busy ? words.stop : words.send;
    send.hidden = !busy && line.value.trim() === "";
  }
  function syncHint() {
    const show = open && listenReady() && doc.activeElement === line && line.value === "" && listening === "idle";
    root.dataset.hint = show ? "on" : "off";
  }
  function autosize() {
    line.style.height = "auto";
    const h = Math.min(LINE_MAX_PX, line.scrollHeight);
    line.style.height = `${h}px`;
    line.style.overflowY = line.scrollHeight > LINE_MAX_PX ? "auto" : "hidden";
  }
  function insert(text) {
    const start = line.selectionStart ?? line.value.length;
    const end = line.selectionEnd ?? line.value.length;
    line.setRangeText(text, start, end, "end");
    onInput();
  }
  function onInput() {
    autosize();
    keepInView();
    orb.keystroke();
    typing();
    changed();
  }

  on(form, "submit", (e) => {
    e.preventDefault();
    if (current || listening === "sending") stopAnswer();
    else submit();
  });
  on(line, "keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submit();
    }
  });
  on(line, "input", onInput);
  on(line, "focus", () => changed());
  on(line, "blur", () => changed());
  on(root, "focusout", () => later(() => changed(), 0));
  on(root, "pointerenter", () => { pointerIn = true; changed(); });
  on(root, "pointerleave", () => { pointerIn = false; changed(); });
  // The person scrolling back stops the exchange from following; coming back to the end resumes it.
  const stopFollowing = () => { follow = false; };
  on(exchange, "wheel", stopFollowing, { passive: true });
  on(exchange, "touchmove", stopFollowing, { passive: true });
  on(exchange, "scroll", () => {
    if (!follow && lastTarget >= 0 && Math.abs(exchange.scrollTop - lastTarget) < 24) follow = true;
  }, { passive: true });

  function submit() {
    const text = line.value.trim();
    if (!text) return;
    line.value = "";
    autosize();
    ask(text);
  }

  /** A keystroke: the orb listens for TYPING_MS, then goes back to rest (unless something else set a mood). */
  function typing() {
    if (current || hearing()) return;
    cancel(typingTimer);
    if (store.mood === "idle" || store.mood === "listening") store.setMood("listening");
    typingTimer = later(() => {
      typingTimer = 0;
      if (store.mood === "listening" && !hearing()) store.setMood("idle");
      changed();
    }, TYPING_MS);
  }
  const hearing = () => listening === "asking-permission" || listening === "listening";
  /** The two listenings, as the read-out names them. */
  const listenKind = () => (hearing() ? "hearing" : typingTimer ? "typing" : "none");

  // ---- the exchange ----
  function append(node) {
    column.append(node);
    keepInView(true);
  }

  /** Scroll so the newest shown words sit at the block's foot; smooth, one line at a time. */
  function keepInView(force = false) {
    if (force) follow = true;
    if (!follow) return;
    const box = exchange.getBoundingClientRect();
    const toContent = (y) => y - box.top + exchange.scrollTop;
    let bottom;
    if (current?.ctl) {
      // An answer being spoken: its unseen lines stay below the foot; the foot follows the last word
      // shown, or "Thinking…" over its first line before that.
      const last = current.ctl.last();
      bottom = toContent((last ?? current.status ?? current.reply).getBoundingClientRect()[last || current.status ? "bottom" : "top"]);
    } else {
      const anchor = lastShownChild();
      bottom = anchor ? toContent(anchor.getBoundingClientRect().bottom) : exchange.scrollHeight;
    }
    const pad = parseFloat(win.getComputedStyle(exchange).paddingBottom) || 0;
    const target = Math.max(0, Math.round(bottom + pad - exchange.clientHeight));
    if (Math.abs(target - lastTarget) < 1 && Math.abs(exchange.scrollTop - target) < 1) return;
    lastTarget = target;
    exchange.scrollTo({ top: target, behavior: reducedMotion || force === "instant" ? "auto" : "smooth" });
  }
  function lastShownChild() {
    for (let n = column.lastElementChild; n; n = n.previousElementSibling) {
      if (n.getBoundingClientRect().height > 0) return n;
    }
    return null;
  }

  function showGreeting() {
    if (greeted || history.length || arrivalSaid || greetingShown?.()) return;
    greeted = true;
    const turnEl = el("div", "turn turn-reply greeting", { dir: "auto" });
    column.append(turnEl);
    typesetStatic(turnEl, greetingSentence(new Date().getHours(), words), reducedMotion, true);
    keepInView("instant");
  }

  function statusLine(text, cls = "") {
    const p = el("p", `status ${cls}`.trim(), { dir: "auto" });
    p.textContent = text;
    return p;
  }

  /**
   * A turn: one question and what became of it. Every continuation checks that its turn is
   * still the current one, so an older turn never touches the mood, the turn state, Send / Stop
   * or the status line of a newer one.
   */
  let current = null; // { id, phase: "thinking" | "speaking", controller, reply, status, ctl, question, heardLog }
  let turnSeq = 0;
  let lastAnswer = null;

  /**
   * The one way a turn ends. how: "done" (spoken to its end), "error" (its sentence is shown),
   * "stopped" (Stop, Escape, a close, a hold, a newer question: an answer on its way is dropped,
   * an answer being spoken shows whole). The question always stays, in the column and in history.
   */
  function endTurn(t, how) {
    if (!t || t.ended) return;
    t.ended = true;
    t.controller.abort();
    t.status?.remove();
    t.status = null;
    if (t.ctl) {
      if (how === "stopped" && t.phase === "speaking") presenter.stop?.();
      t.ctl.finish();
      lastAnswer = { text: t.answer, times: t.ctl.times(), heard: t.heardLog, outcome: t.outcome ?? null };
    } else if (how === "stopped") {
      t.reply.remove();
    }
    t.reply.removeAttribute("aria-busy");
    if (current !== t) return;
    current = null;
    mood("idle");
    setTurn(how === "error" ? "error" : t.ctl ? "done" : "none");
    keepInView();
  }

  /** The person is being heard, or a take is being turned into words: nothing may be presented now. */
  const earBusy = () => held || hearing() || listening === "sending";

  async function ask(text, { retry = false } = {}) {
    const question = String(text ?? "").trim();
    if (!question || disposed) return;
    if (current) endTurn(current, "stopped");
    else if (presenter.speaking?.()) presenter.stop?.();
    // An older "Try again" goes when a newer question is asked.
    for (const b of column.querySelectorAll(".turn-error .text-button")) b.remove();
    if (!open) openTalk({ focus: false });
    if (!retry) {
      const mine = el("div", "turn turn-user", { dir: "auto" });
      mine.textContent = question;
      append(mine);
      history.push({ role: "user", content: question });
    }
    const reply = el("div", "turn turn-reply", { dir: "auto", "aria-busy": "true" });
    const status = statusLine(words.thinking, "turn-status");
    reply.append(status);
    append(reply);

    const t = { id: ++turnSeq, phase: "thinking", controller: new AbortController(), reply, status, ctl: null, question, heardLog: [] };
    current = t;
    mood("thinking");
    setTurn("thinking");

    let result;
    try {
      result = await brain.ask(history.slice(-HISTORY_LIMIT), { signal: t.controller.signal });
    } catch {
      result = { ok: false, code: "ANSWER", message: null };
    }
    if (current !== t || t.ended || disposed) return;

    if (!result?.ok || typeof result.text !== "string" || !result.text.trim()) {
      if (result?.stopped || result?.code === "STOPPED") return endTurn(t, "stopped");
      return showError(t, failureSentence(result?.code, words), { retry: canRetry(result?.code) });
    }
    // An answer that arrives while the person is being heard is dropped.
    if (earBusy()) return endTurn(t, "stopped");

    const answer = result.text.trim();
    history.push({ role: "assistant", content: answer });
    // The whole answer is laid out unseen; "Thinking…" stays over its first line until a word shows.
    t.answer = answer;
    const said = el("span", "visually-hidden");
    said.textContent = answer;
    const body = el("div", "turn-reply__words", { "aria-hidden": "true" });
    status.classList.add("is-over");
    reply.append(said, body);
    t.ctl = layoutAnswer(body, answer, { reducedMotion });
    t.phase = "speaking";
    setTurn("speaking");
    keepInView();
    try {
      t.outcome = await presenter.present(answer, {
        onProgress: (chars) => {
          if (current !== t || t.ended) return;
          const before = t.ctl.shown();
          t.ctl.reveal(chars);
          if (t.ctl.shown() > before) {
            t.status?.remove();
            t.status = null;
            const h = heard();
            for (let i = before; i < t.ctl.shown(); i += 1) t.heardLog.push(h);
          }
          keepInView();
          onChange();
        },
      });
    } catch {
      t.outcome = null;
    }
    if (current !== t || t.ended) return;
    endTurn(t, "done");
  }

  function showError(t, sentence, { retry = true } = {}) {
    const { reply } = t;
    reply.replaceChildren();
    t.status = null;
    const box = el("div", "turn-error");
    const p = el("p", "status", { dir: "auto" });
    p.textContent = sentence;
    box.append(p);
    // No "Try again" when asking again cannot help (DAILY_LIMIT: the day's questions are used up).
    if (retry) {
      const again = el("button", "text-button", { type: "button" });
      again.textContent = words.tryAgain;
      again.addEventListener("click", () => {
        reply.remove();
        ask(t.question, { retry: true });
        line.focus({ preventScroll: true });
      }, { once: true });
      box.append(again);
    }
    reply.append(box);
    orb.flashError();
    endTurn(t, "error");
  }

  /** Stop: a question on its way is dropped, a voice fades and its words show whole, a take being sent is forgotten. */
  function stopAnswer() {
    if (current) {
      endTurn(current, "stopped");
      return true;
    }
    if (listening === "sending") {
      forgetTake();
      return true;
    }
    if (presenter.speaking?.()) {
      presenter.stop?.();
      return true;
    }
    return false;
  }

  // ---- open and close ----
  function openTalk({ focus = true, char = "" } = {}) {
    if (disposed) return;
    if (!open) {
      open = true;
      root.inert = false;
      root.dataset.open = "true";
      store.setExpanded(true);
      orb.talk(true);
      showGreeting();
    }
    if (focus) line.focus({ preventScroll: true });
    if (char) insert(char);
    changed();
  }

  function closeTalk({ focusOrb = false, orbEl = null } = {}) {
    if (!open || disposed) return;
    cancel(closeTimer);
    closeTimer = 0;
    if (current) endTurn(current, "stopped");
    else if (presenter.speaking?.()) presenter.stop?.();
    if (listening === "sending") forgetTake();
    open = false;
    pointerIn = false;
    if (focusOrb && orbEl) orbEl.focus({ preventScroll: true });
    else if (root.contains(doc.activeElement)) doc.activeElement.blur();
    root.dataset.open = "false";
    root.inert = true;
    store.setExpanded(false);
    orb.talk(false);
    changed();
  }

  /** The close rule: 6 s after the last word, the line empty, nothing in the column held. */
  function review() {
    const held =
      !open ||
      Boolean(current) ||
      Boolean(presenter.speaking?.()) ||
      listening !== "idle" ||
      line.value.trim() !== "" ||
      root.contains(doc.activeElement) ||
      pointerIn;
    if (held) {
      cancel(closeTimer);
      closeTimer = 0;
      return;
    }
    if (!closeTimer) closeTimer = later(() => { closeTimer = 0; review2(); }, CLOSE_AFTER_MS);
  }
  function review2() {
    const stillFree =
      open && !current && !presenter.speaking?.() && listening === "idle" &&
      line.value.trim() === "" && !root.contains(doc.activeElement) && !pointerIn;
    if (stillFree) closeTalk();
  }

  // ---- hold to talk: the listener's events ----
  /** Words from the listener count only while the talk lives in the page (the phase "docked"). */
  const docked = () => store.phase === "docked";
  function setListening(state) {
    listening = state;
    root.dataset.listening = state;
    line.placeholder =
      state === "asking-permission" || state === "listening" ? words.listening
        : state === "sending" ? words.oneMoment
          : words.placeholder;
    say(line.placeholder === words.placeholder ? "" : line.placeholder);
  }
  /** Stop or Escape while a take is being sent: its words, when they come, are not asked. */
  function forgetTake() {
    forgotten = true;
    setListening("idle");
    orb.setLevel(null);
    if (!current) mood("idle");
    changed();
  }
  on(win, LISTEN_EVENTS.holdStart, () => {
    held = true;
    forgotten = false;
    // A question on its way is stopped first, as a new typed question would stop it.
    if (current) endTurn(current, "stopped");
  });
  on(win, LISTEN_EVENTS.holdEnd, () => {
    held = false;
  });
  on(win, LISTEN_EVENTS.state, (e) => {
    const state = e?.detail?.state;
    if (!["asking-permission", "listening", "sending", "idle"].includes(state)) return;
    if (state === "sending" && forgotten) return;
    if (state === "idle" && forgotten) {
      setListening("idle");
      changed();
      return;
    }
    setListening(state);
    if (state === "asking-permission" || state === "listening") {
      cancel(typingTimer);
      typingTimer = 0;
      if (current) endTurn(current, "stopped");
      if (!open) openTalk({ focus: false });
      mood("listening");
    } else if (state === "sending") {
      orb.setLevel(null);
      mood("thinking");
    } else {
      orb.setLevel(null);
      if (!current) mood("idle");
    }
    changed();
  });
  on(win, LISTEN_EVENTS.level, (e) => {
    if (listening !== "listening") return;
    const level = Number(e?.detail?.level);
    if (Number.isFinite(level)) orb.setLevel(Math.min(1, Math.max(0, level)));
  });
  on(win, LISTEN_EVENTS.heard, (e) => {
    const wasForgotten = forgotten;
    forgotten = false;
    if (listening !== "idle") setListening("idle");
    orb.setLevel(null);
    if (wasForgotten || !docked() || disposed) {
      if (!current) mood("idle");
      changed();
      return;
    }
    const text = typeof e?.detail?.text === "string" ? e.detail.text.trim() : "";
    if (!text) {
      showListenError("nothing-heard");
      return;
    }
    // Heard words go the one way typed words go.
    ask(text);
  });
  on(win, LISTEN_EVENTS.error, (e) => {
    const wasForgotten = forgotten;
    forgotten = false;
    setListening("idle");
    orb.setLevel(null);
    if (wasForgotten || !docked() || disposed) {
      if (!current) mood("idle");
      changed();
      return;
    }
    showListenError(String(e?.detail?.code ?? "failed"));
  });
  function showListenError(code) {
    if (!open) openTalk({ focus: false });
    const note = el("div", "turn turn-reply turn-note", { dir: "auto" });
    note.append(statusLine(listenSentence(code, words)));
    append(note);
    if (!current) mood("idle");
    changed();
  }

  return {
    root,
    line,
    exchange,
    rows,
    isOpen: () => open,
    open: openTalk,
    close: closeTalk,
    ask,
    stop: stopAnswer,
    /** Escape: stops an answer on its way or the voice; otherwise closes. True when it did something. */
    escape(orbEl) {
      if (stopAnswer()) return true;
      if (open) {
        closeTalk({ focusOrb: Boolean(orbEl), orbEl });
        return true;
      }
      return false;
    },
    typeChar(char) {
      openTalk({ focus: true, char });
    },
    lineEmpty: () => line.value.trim() === "",
    busy: () => Boolean(current) || Boolean(presenter.speaking?.()) || listening !== "idle",
    /** A take is being turned into words: a new hold would be ignored by the listener. */
    sending: () => listening === "sending",
    state() {
      return {
        open,
        line: line.value,
        turn,
        words: current?.ctl ? current.ctl.shown() : lastAnswer ? lastAnswer.times.length : 0,
        listening: listenKind(),
        listener: listening,
        history: history.length,
        greeted,
        timers: timers.size,
        lastAnswer: lastAnswer ? { words: lastAnswer.times.length, times: lastAnswer.times, heard: lastAnswer.heard, outcome: lastAnswer.outcome } : null,
        revealTimes: current?.ctl ? current.ctl.times() : null,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (current) {
        const t = current;
        t.ended = true;
        t.controller.abort();
        current = null;
      }
      for (const off of offs) off();
      offs.length = 0;
      for (const id of timers) win.clearTimeout(id);
      timers.clear();
      root.replaceChildren();
      root.classList.remove("jarvis-talk");
      if (addedUi) root.classList.remove("jarvis-ui");
      for (const name of ["open", "turn", "hint", "listening"]) delete root.dataset[name];
      root.inert = false;
      store.setExpanded(false);
    },
  };
}
