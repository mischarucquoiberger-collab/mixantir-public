import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEEP_DAYS,
  createVoiceBudget,
  daysBefore,
  partName,
  readPartName,
  unbilledStatus,
} from './budget.js';
import { createJarvisService } from '../jarvis.js';
import {
  OPENAI_KEY,
  ROOT,
  fakeFetch,
  memoryFs,
  savedLedger,
} from './voice.fixture.mjs';

// One purse per key: the app and the owner's own JARVIS server count in one
// folder of ledgers, each under its own name. These tests use a real folder
// on disk (a fresh one under the system's temporary folder), because what is
// tested is how two budgets share one folder: each writes only its own part
// file and reads every other part again before every count and give-back;
// there is no lock.

const CEILING = 1000;
const REQUEST = 70;

async function folder(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mixantir-purse-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

const pair = (dir) =>
  ['app', 'jarvis'].map((serverName) =>
    createVoiceBudget({
      dir,
      fs: fsp,
      serverName,
      limit: () => CEILING,
    }),
  );

/** The folder as saved: { day, chars, named (per server), parts }. */
async function saved(dir) {
  const { by, ...rest } = await savedLedger(fsp, dir);
  return { ...rest, named: by };
}

/**
 * One file system per budget, each standing for a process of its own, that
 * holds every budget's first save until every budget has read the folder
 * once (so each decides on a folder in which the other has spent nothing),
 * and lets every later read and rename wait a random few turns of the event
 * loop, so the budgets' steps interleave. `events` records the order.
 */
function racingFileSystems(names) {
  const events = [];
  let release;
  const allRead = new Promise((resolve) => {
    release = resolve;
  });
  const read = new Set();
  const jitter = () =>
    new Promise((resolve) => {
      let turns = Math.floor(Math.random() * 4);
      const turn = () => (turns-- > 0 ? setImmediate(turn) : resolve());
      turn();
    });
  const systems = names.map((name) => ({
    ...fsp,
    async readdir(...args) {
      await jitter();
      try {
        return await fsp.readdir(...args);
      } finally {
        // A folder not made yet is read too: it says nobody has spent.
        events.push(['read', name]);
        read.add(name);
        if (read.size === names.length) release();
      }
    },
    async readFile(...args) {
      await jitter();
      return fsp.readFile(...args);
    },
    async rename(from, to) {
      await allRead;
      await jitter();
      await fsp.rename(from, to);
      events.push(['write', name]);
    },
  }));
  return { systems, events };
}

test('part names: a named key gives its name, an old key or the remainder counts as "other"', () => {
  assert.equal(partName('app:123-1-1764500000000'), 'app');
  assert.equal(partName('jarvis:9-2-1'), 'jarvis');
  assert.equal(partName('123-1-1764500000000'), 'other');
  assert.equal(partName('before'), 'other');
  assert.equal(partName(':1-1-1'), 'other');
  assert.equal(partName('a b:1'), 'other');
  assert.throws(
    () => createVoiceBudget({ dir: null, fs: null, serverName: 'a:b' }),
    TypeError,
  );
});

test('two servers spending in turns: one ceiling, by adds up to chars', async (t) => {
  const dir = await folder(t);
  const [app, jarvis] = pair(dir);
  let sent = 0;
  for (let i = 0; i < 20; i++)
    for (const budget of [app, jarvis])
      if (await budget.reserve(REQUEST)) sent += REQUEST;
  // In turns each reads the other's last count, so the sum stays under.
  assert.ok(sent <= CEILING, `sent ${sent}`);
  assert.ok(sent > CEILING - REQUEST, `sent ${sent}`);
  const file = await saved(dir);
  assert.equal(file.chars, sent);
  assert.ok(file.chars <= CEILING);
  for (const budget of [app, jarvis]) {
    const status = await budget.status();
    assert.equal(status.chars, sent);
    assert.deepEqual(Object.keys(status.by).sort(), ['app', 'jarvis']);
    assert.equal(status.by.app + status.by.jarvis, status.chars);
  }
  assert.deepEqual(file.named, (await app.status()).by);
});

// The finding of 2026-12-01 (one shared file, read, changed and written by
// two servers at once: 1,190 characters sent against a ceiling of 1,000, one
// server's 490 erased) is what one part file per budget fixes. Without a lock
// each server may pass on what it read just before the other wrote, so the
// bound is the ceiling plus one request of each server, and nothing is lost.
test('two servers spending at the same moment: never past the ceiling by more than one request of each, and no part lost', async (t) => {
  for (let round = 0; round < 5; round++) {
    const dir = await folder(t);
    const {
      systems: [appFs, jarvisFs],
      events,
    } = racingFileSystems(['app', 'jarvis']);
    const make = (serverName, fs) =>
      createVoiceBudget({ dir, fs, serverName, limit: () => CEILING });
    const app = make('app', appFs);
    const jarvis = make('jarvis', jarvisFs);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        (i % 2 ? jarvis : app).reserve(REQUEST).then((day) => [i % 2, day]),
      ),
    );
    await Promise.all([app.settled(), jarvis.settled()]);
    const letThrough = { app: 0, jarvis: 0 };
    for (const [odd, day] of results)
      if (day) letThrough[odd ? 'jarvis' : 'app'] += REQUEST;
    const sent = letThrough.app + letThrough.jarvis;
    assert.ok(sent <= CEILING + 2 * REQUEST, `round ${round}: sent ${sent}`);
    assert.ok(sent > CEILING - REQUEST, `round ${round}: sent ${sent}`);
    // No part is lost: the folder holds every request that was let through.
    const file = await saved(dir);
    assert.equal(file.chars, sent, `round ${round}`);
    assert.deepEqual(file.named, letThrough, `round ${round}`);
    for (const budget of [app, jarvis]) {
      const { chars, by } = await budget.status();
      assert.equal(chars, sent);
      assert.deepEqual(by, letThrough);
    }
    // Both read the folder before either wrote: each decided on a folder in
    // which the other had spent nothing, and the steps interleaved.
    const firstWrite = events.findIndex(([kind]) => kind === 'write');
    const readFirst = new Set(
      events.slice(0, firstWrite).map(([, name]) => name),
    );
    assert.deepEqual([...readFirst].sort(), ['app', 'jarvis']);
    const turns = events
      .filter(([kind]) => kind === 'write')
      .map(([, name]) => name);
    assert.ok(
      turns.some((name, i) => i > 0 && name !== turns[i - 1]),
      'the writes of the two interleave',
    );
    // And after the race neither lets one more request through.
    assert.equal(await app.reserve(REQUEST), false);
    assert.equal(await jarvis.reserve(REQUEST), false);
    // A give-back of one never changes the other's part.
    const day = (await app.status()).day;
    assert.equal(await app.refund(REQUEST, day), true);
    const after = await saved(dir);
    assert.equal(after.named.jarvis, letThrough.jarvis);
    assert.equal(after.named.app, letThrough.app - REQUEST);
    assert.equal(after.chars, sent - REQUEST);
  }
});

test('two real processes spending at the same moment on one folder: the same bound, nothing lost', async (t) => {
  const dir = await folder(t);
  const budgetUrl = new URL('./budget.js', import.meta.url).href;
  // Each child starts its 20 requests at the same moment (a time both wait
  // for), all at once, and prints how many it was let through and when its
  // first request started and its last one ended.
  const script = `
    const { createVoiceBudget } = await import(process.argv[1]);
    const [dir, serverName, startAt] = process.argv.slice(2);
    const budget = createVoiceBudget({ dir, fs: (await import('node:fs/promises')).default, serverName, limit: () => ${CEILING} });
    while (Date.now() < Number(startAt)) await new Promise((r) => setTimeout(r, 1));
    const from = performance.timeOrigin + performance.now();
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.reserve(${REQUEST})));
    await budget.settled();
    const to = performance.timeOrigin + performance.now();
    process.stdout.write(JSON.stringify({ let: results.filter(Boolean).length, from, to }));
  `;
  const startAt = String(Date.now() + 500);
  const child = (serverName) =>
    new Promise((resolve, reject) =>
      execFile(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          script,
          budgetUrl,
          dir,
          serverName,
          startAt,
        ],
        { timeout: 5000, cwd: path.dirname(fileURLToPath(import.meta.url)) },
        (error, stdout) =>
          error ? reject(error) : resolve(JSON.parse(stdout)),
      ),
    );
  const runs = await Promise.all([child('app'), child('jarvis')]);
  // The two processes really spent at the same time.
  assert.ok(
    runs[0].from < runs[1].to && runs[1].from < runs[0].to,
    JSON.stringify(runs),
  );
  const [app, jarvis] = runs.map((run) => run.let);
  const sent = (app + jarvis) * REQUEST;
  assert.ok(sent <= CEILING + 2 * REQUEST, `sent ${sent}`);
  assert.ok(sent > CEILING - REQUEST, `sent ${sent}`);
  const file = await saved(dir);
  assert.equal(file.chars, sent, 'no part lost');
  assert.deepEqual(file.named, {
    app: app * REQUEST,
    jarvis: jarvis * REQUEST,
  });
  assert.deepEqual(
    file.parts.map((name) => readPartName(name).name).sort(),
    ['app', 'jarvis'],
    'one part file per process',
  );
});

test("a give-back of one server never touches the other's part", async (t) => {
  const dir = await folder(t);
  const [app, jarvis] = pair(dir);
  const day = await app.reserve(300);
  assert.ok(day);
  assert.ok(await jarvis.reserve(200));
  const before = await saved(dir);
  assert.deepEqual(before.named, { app: 300, jarvis: 200 });
  assert.equal(await app.refund(300, day), true);
  // Giving back more than this server spent stops at its own zero.
  assert.equal(await jarvis.refund(900, day), true);
  const after = await saved(dir);
  assert.equal(after.chars, 0);
  assert.ok(await jarvis.reserve(200));
  assert.equal(await app.refund(100, day), false, 'nothing of its own left');
  const last = await saved(dir);
  assert.deepEqual(last.named, { jarvis: 200 });
  assert.deepEqual((await app.status()).by, { app: 0, jarvis: 200 });
});

test('a file written before names existed stays readable; its parts count under "other"', async (t) => {
  const dir = await folder(t);
  const [app] = pair(dir);
  const today = (await app.status()).day;
  await fsp.writeFile(
    path.join(dir, 'budget.json'),
    JSON.stringify({ day: today, chars: 450, by: { '4242-1-17': 400 } }),
  );
  const status = await app.status();
  assert.equal(status.chars, 450);
  assert.deepEqual(status.by, { app: 0, other: 450 });
  assert.ok(await app.reserve(REQUEST));
  assert.deepEqual((await saved(dir)).named, { other: 450, app: REQUEST });
});

/** A PCM WAV of 2 s at 8 kHz, mono: what the listener measures as 2 s. */
function wavTake(seconds = 2, rate = 8000) {
  const data = seconds * rate * 2;
  const take = Buffer.alloc(44 + data);
  take.write('RIFF', 0, 'latin1');
  take.writeUInt32LE(36 + data, 4);
  take.write('WAVEfmt ', 8, 'latin1');
  take.writeUInt32LE(16, 16);
  take.writeUInt16LE(1, 20);
  take.writeUInt16LE(1, 22);
  take.writeUInt32LE(rate, 24);
  take.writeUInt32LE(rate * 2, 28);
  take.writeUInt16LE(2, 32);
  take.writeUInt16LE(16, 34);
  take.write('data', 36, 'latin1');
  take.writeUInt32LE(data, 40);
  return take;
}

test('createJarvisService: the counts go to countsDir apart from the clips, by name; by default they stay in cacheDir', async () => {
  const fs = memoryFs();
  const environment = {
    JARVIS_VOICE_DAILY_CHARS: '1000',
    OPENAI_API_KEY: OPENAI_KEY,
  };
  const heard = fakeFetch(() => Response.json({ text: 'hello' }));
  const counts = `${ROOT}/counts`;
  const his = createJarvisService({
    cacheDir: `${ROOT}/his`,
    countsDir: counts,
    serverName: 'jarvis',
    fs,
    environment,
    fetchImpl: heard.fetchImpl,
    log: () => {},
  });
  const app = createJarvisService({
    cacheDir: counts,
    fs,
    environment,
    log: () => {},
  });
  assert.ok(await his.budget.reserve(40));
  assert.ok(await app.budget.reserve(60));
  const keys = () => [...fs.files.keys()];
  // One part file each in the counts folder; the old file is never made.
  assert.equal(
    keys().filter((key) => key.startsWith(`${counts}/parts/`)).length,
    2,
  );
  assert.equal(fs.files.has(`${counts}/budget.json`), false);
  const status = await app.budget.status();
  assert.equal(status.chars, 100);
  assert.deepEqual(status.by, { app: 60, jarvis: 40 });
  // The listening ledger follows countsDir too, under listen/, and carries
  // the server's name as the voice's does: his listen.js hands it to its day
  // count, so his part counts under "jarvis" and its budget() says so in `by`.
  const take = await his.listen.hear({
    audio: wavTake(2),
    contentType: 'audio/wav',
  });
  assert.equal(take.ok, true, JSON.stringify(take));
  assert.equal(heard.calls.length, 1);
  const listened = await his.listen.budget();
  assert.deepEqual(listened, {
    day: listened.day,
    seconds: 2,
    limit: listened.limit,
    by: { jarvis: 2 },
  });
  assert.deepEqual((await savedLedger(fs, `${counts}/listen`)).by, {
    jarvis: 2,
  });
  // The app reads the same listening day and tells the two servers apart.
  assert.deepEqual((await app.listen.budget()).by, { app: 0, jarvis: 2 });
  assert.ok(
    !keys().some((key) => key.startsWith(`${ROOT}/his`)),
    String(keys()),
  );
});

test('an unreadable part of a server whose clock is ahead closes that later day, not the earlier clock day', async (t) => {
  const dir = await folder(t);
  const later = '2026-12-02';
  const earlier = '2026-12-01';
  const lines = [];
  const make = (serverName, day) =>
    createVoiceBudget({
      dir,
      fs: fsp,
      serverName,
      dayOf: () => day,
      limit: () => CEILING,
      warn: (line) => lines.push(line),
    });
  // The owner's page counts on the later day (its clock is ahead).
  const ahead = make('jarvis', later);
  assert.equal(await ahead.reserve(900), later);
  const partsDir = path.join(dir, 'parts');
  const [part] = await fsp.readdir(partsDir);
  await fsp.writeFile(path.join(partsDir, part), '{"day":"2026-12');
  // The app's clock is on the earlier day; it finds the bad part first.
  const app = make('app', earlier);
  assert.equal(await app.reserve(1), false);
  assert.equal(app.closed(), true);
  const mark = JSON.parse(
    await fsp.readFile(path.join(dir, 'budget.json'), 'utf8'),
  );
  assert.deepEqual(mark, { day: later, chars: 0, closed: true });
  assert.equal(lines.length, 1, String(lines));
  // A fresh budget on the later day (the owner's page restarted) finds the
  // day closed and lets nothing through, although the 900 are unreadable.
  const restarted = make('jarvis', later);
  assert.equal(await restarted.reserve(1), false);
  assert.equal(await restarted.reserve(CEILING), false);
  assert.equal(restarted.closed(), true);
  assert.equal((await restarted.status()).closed, true);
  // The app keeps the later day closed too.
  assert.equal(await app.reserve(1), false);
  assert.equal((await app.status()).day, later);
});

// A READ THAT FAILS IS NOT A LEDGER THAT IS WRONG (2026-12-01). A reviewer of
// the owner's server showed, with real processes, that one EMFILE on the
// other server's part file closed that ledger's day for both servers until
// midnight, a restart included. A read that fails is now tried three times;
// if it still fails, that one request is refused and nothing is written.

/** No wait between two tries of a read: the tests need no real time. */
const noWait = async () => {};

/**
 * The real file system, but reads go wrong on purpose: `trouble.file` makes
 * readFile of a path it picks throw a code (or answer a text) for its next
 * `times` reads, `trouble.dir` does the same for readdir. Every write, rename
 * and unlink is recorded in `changes`.
 */
function troubledFs() {
  const trouble = { file: null, dir: null };
  const changes = [];
  const fail = (code) =>
    Object.assign(new Error(`${code}: /secret-7f3a`), { code });
  const strike = async (kind, target, real) => {
    const set = trouble[kind];
    if (set && set.times > 0 && (!set.which || set.which(String(target)))) {
      set.times -= 1;
      set.hits = (set.hits || 0) + 1;
      if (set.text !== undefined) return set.text;
      throw fail(set.code);
    }
    return real();
  };
  return {
    trouble,
    changes,
    fs: {
      ...fsp,
      readFile: (target, ...rest) =>
        strike('file', target, () => fsp.readFile(target, ...rest)),
      readdir: (target, ...rest) =>
        strike('dir', target, () => fsp.readdir(target, ...rest)),
      async writeFile(target, ...rest) {
        changes.push(['writeFile', String(target)]);
        return fsp.writeFile(target, ...rest);
      },
      async rename(from, to) {
        changes.push(['rename', String(from), String(to)]);
        return fsp.rename(from, to);
      },
      async unlink(target) {
        changes.push(['unlink', String(target)]);
        return fsp.unlink(target);
      },
      async link(from, to) {
        changes.push(['link', String(from), String(to)]);
        return fsp.link(from, to);
      },
    },
  };
}

/**
 * A folder in which the owner's page ("jarvis", on the plain file system)
 * has spent 200, and the app's budget reads through a troubled one.
 */
async function troubledPair(t) {
  const dir = await folder(t);
  const his = createVoiceBudget({
    dir,
    fs: fsp,
    serverName: 'jarvis',
    limit: () => CEILING,
  });
  assert.ok(await his.reserve(200));
  const partsDir = path.join(dir, 'parts');
  const [hisPart] = await fsp.readdir(partsDir);
  const troubled = troubledFs();
  const lines = [];
  const app = createVoiceBudget({
    dir,
    fs: troubled.fs,
    serverName: 'app',
    limit: () => CEILING,
    wait: noWait,
    warn: (line) => lines.push(line),
  });
  return {
    dir,
    partsDir,
    hisPart: path.join(partsDir, hisPart),
    app,
    his,
    lines,
    ...troubled,
  };
}

/** Whether anything but the app's own part was written, moved or removed. */
const strangers = (changes) =>
  changes.filter(
    ([kind, from, to]) =>
      !(kind === 'writeFile' && from.includes('.app.')) &&
      !(kind === 'rename' && from.includes('.app.') && to.includes('.app.')),
  );

const READ_CODES = ['EMFILE', 'EBUSY', 'EIO', 'EAGAIN', 'EACCES'];

for (const code of READ_CODES) {
  test(`a read of the other server's part that fails with ${code} once or twice is tried again: the reserve passes, nothing is closed or moved`, async (t) => {
    for (const times of [1, 2]) {
      const f = await troubledPair(t);
      f.trouble.file = { code, times, which: (p) => p === f.hisPart };
      assert.ok(await f.app.reserve(REQUEST), `${code} x${times}`);
      assert.equal(f.trouble.file.hits, times);
      assert.equal(f.app.closed(), false);
      assert.deepEqual(strangers(f.changes), [], `${code} x${times}`);
      await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
      assert.deepEqual(await f.app.status(), {
        day: (await f.his.status()).day,
        chars: 200 + REQUEST,
        limit: CEILING,
        by: { app: REQUEST, jarvis: 200 },
      });
      assert.deepEqual(f.lines, [], 'a read that came good says nothing');
    }
  });

  test(`a read of the other server's part that fails with ${code} three times refuses that one request and closes nothing; the next one counts again`, async (t) => {
    const f = await troubledPair(t);
    f.trouble.file = { code, times: 3, which: (p) => p === f.hisPart };
    assert.equal(await f.app.reserve(REQUEST), null, 'that request refused');
    assert.equal(f.trouble.file.hits, 3, 'three tries');
    assert.equal(f.app.closed(), false, 'not closed in memory');
    // Nothing written: no closed mark, no part moved, not even its own part.
    assert.deepEqual(f.changes, []);
    await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
    assert.deepEqual(
      (await fsp.readdir(f.partsDir)).map((name) => readPartName(name)?.name),
      ['jarvis'],
    );
    // status() during the trouble: no throw, no mark, the last numbers it
    // holds (none yet but its own) and `stale` says so.
    f.trouble.file = { code, times: 3, which: (p) => p === f.hisPart };
    const during = await f.app.status();
    assert.equal(during.stale, true);
    assert.equal(during.closed, undefined);
    assert.equal(during.chars, 0);
    assert.deepEqual(f.changes, []);
    // One line for both refusals in the same minute: the file, the code and
    // that the day stays open, never what the error said beyond its code.
    assert.equal(f.lines.length, 1, String(f.lines));
    assert.ok(f.lines[0].includes(f.hisPart), f.lines[0]);
    assert.ok(f.lines[0].includes(code), f.lines[0]);
    assert.ok(
      f.lines[0].endsWith('this request is refused; the day stays open'),
      f.lines[0],
    );
    assert.ok(!f.lines[0].includes('secret'), f.lines[0]);
    // A fresh budget on the same folder (a restart) is not closed.
    const fresh = createVoiceBudget({
      dir: f.dir,
      fs: fsp,
      serverName: 'app',
      limit: () => CEILING,
    });
    const restarted = await fresh.status();
    assert.equal(restarted.closed, undefined);
    assert.equal(restarted.chars, 200);
    assert.equal(fresh.closed(), false);
    // The trouble gone, the next request passes and counts the other part.
    assert.ok(await f.app.reserve(REQUEST));
    const after = await f.app.status();
    assert.equal(after.stale, undefined);
    assert.deepEqual(after.by, { app: REQUEST, jarvis: 200 });
    assert.equal(after.chars, 200 + REQUEST);
    assert.equal(
      await f.his.reserve(CEILING - 200 - REQUEST),
      (await f.his.status()).day,
    );
    assert.equal(await f.app.reserve(1), false, 'the ceiling still holds');
  });

  test(`a listing of the parts folder that fails with ${code}: twice is tried again, three times refuses one request and closes nothing`, async (t) => {
    const f = await troubledPair(t);
    f.trouble.dir = { code, times: 2 };
    assert.ok(await f.app.reserve(REQUEST));
    assert.equal(f.trouble.dir.hits, 2);
    f.trouble.dir = { code, times: 3 };
    assert.equal(await f.app.reserve(REQUEST), null);
    assert.equal(f.app.closed(), false);
    assert.deepEqual(strangers(f.changes), []);
    await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
    f.trouble.dir = { code, times: 3 };
    const during = await f.app.status();
    // The last numbers it read: its own 70 and the other server's 200.
    assert.deepEqual(
      { chars: during.chars, stale: during.stale, closed: during.closed },
      { chars: 200 + REQUEST, stale: true, closed: undefined },
    );
    assert.equal(f.lines.length, 1, String(f.lines));
    assert.ok(f.lines[0].includes(`folder ${f.partsDir}`), f.lines[0]);
    assert.ok(await f.app.reserve(REQUEST));
    assert.deepEqual((await f.app.status()).by, {
      app: 2 * REQUEST,
      jarvis: 200,
    });
  });
}

test('budget.json that cannot be read three times refuses one request and is left as it is', async (t) => {
  const f = await troubledPair(t);
  const old = path.join(f.dir, 'budget.json');
  const day = (await f.his.status()).day;
  await fsp.writeFile(old, JSON.stringify({ day, chars: 50 }));
  f.trouble.file = { code: 'EMFILE', times: 3, which: (p) => p === old };
  assert.equal(await f.app.reserve(REQUEST), null);
  assert.equal(f.app.closed(), false);
  assert.deepEqual(f.changes, []);
  assert.deepEqual(JSON.parse(await fsp.readFile(old, 'utf8')), {
    day,
    chars: 50,
  });
  assert.ok(await f.app.reserve(REQUEST));
  assert.equal((await f.app.status()).chars, 250 + REQUEST);
});

// WHAT CANNOT BE READ NOW WINS OVER WHAT IS WRONG. A wrong budget.json found
// while the parts folder cannot be listed refuses the one request: the day it
// would close is worked out without the parts' days.

test('budget.json read as not JSON while the parts folder cannot be listed refuses one request and closes nothing', async (t) => {
  const f = await troubledPair(t);
  const old = path.join(f.dir, 'budget.json');
  f.trouble.file = { text: 'garbage-7f3a', times: 3, which: (p) => p === old };
  f.trouble.dir = { code: 'EMFILE', times: 3 };
  assert.equal(await f.app.reserve(REQUEST), null, 'that request refused');
  assert.equal(f.trouble.file.hits, 3);
  assert.equal(f.trouble.dir.hits, 3);
  assert.equal(f.app.closed(), false, 'not closed in memory');
  // Nothing written or moved: no closed mark over budget.json, nothing aside.
  assert.deepEqual(f.changes, []);
  await assert.rejects(fsp.access(old));
  assert.deepEqual(
    (await fsp.readdir(f.dir)).filter((name) => name.includes('unreadable')),
    [],
  );
  assert.deepEqual(
    (await fsp.readdir(f.partsDir)).map((name) => readPartName(name)?.name),
    ['jarvis'],
  );
  assert.equal(f.lines.length, 1, String(f.lines));
  assert.ok(f.lines[0].includes(`folder ${f.partsDir}`), f.lines[0]);
  assert.ok(
    f.lines[0].endsWith('this request is refused; the day stays open'),
    f.lines[0],
  );
  // A fresh budget on the same folder (a restart) is not closed.
  const fresh = createVoiceBudget({
    dir: f.dir,
    fs: fsp,
    serverName: 'app',
    limit: () => CEILING,
  });
  const restarted = await fresh.status();
  assert.equal(restarted.closed, undefined);
  assert.equal(restarted.chars, 200);
  assert.equal(fresh.closed(), false);
  assert.equal(await f.his.reserve(1), (await f.his.status()).day);
});

test('budget.json that is not JSON closes the latest day the parts hold once the folder can be listed again', async (t) => {
  const dir = await folder(t);
  const later = '2026-12-02';
  const earlier = '2026-12-01';
  const lines = [];
  const make = (serverName, day, fs = fsp) =>
    createVoiceBudget({
      dir,
      fs,
      serverName,
      dayOf: () => day,
      limit: () => CEILING,
      wait: noWait,
      warn: (line) => lines.push(line),
    });
  // The owner's page counts on the later day (its clock is ahead).
  const ahead = make('jarvis', later);
  assert.equal(await ahead.reserve(900), later);
  const old = path.join(dir, 'budget.json');
  await fsp.writeFile(old, 'not JSON');
  // The app's clock is on the earlier day, and its listing fails three times.
  const troubled = troubledFs();
  const app = make('app', earlier, troubled.fs);
  troubled.trouble.dir = { code: 'EMFILE', times: 3 };
  assert.equal(await app.reserve(1), null, 'that request refused');
  assert.equal(troubled.trouble.dir.hits, 3);
  assert.equal(app.closed(), false);
  assert.deepEqual(troubled.changes, []);
  assert.equal(await fsp.readFile(old, 'utf8'), 'not JSON');
  assert.deepEqual(
    (await fsp.readdir(dir)).filter((name) => name.includes('unreadable')),
    [],
  );
  // The listing works again: the wrong content is still wrong, and the day
  // closed is the later day the part holds, not the app's clock day.
  assert.equal(await app.reserve(1), false);
  assert.equal(app.closed(), true);
  assert.deepEqual(JSON.parse(await fsp.readFile(old, 'utf8')), {
    day: later,
    chars: 0,
    closed: true,
  });
  const aside = (await fsp.readdir(dir)).filter((name) =>
    name.startsWith('budget.unreadable-'),
  );
  assert.equal(aside.length, 1, String(aside));
  assert.equal(
    await fsp.readFile(path.join(dir, aside[0]), 'utf8'),
    'not JSON',
  );
  // A fresh budget on the later day finds the day closed.
  const restarted = make('jarvis', later);
  assert.equal(await restarted.reserve(1), false);
  assert.equal(restarted.closed(), true);
  assert.equal((await app.status()).day, later);
});

test('a part read as not JSON three times in a row still closes the day, as before', async (t) => {
  const f = await troubledPair(t);
  f.trouble.file = {
    text: 'garbage-7f3a',
    times: 3,
    which: (p) => p === f.hisPart,
  };
  assert.equal(await f.app.reserve(REQUEST), false);
  assert.equal(f.trouble.file.hits, 3);
  assert.equal(f.app.closed(), true);
  assert.deepEqual(
    JSON.parse(await fsp.readFile(path.join(f.dir, 'budget.json'), 'utf8')),
    { day: (await f.his.status()).day, chars: 0, closed: true },
  );
  // The part (whole on disk, wrong three times as read) is kept aside.
  const names = await fsp.readdir(f.partsDir);
  assert.equal(names.length, 1, String(names));
  assert.ok(names[0].startsWith('unreadable-'), names[0]);
  assert.equal(f.lines.length, 1, String(f.lines));
  assert.ok(f.lines[0].includes('(not JSON)'), f.lines[0]);
  assert.ok(f.lines[0].includes('nothing more is counted today'), f.lines[0]);
  assert.equal(await f.his.reserve(1), false, 'closed for the other too');
});

test('a part read as not JSON once (or twice) and whole on the next read closes nothing', async (t) => {
  for (const times of [1, 2]) {
    const f = await troubledPair(t);
    f.trouble.file = {
      text: '{"day":"20',
      times,
      which: (p) => p === f.hisPart,
    };
    assert.ok(await f.app.reserve(REQUEST), `x${times}`);
    assert.equal(f.app.closed(), false);
    assert.deepEqual(strangers(f.changes), []);
    await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
    assert.equal((await f.app.status()).chars, 200 + REQUEST);
    assert.deepEqual(f.lines, []);
  }
});

test('a read that fails once and then reads wrong twice is not three wrong reads: one request refused, nothing closed', async (t) => {
  const f = await troubledPair(t);
  let read = 0;
  const readFile = f.fs.readFile;
  f.fs.readFile = async (target, ...rest) => {
    if (target === f.hisPart && read < 3) {
      read += 1;
      if (read === 1)
        throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
      return 'garbage';
    }
    return readFile(target, ...rest);
  };
  assert.equal(await f.app.reserve(REQUEST), null);
  assert.equal(read, 3);
  assert.equal(f.app.closed(), false);
  await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
  assert.ok(await f.app.reserve(REQUEST));
});

test('the waits between the tries of a read are about 5 ms and then about 25 ms', async (t) => {
  const f = await troubledPair(t);
  const waits = [];
  const app = createVoiceBudget({
    dir: f.dir,
    fs: f.fs,
    serverName: 'app',
    limit: () => CEILING,
    wait: async (ms) => waits.push(ms),
  });
  f.trouble.file = { code: 'EMFILE', times: 3, which: (p) => p === f.hisPart };
  assert.equal(await app.reserve(REQUEST), null);
  assert.deepEqual(waits, [5, 25]);
  // The default is a real timer: a blip of one read passes on its own.
  const real = createVoiceBudget({
    dir: f.dir,
    fs: f.fs,
    serverName: 'app',
    limit: () => CEILING,
  });
  f.trouble.file = { code: 'EBUSY', times: 2, which: (p) => p === f.hisPart };
  const started = performance.now();
  assert.ok(await real.reserve(REQUEST));
  assert.ok(performance.now() - started >= 25, 'it waited');
});

// A BLIP IS ANSWERED AS A BLIP (2026-12-01). reserve() has three answers, so
// its callers can tell "try again" from "used up": the day, false, null.

test('reserve() answers the day when counted, null when the count could not be read just now, false when the day is closed or the ceiling would be passed', async (t) => {
  const f = await troubledPair(t);
  const day = (await f.his.status()).day;
  // Counted: the day, a string.
  assert.equal(await f.app.reserve(REQUEST), day);
  // The other server's part cannot be read three times: null, never false,
  // and nothing was counted or written.
  f.trouble.file = { code: 'EMFILE', times: 3, which: (p) => p === f.hisPart };
  const before = f.changes.length;
  assert.strictEqual(await f.app.reserve(REQUEST), null);
  assert.equal(f.changes.length, before, 'nothing written');
  assert.equal((await f.app.status()).chars, 200 + REQUEST, 'nothing counted');
  // The ceiling would be passed: false, never null.
  assert.strictEqual(await f.app.reserve(CEILING), false);
  // The trouble passed: the next request counts again.
  assert.equal(await f.app.reserve(REQUEST), day);
  // A part read as not JSON three times closes the day: false, never null.
  f.trouble.file = {
    text: 'garbage-7f3a',
    times: 3,
    which: (p) => p === f.hisPart,
  };
  assert.strictEqual(await f.app.reserve(1), false);
  assert.equal(f.app.closed(), true);
  assert.strictEqual(await f.app.reserve(1), false, 'closed stays false');
});

// A SAVE THAT FAILS IS A BLIP TOO (2026-12-01). A write of this budget's own
// part that fails for a moment (a full disk, too many open files) refuses
// that one request with null, never false: nothing counted, nothing closed.

const SAVE_CODES = ['ENOSPC', 'EMFILE'];
const SAVE_STEPS = ['writeFile', 'rename'];

for (const code of SAVE_CODES)
  for (const step of SAVE_STEPS)
    test(`a save of its own part whose ${step} fails with ${code} answers null: nothing counted, nothing closed, the next reserve counts`, async (t) => {
      const f = await troubledPair(t);
      const day = (await f.his.status()).day;
      assert.equal(await f.app.reserve(REQUEST), day);
      const ownPart = (await fsp.readdir(f.partsDir)).find(
        (name) => readPartName(name)?.name === 'app',
      );
      const ownFile = path.join(f.partsDir, ownPart);
      const kept = await fsp.readFile(ownFile, 'utf8');
      // The step fails once, only for the app's own part (or its temporary).
      const real = f.fs[step];
      let hits = 0;
      f.fs[step] = async (target, ...rest) => {
        if (hits === 0 && String(target).includes('.app.')) {
          hits += 1;
          throw Object.assign(new Error(`${code}: /secret-7f3a`), { code });
        }
        return real(target, ...rest);
      };
      assert.strictEqual(await f.app.reserve(REQUEST), null);
      assert.equal(hits, 1);
      // Nothing counted in memory or on disk, no temporary left, no mark.
      assert.equal(f.app.closed(), false);
      assert.equal(await fsp.readFile(ownFile, 'utf8'), kept);
      assert.deepEqual(
        (await fsp.readdir(f.partsDir)).filter((name) => name.endsWith('.tmp')),
        [],
      );
      await assert.rejects(fsp.access(path.join(f.dir, 'budget.json')));
      const during = await f.app.status();
      assert.equal(during.closed, undefined);
      assert.deepEqual(during.by, { app: REQUEST, jarvis: 200 });
      assert.equal(during.chars, 200 + REQUEST);
      assert.deepEqual(f.lines, [
        `[jarvis] could not save the voice budget: ${code}`,
      ]);
      // The file system healthy again: the next reserve counts, and the
      // day's total is right in memory and on disk.
      assert.equal(await f.app.reserve(REQUEST), day);
      assert.equal((await f.app.status()).chars, 200 + 2 * REQUEST);
      assert.deepEqual(JSON.parse(await fsp.readFile(ownFile, 'utf8')), {
        day,
        chars: 2 * REQUEST,
        name: 'app',
      });
      assert.equal((await f.his.status()).chars, 200 + 2 * REQUEST);
      // A passed ceiling and a closed day still answer false.
      assert.strictEqual(await f.app.reserve(CEILING), false);
      f.trouble.file = {
        text: 'garbage-7f3a',
        times: 3,
        which: (p) => p === f.hisPart,
      };
      assert.strictEqual(await f.app.reserve(1), false);
      assert.equal(f.app.closed(), true);
      assert.strictEqual(await f.app.reserve(1), false);
    });

// A UNIT IS GIVEN BACK ONLY WHEN THE VENDOR CERTAINLY DID NOT BILL.
test('unbilledStatus: 4xx, 500 and 503 are given back; 502, 504, 52x and every other answer stay counted', () => {
  for (const status of [400, 401, 403, 404, 413, 422, 429, 499, 500, 503])
    assert.equal(unbilledStatus(status), true, String(status));
  for (const status of [
    200, 204, 301, 399, 501, 502, 504, 520, 521, 522, 523, 524, 529, 599,
  ])
    assert.equal(unbilledStatus(status), false, String(status));
  for (const status of [undefined, null, '429', 429.5, Number.NaN])
    assert.equal(unbilledStatus(status), false, String(status));
});

// A SERVER REMOVES ONLY ITS OWN OLD FILES.
test('the old files: another name stays, its own of yesterday and of seven days ago stay, its own of eight days ago go; earlier days are never summed', async (t) => {
  const dir = await folder(t);
  const partsDir = path.join(dir, 'parts');
  await fsp.mkdir(partsDir, { recursive: true });
  const today = '2026-12-01';
  assert.equal(KEEP_DAYS, 7);
  assert.equal(daysBefore(today, 7), '2026-11-24');
  assert.equal(daysBefore('2026-01-03', 7), '2025-12-27');
  assert.equal(daysBefore('2028-03-01', 1), '2028-02-29');
  const put = (day, name, id = '1-1-1', tail = '') =>
    fsp
      .writeFile(
        path.join(partsDir, `${day}.${name}.${id}.json${tail}`),
        JSON.stringify({ day, chars: 300, name }),
      )
      .then(() => `${day}.${name}.${id}.json${tail}`);
  const stay = [
    await put('2026-11-23', 'jarvis'),
    await put('2026-11-30', 'jarvis'),
    await put('2026-11-01', 'other'),
    await put('2026-11-30', 'app'),
    await put('2026-11-24', 'app', '9-9-9'),
    await put('2026-11-20', 'jarvis', '1-1-1', '.77.1.tmp'),
  ];
  const go = [
    await put('2026-11-23', 'app'),
    await put('2026-10-02', 'app', '9-9-9'),
    await put('2026-11-30', 'app', '1-1-1', '.77.1.tmp'),
  ];
  const app = createVoiceBudget({
    dir,
    fs: fsp,
    serverName: 'app',
    dayOf: () => today,
    limit: () => CEILING,
  });
  // Yesterday's 300s are not summed into today.
  assert.equal((await app.status()).chars, 0);
  assert.equal(await app.reserve(REQUEST), today);
  const left = await fsp.readdir(partsDir);
  for (const name of stay) assert.ok(left.includes(name), `stays: ${name}`);
  for (const name of go) assert.ok(!left.includes(name), `goes: ${name}`);
  assert.equal(left.length, stay.length + 1, String(left));
  assert.deepEqual((await app.status()).by, { app: REQUEST });
  // A budget without a name tidies only the "other" files.
  const unnamed = createVoiceBudget({
    dir,
    fs: fsp,
    dayOf: () => today,
    limit: () => CEILING,
  });
  assert.ok(await unnamed.reserve(1));
  const after = await fsp.readdir(partsDir);
  assert.ok(!after.includes(stay[2]), 'its own "other" of a month ago goes');
  assert.ok(after.includes(stay[0]) && after.includes(stay[3]));
  assert.equal((await unnamed.status()).chars, REQUEST + 1);
});
