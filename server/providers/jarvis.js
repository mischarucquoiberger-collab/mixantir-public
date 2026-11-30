import fsp from 'node:fs/promises';
import path from 'node:path';
import { sameSiteGated } from './common/same-site.js';
import { readRequestBody } from './common/request.js';
import { preferCodexOAuth } from './openai/codex-auth.js';
import { createElevenLabsEngine } from './jarvis/elevenlabs.js';
import { createOpenAiSpeechEngine } from './jarvis/openaiSpeech.js';
import { createClipCache } from './jarvis/cache.js';
import { createVoiceBudget, resolveDailyChars } from './jarvis/budget.js';
import {
  LISTEN_NOTES,
  MAX_LISTEN_BYTES,
  createJarvisListen,
  createListenRoute,
  listenDir,
  listenType,
} from './jarvis/listen.js';
import { cleanApiKey, createJarvisVoice } from './jarvis/voice.js';
import { JARVIS_GREETING } from './jarvis/greeting.js';
import { jarvisEnabled } from './jarvis/persona.js';
import { JARVIS_CACHE_DIR, defaultJarvisDir } from './jarvis/dir.js';

/**
 * Jarvis's server side (SPEC 24.5): GET /api/jarvis/status, GET
 * /api/jarvis/greeting (the one fixed sentence) and POST /api/jarvis/speak
 * { text }. The voice is made here so the page never sees a key; every clip
 * is kept under .gev-cache/jarvis/voice/ and the day's spend in
 * .gev-cache/jarvis/parts/ (the counts' folder, see countsDir below; one part
 * file per server process, budget.js). Nothing touches the disk until a
 * request needs it, and nothing is written until a clip was made. POST
 * /api/jarvis/listen (SPEC 27.7) is the owner's own listening route from his
 * JARVIS project (jarvis/listen.js, taken as it is): a take of raw audio in,
 * its words out, its seconds counted in .gev-cache/jarvis/listen/parts/.
 */
// Jarvis's folder (JARVIS_CACHE_DIR) and the default a caller gets when it
// names none (defaultJarvisDir) live in jarvis/dir.js, so the chat providers
// can take the folder without this whole service. They are exported here
// again under the same names, so every importer of this file keeps working.
export { JARVIS_CACHE_DIR, defaultJarvisDir };

const STATUS_BY_CODE = Object.freeze({
  KEY_NOT_SET: 503,
  BUDGET: 429,
  // The day's count could not be read just now: a moment's trouble, which a
  // retry a second later may pass (Retry-After 1), never the day's ceiling.
  BUSY: 503,
  RATE: 429,
  TEXT: 400,
  UPSTREAM: 502,
});
const MAX_BODY_BYTES = 8 * 1024;
/** One person speaks one take at a time: more takes than this wait. */
const LISTEN_IN_FLIGHT = 2;

function brainStatus(environment) {
  let locked;
  try {
    locked = preferCodexOAuth(environment);
  } catch {
    locked = true;
  }
  if (locked) return { ready: false, note: 'chat locked to ChatGPT sign-in' };
  // The key as the voice engines read it: quotes or spaces alone are no key.
  const ready = Boolean(cleanApiKey(environment.OPENAI_API_KEY));
  return { ready, note: ready ? '' : 'key not set' };
}

/**
 * Everything the routes use, with every dependency injectable.
 * `cacheDir: null` keeps everything in memory (no disk at all); without one
 * it is JARVIS_CACHE_DIR, or null under the unit tests' guard
 * (defaultJarvisDir).
 *
 * `countsDir` holds the day's counts (parts/ for voice characters,
 * listen/parts/ for listening seconds) apart from the clips, so the owner's
 * own JARVIS server, which runs this same code with its own clip folder, can
 * count in the app's ledgers and each key has one ceiling. It is `cacheDir`
 * unless given, so the app's files stay where they always were.
 * `serverName` names this server's part of the voice ledger and of the
 * listening ledger alike ("app" here; his server passes its own), so /status
 * can say which server spent what in each (`by`). His listen.js takes the
 * name as it is and hands it to its day count; it keeps nothing but that
 * ledger in the folder it is given, so it can be handed one under countsDir.
 */
export function createJarvisService({
  cacheDir = defaultJarvisDir(),
  countsDir = cacheDir,
  serverName = 'app',
  fs = fsp,
  fetchImpl,
  environment = process.env,
  now = Date.now,
  dayOf,
  log = (line) => console.warn(line),
} = {}) {
  const engines = [
    createElevenLabsEngine({ fetchImpl, environment }),
    createOpenAiSpeechEngine({ fetchImpl, environment }),
  ];
  const cache = createClipCache({
    dir: cacheDir ? path.join(cacheDir, 'voice') : null,
    fs,
    now,
    warn: log,
  });
  const budget = createVoiceBudget({
    dir: countsDir,
    serverName,
    fs,
    now,
    ...(dayOf ? { dayOf } : {}),
    limit: () => resolveDailyChars(environment.JARVIS_VOICE_DAILY_CHARS),
    warn: log,
  });
  const voice = createJarvisVoice({
    engines,
    cache,
    budget,
    enabled: () => jarvisEnabled(environment),
    pinned: (text) => text === JARVIS_GREETING,
    now,
    log,
  });
  const listen = createJarvisListen({
    fetchImpl,
    environment,
    dir: listenDir(countsDir),
    fs,
    now,
    locked: () => preferCodexOAuth(environment),
    log,
    serverName,
  });
  return { environment, engines, cache, budget, voice, listen };
}

/** The /api/jarvis middleware (mounted at /api/jarvis), before the gate. */
export function createJarvisHandler(service) {
  const { environment, voice, budget } = service;
  const send = (res, status, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.statusCode = status;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(JSON.stringify(body));
  };
  const answer = (res, result) => {
    if (result.ok) return send(res, 200, result);
    if (result.code === 'RATE') res.setHeader('Retry-After', '60');
    if (result.code === 'BUSY') res.setHeader('Retry-After', '1');
    return send(res, STATUS_BY_CODE[result.code] ?? 502, {
      ok: false,
      code: result.code,
      note: result.note,
    });
  };
  const allow = (req, res, method) => {
    if (req.method === method) return true;
    res.setHeader('Allow', method);
    send(res, 405, { error: 'Method not allowed' });
    return false;
  };

  async function readText(req) {
    if (
      !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')
    )
      return null;
    try {
      const body = JSON.parse(
        String(await readRequestBody(req, MAX_BODY_BYTES)),
      );
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'text') ||
        typeof body.text !== 'string'
      )
        return null;
      return body.text;
    } catch {
      return null;
    }
  }

  const listenRoute = createListenRoute(service.listen);
  let takesInFlight = 0;
  /**
   * What the listening route would answer without reading the take, asked
   * before a byte of it is read: Jarvis off, not audio, no key or a locked
   * key, or too many takes in flight. Null when the take may be read. A
   * declared size over the cap or an empty body goes to the route as it is,
   * which answers those first.
   */
  const listenEarly = (req) => {
    const declared = Number(req.headers['content-length']);
    if (declared === 0 || declared > MAX_LISTEN_BYTES) return null;
    const { note } = service.listen.status();
    const refuse = (code, kind, status) => ({
      code,
      note: LISTEN_NOTES[kind],
      status,
    });
    if (note === LISTEN_NOTES.off) return refuse('KEY_NOT_SET', 'off', 503);
    if (!listenType(req.headers['content-type']))
      return refuse('AUDIO', 'type', 415);
    if (note === LISTEN_NOTES.unset) return refuse('KEY_NOT_SET', 'unset', 503);
    if (note === LISTEN_NOTES.locked)
      return refuse('KEY_NOT_SET', 'locked', 503);
    if (takesInFlight >= LISTEN_IN_FLIGHT) return refuse('RATE', 'minute', 429);
    return null;
  };

  const routes = {
    async '/status'(req, res) {
      if (!allow(req, res, 'GET')) return;
      const enabled = jarvisEnabled(environment);
      send(res, 200, {
        enabled,
        voice: voice.status(),
        brain: enabled
          ? brainStatus(environment)
          : { ready: false, note: 'Jarvis is off' },
        greeting: {
          text: JARVIS_GREETING,
          ready: await voice.isCached(JARVIS_GREETING),
        },
        budget: await budget.status(),
        // The listening day as his listen.js reports it ({ day, seconds,
        // limit, by }), beside its readiness, as the voice's day is `budget`
        // beside `voice`: passed on as it comes, so the page reads his own
        // fields and the two servers' parts are told apart here too.
        listen: {
          ...service.listen.status(),
          budget: await service.listen.budget(),
        },
      });
    },
    async '/greeting'(req, res) {
      if (!allow(req, res, 'GET')) return;
      answer(res, await voice.speak(JARVIS_GREETING));
    },
    async '/speak'(req, res) {
      if (!allow(req, res, 'POST')) return;
      if (!jarvisEnabled(environment))
        return answer(res, await voice.speak(''));
      const text = await readText(req);
      if (text === null)
        return answer(res, { ok: false, code: 'TEXT', note: 'text missing' });
      answer(res, await voice.speak(text));
    },
    async '/listen'(req, res) {
      const early = req.method === 'POST' ? listenEarly(req) : null;
      if (early) {
        // The take is drained unread (nothing is kept), then answered, so
        // the answer reaches the client instead of a reset connection.
        await new Promise((resolve) => {
          req.once('end', resolve);
          req.once('close', resolve);
          req.resume();
        });
        if (early.code === 'RATE') res.setHeader('Retry-After', '60');
        return send(res, early.status, {
          ok: false,
          code: early.code,
          note: early.note,
        });
      }
      takesInFlight += 1;
      try {
        await listenRoute(req, res);
      } finally {
        takesInFlight -= 1;
      }
    },
  };

  return async (req, res) => {
    const route = routes[new URL(req.url || '/', 'http://local').pathname];
    try {
      if (!route) return send(res, 404, { error: 'Not found' });
      await route(req, res);
    } catch {
      send(res, 502, { ok: false, code: 'UPSTREAM', note: 'server error' });
    }
  };
}

/** Vite plugin for the dev and preview servers; same-site gated, no-store. */
export function jarvisProxy(options = {}) {
  const handler = sameSiteGated(
    createJarvisHandler(createJarvisService(options)),
  );
  return {
    name: 'jarvis',
    configureServer(server) {
      server.middlewares.use('/api/jarvis', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/jarvis', handler);
    },
  };
}
