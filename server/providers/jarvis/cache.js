import { createHash } from 'node:crypto';
import path from 'node:path';

// Spoken clips on disk, one audio file and one small JSON per clip, named by
// the sha256 of what made the clip. Nothing is read before a request asks for
// a clip and nothing is written until a clip was made. The JSON is written
// last, so a clip without its JSON is never served. A pinned clip (the
// greeting) is never evicted; the rest are bounded, oldest first.
export const CLIP_LIMITS = Object.freeze({
  clips: 200,
  bytes: 40 * 1024 * 1024,
});
const CLIP_ID = /^[0-9a-f]{64}$/;
const FACT_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/**
 * The clip's name: sha256 of text, engine, voice, model and settings.
 * @param {{text: string, engine: string, voice: string, model: string, settings?: object}} parts
 */
export function clipId({ text, engine, voice, model, settings = {} }) {
  const sorted = Object.fromEntries(
    Object.keys(settings)
      .sort()
      .map((key) => [key, settings[key]]),
  );
  return createHash('sha256')
    .update(JSON.stringify([text, engine, voice, model, sorted]))
    .digest('hex');
}

/**
 * @param {{
 *   dir: string|null,
 *   fs: {mkdir: Function, readFile: Function, writeFile: Function, rename: Function, readdir: Function, unlink: Function},
 *   now?: () => number,
 *   limits?: {clips: number, bytes: number},
 *   warn?: (...args: unknown[]) => void,
 * }} options
 */
export function createClipCache({
  dir,
  fs,
  now = Date.now,
  limits = CLIP_LIMITS,
  warn = () => {},
}) {
  const usable = typeof dir === 'string' && path.isAbsolute(dir) && Boolean(fs);
  const audioPath = (id) => path.join(dir, `${id}.mp3`);
  const metaPath = (id) => path.join(dir, `${id}.json`);
  const factPath = (name) => path.join(dir, `${name}.fact.json`);
  let writing = Promise.resolve();

  async function readMeta(id) {
    try {
      const meta = JSON.parse(await fs.readFile(metaPath(id), 'utf8'));
      return meta && meta.id === id ? meta : null;
    } catch {
      return null;
    }
  }

  async function writeAtomic(target, data) {
    const temporary = `${target}.${process.pid}.${now()}.tmp`;
    await fs.writeFile(temporary, data);
    await fs.rename(temporary, target);
  }

  async function prune() {
    let names;
    try {
      names = await fs.readdir(dir);
    } catch {
      return;
    }
    const metas = [];
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!CLIP_ID.test(id)) continue;
      const meta = await readMeta(id);
      if (meta) metas.push(meta);
    }
    const loose = metas
      .filter((meta) => !meta.pinned)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    let bytes = metas.reduce((sum, meta) => sum + (meta.bytes || 0), 0);
    let count = metas.length;
    while (loose.length && (count > limits.clips || bytes > limits.bytes)) {
      const oldest = loose.shift();
      await fs.unlink(metaPath(oldest.id)).catch(() => {});
      await fs.unlink(audioPath(oldest.id)).catch(() => {});
      count -= 1;
      bytes -= oldest.bytes || 0;
    }
  }

  return {
    usable,
    /**
     * A small fact an engine learned (the account's voice), or null. It
     * lives beside the clips as <name>.fact.json and is never pruned.
     */
    async readFact(name) {
      if (!usable || !FACT_NAME.test(name)) return null;
      try {
        const fact = JSON.parse(await fs.readFile(factPath(name), 'utf8'));
        return fact && typeof fact === 'object' && !Array.isArray(fact)
          ? fact
          : null;
      } catch {
        return null;
      }
    },
    /** Save a fact; written only after the clip that taught it was made. */
    writeFact(name, fact) {
      if (!usable || !FACT_NAME.test(name)) return Promise.resolve(false);
      const run = writing.then(async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
          await writeAtomic(factPath(name), JSON.stringify(fact));
          return true;
        } catch (error) {
          warn(
            `[jarvis] could not save the chosen voice: ${error?.code || 'error'}`,
          );
          return false;
        }
      });
      writing = run;
      return run;
    },
    /** Whether a whole clip is stored (reads only its JSON). */
    async has(id) {
      if (!usable || !CLIP_ID.test(id)) return false;
      return Boolean(await readMeta(id));
    },
    /** The stored clip, or null. Reads only; a hit writes nothing. */
    async get(id) {
      if (!usable || !CLIP_ID.test(id)) return null;
      const meta = await readMeta(id);
      if (!meta) return null;
      try {
        const audio = await fs.readFile(audioPath(id));
        if (!audio?.length) return null;
        return { ...meta, audio: Buffer.from(audio) };
      } catch {
        return null;
      }
    },
    /**
     * Store a clip made just now. Failures are logged and swallowed: a clip
     * that could not be saved is still played.
     */
    put(
      id,
      { text, engine, voice, model, mime, words, audio },
      { pinned = false } = {},
    ) {
      if (!usable || !CLIP_ID.test(id)) return Promise.resolve(false);
      const meta = {
        id,
        text,
        engine,
        voice,
        model,
        mime,
        words: words ?? null,
        bytes: audio.length,
        createdAt: now(),
        pinned: Boolean(pinned),
      };
      const run = writing.then(async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
          await writeAtomic(audioPath(id), audio);
          await writeAtomic(metaPath(id), JSON.stringify(meta));
          await prune();
          return true;
        } catch (error) {
          warn(
            `[jarvis] could not save a voice clip: ${error?.code || 'error'}`,
          );
          return false;
        }
      });
      writing = run;
      return run;
    },
  };
}
