// The all-layers harness (scripts/qa-all-layers.mjs) and the eight state
// camera packs: a waiting state is a clean KEY NOT SET, a pack the keyed slot
// limit left without room is skipped rather than failed, the new server lines
// are owned by their packs (and change the owner of no existing line), and the
// baseline comparison counts a World camera that the Oregon pack now serves
// as kept. src/qaAllLayers.test.mjs is left as it is.
//
// No network: the 38 pack rows come from the camera catalog itself, built
// from one inline camera so that no live pack runs.
//
// Run with: npm test   (node --test)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEYED_SLOTS_FULL,
  SUPERSEDED_PACKS,
  SKIP_STATUSES,
  LOG_HINT_PATTERN,
  classifyServerLine,
  compareCatalog,
  logOwner,
  packStateVerdict,
  stdoutNotes,
} from '../scripts/qa-all-layers.mjs';
import { createCctvCatalog } from '../server/providers/cctv/catalog.js';
import { STATE_511_SITES } from '../server/providers/cctv/state511Sites.js';
import {
  loadState511Sources,
  _resetState511KeyNoticeForTest,
} from '../server/providers/cctv/state511.js';
import {
  loadOregonSources,
  _resetOregonNoticesForTest,
} from '../server/providers/cctv/oregon.js';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

// Variable names only: no key value appears anywhere in this file.
const KEY_NAMES = [
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'ONTARIO_511_API_KEY',
  'TFL_APP_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
];
const CATALOG_ENV = {
  CCTV_SOURCES_FILE: undefined,
  CCTV_SOURCES_JSON: JSON.stringify([
    {
      id: 'qa-one',
      name: 'One camera',
      lat: 30.2672,
      lon: -97.7431,
      url: 'https://cams.example.test/one.jpg',
    },
  ]),
  CCTV_FORCE_AUSTIN: undefined,
  CCTV_MAX_SOURCES: undefined,
};
const NEW_PACKS = new Set([
  'north-carolina',
  'idaho',
  'georgia',
  'utah',
  'arizona',
  'nevada',
  'louisiana',
  'oregon',
]);

const savedEnv = new Map();
const realFetch = globalThis.fetch;
let packs38 = [];
let packs30 = [];

before(async () => {
  const names = [...KEY_NAMES, ...Object.keys(CATALOG_ENV)];
  for (const name of names)
    if (Object.hasOwn(process.env, name)) savedEnv.set(name, process.env[name]);
  for (const name of KEY_NAMES) delete process.env[name];
  for (const [name, value] of Object.entries(CATALOG_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-qa-state-packs-'));
  const realLog = console.log;
  const realWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    const catalog = createCctvCatalog({ sourceRoot: root });
    await catalog();
    packs38 = catalog
      .packStatus()
      .map((row) => ({ pack: row.pack, title: row.title }));
    catalog.dispose();
  } finally {
    console.log = realLog;
    console.warn = realWarn;
    fs.rmSync(root, { recursive: true, force: true });
  }
  packs30 = packs38.filter((row) => !NEW_PACKS.has(row.pack));
});

after(() => {
  globalThis.fetch = realFetch;
  const names = [...KEY_NAMES, ...Object.keys(CATALOG_ENV)];
  for (const name of names) {
    if (savedEnv.has(name)) process.env[name] = savedEnv.get(name);
    else delete process.env[name];
  }
});

/** The key-note lines the eight loaders print without their keys. */
async function keyNoteLines() {
  _resetState511KeyNoticeForTest();
  _resetOregonNoticesForTest();
  const lines = [];
  const realLog = console.log;
  const realWarn = console.warn;
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    for (const site of STATE_511_SITES)
      assert.deepEqual(await loadState511Sources(site, {}, {}), []);
    assert.deepEqual(await loadOregonSources({ sourceRoot: repoRoot }, {}), []);
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }
  return lines;
}

test('verdicts: a waiting state pack is a clean KEY NOT SET', () => {
  assert.deepEqual(
    packStateVerdict({
      pack: 'georgia',
      state: 'key-missing',
      keyEnv: 'GA511_API_KEY',
      keySet: false,
      keyRejected: false,
      count: 0,
      message: 'Key not set: add GA511_API_KEY to .env',
    }),
    { status: 'KEY NOT SET', note: 'Key not set: add GA511_API_KEY to .env' },
  );
  assert.deepEqual(
    packStateVerdict({
      pack: 'oregon',
      state: 'key-missing',
      keyEnv: 'ODOT_TRIPCHECK_API_KEY',
      keySet: false,
      keyRejected: false,
      count: 0,
      message: 'Key not set: add ODOT_TRIPCHECK_API_KEY to .env',
    }),
    {
      status: 'KEY NOT SET',
      note: 'Key not set: add ODOT_TRIPCHECK_API_KEY to .env',
    },
  );
  assert.ok(SKIP_STATUSES.includes('KEY NOT SET'));
  assert.ok(SKIP_STATUSES.includes('SKIPPED'));
});

test('verdicts: a pack the slot limit left without room is skipped, a thinned pack is sampled', () => {
  assert.equal(KEYED_SLOTS_FULL, 'the keyed camera slots are full');
  const noRoom = {
    pack: 'utah',
    state: 'ok',
    keySet: true,
    keyRejected: false,
    lastError: null,
    count: 0,
    message: 'Showing 0 of 2090 cameras: the keyed camera slots are full',
  };
  assert.deepEqual(packStateVerdict(noRoom), {
    status: 'SKIPPED',
    note: noRoom.message,
  });
  assert.deepEqual(packStateVerdict({ ...noRoom, message: '' }), {
    status: 'FAILED',
    note: 'the pack reports ok with no cameras',
  });
  const thinned = {
    pack: 'georgia',
    state: 'ok',
    keySet: true,
    keyRejected: false,
    lastError: null,
    count: 1532,
    message: 'Showing 1532 of 4000 cameras: the keyed camera slots are full',
  };
  assert.equal(packStateVerdict(thinned), null);
  const stale = packStateVerdict({
    ...thinned,
    state: 'stale',
    message:
      'Showing the saved list; refreshing. Showing 1532 of 4000 cameras: the keyed camera slots are full',
  });
  assert.equal(stale.status, 'FAILED');
  assert.ok(stale.note.startsWith('serving a saved list: '), stale.note);
});

test("server lines: the state packs' key notes are read as key notes", async () => {
  assert.equal(packs38.length, 38);
  const lines = await keyNoteLines();
  const expected = [
    ...STATE_511_SITES.map(
      (site) => `[CCTV] ${site.label} cameras off: ${site.keyEnv} not set`,
    ),
    '[CCTV] Oregon TripCheck cameras off: ODOT_TRIPCHECK_API_KEY not set',
  ];
  assert.deepEqual(lines, expected);
  const packOf = [...STATE_511_SITES.map((site) => site.pack), 'oregon'];
  for (const [i, line] of lines.entries()) {
    const pack = packOf[i];
    assert.equal(logOwner(line, packs38), `pack:${pack}`, line);
    const items = new Map(
      packs38.map((row) => [
        `pack:${row.pack}`,
        row.pack === pack ? 'KEY NOT SET' : 'LIVE',
      ]),
    );
    assert.deepEqual(
      classifyServerLine(line, { packs: packs38, items }),
      { verdict: 'allowed', rule: 'key-note', owner: `pack:${pack}` },
      line,
    );
  }
  assert.equal(stdoutNotes(lines.join('\n')).keyNotes.length, 8);
});

test('server lines: eight more packs do not change who owns an existing line', () => {
  assert.equal(packs30.length, 30);
  const files = [
    'sources.js',
    'ohgo.js',
    'wsdot.js',
    'ottawa.js',
    'worldCameras.js',
    'quebec.js',
    'taiwan.js',
    'lithuania.js',
    'listCache.js',
    'rateBudget.js',
    'frameBroker.js',
  ];
  const literal = /(['"`])(\[CCTV\](?:\\.|(?!\1)[^\\\n])*)/g;
  const lines = [];
  for (const file of files) {
    const text = fs.readFileSync(
      path.join(repoRoot, 'server/providers/cctv', file),
      'utf8',
    );
    for (const match of text.matchAll(literal))
      lines.push(match[2].split('${')[0]);
  }
  assert.ok(lines.length >= 20, `only ${lines.length} lines found`);
  for (const line of lines)
    assert.equal(logOwner(line, packs30), logOwner(line, packs38), line);

  const information = [
    '[CCTV] Loaded North Carolina camera sources: 3 views at 3 sites (using nearest 3)',
    '[CCTV] Loaded Oregon TripCheck cameras: 3 listed, using nearest 3 (2 keep their id: 2 by picture, 0 by number and place; 1 new; 1 saved cameras not listed stay in the World pack; device number equals the saved number for 2 of 2)',
    '[CCTV] keyed camera slots full: showing 8000 of 10000 keyed cameras, earlier packs first (keyed-b 3000/5000). Raise CCTV_KEYED_SLOTS_CEILING in server/providers/cctv/constants.js to show more.',
  ];
  for (const line of information)
    assert.equal(LOG_HINT_PATTERN.test(line), false, line);
  assert.equal(logOwner(information[0], packs38), 'pack:north-carolina');
  assert.equal(logOwner(information[1], packs38), 'pack:oregon');
  assert.equal(
    logOwner(
      '[CCTV] Oregon TripCheck camera list not used: 1 of 3 saved Oregon cameras matched (33%; 60% needed). The saved Oregon cameras stay on.',
      packs38,
    ),
    'pack:oregon',
  );
});

const body = (packs) => ({
  sources: Object.entries(packs).flatMap(([pack, ids]) =>
    ids.map((id) => ({ id, pack })),
  ),
});

test('baseline: World cameras that the Oregon pack serves are not lost cameras', () => {
  assert.deepEqual(SUPERSEDED_PACKS, { 'world-cameras': { by: 'oregon' } });
  const baseline = body({
    'world-cameras': [
      'world-jp-1',
      'world-jp-2',
      'world-or-1',
      'world-or-2',
      'world-or-3',
    ],
  });
  const rowOf = (rows, pack) => rows.find((row) => row.pack === pack);

  const moved = compareCatalog(
    baseline,
    body({
      'world-cameras': ['world-jp-1', 'world-jp-2', 'world-or-3'],
      oregon: ['world-or-1', 'world-or-2', 'world-or-9'],
    }),
  );
  const world = rowOf(moved, 'world-cameras');
  assert.equal(world.ok, true);
  assert.equal(world.before, 5);
  assert.equal(world.after, 3);
  assert.equal(world.kept, 5);
  assert.equal(world.lost, 0);
  assert.equal(world.moved, 2);
  assert.equal(world.movedTo, 'oregon');
  assert.ok(world.note.endsWith('(2 now served by oregon)'), world.note);
  const oregon = rowOf(moved, 'oregon');
  assert.equal(oregon.ok, true);
  assert.equal(oregon.note, 'not in the baseline');

  const changed = rowOf(
    compareCatalog(
      baseline,
      body({
        'world-cameras': ['world-jp-1', 'world-jp-2'],
        oregon: ['world-or-7', 'world-or-8', 'world-or-9'],
      }),
    ),
    'world-cameras',
  );
  assert.equal(changed.kept, 2);
  assert.equal(changed.ok, false);
  assert.equal(changed.note, 'kept 2 of 5; at most 1 may go');

  const noOregon = body({ 'world-cameras': ['world-jp-1', 'world-jp-2'] });
  assert.deepEqual(
    rowOf(compareCatalog(baseline, noOregon), 'world-cameras'),
    rowOf(
      compareCatalog(baseline, noOregon, { superseded: {} }),
      'world-cameras',
    ),
  );

  const ids = Array.from({ length: 100 }, (_, i) => `world-or-${i + 1}`);
  const big = body({ 'world-cameras': ids });
  const servedBy = (n) =>
    rowOf(
      compareCatalog(
        big,
        body({ 'world-cameras': ids.slice(0, 50), oregon: ids.slice(50, n) }),
      ),
      'world-cameras',
    );
  assert.equal(servedBy(96).ok, true);
  assert.equal(servedBy(94).ok, false);
});
