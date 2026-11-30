// The eight state packs in the camera catalog: North Carolina, Idaho,
// Georgia, Utah, Arizona, Nevada and Louisiana (one 511 loader) and Oregon
// (TripCheck). Without a key a pack makes no request and says so; with one
// its list is asked within the provider's limit and saved across restarts.
// The Oregon pack serves the cameras ODOT lists under their saved ids and
// the World pack gives up exactly those; a list that fails the id guard
// changes nothing. Keyed packs over the keyed-slot limit give way in
// priority order, and keyless packs keep their cameras.
//
// No test here reaches the network: every fetch is answered by a mock that
// throws on a host the test did not name.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import {
  CCTV_KEYED_SLOT_PRIORITY,
  CCTV_KEYED_SLOTS_CEILING,
  DEFAULT_WORLD_CCTV_SOURCE_FILE,
} from '../../server/providers/cctv/constants.js';
import { _resetOregonNoticesForTest } from '../../server/providers/cctv/oregon.js';
import { _resetState511KeyNoticeForTest } from '../../server/providers/cctv/state511.js';
import { STATE_511_SITES } from '../../server/providers/cctv/state511Sites.js';
import { STATE_PACKS } from '../../server/providers/cctv/statePacks.js';
import { loadWorldCameraSources } from '../../server/providers/cctv/worldCameras.js';

const C = CCTV_KEYED_SLOTS_CEILING;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const T0 = 1_000_000;
const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

/** The thirteen camera key variables, removed so no real key can reach a test. */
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
/** The state packs' own settings and the catalog settings these tests read. */
const TOKENS = [
  ...STATE_511_SITES.map((site) => site.envToken),
  'OREGON',
  'WORLD_CAMERAS',
];
const CLEARED = [
  ...KEY_NAMES,
  ...TOKENS.flatMap((token) => [
    `CCTV_${token}_ENABLED`,
    `CCTV_${token}_MAX_SOURCES`,
  ]),
  'CCTV_SOURCES_FILE',
  'CCTV_SOURCES_JSON',
  'CCTV_FORCE_AUSTIN',
  'CCTV_PREFER_AUSTIN',
  'CCTV_MAX_SOURCES',
];

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  const all = {
    ...Object.fromEntries(CLEARED.map((name) => [name, undefined])),
    CCTV_FORCE_AUSTIN: '1',
    ...env,
  };
  for (const [name, value] of Object.entries(all)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test.beforeEach(() => {
  // The key notes are once per process.
  _resetState511KeyNoticeForTest();
  _resetOregonNoticesForTest();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `check` up to `tries` times, 10 ms apart. */
async function until(check, tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

/**
 * A clock, captured console lines, temp directories, a fetch mock that
 * answers by host and a catalog factory. `s.answers` maps a host to
 * `(url, init) => Response` and may be replaced during a test; any other
 * host throws (its name only: a request address may carry a key).
 * `s.fresh()` starts a new scenario in the same test: new directories, no
 * requests and no lines recorded.
 */
function setup(t, env = {}, { answers = {}, root = null } = {}) {
  withEnv(t, env);
  const logs = [];
  const warns = [];
  const requests = [];
  const clock = { t: T0 };
  const s = {
    clock,
    logs,
    warns,
    requests,
    answers,
    to: (host) => requests.filter((r) => r.host === host).length,
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(String(url));
    requests.push({ host: target.hostname, url: target, init });
    const answer = s.answers[target.hostname];
    if (!answer) throw new Error(`unexpected request to ${target.hostname}`);
    return answer(target, init);
  });
  t.mock.method(Date, 'now', () => clock.t);
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  s.fresh = ({ root: scenarioRoot = null, answers: next } = {}) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-states-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    s.sourceRoot = scenarioRoot ?? path.join(base, 'root');
    fs.mkdirSync(s.sourceRoot, { recursive: true });
    s.dir = path.join(base, 'cache');
    if (next) s.answers = next;
    requests.length = 0;
    logs.length = 0;
    warns.length = 0;
    clock.t = T0;
    _resetState511KeyNoticeForTest();
    _resetOregonNoticesForTest();
    return s;
  };
  s.make = (livePacks, options = {}) => {
    const catalog = createCctvCatalog({
      sourceRoot: s.sourceRoot,
      cacheDir: s.dir,
      livePacks,
      ...options,
    });
    t.after(() => catalog.dispose());
    return catalog;
  };
  return s.fresh({ root });
}

/** Write World config rows into a source root. */
function writeWorldConfig(root, rows) {
  const file = path.join(root, DEFAULT_WORLD_CCTV_SOURCE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rows));
}

const oregonRow = (id, name, lat, lon, file) => ({
  id,
  name,
  city: 'Oregon',
  cityId: 'oregon',
  provider: 'TripCheck (ODOT)',
  lat,
  lon,
  feedType: 'image',
  sourceKind: 'tripcheck-odot',
  license: 'Oregon DOT TripCheck public CCTV inventory',
  credit: 'Oregon Department of Transportation',
  url: `https://www.tripcheck.com/roadcams/cams/${file}`,
  snapshotUrl: `https://www.tripcheck.com/roadcams/cams/${file}`,
  frameRefreshMs: 300000,
});
const japanRow = (n) => ({
  id: `world-jp-river-${n}`,
  name: `River camera ${n}`,
  city: 'Saga, JP',
  cityId: 'unknown',
  provider: 'MLIT river cameras',
  lat: 33.3 + n * 0.01,
  lon: 130.4,
  feedType: 'image',
  sourceKind: 'mlit-river',
  license: 'MLIT river camera',
  credit: 'MLIT',
  url: `https://cam.river.go.jp/cam/now/${n}.jpg`,
  snapshotUrl: `https://cam.river.go.jp/cam/now/${n}.jpg`,
  frameRefreshMs: 600000,
});
const SAVED = [
  japanRow(1),
  japanRow(2),
  oregonRow(
    'world-or-764',
    '3rd St at Harwood MP18.35',
    44.3029,
    -120.8549,
    '3rd St at Harwood_pid3527.JPG',
  ),
  oregonRow(
    'world-or-101',
    'I-205 at Prescott St.',
    45.55555,
    -122.56765,
    'i205pres_pid542.jpg',
  ),
  oregonRow(
    'world-or-363',
    'I-5 Near Goshen',
    43.97546,
    -123.00999,
    'I-5@Goshen_pid1504.jpg',
  ),
];
const SAVED_IDS = SAVED.map((row) => row.id);
const camera = (over) => ({
  'device-id': 764,
  'device-name': '3rd St at Harwood MP18.35',
  latitude: 44.3029,
  longitude: -120.8549,
  'hwy-id': 'OR126',
  'route-id': 'OR126',
  milepoint: 18.35,
  'cctv-url':
    'https://tripcheck.com/RoadCams/cams/3rd St at Harwood_pid3527.JPG',
  'cctv-other': '',
  'last-update-time': '2026-11-21T05:00:00Z',
  ...over,
});
const CAM_764 = camera();
const CAM_101 = camera({
  'device-id': 101,
  'device-name': 'I-205 at Prescott St.',
  latitude: 45.55555,
  longitude: -122.56765,
  'cctv-url': 'i205pres_pid542.jpg',
});
const CAM_NEW = camera({
  'device-id': 2001,
  'device-name': 'Brand New',
  latitude: 45,
  longitude: -122,
  'cctv-url': 'Brand New_pid9001.jpg',
});
const answer = (...rows) => ({
  'organization-information': { 'organization-id': 'ODOT' },
  CCTVInventoryRequest: rows,
});

/** The World pack entry, placed before the state packs. */
const worldPack = (reservedCount = 5) => ({
  name: 'world-cameras',
  title: 'Oregon and Japan (World)',
  envToken: 'WORLD_CAMERAS',
  cache: false,
  enabled: () => true,
  load: loadWorldCameraSources,
  reservedCount,
});

const ODOT_HOST = 'api.odot.state.or.us';
const NC_HOST = 'www.drivenc.gov';
const ODOT_KEY = 'test-key-odot';
const NC_KEY = 'test-key-drivenc';

/** A North Carolina camera with one enabled view `n`, near Raleigh. */
const ncRow = (n) => ({
  Id: n,
  Source: 'NCDOT',
  SourceId: String(n),
  Roadway: 'I-40',
  Direction: 'Eastbound',
  Latitude: 35.7796 + n * 0.001,
  Longitude: -78.6382,
  Location: `I-40 camera ${n}`,
  SortOrder: n,
  County: 'Wake',
  Views: [
    {
      Id: n,
      Url: `https://www.drivenc.gov/map/Cctv/${n}`,
      Status: 'Enabled',
      Description: '',
    },
  ],
});

const packOf = (sources, name) =>
  sources.filter((source) => source.pack === name);
const idsOf = (sources) => sources.map((source) => source.id);
const rowOf = (catalog, name, sources) =>
  catalog.packStatus(sources).find((row) => row.pack === name);
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
/** A refresh or follow-up of `catalog` has finished. */
const settled = (catalog) =>
  until(async () => {
    await catalog();
    return catalog.catalogInfo().refreshing === false;
  });

/** A simple pack of `count` rows (ids `<name>-<i>`). */
const fakePack = (name, count, meta = {}) => ({
  name,
  title: `Pack ${name}`,
  envToken: name.toUpperCase().replace(/-/g, '_'),
  enabled: () => true,
  load: async () =>
    Array.from({ length: count }, (_, i) => ({
      id: `${name}-${i}`,
      name: `${name} camera ${i}`,
      lat: 40 + i * 0.001,
      lon: -80,
      feedType: 'image',
      url: '',
    })),
  ...meta,
});
const keyless = () =>
  Array.from({ length: 40 }, (_, i) => fakePack(`p${i}`, 250));

test('the state packs are the eight agreed packs', async (t) => {
  assert.deepEqual(
    STATE_PACKS.map((p) => [p.name, p.title, p.keyEnv, p.flag]),
    [
      [
        'north-carolina',
        'North Carolina (DriveNC)',
        'DRIVENC_API_KEY',
        'CCTV_NORTH_CAROLINA_ENABLED',
      ],
      ['idaho', 'Idaho 511', 'IDAHO_511_API_KEY', 'CCTV_IDAHO_ENABLED'],
      ['georgia', 'Georgia (511GA)', 'GA511_API_KEY', 'CCTV_GEORGIA_ENABLED'],
      ['utah', 'Utah (UDOT Traffic)', 'UDOT_API_KEY', 'CCTV_UTAH_ENABLED'],
      ['arizona', 'Arizona (AZ511)', 'AZ511_API_KEY', 'CCTV_ARIZONA_ENABLED'],
      ['nevada', 'Nevada 511', 'NEVADA_511_API_KEY', 'CCTV_NEVADA_ENABLED'],
      [
        'louisiana',
        'Louisiana (511LA)',
        'LA511_API_KEY',
        'CCTV_LOUISIANA_ENABLED',
      ],
      [
        'oregon',
        'Oregon (TripCheck)',
        'ODOT_TRIPCHECK_API_KEY',
        'CCTV_OREGON_ENABLED',
      ],
    ],
  );
  for (const entry of STATE_PACKS) {
    assert.equal(entry.keyRequired, true, entry.name);
    assert.equal(entry.reserve, 'all', entry.name);
    assert.equal(entry.frameOrigins.length, 1, entry.name);
    assert.ok(entry.frameOrigins[0].endsWith('/'), entry.name);
    if (entry.name === 'oregon') {
      assert.equal(entry.refreshMs, 86400000);
      assert.equal(entry.maxAge, 604800000);
      assert.deepEqual(entry.supersedes, {
        pack: 'world-cameras',
        sourceKind: 'tripcheck-odot',
      });
    } else {
      assert.equal(entry.refreshMs, 21600000, entry.name);
      assert.equal('maxAge' in entry, false, entry.name);
      assert.equal('supersedes' in entry, false, entry.name);
    }
  }

  // The real table: 38 packs, and every keyed pack has its place in the order.
  const s = setup(t, {
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_SOURCES_JSON: JSON.stringify([
      { id: 'env-1', name: 'Env camera', lat: 30, lon: -97, url: '' },
    ]),
  });
  const catalog = createCctvCatalog({ sourceRoot: s.sourceRoot });
  t.after(() => catalog.dispose());
  await catalog();
  const rows = catalog.packStatus();
  assert.equal(rows.length, 38);
  assert.deepEqual(
    new Set(rows.filter((row) => row.keyEnv).map((row) => row.pack)),
    new Set(CCTV_KEYED_SLOT_PRIORITY),
  );
  assert.equal(s.requests.length, 0);
});

test('without keys the eight packs make no request and say key not set', async (t) => {
  const s = setup(t);
  const catalog = s.make(STATE_PACKS);
  await catalog();
  assert.equal(s.requests.length, 0);
  const rows = catalog.packStatus();
  assert.equal(rows.length, 8);
  for (const row of rows) {
    const entry = STATE_PACKS.find((p) => p.name === row.pack);
    assert.equal(row.state, 'key-missing', row.pack);
    assert.equal(row.count, 0);
    assert.equal(row.keySet, false);
    assert.equal(row.keyRequired, true);
    assert.equal(row.lastAttemptAt, null);
    assert.equal(row.message, `Key not set: add ${entry.keyEnv} to .env`);
  }
  assert.equal(
    rows.find((row) => row.pack === 'oregon').message,
    'Key not set: add ODOT_TRIPCHECK_API_KEY to .env',
  );
  const notes = [
    ...STATE_511_SITES.map(
      (site) => `[CCTV] ${site.label} cameras off: ${site.keyEnv} not set`,
    ),
    '[CCTV] Oregon TripCheck cameras off: ODOT_TRIPCHECK_API_KEY not set',
  ];
  for (const note of notes)
    assert.equal(s.logs.filter((line) => line === note).length, 1, note);
  assert.deepEqual(
    filesIn(s.dir).filter((name) => /^(list|budget)-.*\.json$/.test(name)),
    [],
  );

  s.clock.t += 16 * MINUTE;
  await catalog();
  assert.ok(await settled(catalog));
  assert.equal(s.requests.length, 0);
  for (const note of notes)
    assert.equal(s.logs.filter((line) => line === note).length, 1, note);
  assert.deepEqual(
    filesIn(s.dir).filter((name) => /^(list|budget)-.*\.json$/.test(name)),
    [],
  );
});

test('a keyed site is asked once and a restart inside six hours asks nothing', async (t) => {
  const s = setup(
    t,
    { DRIVENC_API_KEY: NC_KEY },
    {
      answers: {
        [NC_HOST]: () => Response.json([ncRow(1), ncRow(2), ncRow(3)]),
      },
    },
  );
  const first = s.make(STATE_PACKS);
  const sources = await first();
  assert.equal(s.to(NC_HOST), 1);
  assert.equal(s.requests.length, 1);
  assert.equal(packOf(sources, 'north-carolina').length, 3);
  const ids = idsOf(packOf(sources, 'north-carolina'));
  const row = rowOf(first, 'north-carolina');
  assert.equal(row.state, 'ok');
  assert.equal(row.source, 'live');
  assert.equal(row.count, 3);
  first.dispose();

  s.clock.t += 5 * HOUR;
  const second = s.make(STATE_PACKS);
  const again = await second();
  assert.equal(s.to(NC_HOST), 1);
  assert.deepEqual(idsOf(packOf(again, 'north-carolina')), ids);
  assert.equal(rowOf(second, 'north-carolina').source, 'saved');
  second.dispose();

  s.clock.t += HOUR + MINUTE;
  const third = s.make(STATE_PACKS);
  const atOnce = await third();
  assert.deepEqual(idsOf(packOf(atOnce, 'north-carolina')), ids);
  assert.ok(await settled(third));
  assert.equal(s.to(NC_HOST), 2);
  assert.equal(s.requests.length, 2);

  const file = path.join(s.dir, 'list-north-carolina.json');
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readFileSync(file, 'utf8').includes(NC_KEY), false);
  for (const line of [...s.logs, ...s.warns])
    assert.equal(line.includes(NC_KEY), false);
});

test('Oregon is asked once in 24 hours, also across restarts', async (t) => {
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY },
    { answers: { [ODOT_HOST]: () => Response.json(answer(CAM_764, CAM_101)) } },
  );
  writeWorldConfig(s.sourceRoot, SAVED);
  for (const offset of [0, 6 * HOUR, 23 * HOUR]) {
    s.clock.t = T0 + offset;
    const catalog = s.make([worldPack(), ...STATE_PACKS]);
    const sources = await catalog();
    assert.equal(packOf(sources, 'oregon').length, 2, `at +${offset}`);
    catalog.dispose();
  }
  assert.equal(s.to(ODOT_HOST), 1);

  s.clock.t = T0 + 24 * HOUR + MINUTE;
  const later = s.make([worldPack(), ...STATE_PACKS]);
  await later();
  assert.ok(await settled(later));
  assert.equal(s.to(ODOT_HOST), 2);
  assert.equal(s.requests.length, 2);
  const file = path.join(s.dir, 'list-oregon.json');
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readFileSync(file, 'utf8').includes(ODOT_KEY), false);
});

test("a failing list is asked within the provider's limit, also across restarts", async (t) => {
  // (a) Oregon: 4 calls in 24 hours.
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY, DRIVENC_API_KEY: NC_KEY },
    {
      answers: {
        [ODOT_HOST]: () => new Response('unavailable', { status: 503 }),
        [NC_HOST]: () => new Response('unavailable', { status: 503 }),
      },
    },
  );
  writeWorldConfig(s.sourceRoot, SAVED);
  const oregonOnly = () => STATE_PACKS.filter((p) => p.name === 'oregon');
  for (let i = 0; i < 6; i += 1) {
    s.clock.t = T0 + i * 20 * MINUTE;
    const catalog = s.make([worldPack(), ...oregonOnly()]);
    await catalog();
    const row = rowOf(catalog, 'oregon');
    if (i < 4) assert.equal(row.lastError, 'http-503', `instance ${i + 1}`);
    else assert.equal(row.lastError, 'rate-limited', `instance ${i + 1}`);
    assert.equal(s.to(ODOT_HOST), Math.min(4, i + 1));
    catalog.dispose();
  }
  assert.equal(s.to(ODOT_HOST), 4);
  s.clock.t = T0 + 24 * HOUR + MINUTE;
  const next = s.make([worldPack(), ...oregonOnly()]);
  await next();
  assert.equal(s.to(ODOT_HOST), 5);
  next.dispose();

  // (b) North Carolina: 9 calls in 60 seconds.
  const ncOnly = () => STATE_PACKS.filter((p) => p.name === 'north-carolina');
  const start = s.clock.t + HOUR;
  for (let i = 0; i < 12; i += 1) {
    s.clock.t = start + i * 2000;
    const catalog = s.make(ncOnly());
    await catalog();
    catalog.dispose();
  }
  assert.equal(s.to(NC_HOST), 9);
  for (const line of [...s.logs, ...s.warns]) {
    assert.equal(line.includes(ODOT_KEY), false);
    assert.equal(line.includes(NC_KEY), false);
  }
});

test('with the Oregon key the listed cameras move to the Oregon pack and the rest stay: same ids, no camera twice, none lost', async (t) => {
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY },
    {
      answers: {
        [ODOT_HOST]: () => Response.json(answer(CAM_764, CAM_101, CAM_NEW)),
      },
    },
  );
  writeWorldConfig(s.sourceRoot, SAVED);
  const catalog = s.make([worldPack(), ...STATE_PACKS]);
  const sources = await catalog();
  const ids = idsOf(sources);
  assert.equal(ids.length, 6);
  assert.equal(new Set(ids).size, 6);
  assert.deepEqual(idsOf(packOf(sources, 'world-cameras')).sort(), [
    'world-jp-river-1',
    'world-jp-river-2',
    'world-or-363',
  ]);
  assert.deepEqual(idsOf(packOf(sources, 'oregon')).sort(), [
    'world-or-101',
    'world-or-2001',
    'world-or-764',
  ]);
  const oregonRows = sources.filter((source) =>
    source.id.startsWith('world-or-'),
  );
  assert.equal(oregonRows.length, 4);
  for (const source of oregonRows) {
    assert.equal(source.sourceKind, 'tripcheck-odot', source.id);
    assert.equal(source.frameRefreshMs, 300000, source.id);
  }
  assert.equal(
    sources.find((source) => source.id === 'world-or-363').url,
    'https://www.tripcheck.com/roadcams/cams/I-5@Goshen_pid1504.jpg',
  );
  const world = rowOf(catalog, 'world-cameras');
  assert.equal(world.count, 3);
  assert.equal(world.available, 3);
  const oregon = rowOf(catalog, 'oregon');
  assert.equal(oregon.count, 3);
  assert.equal(oregon.state, 'ok');
  const trimmed = catalog.trimmedPacks().map((row) => row.pack);
  assert.equal(trimmed.includes('world-cameras'), false);
  assert.equal(trimmed.includes('oregon'), false);
  assert.equal(catalog.catalogInfo().cap, 7351);
  assert.deepEqual(catalog.catalogInfo().keyedSlots, {
    limit: C,
    wanted: 1,
    served: 1,
    thinned: [],
  });
  for (const line of [...s.logs, ...s.warns])
    assert.equal(line.includes(ODOT_KEY), false);
});

test('a live list that fails the id guard changes nothing', async (t) => {
  const guardLine =
    '[CCTV] Oregon TripCheck camera list not used: 1 of 3 saved Oregon cameras matched (33%; 60% needed). The saved Oregon cameras stay on.';

  // (a) Nothing saved: the API lists 1 of the 3 saved Oregon cameras.
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY },
    { answers: { [ODOT_HOST]: () => Response.json(answer(CAM_764)) } },
  );
  writeWorldConfig(s.sourceRoot, SAVED);
  const first = s.make([worldPack(), ...STATE_PACKS]);
  const sources = await first();
  assert.deepEqual(idsOf(sources).sort(), [...SAVED_IDS].sort());
  for (const source of sources) assert.equal(source.pack, 'world-cameras');
  assert.equal(rowOf(first, 'world-cameras').count, 5);
  const failed = rowOf(first, 'oregon');
  assert.equal(failed.state, 'error');
  assert.equal(failed.lastError, 'bad-payload');
  assert.equal(failed.count, 0);
  assert.equal(failed.message, 'No cameras: unexpected answer');
  assert.equal(s.warns.filter((line) => line === guardLine).length, 1);
  assert.equal(
    s.warns.filter((line) => line.includes('camera list not used')).length,
    1,
  );
  assert.equal(first.catalogInfo().cap, 7350);
  const failedFile = path.join(s.dir, 'list-oregon.json');
  if (fs.existsSync(failedFile)) {
    const saved = JSON.parse(fs.readFileSync(failedFile, 'utf8'));
    assert.equal(
      Array.isArray(saved.sources) && saved.sources.length > 0,
      false,
    );
  }
  first.dispose();

  // (b) A good list was saved first; a day later the API lists 1 of 3.
  let inventory = answer(CAM_764, CAM_101, CAM_NEW);
  s.fresh({ answers: { [ODOT_HOST]: () => Response.json(inventory) } });
  writeWorldConfig(s.sourceRoot, SAVED);
  const second = s.make([worldPack(), ...STATE_PACKS]);
  const before = await second();
  const placed = (list) =>
    list.map((source) => `${source.pack}:${source.id}`).sort();
  assert.equal(before.length, 6);
  assert.equal(packOf(before, 'oregon').length, 3);
  s.clock.t += 24 * HOUR + MINUTE;
  inventory = answer(CAM_764);
  await second();
  assert.ok(await settled(second));
  const after = await second();
  assert.deepEqual(placed(after), placed(before));
  const stale = rowOf(second, 'oregon', after);
  assert.equal(stale.state, 'stale');
  assert.equal(stale.source, 'saved');
  assert.equal(
    stale.message,
    'Showing the saved list; the last refresh failed (unexpected answer)',
  );
  assert.equal(rowOf(second, 'world-cameras', after).count, 3);
  assert.equal(s.to(ODOT_HOST), 2);
  assert.equal(s.warns.filter((line) => line === guardLine).length, 1);
  const kept = fs.readFileSync(path.join(s.dir, 'list-oregon.json'), 'utf8');
  assert.ok(kept.includes('world-or-2001'));
  assert.equal(kept.includes(ODOT_KEY), false);
  second.dispose();

  // (c) Real config: an answer whose pictures and numbers match no saved
  // camera, and an answer with only ten cameras.
  const realSaved = JSON.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, DEFAULT_WORLD_CCTV_SOURCE_FILE),
      'utf8',
    ),
  ).filter((row) => row.sourceKind === 'tripcheck-odot');
  assert.equal(realSaved.length, 1176);
  const savedFile = (row) =>
    decodeURIComponent(new URL(row.url).pathname.split('/').pop());
  const inventoryRow = (row) => ({
    'device-id': Number(row.id.slice('world-or-'.length)),
    'device-name': row.name,
    latitude: row.lat,
    longitude: row.lon,
    'cctv-url': `https://tripcheck.com/RoadCams/cams/${savedFile(row)}`,
  });
  const shifted = realSaved.map((row) => {
    const plain = inventoryRow(row);
    return {
      ...plain,
      'device-id': plain['device-id'] + 100000,
      'cctv-url': plain['cctv-url'].replace(
        /_pid(\d+)/i,
        (_, pid) => `_pid${Number(pid) + 100000}`,
      ),
    };
  });
  const firstTen = realSaved.slice(0, 10).map(inventoryRow);
  process.env.CCTV_SOURCES_FILE = 'absent-source-file.json';
  for (const [label, rows, matched] of [
    ['no matching picture or number', shifted, 0],
    ['only ten cameras', firstTen, 10],
  ]) {
    s.fresh({
      root: REPO_ROOT,
      answers: { [ODOT_HOST]: () => Response.json(answer(...rows)) },
    });
    const catalog = s.make([worldPack(2230), ...STATE_PACKS]);
    const served = await catalog();
    assert.equal(served.length, 2230, label);
    for (const source of served) assert.equal(source.pack, 'world-cameras');
    assert.equal(packOf(served, 'oregon').length, 0, label);
    assert.equal(rowOf(catalog, 'oregon').lastError, 'bad-payload', label);
    assert.equal(s.to(ODOT_HOST), 1, label);
    assert.deepEqual(
      s.warns.filter((line) => line.includes('camera list not used')),
      [
        `[CCTV] Oregon TripCheck camera list not used: ${matched} of 1176 saved Oregon cameras matched (0%; 60% needed). The saved Oregon cameras stay on.`,
      ],
      label,
    );
    catalog.dispose();
  }
});

test('when the Oregon list fails and nothing is saved, the saved Oregon cameras stay', async (t) => {
  const s = setup(t, { ODOT_TRIPCHECK_API_KEY: ODOT_KEY });
  for (const [status, check] of [
    [
      503,
      (row) => {
        assert.equal(row.state, 'error');
        assert.equal(row.lastError, 'http-503');
      },
    ],
    [
      401,
      (row) => {
        assert.equal(row.state, 'error');
        assert.equal(row.lastError, 'http-401');
        assert.equal(row.keyRejected, true);
        assert.equal(
          row.message,
          'The provider rejected the key: check ODOT_TRIPCHECK_API_KEY',
        );
      },
    ],
  ]) {
    s.fresh({
      answers: { [ODOT_HOST]: () => new Response('no', { status }) },
    });
    writeWorldConfig(s.sourceRoot, SAVED);
    const catalog = s.make([worldPack(), ...STATE_PACKS]);
    const sources = await catalog();
    assert.deepEqual(idsOf(sources).sort(), [...SAVED_IDS].sort());
    for (const source of sources) assert.equal(source.pack, 'world-cameras');
    check(rowOf(catalog, 'oregon'));
    assert.equal(s.to(ODOT_HOST), 1);
    catalog.dispose();
  }
});

test('CCTV_OREGON_ENABLED=0 keeps the saved cameras even with the key', async (t) => {
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY, CCTV_OREGON_ENABLED: '0' },
    { answers: { [ODOT_HOST]: () => Response.json(answer(CAM_764, CAM_101)) } },
  );
  writeWorldConfig(s.sourceRoot, SAVED);
  const catalog = s.make([worldPack(), ...STATE_PACKS]);
  const sources = await catalog();
  assert.equal(s.to(ODOT_HOST), 0);
  assert.deepEqual(idsOf(sources).sort(), [...SAVED_IDS].sort());
  for (const source of sources) assert.equal(source.pack, 'world-cameras');
  assert.equal(rowOf(catalog, 'oregon').state, 'disabled');
});

test('a smaller Oregon cap leaves the other cameras in the World pack', async (t) => {
  const line = Array.from({ length: 12 }, (_, i) => ({
    id: `world-or-${200 + i}`,
    lat: 45.5152,
    lon: -122.6784 + i * 0.05,
    file: `cam${i}_pid${900 + i}.jpg`,
  }));
  const s = setup(
    t,
    { ODOT_TRIPCHECK_API_KEY: ODOT_KEY, CCTV_OREGON_MAX_SOURCES: '8' },
    {
      answers: {
        [ODOT_HOST]: () =>
          Response.json(
            answer(
              ...line.map((cam, i) =>
                camera({
                  'device-id': 200 + i,
                  'device-name': `Line camera ${i}`,
                  latitude: cam.lat,
                  longitude: cam.lon,
                  'cctv-url': cam.file,
                }),
              ),
            ),
          ),
      },
    },
  );
  writeWorldConfig(s.sourceRoot, [
    japanRow(1),
    japanRow(2),
    ...line.map((cam, i) =>
      oregonRow(cam.id, `Line camera ${i}`, cam.lat, cam.lon, cam.file),
    ),
  ]);
  const catalog = s.make([worldPack(14), ...STATE_PACKS]);
  const sources = await catalog();
  const ids = idsOf(sources);
  assert.equal(ids.length, 14);
  assert.equal(new Set(ids).size, 14);
  const byId = new Map(sources.map((source) => [source.id, source.pack]));
  for (let i = 0; i < 12; i += 1)
    assert.equal(
      byId.get(`world-or-${200 + i}`),
      i < 8 ? 'oregon' : 'world-cameras',
      `world-or-${200 + i}`,
    );
  assert.equal(byId.get('world-jp-river-1'), 'world-cameras');
  assert.equal(byId.get('world-jp-river-2'), 'world-cameras');
  const oregon = rowOf(catalog, 'oregon');
  assert.equal(oregon.count, 8);
  assert.equal(oregon.available, 12);
  assert.equal(rowOf(catalog, 'world-cameras').count, 6);
  assert.equal(catalog.catalogInfo().cap, 7350);
});

/** The catalog of tests 11 and 12: forty keyless packs and two keyed packs of C - 3000 rows. */
function atTheLimit() {
  return [
    ...keyless(),
    fakePack('keyed-a', C - 3000, { reserve: 'all' }),
    fakePack('keyed-b', C - 3000, { reserve: 'all' }),
  ];
}
const SLOTS_LINE = '[CCTV] keyed camera slots full: ';
const others = (sources) =>
  idsOf(sources.filter((source) => !source.pack.startsWith('keyed-')));

/** Checks of test 11 on one catalog. */
async function assertAtTheLimit(catalog, baseIds) {
  const sources = await catalog();
  assert.equal(sources.length, 7350 + C);
  assert.equal(packOf(sources, 'keyed-a').length, C - 3000);
  assert.equal(packOf(sources, 'keyed-b').length, 3000);
  assert.deepEqual(others(sources), baseIds);
  assert.equal(catalog.catalogInfo().cap, 7350 + C);
  assert.deepEqual(catalog.catalogInfo().keyedSlots, {
    limit: C,
    wanted: 2 * C - 6000,
    served: C,
    thinned: [{ pack: 'keyed-b', wanted: C - 3000, kept: 3000 }],
  });
  const a = rowOf(catalog, 'keyed-a');
  assert.equal(a.count, C - 3000);
  assert.equal(a.available, C - 3000);
  assert.equal(a.message, '');
  const b = rowOf(catalog, 'keyed-b');
  assert.equal(b.count, 3000);
  assert.equal(b.available, C - 3000);
  assert.equal(
    b.message,
    `Showing 3000 of ${C - 3000} cameras: the keyed camera slots are full`,
  );
  const trimmed = catalog.trimmedPacks();
  const tb = trimmed.find((row) => row.pack === 'keyed-b');
  assert.ok(tb);
  assert.equal(tb.available, C - 3000);
  assert.equal(tb.served, 3000);
  assert.equal(
    trimmed.some((row) => row.pack === 'keyed-a'),
    false,
  );
}

test('keyless parity at the limit: later keyed packs give way and nothing else changes', async (t) => {
  const s = setup(t);
  const base = s.make(keyless(), { cacheDir: null });
  const baseSources = await base();
  assert.equal(baseSources.length, 7350);
  const catalog = s.make(atTheLimit(), { cacheDir: null });
  await assertAtTheLimit(catalog, idsOf(baseSources));
});

test('one line says when the keyed slots are full, and an explicit total switches the rule off', async (t) => {
  const s = setup(t);
  const expected = `${SLOTS_LINE}showing ${C} of ${2 * C - 6000} keyed cameras, earlier packs first (keyed-b 3000/${C - 3000}).`;
  const slotLines = () => s.logs.filter((line) => line.startsWith(SLOTS_LINE));
  const catalog = s.make(atTheLimit(), { cacheDir: null });
  await catalog();
  assert.equal(slotLines().length, 1);
  assert.ok(slotLines()[0].startsWith(expected), slotLines()[0]);
  assert.equal(
    slotLines()[0],
    `${expected} Raise CCTV_KEYED_SLOTS_CEILING in server/providers/cctv/constants.js to show more.`,
  );
  s.clock.t += 16 * MINUTE;
  await catalog();
  assert.ok(await settled(catalog));
  assert.ok(catalog.catalogInfo().generatedAt >= T0 + 16 * MINUTE);
  assert.equal(slotLines().length, 1);

  s.logs.length = 0;
  process.env.CCTV_MAX_SOURCES = '100';
  const explicit = s.make(atTheLimit(), { cacheDir: null });
  const capped = await explicit();
  assert.equal(capped.length, 100);
  assert.equal(slotLines().length, 0);
  assert.equal(rowOf(explicit, 'keyed-a').message, '');
  assert.equal(rowOf(explicit, 'keyed-b').message, '');
  assert.deepEqual(explicit.catalogInfo().keyedSlots, {
    limit: null,
    wanted: 2 * C - 6000,
    served: null,
    thinned: [],
  });

  process.env.CCTV_MAX_SOURCES = 'nonsense';
  const base = s.make(keyless(), { cacheDir: null });
  const baseIds = idsOf(await base());
  const unset = s.make(atTheLimit(), { cacheDir: null });
  await assertAtTheLimit(unset, baseIds);
  assert.equal(unset.catalogInfo().keyedSlots.limit, C);
});

test('under the limit the keyed facts are plain', async (t) => {
  const s = setup(t);
  const catalog = s.make(
    [...keyless(), fakePack('keyed', 500, { reserve: 'all' })],
    { cacheDir: null },
  );
  const sources = await catalog();
  assert.equal(sources.length, 7850);
  assert.deepEqual(catalog.catalogInfo().keyedSlots, {
    limit: C,
    wanted: 500,
    served: 500,
    thinned: [],
  });
  assert.equal(catalog.catalogInfo().cap, 7850);
  assert.equal(
    s.logs.some((line) => line.startsWith(SLOTS_LINE)),
    false,
  );
});
