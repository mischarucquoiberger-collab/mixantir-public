import path from 'node:path';

// The owner's money guard for the voice: characters sent to a vendor per local
// day (JARVIS_VOICE_DAILY_CHARS) and vendor-bound speak requests per minute.
// The same module counts listening seconds and questions to the model, each
// in a ledger folder of its own.
//
// ONE PART FILE PER BUDGET. Every budget (one per server process and ledger)
// keeps its own count of the day in parts/<day>.<name>.<process>.json inside
// the ledger folder, { day, chars, name }, and is the only one that ever
// writes that file. Every count and every give-back first reads all of
// today's part files and adds them up with its own count in memory (its own
// file is never trusted over its memory), then decides. So two servers on
// one folder (the app and the owner's own JARVIS page, which runs this same
// code in its own process) share one ceiling, and no server can erase
// another's part: a shared file read, changed and written again by two
// processes could (measured on 2026-12-01: 1,190 characters sent against a
// ceiling of 1,000, one server's 490 gone from the file). Without a lock two
// servers may each pass on what they read just before the other wrote, so the
// day can pass its ceiling by at most one request of each server, never more.
// A part file is written only when its count changed, whole or not at all (a
// temporary beside it, then a rename). Only today's parts are ever added up.
// A budget removes only part files of its own name (the name in the file's
// name), and only when their day is more than KEEP_DAYS (7) days before the
// counted day; another server's files are never removed, and its own of the
// last seven days stay, so a server never deletes what another still holds.
// Its own temporaries of an earlier day go at its first count of a new day.
//
// The old shared file budget.json stays readable, never written with counts:
// when it holds today's day it is counted as one more part (its named parts
// keep their names, the rest counts under "other"), so the count of the day
// on which this code lands is not lost.
//
// A READ THAT FAILS IS NOT A LEDGER THAT IS WRONG. Every read of a part file
// or of budget.json and every listing of the parts folder that fails with a
// code other than ENOENT (EMFILE, EBUSY, EIO, EAGAIN, EACCES and the rest) is
// tried again, three tries in all, about 5 ms and then about 25 ms apart. If
// it still fails, that one request is refused (nothing is sent, nothing is
// counted) and nothing is written: no closed mark, no file moved, the day not
// closed in memory. The next request reads afresh and, the trouble gone,
// counts everything again. One log line a minute at most says so. Measured
// on 2026-12-01: before this, one EMFILE on the other server's part closed
// that ledger for both servers until midnight, even after a restart.
//
// reserve() THEREFORE HAS THREE ANSWERS, so a caller can tell a passing blip
// from a day that is used up: the day (a string) when the units were
// counted; false when the day is closed or the units would pass the ceiling;
// null when the count could not be read just now OR this budget's own part
// could not be saved just now (its write or rename failed: ENOSPC, EMFILE,
// EACCES and the rest; nothing is counted, in memory or on disk, and nothing
// is closed). Both refusals are falsy, so a caller that only asks
// "counted or not" (listen.js) is right with either, and a caller that tells
// the person why (the chat's daily keeper, the voice) says "used up" only for
// false and "try again" for null.
//
// THE SAFE SIDE (SPEC 27.7.2). A missing file is a day at zero. A part file or
// budget.json whose CONTENT is wrong (not JSON, not a budget, a part whose day
// is not its name's) closes the day, as do more than MAX_PARTS (1024) part
// files for one day, but only when three reads in a row agree (a file that
// read as not JSON once and is whole on the next read closes nothing):
// nothing more is counted until the next local day, the bad file is kept
// beside under an "unreadable" name, a budget.json that says the day is
// closed is written where every process looks (so a restart or a second
// server finds it closed), and one log line names the file, never what is in
// it. The day closed is the counted day: the latest of the clock's day and
// every day the folder holds, so a part written by a server whose clock is
// ahead closes that later day.
//
// A budget may carry its server's name (`serverName`, such as "app" for
// Mixantir and "jarvis" for the owner's own page). The name is in its part
// file's name, so status() can say who spent what ({ by: { app, jarvis } }).
// A budget without a name writes "other" there, and counts under "other".
export const DEFAULT_DAILY_CHARS = 20_000;
export const SPEAK_PER_MINUTE = 20;
const MINUTE_MS = 60_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * More part files than this for one day close the day. The cap guards against
 * a runaway folder (something writing part files without end), not against
 * money: the ceiling of the day does that. Every server start that spends adds
 * one part file per ledger for the day, so restarts count towards it; 1024
 * leaves room for a day of many restarts of the app and the owner's page.
 */
export const MAX_PARTS = 1024;
/** A server's name: short, and never with the colon that ends it in a key. */
const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;
/** The name of the parts that carry none (old keys, a file's remainder). */
export const UNNAMED_PART = 'other';
/** The sub-folder of a ledger folder that holds the part files. */
export const PARTS_FOLDER = 'parts';
/** A part file: <day>.<name>.<process id>-<counter>-<start time>.json */
const PART_FILE =
  /^(\d{4}-\d{2}-\d{2})\.([A-Za-z0-9_-]{1,32})\.(\d+-\d+-\d+)\.json$/;
/**
 * A part file or a temporary of one, which its own server may remove later:
 * its day, its name and, for a temporary, the temporary's ending.
 */
const DAY_FILE =
  /^(\d{4}-\d{2}-\d{2})\.([A-Za-z0-9_-]{1,32})\.\d+-\d+-\d+\.json(\.\d+\.\d+\.tmp)?$/;
/**
 * A server's own part files are removed when their day is more than this
 * many days before the counted day. Not one day: another server whose clock
 * is behind, or a status read just after midnight, may still need yesterday's
 * name to make sense of the folder, and a week of small files costs nothing.
 */
export const KEEP_DAYS = 7;
/** Reads of one file (or listings of the folder) before it counts as failed. */
const READ_TRIES = 3;
/** The waits between those tries: a blip such as EMFILE passes in that time. */
const READ_WAITS_MS = [5, 25];
let budgets = 0;
let saves = 0;

/**
 * JARVIS_VOICE_DAILY_CHARS as a whole number. Unset or unreadable takes the
 * default; 0 is a real ceiling (cached clips only), never "unlimited".
 * @param {string|number|undefined|null} raw
 */
export function resolveDailyChars(raw) {
  const text = typeof raw === 'string' ? raw.trim() : raw;
  if (text === undefined || text === null || text === '')
    return DEFAULT_DAILY_CHARS;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_DAILY_CHARS;
  return Math.floor(value);
}

/** The local calendar day of a time, as YYYY-MM-DD. */
export function localDay(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The server name a key of the old file carries, or "other" without one. */
export function partName(key) {
  const colon = String(key).indexOf(':');
  const name = colon > 0 ? String(key).slice(0, colon) : '';
  return SERVER_NAME.test(name) ? name : UNNAMED_PART;
}

/**
 * A part file's name read back: { day, name, id }, or null for any other
 * file (a temporary, a file kept aside as unreadable, anything else).
 */
export function readPartName(file) {
  const match = PART_FILE.exec(String(file));
  return match ? { day: match[1], name: match[2], id: match[3] } : null;
}

/** A time as a file name may hold it: 2026-11-30T15-00-00-000Z. */
const fileTime = (ms) => new Date(ms).toISOString().replace(/[:.]/g, '-');

/** The calendar day `count` days before a YYYY-MM-DD day, as YYYY-MM-DD. */
export function daysBefore(day, count) {
  const [year, month, date] = String(day).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date - count))
    .toISOString()
    .slice(0, 10);
}

/**
 * Whether a vendor's HTTP status says for certain that nothing was billed, so
 * a unit counted for the request may be given back: any 4xx (the vendor
 * refused the request itself), 500 and 503 (the vendor failed or was not
 * taking work). Every other status stays counted: a gateway in front of the
 * vendor may answer 502, 504 or a 52x of its own AFTER the vendor did the
 * work and billed it, and a 2xx or 3xx is an answer. The voice, the listening
 * (through voice.js's unbilled()) and the chat ledger all use this one rule.
 * @param {unknown} status
 */
export function unbilledStatus(status) {
  if (!Number.isInteger(status)) return false;
  return (status >= 400 && status <= 499) || status === 500 || status === 503;
}

/** A real wait of `ms` milliseconds, the default between two tries of a read. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{
 *   dir: string|null,
 *   fs: {mkdir: Function, readFile: Function, writeFile: Function, rename: Function, readdir: Function, unlink?: Function, link?: Function},
 *   now?: () => number,
 *   dayOf?: (ms: number) => string,
 *   limit?: () => number,
 *   perMinute?: number,
 *   warn?: (...args: unknown[]) => void,
 *   serverName?: string,
 *   wait?: (ms: number) => Promise<unknown>,
 * }} options `serverName` names this server's part of the day (see above);
 *   without one the part is unnamed and counts under "other". `wait` is the
 *   pause between two tries of a read that failed (a real timer by default;
 *   tests pass one that does not wait).
 */
export function createVoiceBudget({
  dir,
  fs,
  now = Date.now,
  dayOf = localDay,
  limit = () => resolveDailyChars(process.env.JARVIS_VOICE_DAILY_CHARS),
  perMinute = SPEAK_PER_MINUTE,
  warn = () => {},
  serverName,
  wait = sleep,
}) {
  if (serverName !== undefined && !SERVER_NAME.test(String(serverName)))
    throw new TypeError(
      'serverName must be 1 to 32 letters, digits, "-" or "_"',
    );
  const usable = typeof dir === 'string' && path.isAbsolute(dir) && Boolean(fs);
  const file = usable ? path.join(dir, 'budget.json') : null;
  const parts = usable ? path.join(dir, PARTS_FOLDER) : null;
  budgets += 1;
  /** This budget's own part: the name it writes and the id that is its own. */
  const label = serverName ? String(serverName) : UNNAMED_PART;
  const id = `${process.pid}-${budgets}-${Math.max(0, Math.floor(now()))}`;
  const ownFile = (day) => path.join(parts, `${day}.${label}.${id}.json`);
  /**
   * The counted day, this budget's own part of it (`mine`), the other parts
   * as the folder last said (`others`, [name, characters] pairs) and whether
   * the day is closed (an unreadable file was found on it).
   */
  let state = null;
  /** The last day on which this budget removed its own old files. */
  let tidied = null;
  /** When this budget last said a read failed (one line a minute at most). */
  let warnedBusy = null;
  /** Every read, check and write of the count, one at a time. */
  let chain = Promise.resolve();
  const recent = [];

  const whole = (value) =>
    Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const codeOf = (error) => error?.code || 'error';
  const isBudget = (saved) =>
    saved &&
    typeof saved === 'object' &&
    !Array.isArray(saved) &&
    typeof saved.day === 'string' &&
    DAY.test(saved.day) &&
    typeof saved.chars === 'number' &&
    Number.isFinite(saved.chars) &&
    saved.chars >= 0;

  /**
   * One read tried up to READ_TRIES times. `readOnce` answers { ok } (what
   * was read), { missing } (ENOENT), { busy } (the file system refused the
   * read: a reason in fixed words) or { bad } (what was read is wrong). An ok
   * or missing answer is the answer at once. After the last try: { bad } when
   * every try read wrong content (the last one's reason and fields), else
   * { busy } (the last refusal's reason), because a file that could not be
   * read at least once has not been shown to be wrong.
   */
  async function attempt(readOnce) {
    let answer = null;
    let refused = null;
    for (let tried = 0; tried < READ_TRIES; tried++) {
      if (tried) await wait(READ_WAITS_MS[tried - 1]);
      answer = await readOnce();
      if ('ok' in answer || answer.missing) return answer;
      if (answer.busy) refused = answer;
    }
    return refused ? { busy: refused.busy } : answer;
  }

  /**
   * A file's text as JSON that is a budget (of `day`, when given): { saved },
   * null when the file is not there, { busy } when it could not be read three
   * times, or { bad } (a reason in fixed words) when three reads found it is
   * not JSON, is not a budget or holds another day.
   */
  async function readBudgetFile(target, day) {
    const answer = await attempt(async () => {
      let text;
      try {
        text = await fs.readFile(target, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') return { missing: true };
        return { busy: `not readable, ${codeOf(error)}` };
      }
      let saved;
      try {
        saved = JSON.parse(text);
      } catch {
        return { bad: 'not JSON' };
      }
      if (!isBudget(saved) || (day !== undefined && saved.day !== day))
        return { bad: 'not a budget' };
      return { ok: saved };
    });
    if (answer.missing) return null;
    if ('ok' in answer) return { saved: answer.ok };
    return answer;
  }

  /**
   * The old shared file, read only: null when it is not there, { bad } or
   * { busy } as above, or { day, others, closed } with its parts by name. It never
   * counts less than its own total: what its readable parts leave out of it
   * is one more part, under "other".
   */
  async function readOldFile() {
    const read = await readBudgetFile(file);
    if (!read?.saved) return read;
    const { saved } = read;
    const others = [];
    const entries =
      saved.by && typeof saved.by === 'object' && !Array.isArray(saved.by)
        ? Object.entries(saved.by)
        : null;
    let parted = 0;
    if (entries && entries.length <= MAX_PARTS)
      for (const [key, chars] of entries)
        if (whole(chars)) {
          others.push([partName(key), whole(chars)]);
          parted += whole(chars);
        }
    if (saved.chars > parted)
      others.push([UNNAMED_PART, Math.ceil(saved.chars - parted)]);
    // Anything but a missing or false mark keeps the day closed.
    const closed = saved.closed !== undefined && saved.closed !== false;
    return { day: saved.day, others, closed };
  }

  /**
   * What the folder says now: { day, others, closed }; { busy, file,
   * folder? } when a file (or the parts folder) could not be read, which
   * refuses one request and changes nothing; or { bad, file, folder?, day }
   * when a file (or the parts folder) closes the day.
   * The counted day is the latest of today, the day this budget counts and
   * every day a file holds, so a clock set back keeps counting against the
   * later day and only a later day starts at zero. A bad answer carries the
   * day it found too, because the day to close is that day: a part file of a
   * server whose clock is ahead holds a later day than this process's clock,
   * and closing the clock's day would leave that later day open.
   * The order of the answers: a file that cannot be read now wins over one
   * that is wrong. First budget.json that could not be read, then a parts
   * folder that could not be listed, answer busy; only after both were read
   * does a wrong budget.json, and then a wrong listing, close the day. A
   * wrong budget.json found while the folder cannot be listed must not close
   * the day: the day it would close is worked out without the parts' days,
   * so the mark could land on an earlier day than a part of a server whose
   * clock is ahead holds and leave that later day open. The request is
   * refused instead, and the next look, with the folder listed, closes the
   * right day. The parts are read last, one by one, as before.
   */
  async function look() {
    const old = await readOldFile();
    let base = dayOf(now());
    for (const seen of [state?.day, old?.day])
      if (seen && seen > base) base = seen;
    // The listing is tried again like a read, and too many parts for the
    // counted day close it only when three listings agree.
    const listing = await attempt(async () => {
      let names;
      try {
        names = await fs.readdir(parts);
      } catch (error) {
        if (error?.code !== 'ENOENT')
          return { busy: `not readable, ${codeOf(error)}` };
        names = [];
      }
      const found = [];
      for (const name of names) {
        const part = readPartName(name);
        if (part) found.push({ ...part, file: name });
      }
      let day = base;
      for (const part of found) if (part.day > day) day = part.day;
      const todays = found.filter((part) => part.day === day);
      if (todays.length > MAX_PARTS)
        return { bad: `more than ${MAX_PARTS} parts for one day`, day };
      return { ok: { day, todays } };
    });
    const day = listing.ok?.day ?? listing.day ?? base;
    if (old?.busy) return { busy: old.busy, file };
    if (listing.busy) return { busy: listing.busy, file: parts, folder: true };
    if (old?.bad) return { bad: old.bad, file, day };
    if (listing.bad)
      return { bad: listing.bad, file: parts, folder: true, day };
    const others = [];
    for (const part of listing.ok.todays) {
      // This budget's own part is in its memory, which the file follows.
      if (part.id === id && part.name === label) continue;
      const target = path.join(parts, part.file);
      // A part whose day is not its name's is not a budget.
      const read = await readBudgetFile(target, part.day);
      // Gone since the listing: removed as an old day's or kept aside.
      if (read === null) continue;
      if (read.bad) return { bad: read.bad, file: target, day };
      // The first part that cannot be read refuses this request; reading
      // the rest would only add their waits to it.
      if (read.busy) return { busy: read.busy, file: target };
      if (read.saved.chars > 0)
        others.push([part.name, Math.ceil(read.saved.chars)]);
    }
    let closed = false;
    if (old && old.day === day) {
      others.push(...old.others);
      closed = old.closed;
    }
    return { day, others, closed };
  }

  const total = (view = state) =>
    view.others.reduce((sum, [, chars]) => sum + chars, view.mine);

  /**
   * The count now: this budget's own part with every other part as the
   * folder holds it now (another server may have spent or given back since).
   * A new counted day starts this budget's part at zero. Null when a file
   * could not be read: the caller refuses, and nothing here has changed.
   */
  async function current() {
    if (!usable) {
      const day = dayOf(now());
      if (!state || day > state.day)
        state = { day, mine: 0, others: [], closed: false };
      return state;
    }
    const seen = await look();
    if (seen.busy) {
      sayBusy(seen);
      return null;
    }
    if (seen.bad) {
      await close(seen);
      return state;
    }
    if (!state || seen.day !== state.day)
      state = {
        day: seen.day,
        mine: 0,
        others: seen.others,
        closed: seen.closed,
      };
    else {
      state.others = seen.others;
      if (seen.closed) state.closed = true;
    }
    return state;
  }

  /**
   * Say, once a minute at most, that a file could not be read and the one
   * request was refused. The day stays open, so nothing else is said.
   */
  function sayBusy({ busy, file: busyFile, folder }) {
    const at = now();
    if (warnedBusy !== null && at >= warnedBusy && at - warnedBusy < MINUTE_MS)
      return;
    warnedBusy = at;
    const what = folder ? 'folder' : 'file';
    warn(
      `[jarvis] the voice budget ${what} ${busyFile} could not be read (${busy}): this request is refused; the day stays open`,
    );
  }

  /**
   * Close the counted day on a file (or a parts folder) that cannot be used:
   * put a closed day in budget.json, keep the bad file beside, say so once.
   * The day closed is the latest of the day look() counted (`day`), this
   * budget's own day and the clock's day, so the closed mark lands on the
   * day whose count the bad file held, even when that day is ahead of this
   * process's clock.
   */
  async function close({ bad, file: badFile, folder, day }) {
    let today = dayOf(now());
    for (const seen of [state?.day, day])
      if (seen && seen > today) today = seen;
    if (state?.closed && state.day >= today) return;
    if (!state || state.day < today)
      state = { day: today, mine: 0, others: [], closed: true };
    else {
      state.others = [];
      state.closed = true;
    }
    // The closed mark carries no count: the parts keep theirs.
    const marker = await writeTemporary(file, {
      day: state.day,
      chars: 0,
      closed: true,
    });
    let kept;
    if (marker.error) kept = `left in place (${marker.error})`;
    else if (badFile === file) kept = await replaceOldFile(marker.temporary);
    else {
      // The closed mark goes first, so the day is closed for everyone even
      // when the bad part cannot be moved; a part left in place closes it too.
      try {
        await fs.rename(marker.temporary, file);
      } catch (error) {
        await quietly(() => fs.unlink?.(marker.temporary));
        kept = `left in place (${codeOf(error)})`;
      }
      if (!kept && folder) kept = 'left as it is';
      else if (!kept) {
        const aside = path.join(
          parts,
          `unreadable-${fileTime(now())}.${path.basename(badFile)}`,
        );
        try {
          await fs.rename(badFile, aside);
          kept = `kept as ${path.basename(aside)}`;
        } catch (error) {
          kept = `left in place (${codeOf(error)})`;
        }
      }
    }
    const what = folder ? 'folder' : 'file';
    warn(
      `[jarvis] the voice budget ${what} ${badFile} could not be used (${bad}): nothing more is counted today; the ${what} is ${kept}`,
    );
  }

  /**
   * An unusable budget.json gets its second name beside (a link, or a move
   * where links are not possible), then the closed mark is renamed over it,
   * so there is never a moment without a closing file. What cannot be done
   * leaves the bad file in place, and it keeps the day closed by itself.
   */
  async function replaceOldFile(temporary) {
    const aside = path.join(dir, `budget.unreadable-${fileTime(now())}.json`);
    let linked = false;
    try {
      if (typeof fs.link === 'function') {
        try {
          await fs.link(file, aside);
          linked = true;
        } catch {
          await fs.rename(file, aside);
        }
      } else await fs.rename(file, aside);
      await fs.rename(temporary, file);
      return `kept as ${path.basename(aside)}`;
    } catch (error) {
      await quietly(() => fs.unlink?.(temporary));
      if (linked) await quietly(() => fs.unlink?.(aside));
      return `left in place (${codeOf(error)})`;
    }
  }

  const quietly = (step) =>
    Promise.resolve()
      .then(step)
      .catch(() => {});

  /**
   * `content` written whole to a temporary beside `target`: { temporary } or
   * { error } (its code; the temporary is gone).
   */
  async function writeTemporary(target, content) {
    saves += 1;
    const temporary = `${target}.${process.pid}.${saves}.tmp`;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(temporary, JSON.stringify(content));
      return { temporary };
    } catch (error) {
      await quietly(() => fs.unlink?.(temporary));
      return { error: codeOf(error) };
    }
  }

  /**
   * Save this budget's own part whole or not at all (a temporary that was
   * not renamed goes). Answers whether the file now holds it; true without
   * a folder.
   */
  async function persist() {
    if (!usable) return true;
    const target = ownFile(state.day);
    const marker = await writeTemporary(target, {
      day: state.day,
      chars: state.mine,
      name: label,
    });
    let code = marker.error;
    if (!code) {
      try {
        await fs.rename(marker.temporary, target);
        return true;
      } catch (error) {
        await quietly(() => fs.unlink?.(marker.temporary));
        code = codeOf(error);
      }
    }
    warn(`[jarvis] could not save the voice budget: ${code}`);
    return false;
  }

  /**
   * Remove this budget's own old files, once per counted day and best
   * effort: part files of its own name more than KEEP_DAYS days before
   * `day`, and temporaries of its own name of any earlier day. Files of
   * another name are never removed (that server tidies its own), and a file
   * that will not go is left: an earlier day's file is never counted anyway.
   */
  async function tidy(day) {
    if (!usable || tidied === day) return;
    tidied = day;
    const before = daysBefore(day, KEEP_DAYS);
    let names = [];
    try {
      names = await fs.readdir(parts);
    } catch {
      return;
    }
    for (const name of names) {
      const match = DAY_FILE.exec(name);
      if (!match || match[2] !== label) continue;
      const temporary = Boolean(match[3]);
      if (temporary ? match[1] < day : match[1] < before)
        await quietly(() => fs.unlink?.(path.join(parts, name)));
    }
  }

  const serial = (step) => {
    const run = chain.then(step);
    chain = run.catch(() => {});
    return run;
  };

  return {
    /** Take one vendor-bound request from the minute window, or refuse. */
    takeRequest() {
      const at = now();
      while (recent.length && at - recent[0] >= MINUTE_MS) recent.shift();
      if (recent.length >= perMinute) return false;
      recent.push(at);
      return true;
    },
    /**
     * Give back the slot takeRequest() took for a request that sent nothing
     * after all (refused by the day's ceiling). With several in flight the
     * newest slot goes, which leaves the count in the window right.
     */
    releaseRequest() {
      recent.pop();
    },
    /** Whether the counted day is closed (an unreadable file was found). */
    closed: () => Boolean(state?.closed),
    /**
     * Count `chars` characters about to be sent to a vendor, when they fit in
     * today's ceiling, and save this budget's part. Within one budget read,
     * check, count and save happen in one step, so two of its requests at
     * once cannot both pass on the last characters.
     * Three answers (see the head comment): the day they were counted on;
     * false (nothing counted) when the day is closed or over the ceiling;
     * null (nothing counted) when the count could not be read just now, or
     * this budget's own part could not be saved just now, which a caller
     * tells the person as a moment's trouble, never as the day's end.
     * @returns {Promise<string|false|null>}
     */
    reserve(chars) {
      return serial(async () => {
        const today = await current();
        // A file that could not be read refuses this one request only, and
        // says so with null: the next request may well pass.
        if (!today) return null;
        if (today.closed || total() + chars > limit()) return false;
        today.mine += chars;
        // Fail closed: what the file does not hold is not counted, and the
        // request is refused, so a restart can never reopen spent room. A
        // save that fails (a full disk, EMFILE, EACCES) is a blip, not the
        // day's end: null, as for a read that fails, and nothing is closed.
        if (!(await persist())) {
          today.mine -= chars;
          return null;
        }
        await tidy(today.day);
        return today.day;
      });
    },
    /**
     * Give back characters counted by reserve() that no vendor billed (it
     * answered with a refusal), from this budget's own part. Characters of
     * a day that is over stay, and so do characters given back while a file
     * cannot be read (the safe side: the next count reads the folder again).
     * @param {number} chars
     * @param {string} day - What reserve() answered.
     * @returns {Promise<boolean>} Whether anything was given back.
     */
    refund(chars, day) {
      return serial(async () => {
        const today = await current();
        if (!today) return false;
        const back = Math.min(whole(chars), today.mine);
        if (day !== today.day || back === 0) return false;
        today.mine -= back;
        await persist();
        return true;
      });
    },
    /**
     * The day as it stands: { day, chars, limit, by, closed?, stale? }. `by`
     * adds the parts up per server name (this server's own name always
     * listed), so its numbers sum to `chars`. `stale` (true, only when set)
     * says a file could not be read just now: the numbers are the last ones
     * this budget read, nothing was written and the day stays open. A
     * process that has read nothing yet (just started, and the first read
     * failed) reports today at zero (its own count, which is none) with
     * stale: true, so a zero beside stale is "not known", never "nothing
     * spent". /api/jarvis/status passes this through as its `budget`.
     */
    status() {
      return serial(async () => {
        const today = await current();
        const held = today ??
          state ?? { day: dayOf(now()), mine: 0, others: [], closed: false };
        const by = Object.create(null);
        if (serverName) by[serverName] = held.mine;
        else if (held.mine) by[UNNAMED_PART] = held.mine;
        for (const [name, chars] of held.others)
          by[name] = (by[name] || 0) + chars;
        return {
          day: held.day,
          chars: total(held),
          limit: limit(),
          by: { ...by },
          ...(held.closed ? { closed: true } : {}),
          ...(today ? {} : { stale: true }),
        };
      });
    },
    /** Resolves when every count and save that was started has finished. */
    settled: () => chain,
  };
}
