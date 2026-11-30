// The microphone's side of hold-to-talk (Mixantir SPEC 26.4, mx-orb-talk.js "YOUR SIDE, THE PAGE").
// On mixantir:jarvis-hold-start it asks for the microphone, records the take and sends its level;
// on mixantir:jarvis-hold-end it sends the take to /api/jarvis/listen and answers with
// mixantir:jarvis-heard or mixantir:jarvis-listen-error. It sends codes, never sentences, and
// never touches the interface. Every track is stopped the moment a take ends, in every path.
// Error codes: nothing-heard (the route heard no words), not-allowed and no-microphone (the
// microphone), key-not-set (KEY_NOT_SET), limit (LIMIT: the day's seconds), rate (RATE: too many
// takes a minute), too-long (AUDIO "audio too long": the server measured more than 31 s; the
// listener's own cut at 30 s is sent, never this code), failed (everything else).

import { levelFromRms, rmsOf } from "../mixantir/src/jarvis/voicePlayer.js";

export const LISTEN_EVENTS = Object.freeze({
  holdStart: "mixantir:jarvis-hold-start",
  holdEnd: "mixantir:jarvis-hold-end",
  state: "mixantir:jarvis-listen-state",
  level: "mixantir:jarvis-listen-level",
  heard: "mixantir:jarvis-heard",
  error: "mixantir:jarvis-listen-error",
});
/** A take shorter than this is thrown away without a word. */
export const MIN_TAKE_MS = 350;
/** A take is cut here and sent. */
export const MAX_TAKE_MS = 30000;
/** At most 30 level events a second. */
export const LEVEL_EVERY_MS = 34;
/** The route is given up after this long (its vendor call has 20 s). */
export const SEND_TIMEOUT_MS = 25000;
/**
 * The containers a take may be recorded in, in order of preference: what the server can measure
 * (Opus in WebM or Ogg). AAC in MP4 is not here: the server refuses it (its length cannot be
 * measured), so a browser that can record only that offers no talking and stays with typing.
 */
export const MIME_TYPES = Object.freeze([
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
]);
/** Speech quality: asked of the recorder (a browser may ignore it); about 4 kB a second. */
export const AUDIO_BITS_PER_SECOND = 32000;
export const CONSTRAINTS = Object.freeze({
  audio: Object.freeze({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
});
const LISTEN_PATH = "/api/jarvis/listen";
const RECORDER_SLICE_MS = 250;

const safe = (fn) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** The route's note when it measured a take as longer than it takes (status 413, code AUDIO). */
export const TOO_LONG_NOTE = "audio too long";

/** A route's answer as the listener's error code; null for words heard. */
export function codeForAnswer(body) {
  if (body?.ok === true) return typeof body.text === "string" && body.text.trim() ? null : "nothing-heard";
  const code = body?.code;
  if (code === "KEY_NOT_SET") return "key-not-set";
  if (code === "LIMIT") return "limit";
  if (code === "RATE") return "rate";
  if (code === "AUDIO" && typeof body.note === "string" && body.note.trim() === TOO_LONG_NOTE) return "too-long";
  return "failed";
}

/** A getUserMedia failure as the listener's error code. */
export function codeForMediaError(error) {
  const name = error?.name;
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "not-allowed";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "no-microphone";
  return "failed";
}

/**
 * The listener.
 * @param {object} options
 * @param {Window} options.window events, navigator.mediaDevices, MediaRecorder, AudioContext, document, timers
 * @param {typeof fetch} options.fetch
 * @param {object|null|(() => object|null)} options.status the last /api/jarvis/status answer, or a function answering it
 * @param {string} [options.apiBase] prefix of every route address (default "")
 * @param {{ now: Function, setTimeout: Function, clearTimeout: Function }} [options.clock]
 * @returns {{ ready(): boolean, state(): object, dispose(): void }}
 * Also sets window.__mixantirListen = { ready, state } (removed again by dispose()).
 */
export function createListener({
  window: win = globalThis.window,
  fetch: fetchImpl = win?.fetch ? (...args) => win.fetch(...args) : undefined,
  status,
  apiBase = "",
  clock,
} = {}) {
  const time = clock ?? {
    now: () => win?.performance?.now?.() ?? Date.now(),
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (id) => win.clearTimeout(id),
  };
  let take = null; // the take being asked for or recorded
  let sending = null; // { controller, timer } while a take is on its way
  let phase = "idle";
  let disposed = false;
  let takes = 0;
  let last = null;

  // Listening needs the microphone, a recorder, and a container of ours that the recorder can make:
  // never the browser's own default (it may be AAC in MP4, which the server refuses).
  const apis = () =>
    typeof win?.navigator?.mediaDevices?.getUserMedia === "function" &&
    typeof win?.MediaRecorder === "function" &&
    pickType() !== "";
  const currentStatus = () => safe(() => (typeof status === "function" ? status() : status)) ?? null;
  const ready = () => !disposed && apis() && currentStatus()?.listen?.ready === true;

  const emit = (name, detail) => {
    if (disposed) return;
    const Event = win?.CustomEvent ?? globalThis.CustomEvent;
    safe(() => win.dispatchEvent(new Event(name, { detail })));
  };
  const say = (next) => {
    if (phase === next) return;
    phase = next;
    emit(LISTEN_EVENTS.state, { state: next });
  };

  /** Ends the take's hardware: every track stopped, the meter's context closed. */
  function release(job) {
    if (job.released) return;
    job.released = true;
    if (job.levelTimer !== null) safe(() => time.clearTimeout(job.levelTimer));
    if (job.cutTimer !== null) safe(() => time.clearTimeout(job.cutTimer));
    job.levelTimer = job.cutTimer = null;
    if (job.recorder && job.recorder.state !== "inactive") safe(() => job.recorder.stop());
    for (const track of safe(() => job.stream?.getTracks?.()) ?? []) safe(() => track.stop());
    safe(() => job.source?.disconnect?.());
    const ctx = job.context;
    job.context = null;
    if (ctx) safe(() => Promise.resolve(ctx.close?.()).catch(() => {}));
  }

  /** The first of MIME_TYPES the recorder can make, or "" (then listening is not possible). */
  function pickType() {
    const Recorder = win?.MediaRecorder;
    if (typeof Recorder?.isTypeSupported !== "function") return "";
    return MIME_TYPES.find((type) => safe(() => Recorder.isTypeSupported(type)) === true) ?? "";
  }

  function meter(job) {
    const Context = win.AudioContext ?? win.webkitAudioContext;
    if (typeof Context !== "function") return;
    try {
      const context = new Context();
      job.context = context;
      const source = context.createMediaStreamSource(job.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser); // never to the speakers
      job.source = source;
      const data = new Float32Array(analyser.fftSize);
      safe(() => Promise.resolve(context.resume?.()).catch(() => {}));
      const tick = () => {
        job.levelTimer = null;
        if (job.released || take !== job) return;
        let value = 0;
        try {
          analyser.getFloatTimeDomainData(data);
          value = levelFromRms(rmsOf(data));
        } catch {
          value = 0;
        }
        emit(LISTEN_EVENTS.level, { level: value });
        job.levelTimer = time.setTimeout(tick, LEVEL_EVERY_MS);
      };
      job.levelTimer = time.setTimeout(tick, LEVEL_EVERY_MS);
    } catch {
      // No meter: the take goes on without its level.
      if (job.context) safe(() => Promise.resolve(job.context.close?.()).catch(() => {}));
      job.context = null;
    }
  }

  /** The recorder at speech quality; without the bitrate when the browser refuses it. */
  function makeRecorder(stream, type) {
    const base = type ? { mimeType: type } : {};
    try {
      return new win.MediaRecorder(stream, { ...base, audioBitsPerSecond: AUDIO_BITS_PER_SECOND });
    } catch {
      return type ? new win.MediaRecorder(stream, base) : new win.MediaRecorder(stream);
    }
  }

  async function start(source) {
    const job = {
      source: null,
      origin: source,
      stream: null,
      recorder: null,
      context: null,
      chunks: [],
      type: "",
      startedAt: null,
      endedAt: null,
      levelTimer: null,
      cutTimer: null,
      released: false,
      ending: null, // null | "send" | "cancel"
      stopped: null,
    };
    take = job;
    say("asking-permission");
    let stream;
    try {
      stream = await win.navigator.mediaDevices.getUserMedia(CONSTRAINTS);
    } catch (error) {
      if (take !== job) return;
      take = null;
      release(job);
      say("idle");
      if (job.ending !== "cancel") fail(codeForMediaError(error));
      return;
    }
    job.stream = stream;
    if (take !== job || job.ending || disposed) {
      // Released, cancelled or hidden before the microphone answered: nothing was recorded.
      release(job);
      if (take === job) {
        take = null;
        say("idle");
      }
      return;
    }
    try {
      job.type = pickType();
      // Only a container the server can measure; never the browser's own default.
      if (!job.type) throw new Error("no container of ours");
      const recorder = makeRecorder(stream, job.type);
      job.recorder = recorder;
      job.stopped = new Promise((resolve) => {
        recorder.onstop = () => resolve();
        recorder.onerror = () => resolve();
      });
      recorder.ondataavailable = (event) => {
        if (event?.data && event.data.size > 0) job.chunks.push(event.data);
      };
      recorder.start(RECORDER_SLICE_MS);
    } catch {
      take = null;
      release(job);
      say("idle");
      fail("failed");
      return;
    }
    job.startedAt = time.now();
    meter(job);
    job.cutTimer = time.setTimeout(() => {
      job.cutTimer = null;
      if (take === job && !job.ending) end(job, "send");
    }, MAX_TAKE_MS);
    say("listening");
  }

  function fail(code) {
    last = { ...(last ?? {}), code };
    emit(LISTEN_EVENTS.error, { code });
  }

  /** The take is over: the microphone goes at once; then it is thrown away or sent. */
  async function end(job, how) {
    if (job.ending) return;
    job.ending = how;
    if (!job.recorder) return; // still asking: start() lets it go when the microphone answers
    job.endedAt = time.now();
    const ms = job.endedAt - job.startedAt;
    const stopped = job.stopped;
    release(job);
    take = null;
    if (how === "cancel" || ms < MIN_TAKE_MS) {
      last = { code: null, seconds: ms / 1000, bytes: 0, type: job.type, sent: false };
      say("idle");
      return;
    }
    say("sending");
    const controller = new AbortController();
    const current = { controller, timer: null };
    sending = current;
    current.timer = time.setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    await Promise.race([stopped, new Promise((resolve) => time.setTimeout(resolve, 1000))]);
    const type = (safe(() => job.recorder.mimeType) || job.type || job.chunks[0]?.type || "audio/webm").trim();
    const BlobType = win.Blob ?? globalThis.Blob;
    const blob = new BlobType(job.chunks, { type });
    const seconds = Math.min(MAX_TAKE_MS, ms) / 1000;
    last = { code: null, seconds, bytes: blob.size, type, sent: true };
    let code = null;
    let text = "";
    try {
      if (typeof fetchImpl !== "function") throw new Error("no fetch");
      const response = await fetchImpl(apiBase + LISTEN_PATH, {
        method: "POST",
        headers: { "Content-Type": type, "X-Jarvis-Seconds": seconds.toFixed(2) },
        body: blob,
        signal: controller.signal,
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      code = response.ok || body?.ok === false ? codeForAnswer(body) : "failed";
      if (!code) text = body.text.trim();
    } catch {
      code = "failed";
    } finally {
      safe(() => time.clearTimeout(current.timer));
    }
    if (sending !== current || disposed) return;
    sending = null;
    say("idle");
    if (code) fail(code);
    else emit(LISTEN_EVENTS.heard, { text });
  }

  const onHoldStart = (event) => {
    if (disposed || take || sending || !ready()) return; // a second hold, or nothing to hold with: ignored
    takes++;
    void start(event?.detail?.source === "space" ? "space" : "orb");
  };
  const onHoldEnd = (event) => {
    const job = take;
    if (!job) return;
    void end(job, event?.detail?.cancel === true ? "cancel" : "send");
  };
  const onVisibility = () => {
    if (win.document?.visibilityState === "hidden" && take) void end(take, "cancel");
  };

  safe(() => win.addEventListener(LISTEN_EVENTS.holdStart, onHoldStart));
  safe(() => win.addEventListener(LISTEN_EVENTS.holdEnd, onHoldEnd));
  safe(() => win.document?.addEventListener?.("visibilitychange", onVisibility));
  safe(() => win.addEventListener("pagehide", onVisibility));

  const state = () => ({
    state: phase,
    ready: ready(),
    source: take?.origin ?? null,
    recordingMs: take?.startedAt != null ? Math.max(0, time.now() - take.startedAt) : 0,
    sending: Boolean(sending),
    takes,
    last,
  });
  const readout = { ready, state };
  safe(() => (win.__mixantirListen = readout));

  return {
    ready,
    state,
    dispose() {
      if (disposed) return;
      const job = take;
      take = null;
      if (job) {
        job.ending = "cancel";
        release(job);
      }
      if (sending) {
        safe(() => time.clearTimeout(sending.timer));
        safe(() => sending.controller.abort());
        sending = null;
      }
      phase = "idle";
      disposed = true;
      safe(() => win.removeEventListener(LISTEN_EVENTS.holdStart, onHoldStart));
      safe(() => win.removeEventListener(LISTEN_EVENTS.holdEnd, onHoldEnd));
      safe(() => win.document?.removeEventListener?.("visibilitychange", onVisibility));
      safe(() => win.removeEventListener("pagehide", onVisibility));
      if (win && win.__mixantirListen === readout) safe(() => delete win.__mixantirListen);
    },
  };
}
