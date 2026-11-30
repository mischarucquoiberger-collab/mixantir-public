// The page now uses public/shell/conversation.js; this file still exports greetingFor (used there),
// and the Chat class below stays, unused, as the reference the Mixantir session reads.
// The conversation: composer, history, streaming replies over SSE, stop, errors.
import { SSEParser } from "./sse.js";
import { ReplyWriter, typesetStatic } from "./typeset.js";

const DEFAULT_FAILURE = "The language model didn't answer.";
const FAILURE_TAIL = " Check that the server is still running, then send that again.";
const IDLE_STREAM_TIMEOUT_MS = 45000;  // no bytes for this long: give up
const VOICE_OFF_TAIL_MS = 500;         // speaking lingers this long after the last delta

/** @param {number} hour 0..23 */
export function greetingFor(hour) {
  if (hour >= 5 && hour <= 11) return "Good morning. What can I do for you?";
  if (hour >= 12 && hour <= 17) return "Good afternoon. What can I do for you?";
  if (hour >= 18 && hour <= 23) return "Good evening. What can I do for you?";
  return "You're up late. What do you need?";
}

export class Chat {
  /**
   * @param {{
   *   log: HTMLElement, column: HTMLElement, form: HTMLFormElement,
   *   input: HTMLTextAreaElement, send: HTMLButtonElement,
   *   voice: import("./voice.js").Voice, reducedMotion: boolean,
   *   onState: (name: "idle"|"thinking"|"speaking"|"error") => void,
   *   onPulse: (strength: number) => void,
   *   onKeystroke: () => void,
   *   onFirstMessage: () => void,
   * }} o
   */
  constructor(o) {
    Object.assign(this, o);
    this.history = [];
    this.active = null; // the in-flight request
    this.greeting = null;
    this.speakingTimer = 0;
    this.speakingGuard = 0;
    this.started = false;

    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.active) this.stop();
      else this.submit();
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!this.active) this.submit();
      }
    });
    this.input.addEventListener("input", () => {
      this.autosize();
      this.syncButton();
      this.onKeystroke();
    });
    this.syncButton();
  }

  /** Lay out the greeting invisibly so the orb's region is final before it appears. */
  prepareGreeting() {
    if (this.greeting) return;
    const turn = el("div", "turn turn-reply greeting is-pending");
    typesetStatic(turn, greetingFor(new Date().getHours()), this.reducedMotion, false);
    this.column.prepend(turn);
    this.greeting = turn;
  }

  /** Show the time-of-day greeting as the first line. */
  showGreeting(animate) {
    this.prepareGreeting();
    const turn = this.greeting;
    turn.classList.remove("is-pending");
    if (!animate) return;
    turn.replaceChildren();
    typesetStatic(turn, greetingFor(new Date().getHours()), this.reducedMotion, true);
  }

  autosize() {
    const i = this.input;
    i.style.height = "auto";
    i.style.height = `${i.scrollHeight}px`;
  }

  syncButton() {
    if (this.active) {
      this.send.hidden = false;
      this.send.textContent = "Stop";
      return;
    }
    this.send.textContent = "Send";
    this.send.hidden = this.input.value.trim() === "";
  }

  submit() {
    const text = this.input.value.trim();
    if (!text) return;
    this.voice.cancel();
    this.cancelSpeakingTimers();
    if (!this.started) { this.started = true; this.onFirstMessage(); }
    const turn = el("div", "turn turn-user");
    turn.textContent = text;
    this.column.append(turn);
    this.history.push({ role: "user", content: text });
    this.input.value = "";
    this.autosize();
    this.request();
  }

  stop() {
    if (!this.active) return;
    this.active.stopped = true;
    this.active.controller.abort();
  }

  /** Escape key from anywhere. */
  handleEscape() {
    if (this.active) this.stop();
    else if (this.voice.busy) { this.voice.cancel(); this.toIdle(); }
  }

  async request() {
    const reply = el("div", "turn turn-reply");
    reply.setAttribute("aria-busy", "true");
    const status = el("p", "status");
    status.textContent = "Thinking…";
    reply.append(status);
    this.column.append(reply);
    this.scrollToEnd(true);

    const controller = new AbortController();
    const req = { controller, stopped: false, timedOut: false, reply };
    this.active = req;
    this.syncButton();
    this.onState("thinking");

    let watchdog = 0;
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { req.timedOut = true; controller.abort(); }, IDLE_STREAM_TIMEOUT_MS);
    };

    const writer = new ReplyWriter(reply, {
      reducedMotion: this.reducedMotion,
      onProse: (t) => this.voice.feed(t),
    });
    let gotDelta = false;
    let outcome = null; // { kind: "done" } | { kind: "error", message }

    const onEvent = (event, data) => {
      if (outcome) return;
      let payload;
      try { payload = JSON.parse(data); } catch { payload = null; }
      if (event === "delta") {
        const text = payload && typeof payload.text === "string" ? payload.text : "";
        if (!text) return;
        if (!gotDelta) {
          gotDelta = true;
          status.remove();
          this.onState("speaking");
        }
        writer.push(text);
        if (!this.voice.enabled) this.onPulse(0.45 + Math.min(text.length, 24) / 40);
        this.lastDeltaAt = performance.now();
        this.scrollToEnd(false);
      } else if (event === "done") {
        outcome = { kind: "done" };
      } else if (event === "error") {
        const msg = payload && typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : null;
        outcome = { kind: "error", message: msg };
      }
    };

    try {
      arm();
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ messages: this.history.map((m) => ({ role: m.role, content: m.content })) }),
        signal: controller.signal,
      });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.includes("text/event-stream") || !res.body) {
        let message = null;
        try {
          const body = await res.json();
          if (body && typeof body.message === "string") message = body.message;
          else if (body && body.error && typeof body.error.message === "string") message = body.error.message;
        } catch { /* not JSON */ }
        outcome = { kind: "error", message };
      } else {
        const parser = new SSEParser(onEvent);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          arm();
          parser.push(decoder.decode(value, { stream: true }));
          if (outcome) { reader.cancel().catch(() => {}); break; }
        }
        if (!outcome) { parser.push(decoder.decode()); parser.end(); }
        if (!outcome) outcome = { kind: "error", message: null }; // stream ended without done
      }
    } catch (err) {
      if (req.stopped) outcome = { kind: "stopped" };
      else outcome = { kind: "error", message: null };
      if (!(err instanceof DOMException) && !(err instanceof TypeError)) {
        // Unexpected failure in our own code: keep the UI honest and surface it.
        console.error(err);
      }
    } finally {
      clearTimeout(watchdog);
    }

    this.active = null;
    this.syncButton();
    reply.removeAttribute("aria-busy");

    if (outcome.kind === "done" || outcome.kind === "stopped") {
      writer.finish();
      if (status.isConnected) status.remove();
      if (writer.text.trim()) this.history.push({ role: "assistant", content: writer.text });
      else if (outcome.kind === "stopped") reply.remove();
      if (outcome.kind === "stopped") {
        this.voice.cancel();
        this.toIdle();
      } else {
        this.voice.flush();
        this.endSpeakingWhenQuiet(writer.text.length);
      }
    } else {
      writer.finish();
      if (status.isConnected) status.remove();
      this.voice.cancel();
      this.showError(reply, outcome.message);
      this.onState("error");
    }
    this.scrollToEnd(false);
  }

  /** @param {HTMLElement} reply @param {string|null} message */
  showError(reply, message) {
    const box = el("div", "turn-error");
    const p = el("p", "");
    p.textContent = (message ?? DEFAULT_FAILURE) + FAILURE_TAIL;
    const again = el("button", "text-button");
    again.type = "button";
    again.textContent = "Try again";
    again.addEventListener("click", () => {
      reply.remove();
      this.request();
    });
    box.append(p, again);
    reply.append(box);
  }

  /** Speaking ends when the stream is done and the speech queue is empty. */
  endSpeakingWhenQuiet(chars) {
    this.cancelSpeakingTimers();
    if (this.voice.enabled && this.voice.busy) {
      // voice.onIdle calls back into voiceIdle(); this guard is the last resort.
      this.speakingGuard = setTimeout(() => { this.voice.cancel(); this.toIdle(); }, 12000 + chars * 90);
      return;
    }
    const since = performance.now() - (this.lastDeltaAt ?? 0);
    this.speakingTimer = setTimeout(() => this.toIdle(), Math.max(0, VOICE_OFF_TAIL_MS - since));
  }

  /** Called by the voice when its queue drains. */
  voiceIdle() {
    if (this.active) return; // still streaming: more sentences may come
    this.cancelSpeakingTimers();
    this.toIdle();
  }

  toIdle() {
    this.cancelSpeakingTimers();
    if (!this.active) this.onState("idle");
  }

  cancelSpeakingTimers() {
    clearTimeout(this.speakingTimer);
    clearTimeout(this.speakingGuard);
    this.speakingTimer = 0;
    this.speakingGuard = 0;
  }

  scrollToEnd(force) {
    const l = this.log;
    const near = l.scrollHeight - l.scrollTop - l.clientHeight < 120;
    if (force || near) l.scrollTop = l.scrollHeight;
  }
}

function el(tag, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
}
