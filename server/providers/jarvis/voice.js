import { unbilledStatus } from './budget.js';
import { clipId } from './cache.js';

// Jarvis's voice: picks the engine (ElevenLabs, else OpenAI speech), serves a
// saved clip when there is one, keeps the owner's ceiling and makes at most
// one vendor request for the same text at once. Answers are plain objects,
// { ok: true, ...clip } or { ok: false, code, note }; a note is one of the
// fixed words below, never a key and never a vendor's own message.

export const MAX_SPEAK_CHARS = 700;
/** The note of a clip refused because the day's count could not be read. */
export const BUSY_NOTE = 'voice count not readable just now';
// A key the vendor refused is not tried again for this long, unless it changes.
export const KEY_COOLDOWN_MS = 60_000;

/** A vendor failure, by kind only (see NOTES). */
export class VoiceFailure extends Error {
  constructor(kind, status = null) {
    super(kind);
    this.name = 'VoiceFailure';
    this.kind = kind;
    this.status = status;
  }
}

/**
 * Whether a failed synthesis cannot have been billed: the vendor answered
 * with a status that says so for certain (budget.js's unbilledStatus(): any
 * 4xx, 500 or 503), or the engine refused before it sent the text (a failure
 * with no status that is not a timeout, such as 'offline': the connection
 * never went out). A 502, 504 or 52x (a gateway may answer so after the
 * vendor billed the work), a timeout or a lost connection, an unreadable
 * answer to a 2xx and any other error may have been billed, so their
 * characters stay counted. The listening ledger (listen.js) uses this too.
 */
export function unbilled(failure) {
  if (!(failure instanceof VoiceFailure) || failure.kind === 'timeout')
    return false;
  return Number.isInteger(failure.status)
    ? unbilledStatus(failure.status)
    : true;
}

/**
 * A key as it is used: spaces, line ends and quotes around it go (a key
 * pasted with a line end or in quotes works); '' when nothing is left.
 */
export function cleanApiKey(raw) {
  return String(raw ?? '').replace(
    /^[\s"'`\u00a0\ufeff]+|[\s"'`\u00a0\ufeff]+$/g,
    '',
  );
}

export const NOTES = Object.freeze({
  key: 'key rejected',
  right: 'key lacks the Text to Speech right',
  voices: 'key lacks the Voices right',
  quota: 'quota used up',
  access: 'access denied',
  rate: 'vendor busy',
  service: 'vendor error',
  timeout: 'no answer',
  offline: 'no connection',
  voice: 'voice not found',
  request: 'request refused',
});
// Failures that are not the caller's fault move on to the next engine.
const FALLS_THROUGH = new Set([
  'key',
  'right',
  'voices',
  'quota',
  'access',
  'rate',
  'service',
  'timeout',
  'offline',
  'voice',
]);
const COOLS_DOWN = new Set(['key', 'quota', 'right']);
// Where an engine keeps a choice it learned (ElevenLabs: the account's voice).
const factName = (engine) => `${engine.name}-voice`;
const LABELS = { elevenlabs: 'ElevenLabs', openai: 'OpenAI' };

/** Text to speak: line breaks become spaces, other control characters go. */
export function cleanSpeechText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim();
}

/**
 * @param {{
 *   engines: object[],
 *   cache: {get: Function, has: Function, put: Function},
 *   budget: {takeRequest: Function, reserve: Function, refund?: Function, releaseRequest?: Function, closed?: Function},
 *   enabled?: () => boolean,
 *   pinned?: (text: string) => boolean,
 *   now?: () => number,
 *   log?: (line: string) => void,
 * }} options
 */
export function createJarvisVoice({
  engines,
  cache,
  budget,
  enabled = () => true,
  pinned = () => false,
  now = Date.now,
  log = () => {},
}) {
  const cooling = new Map();
  const lastNote = new Map();
  const inflight = new Map();
  const restored = new Set();
  const fail = (code, note) => ({ ok: false, code, note });

  // An engine that learned its voice in an earlier process takes it back
  // before its first lookup, so a saved greeting is found without a request.
  async function prepare(engine) {
    if (typeof engine.restore !== 'function' || restored.has(engine.name))
      return;
    restored.add(engine.name);
    const fact = await cache.readFact?.(factName(engine));
    if (fact) engine.restore(fact);
  }

  function coolingOf(engine) {
    const blocked = engine.blocked?.();
    if (blocked) return { kind: blocked };
    const entry = cooling.get(engine.name);
    if (!entry) return null;
    if (entry.key !== engine.key() || now() >= entry.until) {
      cooling.delete(engine.name);
      return null;
    }
    return entry;
  }

  const ids = (engine, text) =>
    engine.voices().map((voice) =>
      clipId({
        text,
        engine: engine.name,
        voice,
        model: engine.model(),
        settings: engine.settings(),
      }),
    );

  async function findCached(engine, text) {
    for (const id of ids(engine, text)) {
      const clip = await cache.get(id);
      if (clip) return clip;
    }
    return null;
  }

  const answer = (clip, cached) => ({
    ok: true,
    id: clip.id,
    text: clip.text,
    engine: clip.engine,
    voice: clip.voice,
    model: clip.model,
    mime: clip.mime,
    audio: Buffer.from(clip.audio).toString('base64'),
    words: clip.words ?? null,
    cached,
  });

  async function produce(text) {
    const configured = engines.filter((engine) => engine.configured());
    if (!configured.length) return fail('KEY_NOT_SET', 'key not set');
    let rateTaken = false;
    let sent = false;
    let lastKind = null;
    for (const engine of configured) {
      await prepare(engine);
      const saved = await findCached(engine, text);
      if (saved) return answer(saved, true);
      const cool = coolingOf(engine);
      if (cool) {
        lastKind = cool.kind;
        continue;
      }
      if (!rateTaken) {
        if (!budget.takeRequest()) return fail('RATE', 'too many requests');
        rateTaken = true;
      }
      const counted = await budget.reserve(text.length);
      if (counted === null) {
        // The day's count could not be read just now (budget.js answers
        // null for a passing read error): that is no ceiling, so the code is
        // BUSY and the note says the count, not the day. Nothing was sent,
        // so the minute's slot goes back as for BUDGET, and the next clip
        // is asked as usual.
        if (!sent) budget.releaseRequest?.();
        return fail('BUSY', BUSY_NOTE);
      }
      if (!counted) {
        // Refused by the day's ceiling before anything was sent: the
        // minute's slot goes back (SPEC 27.7.2).
        if (!sent) budget.releaseRequest?.();
        return fail(
          'BUDGET',
          budget.closed?.()
            ? 'voice budget unreadable'
            : 'daily voice limit reached',
        );
      }
      let made;
      try {
        sent = true;
        made = await engine.synthesize(text);
      } catch (failure) {
        // A refusal is not billed: its characters go back to the day, so an
        // outage does not use up the ceiling and a fall-through to the next
        // engine counts the text once.
        if (unbilled(failure)) await budget.refund?.(text.length, counted);
        const kind =
          failure instanceof VoiceFailure && NOTES[failure.kind]
            ? failure.kind
            : 'service';
        lastKind = kind;
        lastNote.set(engine.name, NOTES[kind]);
        log(
          `[jarvis] ${engine.name} voice failed: ${NOTES[kind]}${
            Number.isInteger(failure?.status) ? ` (HTTP ${failure.status})` : ''
          }`,
        );
        if (COOLS_DOWN.has(kind))
          cooling.set(engine.name, {
            key: engine.key(),
            kind,
            until: now() + KEY_COOLDOWN_MS,
          });
        if (!FALLS_THROUGH.has(kind)) return fail('UPSTREAM', NOTES[kind]);
        continue;
      }
      lastNote.delete(engine.name);
      if (made.learned) await cache.writeFact?.(factName(engine), made.learned);
      const id = clipId({
        text,
        engine: engine.name,
        voice: made.voice,
        model: made.model,
        settings: engine.settings(),
      });
      const clip = {
        id,
        text,
        engine: engine.name,
        voice: made.voice,
        model: made.model,
        mime: made.mime,
        words: made.words ?? null,
        audio: made.audio,
      };
      await cache.put(id, clip, { pinned: pinned(text) });
      return answer(clip, false);
    }
    return fail('UPSTREAM', NOTES[lastKind] || NOTES.service);
  }

  return {
    /**
     * Speak `raw`: a saved clip, or one made now. Two calls with the same
     * text at once share one vendor request.
     */
    speak(raw) {
      if (!enabled())
        return Promise.resolve(fail('KEY_NOT_SET', 'Jarvis is off'));
      const text = cleanSpeechText(raw);
      if (!text) return Promise.resolve(fail('TEXT', 'text missing'));
      if (text.length > MAX_SPEAK_CHARS)
        return Promise.resolve(fail('TEXT', 'text too long'));
      const running = inflight.get(text);
      if (running) return running;
      const run = produce(text).finally(() => inflight.delete(text));
      inflight.set(text, run);
      return run;
    },
    /** Which engine answers next, with a short note. */
    status() {
      if (!enabled()) return { engine: 'none', note: 'Jarvis is off' };
      const configured = engines.filter((engine) => engine.configured());
      if (!configured.length) {
        const locked = engines.find(
          (engine) => engine.locked?.() && engine.key(),
        );
        return {
          engine: 'none',
          note: locked ? `${LABELS[locked.name]} key locked` : 'key not set',
        };
      }
      const ready = configured.find((engine) => !coolingOf(engine));
      if (!ready)
        return { engine: 'none', note: NOTES[coolingOf(configured[0]).kind] };
      const skipped = configured.slice(0, configured.indexOf(ready));
      const note = skipped.length
        ? `${LABELS[skipped[0].name]} ${NOTES[coolingOf(skipped[0]).kind]}`
        : lastNote.get(ready.name) || '';
      // The voice's own name when the engine knows it (one from the account).
      const name = ready.voiceName?.() || null;
      return { engine: ready.name, note, ...(name ? { name } : {}) };
    },
    /** Whether `raw` would be answered from disk without a vendor request. */
    async isCached(raw) {
      if (!enabled()) return false;
      const text = cleanSpeechText(raw);
      for (const engine of engines.filter((entry) => entry.configured())) {
        await prepare(engine);
        for (const id of ids(engine, text))
          if (await cache.has(id)) return true;
        if (!coolingOf(engine)) return false;
      }
      return false;
    },
  };
}
