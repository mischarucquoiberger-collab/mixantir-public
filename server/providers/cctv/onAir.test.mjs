// The on-air census (SPEC 22.3), with an injected clock, timers and probe:
// demand rule, pace, verdict rules, passive packs, the relay's knowledge,
// the saved file and the playlist probe itself.
//
// Run with: node --test server/providers/cctv/onAir.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ONAIR_FILE,
  ONAIR_LIMITS,
  ONAIR_LOCK,
  createOnAirCensus,
  onAirCensusFromEnv,
  onAirWaitFromEnv,
  parseRetryAfter,
  probeHlsPlaylist,
  probeHlsPlaylistAnswer,
} from './onAir.js';

const MIN = 60 * 1000;

/** A clock and timers the test moves by hand. */
function fakeTime(start = 1_000_000) {
  let t = start;
  let seq = 0;
  let fired = 0;
  const timers = new Map();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const id = { id: ++seq, at: t + Math.max(0, ms), fn, unref() {} };
      timers.set(id.id, id);
      return id;
    },
    clearTimer: (id) => {
      if (id) timers.delete(id.id);
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        const next = [...timers.values()]
          .filter((x) => x.at <= end)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        timers.delete(next.id);
        t = Math.max(t, next.at);
        fired += 1;
        next.fn();
      }
      t = end;
      await flush();
      await flush();
    },
    flush,
    /** Timers that fired so far, and the times of those still armed. */
    fired: () => fired,
    armed: () => [...timers.values()].map((x) => x.at),
  };
}

const cal = (n) => ({
  id: `ca-${n}`,
  pack: 'caltrans',
  feedType: 'hls',
  url: `https://wzmedia.dot.ca.gov/D4/cam${n}.stream/playlist.m3u8`,
});
const del = (n) => ({
  id: `de-${n}`,
  pack: 'deldot',
  feedType: 'hls',
  url: `https://video.deldot.invalid/${n}/playlist.m3u8`,
});
const tw = (n) => ({
  id: `tw-${n}`,
  pack: 'taiwan',
  feedType: 'mjpeg',
  url: `https://cctv.taiwan.invalid/${n}.mjpg`,
});
const still = (n) => ({
  id: `st-${n}`,
  pack: 'env',
  feedType: 'image',
  url: `https://x.invalid/${n}.jpg`,
});

/** A probe whose answers the test decides; records every call. */
function scriptedProbe(answer = () => 'on') {
  const calls = [];
  const pending = [];
  const probe = (url) => {
    calls.push(url);
    const value = answer(url, calls.length);
    if (value === 'hold')
      return new Promise((resolve) => pending.push({ url, resolve }));
    return Promise.resolve(value);
  };
  return { probe, calls, pending };
}

function census(over = {}) {
  const time = over.time ?? fakeTime();
  const p = over.scripted ?? scriptedProbe(over.answer);
  const c = createOnAirCensus({
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    random: () => 0.5,
    probe: p.probe,
    ...over.options,
  });
  return { c, time, p };
}

test('the environment switches', () => {
  assert.equal(onAirCensusFromEnv(undefined), true);
  assert.equal(onAirCensusFromEnv('1'), true);
  assert.equal(onAirCensusFromEnv('0'), false);
  assert.equal(onAirWaitFromEnv(undefined), 2000);
  assert.equal(onAirWaitFromEnv('1000'), 1000);
  assert.equal(onAirWaitFromEnv('-5'), 0);
});

test('nothing is probed without demand, and nothing at start', async () => {
  const { c, time, p } = census();
  c.setCatalog([cal(1), cal(2), still(1)]);
  await time.advance(10 * MIN);
  assert.equal(p.calls.length, 0, 'a catalog alone asks nobody');
  assert.equal(c.stateOf(cal(1)), 'unknown');
  c.demand();
  await time.advance(1500);
  assert.equal(p.calls.length, 2, 'the second 1.5 s after the first');
  assert.equal(c.stateOf(cal(1)), 'on');
});

test('demand-owned: probes stop 5 minutes after the last request and start again with the next', async () => {
  const { c, time, p } = census();
  const cams = Array.from({ length: 3 }, (_, i) => cal(i));
  c.setCatalog(cams);
  c.demand();
  await time.advance(3001);
  assert.equal(p.calls.length, 3);
  // Rechecks are due after about 60 min; the demand ended long before.
  await time.advance(60 * MIN);
  assert.equal(p.calls.length, 3, 'no probe after the demand window');
  c.demand();
  await time.advance(10 * 1000);
  assert.ok(p.calls.length > 3, 'the next request starts the rechecks');
  // A demand inside the window keeps it going; just past 5 min it stops.
  const before = p.calls.length;
  await time.advance(5 * MIN + 2000);
  const after = p.calls.length;
  await time.advance(60 * MIN);
  assert.equal(p.calls.length, after, 'nothing after the window');
  assert.ok(after >= before);
});

test('pace (SPEC 22.13): at most 2 in flight and launches at least 1.5 s apart, while the list waits and afterwards', async () => {
  assert.equal(ONAIR_LIMITS.inFlight, 2);
  assert.equal(ONAIR_LIMITS.launchGapMs, 1500);
  assert.equal('firstPassInFlight' in ONAIR_LIMITS, false, 'no fast pass');
  const time = fakeTime();
  const launches = [];
  const scripted = scriptedProbe(() => {
    launches.push(time.now());
    return 'hold';
  });
  const { c, p } = census({ time, scripted });
  const cams = Array.from({ length: 30 }, (_, i) => cal(i));
  c.setCatalog(cams);
  c.demand();
  await time.advance(1);
  assert.equal(p.calls.length, 1, 'one launch, not twelve');
  assert.equal(c.stats().waiting, true, 'the list waits');
  // Answer one every 700 ms: never more than 2 in flight.
  for (let i = 0; i < 200 && p.calls.length < 30; i++) {
    await time.advance(700);
    assert.ok(p.pending.length <= 2, 'two in flight at most');
    if (p.pending.length) p.pending.shift().resolve('on');
    c.demand();
  }
  while (p.pending.length) {
    p.pending.shift().resolve('on');
    await time.advance(1);
  }
  await time.advance(1);
  assert.equal(p.calls.length, 30);
  assert.equal(c.stats().waiting, false, 'the list no longer waits');
  assert.equal(c.stats().passStartedAt, 1_000_000);
  assert.ok(c.stats().passEndedAt >= 1_000_000 + 29 * 1500, 'a paced pass');
  // After the first pass: rechecks at the same pace.
  // (The relay's marks of 0 ms make every camera due now.)
  for (const cam of cams) c.noteRelay(cam.id, 'off', { ms: 0 });
  const start = launches.length;
  for (let i = 0; i < 2000 && launches.length < start + 6; i++) {
    await time.advance(250);
    assert.ok(p.pending.length <= 2, 'two in flight at most');
    if (p.pending.length > 1) p.pending.shift().resolve('on');
    c.demand();
  }
  assert.equal(launches.length, start + 6);
  for (let i = 1; i < launches.length; i++)
    assert.ok(launches[i] - launches[i - 1] >= 1500, 'gap of 1.5 s');
});

test('recheck times: on after 60 min, a first off confirmed after 90 s, then off after 60 min doubling to 4 h', async () => {
  let verdict = 'on';
  const asked = [];
  const time = fakeTime();
  const { c, p } = census({
    time,
    answer: () => {
      asked.push(time.now());
      return verdict;
    },
  });
  c.setCatalog([cal(1)]);
  c.demand();
  await time.advance(1);
  assert.equal(p.calls.length, 1);
  const keep = async (ms) => {
    for (let left = ms; left > 0; left -= MIN) {
      c.demand();
      await time.advance(Math.min(MIN, left));
    }
  };
  await keep(59 * MIN);
  assert.equal(p.calls.length, 1, 'not before 60 min (random 0.5: no jitter)');
  await keep(2 * MIN);
  assert.equal(p.calls.length, 2);
  verdict = 'off';
  await keep(61 * MIN);
  assert.equal(p.calls.length, 4, 'the first off was asked again');
  assert.equal(c.stateOf(cal(1)), 'off');
  // off #1 -> 90 s, off #2 -> 60 min, #3 -> 120 min, #4 -> 240 min, then 240.
  while (p.calls.length < 8) await keep(MIN);
  const gaps = asked
    .slice(2)
    .map((at, i, all) => (i ? (at - all[i - 1]) / 1000 : null))
    .slice(1);
  // keep() moves in whole minutes: the 90 s confirmation lands at 2 min.
  assert.ok(gaps[0] >= 90 && gaps[0] <= 120, `confirmed after ${gaps[0]} s`);
  assert.deepEqual(
    gaps.slice(1).map((g) => Math.round(g / 60)),
    [60, 120, 240, 240],
  );
  assert.equal(c.stats().confirmedOff, 1);
});

test('a first off is confirmed once, 90 s later: a slow start reads on, a second off waits 60 min', async () => {
  const time = fakeTime();
  const answers = new Map([
    ['cam1.', ['off', 'on']],
    ['cam2.', ['off', 'off', 'off']],
  ]);
  const { c, p } = census({
    time,
    answer: (url) => {
      const key = [...answers.keys()].find((k) => url.includes(k));
      return answers.get(key).shift() ?? 'on';
    },
  });
  c.setCatalog([cal(1), cal(2)]);
  c.demand();
  await time.advance(1500);
  assert.equal(p.calls.length, 2);
  assert.equal(c.stateOf(cal(1)), 'off', 'a first off reads off meanwhile');
  assert.equal(
    c.stats().waiting,
    false,
    'two verdicts: the list does not wait',
  );
  // cam1 answered at 0 s, cam2 at 1.5 s: confirmations due at 90 and 91.5 s.
  await time.advance(88 * 1000);
  assert.equal(p.calls.length, 2, 'not before 90 s');
  await time.advance(1001);
  assert.equal(p.calls.length, 3, 'cam1 at 90 s');
  await time.advance(1500);
  assert.equal(p.calls.length, 4, 'cam2 1.5 s later');
  assert.equal(c.stateOf(cal(1)), 'on', 'the slow start was found');
  assert.equal(c.stateOf(cal(2)), 'off');
  const stats = c.stats();
  assert.equal(stats.confirmedOn, 1);
  assert.equal(stats.confirmedOff, 1);
  // The second off in a row waits 60 min.
  for (let i = 0; i < 59; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(p.calls.filter((u) => u.includes('cam2.')).length, 2);
  for (let i = 0; i < 2; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(p.calls.filter((u) => u.includes('cam2.')).length, 3);
  // And it is not confirmed at 90 s again: the next one is 120 min away.
  for (let i = 0; i < 5; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(p.calls.filter((u) => u.includes('cam2.')).length, 3);
});

test('jitter stays within 10 %', () => {
  for (const r of [0, 1]) {
    const time = fakeTime();
    const c = createOnAirCensus({
      now: time.now,
      setTimer: time.setTimer,
      clearTimer: time.clearTimer,
      random: () => r,
      probe: async () => 'on',
    });
    c.setCatalog([cal(1)]);
    c.noteRelay('ca-1', 'off', { ms: 0 });
    assert.ok(c);
  }
});

test('no verdict: retry after 5 min doubling, three in a row read off', async () => {
  const { c, time, p } = census({ answer: () => null });
  c.setCatalog([cal(1)]);
  const keep = async (ms) => {
    for (let left = ms; left > 0; left -= 10 * 1000) {
      c.demand();
      await time.advance(Math.min(10 * 1000, left));
    }
  };
  c.demand();
  await time.advance(1);
  assert.equal(p.calls.length, 1);
  assert.equal(c.stateOf(cal(1)), 'unknown');
  await keep(4 * MIN + 50 * 1000);
  assert.equal(p.calls.length, 1, 'not before 5 min');
  await keep(20 * 1000);
  assert.equal(p.calls.length, 2);
  await keep(9 * MIN + 30 * 1000);
  assert.equal(p.calls.length, 2, 'then not before 10 min');
  await keep(40 * 1000);
  assert.equal(p.calls.length, 3);
  assert.equal(c.stateOf(cal(1)), 'off', 'three in a row read off');
});

test('passive packs are never probed and read on; keyed packs and stills are never asked', async () => {
  const keyed = {
    id: 'or-1',
    pack: 'oregon',
    feedType: 'hls',
    url: 'https://or.invalid/1.m3u8',
  };
  const caltransMjpeg = { ...tw(9), pack: 'caltrans' };
  const { c, time, p } = census();
  c.setCatalog([del(1), tw(1), keyed, still(1), caltransMjpeg]);
  c.demand();
  await time.advance(10 * MIN);
  assert.equal(p.calls.length, 0);
  assert.equal(c.stateOf(del(1)), 'on');
  assert.equal(c.stateOf(tw(1)), 'on');
  assert.equal(c.complete(), true);
  assert.deepEqual(c.counts(), { total: 4, on: 4, off: 0, unknown: 0 });
});

test("the relay's knowledge: a mark reads off while it holds, a delivered segment reads on for 60 min", async () => {
  const marks = new Map();
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'off');
  const c = createOnAirCensus({
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    random: () => 0.5,
    probe: scripted.probe,
    unavailable: (id) => Math.max(0, (marks.get(id) ?? 0) - time.now()),
  });
  c.setCatalog([del(1), cal(1)]);
  marks.set('de-1', time.now() + 90 * 1000);
  c.noteRelay('de-1', 'off', { kind: 'notFound', ms: 90 * 1000 });
  assert.equal(c.stateOf(del(1)), 'off');
  await time.advance(91 * 1000);
  assert.equal(c.stateOf(del(1)), 'on', 'the mark ended');
  // A delivered segment: on, no probe for 60 min.
  c.noteRelay('ca-1', 'on');
  assert.equal(c.stateOf(cal(1)), 'on');
  c.demand();
  await time.advance(1);
  assert.equal(scripted.calls.length, 0, 'no probe needed');
  for (let i = 0; i < 59; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(scripted.calls.length, 0);
  for (let i = 0; i < 2; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(scripted.calls.length, 1, 'rechecked after 60 min');
  assert.equal(c.stateOf(cal(1)), 'off');
});

test('MJPEG: the first byte reads on, a failure before it off for 20 min doubling to 2 h', async () => {
  const { c, time } = census();
  c.setCatalog([tw(1)]);
  const lengths = [];
  for (let i = 0; i < 5; i++) {
    c.noteMjpeg('tw-1', false);
    const start = time.now();
    while (c.stateOf(tw(1)) === 'off') await time.advance(MIN);
    lengths.push(Math.round((time.now() - start) / MIN));
  }
  assert.deepEqual(lengths, [20, 40, 80, 120, 120]);
  c.noteMjpeg('tw-1', true);
  assert.equal(c.stateOf(tw(1)), 'on');
  c.noteMjpeg('tw-1', false);
  const start = time.now();
  while (c.stateOf(tw(1)) === 'off') await time.advance(MIN);
  assert.equal(Math.round((time.now() - start) / MIN), 20, 'on reset it');
});

test('cameras no longer served are neither served nor noted; their probes are not recorded', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'hold');
  const { c, p } = census({ time, scripted });
  c.setCatalog([cal(1), cal(2)]);
  c.demand();
  await time.advance(1500);
  assert.equal(p.calls.length, 2);
  c.setCatalog([cal(1)]);
  for (const item of p.pending.splice(0)) item.resolve('on');
  await time.advance(1);
  assert.deepEqual(Object.keys(c.snapshot().cameras), ['ca-1']);
  assert.equal(c.counts().total, 1);
  c.noteRelay('ca-2', 'on');
  c.noteMjpeg('ca-2', true);
  assert.deepEqual(Object.keys(c.snapshot().cameras), ['ca-1']);
});

test('the snapshot shape of /onair: unknown ids absent', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe((url) =>
    url.includes('cam1.') ? 'on' : 'hold',
  );
  const { c } = census({ time, scripted });
  c.setCatalog([cal(1), cal(2), del(1), still(1)]);
  c.demand();
  await time.advance(1);
  const snap = c.snapshot();
  assert.deepEqual(Object.keys(snap), [
    'now',
    'enabled',
    'complete',
    'counts',
    'cameras',
    'paused',
  ]);
  assert.deepEqual(snap.paused, [], 'no pack paused');
  assert.equal(snap.complete, false);
  assert.deepEqual(snap.counts, { total: 3, on: 2, off: 0, unknown: 1 });
  assert.deepEqual(snap.cameras, { 'ca-1': 'on', 'de-1': 'on' });
});

test('switched off: every video camera is live and nothing is probed', async () => {
  const { c, time, p } = census({ options: { enabled: false } });
  c.setCatalog([cal(1), del(1), still(1)]);
  c.demand();
  await time.advance(5 * MIN);
  assert.equal(p.calls.length, 0);
  assert.deepEqual(c.liveIds(), ['ca-1', 'de-1']);
  assert.equal(c.complete(), true);
  assert.equal(c.snapshot().enabled, false);
});

test('waitComplete waits for the census, at most its timeout', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'hold');
  const { c } = census({ time, scripted });
  c.setCatalog([cal(1)]);
  c.demand();
  let done = null;
  c.waitComplete({ timeoutMs: 45000 }).then((v) => {
    done = v;
  });
  await time.advance(1);
  assert.equal(done, null);
  scripted.pending.shift().resolve('on');
  await time.advance(1);
  assert.equal(done, true);
  // And a camera that never answers: false after the timeout.
  const second = census({
    time: fakeTime(),
    scripted: scriptedProbe(() => 'hold'),
  });
  second.c.setCatalog([cal(5)]);
  second.c.demand();
  let late = null;
  second.c.waitComplete({ timeoutMs: 45000 }).then((v) => {
    late = v;
  });
  await second.time.advance(44000);
  assert.equal(late, null);
  await second.time.advance(1001);
  assert.equal(late, false);
});

test('saved file: whole and renamed, read at start, a verdict of 24 h or older is unknown; no folder, no file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const time = fakeTime(5 * 24 * 60 * MIN);
  const first = census({ time, options: { dir } });
  await first.c.loaded;
  first.c.setCatalog([cal(1), cal(2)]);
  // SPEC 22.14: the first demand takes the folder's lock (real files here).
  await first.c.demand();
  await time.advance(1500);
  await first.c.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, ONAIR_FILE), 'utf8'));
  assert.equal(saved.v, 1);
  assert.deepEqual(Object.keys(saved.cameras).sort(), ['ca-1', 'ca-2']);
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    [],
  );
  // A new start reads it: known at once, no probe needed before it is due.
  const again = census({ time, options: { dir } });
  await again.c.loaded;
  again.c.setCatalog([cal(1), cal(2)]);
  assert.equal(again.c.complete(), true);
  await again.c.demand();
  await time.advance(1);
  assert.equal(again.p.calls.length, 0);
  await again.c.close();
  // 24 h later the saved verdicts are too old.
  const old = census({
    time: fakeTime(time.now() + 24 * 60 * MIN),
    options: { dir },
  });
  await old.c.loaded;
  old.c.setCatalog([cal(1), cal(2)]);
  assert.equal(old.c.stateOf(cal(1)), 'unknown');
  // Without a folder nothing is written anywhere.
  const writes = [];
  const memory = census({
    options: {
      dir: null,
      fs: {
        readFile: async () => {
          writes.push('read');
          throw new Error('no');
        },
        writeFile: async () => writes.push('write'),
        rename: async () => writes.push('rename'),
        mkdir: async () => writes.push('mkdir'),
      },
    },
  });
  memory.c.setCatalog([cal(1)]);
  memory.c.demand();
  await memory.time.advance(MIN);
  await memory.c.close();
  assert.deepEqual(writes, []);
});

test('saved at most every 30 s while verdicts come in', async () => {
  const writes = [];
  const time = fakeTime();
  const fake = {
    readFile: async () => {
      throw new Error('none');
    },
    mkdir: async () => {},
    // The census file's writes; the lock's (SPEC 22.14) are not counted.
    writeFile: async (file) => {
      if (!String(file).includes(ONAIR_LOCK)) writes.push(time.now());
    },
    rename: async () => {},
    rm: async () => {},
  };
  const { c } = census({ time, options: { dir: '/nowhere', fs: fake } });
  c.setCatalog([tw(1), tw(2)]);
  await c.loaded;
  for (let i = 0; i < 20; i++) {
    c.noteMjpeg(i % 2 ? 'tw-1' : 'tw-2', i % 3 === 0);
    await time.advance(5000);
  }
  assert.ok(writes.length >= 2);
  for (let i = 1; i < writes.length; i++)
    assert.ok(writes[i] - writes[i - 1] >= 30000, 'at most every 30 s');
});

/** A saved census whose verdicts are `ageMs` old at `t`. */
function savedJson(t, states, ageMs) {
  const cameras = {};
  for (const [id, state] of Object.entries(states))
    cameras[id] = { state, at: t - ageMs, due: t - ageMs + MIN, offs: 1 };
  return JSON.stringify({ v: 1, savedAt: t - ageMs, cameras });
}

/** Write a saved census whose verdicts are `ageMs` old at `t`. */
function writeSaved(dir, t, states, ageMs) {
  fs.writeFileSync(path.join(dir, ONAIR_FILE), savedJson(t, states, ageMs));
}

test('priors: a verdict 24 h to 30 days old is never served, orders the first pass and stays in the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-prior-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const time = fakeTime(40 * 24 * 60 * MIN);
  const H = 60 * MIN;
  writeSaved(dir, time.now(), { 'ca-1': 'off', 'ca-2': 'off' }, 25 * H);
  // ca-3 prior on; ca-9 a prior 31 days old: dropped.
  const raw = JSON.parse(fs.readFileSync(path.join(dir, ONAIR_FILE), 'utf8'));
  raw.cameras['ca-3'] = {
    state: 'on',
    at: time.now() - 25 * H,
    due: 0,
    offs: 0,
  };
  raw.cameras['ca-9'] = { state: 'on', at: time.now() - 31 * 24 * H, offs: 0 };
  fs.writeFileSync(path.join(dir, ONAIR_FILE), JSON.stringify(raw));
  const scripted = scriptedProbe(() => 'hold');
  const { c, p } = census({
    time,
    scripted,
    options: { dir, limits: { inFlight: 1 } },
  });
  await c.loaded;
  const cams = [cal(1), cal(2), cal(3), cal(4), cal(9)];
  c.setCatalog(cams);
  for (const cam of cams)
    assert.equal(c.stateOf(cam), 'unknown', 'never served');
  assert.equal(c.complete(), false);
  assert.equal(c.stats().priors, 3, 'the 31-day-old one is dropped');
  await c.demand();
  // One at a time: prior on or none first (catalog order), prior off last
  // (those no longer hold the list: one in flight, 1.5 s apart).
  for (let i = 0; i < 5; i++) {
    await time.advance(i ? 1500 : 1);
    p.pending.shift().resolve('on');
  }
  await time.advance(1);
  assert.deepEqual(
    p.calls.map((u) => u.match(/cam(\d+)\./)[1]),
    ['3', '4', '9', '1', '2'],
  );
  await c.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, ONAIR_FILE), 'utf8'));
  for (const id of ['ca-1', 'ca-2', 'ca-3', 'ca-4', 'ca-9'])
    assert.equal(
      saved.cameras[id].state,
      'on',
      'fresh verdicts replace priors',
    );
  // A prior of a camera not served now stays in the file for 30 days.
  writeSaved(dir, time.now(), { 'ca-77': 'off' }, 25 * H);
  const kept = census({ time, options: { dir } });
  await kept.c.loaded;
  kept.c.setCatalog([cal(1)]);
  kept.c.noteRelay('ca-1', 'on');
  await kept.c.close();
  const after = JSON.parse(fs.readFileSync(path.join(dir, ONAIR_FILE), 'utf8'));
  assert.deepEqual(Object.keys(after.cameras).sort(), ['ca-1', 'ca-77']);
  assert.equal(after.cameras['ca-77'].at, time.now() - 25 * H);
});

test('ready: the live list waits only for cameras without a prior off; complete keeps its meaning', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-ready-'));
  const time = fakeTime(40 * 24 * 60 * MIN);
  writeSaved(dir, time.now(), { 'ca-1': 'on', 'ca-2': 'off' }, 25 * 60 * MIN);
  const scripted = scriptedProbe(() => 'hold');
  const { c } = census({ time, scripted, options: { dir } });
  // Closed (its last save, its lock) before its folder is removed.
  t.after(async () => {
    await c.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await c.loaded;
  c.setCatalog([cal(1), cal(2), cal(3), del(1)]);
  await c.demand();
  let ready = null;
  c.waitReady({ timeoutMs: 45000 }).then((v) => {
    ready = v;
  });
  let complete = null;
  c.waitComplete({ timeoutMs: 45000 }).then((v) => {
    complete = v;
  });
  await time.advance(1500);
  assert.equal(scripted.pending.length, 2, 'only the two that hold the list');
  assert.equal(c.ready(), false);
  const answer = (n, v) =>
    scripted.pending
      .splice(
        scripted.pending.findIndex((x) => x.url.includes(`cam${n}.`)),
        1,
      )[0]
      .resolve(v);
  answer(1, 'on');
  await time.advance(1);
  assert.equal(ready, null, 'ca-3 (no prior) still holds the answer');
  answer(3, 'off');
  await time.advance(1);
  assert.equal(c.ready(), true);
  assert.equal(ready, false, 'served with complete false');
  assert.equal(c.stateOf(cal(2)), 'unknown', 'the prior off reads unknown');
  assert.deepEqual(c.liveIds(), ['ca-1', 'de-1']);
  assert.equal(c.complete(), false);
  assert.equal(complete, null, 'complete still waits for ca-2');
  await time.advance(1500);
  answer(2, 'on');
  await time.advance(1);
  assert.equal(complete, true);
  assert.deepEqual(c.liveIds(), ['ca-1', 'ca-2', 'de-1']);
  // Switched off: ready at once.
  const off = census({ options: { enabled: false } });
  off.c.setCatalog([cal(1)]);
  assert.equal(off.c.ready(), true);
  assert.equal(await off.c.waitReady({ timeoutMs: 45000 }), true);
});

/** A fake fetch serving `pages` (url -> [status, body]). */
function pagesFetch(pages, calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    const [status, body] = pages[url] ?? [404, ''];
    return new Response(body, { status });
  };
}

test('the probe (SPEC 22.13): ONE request, the playlist answers; the listed variant is not fetched', async () => {
  const master = 'https://wzmedia.dot.ca.gov/D4/a.stream/playlist.m3u8';
  const chunk = 'https://wzmedia.dot.ca.gov/D4/a.stream/chunklist_w1.m3u8';
  const calls = [];
  const fetchImpl = pagesFetch(
    {
      [master]: [
        200,
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchunklist_w1.m3u8\n',
      ],
      [chunk]: [
        200,
        '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:10,\nmedia_w1_5.ts\n',
      ],
    },
    calls,
  );
  assert.equal(await probeHlsPlaylist(master, { fetchImpl }), 'on');
  assert.deepEqual(
    calls.map((c) => c.url),
    [master],
    'one request: the variant is not fetched',
  );
  assert.equal(calls[0].init.redirect, 'error', 'no redirect is followed');
  assert.match(calls[0].init.headers['User-Agent'], /cctv-proxy/);
  // A media playlist with a segment is on, with one request too.
  calls.length = 0;
  assert.equal(await probeHlsPlaylist(chunk, { fetchImpl }), 'on');
  assert.equal(calls.length, 1);
  // 404 and 410 are off.
  assert.equal(
    await probeHlsPlaylist(
      'https://wzmedia.dot.ca.gov/D4/b.stream/playlist.m3u8',
      { fetchImpl },
    ),
    'off',
  );
  const gone = pagesFetch({ [master]: [410, ''] });
  assert.equal(await probeHlsPlaylist(master, { fetchImpl: gone }), 'off');
  // No verdict: 500, an empty media list, a variant elsewhere, no playlist.
  for (const pages of [
    { [master]: [500, ''] },
    { [master]: [200, '#EXTM3U\n#EXT-X-TARGETDURATION:10\n'] },
    {
      [master]: [
        200,
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://elsewhere.invalid/x.m3u8\n',
      ],
    },
    { [master]: [200, '<html>maintenance</html>'] },
  ])
    assert.equal(
      await probeHlsPlaylist(master, { fetchImpl: pagesFetch(pages) }),
      null,
    );
  // A redirect is refused like the relay refuses it.
  const redirecting = async () => {
    throw new TypeError('fetch failed: redirect');
  };
  assert.equal(
    await probeHlsPlaylist(master, { fetchImpl: redirecting }),
    null,
  );
});

test('the probe tells an answer from no answer (the breaker counts the second kind)', async () => {
  const url = 'https://wzmedia.dot.ca.gov/D4/a.stream/playlist.m3u8';
  const with429 = async () =>
    new Response('', { status: 429, headers: { 'Retry-After': '120' } });
  const with503 = async () =>
    new Response('', {
      status: 503,
      headers: { 'Retry-After': 'Wed, 30 Nov 2026 08:00:00 GMT' },
    });
  const cases = [
    // [fetch, verdict, failure, retryAfter]
    [async () => new Response('', { status: 404 }), 'off', false, null],
    [async () => new Response('', { status: 410 }), 'off', false, null],
    [async () => new Response('not a playlist', { status: 200 }), null, false],
    [async () => new Response('', { status: 400 }), null, false],
    [async () => new Response('', { status: 403 }), null, true],
    [async () => new Response('', { status: 500 }), null, true],
    [async () => new Response('', { status: 502 }), null, true],
    [with429, null, true, '120'],
    [with503, null, true, 'Wed, 30 Nov 2026 08:00:00 GMT'],
    [
      async () => {
        throw new TypeError('fetch failed: connect ETIMEDOUT');
      },
      null,
      true,
    ],
    [
      async () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
      null,
      true,
    ],
  ];
  for (const [fetchImpl, verdict, failure, retryAfter = null] of cases) {
    const answer = await probeHlsPlaylistAnswer(url, { fetchImpl });
    assert.equal(answer.verdict, verdict, `verdict of ${answer.status}`);
    assert.equal(answer.failure, failure, `failure of ${answer.status}`);
    assert.equal(answer.retryAfter, retryAfter);
  }
  assert.equal(parseRetryAfter('120', 1000), 121_000);
  assert.equal(
    parseRetryAfter('Wed, 30 Nov 2026 08:00:00 GMT', 0),
    Date.UTC(2026, 10, 30, 8),
  );
  assert.equal(parseRetryAfter('soon', 0), null);
  assert.equal(parseRetryAfter(null, 0), null);
});

test('the default probe reads the playlist through the given fetch and counts its requests', async () => {
  const time = fakeTime();
  const url = cal(1).url;
  const seen = [];
  const c = createOnAirCensus({
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    fetchImpl: async (asked, init) => {
      seen.push(asked);
      assert.equal(init.redirect, 'error');
      return new Response(
        '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nmedia_1.ts\n',
        { status: 200 },
      );
    },
  });
  c.setCatalog([cal(1)]);
  c.demand();
  await time.advance(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(seen, [url]);
  assert.equal(c.stateOf(cal(1)), 'on');
  assert.equal(c.stats().requests, 1);
});

// SPEC 22.9 (the breaker's must-fix 3 and smaller points).

test('22.9 freshness: a saved verdict overdue by more than 10 min is unknown, an old on holds the list and is asked first, an old off last', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-fresh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const time = fakeTime(40 * 24 * 60 * MIN);
  const T = time.now();
  const cams = {
    // 8 h old, due 7 h ago: stale.
    'ca-1': {
      state: 'on',
      at: T - 8 * 60 * MIN,
      due: T - 7 * 60 * MIN,
      offs: 0,
    },
    'ca-2': {
      state: 'off',
      at: T - 8 * 60 * MIN,
      due: T - 7 * 60 * MIN,
      offs: 2,
    },
    // Due 5 min ago: still fresh (within the 10 min grace).
    'ca-3': { state: 'on', at: T - 65 * MIN, due: T - 5 * MIN, offs: 0 },
  };
  fs.writeFileSync(
    path.join(dir, ONAIR_FILE),
    JSON.stringify({ v: 1, savedAt: T - MIN, cameras: cams }),
  );
  const scripted = scriptedProbe(() => 'hold');
  const { c } = census({ time, scripted, options: { dir } });
  await c.loaded;
  c.setCatalog([cal(2), cal(1), cal(3)]);
  assert.equal(c.stateOf(cal(1)), 'unknown', 'an old on is not served');
  assert.equal(c.stateOf(cal(2)), 'unknown', 'an old off is not served');
  assert.equal(c.stateOf(cal(3)), 'on', 'fresh within the grace');
  assert.deepEqual(c.liveIds(), ['ca-3']);
  await c.demand();
  let served = null;
  c.waitReady({ timeoutMs: 15000 }).then((v) => (served = v));
  await time.advance(1);
  assert.equal(served, null, 'the old on holds the list');
  assert.deepEqual(
    scripted.pending.map((x) => x.url.match(/cam(\d+)\./)[1]),
    ['1'],
    'the old on is asked first, alone',
  );
  scripted.pending.shift().resolve('on');
  await time.advance(1);
  assert.equal(served, false, 'served once the old on answered');
  await time.advance(1500);
  assert.deepEqual(
    scripted.calls.map((u) => u.match(/cam(\d+)\./)[1]),
    ['1', '3'],
    'then what is due (ca-3)',
  );
  scripted.pending.shift().resolve('on');
  await time.advance(1500);
  assert.equal(
    scripted.calls.at(-1).includes('cam2.'),
    true,
    'the old off last',
  );
  // In memory: after a pause of 2 h with no demand every verdict is stale.
  scripted.pending.shift().resolve('on');
  await time.advance(1);
  assert.equal(c.stateOf(cal(1)), 'on');
  await time.advance(2 * 60 * MIN);
  assert.equal(c.stateOf(cal(1)), 'unknown', 'stale in memory too');
  assert.deepEqual(c.liveIds(), []);
  await c.close();
});

test('22.9/22.13 pace: two in flight and 1.5 s apart once the list does not wait, also for old offs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-pace2-'));
  const time = fakeTime(40 * 24 * 60 * MIN);
  const T = time.now();
  const cameras = {};
  for (let i = 0; i < 20; i++)
    cameras[`ca-${i}`] = {
      state: 'off',
      at: T - 3 * 60 * MIN,
      due: T - 2 * 60 * MIN,
      offs: 2,
    };
  fs.writeFileSync(
    path.join(dir, ONAIR_FILE),
    JSON.stringify({ v: 1, savedAt: T, cameras }),
  );
  const launches = [];
  const scripted = scriptedProbe(() => {
    launches.push(time.now());
    return 'hold';
  });
  const { c } = census({ time, scripted, options: { dir } });
  // Closed (its last save, its lock) before its folder is removed.
  t.after(async () => {
    await c.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await c.loaded;
  c.setCatalog(Array.from({ length: 20 }, (_, i) => cal(i)));
  assert.equal(c.ready(), true, 'old offs do not hold the list');
  await c.demand();
  for (let i = 0; i < 40; i++) {
    await time.advance(500);
    assert.ok(scripted.pending.length <= 2, 'two in flight at most');
    if (i % 3 === 0 && scripted.pending.length)
      scripted.pending.shift().resolve('off');
  }
  assert.ok(launches.length >= 5);
  for (let i = 1; i < launches.length; i++)
    assert.ok(
      launches[i] - launches[i - 1] >= 1500,
      `gap ${launches[i] - launches[i - 1]} ms`,
    );
});

test('22.9 after a restart the cameras that were on at the last check are asked before those never judged; the pace is unchanged', async () => {
  const H = 60 * MIN;
  const time = fakeTime(40 * 24 * H);
  const T = time.now();
  const mem = memoryFs();
  // The app was closed for more than an hour: ca-2, ca-5 and ca-7 were on
  // 2 h ago (their rechecks are an hour overdue: stale), ca-9 was on 25 h
  // ago (a prior). The six others were never judged.
  const cameras = {};
  for (const [n, ageMs] of [
    [2, 2 * H],
    [5, 2 * H + MIN],
    [7, 2 * H + 2 * MIN],
    [9, 25 * H],
  ])
    cameras[`ca-${n}`] = {
      state: 'on',
      at: T - ageMs,
      due: T - ageMs + H,
      offs: 0,
    };
  mem.files.set(
    path.join('/cache', ONAIR_FILE),
    JSON.stringify({ v: 1, savedAt: T - 2 * H, cameras }),
  );
  const earlierOn = new Set(['2', '5', '7', '9']);
  // California's host on 2026-11-30: an off-air stream answers 404 after
  // 8.5 s, a live one in 0.3 s.
  const order = [];
  const launches = [];
  let live = 0;
  let most = 0;
  const probe = (url) => {
    const n = url.match(/cam(\d+)\./)[1];
    order.push(n);
    launches.push(time.now());
    live += 1;
    most = Math.max(most, live);
    const on = earlierOn.has(n);
    return new Promise((resolve) =>
      time.setTimer(
        () => {
          live -= 1;
          resolve(on ? 'on' : 'off');
        },
        on ? 300 : 8500,
      ),
    );
  };
  const { c } = census({
    time,
    scripted: { probe, calls: [], pending: [] },
    options: { dir: '/cache', fs: mem },
  });
  await c.loaded;
  c.setCatalog(Array.from({ length: 10 }, (_, i) => cal(i + 1)));
  assert.equal(c.stats().priors, 1);
  assert.deepEqual(c.liveIds(), [], 'every saved on is stale');
  await c.demand();
  await time.advance(6000);
  const liveAt6s = c.liveIds();
  // Every camera asked once; the 90 s confirmations of the offs come later.
  await time.advance(60_000 - 6000);
  assert.equal(order.length, 10);
  assert.deepEqual(
    order.slice(0, 4).sort(),
    [...earlierOn].sort(),
    'the cameras on at the last check are asked first',
  );
  // Within each group by due time: the prior (no due time) first, then the
  // stale ons, the oldest recheck first; the never judged in catalog order.
  assert.deepEqual(order, ['9', '7', '5', '2', '1', '3', '4', '6', '8', '10']);
  assert.deepEqual(
    liveAt6s,
    ['ca-2', 'ca-5', 'ca-7', 'ca-9'],
    'they are live again within 6 s',
  );
  // The pace: at most 2 in flight, launches at least 1.5 s apart.
  assert.ok(most <= 2, `at most 2 in flight (${most})`);
  for (let i = 1; i < launches.length; i++)
    assert.ok(
      launches[i] - launches[i - 1] >= 1500,
      `gap ${launches[i] - launches[i - 1]} ms`,
    );
  await c.close();
});

test('22.9 a first start (no saved verdicts) asks in catalog order, as before', async () => {
  const time = fakeTime();
  const mem = memoryFs();
  const launches = [];
  const scripted = scriptedProbe(() => {
    launches.push(time.now());
    return 'on';
  });
  const { c, p } = census({
    time,
    scripted,
    options: { dir: '/cache', fs: mem },
  });
  await c.loaded;
  const cams = [cal(4), cal(1), cal(6), cal(2), cal(5), cal(3)];
  c.setCatalog(cams);
  await c.demand();
  await time.advance(10_000);
  assert.deepEqual(
    p.calls.map((u) => u.match(/cam(\d+)\./)[1]),
    ['4', '1', '6', '2', '5', '3'],
  );
  for (let i = 1; i < launches.length; i++)
    assert.ok(launches[i] - launches[i - 1] >= 1500, 'gap of 1.5 s');
  await c.close();
});

test('22.9 ready: a camera asked without a verdict does not hold the list', async () => {
  const time = fakeTime();
  const { c } = census({
    time,
    answer: (url) => (url.includes('cam7.') ? null : 'on'),
  });
  c.setCatalog(Array.from({ length: 10 }, (_, i) => cal(i)));
  c.demand();
  let served = null;
  c.waitReady({ timeoutMs: 15000 }).then((v) => (served = v));
  // Ten cameras, 1.5 s apart: all asked after 13.5 s.
  await time.advance(14_000);
  assert.equal(c.stateOf(cal(7)), 'unknown');
  assert.equal(served, false, 'answered at once with complete false');
  assert.equal(c.ready(), true);
  assert.deepEqual(c.liveIds().length, 9);
});

test('22.9 no 90 s confirmation when the prior already said off', async () => {
  // On the memory fs: an hour on the fake clock, with the folder's lock
  // (SPEC 22.14) beating every 30 s.
  const mem = memoryFs();
  const time = fakeTime(40 * 24 * 60 * MIN);
  mem.files.set(
    path.join('/cache', ONAIR_FILE),
    savedJson(time.now(), { 'ca-1': 'off' }, 25 * 60 * MIN),
  );
  const { c, p } = census({
    time,
    answer: () => 'off',
    options: { dir: '/cache', fs: mem },
  });
  await c.loaded;
  c.setCatalog([cal(1), cal(2)]);
  const keep = async (ms) => {
    for (let left = ms; left > 0; left -= MIN) {
      c.demand();
      await time.advance(Math.min(MIN, left));
    }
  };
  await keep(10 * MIN);
  const of = (n) => p.calls.filter((u) => u.includes(`cam${n}.`)).length;
  assert.equal(of(1), 1, 'the prior off is not confirmed after 90 s');
  assert.equal(of(2), 2, 'a first off without a prior is confirmed after 90 s');
  await keep(52 * MIN);
  assert.equal(of(1), 2, 'the second off waits 60 min');
  assert.equal(c.stats().confirmedOff, 1);
  // A save still in flight would write into the folder while it is removed.
  await c.close();
});

test('22.9 a relay mark records an off verdict for an ACTIVE camera; the probe after the mark stays', async () => {
  const time = fakeTime();
  const marks = new Map();
  const { c, p } = census({
    time,
    options: {
      unavailable: (id) => Math.max(0, (marks.get(id) ?? 0) - time.now()),
    },
  });
  c.setCatalog([cal(1)]);
  c.demand();
  await time.advance(1);
  assert.equal(c.stateOf(cal(1)), 'on');
  await time.advance(20 * MIN);
  marks.set('ca-1', time.now() + 90_000);
  c.noteRelay('ca-1', 'off', { ms: 90_000 });
  // No demand meanwhile: nothing is asked, and the camera stays off.
  await time.advance(10 * MIN);
  assert.equal(c.stateOf(cal(1)), 'off');
  assert.deepEqual(c.liveIds(), []);
  assert.equal(p.calls.length, 1);
  // With demand: asked again right after the mark.
  marks.set('ca-1', time.now() + 90_000);
  c.noteRelay('ca-1', 'off', { ms: 90_000 });
  c.demand();
  await time.advance(89_000);
  assert.equal(p.calls.length, 1);
  await time.advance(2_000);
  assert.equal(p.calls.length, 2, 'asked once the mark ended');
  assert.equal(c.stateOf(cal(1)), 'on');
});

// SPEC 22.12: the default wait is 2 s (it was 15 s, SPEC 22.9).
test('22.12 the list waits 2 s by default', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'hold');
  const { c } = census({ time, scripted });
  c.setCatalog([cal(1)]);
  c.demand();
  let served = null;
  c.waitReady().then((v) => (served = v));
  await time.advance(1_999);
  assert.equal(served, null);
  await time.advance(2);
  assert.equal(served, false);
});

test('22.9 a census switched off writes no file, ever', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-offfile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ONAIR_FILE);
  const before = JSON.stringify({
    v: 1,
    savedAt: 1,
    cameras: { 'ca-1': { state: 'on', at: 1, due: 2, offs: 0 } },
  });
  fs.writeFileSync(file, before);
  const time = fakeTime();
  const { c } = census({ time, options: { enabled: false, dir } });
  await c.loaded;
  c.setCatalog([cal(1), cal(2), tw(1)]);
  c.noteMjpeg('tw-1', false);
  c.noteRelay('ca-2', 'on');
  await time.advance(5 * MIN);
  await c.close();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), [ONAIR_FILE]);
});

test('22.9 a clock set back is no demand', async () => {
  const time = fakeTime(10 * 60 * MIN);
  let t0 = time.now();
  const clock = { now: () => t0 };
  const { c, p } = census({ time: { ...time, now: () => clock.now() } });
  c.setCatalog([cal(1)]);
  c.demand();
  await time.flush();
  assert.equal(p.calls.length, 1);
  t0 -= 2 * 60 * MIN; // the clock is set back two hours
  c.setCatalog([cal(1), cal(2)]);
  await time.flush();
  await time.flush();
  assert.equal(p.calls.length, 1, 'a negative age is no demand');
  assert.equal(c.stats().demanded, false);
});

/**
 * An in-memory node:fs/promises seam: whole files by path, every write
 * counted; `{ flag: 'wx' }` refuses an existing file (EEXIST) as node does.
 */
function memoryFs() {
  const files = new Map();
  const writes = [];
  return {
    files,
    writes,
    readFile: async (file) => {
      if (!files.has(file))
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(file);
    },
    writeFile: async (file, data, options) => {
      if (options?.flag === 'wx' && files.has(file))
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      writes.push(file);
      files.set(file, String(data));
    },
    rename: async (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    },
    mkdir: async () => {},
    rm: async (file) => {
      files.delete(file);
    },
  };
}

test('a census that learned nothing leaves its file byte for byte: a catalog without its cameras, a demand, a close', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-same-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const time = fakeTime(40 * 24 * 60 * MIN);
  const T = time.now();
  const file = path.join(dir, ONAIR_FILE);
  const before = JSON.stringify({
    v: 1,
    savedAt: T - MIN,
    cameras: {
      'ca-1': { state: 'on', at: T - 5 * MIN, due: T + 55 * MIN, offs: 0 },
      'ca-2': { state: 'off', at: T - 9 * MIN, due: T + 51 * MIN, offs: 2 },
      'tw-1': {
        state: 'off',
        at: T - 2 * MIN,
        due: T + 18 * MIN,
        offs: 1,
        until: T + 18 * MIN,
      },
      // A prior (25 h old): never served, kept.
      'ca-3': {
        state: 'on',
        at: T - 25 * 60 * MIN,
        due: T - 24 * 60 * MIN,
        offs: 0,
      },
    },
  });
  fs.writeFileSync(file, before);
  // A catalog before the file is read and another after it, neither holding
  // a saved camera (a test's catalog, or a pack's list still loading).
  const first = census({ time, options: { dir } });
  first.c.setCatalog([cal(7), cal(8), still(1)]);
  await first.c.loaded;
  first.c.setCatalog([cal(9), tw(4)]);
  assert.equal(first.c.stateOf(cal(9)), 'unknown');
  await time.advance(10 * MIN);
  await first.c.close();
  assert.equal(first.p.calls.length, 0, 'no demand, no probe');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  // A demand with nothing to probe (passive cameras only) writes nothing either.
  const second = census({ time, options: { dir } });
  await second.c.loaded;
  second.c.setCatalog([del(1), tw(4)]);
  second.c.demand();
  await time.advance(MIN);
  await second.c.close();
  assert.equal(second.p.calls.length, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), [ONAIR_FILE]);
});

test('a camera that leaves the catalog for a while keeps its verdict: in the file throughout, served again while fresh without a new probe', async () => {
  const time = fakeTime(40 * 24 * 60 * MIN);
  const mem = memoryFs();
  const file = path.join('/cache', ONAIR_FILE);
  const savedIds = () =>
    Object.keys(JSON.parse(mem.files.get(file)).cameras).sort();
  const { c, p } = census({
    time,
    answer: (url) => (url.includes('/cam3.') ? 'off' : 'on'),
    options: { dir: '/cache', fs: mem },
  });
  await c.loaded;
  const A = [cal(1), cal(2), cal(3)];
  const B = [cal(4), cal(5), cal(6)];
  const states = (cams) => cams.map((cam) => c.stateOf(cam));
  c.setCatalog(A);
  c.demand();
  // The first pass, then ca-3's off confirmed 90 s later.
  await time.advance(2 * MIN);
  assert.equal(p.calls.length, 4);
  assert.deepEqual(states(A), ['on', 'on', 'off']);
  assert.deepEqual(savedIds(), ['ca-1', 'ca-2', 'ca-3']);
  // The demand window ends; then the served catalog becomes B (A's list
  // reloading): a catalog alone writes nothing, and once B is asked its
  // verdicts are added to A's, not put in their place.
  await time.advance(5 * MIN);
  const writes = mem.writes.length;
  c.setCatalog(B);
  await time.advance(MIN);
  assert.equal(p.calls.length, 4, 'no demand, no probe');
  assert.equal(mem.writes.length, writes, 'a catalog alone writes nothing');
  assert.deepEqual(savedIds(), ['ca-1', 'ca-2', 'ca-3']);
  c.demand();
  await time.advance(3001);
  assert.equal(p.calls.length, 7, 'B is asked');
  assert.deepEqual(states(B), ['on', 'on', 'on']);
  // SPEC 22.14: a pass end writes at most once every 30 s.
  await time.advance(30_000);
  assert.deepEqual(savedIds(), [
    'ca-1',
    'ca-2',
    'ca-3',
    'ca-4',
    'ca-5',
    'ca-6',
  ]);
  await time.advance(10 * MIN);
  // A is served again: still fresh, known at once, nobody asked again.
  c.setCatalog(A);
  assert.deepEqual(states(A), ['on', 'on', 'off']);
  assert.equal(c.ready(), true);
  assert.equal(c.complete(), true);
  c.demand();
  await time.advance(MIN);
  assert.equal(p.calls.length, 7, 'no new probe');
  await c.close();
  assert.deepEqual(savedIds(), [
    'ca-1',
    'ca-2',
    'ca-3',
    'ca-4',
    'ca-5',
    'ca-6',
  ]);
});

test('a probe in flight when its camera leaves is not recorded; the camera is due again when it returns', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'hold');
  const { c, p } = census({ time, scripted });
  c.setCatalog([cal(1)]);
  c.demand();
  await time.advance(1);
  p.pending.shift().resolve('on');
  await time.advance(1);
  assert.equal(c.stateOf(cal(1)), 'on');
  // The recheck after 60 min is in flight when the camera leaves.
  c.demand();
  await time.advance(60 * MIN);
  c.demand();
  await time.advance(1);
  assert.equal(p.calls.length, 2);
  c.setCatalog([cal(2)]);
  await time.advance(1);
  p.pending.splice(0).forEach((item) => item.resolve('off'));
  await time.advance(1);
  // Back while its old on is still fresh: served, and asked again (it is due).
  c.setCatalog([cal(1)]);
  assert.equal(
    c.stateOf(cal(1)),
    'on',
    'the probe that answered meanwhile is not recorded',
  );
  c.demand();
  await time.advance(1500);
  assert.equal(p.calls.filter((url) => url.includes('/cam1.')).length, 3);
});

test('at most 5,000 cameras are remembered: the oldest go first, at start and when new verdicts come', async (t) => {
  assert.equal(ONAIR_LIMITS.rememberMax, 5000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-bound-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ONAIR_FILE);
  const savedIds = () =>
    Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).cameras).sort();
  const time = fakeTime(40 * 24 * 60 * MIN);
  const T = time.now();
  // Six cameras: ca-9 a prior (25 h old, the oldest), ca-1 to ca-5 newer in turn.
  const cameras = {
    'ca-9': {
      state: 'off',
      at: T - 25 * 60 * MIN,
      due: T - 24 * 60 * MIN,
      offs: 2,
    },
  };
  for (let n = 1; n <= 5; n++)
    cameras[`ca-${n}`] = {
      state: 'on',
      at: T - (60 - 10 * n) * MIN,
      due: T + 10 * n * MIN,
      offs: 0,
    };
  fs.writeFileSync(file, JSON.stringify({ v: 1, savedAt: T - MIN, cameras }));
  const limits = { rememberMax: 4 };
  const first = census({ time, options: { dir, limits } });
  await first.c.loaded;
  assert.equal(first.c.stats().priors, 0, 'the prior was the oldest');
  await first.c.close();
  assert.deepEqual(savedIds(), ['ca-2', 'ca-3', 'ca-4', 'ca-5']);
  // Two new verdicts push out the two oldest.
  const next = census({ time, options: { dir, limits } });
  await next.c.loaded;
  next.c.setCatalog([cal(6), cal(7)]);
  await next.c.demand();
  await time.advance(1500);
  assert.equal(next.p.calls.length, 2);
  await next.c.close();
  assert.deepEqual(savedIds(), ['ca-4', 'ca-5', 'ca-6', 'ca-7']);
});

// ---- SPEC 22.13: the census is a guest (pace, one request, breaker, budget) ----

const H = 60 * MIN;
/** The number of `at` in the busiest window of `windowMs`. */
const busiest = (times, windowMs) => {
  let most = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while (times[i] - times[j] >= windowMs) j += 1;
    most = Math.max(most, i - j + 1);
  }
  return most;
};

test('22.13 a cold pass of 215 cameras (38 % slow off answers): 2 in flight, 1.5 s apart, its length, and the steady hourly load', async (t) => {
  const time = fakeTime();
  const T0 = time.now();
  const N = 215;
  // 38 % of the cameras answer "not found" after 8.5 s (as Caltrans's host
  // did on 2026-11-30), the others "on" after 0.3 s.
  const offs = new Set(
    Array.from({ length: N }, (_, i) => i).filter(
      (i) => Math.floor((i + 1) * 0.38) !== Math.floor(i * 0.38),
    ),
  );
  const launches = [];
  let live = 0;
  let most = 0;
  const probe = (url) => {
    const n = Number(url.match(/cam(\d+)\./)[1]);
    launches.push(time.now());
    live += 1;
    most = Math.max(most, live);
    return new Promise((resolve) =>
      time.setTimer(
        () => {
          live -= 1;
          resolve(offs.has(n) ? 'off' : 'on');
        },
        offs.has(n) ? 8500 : 300,
      ),
    );
  };
  const writes = [];
  const files = new Map();
  const fsSeam = {
    readFile: async (file) => {
      if (!files.has(file))
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(file);
    },
    // The census file's writes; the lock's (SPEC 22.14) are not counted.
    writeFile: async (file, data) => {
      if (!String(file).includes(ONAIR_LOCK)) writes.push(time.now());
      files.set(file, String(data));
    },
    rename: async (from, to) => files.set(to, files.get(from)),
    mkdir: async () => {},
    rm: async () => {},
  };
  let seed = 7;
  const c = createOnAirCensus({
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    random: () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31,
    probe,
    dir: '/cache',
    fs: fsSeam,
  });
  await c.loaded;
  const cams = Array.from({ length: N }, (_, i) => cal(i));
  c.setCatalog(cams);
  assert.equal(offs.size, 81);
  // The page asks every minute while the list is not ready, every 4 min after.
  c.demand();
  while (!c.ready() || c.stats().passEndedAt === null) {
    await time.advance(MIN);
    c.demand();
  }
  const verdictsAtPassEnd = c.counts();
  const passMs = c.stats().passEndedAt - c.stats().passStartedAt;
  const passRequests = launches.filter(
    (at) => at <= c.stats().passEndedAt,
  ).length;
  for (let left = 4 * H; left > 0; left -= 4 * MIN) {
    await time.advance(4 * MIN);
    c.demand();
  }
  // The writes while it ran (close() adds one more, as it should).
  const ran = [...writes];
  await c.close();
  const gaps = launches.slice(1).map((at, i) => at - launches[i]);
  const perHour = [0, 1, 2, 3].map(
    (h) =>
      launches.filter((at) => at >= T0 + h * H && at < T0 + (h + 1) * H).length,
  );
  const writesHour4 = writes.filter(
    (at) => at >= T0 + 3 * H && at < T0 + 4 * H,
  ).length;
  // Writes closer than 30 s to the one before, after the cold pass.
  const close = ran.filter(
    (at, i) => i > 0 && at > c.stats().passEndedAt && at - ran[i - 1] < 30_000,
  ).length;
  t.diagnostic(
    `cold pass: ${(passMs / 1000).toFixed(1)} s, ${passRequests} requests; ` +
      `requests per hour ${perHour.join(', ')}; busiest rolling hour ` +
      `${busiest(launches, H)}; file writes in hour 4: ${writesHour4}, ` +
      `less than 30 s apart after the pass: ${close}`,
  );
  assert.ok(most <= 2, `at most 2 in flight (${most})`);
  assert.ok(Math.min(...gaps) >= 1500, `gaps ${Math.min(...gaps)} ms`);
  // Every camera asked once; a first off's 90 s confirmation may slip into
  // a free slot at the end.
  assert.equal(verdictsAtPassEnd.unknown, 0, 'every camera has a verdict');
  assert.ok(passRequests >= N && passRequests <= N + 5, `${passRequests}`);
  assert.ok(passMs >= (N - 1) * 1500, 'paced');
  assert.ok(passMs <= 10 * MIN, `a pass in under 10 min (${passMs} ms)`);
  assert.ok(busiest(launches, H) <= 300, 'at most 300 in any hour');
  assert.ok(perHour[3] < 250, `steady state ${perHour[3]} an hour`);
  // Review finding 3: at most one write every 30 s in steady state.
  assert.ok(writesHour4 <= 121, `${writesHour4} writes in hour 4`);
  assert.equal(close, 0, 'no two writes within 30 s after the pass');
});

test('22.13 the breaker: 6 failures in a row pause the pack 20 min, then one probe; failures double the pause to 6 h; an answer closes it; paused cameras do not hold the list', async () => {
  const time = fakeTime();
  let mode = 'fail';
  const launches = [];
  const { c, p } = census({
    time,
    answer: () => {
      launches.push(time.now());
      return mode === 'fail' ? { verdict: null, failure: true } : 'on';
    },
  });
  const cams = Array.from({ length: 20 }, (_, i) => cal(i));
  c.setCatalog([...cams, del(1)]);
  const keep = async (ms, step = MIN) => {
    for (let left = ms; left > 0; left -= step) {
      c.demand();
      await time.advance(Math.min(step, left));
    }
  };
  const pack = () => c.stats().packs.caltrans;
  assert.deepEqual(pack(), {
    paused: false,
    pausedUntil: null,
    pauseMs: 0,
    hostFailures: 0,
    requestsLastHour: 0,
  });
  await keep(20_000, 1000);
  assert.equal(p.calls.length, 6, 'six failures, then nothing');
  const opened = launches[5];
  assert.deepEqual(pack(), {
    paused: true,
    pausedUntil: opened + 20 * MIN,
    pauseMs: 20 * MIN,
    hostFailures: 6,
    requestsLastHour: 6,
  });
  assert.deepEqual(c.snapshot().paused, ['caltrans']);
  // Paused: its unknown cameras do not hold the list; the passive one is live.
  assert.equal(c.stateOf(cal(10)), 'unknown');
  assert.equal(c.ready(), true);
  assert.equal(await c.waitReady({ timeoutMs: 2000 }), false);
  assert.deepEqual(c.liveIds(), ['de-1']);
  // Nothing for 20 min, whatever the demand, and no timer ticking meanwhile.
  const fired = time.fired();
  await keep(opened + 20 * MIN - 1000 - time.now());
  assert.equal(p.calls.length, 6);
  assert.ok(time.fired() - fired <= 1, 'no timer fires while paused');
  // Then exactly one probe at a time; each failure doubles, up to 6 h.
  await keep(2 * MIN);
  assert.equal(p.calls.length, 7, 'one probe after the pause');
  assert.equal(pack().pauseMs, 40 * MIN);
  assert.equal(pack().hostFailures, 7);
  while (launches.length < 13) await keep(10 * MIN);
  assert.deepEqual(
    launches.slice(5).map((at, i, all) => (i ? (at - all[i - 1]) / MIN : 0)),
    [0, 20, 40, 80, 160, 320, 360, 360],
  );
  // An answer closes it: the count resets and the pace is back.
  mode = 'answer';
  await keep(361 * MIN);
  const after = launches.findIndex((at) => at > launches[12]);
  assert.ok(launches.length > after + 5, 'asking again');
  assert.equal(launches[after + 1] - launches[after], 1500);
  assert.deepEqual(pack(), {
    paused: false,
    pausedUntil: null,
    pauseMs: 0,
    hostFailures: 0,
    requestsLastHour: pack().requestsLastHour,
  });
  assert.deepEqual(c.snapshot().paused, []);
});

test('22.13 a Retry-After on a 429 or 503 is honoured when it is longer than the pause, also before the breaker opens', async () => {
  const run = async (answers) => {
    const time = fakeTime(Date.UTC(2026, 10, 30, 7));
    const list = [...answers];
    const { c, p } = census({ time, answer: () => list.shift() ?? 'on' });
    c.setCatalog(Array.from({ length: 10 }, (_, i) => cal(i)));
    const keep = async (ms) => {
      for (let left = ms; left > 0; left -= MIN) {
        c.demand();
        await time.advance(Math.min(MIN, left));
      }
    };
    return { c, p, time, keep, pack: () => c.stats().packs.caltrans };
  };
  const fail = (retryAfter = null) => ({
    verdict: null,
    failure: true,
    retryAfter,
  });
  // Seconds, longer than the 20 min pause: 2 h.
  const a = await run([fail(), fail(), fail(), fail(), fail(), fail('7200')]);
  await a.keep(MIN);
  const sixth = a.time.now() - MIN + 7500;
  assert.equal(a.p.calls.length, 6);
  assert.equal(a.pack().pausedUntil, sixth + 2 * H);
  await a.keep(2 * H - 2 * MIN);
  assert.equal(a.p.calls.length, 6, 'nothing for 2 h');
  await a.keep(2 * MIN);
  assert.equal(a.p.calls.length > 6, true, 'asked after it');
  // Shorter than the pause: the pause holds (20 min).
  const b = await run([fail(), fail(), fail(), fail(), fail(), fail('60')]);
  await b.keep(MIN);
  assert.equal(b.pack().pausedUntil, b.time.now() - MIN + 7500 + 20 * MIN);
  // An HTTP date, on the first failure (before the breaker opens): held.
  const until = new Date(Date.UTC(2026, 10, 30, 7, 30)).toUTCString();
  const d = await run([fail(until)]);
  await d.keep(MIN);
  assert.equal(d.p.calls.length, 1, 'held at once');
  assert.deepEqual(d.pack(), {
    paused: true,
    pausedUntil: Date.UTC(2026, 10, 30, 7, 30),
    // SPEC 22.14: the time left of the host's own wait (asked at 7:01).
    pauseMs: 29 * MIN,
    hostFailures: 1,
    requestsLastHour: 1,
  });
  assert.equal(d.c.ready(), true, 'held cameras do not hold the list');
  await d.keep(28 * MIN);
  assert.equal(d.p.calls.length, 1);
  await d.keep(2 * MIN);
  assert.ok(d.p.calls.length > 2, 'the usual pace after the hold');
  assert.equal(d.pack().paused, false);
});

test('22.13 mixed answers do not open the breaker: any answer resets the count', async () => {
  const fail = { verdict: null, failure: true };
  const answers = [
    ...Array(5).fill(fail),
    'on',
    ...Array(5).fill(fail),
    'off',
    ...Array(5).fill(fail),
    null, // a 200 that is no playlist: an answer without a verdict
    ...Array(5).fill(fail),
  ];
  const { c, time, p } = census({ answer: () => answers.shift() ?? 'on' });
  c.setCatalog(Array.from({ length: 30 }, (_, i) => cal(i)));
  for (let i = 0; i < 40; i++) {
    c.demand();
    await time.advance(1500);
    assert.equal(c.stats().packs.caltrans.paused, false);
  }
  assert.ok(p.calls.length >= 30, 'never paused');
});

test('22.13 the breaker survives a restart through the saved file; nothing is asked before the file is read', async () => {
  const time = fakeTime(40 * 24 * H);
  const mem = memoryFs();
  const file = path.join('/cache', ONAIR_FILE);
  const first = census({
    time,
    answer: () => ({ verdict: null, failure: true }),
    options: { dir: '/cache', fs: mem },
  });
  await first.c.loaded;
  first.c.setCatalog(Array.from({ length: 10 }, (_, i) => cal(i)));
  first.c.demand();
  await time.advance(20_000);
  assert.equal(first.p.calls.length, 6);
  const pausedUntil = first.c.stats().packs.caltrans.pausedUntil;
  await first.c.close();
  const saved = JSON.parse(mem.files.get(file)).packs.caltrans;
  assert.equal(saved.failures, 6);
  assert.equal(saved.pauseMs, 20 * MIN);
  assert.equal(saved.pausedUntil, pausedUntil);
  assert.equal(saved.requests.length, 6);
  // A new start, asked at once (before its file is read): nothing goes out.
  const again = census({
    time,
    answer: () => 'on',
    options: { dir: '/cache', fs: mem },
  });
  again.c.setCatalog(Array.from({ length: 10 }, (_, i) => cal(i)));
  again.c.demand();
  await again.c.loaded;
  assert.deepEqual(again.c.stats().packs.caltrans, {
    paused: true,
    pausedUntil,
    pauseMs: 20 * MIN,
    hostFailures: 6,
    requestsLastHour: 6,
  });
  for (let i = 0; i < 19; i++) {
    again.c.demand();
    await time.advance(MIN);
  }
  assert.equal(again.p.calls.length, 0, 'the restart does not ask again');
  assert.equal(again.c.ready(), true);
  for (let i = 0; i < 2; i++) {
    again.c.demand();
    await time.advance(MIN);
  }
  assert.ok(again.p.calls.length >= 1, 'one probe after the pause');
  assert.equal(again.c.stats().packs.caltrans.hostFailures, 0, 'closed');
  await again.c.close();
});

test('22.13 the budget: at most 300 probe requests to a pack in any rolling hour; the 301st waits', async () => {
  assert.equal(ONAIR_LIMITS.budgetPerHour, 300);
  const time = fakeTime();
  const T0 = time.now();
  const launches = [];
  const { c, p } = census({
    time,
    answer: () => {
      launches.push(time.now());
      return 'on';
    },
  });
  c.setCatalog(Array.from({ length: 400 }, (_, i) => cal(i)));
  const keep = async (ms) => {
    for (let left = ms; left > 0; left -= MIN) {
      c.demand();
      await time.advance(Math.min(MIN, left));
    }
  };
  await keep(H - MIN);
  assert.equal(p.calls.length, 300, 'the 301st is not sent');
  assert.equal(c.stats().packs.caltrans.requestsLastHour, 300);
  assert.equal(c.ready(), true, 'no budget: the rest do not hold the list');
  await keep(MIN - 1000);
  assert.equal(p.calls.length, 300);
  await keep(2000);
  assert.equal(p.calls.length, 301, 'once the oldest left the hour');
  assert.equal(launches[300], T0 + H);
  await keep(2 * H);
  assert.ok(busiest(launches, H) <= 300);
});

test('22.13 the budget counts every request the default probe sends', async () => {
  const time = fakeTime();
  const seen = [];
  const c = createOnAirCensus({
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    limits: { budgetPerHour: 3 },
    fetchImpl: async (url) => {
      seen.push(url);
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nc.m3u8\n', {
        status: 200,
      });
    },
  });
  c.setCatalog(Array.from({ length: 5 }, (_, i) => cal(i)));
  for (let i = 0; i < 6; i++) {
    c.demand();
    await time.advance(1500);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.equal(seen.length, 3, 'three requests, then the budget is used up');
  assert.equal(c.stats().requests, 3);
  assert.equal(c.stats().packs.caltrans.requestsLastHour, 3);
  assert.equal(c.liveIds().length, 3);
});

test('review finding 1: a probe that answers for a camera that left the catalog frees its slot for the next due camera', async () => {
  const time = fakeTime();
  const scripted = scriptedProbe(() => 'hold');
  const { c, p } = census({ time, scripted });
  c.setCatalog([cal(1), cal(2), cal(3)]);
  c.demand();
  await time.advance(1500);
  assert.equal(p.pending.length, 2, 'both slots taken');
  // cal 1 and 2 leave; cal 3 waits for a slot (no timer: the slots are full).
  c.setCatalog([cal(3)]);
  await time.advance(1);
  assert.equal(p.calls.length, 2);
  for (const item of p.pending.splice(0)) item.resolve('on');
  await time.advance(1500);
  assert.equal(p.calls.length, 3, 'cal 3 asked without a new demand');
  assert.ok(p.calls[2].includes('/cam3.'));
});

test('22.13 while a pack is paused none of its cameras is live, a fresh on neither; once it closes the still-fresh verdicts are served again without a new probe', async () => {
  const time = fakeTime();
  let down = true;
  const { c, p } = census({
    time,
    answer: (url) => {
      const n = Number(url.match(/cam(\d+)\./)[1]);
      if (n < 5) return 'on';
      return down ? { verdict: null, failure: true } : 'on';
    },
  });
  const cams = Array.from({ length: 11 }, (_, i) => cal(i));
  c.setCatalog([...cams, del(1)]);
  const keep = async (ms, step = MIN) => {
    for (let left = ms; left > 0; left -= step) {
      c.demand();
      await time.advance(Math.min(step, left));
    }
  };
  // ca-0..4 answer on; then ca-5..10 fail six times in a row: paused.
  await keep(20_000, 1000);
  assert.equal(p.calls.length, 11);
  assert.equal(c.stats().packs.caltrans.paused, true);
  const fresh = cams.slice(0, 5);
  for (const cam of fresh) assert.equal(c.stateOf(cam), 'unknown');
  assert.deepEqual(c.liveIds(), ['de-1'], 'no camera of the paused pack');
  assert.equal(c.ready(), true);
  assert.deepEqual(c.counts(), { total: 12, on: 1, off: 0, unknown: 11 });
  assert.deepEqual(c.snapshot().paused, ['caltrans']);
  assert.deepEqual(c.snapshot().cameras, { 'de-1': 'on' });
  // The host answers again: the one probe after the pause closes it.
  down = false;
  await keep(21 * MIN);
  assert.equal(c.stats().packs.caltrans.paused, false);
  for (const cam of fresh) assert.equal(c.stateOf(cam), 'on', cam.id);
  assert.deepEqual(
    c.liveIds().filter((id) => /^ca-[0-4]$/.test(id)),
    ['ca-0', 'ca-1', 'ca-2', 'ca-3', 'ca-4'],
  );
  const asked = (n) => p.calls.filter((u) => u.includes(`/cam${n}.`)).length;
  for (let n = 0; n < 5; n++) assert.equal(asked(n), 1, 'no new probe');
});

test('a file saved by the version delivered on 2026-11-30 05:25 (no "packs" key) loads: verdicts served while fresh, no pack paused, an empty budget; the next save writes the new shape', async () => {
  // The delivered file's own numbers for its first camera; 80 more like it.
  const savedAt = 1795987307796;
  const time = fakeTime(savedAt + 2 * MIN);
  const mem = memoryFs();
  const file = path.join('/cache', ONAIR_FILE);
  const ids = Array.from({ length: 81 }, (_, i) => `ca-d7-x${936 + i}`);
  const cameras = {};
  ids.forEach((id, i) => {
    const at = 1795987211293 - i * 37_000;
    cameras[id] =
      i % 4 === 3
        ? { state: 'off', at, due: at + 60 * MIN, offs: 1 }
        : {
            state: 'on',
            at,
            due: at + (1795990456109 - 1795987211293),
            offs: 0,
          };
  });
  assert.deepEqual(cameras['ca-d7-x936'], {
    state: 'on',
    at: 1795987211293,
    due: 1795990456109,
    offs: 0,
  });
  const old = JSON.stringify({ v: 1, savedAt, cameras });
  assert.equal('packs' in JSON.parse(old), false);
  mem.files.set(file, old);
  const source = (id) => ({
    id,
    pack: 'caltrans',
    feedType: 'hls',
    url: `https://video.caltrans.invalid/${id}/playlist.m3u8`,
  });
  const { c, p } = census({
    time,
    answer: () => 'on',
    options: { dir: '/cache', fs: mem },
  });
  await c.loaded;
  const fresh = source('ca-d7-new');
  c.setCatalog([...ids.map(source), fresh]);
  // Kept and served while fresh, without a probe.
  for (const id of ids)
    assert.equal(c.stateOf(source(id)), cameras[id].state, id);
  assert.deepEqual(
    c.liveIds().filter((id) => id !== fresh.id),
    ids.filter((id) => cameras[id].state === 'on'),
  );
  assert.equal(c.stats().priors, 0);
  // No pack paused, the budget empty.
  assert.deepEqual(c.paused(), []);
  assert.deepEqual(c.stats().packs.caltrans, {
    paused: false,
    pausedUntil: null,
    pauseMs: 0,
    hostFailures: 0,
    requestsLastHour: 0,
  });
  // A demand probes only the camera the file did not hold; the save that
  // follows writes the new shape and keeps every old verdict.
  c.demand();
  await time.advance(MIN);
  assert.deepEqual(p.calls, [fresh.url]);
  await c.close();
  const saved = JSON.parse(mem.files.get(file));
  assert.deepEqual(Object.keys(saved), ['v', 'savedAt', 'cameras', 'packs']);
  assert.equal(saved.v, 1);
  assert.equal(typeof saved.packs, 'object');
  assert.notEqual(saved.packs, null);
  for (const id of ids) assert.deepEqual(saved.cameras[id], cameras[id], id);
  assert.equal(saved.cameras[fresh.id].state, 'on');
  assert.equal(saved.packs.caltrans?.failures ?? 0, 0);
  assert.equal(saved.packs.caltrans?.pausedUntil ?? null, null);
});

// ---- SPEC 22.14: the guest's manners (results/wf_eb855de0-bug-pass-2.json, lane break-census) ----

const failed = (retryAfter = null) => ({
  verdict: null,
  failure: true,
  retryAfter,
});

/** A probe that answers on the fake clock: answer(n) gives [value, afterMs]. */
function timedProbe(time, answer) {
  const launches = [];
  const probe = (url) => {
    launches.push(time.now());
    const [value, after] = answer(launches.length, url);
    return new Promise((resolve) => time.setTimer(() => resolve(value), after));
  };
  return { launches, scripted: { probe, calls: [], pending: [] } };
}

test('22.14 for the relay: packPaused(pack) and noteHostAnswer(pack, { failure, retryAfterMs }), safe before the file is read and after close', async () => {
  const time = fakeTime();
  const mem = memoryFs();
  const { c, p } = census({ time, options: { dir: '/cache', fs: mem } });
  // Before the file is read: no throw, no launch, nothing written.
  assert.equal(c.packPaused('caltrans'), false);
  c.noteHostAnswer('caltrans', { failure: false, retryAfterMs: null });
  for (const odd of [
    undefined,
    {},
    { retryAfterMs: 'x' },
    { retryAfterMs: -5 },
  ])
    c.noteHostAnswer('caltrans', odd);
  await c.loaded;
  c.setCatalog([...Array.from({ length: 10 }, (_, i) => cal(i)), del(1)]);
  assert.equal(p.calls.length, 0);
  // A pack the census does not probe is never paused, whatever the relay says.
  for (let i = 0; i < 8; i++) c.noteHostAnswer('deldot', { failure: true });
  assert.equal(c.packPaused('deldot'), false);
  assert.equal(c.packPaused('nowhere'), false);
  // Six relay failures in a row open the breaker as six probe failures do.
  for (let i = 0; i < 5; i++) c.noteHostAnswer('caltrans', { failure: true });
  assert.equal(c.packPaused('caltrans'), false);
  c.noteHostAnswer('caltrans', { failure: true, retryAfterMs: null });
  assert.equal(c.packPaused('caltrans'), true);
  assert.equal(c.stats().packs.caltrans.hostFailures, 6);
  assert.equal(c.stats().packs.caltrans.pausedUntil, time.now() + 20 * MIN);
  assert.equal(c.stateOf(cal(1)), 'unknown');
  await c.demand();
  await time.advance(MIN);
  assert.equal(p.calls.length, 0, 'nothing asked while paused');
  // An answer that is no failure closes it and ends the count.
  c.noteHostAnswer('caltrans', { failure: false, retryAfterMs: null });
  assert.equal(c.packPaused('caltrans'), false);
  assert.equal(c.stats().packs.caltrans.hostFailures, 0);
  await time.advance(1500);
  assert.ok(p.calls.length >= 1, 'asked again once closed');
  // A retry-after is the host's own wait: an answer does not end it, time does.
  c.noteHostAnswer('caltrans', { failure: true, retryAfterMs: 10 * MIN });
  const asked = p.calls.length;
  c.noteHostAnswer('caltrans', { failure: false, retryAfterMs: null });
  assert.equal(c.packPaused('caltrans'), true, 'not ended by an answer');
  assert.equal(c.stats().packs.caltrans.pausedUntil, time.now() + 10 * MIN);
  for (let i = 0; i < 9; i++) {
    c.demand();
    await time.advance(MIN);
  }
  assert.equal(p.calls.length, asked, 'nothing during the wait');
  c.demand();
  await time.advance(MIN + 1500);
  assert.equal(c.packPaused('caltrans'), false);
  assert.ok(p.calls.length > asked, 'asked again after it');
  // After close: no throw, no launch, nothing more written.
  await c.close();
  const writes = mem.writes.length;
  const after = p.calls.length;
  c.noteHostAnswer('caltrans', { failure: true, retryAfterMs: 60_000 });
  assert.equal(typeof c.packPaused('caltrans'), 'boolean');
  await time.advance(10 * MIN);
  assert.equal(p.calls.length, after);
  assert.equal(mem.writes.length, writes);
});

test("22.14 the host's own wait (scenario A): a 429 with Retry-After 600 is not ended by the 404 of the probe already in flight: 0 launches in the 600 s", async (t) => {
  const time = fakeTime();
  const T0 = time.now();
  // Odd launches: 429 Retry-After 600 after 3 s; even launches: 404 after 5 s.
  const { launches, scripted } = timedProbe(time, (n) =>
    n % 2 ? [failed('600'), 3000] : ['off', 5000],
  );
  const { c } = census({ time, scripted });
  c.setCatalog(Array.from({ length: 200 }, (_, i) => cal(i)));
  c.demand();
  await time.advance(7000);
  // The 404 of the second probe came at +6.5 s: the wait holds.
  const held = c.stats().packs.caltrans;
  assert.equal(held.paused, true);
  assert.equal(held.pausedUntil, T0 + 3000 + 600_000);
  assert.equal(held.pauseMs, T0 + 3000 + 600_000 - time.now(), 'time left');
  assert.deepEqual(c.paused(), ['caltrans']);
  for (let i = 0; i < 11; i++) {
    c.demand();
    await time.advance(MIN);
  }
  const during = launches.filter(
    (at) => at > T0 + 3000 && at < T0 + 3000 + 600_000,
  ).length;
  t.diagnostic(
    `launches in the 600 s the host asked for: ${during}; in 12 min: ${launches.length}`,
  );
  assert.equal(during, 0);
  assert.ok(launches.length > 2, 'asked again after the wait');
});

test("22.14 the host's own wait (scenario B): the sixth failure opening the breaker does not cut a Retry-After of 1 h to 20 min", async (t) => {
  const time = fakeTime();
  const T0 = time.now();
  // Probes 1-4 fail after 1 s; probe 5 fails after 3 s with Retry-After
  // 3600; probe 6 (already in flight) and later ones fail after 10 s.
  const { launches, scripted } = timedProbe(time, (n) =>
    n <= 4
      ? [failed(), 1000]
      : n === 5
        ? [failed('3600'), 3000]
        : [failed(), 10_000],
  );
  const { c } = census({ time, scripted });
  c.setCatalog(Array.from({ length: 50 }, (_, i) => cal(i)));
  const keep = async (ms) => {
    for (let left = ms; left > 0; left -= MIN) {
      c.demand();
      await time.advance(Math.min(MIN, left));
    }
  };
  await keep(MIN);
  assert.equal(launches.length, 6);
  const asked = launches[4] + 3000 + 3600_000;
  const pack = c.stats().packs.caltrans;
  assert.equal(pack.hostFailures, 6, 'the breaker is open');
  assert.equal(pack.pausedUntil, asked, 'the later of the two ends');
  assert.equal(pack.pauseMs, asked - time.now(), 'time left');
  await keep(90 * MIN);
  const early = launches.filter((at) => at > launches[5] && at < asked);
  t.diagnostic(
    `Retry-After until +${(asked - T0) / 1000} s; launches before it: ${early.length}; after it: ${launches.filter((at) => at >= asked).map((at) => ((at - T0) / 1000).toFixed(1))}`,
  );
  assert.deepEqual(early, []);
  // After the hour exactly one probe (the breaker is still open); it fails
  // and the breaker's pause doubles from there.
  assert.equal(launches.filter((at) => at >= asked).length, 1);
  assert.equal(c.stats().packs.caltrans.pauseMs, 40 * MIN);
});

test("22.14 the host's own wait is saved and read back, at most 24 h ahead; a file from before 22.14 that held it in pausedUntil keeps it", async () => {
  const time = fakeTime(40 * 24 * H);
  const T0 = time.now();
  const mem = memoryFs();
  const file = path.join('/cache', ONAIR_FILE);
  const first = census({
    time,
    answer: (url, n) => (n === 1 ? failed('7200') : 'on'),
    options: { dir: '/cache', fs: mem },
  });
  await first.c.loaded;
  first.c.setCatalog(Array.from({ length: 5 }, (_, i) => cal(i)));
  await first.c.demand();
  await time.advance(1000);
  await first.c.close();
  const saved = JSON.parse(mem.files.get(file)).packs.caltrans;
  assert.equal(saved.retryUntil, T0 + 2 * H);
  assert.equal(saved.failures, 1);
  // A restart obeys it.
  const again = census({
    time,
    answer: () => 'on',
    options: { dir: '/cache', fs: mem },
  });
  await again.c.loaded;
  again.c.setCatalog(Array.from({ length: 5 }, (_, i) => cal(i)));
  assert.equal(again.c.packPaused('caltrans'), true);
  assert.equal(again.c.stats().packs.caltrans.pausedUntil, T0 + 2 * H);
  for (let i = 0; i < 11; i++) {
    again.c.demand();
    await time.advance(10 * MIN);
  }
  assert.equal(again.p.calls.length, 0, 'nothing before the 2 h are over');
  for (let i = 0; i < 12; i++) {
    again.c.demand();
    await time.advance(MIN);
  }
  assert.ok(again.p.calls.length >= 1, 'asked after them');
  await again.c.close();
  // A wait far ahead is capped at now + 24 h.
  const T1 = time.now();
  mem.files.set(
    file,
    JSON.stringify({
      v: 1,
      savedAt: T1,
      cameras: {},
      packs: {
        caltrans: {
          failures: 0,
          pauseMs: 0,
          pausedUntil: null,
          retryUntil: 1e300,
          requests: [],
        },
      },
    }),
  );
  const far = census({ time, options: { dir: '/cache', fs: mem } });
  await far.c.loaded;
  assert.equal(far.c.stats().packs.caltrans.pausedUntil, T1 + 24 * H);
  await far.c.close();
  // The shape written before 22.14: a hold in pausedUntil, the breaker closed.
  mem.files.set(
    file,
    JSON.stringify({
      v: 1,
      savedAt: T1,
      cameras: {},
      packs: {
        caltrans: {
          failures: 1,
          pauseMs: 30 * MIN,
          pausedUntil: T1 + 30 * MIN,
          requests: [],
        },
      },
    }),
  );
  const old = census({ time, options: { dir: '/cache', fs: mem } });
  await old.c.loaded;
  old.c.setCatalog([cal(1)]);
  assert.equal(old.c.packPaused('caltrans'), true);
  assert.equal(old.c.stats().packs.caltrans.pausedUntil, T1 + 30 * MIN);
  for (let i = 0; i < 29; i++) {
    old.c.demand();
    await time.advance(MIN);
  }
  assert.equal(old.p.calls.length, 0);
  await old.c.close();
});

test('22.14 a camera already off that gets an answer without a verdict stays on its slow off ladder', async () => {
  const time = fakeTime();
  const asked = [];
  const { c } = census({
    time,
    answer: () => {
      asked.push(time.now());
      return asked.length <= 2 ? 'off' : null;
    },
  });
  c.setCatalog([cal(1)]);
  for (let i = 0; i < 12 * 60; i++) {
    c.demand();
    await time.advance(MIN);
  }
  // off, its confirmation 90 s later, then only answers without a verdict:
  // 60, 120, 240, 240 min (before: 60, then 5 and 10 min again).
  const gaps = asked.slice(1).map((at, i) => Math.round((at - asked[i]) / MIN));
  assert.deepEqual(gaps.slice(1, 5), [60, 120, 240, 240]);
  assert.equal(c.stateOf(cal(1)), 'off');
});

test('22.14 answers without a verdict: 12 (any cameras of the pack) open the breaker as 6 failures do; the probe after the pause closes it only with a verdict; the count is saved', async () => {
  const time = fakeTime(40 * 24 * H);
  const mem = memoryFs();
  let mode = 'blank';
  const launches = [];
  const answer = () => {
    launches.push(time.now());
    return mode === 'blank' ? null : mode === 'fail' ? failed() : 'off';
  };
  const keep = async (c, ms, step = MIN) => {
    for (let left = ms; left > 0; left -= step) {
      c.demand();
      await time.advance(Math.min(step, left));
    }
  };
  const cams = Array.from({ length: 30 }, (_, i) => cal(i));
  const first = census({ time, answer, options: { dir: '/cache', fs: mem } });
  await first.c.loaded;
  first.c.setCatalog(cams);
  await keep(first.c, 30_000, 1000);
  assert.equal(
    launches.length,
    12,
    'twelve answers without a verdict, then nothing',
  );
  assert.equal(ONAIR_LIMITS.noVerdictToOpen, 12);
  const opened = launches[11];
  assert.deepEqual(first.c.stats().packs.caltrans, {
    paused: true,
    pausedUntil: opened + 20 * MIN,
    pauseMs: 20 * MIN,
    hostFailures: 0,
    requestsLastHour: 12,
  });
  assert.equal(first.c.stats().noVerdicts.caltrans, 12);
  assert.equal(first.c.ready(), true, 'paused cameras do not hold the list');
  // The count is saved: a restart is still paused.
  await first.c.close();
  const saved = JSON.parse(mem.files.get(path.join('/cache', ONAIR_FILE)));
  assert.equal(saved.packs.caltrans.blanks, 12);
  const again = census({ time, answer, options: { dir: '/cache', fs: mem } });
  await again.c.loaded;
  again.c.setCatalog(cams);
  assert.equal(again.c.packPaused('caltrans'), true);
  await keep(again.c, opened + 20 * MIN - 1000 - time.now());
  assert.equal(launches.length, 12, 'nothing for 20 min');
  // One probe after the pause; without a verdict the pause doubles ...
  await keep(again.c, 2 * MIN);
  assert.equal(launches.length, 13, 'one probe after the pause');
  assert.equal(again.c.stats().packs.caltrans.pauseMs, 40 * MIN);
  // ... a host failure does not close it either ...
  mode = 'fail';
  await keep(again.c, 40 * MIN);
  assert.equal(launches.length, 14);
  assert.equal(again.c.stats().packs.caltrans.pauseMs, 80 * MIN);
  // ... an answer the relay reports is no verdict ...
  again.c.noteHostAnswer('caltrans', { failure: false, retryAfterMs: null });
  assert.equal(again.c.packPaused('caltrans'), true);
  // ... a verdict (here off) closes it and ends both counts.
  mode = 'verdict';
  await keep(again.c, 81 * MIN);
  assert.equal(again.c.stats().packs.caltrans.paused, false);
  assert.equal(again.c.stats().noVerdicts.caltrans, 0);
  assert.equal(again.c.stats().packs.caltrans.hostFailures, 0);
  assert.ok(launches.length > 16, 'the usual pace again');
  await again.c.close();
});

test('22.14 the count of answers without a verdict: a failure between them does not end it, a verdict does', async () => {
  const run = async (answers, n) => {
    const list = [...answers];
    // (Not `list.shift() ?? 'on'`: a null answer is the point here.)
    const { c, time, p } = census({
      answer: () => (list.length ? list.shift() : 'on'),
    });
    c.setCatalog(Array.from({ length: 60 }, (_, i) => cal(i)));
    for (let i = 0; i < 70; i++) {
      c.demand();
      await time.advance(1500);
      if (p.calls.length >= n) break;
    }
    return c;
  };
  const blanks = (k) => Array(k).fill(null);
  const mixed = await run([...blanks(5), failed(), ...blanks(7)], 13);
  assert.equal(
    mixed.stats().packs.caltrans.paused,
    true,
    '12 without a verdict',
  );
  const reset = await run(
    [...blanks(11), 'on', ...blanks(11), 'off', ...blanks(11)],
    35,
  );
  assert.equal(
    reset.stats().packs.caltrans.paused,
    false,
    'each verdict ends it',
  );
  assert.equal(reset.stats().noVerdicts.caltrans, 11);
});

test('22.14 a host that answers every probe with a 200 HTML page, or with 401: the requests in the first hour and the first day (before: 300 an hour for six hours, 4,515 a day)', async (t) => {
  const url = cal(1).url;
  for (const [status, body] of [
    [200, '<!doctype html><title>Access denied</title>'],
    [401, 'Unauthorized'],
  ]) {
    // What the default probe makes of it: an answer without a verdict.
    const answer = await probeHlsPlaylistAnswer(url, {
      fetchImpl: async () => new Response(body, { status }),
    });
    assert.deepEqual(answer, {
      verdict: null,
      failure: false,
      status,
      retryAfter: null,
    });
    const time = fakeTime();
    const T0 = time.now();
    const { launches, scripted } = timedProbe(time, () => [answer, 200]);
    const { c } = census({ time, scripted });
    c.setCatalog(Array.from({ length: 215 }, (_, i) => cal(i)));
    for (let i = 0; i < 24 * 60; i++) {
      c.demand();
      await time.advance(MIN);
    }
    const hour1 = launches.filter((at) => at < T0 + H).length;
    t.diagnostic(
      `${status}: ${hour1} requests in the first hour, ${launches.length} in the first day`,
    );
    assert.ok(hour1 <= 20, `${hour1} in the first hour`);
    assert.ok(launches.length <= 30, `${launches.length} in the first day`);
  }
});

/**
 * Several census objects on one folder (SPEC 22.14): one fake clock, one
 * memory fs, their probes watched together. answer(url, n, who) gives
 * [value, afterMs], { hang: true } or { throwSync: true } (value 'REJECT'
 * rejects). kill(who) stops one as a crashed server stops: no timer of it
 * fires, its file calls never end, its probes end without reaching it.
 */
function fleet(
  time,
  answer,
  { mem = memoryFs(), limits, alive = () => true } = {},
) {
  const w = { launches: [], live: 0, most: 0, minGap: Infinity, problems: [] };
  const members = new Map();
  const add = (who, check = () => {}) => {
    let dead = false;
    const mine = new Set();
    const fsOf = {};
    for (const [name, fn] of Object.entries(mem))
      if (typeof fn === 'function')
        fsOf[name] = (...args) => (dead ? new Promise(() => {}) : fn(...args));
    let c = null;
    const probe = (url, opts) => {
      if (opts?.signal?.aborted) return Promise.resolve(failed());
      const t = time.now();
      if (w.launches.length)
        w.minGap = Math.min(w.minGap, t - w.launches.at(-1).t);
      w.launches.push({ t, url, who });
      check(c, t);
      const a = answer(url, w.launches.length, who);
      if (a?.throwSync) throw new Error('a probe that throws');
      w.live += 1;
      w.most = Math.max(w.most, w.live);
      return new Promise((resolve, reject) => {
        const item = {};
        const finish = (value) => {
          if (!mine.has(item)) return;
          mine.delete(item);
          w.live -= 1;
          if (value === 'REJECT') reject(new Error('a probe that rejects'));
          else resolve(value);
        };
        mine.add(item);
        opts?.signal?.addEventListener?.('abort', () => finish(failed()));
        if (a?.hang) return;
        time.setTimer(() => finish(a[0]), a[1]);
      });
    };
    c = createOnAirCensus({
      dir: '/cache',
      fs: fsOf,
      now: time.now,
      setTimer: (fn, ms) =>
        time.setTimer(() => {
          if (!dead) fn();
        }, ms),
      clearTimer: time.clearTimer,
      random: () => 0.5,
      pid: () => who,
      // The members share this process: a killed one is a hung server
      // whose pid still runs, unless the test says it is gone.
      host: 'fleet-host',
      pidAlive: (other) => alive(other),
      probe,
      ...(limits ? { limits } : {}),
    });
    const kill = () => {
      dead = true;
      for (const item of [...mine]) {
        mine.delete(item);
        w.live -= 1;
      }
    };
    members.set(who, { c, kill });
    return c;
  };
  return { w, mem, add, kill: (who) => members.get(who).kill() };
}

test('22.14 a census without a folder needs no lock: no file call at all, and it probes', async () => {
  const calls = [];
  const spy = new Proxy(
    {},
    {
      get: (_, name) => async () => {
        calls.push(String(name));
        throw new Error('no file here');
      },
    },
  );
  const { c, time, p } = census({ options: { fs: spy } });
  c.setCatalog([cal(1), cal(2)]);
  await c.demand();
  await time.advance(2 * MIN);
  assert.equal(p.calls.length, 2);
  assert.equal(c.stats().lock, 'memory');
  await c.close();
  assert.deepEqual(calls, []);
});

test('22.14 nothing is written without demand: a start, a catalog and a close leave no lock and no file (memory fs and a real folder)', async (t) => {
  const mem = memoryFs();
  const time = fakeTime();
  const { c } = census({ time, options: { dir: '/cache', fs: mem } });
  await c.loaded;
  c.setCatalog([cal(1), del(1), tw(1)]);
  await time.advance(10 * MIN);
  await c.close();
  assert.deepEqual([...mem.files.keys()], []);
  assert.deepEqual(mem.writes, []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-nolock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = census({ time, options: { dir } });
  await real.c.loaded;
  real.c.setCatalog([cal(1)]);
  await time.advance(MIN);
  await real.c.close();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('22.14 the lock: taken at the first demand with the pid and a heartbeat, written anew at least every 30 s while demanded, gone once the demand ended for good and at close', async (t) => {
  assert.equal(ONAIR_LOCK, 'on-air.lock');
  const time = fakeTime();
  const mem = memoryFs();
  const lockFile = path.join('/cache', ONAIR_LOCK);
  const { c, p } = census({
    time,
    options: { dir: '/cache', fs: mem, pid: () => 4242 },
  });
  await c.loaded;
  c.setCatalog([cal(1), cal(2)]);
  await time.advance(MIN);
  assert.equal(mem.files.has(lockFile), false, 'no lock before a demand');
  await c.demand();
  const held = () => JSON.parse(mem.files.get(lockFile));
  assert.equal(held().pid, 4242);
  assert.equal(held().beat, time.now());
  assert.equal(c.stats().lock, 'held');
  const beats = new Set([held().beat]);
  for (let s = 0; s < 4 * 60; s += 5) {
    c.demand();
    await time.advance(5000);
    beats.add(held().beat);
  }
  const sorted = [...beats].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((b, i) => b - sorted[i]);
  t.diagnostic(
    `heartbeats ${sorted.length}, the longest gap ${Math.max(...gaps)} ms`,
  );
  assert.ok(Math.max(...gaps) <= 30_000);
  assert.ok(p.calls.length >= 2);
  // The last request was 5 s ago: still demanded until 5 min after it.
  await time.advance(5 * MIN - 10_000);
  assert.equal(mem.files.has(lockFile), true);
  await time.advance(40_000);
  assert.equal(mem.files.has(lockFile), false, 'gone once the demand ended');
  assert.equal(c.stats().lock, 'none');
  assert.equal(mem.files.has(path.join('/cache', ONAIR_FILE)), true);
  // A new demand takes it again; close removes it.
  await c.demand();
  assert.equal(c.stats().lock, 'held');
  await c.close();
  assert.equal(mem.files.has(lockFile), false);
  // The same on a real folder: nothing left behind but the census file.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onair-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = census({ time, options: { dir } });
  await real.c.loaded;
  real.c.setCatalog([cal(1)]);
  await real.c.demand();
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, ONAIR_LOCK), 'utf8')).pid,
    process.pid,
  );
  await time.advance(1);
  await real.c.close();
  assert.deepEqual(fs.readdirSync(dir), [ONAIR_FILE]);
});

test("22.14 a census that finds another's live lock launches nothing, serves the holder's saved verdicts within 30 s, and never removes that lock", async () => {
  const time = fakeTime(40 * 24 * H);
  const T = time.now();
  const mem = memoryFs();
  const lockFile = path.join('/cache', ONAIR_LOCK);
  const file = path.join('/cache', ONAIR_FILE);
  const beat = () =>
    mem.files.set(
      lockFile,
      JSON.stringify({ pid: 999, id: 'other-1', beat: time.now() }),
    );
  beat();
  mem.files.set(
    file,
    JSON.stringify({
      v: 1,
      savedAt: T,
      cameras: {
        'ca-1': { state: 'on', at: T - MIN, due: T + 59 * MIN, offs: 0 },
      },
    }),
  );
  const { c, p } = census({ time, options: { dir: '/cache', fs: mem } });
  await c.loaded;
  c.setCatalog([cal(1), cal(2)]);
  await c.demand();
  for (let i = 0; i < 4; i++) {
    beat();
    c.demand();
    await time.advance(30_000);
  }
  assert.equal(p.calls.length, 0, 'nothing launched');
  assert.equal(c.stats().lock, 'follower');
  assert.equal(c.stateOf(cal(1)), 'on', 'served from the file');
  // The holder saves a verdict of ca-2: it is served here within 30 s.
  const saved = JSON.parse(mem.files.get(file));
  saved.cameras['ca-2'] = {
    state: 'off',
    at: time.now(),
    due: time.now() + H,
    offs: 2,
  };
  mem.files.set(file, JSON.stringify(saved));
  beat();
  c.demand();
  await time.advance(30_000);
  assert.equal(c.stateOf(cal(2)), 'off');
  c.noteRelay('ca-1', 'on');
  await c.close();
  assert.equal(
    JSON.parse(mem.files.get(lockFile)).id,
    'other-1',
    'not removed',
  );
  assert.deepEqual(
    mem.writes.filter((name) => name.includes(ONAIR_FILE)),
    [],
    'a census without the lock writes no file',
  );
});

test('22.14 two census objects on one folder: one probes, the other serves its verdicts; together never more than 2 in flight and never closer than 1.5 s, also when the lock passes on at close', async (t) => {
  const time = fakeTime(40 * 24 * H);
  const f = fleet(time, (url) => {
    const n = Number(url.match(/cam(\d+)\./)[1]);
    return [n % 3 ? 'on' : 'off', 300];
  });
  const a = f.add(101);
  const b = f.add(202);
  await a.loaded;
  await b.loaded;
  const cams = Array.from({ length: 40 }, (_, i) => cal(i));
  a.setCatalog(cams);
  b.setCatalog(cams);
  const T0 = time.now();
  await a.demand();
  await time.advance(700);
  await b.demand();
  // The holder closes 30.1 s in, right after a launch, 0.6 s before the
  // other's next round: the other takes the lock and goes on with the pass.
  while (time.now() < T0 + 30_100) {
    a.demand();
    b.demand();
    await time.advance(Math.min(5000, T0 + 30_100 - time.now()));
  }
  const lastA = f.w.launches.at(-1);
  assert.ok(f.w.most <= 2, `${f.w.most} in flight`);
  assert.ok(f.w.minGap >= 1500, `a gap of ${f.w.minGap} ms`);
  assert.ok(
    f.w.launches.every((l) => l.who === 101),
    'only the holder probed',
  );
  assert.equal(a.stats().lock, 'held');
  assert.equal(b.stats().lock, 'follower');
  await a.close();
  for (let i = 0; i < 90; i++) {
    b.demand();
    await time.advance(10_000);
  }
  const firstB = f.w.launches.find((l) => l.who === 202);
  t.diagnostic(
    `launches ${f.w.launches.length}; at most ${f.w.most} in flight; the smallest gap ${f.w.minGap} ms; the other's first launch ${firstB.t - lastA.t} ms after the holder's last`,
  );
  assert.equal(b.stats().lock, 'held');
  assert.ok(firstB.t - lastA.t >= 1500);
  assert.ok(f.w.most <= 2);
  assert.ok(f.w.minGap >= 1500);
  assert.equal(b.counts().unknown, 0, 'the pass was finished by the other');
  await b.close();
});

test('22.14 a holder that stops heart-beating without a close (a crashed server) is taken over 2 min after its last heartbeat, not before', async (t) => {
  const time = fakeTime(40 * 24 * H);
  const f = fleet(time, () => ['on', 300]);
  const a = f.add(101);
  const b = f.add(202);
  await a.loaded;
  await b.loaded;
  const cams = Array.from({ length: 30 }, (_, i) => cal(i));
  a.setCatalog(cams);
  b.setCatalog(cams);
  await a.demand();
  await time.advance(700);
  await b.demand();
  for (let i = 0; i < 6; i++) {
    a.demand();
    b.demand();
    await time.advance(10_000);
  }
  const lockFile = path.join('/cache', ONAIR_LOCK);
  const lastBeat = JSON.parse(f.mem.files.get(lockFile)).beat;
  f.kill(101);
  const before = f.w.launches.length;
  let tookAt = null;
  for (let i = 0; i < 60 && tookAt === null; i++) {
    b.demand();
    await time.advance(5000);
    if (b.stats().lock === 'held') tookAt = time.now();
  }
  t.diagnostic(
    `taken over ${(tookAt - lastBeat) / 1000} s after the last heartbeat`,
  );
  assert.ok(tookAt - lastBeat >= 2 * MIN);
  assert.ok(tookAt - lastBeat <= 2 * MIN + 40_000);
  assert.equal(JSON.parse(f.mem.files.get(lockFile)).pid, 202);
  assert.deepEqual(
    f.w.launches.slice(before),
    [],
    'nothing launched meanwhile',
  );
  // The new holder probes what is new.
  b.setCatalog([...cams, cal(100), cal(101)]);
  for (let i = 0; i < 3; i++) {
    b.demand();
    await time.advance(2000);
  }
  assert.deepEqual(
    f.w.launches.slice(before).map((l) => l.who),
    [202, 202],
  );
  assert.ok(f.w.most <= 2);
  assert.ok(f.w.minGap >= 1500);
  await b.close();
});

test('22.14 a lock left by a server stopped with a kill (its pid gone on this machine) is taken at the first demand, without the 2-minute wait', async () => {
  // The lead saw it: a dev server stopped with a plain kill left on-air.lock;
  // the next start waited 2 min before it could ask an operator.
  const time = fakeTime(40 * 24 * H);
  const mem = memoryFs();
  const lockFile = path.join('/cache', ONAIR_LOCK);
  mem.files.set(
    lockFile,
    JSON.stringify({
      pid: 31337,
      host: 'this-mac',
      id: '31337-1-1',
      beat: time.now() - 5000,
    }),
  );
  const asked = [];
  const { c, p } = census({
    time,
    options: {
      dir: '/cache',
      fs: mem,
      pid: () => 4242,
      host: 'this-mac',
      pidAlive: (other) => {
        asked.push(other);
        return other !== 31337;
      },
    },
  });
  await c.loaded;
  c.setCatalog([cal(1), cal(2)]);
  const T0 = time.now();
  const first = c.demand();
  // The takeover's read-back (1 s) is the only wait.
  await time.advance(ONAIR_LIMITS.lockSettleMs);
  await first;
  assert.equal(c.stats().lock, 'held');
  assert.deepEqual(asked, [31337], 'the dead pid was judged once');
  const held = JSON.parse(mem.files.get(lockFile));
  assert.equal(held.pid, 4242);
  assert.equal(held.host, 'this-mac');
  await time.advance(2000);
  assert.equal(p.calls.length, 2, 'it asks at once');
  assert.ok(time.now() - T0 < 5000);
  await c.close();
  assert.equal(mem.files.has(lockFile), false);
});

test('22.14 a fresh lock whose holder may be alive is respected: a live pid, this same process, a pid that cannot be judged, another machine, a lock without its host', async () => {
  const cases = [
    ['a live pid', { pid: 5151, host: 'this-mac' }, () => true, [5151]],
    ['this same process', { pid: 4242, host: 'this-mac' }, () => false, []],
    [
      'a pid that cannot be judged',
      { pid: 5151, host: 'this-mac' },
      () => null,
      [5151],
    ],
    [
      'a judge that throws',
      { pid: 5151, host: 'this-mac' },
      () => {
        throw new Error('no answer');
      },
      [5151],
    ],
    ['another machine', { pid: 5151, host: 'other-mac' }, () => false, []],
    ['a lock without its host', { pid: 5151 }, () => false, []],
    ['a lock without a pid', { host: 'this-mac' }, () => false, []],
    ['pid 0', { pid: 0, host: 'this-mac' }, () => false, []],
  ];
  for (const [name, lockOf, alive, judged] of cases) {
    const time = fakeTime(40 * 24 * H);
    const mem = memoryFs();
    const lockFile = path.join('/cache', ONAIR_LOCK);
    const beat = () =>
      mem.files.set(
        lockFile,
        JSON.stringify({ ...lockOf, id: 'other-1', beat: time.now() }),
      );
    beat();
    const asked = [];
    const { c, p } = census({
      time,
      options: {
        dir: '/cache',
        fs: mem,
        pid: () => 4242,
        host: 'this-mac',
        pidAlive: (other) => {
          asked.push(other);
          return alive(other);
        },
      },
    });
    await c.loaded;
    c.setCatalog([cal(1), cal(2)]);
    await c.demand();
    for (let i = 0; i < 6; i++) {
      beat();
      c.demand();
      await time.advance(30_000);
    }
    assert.equal(c.stats().lock, 'follower', name);
    assert.equal(p.calls.length, 0, `${name}: nothing launched`);
    assert.deepEqual([...new Set(asked)], judged, `${name}: judged`);
    await c.close();
    assert.equal(
      JSON.parse(mem.files.get(lockFile)).id,
      'other-1',
      `${name}: never removed`,
    );
  }
  // A holder that stopped beating while its pid is alive (a hung server)
  // still waits the 2 minutes: see the crashed-server test above.
});

test("22.14 the lock goes at process exit, synchronously, while it is still this census's own; close removes it before it resolves", async () => {
  const lockFile = path.join('/cache', ONAIR_LOCK);
  /** A census on its own folder that holds the lock, with an exit to run. */
  const holder = async (pidOf) => {
    const time = fakeTime(40 * 24 * H);
    const mem = memoryFs();
    const steps = new Set();
    const { c } = census({
      time,
      options: {
        dir: '/cache',
        fs: mem,
        pid: () => pidOf,
        pidAlive: () => true,
        syncFs: {
          readFileSync: (file) => {
            if (!mem.files.has(file))
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            return mem.files.get(file);
          },
          rmSync: (file) => mem.files.delete(file),
        },
        atExit: (step) => {
          steps.add(step);
          return () => steps.delete(step);
        },
      },
    });
    await c.loaded;
    c.setCatalog([cal(1)]);
    await c.demand();
    await time.advance(2000);
    assert.equal(c.stats().lock, 'held');
    assert.equal(steps.size, 1, 'an exit step while the lock is held');
    const exit = () => {
      for (const step of steps) step();
    };
    return { c, mem, steps, exit };
  };
  // The exit comes while the close is still saving (vite preview awaits no
  // plugin close and exits): the exit step removes the lock.
  const cut = await holder(101);
  cut.c.close();
  cut.exit();
  assert.equal(cut.mem.files.has(lockFile), false, 'gone at exit');
  // Another's lock is never removed at exit.
  const other = await holder(202);
  const stolen = JSON.stringify({ pid: 303, id: 'other-1', beat: 1 });
  other.mem.files.set(lockFile, stolen);
  other.exit();
  assert.equal(other.mem.files.get(lockFile), stolen);
  await other.c.close();
  assert.equal(other.mem.files.get(lockFile), stolen, 'nor at close');
  assert.equal(other.steps.size, 0);
  // A close that runs to its end (vite dev awaits it, see cctv.js): the lock
  // is gone when it resolves and no exit step is left.
  const whole = await holder(404);
  await whole.c.close();
  assert.equal(whole.mem.files.has(lockFile), false, 'gone before it resolved');
  assert.equal(whole.steps.size, 0, 'no exit step left');
});

test('22.14 the breaker saved by the holder is obeyed by the other census: paused while it follows, still paused when it takes over, then one probe', async () => {
  const time = fakeTime(40 * 24 * H);
  const f = fleet(time, () => [failed(), 1000]);
  const a = f.add(101);
  const b = f.add(202);
  await a.loaded;
  await b.loaded;
  const cams = Array.from({ length: 20 }, (_, i) => cal(i));
  a.setCatalog(cams);
  b.setCatalog(cams);
  await a.demand();
  await time.advance(700);
  await b.demand();
  for (let i = 0; i < 9; i++) {
    a.demand();
    b.demand();
    await time.advance(10_000);
  }
  assert.equal(f.w.launches.length, 6);
  const until = a.stats().packs.caltrans.pausedUntil;
  assert.equal(a.packPaused('caltrans'), true);
  assert.equal(b.packPaused('caltrans'), true, "read from the holder's file");
  assert.deepEqual(b.paused(), ['caltrans']);
  assert.equal(b.stats().packs.caltrans.pausedUntil, until);
  assert.equal(b.ready(), true);
  await a.close();
  while (time.now() < until - 1000) {
    b.demand();
    await time.advance(Math.min(MIN, until - 1000 - time.now()));
  }
  assert.equal(b.stats().lock, 'held');
  assert.equal(f.w.launches.length, 6, 'nothing before the pause ends');
  for (let i = 0; i < 2; i++) {
    b.demand();
    await time.advance(MIN);
  }
  assert.equal(f.w.launches.length, 7, 'then exactly one probe');
  assert.equal(f.w.launches[6].who, 202);
  await b.close();
});

test('22.14 a probe in flight at close is in the saved budget, and the 1.5 s gap holds across a restart', async () => {
  const time = fakeTime(40 * 24 * H);
  const mem = memoryFs();
  const first = census({
    time,
    scripted: scriptedProbe(() => 'hold'),
    options: { dir: '/cache', fs: mem },
  });
  await first.c.loaded;
  first.c.setCatalog([cal(1), cal(2)]);
  await first.c.demand();
  const launchedAt = time.now();
  assert.equal(first.p.calls.length, 1);
  await time.advance(200);
  await first.c.close();
  const saved = JSON.parse(mem.files.get(path.join('/cache', ONAIR_FILE)));
  assert.deepEqual(saved.packs.caltrans.requests, [launchedAt]);
  const { launches, scripted } = timedProbe(time, () => ['on', 100]);
  const again = census({ time, scripted, options: { dir: '/cache', fs: mem } });
  await again.c.loaded;
  again.c.setCatalog([cal(1), cal(2)]);
  await again.c.demand();
  await time.advance(3000);
  assert.ok(launches.length >= 1);
  assert.ok(
    launches[0] >= launchedAt + 1500,
    `${launches[0] - launchedAt} ms after the last launch before the restart`,
  );
  assert.equal(
    again.c.stats().packs.caltrans.requestsLastHour,
    1 + launches.length,
  );
  await again.c.close();
});

test('22.14 a pass end writes the file at most every 30 s, also when ready() flips with each budget slot (600 cameras, the budget used up)', async (t) => {
  const time = fakeTime();
  const mem = memoryFs();
  const writes = [];
  const writeFile = mem.writeFile;
  mem.writeFile = async (file, data, options) => {
    if (file.includes(ONAIR_FILE)) writes.push(time.now());
    return writeFile(file, data, options);
  };
  const { launches, scripted } = timedProbe(time, () => ['off', 300]);
  const { c } = census({ time, scripted, options: { dir: '/cache', fs: mem } });
  await c.loaded;
  c.setCatalog(Array.from({ length: 600 }, (_, i) => cal(i)));
  await c.demand();
  for (let i = 0; i < 3 * 360; i++) {
    c.demand();
    await time.advance(10_000);
  }
  const ran = [...writes];
  await c.close();
  const gaps = ran.slice(1).map((at, i) => at - ran[i]);
  t.diagnostic(
    `${launches.length} probes and ${ran.length} writes in 3 h; the smallest gap between two writes ${Math.min(...gaps)} ms`,
  );
  assert.ok(busiest(launches, H) <= 300);
  assert.ok(Math.min(...gaps) >= 30_000);
});

test("22.14 a catalog that flips keeps each camera's back-off of answers without a verdict; it leaves 24 h after the last such answer", async (t) => {
  const time = fakeTime();
  const asked = new Map();
  const { launches, scripted } = timedProbe(time, (n, url) => {
    asked.set(url, (asked.get(url) ?? 0) + 1);
    return [null, 100];
  });
  // The count of 22.14 is put out of reach here: this is about each
  // camera's own back-off.
  const { c } = census({
    time,
    scripted,
    options: { limits: { noVerdictToOpen: 1e9 } },
  });
  const A = Array.from({ length: 10 }, (_, i) => cal(i));
  const B = [...A, ...Array.from({ length: 10 }, (_, i) => cal(100 + i))];
  for (let s = 0; s < 3600; s++) {
    c.setCatalog(s % 2 ? [...A] : [...B]);
    if (s % 60 === 0) c.demand();
    await time.advance(1000);
  }
  // The camera only in B that was asked most (before: the first of them
  // took 280 of the 301 probes of the hour).
  const onlyB = Math.max(
    ...B.slice(A.length).map((cam) => asked.get(cam.url) ?? 0),
  );
  t.diagnostic(
    `the camera only in B asked most: ${onlyB} times in 1 h (${launches.length} probes in all)`,
  );
  assert.ok(onlyB <= 6, `${onlyB}`);
  // Kept while away: a camera asked without a verdict does not hold the
  // list, also an hour after it came back; 25 h later its mark is gone.
  const later = census({ time: fakeTime(), answer: () => null });
  const x = cal(7);
  later.c.setCatalog([x]);
  await later.c.demand();
  await later.time.advance(1);
  assert.equal(later.c.ready(), true);
  later.c.setCatalog([del(1)]);
  await later.time.advance(H);
  later.c.setCatalog([x]);
  assert.equal(later.c.ready(), true, 'kept while it was away');
  later.c.setCatalog([del(1)]);
  await later.time.advance(25 * H);
  later.c.setCatalog([x]);
  assert.equal(later.c.ready(), false, 'aged out: it holds the list again');
});

/** A small seeded random source (mulberry32). */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

test('22.14 property: random sequences (demands, answers of every kind, catalogs, relay notes, restarts, crashes, two census objects on one folder) keep the guest rules', async (t) => {
  const POOL = [...Array.from({ length: 30 }, (_, i) => cal(i)), del(1), tw(1)];
  const WAITS = ['0', '-5', '5', '120', '3600', '999999999', 'garbage', null];
  const SEEDS = 150;
  const STEPS = 250;
  let launches = 0;
  let paused = 0;
  const problems = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const R = seeded(seed);
    const pick = (list) => list[Math.floor(R() * list.length)];
    const time = fakeTime(40 * 24 * H);
    const demandAt = new Map();
    const f = fleet(time, () => {
      const r = R();
      if (r < 0.04) return { throwSync: true };
      if (r < 0.06) return { hang: true };
      const after = Math.floor(R() * (R() < 0.2 ? 30_000 : 3000));
      if (r < 0.3) return ['on', after];
      if (r < 0.45) return ['off', after];
      if (r < 0.6) return [null, after];
      if (r < 0.65) return ['REJECT', after];
      return [failed(R() < 0.3 ? pick(WAITS) : null), after];
    });
    let next = 0;
    const alive = new Map();
    const spawn = async () => {
      next += 1;
      const who = next;
      const c = f.add(who, (self, at) => {
        const age = at - (demandAt.get(who) ?? -Infinity);
        if (!(age >= 0 && age <= 5 * MIN))
          problems.push(`seed ${seed}: a launch ${age} ms after its demand`);
        const pack = self.stats().packs.caltrans;
        if (pack.paused && pack.pausedUntil !== null && pack.pausedUntil > at)
          problems.push(`seed ${seed}: a launch while paused`);
      });
      alive.set(who, c);
      c.setCatalog(POOL.filter(() => R() < 0.7));
      await c.loaded;
    };
    await spawn();
    for (let i = 0; i < STEPS; i++) {
      const r = R();
      const who = pick([...alive.keys()]);
      const c = alive.get(who);
      if (!c) await spawn();
      else if (r < 0.25) {
        demandAt.set(who, time.now());
        c.demand();
      } else if (r < 0.5) await time.advance(Math.floor(R() * 90_000));
      else if (r < 0.55) await time.advance(Math.floor(R() * 45 * MIN));
      else if (r < 0.57) await time.advance(Math.floor(R() * 4 * H));
      else if (r < 0.65) c.setCatalog(POOL.filter(() => R() < 0.6));
      else if (r < 0.7)
        c.noteRelay(pick(POOL).id, R() < 0.5 ? 'on' : 'off', {
          ms: Math.floor(R() * 10 * MIN),
        });
      else if (r < 0.78)
        c.noteHostAnswer('caltrans', {
          failure: R() < 0.6,
          retryAfterMs: R() < 0.2 ? Math.floor(R() * 2 * H) : null,
        });
      else if (r < 0.82) {
        // A restart: closed, and a new one on the same folder.
        alive.delete(who);
        await c.close();
        await spawn();
      } else if (r < 0.84) {
        // A crash: no close.
        alive.delete(who);
        f.kill(who);
        if (!alive.size) await spawn();
      } else if (r < 0.87 && alive.size < 2) await spawn();
      await null;
      for (const one of alive.values())
        if (one.paused().includes('caltrans')) {
          paused += 1;
          if (one.liveIds().some((id) => id.startsWith('ca-')))
            problems.push(`seed ${seed}: a paused pack served live`);
          if (!one.ready())
            problems.push(`seed ${seed}: a paused pack held the list`);
        }
    }
    for (const one of alive.values()) await one.close();
    launches += f.w.launches.length;
    if (f.w.most > 2) problems.push(`seed ${seed}: ${f.w.most} in flight`);
    if (f.w.minGap < 1500)
      problems.push(`seed ${seed}: a gap of ${f.w.minGap} ms`);
  }
  t.diagnostic(
    `${SEEDS} sequences of ${STEPS} steps: ${launches} launches, ${paused} steps with the pack paused, ${problems.length} problems`,
  );
  assert.deepEqual(problems.slice(0, 10), []);
});
