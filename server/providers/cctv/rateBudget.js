/**
 * Request budgets for keyed camera providers.
 *
 * A budget is a sliding window of call timestamps; a floor is a per-key
 * "next call allowed at" time. With a directory the state lives in one small
 * JSON file per budget or floor scope, changed only inside a SQLite
 * `BEGIN IMMEDIATE` transaction on `<dir>/rate-state.lock.sqlite`, so every
 * process sharing the directory (a browser dev server and the desktop app,
 * or an in-process restart) counts the same calls. The operating system
 * releases that lock when its owner exits, so there is never a stale lock to
 * break. Everything between taking and releasing the lock is synchronous: no
 * await, sleep or provider call ever runs while it is held.
 *
 * A lock that stays busy refuses the call (never admits it). Memory always
 * keeps what this process has seen and is merged with the file on every
 * read, so a missing, unreadable or unwritable file never lowers a count.
 * Memory replaces the disk only when the directory or the SQLite module
 * cannot be used at all, with one warning.
 *
 * Nothing happens at construction: no directory is created and no file is
 * read until the first `acquire`, `touch` or `extend`.
 */
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[a-z0-9-]{1,40}$/;
const MEMORY = Symbol.for('gods-eye-view.cctv.rate-state');
const LOCK_FILE = 'rate-state.lock.sqlite';
const MAX_FLOOR_KEYS = 4096;
const MAX_KEY_LENGTH = 120;
const LOCK_REFUSAL_RETRY_MS = 1000;
const UNUSABLE_WARNING =
  '[CCTV] rate budget state is not persistent (cache directory unavailable)';

/**
 * node:sqlite, loaded on first persistent use. Node 24 still flags it
 * experimental and prints that once per process; only that one warning is
 * dropped, and only while the module loads (a copy of the Nominatim gate's
 * loader, which belongs to another provider group).
 */
let sqlite = null;
function sqliteModule() {
  if (sqlite) return sqlite;
  const emitWarning = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    if (type === 'ExperimentalWarning' && /SQLite/.test(String(warning)))
      return;
    return emitWarning.call(this, warning, ...rest);
  };
  try {
    sqlite = process.getBuiltinModule?.('node:sqlite') ?? null;
  } finally {
    process.emitWarning = emitWarning;
  }
  if (!sqlite?.DatabaseSync) {
    sqlite = null;
    throw new Error('node:sqlite is not available');
  }
  return sqlite;
}

/** Another process holds the transaction lock. */
function isBusy(error) {
  return (
    error?.errcode === 5 ||
    error?.errcode === 6 ||
    /database is locked|database is busy/i.test(String(error?.message ?? ''))
  );
}

function newMemory() {
  return { stamps: new Map(), floors: new Map(), warned: false };
}

/** The process-wide memory record of one directory. */
function sharedMemory(dir) {
  if (!(globalThis[MEMORY] instanceof Map)) globalThis[MEMORY] = new Map();
  const all = globalThis[MEMORY];
  const key = path.resolve(dir);
  if (!all.has(key)) all.set(key, newMemory());
  return all.get(key);
}

/** Test seam: forget the process-wide memory of every directory. */
export function _resetRateBudgetMemoryForTest() {
  if (globalThis[MEMORY] instanceof Map) globalThis[MEMORY].clear();
}

/** For each distinct timestamp, as many copies as the larger of its two counts; ascending. */
function mergeStamps(a, b) {
  const count = (list) => {
    const counts = new Map();
    for (const stamp of list) counts.set(stamp, (counts.get(stamp) || 0) + 1);
    return counts;
  };
  const left = count(a);
  const right = count(b);
  const merged = [];
  for (const value of new Set([...left.keys(), ...right.keys()])) {
    const copies = Math.max(left.get(value) || 0, right.get(value) || 0);
    for (let i = 0; i < copies; i += 1) merged.push(value);
  }
  return merged.sort((x, y) => x - y);
}

/** For each key the later time. */
function mergeFloors(a, b) {
  const merged = Object.create(null);
  for (const source of [a, b]) {
    for (const [key, value] of Object.entries(source)) {
      if (!Number.isFinite(value)) continue;
      merged[key] = Math.max(merged[key] ?? -Infinity, value);
    }
  }
  return merged;
}

/** A state file's object, or null when missing, unreadable, not JSON or not `v: 1`. */
function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.v === 1
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function fileStamps(state) {
  return Array.isArray(state?.stamps)
    ? state.stamps.filter((stamp) => Number.isFinite(stamp))
    : [];
}

function fileFloors(state) {
  const next = state?.next;
  return next && typeof next === 'object' && !Array.isArray(next) ? next : {};
}

/** Replace a state file atomically: temp file, then rename. Throws on failure. */
function writeState(file, value) {
  const temp = `${file}.${process.pid}.${process.hrtime.bigint()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      // Already renamed into place.
    }
  }
}

const unrefTimer = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

/**
 * @param {object} [options]
 * @param {Record<string,{limit:number,windowMs:number}>} [options.budgets={}]
 * @param {string|null} [options.dir=null]  absolute directory for state files; null keeps state in this instance's memory
 * @param {() => number} [options.now]      default () => Date.now()
 * @param {(ms:number) => Promise<void>} [options.sleep]  used only while waiting for a free slot; default an unref'd timer
 * @param {(...args:unknown[]) => void} [options.warn]    default console.warn
 * @param {number} [options.lockWaitMs=500]   how long to keep trying for the lock
 * @param {number} [options.lockRetryMs=25]   pause between tries (always a real unref'd timer, never options.sleep)
 */
export function createRateBudgets({
  budgets = {},
  dir = null,
  now = () => Date.now(),
  sleep = unrefTimer,
  warn = (...args) => console.warn(...args),
  lockWaitMs = 500,
  lockRetryMs = 25,
} = {}) {
  const memory = dir === null ? newMemory() : sharedMemory(dir);
  const retryMs = Math.max(1, Math.floor(Number(lockRetryMs) || 25));
  const tries = Math.max(
    0,
    Math.ceil(Math.max(0, Number(lockWaitMs) || 0) / retryMs),
  );

  function unusable() {
    if (memory.warned) return;
    memory.warned = true;
    warn(UNUSABLE_WARNING);
  }

  /**
   * Run one synchronous `work(onDisk)` under the cross-process lock.
   * `onDisk` is false when the state must stay in memory. Resolves to the
   * work's result, or to a lock refusal when another process keeps the lock.
   */
  async function locked(work) {
    if (dir === null) return work(false);
    let database;
    try {
      fs.mkdirSync(dir, { recursive: true });
      database = new (sqliteModule().DatabaseSync)(path.join(dir, LOCK_FILE), {
        timeout: 0,
      });
    } catch {
      unusable();
      return work(false);
    }
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          database.exec('BEGIN IMMEDIATE');
          break;
        } catch (error) {
          if (!isBusy(error)) {
            unusable();
            return work(false);
          }
          if (attempt >= tries)
            return {
              ok: false,
              reason: 'lock',
              retryAfterMs: LOCK_REFUSAL_RETRY_MS,
            };
          await unrefTimer(retryMs);
        }
      }
      try {
        return work(true);
      } finally {
        try {
          database.exec('COMMIT');
        } catch {
          // Closing the connection below still releases this owner's lock.
        }
      }
    } finally {
      try {
        database.close();
      } catch {
        // Best effort; closing never removes another owner's lock.
      }
    }
  }

  function persist(file, value) {
    try {
      writeState(file, value);
    } catch {
      unusable();
    }
  }

  async function acquire(name, { maxWaitMs = 0 } = {}) {
    const budget = Object.hasOwn(budgets, name) ? budgets[name] : null;
    // A malformed definition (limit below 1, no finite window) is refused
    // like an unknown name: it would otherwise admit everything or spin.
    if (
      !budget ||
      typeof name !== 'string' ||
      !NAME.test(name) ||
      !Number.isInteger(budget.limit) ||
      budget.limit < 1 ||
      !Number.isFinite(budget.windowMs) ||
      budget.windowMs <= 0
    )
      throw new RangeError(`Unknown rate budget: ${name}`);
    const file = dir === null ? null : path.join(dir, `budget-${name}.json`);
    const maxWait = Math.max(0, Number(maxWaitMs) || 0);
    let waitedMs = 0;
    for (;;) {
      const result = await locked((onDisk) => {
        const t = now();
        const stamps = mergeStamps(
          onDisk ? fileStamps(readState(file)) : [],
          memory.stamps.get(name) || [],
        ).filter((stamp) => t - stamp >= 0 && t - stamp < budget.windowMs);
        if (stamps.length >= budget.limit) {
          memory.stamps.set(name, stamps);
          return {
            ok: false,
            reason: 'budget',
            retryAfterMs: Math.max(1, stamps[0] + budget.windowMs - t),
          };
        }
        stamps.push(t);
        memory.stamps.set(name, stamps);
        if (onDisk)
          persist(file, { v: 1, name, windowMs: budget.windowMs, stamps });
        return { ok: true };
      });
      if (result.ok) return { ok: true, waitedMs };
      if (
        result.reason !== 'budget' ||
        !Number.isFinite(result.retryAfterMs) ||
        waitedMs + result.retryAfterMs > maxWait
      )
        return result;
      await sleep(result.retryAfterMs);
      waitedMs += result.retryAfterMs;
    }
  }

  async function touch(scope, key, minIntervalMs) {
    if (typeof scope !== 'string' || !NAME.test(scope))
      throw new RangeError(`Invalid rate floor scope: ${scope}`);
    const id = String(key).slice(0, MAX_KEY_LENGTH);
    const interval = Math.max(0, Number(minIntervalMs) || 0);
    const file = dir === null ? null : path.join(dir, `floor-${scope}.json`);
    return locked((onDisk) => {
      const t = now();
      const next = mergeFloors(
        onDisk ? fileFloors(readState(file)) : {},
        memory.floors.get(scope) || {},
      );
      let at = Object.hasOwn(next, id) ? next[id] : 0;
      // A real floor is never further away than its own interval: further
      // means the clock was set back or the file holds a time far ahead.
      // Such a floor ends one interval from now, and that is kept.
      const clamped = at > t + interval;
      if (clamped) {
        at = t + interval;
        next[id] = at;
      }
      if (t < at) {
        memory.floors.set(scope, next);
        if (clamped && onDisk) persist(file, { v: 1, scope, next });
        return { ok: false, reason: 'floor', retryAfterMs: at - t };
      }
      next[id] = t + interval;
      for (const [entry, value] of Object.entries(next))
        if (!(value > t)) delete next[entry];
      const keys = Object.keys(next);
      if (keys.length > MAX_FLOOR_KEYS) {
        const oldest = keys
          .sort((a, b) => next[a] - next[b])
          .slice(0, keys.length - MAX_FLOOR_KEYS);
        for (const entry of oldest) delete next[entry];
      }
      memory.floors.set(scope, next);
      if (onDisk) persist(file, { v: 1, scope, next });
      return { ok: true };
    });
  }

  /**
   * Move the floor of `key` to `untilMs` when that is later; never earlier.
   * Same lock, file, memory fallback, pruning and size cap as `touch`. No
   * floor is kept further ahead than `maxAheadMs` from now: like `touch`, a
   * floor beyond that (a clock set back, a file holding a time far ahead)
   * ends `maxAheadMs` from now. Resolves to `{ ok: true, at }`, `at` being
   * the floor now in force (0 for none), or to the lock refusal `touch`
   * gives, which changes nothing. A `maxAheadMs` that is not a finite number
   * above 0 is refused like a bad scope: the cap would cut the floor to now.
   * The Ottawa picture route calls it when a request has settled: its floor
   * was stamped before the request left, and a slow request may reach the
   * provider late (cctv.js fetchThrottledFrame).
   */
  async function extend(scope, key, untilMs, maxAheadMs) {
    if (typeof scope !== 'string' || !NAME.test(scope))
      throw new RangeError(`Invalid rate floor scope: ${scope}`);
    const maxAhead = Number(maxAheadMs);
    if (!Number.isFinite(maxAhead) || maxAhead <= 0)
      throw new RangeError(`Invalid rate floor limit: ${maxAheadMs}`);
    const id = String(key).slice(0, MAX_KEY_LENGTH);
    const until = Number(untilMs);
    const file = dir === null ? null : path.join(dir, `floor-${scope}.json`);
    return locked((onDisk) => {
      const t = now();
      const next = mergeFloors(
        onDisk ? fileFloors(readState(file)) : {},
        memory.floors.get(scope) || {},
      );
      let at = Object.hasOwn(next, id) ? next[id] : 0;
      if (Number.isFinite(until) && until > at) at = until;
      if (at > t + maxAhead) at = t + maxAhead;
      next[id] = at;
      for (const [entry, value] of Object.entries(next))
        if (!(value > t)) delete next[entry];
      const keys = Object.keys(next);
      if (keys.length > MAX_FLOOR_KEYS) {
        const oldest = keys
          .sort((a, b) => next[a] - next[b])
          .slice(0, keys.length - MAX_FLOOR_KEYS);
        for (const entry of oldest) delete next[entry];
      }
      memory.floors.set(scope, next);
      if (onDisk) persist(file, { v: 1, scope, next });
      return { ok: true, at: Object.hasOwn(next, id) ? next[id] : 0 };
    });
  }

  /** Read-only usage report: no lock, no directory creation, no write. */
  async function snapshot() {
    const t = now();
    return Object.entries(budgets).map(([name, budget]) => {
      const disk =
        dir === null
          ? []
          : fileStamps(readState(path.join(dir, `budget-${name}.json`)));
      const used = mergeStamps(disk, memory.stamps.get(name) || []).filter(
        (stamp) => t - stamp >= 0 && t - stamp < budget.windowMs,
      ).length;
      return { name, limit: budget.limit, windowMs: budget.windowMs, used };
    });
  }

  return { acquire, touch, extend, snapshot, persistent: dir !== null };
}
