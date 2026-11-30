import { readResponseJsonCapped } from '../common/http.js';
import { neverSent } from './listen.js';
import { VoiceFailure, cleanApiKey } from './voice.js';

// ElevenLabs text to speech with character timings (the with-timestamps
// endpoint): one JSON answer holds the MP3 as base64 and the start and end of
// every character, from which the words are built.
export const ELEVENLABS_BASE = 'https://api.elevenlabs.io';
export const ELEVENLABS_DEFAULT_MODEL = 'eleven_flash_v2_5';
export const ELEVENLABS_OUTPUT_FORMAT = 'mp3_44100_128';
// ElevenLabs's old default voices end on 2026-12-31. These are the Infinity
// voices that replace George ("Eldrin - Crisp British Baritone") and Daniel
// ("Finley - Articulate Anchor"); a voice the account cannot reach moves on.
export const ELEVENLABS_VOICES = Object.freeze([
  '6WwXjDDEMyNmFG95zycZ',
  'fnYMz3F5gMEDGMWcH1ex',
]);
export const ELEVENLABS_SETTINGS = Object.freeze({
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: true,
  speed: 1,
});
const MAX_ANSWER_BYTES = 12 * 1024 * 1024;
const MAX_VOICES_BYTES = 4 * 1024 * 1024;
const VOICE_ID = /^[A-Za-z0-9]{8,64}$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const VOICE_CODES = new Set([
  'voice_not_found',
  'invalid_voice_id',
  'voice_access_denied',
]);
// A restricted key that lacks a right: ElevenLabs answers 401 or 403 with
// "missing_permissions" (or a message that names the permission) or with
// "feature_not_available".
const RIGHT_CODE = /permission|feature_not_available|feature_denied/;
const RIGHT_TEXT =
  /\bpermissions?\b|\bfeature\b[^.]*\b(?:not available|denied|not allowed|disabled)\b/i;

/**
 * Words with their times in seconds from the clip's start, from ElevenLabs's
 * per-character alignment. Whitespace separates words; a word starts at its
 * first character's start and ends at its last character's end.
 * @param {{characters?: string[], character_start_times_seconds?: number[], character_end_times_seconds?: number[]}|null} alignment
 * @returns {{w: string, s: number, e: number}[]|null}
 */
export function wordsFromAlignment(alignment) {
  const chars = alignment?.characters;
  const starts = alignment?.character_start_times_seconds;
  const ends = alignment?.character_end_times_seconds;
  if (
    !Array.isArray(chars) ||
    !Array.isArray(starts) ||
    !Array.isArray(ends) ||
    starts.length !== chars.length ||
    ends.length !== chars.length
  )
    return null;
  const round = (value) => Math.round(Number(value) * 1000) / 1000;
  const words = [];
  let word = null;
  for (let i = 0; i < chars.length; i++) {
    const char = String(chars[i] ?? '');
    if (!char.trim()) {
      if (word) words.push(word);
      word = null;
      continue;
    }
    if (!Number.isFinite(starts[i]) || !Number.isFinite(ends[i])) return null;
    if (word) {
      word.w += char;
      word.e = round(ends[i]);
    } else word = { w: char, s: round(starts[i]), e: round(ends[i]) };
  }
  if (word) words.push(word);
  return words.length ? words : null;
}

function lacksRight(status, detail) {
  if (status !== 401 && status !== 403) return false;
  if (typeof detail === 'string') return RIGHT_TEXT.test(detail);
  const codes = `${detail?.code || ''} ${detail?.status || ''}`.toLowerCase();
  return (
    RIGHT_CODE.test(codes) || RIGHT_TEXT.test(String(detail?.message || ''))
  );
}

// What an ElevenLabs refusal means. detail.code is the current field;
// detail.status is the legacy one some answers still carry. `right` is the
// kind for a key that lacks the right the request needs.
function refusal(status, detail, right = 'right') {
  const code = String(detail?.code || detail?.status || '').toLowerCase();
  if (VOICE_CODES.has(code)) return 'voice';
  if (code === 'model_access_denied') return 'access';
  if (status === 402 || /quota|credit/.test(code)) return 'quota';
  if (lacksRight(status, detail)) return right;
  if (status === 401) return 'key';
  if (status === 403) return 'access';
  if (status === 429) return 'rate';
  if (status >= 500) return 'service';
  return 'request';
}

const labelWords = (voice) =>
  new Set(
    Object.values(
      voice.labels && typeof voice.labels === 'object' ? voice.labels : {},
    ).flatMap((value) =>
      String(value ?? '')
        .toLowerCase()
        .split(/[^a-z]+/),
    ),
  );
const cleanName = (raw) =>
  String(raw ?? '')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 80) || null;

/**
 * The voice to use from an account's list (GET /v2/voices): one whose labels
 * say British and male, else a male one, else the first. Voices in `skip`
 * (already found missing) are not picked.
 * @param {{voice_id?: string, name?: string, labels?: object}[]|null} voices
 * @param {string[]} [skip]
 * @returns {{id: string, name: string|null}|null}
 */
export function pickVoice(voices, skip = []) {
  if (!Array.isArray(voices)) return null;
  const usable = voices.filter(
    (voice) =>
      voice &&
      typeof voice === 'object' &&
      VOICE_ID.test(String(voice.voice_id ?? '')) &&
      !skip.includes(voice.voice_id),
  );
  const male = (voice) => labelWords(voice).has('male');
  const chosen =
    usable.find((voice) => male(voice) && labelWords(voice).has('british')) ||
    usable.find(male) ||
    usable[0];
  return chosen ? { id: chosen.voice_id, name: cleanName(chosen.name) } : null;
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   environment?: Record<string, string|undefined>,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createElevenLabsEngine({
  fetchImpl = (...args) => globalThis.fetch(...args),
  environment = process.env,
  timeoutMs = 20_000,
} = {}) {
  // The voice that answered last; a voice-not-found answer moves it on.
  let voiceIndex = 0;
  // A voice taken from the account's own list when none of the fixed ones is
  // there: { id, name, key } (key null when taken back from disk). `listed`
  // remembers, per key, that the list was asked: { key, kind } where kind is
  // null (a voice was found), 'voices' (the key lacks the Voices right) or
  // 'voice' (no usable voice). The list is asked once per key per process.
  let found = null;
  let listed = null;
  const apiKey = () => cleanApiKey(environment.ELEVENLABS_API_KEY);
  const model = () => {
    const value = String(environment.ELEVENLABS_MODEL || '').trim();
    return MODEL_ID.test(value) ? value : ELEVENLABS_DEFAULT_MODEL;
  };
  const fixedVoices = () => {
    const own = String(environment.ELEVENLABS_VOICE_ID || '').trim();
    return [
      ...new Set([...(VOICE_ID.test(own) ? [own] : []), ...ELEVENLABS_VOICES]),
    ];
  };
  const voices = () => {
    const fixed = fixedVoices();
    return found && !fixed.includes(found.id) ? [...fixed, found.id] : fixed;
  };
  const deadline = (signal) =>
    AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(signal ? [signal] : []),
    ]);
  // A fetch that failed: never sent ('offline', which is given back) or one
  // that may have reached ElevenLabs and been billed ('timeout').
  const lost = (error, signal) =>
    new VoiceFailure(
      !signal.aborted && neverSent(error) ? 'offline' : 'timeout',
    );
  // Forget what was learned with another key: its account may differ.
  const settle = () => {
    const key = apiKey();
    if (found?.key && found.key !== key) {
      found = null;
      voiceIndex = 0;
    }
    if (listed && listed.key !== key) listed = null;
  };

  async function readDetail(response) {
    try {
      return (await readResponseJsonCapped(response, 16 * 1024))?.detail;
    } catch {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }

  // GET /v2/voices once for this key; the voice to use, or a VoiceFailure.
  async function listVoices(skip, signal) {
    const key = apiKey();
    const until = deadline(signal);
    let response;
    try {
      response = await fetchImpl(`${ELEVENLABS_BASE}/v2/voices?page_size=100`, {
        method: 'GET',
        // The key travels in a header of its own name: never to another host.
        redirect: 'error',
        headers: { 'xi-api-key': key, Accept: 'application/json' },
        signal: until,
      });
    } catch (error) {
      throw lost(error, until);
    }
    if (!response.ok) {
      const kind = refusal(
        response.status,
        await readDetail(response),
        'voices',
      );
      // A refusal that asking again would not change is remembered.
      if (kind === 'voices') listed = { key, kind };
      else if (kind === 'voice' || kind === 'request')
        listed = { key, kind: 'voice' };
      throw new VoiceFailure(
        kind === 'request' ? 'voice' : kind,
        response.status,
      );
    }
    let data;
    try {
      data = await readResponseJsonCapped(response, MAX_VOICES_BYTES);
    } catch {
      throw new VoiceFailure('service', response.status);
    }
    const picked = pickVoice(data?.voices, skip);
    listed = { key, kind: picked ? null : 'voice' };
    if (!picked) throw new VoiceFailure('voice');
    return picked;
  }

  async function request(voice, text, signal) {
    const url = `${ELEVENLABS_BASE}/v1/text-to-speech/${voice}/with-timestamps?output_format=${ELEVENLABS_OUTPUT_FORMAT}`;
    const until = deadline(signal);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        // The key travels in a header of its own name: never to another host.
        redirect: 'error',
        headers: {
          'xi-api-key': apiKey(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          text,
          model_id: model(),
          voice_settings: { ...ELEVENLABS_SETTINGS },
        }),
        signal: until,
      });
    } catch (error) {
      throw lost(error, until);
    }
    if (!response.ok)
      throw new VoiceFailure(
        refusal(response.status, await readDetail(response)),
        response.status,
      );
    let data;
    try {
      data = await readResponseJsonCapped(response, MAX_ANSWER_BYTES);
    } catch {
      throw new VoiceFailure('service', response.status);
    }
    const audio =
      typeof data?.audio_base64 === 'string'
        ? Buffer.from(data.audio_base64, 'base64')
        : null;
    if (!audio?.length) throw new VoiceFailure('service', response.status);
    return { audio, words: wordsFromAlignment(data.alignment) };
  }

  return {
    name: 'elevenlabs',
    configured: () => Boolean(apiKey()),
    key: apiKey,
    model,
    /** Voices in the order they are tried, from the one that answered last. */
    voices() {
      const list = voices();
      const start = Math.min(voiceIndex, list.length - 1);
      return list.slice(start);
    },
    settings: () => ({
      ...ELEVENLABS_SETTINGS,
      format: ELEVENLABS_OUTPUT_FORMAT,
    }),
    mime: 'audio/mpeg',
    /** The name of the voice taken from the account's list, if that is the one in use. */
    voiceName() {
      settle();
      const list = voices();
      return found && list[Math.min(voiceIndex, list.length - 1)] === found.id
        ? found.name
        : null;
    },
    /**
     * Why this engine cannot speak for the rest of the process with this key
     * ('voices' or 'voice'), or null.
     */
    blocked() {
      settle();
      return !found && listed?.kind ? listed.kind : null;
    },
    /** Take back a choice saved by an earlier process ({ id, name, after }). */
    restore(fact) {
      settle();
      const fixed = fixedVoices();
      if (
        found ||
        !fact ||
        typeof fact !== 'object' ||
        !VOICE_ID.test(String(fact.id ?? '')) ||
        fixed.includes(fact.id) ||
        !Array.isArray(fact.after) ||
        fact.after.join(',') !== fixed.join(',')
      )
        return false;
      found = { id: fact.id, name: cleanName(fact.name), key: null };
      voiceIndex = fixed.length;
      return true;
    },
    /**
     * Speak `text`. Moves through the voices while ElevenLabs says a voice is
     * not there and remembers the one that answered. When none is there, the
     * account's own voices are listed once and one of them is used; the clip
     * then carries `learned` ({ id, name, after }) for the caller to save.
     * @returns {Promise<{audio: Buffer, words: object[]|null, voice: string, model: string, mime: string, learned?: object}>}
     */
    async synthesize(text, { signal } = {}) {
      settle();
      const blockedKind = !found && listed?.kind;
      if (blockedKind) throw new VoiceFailure(blockedKind);
      const key = apiKey();
      const made = (clip, voice) => ({
        ...clip,
        voice,
        model: model(),
        mime: 'audio/mpeg',
      });
      const list = voices();
      for (
        let i = Math.min(voiceIndex, list.length - 1);
        i < list.length;
        i++
      ) {
        try {
          const clip = await request(list[i], text, signal);
          voiceIndex = i;
          if (found?.id === list[i]) found.key = key;
          return made(clip, list[i]);
        } catch (failure) {
          if (failure?.kind !== 'voice') throw failure;
          if (found?.id === list[i]) found = null;
          voiceIndex = i + 1;
        }
      }
      voiceIndex = 0;
      if (listed) throw new VoiceFailure(listed.kind || 'voice');
      const picked = await listVoices(list, signal);
      found = { ...picked, key };
      const fixed = fixedVoices();
      voiceIndex = fixed.length;
      try {
        const clip = await request(picked.id, text, signal);
        return {
          ...made(clip, picked.id),
          learned: { id: picked.id, name: picked.name, after: fixed },
        };
      } catch (failure) {
        if (failure?.kind === 'voice') {
          found = null;
          voiceIndex = 0;
          listed = { key, kind: 'voice' };
        }
        throw failure;
      }
    },
  };
}
