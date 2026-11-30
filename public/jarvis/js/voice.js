// Spoken replies through the browser's speechSynthesis, one utterance per sentence.
// Every utterance is guarded by timeouts so a stuck engine can never hold the orb.
// `Voice` is the old chat's streaming voice; `createBrowserVoice` speaks one
// sentence at a time for the presenter (public/shell/presenter.js).

const STORAGE_KEY = "jarvis.voice";
const START_TIMEOUT_MS = 2500;    // onstart must fire within this
const BOUNDARY_GRACE_MS = 380;    // no word boundary by then: synthesise a 4 Hz pulse
const SYNTH_PULSE_MS = 250;
const CAP_BASE_MS = 3000;         // hard cap on one utterance: this plus CAP_PER_WORD_MS a word
const CAP_PER_WORD_MS = 520;
const RATE = 1.0;
const PITCH = 0.92;

/**
 * The voice JARVIS speaks with: en-GB "Daniel" first, then Google's UK male voice,
 * then any en-GB voice; null lets the engine choose (with lang en-GB).
 * @param {SpeechSynthesisVoice[]|null|undefined} voices
 * @returns {SpeechSynthesisVoice|null}
 */
export function pickVoice(voices) {
  const list = Array.isArray(voices) ? voices : Array.from(voices ?? []);
  const gb = list.filter((v) => /^en[-_]GB/i.test(v?.lang ?? ""));
  return (
    gb.find((v) => /\bDaniel\b/.test(v.name)) ??
    list.find((v) => v?.name === "Google UK English Male") ??
    gb[0] ??
    null
  );
}

/** Whether the voice switch is on in storage ("off" turns it off). @param {Storage|null|undefined} storage */
export function storedVoiceOn(storage) {
  try { return storage?.getItem(STORAGE_KEY) !== "off"; } catch { return true; }
}

export class Voice {
  /**
   * @param {{ onPulse: (strength: number) => void, onIdle: () => void }} hooks
   */
  constructor(hooks) {
    this.onPulse = hooks.onPulse;
    this.onIdle = hooks.onIdle;
    this.synth = "speechSynthesis" in window ? window.speechSynthesis : null;
    this.supported = Boolean(this.synth) && typeof window.SpeechSynthesisUtterance === "function";
    this.enabled = this.supported && readStored();
    this.queue = [];
    this.current = null;   // { utter, token }
    this.token = 0;
    this.sentenceBuffer = "";
    this.timers = new Set();
    this.synthInterval = 0;
    this.voice = null;
    if (this.supported) {
      this.pickVoice();
      this.synth.addEventListener?.("voiceschanged", () => this.pickVoice());
    }
  }

  get busy() {
    return this.current !== null || this.queue.length > 0;
  }

  pickVoice() {
    this.voice = pickVoice(this.synth.getVoices());
  }

  /** @param {boolean} on */
  setEnabled(on) {
    this.enabled = this.supported && on;
    try { localStorage.setItem(STORAGE_KEY, this.enabled ? "on" : "off"); } catch { /* private mode: not persisted */ }
    if (!this.enabled) this.cancel();
  }

  /** Feed prose as it streams; complete sentences are queued. @param {string} text */
  feed(text) {
    if (!this.enabled) return;
    this.sentenceBuffer += text;
    // A sentence ends at . ! ? or … (plus closing quotes/brackets) followed by whitespace.
    const re = /[^]*?[.!?…]+["'”’)\]]*(?=\s)/y;
    let m;
    let consumed = 0;
    re.lastIndex = 0;
    while ((m = re.exec(this.sentenceBuffer))) {
      this.enqueue(m[0]);
      consumed = re.lastIndex;
    }
    if (consumed) this.sentenceBuffer = this.sentenceBuffer.slice(consumed);
  }

  /** End of a reply: speak whatever is left. */
  flush() {
    const rest = this.sentenceBuffer;
    this.sentenceBuffer = "";
    if (this.enabled) this.enqueue(rest);
    if (!this.busy) this.onIdle();
  }

  /** @param {string} text */
  enqueue(text) {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || !/[\p{L}\p{N}]/u.test(clean)) return;
    this.queue.push(clean);
    if (!this.current) this.next();
  }

  next() {
    this.clearTimers();
    this.current = null;
    const text = this.queue.shift();
    if (text === undefined) { this.onIdle(); return; }
    const token = ++this.token;
    const utter = new SpeechSynthesisUtterance(text);
    if (this.voice) { utter.voice = this.voice; utter.lang = this.voice.lang; } else { utter.lang = "en-GB"; }
    utter.rate = 1.0;
    utter.pitch = 0.92;
    this.current = { utter, token };

    let sawBoundary = false;
    const alive = () => this.current !== null && this.current.token === token;
    const done = () => { if (alive()) this.next(); };

    utter.onstart = () => {
      if (!alive()) return;
      this.onPulse(0.7);
      // Hard cap: a generous estimate of speaking time, then move on regardless.
      const words = text.split(" ").length;
      this.later(() => { if (alive()) { this.synth.cancel(); done(); } }, 3000 + words * 520);
      this.later(() => {
        if (!alive() || sawBoundary) return;
        // This voice gives no word boundaries: pulse at about 4 Hz while it speaks.
        this.synthInterval = setInterval(() => { if (alive()) this.onPulse(0.55 + Math.random() * 0.35); }, SYNTH_PULSE_MS);
      }, BOUNDARY_GRACE_MS);
    };
    utter.onboundary = (e) => {
      if (!alive()) return;
      if (e.name && e.name !== "word") return;
      sawBoundary = true;
      this.stopSynthPulse();
      this.onPulse(0.6 + Math.random() * 0.4);
    };
    utter.onend = done;
    utter.onerror = done;

    // If the engine never starts this utterance, skip it.
    this.later(() => { if (alive() && !this.synth.speaking) done(); }, START_TIMEOUT_MS);
    this.synth.speak(utter);
  }

  cancel() {
    this.queue = [];
    this.sentenceBuffer = "";
    this.current = null;
    this.token++;
    this.clearTimers();
    if (this.synth) this.synth.cancel();
  }

  later(fn, ms) {
    const id = setTimeout(() => { this.timers.delete(id); fn(); }, ms);
    this.timers.add(id);
  }

  stopSynthPulse() {
    if (this.synthInterval) clearInterval(this.synthInterval);
    this.synthInterval = 0;
  }

  clearTimers() {
    this.stopSynthPulse();
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }
}

function readStored() {
  return storedVoiceOn(globalThis.localStorage);
}

/**
 * The browser's own voice, one utterance at a time, for the presenter.
 * Every utterance is watched: it must start within START_TIMEOUT_MS and it ends
 * at the latest CAP_BASE_MS + CAP_PER_WORD_MS a word after it started, so an
 * engine that never ends can never hold an answer.
 * @param {object} options
 * @param {Window} options.window the window whose speechSynthesis speaks
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.clock]
 * @returns {{
 *   supported(): boolean,
 *   speak(text: string, hooks?: { onStart?: () => void, onBoundary?: (charIndex: number, charLength?: number) => void }):
 *     Promise<{ ok: boolean, reason: "ended" | "capped" | "error" | "no-start" | "cancelled" | "unsupported" | "empty", error?: string }>,
 *   cancel(): void,
 * }}
 * `speak` never rejects; a new `speak` or `cancel()` answers the one before as "cancelled".
 */
export function createBrowserVoice({ window: win = globalThis.window, clock } = {}) {
  const timers = clock ?? {
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  };
  const synth = win && "speechSynthesis" in win ? win.speechSynthesis : null;
  const Utterance = typeof win?.SpeechSynthesisUtterance === "function" ? win.SpeechSynthesisUtterance : null;
  let current = null; // { finish(result) }

  const supported = () => Boolean(synth && Utterance);

  function cancel() {
    const job = current;
    current = null;
    if (job) job.finish({ ok: false, reason: "cancelled" });
    try { synth?.cancel(); } catch { /* the engine is gone */ }
  }

  function speak(text, hooks = {}) {
    if (current) cancel();
    const clean = String(text ?? "").replace(/\s+/g, " ").trim();
    if (!supported()) return Promise.resolve({ ok: false, reason: "unsupported" });
    if (!clean) return Promise.resolve({ ok: false, reason: "empty" });
    return new Promise((resolve) => {
      const ids = [];
      let started = false;
      const job = {
        finish(result) {
          if (job.done) return;
          job.done = true;
          for (const id of ids) timers.clearTimeout(id);
          if (current === job) current = null;
          resolve(result);
        },
        done: false,
      };
      current = job;
      const alive = () => current === job && !job.done;
      const later = (fn, ms) => ids.push(timers.setTimeout(fn, ms));
      const start = () => {
        if (started || !alive()) return;
        started = true;
        try { hooks.onStart?.(); } catch { /* the hook's business */ }
        const words = clean.split(" ").length;
        later(() => {
          if (!alive()) return;
          job.finish({ ok: true, reason: "capped" });
          try { synth.cancel(); } catch { /* gone */ }
        }, CAP_BASE_MS + words * CAP_PER_WORD_MS);
      };
      let utter;
      try {
        utter = new Utterance(clean);
        const voice = pickVoice(synth.getVoices?.());
        if (voice) { utter.voice = voice; utter.lang = voice.lang; } else { utter.lang = "en-GB"; }
        utter.rate = RATE;
        utter.pitch = PITCH;
      } catch {
        job.finish({ ok: false, reason: "unsupported" });
        return;
      }
      utter.onstart = start;
      utter.onboundary = (event) => {
        if (!alive()) return;
        if (event?.name && event.name !== "word") return;
        start();
        const at = Number(event?.charIndex);
        const length = Number(event?.charLength);
        if (Number.isFinite(at)) {
          try { hooks.onBoundary?.(at, Number.isFinite(length) && length > 0 ? length : undefined); } catch { /* the hook's business */ }
        }
      };
      utter.onend = () => { if (alive()) job.finish({ ok: started, reason: started ? "ended" : "no-start" }); };
      utter.onerror = (event) => {
        if (alive()) job.finish({ ok: false, reason: "error", error: String(event?.error ?? "") });
      };
      // An engine that never starts this utterance: give it up.
      later(() => {
        if (!alive() || started) return;
        let speaking = false;
        try { speaking = Boolean(synth.speaking); } catch { speaking = false; }
        if (speaking) { start(); return; }
        job.finish({ ok: false, reason: "no-start" });
        try { synth.cancel(); } catch { /* gone */ }
      }, START_TIMEOUT_MS);
      try {
        synth.speak(utter);
      } catch {
        job.finish({ ok: false, reason: "error", error: "speak" });
      }
    });
  }

  return { supported, speak, cancel };
}
