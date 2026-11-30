// Test doubles for the Jarvis voice: an in-memory file system that records
// every write, a fake fetch that records every request, and vendor answers.
import path from 'node:path';
import { partName, readPartName } from './budget.js';

export const EL_KEY = 'el-fixture-key-7c41';
export const OPENAI_KEY = 'sk-fixture-key-93ab';
export const ROOT = '/fixture/.gev-cache/jarvis';

const missing = (target) =>
  Object.assign(new Error(`ENOENT: ${target}`), { code: 'ENOENT' });

export function memoryFs() {
  const files = new Map();
  const dirs = new Set(['/']);
  const writes = [];
  const parentOk = (target) => dirs.has(path.dirname(target));
  return {
    files,
    writes,
    async mkdir(dir, { recursive } = {}) {
      writes.push(['mkdir', dir]);
      if (!recursive && !parentOk(dir)) throw missing(dir);
      let current = dir;
      while (!dirs.has(current)) {
        dirs.add(current);
        current = path.dirname(current);
      }
    },
    async writeFile(target, data) {
      writes.push(['writeFile', target]);
      if (!parentOk(target)) throw missing(target);
      files.set(target, Buffer.from(data));
    },
    async rename(from, to) {
      writes.push(['rename', from, to]);
      if (!files.has(from)) throw missing(from);
      files.set(to, files.get(from));
      files.delete(from);
    },
    async link(from, to) {
      writes.push(['link', from, to]);
      if (!files.has(from)) throw missing(from);
      if (files.has(to))
        throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      files.set(to, files.get(from));
    },
    async unlink(target) {
      writes.push(['unlink', target]);
      if (!files.delete(target)) throw missing(target);
    },
    async readFile(target, encoding) {
      if (!files.has(target)) throw missing(target);
      const data = files.get(target);
      return encoding ? data.toString(encoding) : Buffer.from(data);
    },
    async readdir(dir) {
      if (!dirs.has(dir)) throw missing(dir);
      return [...files.keys()]
        .filter((name) => path.dirname(name) === dir)
        .map((name) => path.basename(name));
    },
  };
}

/** A fetch that records calls and answers with `reply(url, init, index)`. */
export function fakeFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method,
      redirect: init.redirect,
      headers: { ...init.headers },
      // A JSON body is read back; another (the take's form) is kept as sent.
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    });
    return reply(String(url), init, calls.length - 1);
  };
  return { calls, fetchImpl };
}

export const AUDIO = Buffer.from('ID3-fixture-mp3-bytes');

/** ElevenLabs's with-timestamps answer for `text`, 0.1 s per character. */
export function elevenLabsReply(text, audio = AUDIO) {
  const characters = [...text];
  return Response.json({
    audio_base64: audio.toString('base64'),
    alignment: {
      characters,
      character_start_times_seconds: characters.map((_, i) => i / 10),
      character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
    },
    normalized_alignment: null,
  });
}

export function elevenLabsError(status, code) {
  return Response.json(
    {
      detail: {
        type: 'error',
        code,
        message: `Upstream says ${code}; key ${EL_KEY} was used`,
        request_id: 'req-1',
      },
    },
    { status },
  );
}

export function openAiReply(audio = AUDIO) {
  return new Response(audio, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
}

export function openAiError(status, code = null) {
  return Response.json(
    {
      error: {
        message: `Incorrect API key provided: ${OPENAI_KEY}`,
        type: code,
        code,
      },
    },
    { status },
  );
}

/** A clock the test moves by hand. */
export function fakeClock(start = Date.UTC(2026, 10, 30, 15, 0, 0)) {
  let value = start;
  const now = () => value;
  now.advance = (ms) => {
    value += ms;
  };
  return now;
}

/**
 * ElevenLabs's refusal for a restricted key that lacks a right, in the shape
 * its answers have: the legacy `status` field and a message that names the
 * permission (text_to_speech or voices_read), or a `code` that names it.
 */
export function elevenLabsMissingRight(
  permission = 'text_to_speech',
  { status = 401, shape = 'status' } = {},
) {
  const message = `The API key you used is missing the permission ${permission} to execute this operation. Key ${EL_KEY}.`;
  const detail =
    shape === 'code'
      ? { type: 'authorization_error', code: 'missing_permissions', message }
      : shape === 'feature'
        ? {
            type: 'error',
            code: 'feature_not_available',
            message: 'Upstream says no',
          }
        : shape === 'message'
          ? { message }
          : { status: 'missing_permissions', message };
  return Response.json({ detail }, { status });
}

/** GET /v2/voices: the account's voices. */
export function elevenLabsVoices(voices) {
  return Response.json({
    voices: voices.map(([voice_id, name, labels = {}]) => ({
      voice_id,
      name,
      category: 'premade',
      labels,
    })),
    has_more: false,
    next_page_token: null,
  });
}

/**
 * A ledger folder's day as every budget on it reads it, read straight from
 * the files: the part files of the latest day in <dir>/parts plus the old
 * budget.json when it holds that day. Answers { day, chars, by (characters
 * per server name), parts (the part files' names) }, or null when nothing is
 * saved. Works on memoryFs() and on node:fs/promises alike.
 */
export async function savedLedger(fs, dir) {
  const files = [];
  try {
    for (const name of await fs.readdir(path.join(dir, 'parts'))) {
      const part = readPartName(name);
      if (part) files.push({ ...part, file: name });
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  let old = null;
  try {
    old = JSON.parse(await fs.readFile(path.join(dir, 'budget.json'), 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const days = files.map((part) => part.day);
  if (old?.day) days.push(old.day);
  if (!days.length) return null;
  const day = days.sort().at(-1);
  const by = {};
  const add = (name, chars) => {
    if (chars > 0) by[name] = (by[name] || 0) + chars;
  };
  const today = files.filter((part) => part.day === day);
  for (const part of today) {
    const saved = JSON.parse(
      await fs.readFile(path.join(dir, 'parts', part.file), 'utf8'),
    );
    add(part.name, saved.chars);
  }
  if (old?.day === day) {
    let parted = 0;
    for (const [key, chars] of Object.entries(old.by || {})) {
      add(partName(key), chars);
      parted += chars;
    }
    add('other', old.chars - parted);
  }
  const chars = Object.values(by).reduce((sum, n) => sum + n, 0);
  return { day, chars, by, parts: today.map((part) => part.file) };
}
