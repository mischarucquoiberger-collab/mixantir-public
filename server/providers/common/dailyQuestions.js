import fsp from 'node:fs/promises';
import path from 'node:path';
import { createVoiceBudget, unbilledStatus } from '../jarvis/budget.js';
import { jarvisEnabled } from '../jarvis/persona.js';

// A ceiling of calls to the model a day while Jarvis is on: the twin of
// the owner's own page (JARVIS/lib/openai-chat.mjs), with the same name
// (JARVIS_CHAT_DAILY_REQUESTS), the same default and reading, the same ledger
// (<countsDir>/chat, one part file per server, budget.js) and the same
// refusal, so both count in one ledger when they share a counts folder and
// his page's sentence for a refused question fits the app's answer too. One
// unit is counted at the moment a call would go to the vendor (a request the
// route refuses itself costs nothing) and given back only when the vendor's
// status says for certain it billed nothing (budget.js's unbilledStatus():
// any 4xx, 500 or 503); a 502, 504 or 52x (a gateway may answer so after the
// vendor billed) and a lost connection may have been billed, so they stay
// counted. What is
// counted is calls, not questions: a question the model answers with tools is
// several calls (N tool rounds are N + 1 calls), each billed, so counting
// every call is the safer guard.
// With Jarvis off nothing is counted and nothing is written.
//
// A BLIP IS ANSWERED AS A BLIP. budget.reserve() answers null when the count
// could not be read just now (a passing EMFILE and the like) and false only
// when the day is closed or used up. Only false is the day's ceiling: null
// gets a refusal of its own (503, code count_busy, Retry-After 1) that the
// route answers as an ordinary failure, so the person is offered "Try again"
// and the next question, the trouble gone, goes through. Telling them the
// day's questions are used up would be wrong until midnight.
export const DEFAULT_CHAT_DAILY_REQUESTS = 500;

/**
 * JARVIS_CHAT_DAILY_REQUESTS as a whole number: unset or unreadable takes the
 * default (500); "0" means no daily ceiling, as on his page.
 * @param {string|undefined} raw
 * @returns {number} 0 for none
 */
export function resolveDailyRequests(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return DEFAULT_CHAT_DAILY_REQUESTS;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_CHAT_DAILY_REQUESTS;
  return Math.floor(value);
}

/** Seconds until the next local midnight, at least 1 (his Retry-After). */
function secondsToMidnight(ms) {
  const next = new Date(ms);
  next.setHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - ms) / 1000));
}

/**
 * @param {{
 *   countsDir?: string|null,
 *   fs?: object,
 *   now?: () => number,
 *   environment?: Record<string, string|undefined>,
 *   serverName?: string,
 *   log?: (line: string) => void,
 * }} [options] `countsDir` null keeps the count in memory.
 */
export function createDailyQuestions({
  countsDir = null,
  fs = fsp,
  now = Date.now,
  environment = process.env,
  serverName = 'app',
  log = (line) => console.warn(line),
} = {}) {
  const limit = () =>
    resolveDailyRequests(environment.JARVIS_CHAT_DAILY_REQUESTS);
  const budget = createVoiceBudget({
    dir: countsDir ? path.join(countsDir, 'chat') : null,
    fs,
    now,
    serverName,
    // 0 is "no ceiling"; the count still runs so the day is known.
    limit: () => limit() || Number.MAX_SAFE_INTEGER,
    perMinute: Number.MAX_SAFE_INTEGER,
    warn: (line) =>
      log(String(line).replace('the voice budget', 'the chat budget')),
  });
  // The refusals this keeper made itself. The route tells the day's ceiling
  // apart from a vendor's own 429 by the very response, never by its body:
  // a vendor could answer with any code.
  const refusals = new WeakSet();
  return {
    /** Whether the ceiling applies now: only while Jarvis is on. */
    applies: () => jarvisEnabled(environment),
    /**
     * The vendor's fetch, counted: over the day's ceiling no request is
     * made and the handler gets his page's own 429 (code daily_limit, a
     * Retry-After to midnight), which it answers as a throttle. When the
     * count could not be read just now no request is made either, and the
     * handler gets a 503 (code count_busy, Retry-After 1) that is not the
     * day's ceiling: refused() is false for it.
     */
    counted(fetchImpl) {
      return async (url, init) => {
        const day = await budget.reserve(1);
        if (day === null)
          return new Response(
            JSON.stringify({ error: { code: 'count_busy' } }),
            {
              status: 503,
              headers: {
                'Content-Type': 'application/json',
                'Retry-After': '1',
              },
            },
          );
        if (!day) {
          const refused = new Response(
            JSON.stringify({ error: { code: 'daily_limit' } }),
            {
              status: 429,
              headers: {
                'Content-Type': 'application/json',
                'Retry-After': String(secondsToMidnight(now())),
              },
            },
          );
          refusals.add(refused);
          return refused;
        }
        // The page may have left, or the time limit fired, while the count
        // was read and written: a fetch with that signal sends nothing, so
        // the unit goes back and the call ends as aborted, without a fetch.
        // A fetch that starts and then throws (a lost connection) may have
        // been billed, so that one stays counted.
        if (init?.signal?.aborted) {
          await budget.refund(1, day);
          init.signal.throwIfAborted();
        }
        const response = await fetchImpl(url, init);
        if (response && unbilledStatus(response.status))
          await budget.refund(1, day);
        return response;
      };
    },
    /**
     * Whether this response is the day's ceiling, made by counted() above:
     * the route then says limit "day" beside its code, as his server does.
     * @param {unknown} response
     */
    refused: (response) =>
      typeof response === 'object' &&
      response !== null &&
      refusals.has(response),
    /**
     * { day, requests, limit, by } as his page's route.budget() answers, and
     * `stale: true` while a ledger file cannot be read (the last numbers).
     */
    async status() {
      const { day, chars, by, stale } = await budget.status();
      return {
        day,
        requests: chars,
        limit: limit(),
        by,
        ...(stale ? { stale: true } : {}),
      };
    },
    settled: () => budget.settled(),
  };
}

const shared = new WeakMap();
/**
 * One ledger keeper per counts folder, server name and settings in this
 * process, so the app's two chat routes (OpenAI and Gemini, both on
 * process.env) count through one budget and one part file; other servers
 * share the ledger through their own part files. Routes made with other
 * settings (tests) get their own, which reads their settings.
 * @param {string} countsDir
 * @param {{ environment?: Record<string, string|undefined>, serverName?: string }} [options]
 */
export function sharedDailyQuestions(
  countsDir,
  { environment = process.env, serverName = 'app' } = {},
) {
  if (!shared.has(environment)) shared.set(environment, new Map());
  const byFolder = shared.get(environment);
  const key = `${serverName}\n${countsDir}`;
  if (!byFolder.has(key))
    byFolder.set(
      key,
      createDailyQuestions({ countsDir, environment, serverName }),
    );
  return byFolder.get(key);
}
