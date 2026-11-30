/**
 * Per-pack saved camera lists: the last good rows of each pack and the
 * record of its last failure, in memory and (with a directory) in one
 * `list-<pack>.json` file per pack.
 *
 * A saved list lets a restart serve cameras at once, keeps a pack on screen
 * when a refresh fails, and spares keyed providers a refetch while the list
 * is fresh. Entries are keyed by a settings fingerprint (packStatus.js), so a
 * changed setting, a removed key or a newer list schema never brings an old
 * list back; a list in another format of its pack's rows (CCTV_LIST_FORMATS)
 * is not served either, so a pack whose loader changed its rows loads fresh
 * as on a first start. Rows are trusted like `CCTV_SOURCES_FILE` rows, with two guards
 * on load: URLs must be empty or http(s), and with `frameOrigins` every
 * non-empty URL must sit under one of the pack's pinned image origins (also
 * applied once to a saved list that an earlier, unpinned call brought into
 * memory). A list whose JSON contains a credential, in its raw, URL-encoded or
 * JSON-escaped spelling, is never written.
 *
 * Writes are asynchronous (temp file plus rename) and serialized per pack;
 * a failed write warns once per instance and is otherwise ignored. Nothing
 * touches the disk when `dir` is null, and nothing happens at construction.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pinnedCameraUrl } from './normalize.js';

const PACK_NAME = /^[a-z0-9-]{1,40}$/;
const META = Object.freeze([
  'available',
  'region',
  'reservedCount',
  'via',
  'warning',
  'refreshMs',
]);
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * The format of each pack's rows, written into its saved list. Raise a
 * pack's number with any change of its loader that alters its rows: a list
 * written by the older loader is then not served (the pack loads fresh, as
 * on a first start), and every other pack keeps its list. A pack not named
 * here, and a list written before the stamp, are format 1.
 * - caltrans 2: a camera with a listed stream is feedType 'hls', its still kept.
 */
export const CCTV_LIST_FORMATS = Object.freeze({ caltrans: 2 });
const MIN_SECRET_LENGTH = 8;

function checkPack(pack) {
  if (typeof pack !== 'string' || !PACK_NAME.test(pack))
    throw new RangeError(`Invalid camera pack name: ${pack}`);
}

/** Copy `rows` and attach the loader metadata as non-enumerable properties. */
function withMeta(rows, meta) {
  const copy = Array.from(rows);
  for (const name of META) {
    const value = meta?.[name];
    if (value === undefined || value === null) continue;
    Object.defineProperty(copy, name, {
      value,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return copy;
}

function metaOf(rows) {
  const meta = {};
  for (const name of META) {
    const value = rows?.[name];
    meta[name] = value === undefined ? null : value;
  }
  return meta;
}

const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

/** An http(s) URL, or the empty string. */
function safeUrl(value) {
  if (value === '') return true;
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Keep a saved row only when it is safe to register again. */
function keepRow(row, frameOrigins) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (typeof row.id !== 'string' || row.id === '') return false;
  for (const field of ['url', 'snapshotUrl']) {
    if (!Object.hasOwn(row, field) || row[field] === undefined) continue;
    const value = row[field];
    if (!safeUrl(value)) return false;
    if (
      value !== '' &&
      Array.isArray(frameOrigins) &&
      !frameOrigins.some((origin) => pinnedCameraUrl(value, origin) !== null)
    )
      return false;
  }
  return true;
}

/**
 * @param {object} [options]
 * @param {string|null} [options.dir=null] - Absolute directory, or null for memory only.
 * @param {() => number} [options.now]
 * @param {(...args:unknown[]) => void} [options.warn]
 * @param {() => string[]} [options.secrets] - Strings that must never be written.
 * @param {number} [options.maxFileBytes]
 * @param {Record<string, number>} [options.formats=CCTV_LIST_FORMATS] - Test seam.
 */
export function createPackListCache({
  dir = null,
  now = () => Date.now(),
  warn = (...args) => console.warn(...args),
  secrets = () => [],
  maxFileBytes = 16 * 1024 * 1024,
  formats = CCTV_LIST_FORMATS,
} = {}) {
  /** The format of `pack`'s rows (1 when not named). */
  const formatOf = (pack) =>
    Number.isInteger(formats?.[pack]) ? formats[pack] : 1;
  /** pack -> Entry known to this instance. */
  const entries = new Map();
  /** pack -> parsed file body (or null), read at most once per pack until `forget`. */
  const diskBodies = new Map();
  /** pack -> promise of the last write, so writes land in call order. */
  const writes = new Map();
  /** Packs whose credential warning was printed. */
  const credentialWarned = new Set();
  /** Saved row lists already filtered against a pack's frame origins. */
  const pinnedSources = new WeakSet();
  let writeWarned = false;

  function warnNotWritable() {
    if (writeWarned) return;
    writeWarned = true;
    warn('[CCTV] camera list cache is not writable');
  }

  /**
   * A saved (`disk`) entry with its rows re-pinned to `frameOrigins`, once:
   * an entry read without origins (for example by saveFailure) is filtered
   * the first time a load names them. Live entries are returned unchanged.
   */
  function pinEntry(entry, frameOrigins) {
    if (
      !entry ||
      entry.origin !== 'disk' ||
      !Array.isArray(frameOrigins) ||
      entry.sources === null ||
      pinnedSources.has(entry.sources)
    )
      return entry;
    const sources = withMeta(
      entry.sources.filter((row) => keepRow(row, frameOrigins)),
      entry.sources,
    );
    pinnedSources.add(sources);
    const pinned = { ...entry, sources };
    entries.set(entry.pack, pinned);
    return pinned;
  }

  const fileOf = (pack) => path.join(dir, `list-${pack}.json`);

  async function readBody(pack) {
    if (diskBodies.has(pack)) return diskBodies.get(pack);
    let body = null;
    try {
      const file = fileOf(pack);
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size <= maxFileBytes) {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
          body = parsed;
      }
    } catch {
      body = null;
    }
    // A write may have replaced the entry while the file was being read.
    if (!diskBodies.has(pack)) diskBodies.set(pack, body);
    return diskBodies.get(pack);
  }

  /** The Entry a file body describes for `fingerprint`, or null when it must be ignored. */
  function entryFromBody(pack, fingerprint, body, frameOrigins) {
    if (!body || body.v !== 1) return null;
    if (body.pack !== undefined && body.pack !== pack) return null;
    if (body.fingerprint !== fingerprint) return null;
    const format = body.format === undefined ? 1 : body.format;
    if (format !== formatOf(pack)) return null;
    const sources = body.sources;
    if (sources !== null && !Array.isArray(sources)) return null;
    const fetchedAt = body.fetchedAt ?? null;
    if (fetchedAt !== null && !Number.isFinite(fetchedAt)) return null;
    if (fetchedAt !== null && fetchedAt > now() + FUTURE_TOLERANCE_MS)
      return null;
    const slowFails = Number.isInteger(body.slowFails)
      ? Math.max(0, body.slowFails)
      : 0;
    return {
      pack,
      fingerprint,
      origin: 'disk',
      fetchedAt,
      failedAt: finiteOrNull(body.failedAt),
      failReason: typeof body.failReason === 'string' ? body.failReason : null,
      slowFails,
      sources:
        sources === null
          ? null
          : withMeta(
              sources.filter((row) => keepRow(row, frameOrigins)),
              body,
            ),
    };
  }

  async function load(pack, fingerprint, { frameOrigins } = {}) {
    checkPack(pack);
    const known = entries.get(pack);
    if (known)
      return known.fingerprint === fingerprint
        ? pinEntry(known, frameOrigins)
        : null;
    if (dir === null) return null;
    const body = await readBody(pack);
    // A save may have happened while the file was being read: it wins.
    const current = entries.get(pack);
    if (current)
      return current.fingerprint === fingerprint
        ? pinEntry(current, frameOrigins)
        : null;
    const entry = entryFromBody(pack, fingerprint, body, frameOrigins);
    if (entry) {
      if (Array.isArray(frameOrigins) && entry.sources !== null)
        pinnedSources.add(entry.sources);
      entries.set(pack, entry);
    }
    return entry;
  }

  function containsSecret(json) {
    let list;
    try {
      list = secrets();
    } catch {
      list = [];
    }
    return (Array.isArray(list) ? list : []).some((raw) => {
      if (typeof raw !== 'string') return false;
      const secret = raw.trim();
      if (secret.length < MIN_SECRET_LENGTH) return false;
      const encoded = encodeURIComponent(secret);
      return [
        secret,
        encoded,
        encoded.replace(/%20/g, '+'),
        JSON.stringify(secret).slice(1, -1),
      ].some((spelling) => json.includes(spelling));
    });
  }

  async function writeFile(pack, json) {
    const file = fileOf(pack);
    const temp = `${file}.${process.pid}.${process.hrtime.bigint()}.tmp`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(temp, json);
      await fs.rename(temp, file);
    } catch {
      await fs.rm(temp, { force: true }).catch(() => {});
      warnNotWritable();
    }
  }

  /** Remember `entry` and, with a directory, write it (never with a credential). */
  async function store(entry) {
    entries.set(entry.pack, entry);
    if (dir === null) return entry;
    let json;
    try {
      json = JSON.stringify({
        v: 1,
        format: formatOf(entry.pack),
        pack: entry.pack,
        fingerprint: entry.fingerprint,
        fetchedAt: entry.fetchedAt,
        failedAt: entry.failedAt,
        failReason: entry.failReason,
        slowFails: entry.slowFails,
        ...metaOf(entry.sources),
        sources: entry.sources === null ? null : Array.from(entry.sources),
      });
    } catch {
      // Rows that cannot become JSON (a cycle, a BigInt) stay in memory only.
      warnNotWritable();
      return entry;
    }
    if (containsSecret(json)) {
      if (!credentialWarned.has(entry.pack)) {
        credentialWarned.add(entry.pack);
        warn(
          `[CCTV] camera list for ${entry.pack} not saved: it contains a credential`,
        );
      }
      return entry;
    }
    // The file now holds what memory holds; a later load needs no read.
    diskBodies.set(entry.pack, null);
    const previous = writes.get(entry.pack) ?? Promise.resolve();
    const next = previous.then(() => writeFile(entry.pack, json));
    writes.set(entry.pack, next);
    await next;
    if (writes.get(entry.pack) === next) writes.delete(entry.pack);
    return entry;
  }

  async function saveSuccess(pack, fingerprint, items) {
    checkPack(pack);
    const rows = Array.isArray(items) ? items : [];
    return store({
      pack,
      fingerprint,
      origin: 'live',
      fetchedAt: now(),
      failedAt: null,
      failReason: null,
      slowFails: 0,
      sources: withMeta(rows, rows),
    });
  }

  async function saveFailure(
    pack,
    fingerprint,
    reason,
    { slow = false, frameOrigins } = {},
  ) {
    checkPack(pack);
    const previous = await load(pack, fingerprint, { frameOrigins });
    return store({
      pack,
      fingerprint,
      origin: previous?.origin ?? 'live',
      fetchedAt: previous?.fetchedAt ?? null,
      failedAt: now(),
      failReason: reason == null ? null : String(reason),
      slowFails: slow ? (previous?.slowFails ?? 0) + 1 : 0,
      sources: previous?.sources ?? null,
    });
  }

  /** Drop what memory holds for `pack` (the file stays; the next load reads it again). */
  function forget(pack) {
    entries.delete(pack);
    diskBodies.delete(pack);
  }

  /** Resolves once every write queued so far (and any queued meanwhile) has ended; never rejects. */
  async function settled() {
    const seen = new Set();
    for (;;) {
      const pending = [...writes.values()].filter((next) => !seen.has(next));
      if (!pending.length) return;
      for (const next of pending) seen.add(next);
      await Promise.allSettled(pending);
    }
  }

  return { load, saveSuccess, saveFailure, forget, settled };
}
