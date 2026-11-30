import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  _resetRateBudgetMemoryForTest,
  createRateBudgets,
} from '../../server/providers/cctv/rateBudget.js';
import { CCTV_RATE_BUDGETS } from '../../server/providers/cctv/constants.js';

const moduleUrl = new URL(
  '../../server/providers/cctv/rateBudget.js',
  import.meta.url,
).href;
const X = { x: { limit: 3, windowMs: 60_000 } };

/** A fresh directory under the OS temp root, removed after the test. */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Budgets on a fake clock whose `sleep` advances the clock and records. */
function harness(options = {}) {
  const clock = { t: 1_000_000 };
  const slept = [];
  const warnings = [];
  const budgets = createRateBudgets({
    budgets: X,
    now: () => clock.t,
    sleep: async (ms) => {
      slept.push(ms);
      clock.t += ms;
    },
    warn: (...args) => warnings.push(args.join(' ')),
    ...options,
  });
  return { budgets, clock, slept, warnings };
}

/** Start a child Node process running one ES module script. */
function startModule(script) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  const waiters = [];
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    const parts = stdout.split('\n');
    stdout = parts.pop();
    for (const line of parts) {
      lines.push(line);
      for (const waiter of [...waiters]) {
        if (!line.startsWith(waiter.prefix)) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return {
    child,
    waitFor(prefix, timeoutMs = 5000) {
      const existing = lines.find((line) => line.startsWith(prefix));
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { prefix, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(
            new Error(
              `timed out waiting for ${prefix}; stderr: ${stderr.trim()}`,
            ),
          );
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    exited: new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }),
  };
}

/** A child that holds BEGIN IMMEDIATE on the lock file until it is killed. */
function holderScript(lockFile) {
  return `
    const emit = process.emitWarning;
    process.emitWarning = () => {};
    const { DatabaseSync } = await import('node:sqlite');
    process.emitWarning = emit;
    const database = new DatabaseSync(${JSON.stringify(lockFile)});
    database.exec('BEGIN IMMEDIATE');
    process.stdout.write('LOCKED\\n');
    process.stdin.resume();
  `;
}

test('a budget admits its limit inside one window and refuses the next call', async () => {
  const { budgets } = harness();
  for (let i = 0; i < 3; i += 1)
    assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
  assert.deepEqual(await budgets.acquire('x'), {
    ok: false,
    reason: 'budget',
    retryAfterMs: 60000,
  });
});

test('the window slides', async () => {
  const { budgets, clock } = harness();
  await budgets.acquire('x');
  clock.t = 1_000_000 + 10_000;
  await budgets.acquire('x');
  clock.t = 1_000_000 + 20_000;
  await budgets.acquire('x');
  clock.t = 1_000_000 + 59_999;
  assert.deepEqual(await budgets.acquire('x'), {
    ok: false,
    reason: 'budget',
    retryAfterMs: 1,
  });
  clock.t = 1_000_000 + 60_000;
  assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
});

test('a caller that may wait is admitted when the oldest call leaves the window', async () => {
  const one = { x: { limit: 1, windowMs: 60_000 } };
  const a = harness({ budgets: one });
  await a.budgets.acquire('x');
  assert.deepEqual(await a.budgets.acquire('x', { maxWaitMs: 60000 }), {
    ok: true,
    waitedMs: 60000,
  });
  assert.deepEqual(a.slept, [60000]);

  const b = harness({ budgets: one });
  await b.budgets.acquire('x');
  const refused = await b.budgets.acquire('x', { maxWaitMs: 59999 });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'budget');
  assert.deepEqual(b.slept, []);
});

test('an unknown budget name is a programming error', async () => {
  await assert.rejects(
    harness().budgets.acquire('nope'),
    /Unknown rate budget: nope/,
  );
  await assert.rejects(harness().budgets.acquire('nope'), RangeError);
  await assert.rejects(
    harness().budgets.touch('Bad Scope', 'k', 1000),
    RangeError,
  );
});

test('a malformed budget definition is refused, never spun on or waved through', async () => {
  for (const definition of [
    { limit: 0, windowMs: 60_000 },
    { limit: 1.5, windowMs: 60_000 },
    { windowMs: 60_000 },
    { limit: 3 },
    { limit: 3, windowMs: 0 },
    { limit: 3, windowMs: Infinity },
  ]) {
    const b = harness({ budgets: { z: definition } });
    await assert.rejects(
      b.budgets.acquire('z', { maxWaitMs: 120_000 }),
      RangeError,
      JSON.stringify(definition),
    );
    assert.deepEqual(b.slept, []);
  }
});

test('window state survives a restart', async (t) => {
  const dir = tempDir(t);
  const a = harness({ dir });
  assert.equal(a.budgets.persistent, true);
  assert.equal((await a.budgets.acquire('x')).ok, true);
  assert.equal((await a.budgets.acquire('x')).ok, true);
  _resetRateBudgetMemoryForTest();
  const b = harness({ dir });
  assert.equal((await b.budgets.acquire('x')).ok, true);
  assert.equal((await b.budgets.acquire('x')).ok, false);
  const file = JSON.parse(
    fs.readFileSync(path.join(dir, 'budget-x.json'), 'utf8'),
  );
  assert.equal(file.v, 1);
  assert.equal(file.name, 'x');
  assert.equal(file.windowMs, 60000);
  assert.equal(file.stamps.length, 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'budget-x.json',
    'rate-state.lock.sqlite',
  ]);
  assert.deepEqual(a.warnings, []);
  assert.deepEqual(b.warnings, []);
});

test('concurrent calls in one process never exceed the limit', async (t) => {
  const dir = tempDir(t);
  const { budgets } = harness({ dir });
  const results = await Promise.all(
    Array.from({ length: 10 }, () => budgets.acquire('x')),
  );
  assert.equal(results.filter((result) => result.ok).length, 3);
});

test("another process's calls count", async (t) => {
  const dir = tempDir(t);
  const child = startModule(`
    const { createRateBudgets } = await import(${JSON.stringify(moduleUrl)});
    const budgets = createRateBudgets({
      budgets: { x: { limit: 3, windowMs: 60000 } },
      dir: ${JSON.stringify(dir)},
      now: () => 1000000,
    });
    const a = await budgets.acquire('x');
    const b = await budgets.acquire('x');
    process.stdout.write('DONE:' + JSON.stringify([a.ok, b.ok]) + '\\n');
  `);
  t.after(() => child.child.kill('SIGKILL'));
  assert.equal(await child.waitFor('DONE:'), 'DONE:[true,true]');
  await child.exited;
  const { budgets } = harness({ dir });
  assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
  assert.equal((await budgets.acquire('x')).ok, false);
});

test('a lock held by another process means refusal, never admission, and a dead holder frees it', async (t) => {
  const dir = tempDir(t);
  const holder = startModule(
    holderScript(path.join(dir, 'rate-state.lock.sqlite')),
  );
  t.after(() => holder.child.kill('SIGKILL'));
  await holder.waitFor('LOCKED');

  const { budgets, warnings } = harness({
    dir,
    lockWaitMs: 200,
    lockRetryMs: 20,
  });
  let timerFired = false;
  setTimeout(() => {
    timerFired = true;
  }, 20);
  assert.deepEqual(await budgets.acquire('x'), {
    ok: false,
    reason: 'lock',
    retryAfterMs: 1000,
  });
  assert.equal(timerFired, true, 'the lock wait must not block the loop');
  assert.deepEqual(await budgets.touch('ottawa-frames', '16', 60000), {
    ok: false,
    reason: 'lock',
    retryAfterMs: 1000,
  });
  assert.deepEqual(warnings, []);
  assert.equal(fs.existsSync(path.join(dir, 'budget-x.json')), false);

  holder.child.kill('SIGKILL');
  await holder.exited;
  assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
});

test('an unusable directory degrades to memory with one warning and still enforces the limit', async (t) => {
  const parent = tempDir(t);
  const dir = path.join(parent, 'not-a-directory');
  fs.writeFileSync(dir, 'a regular file');
  const a = harness({ dir });
  for (let i = 0; i < 3; i += 1)
    assert.equal((await a.budgets.acquire('x')).ok, true);
  assert.equal((await a.budgets.acquire('x')).reason, 'budget');
  assert.equal(a.warnings.length, 1);
  assert.match(a.warnings[0], /rate budget state is not persistent/);

  const b = harness({ dir });
  assert.equal((await b.budgets.acquire('x')).reason, 'budget');
  assert.deepEqual(b.warnings, []);
});

test('a failed read never lowers the count', async (t) => {
  const dir = tempDir(t);
  const { budgets } = harness({ dir });
  for (let i = 0; i < 3; i += 1)
    assert.equal((await budgets.acquire('x')).ok, true);
  fs.rmSync(path.join(dir, 'budget-x.json'));
  assert.equal((await budgets.acquire('x')).reason, 'budget');
});

test('timestamps from the future are dropped', async (t) => {
  const dir = tempDir(t);
  const future = 1_000_000 + 600_000;
  fs.writeFileSync(
    path.join(dir, 'budget-x.json'),
    JSON.stringify({
      v: 1,
      name: 'x',
      windowMs: 60000,
      stamps: [future, future, future],
    }),
  );
  const { budgets } = harness({ dir });
  assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
});

test('a corrupt state file is replaced', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'budget-x.json');
  fs.writeFileSync(file, 'not json');
  const { budgets, warnings } = harness({ dir });
  assert.deepEqual(await budgets.acquire('x'), { ok: true, waitedMs: 0 });
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.v, 1);
  assert.equal(parsed.stamps.length, 1);
  assert.deepEqual(warnings, []);
});

test('touch admits one call per key per interval and persists it', async (t) => {
  const dir = tempDir(t);
  const { budgets, clock } = harness({ dir });
  assert.deepEqual(await budgets.touch('ottawa-frames', '16', 60000), {
    ok: true,
  });
  clock.t = 1_000_000 + 59_999;
  assert.deepEqual(await budgets.touch('ottawa-frames', '16', 60000), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 1,
  });
  assert.deepEqual(await budgets.touch('ottawa-frames', '17', 60000), {
    ok: true,
  });
  clock.t = 1_000_000 + 60_000;
  assert.deepEqual(await budgets.touch('ottawa-frames', '16', 60000), {
    ok: true,
  });

  _resetRateBudgetMemoryForTest();
  const fresh = harness({ dir });
  fresh.clock.t = 1_000_000 + 60_000 + 30_000;
  assert.deepEqual(await fresh.budgets.touch('ottawa-frames', '16', 60000), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 30000,
  });
});

test('touch works in memory too', async () => {
  const a = harness({ dir: null });
  assert.equal(a.budgets.persistent, false);
  assert.deepEqual(await a.budgets.touch('ottawa-frames', '1', 60000), {
    ok: true,
  });
  a.clock.t += 1000;
  assert.equal(
    (await a.budgets.touch('ottawa-frames', '1', 60000)).reason,
    'floor',
  );
  const b = harness({ dir: null });
  assert.deepEqual(await b.budgets.touch('ottawa-frames', '1', 60000), {
    ok: true,
  });
  for (let i = 0; i < 3; i += 1)
    assert.equal((await a.budgets.acquire('x')).ok, true);
  assert.equal((await b.budgets.acquire('x')).ok, true);
});

test('a floor further away than its interval waits one interval at most', async (t) => {
  // A clock set back, or a state file holding a time far ahead: a real
  // floor is never further away than its own interval.
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets } = harness({ dir });
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
  _resetRateBudgetMemoryForTest();
  const back = harness({ dir });
  back.clock.t = 1_000_000 - 3_600_000;
  assert.deepEqual(
    await back.budgets.touch('ottawa-frames', 'ottawa-16', 61500),
    { ok: false, reason: 'floor', retryAfterMs: 61500 },
  );
  back.clock.t += 61_499;
  assert.deepEqual(
    await back.budgets.touch('ottawa-frames', 'ottawa-16', 61500),
    { ok: false, reason: 'floor', retryAfterMs: 1 },
  );
  back.clock.t += 1;
  assert.deepEqual(
    await back.budgets.touch('ottawa-frames', 'ottawa-16', 61500),
    { ok: true },
  );

  const file = path.join(dir, 'floor-ottawa-frames.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      v: 1,
      scope: 'ottawa-frames',
      next: { 'ottawa-17': back.clock.t + 1e12 },
    }),
  );
  _resetRateBudgetMemoryForTest();
  const ahead = harness({ dir });
  ahead.clock.t = back.clock.t;
  assert.deepEqual(
    await ahead.budgets.touch('ottawa-frames', 'ottawa-17', 61500),
    { ok: false, reason: 'floor', retryAfterMs: 61500 },
  );
  _resetRateBudgetMemoryForTest();
  const restarted = harness({ dir });
  restarted.clock.t = ahead.clock.t + 61_500;
  assert.deepEqual(
    await restarted.budgets.touch('ottawa-frames', 'ottawa-17', 61500),
    { ok: true },
  );
});

test('expired floor entries are pruned', async (t) => {
  const dir = tempDir(t);
  const { budgets, clock } = harness({ dir });
  for (const key of ['a', 'b', 'c'])
    assert.equal((await budgets.touch('ottawa-frames', key, 60000)).ok, true);
  clock.t += 120_000;
  assert.equal((await budgets.touch('ottawa-frames', 'd', 60000)).ok, true);
  const file = JSON.parse(
    fs.readFileSync(path.join(dir, 'floor-ottawa-frames.json'), 'utf8'),
  );
  assert.equal(file.v, 1);
  assert.equal(file.scope, 'ottawa-frames');
  assert.deepEqual(Object.keys(file.next), ['d']);
});

/** The saved floor of `key` in `dir`'s floor-ottawa-frames.json. */
function savedFloor(dir, key) {
  const file = JSON.parse(
    fs.readFileSync(path.join(dir, 'floor-ottawa-frames.json'), 'utf8'),
  );
  return Object.hasOwn(file.next, key) ? file.next[key] : undefined;
}

test('extend moves a floor later and never earlier', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock } = harness({ dir });
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
  // A request that ended 0.3 s after the stamp: the stamp is later already.
  clock.t = 1_000_300;
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', 1_060_800, 61500),
    { ok: true, at: 1_061_500 },
  );
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_061_500);
  // A request that ended 3 s after the stamp: 60.5 s after its end.
  clock.t = 1_003_000;
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', 1_063_500, 61500),
    { ok: true, at: 1_063_500 },
  );
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_063_500);
  // An earlier time, or no time, never moves it back.
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', 1_010_000, 61500),
    { ok: true, at: 1_063_500 },
  );
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', Number.NaN, 61500),
    { ok: true, at: 1_063_500 },
  );
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_063_500);
  clock.t = 1_063_499;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 1,
  });
  // A key with no floor gets one; a time already past stores nothing.
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-17', 1_064_499, 61500),
    { ok: true, at: 1_064_499 },
  );
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-18', 1_063_499, 61500),
    { ok: true, at: 0 },
  );
  assert.equal(savedFloor(dir, 'ottawa-17'), 1_064_499);
  assert.equal(savedFloor(dir, 'ottawa-18'), undefined);
});

test('extend never stores a floor further ahead than now plus its limit', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock } = harness({ dir });
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', clock.t + 1e12, 61500),
    { ok: true, at: 1_061_500 },
  );
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_061_500);

  // A floor already further ahead (a clock set back, a file holding a time
  // far ahead) ends one limit from now, as touch makes it.
  fs.writeFileSync(
    path.join(dir, 'floor-ottawa-frames.json'),
    JSON.stringify({
      v: 1,
      scope: 'ottawa-frames',
      next: { 'ottawa-17': clock.t + 1e12 },
    }),
  );
  _resetRateBudgetMemoryForTest();
  const ahead = harness({ dir });
  assert.deepEqual(
    await ahead.budgets.extend('ottawa-frames', 'ottawa-17', 1_001_000, 61500),
    { ok: true, at: 1_061_500 },
  );
  assert.equal(savedFloor(dir, 'ottawa-17'), 1_061_500);
  assert.deepEqual(
    await ahead.budgets.touch('ottawa-frames', 'ottawa-17', 61500),
    { ok: false, reason: 'floor', retryAfterMs: 61500 },
  );
});

test('another process sees an extended floor and its touch waits for it', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const child = startModule(`
    const { createRateBudgets } = await import(${JSON.stringify(moduleUrl)});
    let t = 1000000;
    const budgets = createRateBudgets({
      dir: ${JSON.stringify(dir)},
      now: () => t,
    });
    const stamp = await budgets.touch('ottawa-frames', 'ottawa-16', 61500);
    t = 1003000;
    const moved = await budgets.extend(
      'ottawa-frames',
      'ottawa-16',
      1063500,
      61500,
    );
    process.stdout.write('DONE:' + JSON.stringify([stamp, moved]) + '\\n');
  `);
  t.after(() => child.child.kill('SIGKILL'));
  assert.equal(
    await child.waitFor('DONE:'),
    'DONE:[{"ok":true},{"ok":true,"at":1063500}]',
  );
  await child.exited;
  const { budgets, clock } = harness({ dir });
  // 61.5 s after the stamp: the stamp alone would admit this call.
  clock.t = 1_061_500;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 2000,
  });
  clock.t = 1_063_499;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 1,
  });
  _resetRateBudgetMemoryForTest();
  const second = harness({ dir });
  second.clock.t = 1_063_499;
  assert.equal(
    (await second.budgets.touch('ottawa-frames', 'ottawa-16', 61500)).reason,
    'floor',
  );
  second.clock.t = 1_063_500;
  assert.deepEqual(
    await second.budgets.touch('ottawa-frames', 'ottawa-16', 61500),
    { ok: true },
  );
});

test('extend works in memory too, also when the directory is unusable', async (t) => {
  t.after(() => _resetRateBudgetMemoryForTest());
  const a = harness({ dir: null });
  assert.deepEqual(await a.budgets.touch('ottawa-frames', '1', 61500), {
    ok: true,
  });
  a.clock.t = 1_003_000;
  assert.deepEqual(
    await a.budgets.extend('ottawa-frames', '1', 1_063_500, 61500),
    { ok: true, at: 1_063_500 },
  );
  a.clock.t = 1_061_500;
  assert.deepEqual(await a.budgets.touch('ottawa-frames', '1', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 2000,
  });
  // Memory-only instances share nothing, as with touch.
  const b = harness({ dir: null });
  b.clock.t = 1_061_500;
  assert.deepEqual(await b.budgets.touch('ottawa-frames', '1', 61500), {
    ok: true,
  });

  const parent = tempDir(t);
  const dir = path.join(parent, 'not-a-directory');
  fs.writeFileSync(dir, 'a regular file');
  const c = harness({ dir });
  assert.deepEqual(await c.budgets.touch('ottawa-frames', '1', 61500), {
    ok: true,
  });
  c.clock.t = 1_003_000;
  assert.deepEqual(
    await c.budgets.extend('ottawa-frames', '1', 1_063_500, 61500),
    { ok: true, at: 1_063_500 },
  );
  c.clock.t = 1_061_500;
  assert.equal(
    (await c.budgets.touch('ottawa-frames', '1', 61500)).retryAfterMs,
    2000,
  );
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0], /rate budget state is not persistent/);
});

test('a held lock refuses extend as it refuses touch, and nothing moves', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock, warnings } = harness({
    dir,
    lockWaitMs: 200,
    lockRetryMs: 20,
  });
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
  const holder = startModule(
    holderScript(path.join(dir, 'rate-state.lock.sqlite')),
  );
  t.after(() => holder.child.kill('SIGKILL'));
  await holder.waitFor('LOCKED');
  clock.t = 1_003_000;
  assert.deepEqual(
    await budgets.extend('ottawa-frames', 'ottawa-16', 1_063_500, 61500),
    { ok: false, reason: 'lock', retryAfterMs: 1000 },
  );
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_061_500);
  assert.deepEqual(warnings, []);
  holder.child.kill('SIGKILL');
  await holder.exited;
  // Neither the file nor this process's memory moved.
  clock.t = 1_061_500;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
});

test('extend refuses a missing or unusable limit and moves nothing', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock } = harness({ dir });
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
  clock.t = 1_003_000;
  // Without a usable limit the cap would cut the floor to now: earlier.
  for (const limit of [undefined, null, 0, -1, Number.NaN, Infinity, 'soon']) {
    await assert.rejects(
      budgets.extend('ottawa-frames', 'ottawa-16', 1_063_500, limit),
      { name: 'RangeError', message: `Invalid rate floor limit: ${limit}` },
    );
  }
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_061_500);
  clock.t = 1_061_499;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 1,
  });
});

test('extend checks its scope and key as touch does', async () => {
  const { budgets, clock } = harness();
  for (const scope of ['Bad Scope', '', 'x'.repeat(41), 7, undefined]) {
    await assert.rejects(budgets.touch(scope, 'k', 61500), {
      name: 'RangeError',
      message: `Invalid rate floor scope: ${scope}`,
    });
    await assert.rejects(budgets.extend(scope, 'k', clock.t + 1000, 61500), {
      name: 'RangeError',
      message: `Invalid rate floor scope: ${scope}`,
    });
  }
  // Keys are cut to the same 120 characters.
  const long = 'k'.repeat(120);
  assert.deepEqual(
    await budgets.extend('ottawa-frames', `${long}-extended`, 1_030_000, 61500),
    { ok: true, at: 1_030_000 },
  );
  assert.deepEqual(
    await budgets.touch('ottawa-frames', `${long}-touched`, 61500),
    { ok: false, reason: 'floor', retryAfterMs: 30_000 },
  );
});

test('touch after an extended floor has passed stamps normally', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock } = harness({ dir });
  assert.equal(
    (await budgets.touch('ottawa-frames', 'ottawa-16', 61500)).ok,
    true,
  );
  clock.t = 1_003_000;
  assert.equal(
    (await budgets.extend('ottawa-frames', 'ottawa-16', 1_063_500, 61500)).at,
    1_063_500,
  );
  clock.t = 1_063_500;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: true,
  });
  assert.equal(savedFloor(dir, 'ottawa-16'), 1_063_500 + 61_500);
  clock.t = 1_063_500 + 61_499;
  assert.deepEqual(await budgets.touch('ottawa-frames', 'ottawa-16', 61500), {
    ok: false,
    reason: 'floor',
    retryAfterMs: 1,
  });
});

test('extend prunes expired floors and keeps at most 4096, as touch does', async (t) => {
  const dir = tempDir(t);
  t.after(() => _resetRateBudgetMemoryForTest());
  const { budgets, clock } = harness({ dir });
  for (const key of ['a', 'b', 'c'])
    assert.equal((await budgets.touch('ottawa-frames', key, 60000)).ok, true);
  clock.t += 120_000;
  assert.equal(
    (await budgets.extend('ottawa-frames', 'd', clock.t + 1000, 61500)).ok,
    true,
  );
  const pruned = JSON.parse(
    fs.readFileSync(path.join(dir, 'floor-ottawa-frames.json'), 'utf8'),
  );
  assert.equal(pruned.v, 1);
  assert.equal(pruned.scope, 'ottawa-frames');
  assert.deepEqual(Object.keys(pruned.next), ['d']);

  const next = {};
  for (let i = 0; i < 4096; i += 1) next[`k${i}`] = clock.t + 10_000 + i;
  fs.writeFileSync(
    path.join(dir, 'floor-ottawa-frames.json'),
    JSON.stringify({ v: 1, scope: 'ottawa-frames', next }),
  );
  _resetRateBudgetMemoryForTest();
  const full = harness({ dir });
  full.clock.t = clock.t;
  assert.deepEqual(
    await full.budgets.extend('ottawa-frames', 'new', clock.t + 60_000, 61500),
    { ok: true, at: clock.t + 60_000 },
  );
  const capped = JSON.parse(
    fs.readFileSync(path.join(dir, 'floor-ottawa-frames.json'), 'utf8'),
  );
  assert.equal(Object.keys(capped.next).length, 4096);
  assert.equal(Object.hasOwn(capped.next, 'k0'), false);
  assert.equal(capped.next.new, clock.t + 60_000);
});

test('snapshot reports usage', async () => {
  const { budgets } = harness();
  await budgets.acquire('x');
  await budgets.acquire('x');
  assert.deepEqual(await budgets.snapshot(), [
    { name: 'x', limit: 3, windowMs: 60000, used: 2 },
  ]);
});

test('construction and snapshot leave the directory alone', async (t) => {
  const parent = tempDir(t);
  const dir = path.join(parent, 'not-yet', 'cctv');
  const { budgets } = harness({ dir });
  assert.deepEqual(await budgets.snapshot(), [
    { name: 'x', limit: 3, windowMs: 60000, used: 0 },
  ]);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.existsSync(path.join(parent, 'not-yet')), false);
});

test('the camera budgets keep a margin under the provider limits', () => {
  assert.deepEqual(
    { ...CCTV_RATE_BUDGETS['ontario-511'] },
    { limit: 9, windowMs: 60000 },
  );
  assert.deepEqual(
    { ...CCTV_RATE_BUDGETS.tfl },
    { limit: 450, windowMs: 60000 },
  );
  assert.ok(CCTV_RATE_BUDGETS.ohgo.limit <= 25);
  assert.ok(Object.isFrozen(CCTV_RATE_BUDGETS));
});
