import {
  readResponseBytesCapped,
  readResponseJsonCapped,
} from '../common/http.js';
import { preferCodexOAuth } from '../openai/codex-auth.js';
import { neverSent } from './listen.js';
import { VoiceFailure, cleanApiKey } from './voice.js';

// OpenAI's speech interface, the fallback voice. OpenAI has announced that
// every /v1/audio/speech model ends on 2027-01-06. It returns no timings, so
// its clips carry no words.
export const OPENAI_SPEECH_URL = 'https://api.openai.com/v1/audio/speech';
export const OPENAI_SPEECH_DEFAULT_MODEL = 'gpt-4o-mini-tts';
export const OPENAI_SPEECH_DEFAULT_VOICE = 'cedar';
export const OPENAI_SPEECH_INSTRUCTIONS =
  'Speak as a calm, measured British butler: warm, unhurried, with crisp diction and a hint of dry wit.';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const VOICE_NAME = /^[a-z0-9_-]{1,40}$/;

function refusal(status, error) {
  if (status === 401) return 'key';
  if (status === 403) return 'access';
  if (status === 429)
    return error?.code === 'insufficient_quota' ||
      error?.type === 'insufficient_quota' ||
      error?.code === 'credit_balance_exhausted'
      ? 'quota'
      : 'rate';
  if (status >= 500) return 'service';
  return 'request';
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   environment?: Record<string, string|undefined>,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createOpenAiSpeechEngine({
  fetchImpl = (...args) => globalThis.fetch(...args),
  environment = process.env,
  timeoutMs = 20_000,
} = {}) {
  const apiKey = () => cleanApiKey(environment.OPENAI_API_KEY);
  const model = () => {
    const value = String(environment.OPENAI_SPEECH_MODEL || '').trim();
    return MODEL_ID.test(value) ? value : OPENAI_SPEECH_DEFAULT_MODEL;
  };
  const voice = () => {
    const value = String(environment.OPENAI_SPEECH_VOICE || '').trim();
    return VOICE_NAME.test(value) ? value : OPENAI_SPEECH_DEFAULT_VOICE;
  };
  // GEV_PREFER_CODEX_OAUTH forbids billing the API key for voice and chat;
  // speech can only bill the key, so the lock turns it off (as it does chat).
  const locked = () => {
    try {
      return preferCodexOAuth(environment);
    } catch {
      return true;
    }
  };

  return {
    name: 'openai',
    configured: () => Boolean(apiKey()) && !locked(),
    locked,
    key: apiKey,
    model,
    voices: () => [voice()],
    settings: () => ({
      format: 'mp3',
      instructions: OPENAI_SPEECH_INSTRUCTIONS,
    }),
    mime: 'audio/mpeg',
    async synthesize(text, { signal } = {}) {
      const deadline = AbortSignal.any([
        AbortSignal.timeout(timeoutMs),
        ...(signal ? [signal] : []),
      ]);
      let response;
      try {
        response = await fetchImpl(OPENAI_SPEECH_URL, {
          method: 'POST',
          // The key must never follow a redirect to another host.
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${apiKey()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: model(),
            voice: voice(),
            input: text,
            instructions: OPENAI_SPEECH_INSTRUCTIONS,
            response_format: 'mp3',
          }),
          signal: deadline,
        });
      } catch (error) {
        // Never sent ('offline', given back) or maybe billed ('timeout').
        throw new VoiceFailure(
          !deadline.aborted && neverSent(error) ? 'offline' : 'timeout',
        );
      }
      if (!response.ok) {
        let error = null;
        try {
          error = (await readResponseJsonCapped(response, 16 * 1024))?.error;
        } catch {
          await response.body?.cancel().catch(() => {});
        }
        throw new VoiceFailure(
          refusal(response.status, error),
          response.status,
        );
      }
      let bytes;
      try {
        bytes = await readResponseBytesCapped(response, MAX_AUDIO_BYTES);
      } catch {
        throw new VoiceFailure('service', response.status);
      }
      if (!bytes?.byteLength)
        throw new VoiceFailure('service', response.status);
      return {
        audio: Buffer.from(bytes),
        words: null,
        voice: voice(),
        model: model(),
        mime: 'audio/mpeg',
      };
    },
  };
}
