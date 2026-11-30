import { readRequestBody } from './request.js';
import {
  clientKey,
  makeCostRateLimiter,
  resolvePerMinuteCap,
} from './rate-limit.js';
import { waitForSignal } from '../../../src/sources/requestDeadline.js';
import { readResponseJsonCapped } from '../../../src/sources/httpBody.js';
import { isGeminiRequestOriginAllowed } from '../gemini/request.js';
import { parseUsage } from './textTools.js';

const MAX_BYTES = 512 * 1024;
const FAILURE = 'Could not connect. Try again.';
// A rejected key is not retried upstream for this long, unless the key changes.
const REJECTED_KEY_COOLDOWN_MS = 60_000;

// What an upstream failure says about the key or the account. Gemini answers
// an invalid key with 400 and an ErrorInfo reason, not 401; OpenAI answers an
// account without credit with 429 insufficient_quota, which waiting won't fix.
// A 403 is the key's project, region or permissions, so it cools down too but
// does not blame the key. Only small error bodies are read.
async function upstreamRefusal(response, signal) {
  const { status } = response;
  if (status === 401) return 'API_KEY_REJECTED';
  if (status === 403) return 'ACCESS_DENIED';
  if (![400, 429].includes(status)) return null;
  let error;
  try {
    error = (await readResponseJsonCapped(response, 16 * 1024, signal))?.error;
  } catch {
    return null;
  }
  if (
    status === 400 &&
    Array.isArray(error?.details) &&
    error.details.some((detail) => detail?.reason === 'API_KEY_INVALID')
  )
    return 'API_KEY_REJECTED';
  if (status === 429 && error?.code === 'insufficient_quota')
    return 'QUOTA_EXCEEDED';
  return null;
}

// Pass through only a delay in whole seconds, capped at an hour. With
// `capped` false (the day's ceiling only, whose Retry-After the daily keeper
// wrote itself as the seconds to local midnight) the delay goes as it is:
// capping it at an hour would tell the page to ask again long before the
// day is over. A vendor's own delay is not ours to trust, so it stays capped.
function upstreamRetryAfter(response, capped = true) {
  const value = String(response.headers?.get?.('retry-after') ?? '').trim();
  if (!/^\d{1,6}$/.test(value)) return null;
  const seconds = Math.max(Number(value), 1);
  return String(capped ? Math.min(seconds, 3600) : seconds);
}

const MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? String(value) : '-';

function safeRounds(toolRounds, input) {
  try {
    return toolRounds(input);
  } catch {
    return null;
  }
}

/**
 * The one line written after each answer of the vendor: the provider, the
 * model and numbers only (input, cached input and output tokens, the tool
 * rounds before this request, the milliseconds), never a word of the
 * question or the answer. An unknown number is "-".
 */
export function usageLine({ provider, model, usage, rounds, ms }) {
  const name =
    typeof model === 'string' && MODEL_NAME.test(model) ? model : '-';
  return [
    '[chat] usage',
    `provider=${provider === 'gemini' ? 'gemini' : 'openai'}`,
    `model=${name}`,
    `input=${count(usage?.inputTokens)}`,
    `cached=${count(usage?.cachedInputTokens)}`,
    `output=${count(usage?.outputTokens)}`,
    `rounds=${count(rounds)}`,
    `ms=${count(Math.round(ms))}`,
  ].join(' ');
}

export function createTextChatHandler({
  provider,
  prepare,
  parse,
  fetchImpl = (...args) => fetch(...args),
  resolveApiKey,
  resolveHost = () => process.env.HOST,
  resolveAllowedHosts = () => process.env.GEV_ALLOWED_HOSTS,
  resolveRateLimit = () =>
    process.env[`GEV_RATELIMIT_${provider.toUpperCase()}_CHAT_PER_MIN`],
  // An unset chat throttle follows the provider's own cost throttle.
  resolveProviderRateLimit = () => undefined,
  providerPerMin = 30,
  // Returns { error, code } when the route must refuse before any key is used.
  refuse = () => null,
  now = Date.now,
  timeoutMs = 60000,
  // The ceiling of calls to the model a day while Jarvis is on
  // (dailyQuestions.js); null (his page's own route, which counts around this
  // handler) or Jarvis off sends with fetchImpl itself, as before.
  dailyQuestions = null,
  // How many tool rounds of this turn came before this request, from the
  // request's own shape (never its words); null when not known.
  toolRounds = () => null,
  // One line of numbers per answer while Jarvis is on (S4: what a question
  // costs); with Jarvis off nothing is written, as before Jarvis.
  log = (line) => console.warn(line),
} = {}) {
  let limiter;
  let rejected = null;
  return async (req, res) => {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (status, value, code) => {
      if (req.aborted || res.destroyed || res.writableEnded) return;
      res.statusCode = status;
      if (status >= 400) res.setHeader('Connection', 'close');
      res.end(
        JSON.stringify(
          typeof value === 'string'
            ? { error: value, ...(code ? { code } : {}) }
            : value,
        ),
      );
    };
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reply(405, 'Method not allowed');
    }
    const lifetime = new AbortController();
    const disconnect = () => {
      if (!res.writableEnded) lifetime.abort();
    };
    req.once('aborted', disconnect);
    res.once('close', disconnect);
    const timer = setTimeout(() => lifetime.abort(), timeoutMs);
    timer.unref?.();
    let response;
    let usage = null;
    try {
      if (
        !isGeminiRequestOriginAllowed(req, resolveHost(), resolveAllowedHosts())
      )
        return reply(403, FAILURE);
      const refusal = refuse();
      if (refusal) return reply(503, refusal.error, refusal.code);
      const apiKey = String(resolveApiKey() || '').trim();
      if (!apiKey)
        return reply(
          503,
          'Add an API key in Provider Settings',
          'API_KEY_MISSING',
        );
      if (rejected && (rejected.key !== apiKey || now() >= rejected.until))
        rejected = null;
      if (rejected) {
        res.setHeader(
          'Retry-After',
          String(Math.max(1, Math.ceil((rejected.until - now()) / 1000))),
        );
        return reply(502, FAILURE, rejected.code);
      }
      if (limiter === undefined)
        limiter = makeCostRateLimiter(
          resolveRateLimit(),
          resolvePerMinuteCap(resolveProviderRateLimit(), providerPerMin),
        );
      if (limiter && !limiter(clientKey(req))) {
        res.setHeader('Retry-After', '60');
        return reply(429, FAILURE, 'RATE_LIMITED');
      }
      if (
        !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
      )
        return reply(415, FAILURE);
      if (Number(req.headers['content-length']) > MAX_BYTES)
        return reply(413, FAILURE);
      const raw = await readRequestBody(req, MAX_BYTES, lifetime.signal);
      let input;
      try {
        input = JSON.parse(raw);
      } catch {
        return reply(400, FAILURE);
      }
      const prepared = prepare(input);
      if (!prepared) return reply(400, FAILURE);
      if (prepared.errorStatus) return reply(prepared.errorStatus, FAILURE);
      const { endpoint, body, headers } = prepared;
      lifetime.signal.throwIfAborted();
      // Whether Jarvis is on for this route: the app's routes ask their
      // ceiling, which follows the server's JARVIS_ENABLED; his page's own
      // route passes no ceiling and is Jarvis itself. With Jarvis off the
      // chat is what it was before Jarvis: no count and no usage line.
      const jarvisOn = dailyQuestions ? dailyQuestions.applies() : true;
      const vendorFetch =
        jarvisOn && dailyQuestions
          ? dailyQuestions.counted(fetchImpl)
          : fetchImpl;
      const started = now();
      const acquisition = Promise.resolve(
        vendorFetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: lifetime.signal,
          headers: { 'Content-Type': 'application/json', ...headers(apiKey) },
          body: JSON.stringify(body),
        }),
      );
      void acquisition.then(
        (late) => {
          response = late;
          if (lifetime.signal.aborted) void late.body?.cancel().catch(() => {});
        },
        () => {},
      );
      response = await waitForSignal(acquisition, lifetime.signal);
      lifetime.signal.throwIfAborted();
      if (response.redirected || (response.url && response.url !== endpoint))
        throw new Error('Unexpected destination');
      if (!response.ok) {
        const refusal = await upstreamRefusal(response, lifetime.signal);
        if (refusal) {
          void response.body?.cancel().catch(() => {});
          rejected = {
            key: apiKey,
            code: refusal,
            until: now() + REJECTED_KEY_COOLDOWN_MS,
          };
          return reply(502, FAILURE, refusal);
        }
        void response.body?.cancel().catch(() => {});
        if (![429, 503].includes(response.status)) return reply(502, FAILURE);
        // A 503 also comes from the daily keeper itself when the day's count
        // could not be read just now (code count_busy, Retry-After 1): it is
        // answered exactly as a vendor's 503, an ordinary failure the page
        // offers to try again, never as the day's ceiling.
        const dayCeiling = Boolean(dailyQuestions?.refused?.(response));
        const retryAfter = upstreamRetryAfter(response, !dayCeiling);
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        // The day's ceiling says so beside its code, as his server does
        // ({ error, code, limit: "day" }), so a page can tell "used up until
        // tomorrow" from "busy for a moment". The per-minute guard and a
        // vendor's own 429 do not carry it.
        if (dayCeiling)
          return reply(429, {
            error: FAILURE,
            code: 'RATE_LIMITED',
            limit: 'day',
          });
        return reply(
          response.status,
          FAILURE,
          response.status === 429 ? 'RATE_LIMITED' : undefined,
        );
      }
      const data = await readResponseJsonCapped(
        response,
        MAX_BYTES,
        lifetime.signal,
      );
      lifetime.signal.throwIfAborted();
      usage = parseUsage(provider, data);
      if (jarvisOn)
        log(
          usageLine({
            provider,
            model: prepared.model ?? body?.model,
            usage,
            rounds: safeRounds(toolRounds, input),
            ms: now() - started,
          }),
        );
      const result = parse(data);
      if (!result || JSON.stringify(result).includes(apiKey))
        return reply(502, { error: FAILURE, usage });
      reply(200, { ...result, usage });
    } catch (error) {
      reply(
        error?.code === 'BODY_TOO_LARGE'
          ? 413
          : lifetime.signal.aborted
            ? 504
            : 502,
        { error: FAILURE, usage },
      );
    } finally {
      if (lifetime.signal.aborted)
        void response?.body?.cancel().catch(() => {});
      clearTimeout(timer);
      req.off('aborted', disconnect);
      res.off('close', disconnect);
    }
  };
}
