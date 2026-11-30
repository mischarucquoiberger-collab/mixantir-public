import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { clipId, createClipCache } from './cache.js';
import {
  MAX_PARTS,
  createVoiceBudget,
  localDay,
  resolveDailyChars,
} from './budget.js';
import {
  AUDIO,
  ROOT,
  fakeClock,
  memoryFs,
  savedLedger,
} from './voice.fixture.mjs';

const DIR = `${ROOT}/voice`;
const clip = (text, bytes = AUDIO) => ({
  text,
  engine: 'elevenlabs',
  voice: 'v',
  model: 'm',
  mime: 'audio/mpeg',
  words: null,
  audio: bytes,
});
/**
 * The saved day and total: every part file of the day added up (with the old
 * budget.json when it holds that day), as every budget on the folder reads it.
 */
const savedTotal = async (fs) => {
  const { day, chars } = await savedLedger(fs, ROOT);
  return { day, chars };
};
const idOf = (text) =>
  clipId({ text, engine: 'elevenlabs', voice: 'v', model: 'm', settings: {} });

test('clip ids hash text, engine, voice, model and settings', () => {
  const base = {
    text: 'Hi',
    engine: 'openai',
    voice: 'cedar',
    model: 'm',
    settings: { a: 1, b: 2 },
  };
  const id = clipId(base);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(
    clipId({ ...base, settings: { b: 2, a: 1 } }),
    id,
    'key order is not a difference',
  );
  for (const change of [
    { text: 'Hi.' },
    { engine: 'elevenlabs' },
    { voice: 'marin' },
    { model: 'n' },
    { settings: { a: 1, b: 3 } },
  ])
    assert.notEqual(clipId({ ...base, ...change }), id, JSON.stringify(change));
});

test('cache: a miss reads only, a put writes one audio file and one JSON, a hit returns it', async () => {
  const fs = memoryFs();
  const cache = createClipCache({ dir: DIR, fs, now: fakeClock() });
  const id = idOf('Hello');
  assert.equal(await cache.get(id), null);
  assert.equal(await cache.has(id), false);
  assert.deepEqual(fs.writes, [], 'a miss writes nothing');
  assert.equal(await cache.put(id, clip('Hello')), true);
  assert.deepEqual([...fs.files.keys()].sort(), [
    `${DIR}/${id}.json`,
    `${DIR}/${id}.mp3`,
  ]);
  const writesAfterPut = fs.writes.length;
  const hit = await cache.get(id);
  assert.deepEqual(hit.audio, AUDIO);
  assert.equal(hit.text, 'Hello');
  assert.equal(hit.pinned, false);
  assert.equal(await cache.has(id), true);
  assert.equal(fs.writes.length, writesAfterPut, 'a hit writes nothing');
  // A clip whose JSON is missing (an interrupted write) is not served.
  fs.files.delete(`${DIR}/${id}.json`);
  assert.equal(await cache.get(id), null);
  // Ids that are not hashes never reach the disk.
  assert.equal(await cache.get('../budget'), null);
});

test('cache: bounded by count and by bytes, oldest first, the pinned greeting kept', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const cache = createClipCache({
    dir: DIR,
    fs,
    now,
    limits: { clips: 3, bytes: 1000 },
  });
  const greeting = idOf('greeting');
  await cache.put(greeting, clip('greeting'), { pinned: true });
  const ids = [];
  for (let i = 0; i < 4; i++) {
    now.advance(1000);
    ids.push(idOf(`clip ${i}`));
    await cache.put(ids[i], clip(`clip ${i}`));
  }
  assert.equal(
    await cache.has(greeting),
    true,
    'the greeting is older but pinned',
  );
  assert.equal(await cache.has(ids[0]), false);
  assert.equal(await cache.has(ids[1]), false);
  assert.equal(await cache.has(ids[2]), true);
  assert.equal(await cache.has(ids[3]), true);
  assert.equal(
    fs.files.has(`${DIR}/${ids[0]}.mp3`),
    false,
    'audio goes with its JSON',
  );
  // Bytes: one big clip pushes out the older loose ones, never the greeting.
  now.advance(1000);
  const big = idOf('big');
  await cache.put(big, clip('big', Buffer.alloc(970, 1)));
  assert.equal(await cache.has(greeting), true);
  assert.equal(await cache.has(big), true);
  assert.equal(await cache.has(ids[2]), false);
  assert.equal(await cache.has(ids[3]), false);
});

test('cache: without a folder nothing is read or written', async () => {
  const fs = memoryFs();
  const cache = createClipCache({ dir: null, fs });
  const id = idOf('x');
  assert.equal(await cache.put(id, clip('x')), false);
  assert.equal(await cache.get(id), null);
  assert.deepEqual(fs.writes, []);
  assert.equal(createClipCache({ dir: 'relative/dir', fs }).usable, false);
});

test('cache: a failed write is logged without detail and answers false', async () => {
  const fs = memoryFs();
  fs.writeFile = async () => {
    throw Object.assign(new Error('disk full at /secret/path'), {
      code: 'ENOSPC',
    });
  };
  const lines = [];
  const cache = createClipCache({
    dir: DIR,
    fs,
    warn: (line) => lines.push(line),
  });
  assert.equal(await cache.put(idOf('x'), clip('x')), false);
  assert.deepEqual(lines, ['[jarvis] could not save a voice clip: ENOSPC']);
});

test('budget: the daily ceiling, saved only when spent, a new day resets', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.deepEqual(await budget.status(), {
    day: localDay(now()),
    chars: 0,
    limit: 100,
    by: {},
  });
  assert.deepEqual(fs.writes, [], 'reading the budget writes nothing');
  assert.equal(await budget.reserve(60), localDay(now()), 'the day counted');
  assert.equal(
    await budget.reserve(41),
    false,
    'over the ceiling: nothing counted',
  );
  assert.ok(await budget.reserve(40));
  assert.equal(await budget.reserve(1), false);
  await budget.settled();
  assert.deepEqual(await savedTotal(fs), { day: localDay(now()), chars: 100 });
  // A restart reads the day's count back.
  const again = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.equal((await again.status()).chars, 100);
  assert.equal(await again.reserve(1), false);
  // The next local day starts at zero, without a write until it spends.
  const writes = fs.writes.length;
  now.advance(24 * 3600 * 1000);
  assert.deepEqual(await again.status(), {
    day: localDay(now()),
    chars: 0,
    limit: 100,
    by: {},
  });
  assert.equal(fs.writes.length, writes);
  assert.ok(await again.reserve(100));
});

test('budget: two requests at once cannot both take the last characters', async () => {
  const budget = createVoiceBudget({
    dir: ROOT,
    fs: memoryFs(),
    now: fakeClock(),
    limit: () => 10,
  });
  const results = await Promise.all([budget.reserve(6), budget.reserve(6)]);
  assert.deepEqual(results.map(Boolean).sort(), [false, true]);
});

test('budget: two servers on one folder share one ceiling, and the file holds the whole count', async () => {
  // Attack finding: each server read budget.json once and kept its own count,
  // so together they sent 2000 characters against a ceiling of 1000.
  const fs = memoryFs();
  const now = fakeClock();
  const one = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  const two = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  // Both have read the file early in the day (a status each).
  await one.status();
  await two.status();
  let sent = 0;
  for (let i = 0; i < 12; i++) if (await one.reserve(100)) sent += 100;
  for (let i = 0; i < 12; i++) if (await two.reserve(100)) sent += 100;
  assert.equal(sent, 1000);
  const saved = () => savedTotal(fs);
  assert.deepEqual(await saved(), { day: localDay(now()), chars: 1000 });
  // Taking turns through the day: still one ceiling, the file still whole.
  now.advance(24 * 3600 * 1000);
  sent = 0;
  for (let i = 0; i < 12; i++)
    for (const budget of [one, two]) if (await budget.reserve(50)) sent += 50;
  assert.equal(sent, 1000);
  assert.deepEqual(await saved(), { day: localDay(now()), chars: 1000 });
  assert.equal((await one.status()).chars, 1000);
  assert.equal((await two.status()).chars, 1000);
});

test('budget: two servers that both give characters back (an outage seen by both) end at zero, never climbing', async () => {
  // With one shared total, each server's memory of the other's spend came
  // back after a refund: 8 rounds left 800 of 1000 counted, nothing spent.
  const fs = memoryFs();
  const now = fakeClock();
  const a = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  const b = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  for (let round = 0; round < 20; round++) {
    const dayA = await a.reserve(100);
    const dayB = await b.reserve(100);
    assert.ok(dayA && dayB, `round ${round}: both may still send`);
    assert.equal(await a.refund(100, dayA), true);
    assert.equal(await b.refund(100, dayB), true);
  }
  assert.equal((await a.status()).chars, 0);
  assert.equal((await b.status()).chars, 0);
  // What one spends the other sees; one's refund leaves the other's count.
  assert.ok(await a.reserve(300));
  const dayB = await b.reserve(200);
  assert.equal((await a.status()).chars, 500);
  assert.equal(await b.refund(200, dayB), true);
  assert.equal((await a.status()).chars, 300);
  assert.equal((await b.status()).chars, 300);
  assert.equal((await savedTotal(fs)).chars, 300);
  assert.equal(await b.reserve(701), false, 'the ceiling is the sum');
  assert.ok(await b.reserve(700));
});

test('budget: a file from before the per-server count (day and total only) still counts', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(
    `${ROOT}/budget.json`,
    JSON.stringify({ day: localDay(now()), chars: 900 }),
  );
  const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  assert.equal((await budget.status()).chars, 900);
  assert.equal(await budget.reserve(101), false);
  assert.ok(await budget.reserve(100));
  assert.deepEqual(await savedTotal(fs), { day: localDay(now()), chars: 1000 });
  // The old file is read, never written: the new count is a part of its own.
  assert.deepEqual(JSON.parse(fs.files.get(`${ROOT}/budget.json`)), {
    day: localDay(now()),
    chars: 900,
  });
  assert.deepEqual((await savedLedger(fs, ROOT)).by, { other: 1000 });
  assert.equal((await savedLedger(fs, ROOT)).parts.length, 1);
  // A hand-edited file: odd names and values are read as counts or not at
  // all, never as anything else. (A folder of its own: the part counted
  // above is a file of its own now and would be added to it.)
  const handFs = memoryFs();
  await handFs.mkdir(ROOT, { recursive: true });
  await handFs.writeFile(
    `${ROOT}/budget.json`,
    `{"day":"${localDay(now())}","chars":5,"by":{"__proto__":300,"x":"9","y":-4,"z":2.7}}`,
  );
  const edited = createVoiceBudget({
    dir: ROOT,
    fs: handFs,
    now,
    limit: () => 1000,
  });
  assert.equal((await edited.status()).chars, 302);
  assert.deepEqual((await edited.status()).by, { other: 302 });
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
});

test('budget: characters given back come off the day and the file; a day that is over keeps them', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  const day = await budget.reserve(80);
  assert.equal(day, localDay(now()));
  assert.equal(await budget.reserve(30), false);
  assert.equal(await budget.refund(80, day), true);
  assert.deepEqual(await budget.status(), {
    day,
    chars: 0,
    limit: 100,
    by: {},
  });
  assert.deepEqual(await savedTotal(fs), { day, chars: 0 });
  assert.ok(await budget.reserve(100), 'the whole ceiling again');
  assert.equal(await budget.refund(500, day), true, 'never below zero');
  assert.equal((await budget.status()).chars, 0);
  // Counted before midnight, refused after it: the new day is not touched.
  now.advance(24 * 3600 * 1000);
  assert.ok(await budget.reserve(50));
  assert.equal(await budget.refund(50, day), false);
  assert.equal((await budget.status()).chars, 50);
});

test('budget: a clock set back a day and forward again is one ceiling, not three', async () => {
  // Attack finding: 11-30, then 11-29, then 11-30 again gave 3000 characters
  // on one calendar day against a ceiling of 1000.
  const fs = memoryFs();
  let t = new Date(2026, 10, 30, 12).getTime();
  const now = () => t;
  const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 1000 });
  const spend = async (target = budget) => {
    let sent = 0;
    for (let i = 0; i < 12; i++) if (await target.reserve(100)) sent += 100;
    return sent;
  };
  assert.equal(await spend(), 1000);
  t = new Date(2026, 10, 29, 12).getTime();
  assert.equal(await spend(), 0, 'an earlier day counts against the later');
  assert.equal((await budget.status()).day, '2026-11-30');
  // A server started while the clock is back reads the later day too.
  const restarted = createVoiceBudget({
    dir: ROOT,
    fs,
    now,
    limit: () => 1000,
  });
  assert.equal(await spend(restarted), 0);
  t = new Date(2026, 10, 30, 13).getTime();
  assert.equal(await spend(), 0);
  t = new Date(2026, 11, 1, 9).getTime();
  assert.equal(await spend(), 1000, 'the next day is a fresh ceiling');
  assert.deepEqual(await savedTotal(fs), { day: '2026-12-01', chars: 1000 });
});

test('budget: at most 20 vendor requests a minute', () => {
  const now = fakeClock();
  const budget = createVoiceBudget({ dir: null, fs: null, now });
  for (let i = 0; i < 20; i++)
    assert.equal(budget.takeRequest(), true, `request ${i}`);
  assert.equal(budget.takeRequest(), false);
  now.advance(59_999);
  assert.equal(budget.takeRequest(), false);
  now.advance(1);
  assert.equal(budget.takeRequest(), true, 'the oldest left the window');
});

test('JARVIS_VOICE_DAILY_CHARS: default 20000, 0 means none, unreadable means the default', () => {
  assert.equal(resolveDailyChars(undefined), 20000);
  assert.equal(resolveDailyChars(''), 20000);
  assert.equal(resolveDailyChars('5000'), 5000);
  assert.equal(resolveDailyChars(' 0 '), 0);
  assert.equal(resolveDailyChars('20k'), 20000);
  assert.equal(resolveDailyChars('-5'), 20000);
});

// The JARVIS session's review, finding 1 (2026-11-30): a budget.json that
// could not be read counted as a day at zero, so a corrupt file on a day
// that had reached the ceiling let the next request through.
const BUDGET_FILE = `${ROOT}/budget.json`;
const asideFiles = (fs) =>
  [...fs.files.keys()].filter((name) =>
    /^budget\.unreadable-[^/]+\.json$/.test(path.basename(name)),
  );

test('budget: a write is whole or not at all; a failed one leaves the last whole file and no temporary', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const lines = [];
  const budget = createVoiceBudget({
    dir: ROOT,
    fs,
    now,
    limit: () => 100,
    warn: (line) => lines.push(line),
  });
  assert.ok(await budget.reserve(40));
  // The budget's own part file is the only file it writes.
  const [part] = (await savedLedger(fs, ROOT)).parts;
  const PART_FILE = `${ROOT}/parts/${part}`;
  const whole = fs.files.get(PART_FILE).toString();
  assert.deepEqual(JSON.parse(whole), {
    day: localDay(now()),
    chars: 40,
    name: 'other',
  });
  // Every save writes a temporary in the same folder, then renames it.
  for (const [op, target, to] of fs.writes) {
    if (op === 'writeFile') {
      assert.notEqual(target, PART_FILE, 'never written in place');
      assert.equal(path.dirname(target), `${ROOT}/parts`);
    }
    if (op === 'rename') assert.equal(to, PART_FILE);
  }
  assert.equal(fs.files.has(BUDGET_FILE), false, 'the old file is not made');
  // The disk fills in the middle of the next save.
  const writeFile = fs.writeFile;
  fs.writeFile = async (target, data) => {
    await writeFile(target, String(data).slice(0, 7));
    throw Object.assign(new Error('disk full at /secret/path'), {
      code: 'ENOSPC',
    });
  };
  // Fail closed: a count the file does not hold is not counted at all. A
  // save that fails is a blip, never the day's end: null, not false.
  assert.strictEqual(await budget.reserve(10), null, 'refused, not counted');
  assert.equal(fs.files.get(PART_FILE).toString(), whole);
  assert.deepEqual([...fs.files.keys()], [PART_FILE], 'no temporary left');
  assert.deepEqual(lines, ['[jarvis] could not save the voice budget: ENOSPC']);
  // A rename that fails leaves the last whole file too.
  fs.writeFile = writeFile;
  const rename = fs.rename;
  fs.rename = async () => {
    throw Object.assign(new Error('rename'), { code: 'EXDEV' });
  };
  assert.strictEqual(await budget.reserve(10), null);
  assert.equal(fs.files.get(PART_FILE).toString(), whole);
  assert.deepEqual([...fs.files.keys()], [PART_FILE], 'no temporary left');
  assert.equal(
    (await budget.status()).chars,
    40,
    'memory holds what disk holds',
  );
  // Once the disk takes writes again, counting goes on from the file.
  fs.rename = rename;
  assert.ok(await budget.reserve(10));
  assert.equal((await savedTotal(fs)).chars, 50);
});

test('budget: a folder that cannot be written refuses instead of counting in memory, so a restart cannot reopen the day', async () => {
  // The breaker's case: 50 saved, the folder turns read-only, A spends 40
  // and 10, B (a restart) spends 45: 145 against 100 before this fix.
  const fs = memoryFs();
  const now = fakeClock();
  const today = localDay(now());
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(BUDGET_FILE, JSON.stringify({ day: today, chars: 50 }));
  const readOnly = () => {
    throw Object.assign(new Error('read-only'), { code: 'EACCES' });
  };
  fs.writeFile = async () => readOnly();
  const lines = [];
  const make = () =>
    createVoiceBudget({
      dir: ROOT,
      fs,
      now,
      limit: () => 100,
      warn: (line) => lines.push(line),
    });
  // Refused, never counted; a save that fails is answered as a blip (null),
  // not as the day's end (false).
  const a = make();
  assert.strictEqual(await a.reserve(40), null);
  assert.strictEqual(await a.reserve(10), null);
  const b = make();
  assert.strictEqual(await b.reserve(45), null);
  assert.equal((await b.status()).chars, 50);
  assert.equal((await a.status()).chars, 50);
  assert.ok(
    lines.every((line) => line.endsWith(': EACCES')),
    String(lines),
  );
});

test('budget: when the closed day cannot be written, the bad file stays in place and a restart still finds the day closed', async () => {
  // The breaker's ENOSPC case: before this fix the bad file was moved aside
  // first, the marker failed, and a restart opened the day at 0.
  const fs = memoryFs();
  const now = fakeClock();
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(BUDGET_FILE, '{"day":');
  const writeFile = fs.writeFile;
  fs.writeFile = async () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  };
  const lines = [];
  const a = createVoiceBudget({
    dir: ROOT,
    fs,
    now,
    limit: () => 100,
    warn: (line) => lines.push(line),
  });
  assert.equal(await a.reserve(10), false);
  assert.equal(fs.files.get(BUDGET_FILE).toString(), '{"day":');
  assert.deepEqual([...fs.files.keys()], [BUDGET_FILE]);
  assert.ok(lines[0].includes('left in place (ENOSPC)'), lines[0]);
  const b = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.equal(await b.reserve(90), false, 'a restart finds the day closed');
  // Space again: the next closing keeps the bad file aside and the marker.
  fs.writeFile = writeFile;
  const c = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.equal(await c.reserve(1), false);
  assert.equal(asideFiles(fs).length, 1);
  assert.equal(JSON.parse(fs.files.get(BUDGET_FILE)).closed, true);
});

test('budget: at no step of a closing is budget.json missing', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(BUDGET_FILE, 'garbage');
  const seen = [];
  for (const name of ['writeFile', 'link', 'rename', 'unlink']) {
    const step = fs[name];
    fs[name] = async (...args) => {
      const result = await step(...args);
      seen.push([name, fs.files.has(BUDGET_FILE)]);
      return result;
    };
  }
  const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.equal(await budget.reserve(1), false);
  assert.ok(seen.length >= 3, JSON.stringify(seen));
  assert.ok(
    seen.every(([, there]) => there),
    JSON.stringify(seen),
  );
  assert.equal(asideFiles(fs).length, 1);
  assert.equal(fs.files.get(asideFiles(fs)[0]).toString(), 'garbage');
});

test('budget: a file never counts less than its own total, whatever its parts say', async () => {
  const now = fakeClock();
  const today = localDay(now());
  const cases = [
    [{ day: today, chars: 99, by: {} }, 99],
    [{ day: today, chars: 99, by: { 'other-1': '99' } }, 99],
    [{ day: today, chars: 99, by: { 'other-1': -1 } }, 99],
    [{ day: today, chars: 99, by: { 'other-1': 1 } }, 99],
    [{ day: today, chars: 1e308, by: {} }, 1e308],
    [{ day: today, chars: 30, by: { 'other-1': 10, 'other-2': 20 } }, 30],
  ];
  for (const [content, counted] of cases) {
    const fs = memoryFs();
    await fs.mkdir(ROOT, { recursive: true });
    await fs.writeFile(BUDGET_FILE, JSON.stringify(content));
    const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
    const name = JSON.stringify(content);
    assert.equal((await budget.status()).chars, counted, name);
    assert.equal(await budget.reserve(10), counted + 10 <= 100 && today, name);
  }
  // A closed mark that is not exactly false keeps the day closed.
  for (const closed of ['true', 1, 'yes']) {
    const fs = memoryFs();
    await fs.mkdir(ROOT, { recursive: true });
    await fs.writeFile(
      BUDGET_FILE,
      JSON.stringify({ day: today, chars: 0, closed }),
    );
    const budget = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
    assert.equal(await budget.reserve(1), false, String(closed));
  }
});

test('budget: a missing file is a new day at 0; a file for another day is a new day at 0', async () => {
  const now = fakeClock();
  const missing = createVoiceBudget({
    dir: ROOT,
    fs: memoryFs(),
    now,
    limit: () => 100,
  });
  assert.equal((await missing.status()).chars, 0);
  assert.ok(await missing.reserve(100));
  const fs = memoryFs();
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(
    BUDGET_FILE,
    JSON.stringify({ day: localDay(now() - 24 * 3600 * 1000), chars: 100 }),
  );
  const yesterday = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 100 });
  assert.deepEqual(await yesterday.status(), {
    day: localDay(now()),
    chars: 0,
    limit: 100,
    by: {},
  });
  assert.ok(await yesterday.reserve(100));
  assert.deepEqual(asideFiles(fs), []);
});

// A file that cannot be read (EACCES and the like) no longer closes the day
// (2026-12-01): it refuses one request and changes nothing, which
// budget.test.mjs tests. Wrong content still closes it, as here.
test('budget: a file that is not a budget closes the day; it is kept aside and named once in the log', async () => {
  const today = localDay(fakeClock()());
  const cases = [
    ['cut short', `{"day":"${today}","chars":20`],
    ['not JSON', 'garbage-7f3a'],
    ['not an object', '[20000]'],
    ['null', 'null'],
    ['a number', '20000'],
    ['a count below zero', JSON.stringify({ day: today, chars: -5 })],
    ['a count as text', JSON.stringify({ day: today, chars: '20000' })],
    ['a count that is not finite', `{"day":"${today}","chars":1e999}`],
    ['no count', JSON.stringify({ day: today })],
    ['no day', JSON.stringify({ chars: 0 })],
  ];
  for (const [name, content] of cases) {
    const fs = memoryFs();
    const now = fakeClock();
    await fs.mkdir(ROOT, { recursive: true });
    await fs.writeFile(BUDGET_FILE, content);
    const lines = [];
    const budget = createVoiceBudget({
      dir: ROOT,
      fs,
      now,
      limit: () => 20000,
      warn: (line) => lines.push(line),
    });
    assert.equal(await budget.reserve(1), false, name);
    assert.equal(await budget.reserve(1), false, `${name}: stays closed`);
    assert.deepEqual(
      await budget.status(),
      { day: today, chars: 0, limit: 20000, by: {}, closed: true },
      name,
    );
    // The bad file is kept beside, as it was.
    const aside = asideFiles(fs);
    assert.equal(aside.length, 1, `${name}: ${[...fs.files.keys()]}`);
    assert.equal(path.dirname(aside[0]), ROOT);
    assert.equal(fs.files.get(aside[0]).toString(), content, name);
    // One line names the file and where it was kept, never its content.
    assert.equal(lines.length, 1, `${name}: ${lines}`);
    assert.ok(lines[0].startsWith('[jarvis] the voice budget'), lines[0]);
    assert.ok(lines[0].includes(BUDGET_FILE), lines[0]);
    assert.ok(lines[0].includes(path.basename(aside[0])), lines[0]);
    assert.ok(!lines[0].includes(content), `${name}: ${lines[0]}`);
    assert.ok(!/7f3a|20000|secret/.test(lines[0]), lines[0]);
    // A restart (or a second server) on the folder finds the day closed.
    const again = createVoiceBudget({ dir: ROOT, fs, now, limit: () => 20000 });
    assert.equal(await again.reserve(1), false, `${name}: after a restart`);
    assert.equal((await again.status()).closed, true, name);
    // Giving back does not open it.
    assert.equal(await budget.refund(1, today), false);
    assert.equal(await budget.reserve(1), false);
    // The next local day opens at zero for both.
    now.advance(24 * 3600 * 1000);
    assert.ok(await again.reserve(1), `${name}: the next day opens`);
    assert.ok(await budget.reserve(1), `${name}: the next day opens`);
    assert.deepEqual(await budget.status(), {
      day: localDay(now()),
      chars: 2,
      limit: 20000,
      // Two budgets without a server name: both parts count under "other".
      by: { other: 2 },
    });
    assert.equal(lines.length, 1, `${name}: one line only`);
  }
});

test('budget: when the bad file cannot be moved aside it is left untouched and the day stays closed', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(BUDGET_FILE, '{"day":');
  fs.rename = async () => {
    throw Object.assign(new Error('rename /secret'), { code: 'EPERM' });
  };
  const lines = [];
  const budget = createVoiceBudget({
    dir: ROOT,
    fs,
    now,
    limit: () => 100,
    warn: (line) => lines.push(line),
  });
  for (let i = 0; i < 3; i++) assert.equal(await budget.reserve(1), false);
  assert.equal(fs.files.get(BUDGET_FILE).toString(), '{"day":');
  assert.deepEqual([...fs.files.keys()], [BUDGET_FILE]);
  assert.equal(lines.length, 1, String(lines));
  assert.ok(lines[0].includes(BUDGET_FILE));
  assert.ok(lines[0].includes('EPERM'));
  assert.ok(!lines[0].includes('secret'));
});

test('budget: the minute slot a request took is given back when it sends nothing', () => {
  const now = fakeClock();
  const budget = createVoiceBudget({ dir: null, fs: null, now });
  for (let i = 0; i < 20; i++) assert.equal(budget.takeRequest(), true);
  assert.equal(budget.takeRequest(), false);
  budget.releaseRequest();
  assert.equal(budget.takeRequest(), true, 'a slot was given back');
  assert.equal(budget.takeRequest(), false);
  // Nothing taken, nothing given back.
  const fresh = createVoiceBudget({ dir: null, fs: null, now });
  fresh.releaseRequest();
  for (let i = 0; i < 20; i++) assert.equal(fresh.takeRequest(), true);
  assert.equal(fresh.takeRequest(), false);
});

// One part file per budget (2026-12-01): every part is a file of its own, so
// a bad part file closes the day for everyone on the folder, as the old file
// did.
const PARTS = `${ROOT}/parts`;
const partFiles = (fs) =>
  [...fs.files.keys()].filter((name) => path.dirname(name) === PARTS);

// As for budget.json, a part that cannot be read (EACCES and the like) no
// longer closes the day (2026-12-01; budget.test.mjs); wrong content does.
test('budget: a part file that is not a budget closes the day for every server; it is kept aside and named once in the log', async () => {
  const today = localDay(fakeClock()());
  const yesterday = localDay(fakeClock()() - 24 * 3600 * 1000);
  const cases = [
    ['not JSON', 'garbage-7f3a'],
    ['not a budget', JSON.stringify({ day: today, chars: '20000' })],
    ['a count below zero', JSON.stringify({ day: today, chars: -5 })],
    ['another day', JSON.stringify({ day: yesterday, chars: 7 })],
  ];
  for (const [name, content] of cases) {
    const fs = memoryFs();
    const now = fakeClock();
    const lines = [];
    const make = (serverName) =>
      createVoiceBudget({
        dir: ROOT,
        fs,
        now,
        serverName,
        limit: () => 20000,
        warn: (line) => lines.push(line),
      });
    const app = make('app');
    const jarvis = make('jarvis');
    assert.ok(await app.reserve(10), name);
    assert.ok(await jarvis.reserve(20), name);
    // The JARVIS server's part goes bad.
    const bad = partFiles(fs).find((file) => file.includes('.jarvis.'));
    await fs.writeFile(bad, content);
    assert.equal(await app.reserve(1), false, name);
    assert.equal(await app.reserve(1), false, `${name}: stays closed`);
    assert.equal((await app.status()).closed, true, name);
    // The closed mark is where every server looks, and carries no count.
    assert.deepEqual(JSON.parse(fs.files.get(BUDGET_FILE)), {
      day: today,
      chars: 0,
      closed: true,
    });
    // The bad file is kept beside, as it was, under an "unreadable" name.
    assert.equal(fs.files.has(bad), false, name);
    const aside = partFiles(fs).filter((file) =>
      path.basename(file).startsWith('unreadable-'),
    );
    assert.equal(aside.length, 1, `${name}: ${partFiles(fs)}`);
    assert.ok(aside[0].endsWith(path.basename(bad)), aside[0]);
    assert.equal(fs.files.get(aside[0]).toString(), content, name);
    // One line names the file and where it was kept, never its content.
    assert.equal(lines.length, 1, `${name}: ${lines}`);
    assert.ok(lines[0].startsWith('[jarvis] the voice budget file'), lines[0]);
    assert.ok(lines[0].includes(bad), lines[0]);
    assert.ok(lines[0].includes(path.basename(aside[0])), lines[0]);
    assert.ok(!/7f3a|20000/.test(lines[0]), lines[0]);
    // The other server and a restart find the day closed.
    assert.equal(await jarvis.reserve(1), false, `${name}: the other server`);
    const again = make('app');
    assert.equal(await again.reserve(1), false, `${name}: after a restart`);
    // The next local day opens at zero for all.
    now.advance(24 * 3600 * 1000);
    assert.ok(await app.reserve(3), `${name}: the next day opens`);
    assert.ok(await jarvis.reserve(4), `${name}: the next day opens`);
    assert.deepEqual((await app.status()).by, { app: 3, jarvis: 4 });
    assert.equal(lines.length, 1, `${name}: one line only`);
  }
});

test('budget: when a bad part file cannot be moved aside the closed mark still closes the day; without the mark the part keeps it closed', async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const lines = [];
  const make = () =>
    createVoiceBudget({
      dir: ROOT,
      fs,
      now,
      limit: () => 100,
      warn: (line) => lines.push(line),
    });
  const a = make();
  const b = make();
  assert.ok(await b.reserve(5));
  const [bad] = partFiles(fs);
  await fs.writeFile(bad, '{"day":');
  // Renames fail from here: neither the mark nor the move can be made.
  fs.rename = async () => {
    throw Object.assign(new Error('rename /secret'), { code: 'EPERM' });
  };
  for (let i = 0; i < 3; i++) assert.equal(await a.reserve(1), false);
  assert.equal(fs.files.get(bad).toString(), '{"day":', 'left in place');
  assert.equal(fs.files.has(BUDGET_FILE), false);
  assert.equal(lines.length, 1, String(lines));
  assert.ok(lines[0].includes('left in place (EPERM)'), lines[0]);
  assert.ok(!lines[0].includes('secret'));
  // A restart finds the bad part and the day closed.
  assert.equal(await make().reserve(1), false);
});

test('budget: more than 1024 part files for one day close the day; 1024 do not', async () => {
  // Every start that spends adds a part file, so the cap is far above a day
  // of restarts; it guards against a runaway folder, not against money.
  assert.equal(MAX_PARTS, 1024);
  const now = fakeClock();
  const today = localDay(now());
  for (const [count, open] of [
    [MAX_PARTS, true],
    [MAX_PARTS + 1, false],
  ]) {
    const fs = memoryFs();
    await fs.mkdir(PARTS, { recursive: true });
    for (let i = 0; i < count; i++)
      await fs.writeFile(
        `${PARTS}/${today}.other.${i}-1-1.json`,
        JSON.stringify({ day: today, chars: 0, name: 'other' }),
      );
    const lines = [];
    const budget = createVoiceBudget({
      dir: ROOT,
      fs,
      now,
      limit: () => 100,
      warn: (line) => lines.push(line),
    });
    assert.equal(Boolean(await budget.reserve(1)), open, String(count));
    if (open) continue;
    assert.equal(JSON.parse(fs.files.get(BUDGET_FILE)).closed, true);
    assert.equal(lines.length, 1, String(lines));
    assert.ok(lines[0].includes(`the voice budget folder ${PARTS}`), lines[0]);
    assert.ok(lines[0].includes('more than 1024 parts'), lines[0]);
  }
});

// Since 2026-12-01 a budget removes only its own files (its name in the
// file's name) and keeps its own part files for KEEP_DAYS (7) days; this test
// moved from "the next day" to eight days later, and the other server's old
// part now stays instead of being removed (budget.test.mjs has the rest).
test("budget: its own part files more than a week old go at the first count of a day, another server's stay; one that will not go is left and never counted", async () => {
  const fs = memoryFs();
  const now = fakeClock();
  const make = (serverName) =>
    createVoiceBudget({ dir: ROOT, fs, now, serverName, limit: () => 100 });
  const app = make('app');
  const jarvis = make('jarvis');
  assert.ok(await app.reserve(40));
  assert.ok(await jarvis.reserve(50));
  // A temporary left by a process that stopped in the middle of a save.
  const own = partFiles(fs).find((file) => file.includes('.app.'));
  const others = partFiles(fs).find((file) => file.includes('.jarvis.'));
  await fs.writeFile(`${own}.999.1.tmp`, '{"day":');
  // A file in parts/ that is not a part is never read or removed.
  await fs.writeFile(`${PARTS}/notes.txt`, 'kept');
  assert.equal(partFiles(fs).length, 4);
  now.advance(8 * 24 * 3600 * 1000);
  // Reading the new day removes nothing; the first count does.
  assert.equal((await app.status()).chars, 0);
  assert.equal(partFiles(fs).length, 4);
  const unlink = fs.unlink;
  const tried = [];
  fs.unlink = async (target) => {
    tried.push(target);
    if (target === own)
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return unlink(target);
  };
  assert.ok(await app.reserve(10));
  assert.deepEqual(
    tried.sort(),
    [own, `${own}.999.1.tmp`].sort(),
    'only its own old files are tried; the failure to remove one is ignored',
  );
  const left = partFiles(fs);
  assert.equal(left.length, 4, String(left));
  assert.ok(left.includes(`${PARTS}/notes.txt`));
  assert.ok(left.includes(own), 'the one that will not go is left');
  assert.ok(left.includes(others), "the other server's part stays");
  assert.ok(!left.includes(`${own}.999.1.tmp`));
  assert.deepEqual(await app.status(), {
    day: localDay(now()),
    chars: 10,
    limit: 100,
    by: { app: 10 },
  });
});
