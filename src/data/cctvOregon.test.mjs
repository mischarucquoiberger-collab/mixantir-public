import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_WORLD_CCTV_SOURCE_FILE,
  ODOT_TRIPCHECK_INVENTORY_URL,
  STATE_LIST_MAX_CATALOG_BYTES,
} from '../../server/providers/cctv/constants.js';
import {
  _resetOregonNoticesForTest,
  assignOregonIds,
  loadOregonSources,
  loadSavedOregonIndex,
  oregonIdGuard,
  parseTripcheckInventory,
  tripcheckImageUrl,
  tripcheckPictureId,
} from '../../server/providers/cctv/oregon.js';
import { loadWorldCameraSources } from '../../server/providers/cctv/worldCameras.js';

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
const savedKeys = new Map();
const tempRoots = [];
test.before(() => {
  for (const name of KEY_NAMES) {
    savedKeys.set(name, process.env[name]);
    delete process.env[name];
  }
});
test.after(() => {
  for (const [name, value] of savedKeys) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const root of tempRoots)
    fs.rmSync(root, { recursive: true, force: true });
});

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const KEY = 'test-key-odot';
const ENV = { ODOT_TRIPCHECK_API_KEY: ` ${KEY} ` };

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
const CAM_363 = camera({
  'device-id': 363,
  'device-name': 'I-5 Near Goshen',
  latitude: 43.97546,
  longitude: -123.00999,
  'cctv-url': '/RoadCams/cams/I-5@Goshen_pid1504.jpg',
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

/** A temp source root; with `rows`, its World config file holds them. */
function sourceRootWith(rows) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-oregon-'));
  tempRoots.push(root);
  if (rows) {
    const file = path.join(root, DEFAULT_WORLD_CCTV_SOURCE_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(rows));
  }
  return root;
}
const FIXTURE_ROOT = sourceRootWith(SAVED);

/** The real config's saved Oregon rows, in file order. */
const REAL_SAVED = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, DEFAULT_WORLD_CCTV_SOURCE_FILE), 'utf8'),
).filter((row) => row.sourceKind === 'tripcheck-odot');

/** The saved file name of a saved row, decoded. */
const savedFile = (row) =>
  decodeURIComponent(new URL(row.url).pathname.split('/').pop());

/** One inventory row per saved row (test 3), with `change` applied. */
function realInventory(change = (row) => row) {
  return REAL_SAVED.map((row) =>
    change(
      {
        'device-id': Number(row.id.slice('world-or-'.length)),
        'device-name': row.name,
        latitude: row.lat,
        longitude: row.lon,
        'cctv-url': `https://tripcheck.com/RoadCams/cams/${savedFile(row)}`,
      },
      row,
    ),
  );
}

/** Capture console.log and console.warn separately. */
function capture(t) {
  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  return { logs, warns };
}

/** A fetch mock for the inventory URL only; any other URL throws. */
function mockFetch(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url) !== ODOT_TRIPCHECK_INVENTORY_URL)
      throw new Error('unexpected URL in test');
    calls.push({ url, init });
    return reply(url, init);
  });
  return calls;
}

test('a TripCheck camera maps to the record the World pack builds', async (t) => {
  const { logs } = capture(t);
  mockFetch(t, () => Response.json(answer(CAM_764, CAM_101, CAM_363)));
  const rows = await loadOregonSources({ sourceRoot: FIXTURE_ROOT }, ENV);
  assert.equal(rows.length, 3);
  const world = loadWorldCameraSources({ sourceRoot: FIXTURE_ROOT });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  for (const id of ['world-or-764', 'world-or-101', 'world-or-363']) {
    const row = rows.find((r) => r.id === id);
    const worldRow = world.find((r) => r.id === id);
    assert.deepEqual(plain(row), {
      ...plain(worldRow),
      license: 'ODOT TripCheck API, CCTV inventory',
    });
  }
  const row764 = rows.find((r) => r.id === 'world-or-764');
  assert.equal(
    row764.url,
    'https://www.tripcheck.com/roadcams/cams/3rd%20St%20at%20Harwood_pid3527.JPG',
  );
  assert.equal(row764.frameRefreshMs, 300000);
  assert.ok(logs.length > 0);
});

test('picture addresses are pinned to the TripCheck picture directory', () => {
  const goshen =
    'https://www.tripcheck.com/roadcams/cams/I-5@Goshen_pid1504.jpg';
  for (const raw of [
    goshen,
    'http://TripCheck.com/RoadCams/cams/I-5@Goshen_pid1504.jpg',
    '/RoadCams/cams/I-5@Goshen_pid1504.jpg',
    'I-5@Goshen_pid1504.jpg',
    'https://www.tripcheck.com/roadcams/cams/I-5@Goshen_pid1504.jpg?rand=5',
    'I-5@Goshen_pid1504.jpg#top',
  ])
    assert.equal(tripcheckImageUrl(raw), goshen, raw);
  const chetco = tripcheckImageUrl('Chetco River Harbor (USCG)_pid4918.jpg');
  assert.equal(
    chetco,
    'https://www.tripcheck.com/roadcams/cams/Chetco%20River%20Harbor%20(USCG)_pid4918.jpg',
  );
  for (const raw of [
    'https://evil.test/roadcams/cams/a_pid1.jpg',
    '//evil.test/roadcams/cams/a_pid1.jpg',
    'https://www.tripcheck.com/roadcams/other/a.jpg',
    'https://www.tripcheck.com/roadcams/cams/../x/a.jpg',
    'https://www.tripcheck.com/roadcams/cams/..%2fa.jpg',
    'https://www.tripcheck.com/roadcams/cams/a.jpg%3Fx',
    'https://www.tripcheck.com:8443/roadcams/cams/a.jpg',
    'https://u:p@www.tripcheck.com/roadcams/cams/a.jpg',
    'ftp://www.tripcheck.com/roadcams/cams/a.jpg',
    'https://www.tripcheck.com/roadcams/cams/a.png',
    '',
    null,
  ])
    assert.equal(tripcheckImageUrl(raw), '', String(raw));
  assert.equal(tripcheckPictureId(goshen), 1504);
  assert.equal(tripcheckPictureId(chetco), 4918);
  assert.equal(
    tripcheckPictureId('https://www.tripcheck.com/roadcams/cams/a.jpg'),
    null,
  );
});

test('every saved camera keeps its id (real config, 1,176 cameras)', () => {
  assert.equal(REAL_SAVED.length, 1176);
  const index = loadSavedOregonIndex(REPO_ROOT);
  assert.equal(index.count, 1176);
  const world = new Map(
    loadWorldCameraSources({ sourceRoot: REPO_ROOT }).map((row) => [
      row.id,
      row,
    ]),
  );
  const check = (inventory, agree) => {
    const { cameras, stats } = assignOregonIds(
      parseTripcheckInventory(answer(...inventory)),
      index,
    );
    assert.equal(cameras.length, 1176);
    cameras.forEach((cam, i) => {
      assert.equal(cam.id, REAL_SAVED[i].id);
      assert.equal(cam.url, world.get(cam.id).url, cam.id);
    });
    assert.equal(new Set(cameras.map((cam) => cam.id)).size, 1176);
    assert.deepEqual(stats, {
      picture: 1176,
      number: 0,
      fresh: 0,
      dropped: 0,
      agree,
      unmatched: 0,
    });
  };
  check(realInventory(), 1176);
  check(
    realInventory((row) => ({
      ...row,
      'device-id': row['device-id'] + 100000,
    })),
    0,
  );
  check(
    realInventory((row) => ({ ...row, 'device-id': row['device-id'] + 1 })),
    0,
  );
});

test('a re-issued picture keeps its id by number and place; a far one does not', () => {
  const index = loadSavedOregonIndex(REPO_ROOT);
  const near = assignOregonIds(
    parseTripcheckInventory(
      answer(camera({ 'cctv-url': 'New_pid9999.jpg', latitude: 44.3039 })),
    ),
    index,
  );
  assert.deepEqual(
    near.cameras.map((cam) => cam.id),
    ['world-or-764'],
  );
  assert.equal(near.stats.number, 1);
  const far = assignOregonIds(
    parseTripcheckInventory(
      answer(camera({ 'cctv-url': 'New_pid9999.jpg', latitude: 44.4029 })),
    ),
    index,
  );
  assert.deepEqual(
    far.cameras.map((cam) => cam.id),
    ['world-or-d764'],
  );
  assert.equal(far.stats.fresh, 1);
});

test('a new camera gets an id no saved camera has', () => {
  const index = loadSavedOregonIndex(REPO_ROOT);
  const brandNew = assignOregonIds(
    parseTripcheckInventory(answer(CAM_NEW)),
    index,
  );
  assert.deepEqual(
    brandNew.cameras.map((cam) => cam.id),
    ['world-or-2001'],
  );
  const another = assignOregonIds(
    parseTripcheckInventory(
      answer(camera({ 'device-id': 118, 'cctv-url': 'Another_pid9002.jpg' })),
    ),
    index,
  );
  assert.deepEqual(
    another.cameras.map((cam) => cam.id),
    ['world-or-118'],
  );
});

test('two cameras with one picture never share an id', () => {
  const index = loadSavedOregonIndex(REPO_ROOT);
  const shared = assignOregonIds(
    parseTripcheckInventory(answer(camera(), camera({ 'device-id': 3000 }))),
    index,
  );
  assert.deepEqual(
    shared.cameras.map((cam) => cam.id),
    ['world-or-764', 'world-or-3000'],
  );
  const sameNumber = parseTripcheckInventory(
    answer(camera(), camera({ 'device-name': 'Second copy' })),
  );
  assert.equal(sameNumber.length, 1);
  assert.equal(sameNumber[0].name, '3rd St at Harwood MP18.35');
});

test("rows outside Oregon's box, without a number or without a picture are skipped", () => {
  for (const row of [
    camera({ latitude: 48 }),
    camera({ longitude: -100 }),
    camera({ 'device-id': 'abc' }),
    camera({ 'device-id': '' }),
    camera({ 'cctv-url': 'https://evil.test/x.jpg' }),
    null,
  ])
    assert.deepEqual(
      parseTripcheckInventory(answer(row)),
      [],
      JSON.stringify(row),
    );
  assert.equal(parseTripcheckInventory({}), null);
  assert.equal(parseTripcheckInventory({ CCTVInventoryRequest: 'x' }), null);
  const bare = parseTripcheckInventory([CAM_101]);
  assert.equal(bare.length, 1);
  const strings = parseTripcheckInventory(
    answer(camera({ latitude: '44.3029', longitude: '-120.8549' })),
  );
  assert.equal(strings.length, 1);
  assert.equal(strings[0].lat, 44.3029);
  assert.equal(strings[0].lon, -120.8549);
});

test('without the key no request is made and one line says so', async (t) => {
  _resetOregonNoticesForTest();
  const { logs, warns } = capture(t);
  const calls = mockFetch(t, () => Response.json(answer(CAM_764)));
  const budgetCalls = [];
  const budgets = {
    acquire: async (...args) => {
      budgetCalls.push(args);
      return { ok: true };
    },
  };
  assert.deepEqual(await loadOregonSources({ budgets }, {}), []);
  assert.deepEqual(
    await loadOregonSources({ budgets }, { ODOT_TRIPCHECK_API_KEY: '  ' }),
    [],
  );
  assert.equal(calls.length, 0);
  assert.equal(budgetCalls.length, 0);
  assert.deepEqual(logs, [
    '[CCTV] Oregon TripCheck cameras off: ODOT_TRIPCHECK_API_KEY not set',
  ]);
  assert.deepEqual(warns, []);
});

test('the key travels in the Ocp-Apim-Subscription-Key header, never in the address', async (t) => {
  const { logs, warns } = capture(t);
  const calls = mockFetch(t, () => Response.json(answer(CAM_764, CAM_101)));
  const result = await loadOregonSources({ sourceRoot: FIXTURE_ROOT }, ENV);
  assert.equal(result.length, 2);
  assert.equal(calls.length, 1);
  assert.equal(
    String(calls[0].url),
    'https://api.odot.state.or.us/tripcheck/Cctv/Inventory',
  );
  assert.deepEqual(calls[0].init.headers, {
    Accept: 'application/json',
    'Ocp-Apim-Subscription-Key': KEY,
  });
  assert.equal(calls[0].init.redirect, 'manual');
  const text = [...logs, ...warns, JSON.stringify(result)].join('\n');
  assert.equal(text.includes(KEY), false);
});

test('failures give reason words and never the key', async (t) => {
  const { logs, warns } = capture(t);
  let reply = null;
  const calls = mockFetch(t, (url, init) => reply(url, init));
  const cases = [
    {
      reply: () => new Response('denied', { status: 401 }),
      reason: 'http-401',
      warn: '[CCTV] Oregon TripCheck camera download failed: 401 (check ODOT_TRIPCHECK_API_KEY)',
    },
    {
      reply: () => new Response('slow down', { status: 429 }),
      reason: 'http-429',
      warn: '[CCTV] Oregon TripCheck camera download failed: 429',
    },
    {
      reply: () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://elsewhere.test/' },
        }),
      reason: 'redirect',
      warn: '[CCTV] Oregon TripCheck camera list redirected; redirects are not followed',
    },
    {
      reply: () => new Response('x'.repeat(STATE_LIST_MAX_CATALOG_BYTES + 1)),
      reason: 'too-large',
      warn: '[CCTV] Oregon TripCheck camera download error: too-large',
    },
    {
      reply: () => Response.json({ 'organization-information': {} }),
      reason: 'bad-payload',
      warn: '[CCTV] Oregon TripCheck camera download error: bad-payload',
    },
    {
      reply: () => {
        throw new TypeError(`fetch failed ${KEY}`);
      },
      reason: 'network',
      warn: '[CCTV] Oregon TripCheck camera download error: network',
    },
  ];
  for (const item of cases) {
    reply = item.reply;
    calls.length = 0;
    warns.length = 0;
    const result = await loadOregonSources({ sourceRoot: FIXTURE_ROOT }, ENV);
    assert.equal(result.length, 0, item.reason);
    assert.equal(result.loadError, item.reason);
    assert.equal(calls.length, 1, item.reason);
    assert.deepEqual(warns, [item.warn]);
  }
  assert.equal([...logs, ...warns].join('\n').includes(KEY), false);
});

test('the budget is asked first and a refusal is said once per streak', async (t) => {
  _resetOregonNoticesForTest();
  const { logs } = capture(t);
  const calls = mockFetch(t, () => Response.json(answer(CAM_764, CAM_101)));
  const args = [];
  let grant = { ok: true };
  const budgets = {
    acquire: async (...a) => {
      args.push(a);
      return grant;
    },
  };
  const options = { budgets, sourceRoot: FIXTURE_ROOT };
  const deferral =
    '[CCTV] Oregon TripCheck camera list deferred: request budget in use';

  assert.equal((await loadOregonSources(options, ENV)).length, 2);
  assert.deepEqual(args, [['odot-tripcheck', { maxWaitMs: 2000 }]]);
  assert.equal(calls.length, 1);

  grant = { ok: false, reason: 'budget', retryAfterMs: 60000 };
  logs.length = 0;
  for (let i = 0; i < 3; i += 1) {
    const refused = await loadOregonSources(options, ENV);
    assert.equal(refused.loadError, 'rate-limited');
    assert.equal(refused.retryAfterMs, 60000);
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(
    logs.filter((line) => line === deferral),
    [deferral],
  );

  grant = { ok: true };
  await loadOregonSources(options, ENV);
  grant = { ok: false, reason: 'budget' };
  logs.length = 0;
  await loadOregonSources(options, ENV);
  assert.deepEqual(logs, [deferral]);
});

test('the loaded line reports how the ids were matched', async (t) => {
  const { logs, warns } = capture(t);
  mockFetch(t, () => Response.json(answer(CAM_764, CAM_101, CAM_NEW)));
  const result = await loadOregonSources({ sourceRoot: FIXTURE_ROOT }, ENV);
  assert.deepEqual(logs, [
    '[CCTV] Loaded Oregon TripCheck cameras: 3 listed, using nearest 3 (2 keep their id: 2 by picture, 0 by number and place; 1 new; 1 saved cameras not listed stay in the World pack; device number equals the saved number for 2 of 2)',
  ]);
  assert.deepEqual(
    new Set(result.map((row) => row.id)),
    new Set(['world-or-764', 'world-or-101', 'world-or-2001']),
  );
  assert.equal(result.available, 3);
  assert.deepEqual(warns, []);
});

test('the guard is 60 percent of the saved cameras', () => {
  assert.deepEqual(oregonIdGuard({ picture: 700, number: 6 }, 1176), {
    ok: true,
    matched: 706,
    saved: 1176,
    percent: 60,
  });
  assert.deepEqual(oregonIdGuard({ picture: 705, number: 0 }, 1176), {
    ok: false,
    matched: 705,
    saved: 1176,
    percent: 59,
  });
  const twoOfThree = oregonIdGuard({ picture: 2, number: 0 }, 3);
  assert.equal(twoOfThree.ok, true);
  assert.equal(twoOfThree.percent, 66);
  const oneOfThree = oregonIdGuard({ picture: 1, number: 0 }, 3);
  assert.equal(oneOfThree.ok, false);
  assert.equal(oneOfThree.percent, 33);
  assert.deepEqual(oregonIdGuard({ picture: 0, number: 0 }, 0), {
    ok: false,
    matched: 0,
    saved: 0,
    percent: 0,
  });
});

test('a list that matches too few saved cameras is not used (real config)', async (t) => {
  const { logs, warns } = capture(t);
  let inventory = [];
  mockFetch(t, () => Response.json(answer(...inventory)));
  const load = (env = {}, sourceRoot = REPO_ROOT) =>
    loadOregonSources({ sourceRoot }, { ODOT_TRIPCHECK_API_KEY: KEY, ...env });
  const reset = () => {
    logs.length = 0;
    warns.length = 0;
  };
  const notUsed = (matched, percent) =>
    `[CCTV] Oregon TripCheck camera list not used: ${matched} of 1176 saved Oregon cameras matched (${percent}%; 60% needed). The saved Oregon cameras stay on.`;
  const loaded = () => logs.filter((line) => line.includes('Loaded Oregon'));

  // (a) No picture and no number matches.
  inventory = realInventory((row) => ({
    ...row,
    'device-id': row['device-id'] + 100000,
    'cctv-url': row['cctv-url'].replace(
      /_pid(\d+)/i,
      (_, pid) => `_pid${Number(pid) + 100000}`,
    ),
  }));
  reset();
  let result = await load();
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'bad-payload');
  assert.deepEqual(warns, [notUsed(0, 0)]);
  assert.deepEqual(loaded(), []);

  // (b) Only the first 10 cameras.
  inventory = realInventory().slice(0, 10);
  reset();
  result = await load();
  assert.equal(result.loadError, 'bad-payload');
  assert.deepEqual(warns, [notUsed(10, 0)]);

  // (c) 705 fails, 706 passes.
  inventory = realInventory().slice(0, 705);
  reset();
  result = await load();
  assert.equal(result.loadError, 'bad-payload');
  assert.deepEqual(warns, [notUsed(705, 59)]);
  inventory = realInventory().slice(0, 706);
  reset();
  result = await load();
  assert.equal(result.length, 706);
  assert.equal(result.loadError, undefined);
  assert.deepEqual(warns, []);
  assert.deepEqual(logs, [
    '[CCTV] Loaded Oregon TripCheck cameras: 706 listed, using nearest 706 (706 keep their id: 706 by picture, 0 by number and place; 0 new; 470 saved cameras not listed stay in the World pack; device number equals the saved number for 706 of 706)',
  ]);

  // (d) No `_pid` names: every id by number and place.
  inventory = realInventory((row) => ({
    ...row,
    'cctv-url': `cam${row['device-id']}.jpg`,
  }));
  reset();
  result = await load();
  assert.equal(result.length, 1176);
  const savedIds = new Set(REAL_SAVED.map((row) => row.id));
  for (const row of result) assert.ok(savedIds.has(row.id), row.id);
  assert.equal(new Set(result.map((row) => row.id)).size, 1176);
  assert.equal(loaded().length, 1);
  assert.ok(loaded()[0].includes('0 by picture, 1176 by number and place'));

  // (e) No config file to match against.
  inventory = [CAM_764, CAM_101];
  reset();
  result = await load({}, sourceRootWith(null));
  assert.equal(result.loadError, 'bad-payload');
  assert.deepEqual(warns, [
    '[CCTV] Oregon TripCheck camera list not used: no saved Oregon cameras to match (config/cctv_sources.world-image-cameras.json)',
  ]);

  // (f) A small cap never fails the guard.
  inventory = realInventory();
  reset();
  result = await load({ CCTV_OREGON_MAX_SOURCES: '8' });
  assert.equal(result.length, 8);
  assert.equal(result.available, 1176);
  assert.deepEqual(warns, []);
});
