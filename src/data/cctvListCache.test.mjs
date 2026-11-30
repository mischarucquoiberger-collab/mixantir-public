import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CCTV_LIST_FORMATS,
  createPackListCache,
} from '../../server/providers/cctv/listCache.js';

const FP = '0123456789abcdef';
const OHIO_ORIGIN = 'https://itscameras.dot.state.oh.us/images/';
const META = [
  'available',
  'region',
  'reservedCount',
  'via',
  'warning',
  'refreshMs',
];

/** A fresh directory under the OS temp root, removed after the test. */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-lists-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A list cache on a fake clock that records its warnings. */
function harness(dir, options = {}) {
  const clock = { t: 1_800_000_000_000 };
  const warnings = [];
  const cache = createPackListCache({
    dir,
    now: () => clock.t,
    warn: (...args) => warnings.push(args.join(' ')),
    ...options,
  });
  return { cache, clock, warnings };
}

/** Loader-shaped rows with non-enumerable metadata. */
function rows(count, meta = {}) {
  const list = Array.from({ length: count }, (_, index) => ({
    id: `on-${index + 1}`,
    label: `Camera ${index + 1}`,
    url: `https://511on.ca/map/Cctv/${index + 1}`,
    snapshotUrl: '',
    lat: 43 + index / 100,
    lon: -79,
  }));
  for (const [name, value] of Object.entries(meta))
    Object.defineProperty(list, name, { value, enumerable: false });
  return list;
}

function readList(dir, pack = 'ontario') {
  return JSON.parse(
    fs.readFileSync(path.join(dir, `list-${pack}.json`), 'utf8'),
  );
}

function writeList(dir, pack, body) {
  fs.writeFileSync(
    path.join(dir, `list-${pack}.json`),
    typeof body === 'string' ? body : JSON.stringify(body),
  );
}

/** A well-formed saved list body for `fingerprint`, with `over` applied. */
function savedBody(over = {}) {
  return {
    v: 1,
    pack: 'ontario',
    fingerprint: FP,
    fetchedAt: 1_800_000_000_000,
    failedAt: null,
    failReason: null,
    slowFails: 0,
    available: 2,
    region: null,
    reservedCount: null,
    via: null,
    warning: null,
    refreshMs: null,
    sources: [{ id: 'on-1', url: '' }],
    ...over,
  };
}

test('a saved list is read back by a new instance with its metadata', async (t) => {
  const dir = tempDir(t);
  const region = { lat: 43.65, lon: -79.38, radiusKm: 400 };
  const meta = {
    available: 936,
    region,
    reservedCount: 5,
    via: 'x',
    warning: 'http-400',
    refreshMs: 900000,
  };
  const a = harness(dir);
  const saved = await a.cache.saveSuccess('ontario', FP, rows(3, meta));
  assert.equal(saved.origin, 'live');
  assert.equal(saved.fetchedAt, a.clock.t);

  const b = harness(dir);
  b.clock.t = a.clock.t + 60_000;
  const entry = await b.cache.load('ontario', FP);
  assert.ok(entry);
  assert.deepEqual(entry.sources, rows(3));
  for (const name of META) {
    assert.deepEqual(entry.sources[name], meta[name], name);
    assert.equal(
      Object.getOwnPropertyDescriptor(entry.sources, name).enumerable,
      false,
      name,
    );
  }
  assert.equal(entry.pack, 'ontario');
  assert.equal(entry.fingerprint, FP);
  assert.equal(entry.origin, 'disk');
  assert.equal(entry.fetchedAt, a.clock.t);
  assert.equal(entry.failedAt, null);
  assert.equal(entry.failReason, null);
  assert.equal(entry.slowFails, 0);
  assert.deepEqual(a.warnings, []);
  assert.deepEqual(b.warnings, []);
});

test('a different fingerprint ignores the saved list', async (t) => {
  const dir = tempDir(t);
  await harness(dir).cache.saveSuccess('ontario', FP, rows(2));
  const b = harness(dir);
  assert.equal(await b.cache.load('ontario', 'fedcba9876543210'), null);
  // The file was read once; the matching fingerprint still finds it.
  assert.equal((await b.cache.load('ontario', FP)).sources.length, 2);
});

// A start after a loader changed its rows (2026-11-25: Caltrans rows with a
// listed stream became 'hls'): the saved list of the old code was served at
// once and the new rows showed only from the next start, since the page
// reads the list once. Each pack's list carries the format of its loader's
// rows; a list in another format is not served, so the pack loads fresh as
// on a first start. Packs whose rows did not change keep their lists.
test("a saved list in another format of its pack's rows is not served", async (t) => {
  const dir = tempDir(t);
  const old = harness(dir, { formats: { ontario: 1 } });
  await old.cache.saveSuccess('ontario', FP, rows(2));
  assert.equal(readList(dir).format, 1);
  await old.cache.saveSuccess('tfl', FP, rows(1));
  const next = harness(dir, { formats: { ontario: 2 } });
  assert.equal(await next.cache.load('ontario', FP), null);
  assert.equal((await next.cache.load('tfl', FP)).sources.length, 1);
  // A failure keeps no rows of the old format; the record is in the new one.
  const failed = await next.cache.saveFailure('ontario', FP, 'timeout');
  assert.equal(failed.sources, null);
  assert.equal(readList(dir).format, 2);
  await next.cache.saveSuccess('ontario', FP, rows(3));
  const again = harness(dir, { formats: { ontario: 2 } });
  assert.equal((await again.cache.load('ontario', FP)).sources.length, 3);
  assert.equal(readList(dir).format, 2);
});

test('a list saved before the format stamp counts as format 1', async (t) => {
  const dir = tempDir(t);
  writeList(dir, 'ontario', savedBody());
  writeList(dir, 'caltrans', savedBody({ pack: 'caltrans' }));
  const { cache } = harness(dir);
  assert.equal((await cache.load('ontario', FP)).sources.length, 1);
  // Today's Caltrans rows (feedType 'hls' with the still kept) are format 2.
  assert.equal(CCTV_LIST_FORMATS.caltrans, 2);
  assert.equal(await cache.load('caltrans', FP), null);
  assert.equal(Object.isFrozen(CCTV_LIST_FORMATS), true);
});

test('memory wins and the file is read once', async (t) => {
  const dir = tempDir(t);
  await harness(dir).cache.saveSuccess('ontario', FP, rows(2));
  const b = harness(dir);
  const first = await b.cache.load('ontario', FP);
  assert.equal(first.sources.length, 2);
  writeList(dir, 'ontario', savedBody({ sources: rows(5) }));
  const second = await b.cache.load('ontario', FP);
  assert.equal(second.sources.length, 2);
  assert.deepEqual(second.sources, first.sources);
});

test('every success is written with its own time', async (t) => {
  const dir = tempDir(t);
  const a = harness(dir);
  const start = a.clock.t;
  await a.cache.saveSuccess('ontario', FP, rows(2));
  a.clock.t = start + 15 * 60_000;
  await a.cache.saveSuccess('ontario', FP, rows(2));
  assert.equal(readList(dir).fetchedAt, start + 15 * 60_000);

  const b = harness(dir);
  b.clock.t = start + 16 * 60_000;
  const entry = await b.cache.load('ontario', FP);
  assert.equal(entry.fetchedAt, start + 15 * 60_000);
});

test('a failed refresh keeps the list and records the failure', async (t) => {
  const dir = tempDir(t);
  const a = harness(dir);
  const start = a.clock.t;
  await a.cache.saveSuccess('ontario', FP, rows(3, { available: 3 }));
  a.clock.t = start + 20 * 60_000;
  const failed = await a.cache.saveFailure('ontario', FP, 'http-503');
  assert.equal(failed.failedAt, a.clock.t);
  assert.equal(failed.failReason, 'http-503');
  assert.equal(failed.fetchedAt, start);
  assert.deepEqual(failed.sources, rows(3));
  assert.equal(failed.sources.available, 3);

  const memory = await a.cache.load('ontario', FP);
  assert.equal(memory.failReason, 'http-503');
  assert.equal(memory.fetchedAt, start);

  const file = readList(dir);
  assert.equal(file.failedAt, start + 20 * 60_000);
  assert.equal(file.failReason, 'http-503');
  assert.equal(file.fetchedAt, start);
  assert.equal(file.available, 3);
  assert.deepEqual(file.sources, rows(3));
});

test('a failure with no list is stored as a negative record', async (t) => {
  const dir = tempDir(t);
  const a = harness(dir);
  const entry = await a.cache.saveFailure('ontario', FP, 'timeout');
  assert.equal(entry.sources, null);
  assert.equal(entry.fetchedAt, null);
  const b = harness(dir);
  const loaded = await b.cache.load('ontario', FP);
  assert.equal(loaded.sources, null);
  assert.equal(loaded.failReason, 'timeout');
  assert.equal(loaded.origin, 'disk');
  assert.equal(loaded.failedAt, a.clock.t);
  assert.equal(loaded.fetchedAt, null);
});

test('slow failures are counted in a row and anything else resets the count', async (t) => {
  const dir = tempDir(t);
  const a = harness(dir);
  assert.equal(
    (await a.cache.saveFailure('ontario', FP, 'timeout', { slow: true }))
      .slowFails,
    1,
  );
  assert.equal(
    (await a.cache.saveFailure('ontario', FP, 'timeout', { slow: true }))
      .slowFails,
    2,
  );
  assert.equal((await harness(dir).cache.load('ontario', FP)).slowFails, 2);
  assert.equal(
    (await a.cache.saveFailure('ontario', FP, 'timeout', { slow: false }))
      .slowFails,
    0,
  );
  assert.equal((await harness(dir).cache.load('ontario', FP)).slowFails, 0);

  await a.cache.saveFailure('ontario', FP, 'timeout', { slow: true });
  await a.cache.saveFailure('ontario', FP, 'timeout', { slow: true });
  const success = await a.cache.saveSuccess('ontario', FP, rows(1));
  assert.equal(success.slowFails, 0);
  assert.equal((await harness(dir).cache.load('ontario', FP)).slowFails, 0);
});

test('a list containing a credential is never written', async (t) => {
  const dir = tempDir(t);
  const { cache, warnings } = harness(dir, {
    secrets: () => ['SECRET-123456', 'short'],
  });
  const list = rows(2);
  list[1].url = 'https://511on.ca/map/Cctv/2?key=SECRET-123456';
  const entry = await cache.saveSuccess('ontario', FP, list);
  assert.equal(fs.existsSync(path.join(dir, 'list-ontario.json')), false);
  assert.equal(warnings.length, 1);
  assert.equal(
    warnings[0],
    '[CCTV] camera list for ontario not saved: it contains a credential',
  );
  assert.equal(warnings[0].includes('SECRET-123456'), false);
  assert.equal(entry.sources.length, 2);

  // A short string (under 8 characters) is not treated as a credential.
  const other = harness(dir, { secrets: () => ['short'] });
  const plain = rows(1);
  plain[0].label = 'short';
  await other.cache.saveSuccess('ontario', FP, plain);
  assert.equal(fs.existsSync(path.join(dir, 'list-ontario.json')), true);
});

test('a credential in an encoded or escaped spelling is never written', async (t) => {
  const dir = tempDir(t);
  const { cache, warnings } = harness(dir, {
    secrets: () => ['  abc+def/ghi=JKL  ', 'quote"back\\slash-1'],
  });
  const encoded = rows(1);
  const url = new URL(encoded[0].url);
  url.searchParams.set('AccessCode', 'abc+def/ghi=JKL');
  encoded[0].url = url.href;
  await cache.saveSuccess('wsdot', FP, encoded);
  assert.equal(fs.existsSync(path.join(dir, 'list-wsdot.json')), false);

  const escaped = rows(1);
  escaped[0].label = 'quote"back\\slash-1';
  await cache.saveSuccess('tfl', FP, escaped);
  assert.equal(fs.existsSync(path.join(dir, 'list-tfl.json')), false);

  const spaced = rows(1);
  spaced[0].label = 'abc+def/ghi=JKL';
  await cache.saveSuccess('ontario', FP, spaced);
  assert.equal(fs.existsSync(path.join(dir, 'list-ontario.json')), false);
  assert.equal(warnings.length, 3);
});

test('rows that cannot become JSON stay in memory with one warning', async (t) => {
  const dir = tempDir(t);
  const { cache, warnings } = harness(dir);
  const list = rows(1);
  list[0].self = list[0];
  const entry = await cache.saveSuccess('austin', FP, list);
  assert.equal(entry.sources.length, 1);
  await cache.saveFailure('austin', FP, 'timeout');
  assert.equal(fs.existsSync(path.join(dir, 'list-austin.json')), false);
  assert.deepEqual(warnings, ['[CCTV] camera list cache is not writable']);
  assert.equal((await cache.load('austin', FP)).sources.length, 1);
});

test('writes leave no temporary files', async (t) => {
  const dir = tempDir(t);
  const { cache, clock } = harness(dir);
  await cache.saveSuccess('ontario', FP, rows(2));
  clock.t += 1000;
  await Promise.all([
    cache.saveSuccess('ontario', FP, rows(3)),
    cache.saveFailure('ontario', FP, 'http-503'),
  ]);
  assert.deepEqual(fs.readdirSync(dir), ['list-ontario.json']);
});

test('damaged files and unsafe rows are ignored', async (t) => {
  const dir = tempDir(t);
  writeList(dir, 'ontario', 'not json');
  assert.equal(await harness(dir).cache.load('ontario', FP), null);
  writeList(dir, 'ontario', { v: 2 });
  assert.equal(await harness(dir).cache.load('ontario', FP), null);
  writeList(dir, 'ontario', savedBody({ sources: {} }));
  assert.equal(await harness(dir).cache.load('ontario', FP), null);
  writeList(
    dir,
    'ontario',
    savedBody({ fetchedAt: 1_800_000_000_000 + 6 * 60_000 }),
  );
  assert.equal(await harness(dir).cache.load('ontario', FP), null);
  writeList(dir, 'ontario', savedBody());
  assert.equal(
    await harness(dir, { maxFileBytes: 16 }).cache.load('ontario', FP),
    null,
  );

  writeList(
    dir,
    'ontario',
    savedBody({
      sources: [
        {},
        null,
        'on-9',
        { id: '' },
        { id: 'a', url: 'file:///etc/passwd' },
        { id: 'b', snapshotUrl: 'javascript:alert(1)' },
        { id: 'd', url: 42 },
        { id: 'c', url: '' },
        { id: 'e', url: 'https://example.test/e.jpg', snapshotUrl: '' },
      ],
    }),
  );
  const entry = await harness(dir).cache.load('ontario', FP);
  assert.deepEqual(
    entry.sources.map((source) => source.id),
    ['c', 'e'],
  );
});

test("rows are re-pinned to the pack's frame origins", async (t) => {
  const dir = tempDir(t);
  writeList(
    dir,
    'ohio',
    savedBody({
      pack: 'ohio',
      sources: [
        { id: 'ohgo-1', url: 'https://evil.test/images/a.jpg' },
        {
          id: 'ohgo-2',
          url: 'https://itscameras.dot.state.oh.us/images/toledo/SR2.jpg',
        },
        {
          id: 'ohgo-3',
          url: '',
          snapshotUrl:
            'https://itscameras.dot.state.oh.us.evil.test/images/x.jpg',
        },
        {
          id: 'ohgo-4',
          url: 'https://itscameras.dot.state.oh.us/other/x.jpg',
        },
      ],
    }),
  );
  const entry = await harness(dir).cache.load('ohio', FP, {
    frameOrigins: [OHIO_ORIGIN],
  });
  assert.deepEqual(
    entry.sources.map((source) => source.id),
    ['ohgo-2'],
  );
});

test('a saved list read first by saveFailure is still re-pinned', async (t) => {
  const dir = tempDir(t);
  const ohioRows = [
    { id: 'ohgo-1', url: 'https://evil.test/images/a.jpg' },
    {
      id: 'ohgo-2',
      url: 'https://itscameras.dot.state.oh.us/images/toledo/SR2.jpg',
    },
  ];
  writeList(dir, 'ohio', savedBody({ pack: 'ohio', sources: ohioRows }));
  const first = harness(dir).cache;
  await first.saveFailure('ohio', FP, 'timeout');
  const pinned = await first.load('ohio', FP, { frameOrigins: [OHIO_ORIGIN] });
  assert.deepEqual(
    pinned.sources.map((source) => source.id),
    ['ohgo-2'],
  );
  assert.equal(pinned.failReason, 'timeout');
  assert.equal(pinned.sources.available, 2);

  writeList(dir, 'ohio', savedBody({ pack: 'ohio', sources: ohioRows }));
  const second = harness(dir).cache;
  const failed = await second.saveFailure('ohio', FP, 'timeout', {
    frameOrigins: [OHIO_ORIGIN],
  });
  assert.deepEqual(
    failed.sources.map((source) => source.id),
    ['ohgo-2'],
  );
});

test('with no directory nothing touches the disk', async () => {
  const { cache } = harness(null);
  await cache.saveSuccess('ontario', FP, rows(2));
  const entry = await cache.load('ontario', FP);
  assert.equal(entry.origin, 'live');
  assert.equal(entry.sources.length, 2);
  assert.equal(await cache.load('tfl', FP), null);
});

test('an invalid pack name is refused', async () => {
  const { cache } = harness(null);
  await assert.rejects(cache.saveSuccess('../x', FP, rows(1)), RangeError);
  await assert.rejects(cache.saveFailure('../x', FP, 'timeout'), RangeError);
  await assert.rejects(cache.load('A B', FP), RangeError);
});

test('forget drops memory but not the file', async (t) => {
  const dir = tempDir(t);
  const { cache } = harness(dir);
  await cache.saveSuccess('ontario', FP, rows(2));
  writeList(dir, 'ontario', savedBody({ sources: rows(4) }));
  cache.forget('ontario');
  assert.equal(fs.existsSync(path.join(dir, 'list-ontario.json')), true);
  const entry = await cache.load('ontario', FP);
  assert.equal(entry.origin, 'disk');
  assert.equal(entry.sources.length, 4);
});

test('an unwritable directory warns once and keeps the list in memory', async (t) => {
  const parent = tempDir(t);
  const dir = path.join(parent, 'a-file');
  fs.writeFileSync(dir, 'not a directory');
  const { cache, warnings } = harness(dir);
  await cache.saveSuccess('ontario', FP, rows(2));
  await cache.saveSuccess('tfl', FP, rows(1));
  assert.deepEqual(warnings, ['[CCTV] camera list cache is not writable']);
  assert.equal((await cache.load('ontario', FP)).sources.length, 2);
});
