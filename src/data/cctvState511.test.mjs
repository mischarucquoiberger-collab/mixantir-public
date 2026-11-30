import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE_LIST_MAX_CATALOG_BYTES } from '../../server/providers/cctv/constants.js';
import { fallbackHeadingFromId } from '../../server/providers/cctv/normalize.js';
import {
  _resetState511KeyNoticeForTest,
  loadState511Sources,
  parseState511Cameras,
  state511Facing,
  state511ImageUrl,
} from '../../server/providers/cctv/state511.js';
import { STATE_511_SITES } from '../../server/providers/cctv/state511Sites.js';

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
});

const NC = STATE_511_SITES.find((s) => s.pack === 'north-carolina');
const ID = STATE_511_SITES.find((s) => s.pack === 'idaho');
const NC_ROW = {
  Id: 4213,
  Source: 'NCDOT',
  SourceId: '4213',
  Roadway: 'I-40',
  Direction: 'Eastbound',
  Latitude: 35.7796,
  Longitude: -78.6382,
  Location: 'I-40 at Wade Ave',
  SortOrder: 0,
  County: 'Wake',
  Views: [
    {
      Id: 4213,
      Url: 'https://www.drivenc.gov/map/Cctv/4213',
      Status: 'Enabled',
      Description: '',
      VideoUrl:
        'https://services.ncdot.gov:8887/live/cam4213.stream/playlist.m3u8',
    },
  ],
};
const ID_ROW = {
  Id: 631,
  Source: 'ITD',
  SourceId: '631',
  Roadway: 'I-84',
  Direction: 'Unknown',
  Latitude: 43.615,
  Longitude: -116.2023,
  Location: 'I-84 at Broadway',
  SortOrder: 1,
  Views: [
    {
      Id: 631,
      Url: 'https://511.idaho.gov/map/Cctv/631',
      Status: 'Enabled',
      Description: 'Looking East',
    },
    {
      Id: 632,
      Url: 'https://511.idaho.gov/map/Cctv/632',
      Status: 'Enabled',
      Description: 'Looking West',
    },
    {
      Id: 633,
      Url: 'https://511.idaho.gov/map/Cctv/633',
      Status: 'Disabled',
      Description: 'Looking North',
    },
  ],
};

const KEY = 'test-key-drivenc';
const ENV = { DRIVENC_API_KEY: ` ${KEY} ` };

/** ID_ROW with the descriptions of its views replaced, in order. */
function idRowWith(...descriptions) {
  return {
    ...ID_ROW,
    Views: ID_ROW.Views.map((view, index) =>
      index < descriptions.length
        ? { ...view, Description: descriptions[index] }
        : view,
    ),
  };
}

/** Capture console.log and console.warn separately. */
function capture(t) {
  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  return { logs, warns };
}

/**
 * A fetch mock: `answer(url, init)` gives the Response for a list URL of a
 * known site; any other URL throws, so a test can never reach the network.
 */
function mockFetch(t, answer) {
  const calls = [];
  const origins = new Set(
    STATE_511_SITES.map((site) => new URL(site.listUrl).origin),
  );
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const parsed = new URL(String(url));
    if (
      !origins.has(parsed.origin) ||
      parsed.pathname !== '/api/v2/get/cameras'
    )
      throw new Error(`unexpected URL in test: ${parsed.origin}`);
    calls.push({ url: parsed, init });
    return answer(parsed, init);
  });
  return calls;
}

/** A budget that grants every call and records its arguments. */
function grantingBudgets() {
  const calls = [];
  return {
    calls,
    acquire: async (...args) => {
      calls.push(args);
      return { ok: true };
    },
  };
}

test('a North Carolina camera maps to one record on the pinned picture address', () => {
  const parsed = parseState511Cameras(NC, [NC_ROW]);
  assert.equal(parsed.views, 1);
  assert.equal(parsed.enabled, 1);
  assert.equal(parsed.sites, 1);
  assert.deepEqual(parsed.cameras, [
    {
      id: 'drivenc-4213',
      name: 'I-40 at Wade Ave',
      city: 'North Carolina',
      cityId: 'north-carolina',
      provider: 'DriveNC (NCDOT)',
      lat: 35.7796,
      lon: -78.6382,
      headingDeg: fallbackHeadingFromId('drivenc-4213'),
      headingConfidence: 'low',
      pitchDeg: -18,
      fovDeg: 44,
      rangeM: 145,
      mountHeightM: 8,
      groundElevationM: 150,
      feedType: 'image',
      url: 'https://www.drivenc.gov/map/Cctv/4213',
      snapshotUrl: 'https://www.drivenc.gov/map/Cctv/4213',
      frameRefreshMs: 60000,
      sourceKind: 'drivenc-511-api',
      license:
        'DriveNC developer API, North Carolina Department of Transportation',
    },
  ]);
});

test('one record per enabled view, named by its description', () => {
  const parsed = parseState511Cameras(ID, [ID_ROW]);
  assert.deepEqual(
    parsed.cameras.map((c) => c.id),
    ['idaho511-631', 'idaho511-632'],
  );
  assert.deepEqual(
    parsed.cameras.map((c) => c.name),
    ['I-84 at Broadway - Looking East', 'I-84 at Broadway - Looking West'],
  );
  assert.deepEqual(
    parsed.cameras.map((c) => c.headingDeg),
    [90, 270],
  );
  for (const camera of parsed.cameras) {
    assert.equal(camera.headingConfidence, 'high');
    assert.equal(camera.pitchDeg, -24);
    assert.equal(camera.fovDeg, 56);
    assert.equal(camera.rangeM, 210);
    assert.equal(camera.mountHeightM, 10);
  }
  assert.equal(parsed.views, 3);
  assert.equal(parsed.enabled, 2);
  assert.equal(parsed.sites, 1);

  const blank = parseState511Cameras(ID, [idRowWith('', '')]);
  assert.deepEqual(
    blank.cameras.map((c) => c.name),
    ['I-84 at Broadway (view 1)', 'I-84 at Broadway (view 2)'],
  );
  for (const camera of blank.cameras) {
    assert.equal(camera.headingConfidence, 'low');
    assert.equal(camera.headingDeg, fallbackHeadingFromId(camera.id));
  }
});

test('only a stated facing gives a heading', () => {
  assert.equal(state511Facing('Looking East'), 90);
  assert.equal(state511Facing('Facing NW'), 315);
  assert.equal(state511Facing('looking north east'), 45);
  assert.equal(state511Facing('Camera 2, facing S on I-15'), 180);
  assert.equal(state511Facing('Looking North-East'), 45);
  assert.equal(state511Facing('Looking South-West'), 225);
  assert.equal(state511Facing('Facing north - west'), 315);
  assert.equal(state511Facing('Facing North East'), 45);
  assert.equal(state511Facing('Looking NE'), 45);
  assert.equal(state511Facing('Looking East - I-84 at Exit 5'), 90);
  for (const text of [
    'East Main St',
    'Eastbound',
    'I-84 EB',
    'Looking Northbound',
    'Looking N/E',
    'Looking East/West',
    'Looking North / South',
    'Facing S-W',
    '',
    null,
  ])
    assert.ok(Number.isNaN(state511Facing(text)), String(text));
});

test('a view marked down is left out when the camera has another view', () => {
  const one = parseState511Cameras(ID, [
    idRowWith('Looking East', 'Camera Down'),
  ]);
  assert.deepEqual(
    one.cameras.map((c) => [c.id, c.name, c.headingDeg]),
    [['idaho511-631', 'I-84 at Broadway', 90]],
  );
  const both = parseState511Cameras(ID, [
    idRowWith('Camera Down', 'Camera Down'),
  ]);
  assert.deepEqual(
    both.cameras.map((c) => c.name),
    ['I-84 at Broadway (view 1)', 'I-84 at Broadway (view 2)'],
  );
  const downtown = parseState511Cameras(ID, [
    idRowWith('Looking East', 'Downtown'),
  ]);
  assert.equal(downtown.cameras.length, 2);
});

test('the stream address is never stored', () => {
  const text = JSON.stringify(parseState511Cameras(NC, [NC_ROW]).cameras);
  for (const word of [
    'VideoUrl',
    'm3u8',
    'ncdot.gov',
    'County',
    'Wake',
    'Eastbound',
  ])
    assert.equal(text.includes(word), false, word);
});

test("picture addresses are pinned to the site's own picture directory", () => {
  for (const raw of [
    'https://www.drivenc.gov/map/Cctv/4213',
    'https://drivenc.gov/map/Cctv/4213?t=1',
    'http://WWW.DRIVENC.GOV/map/cctv/4213#x',
    'https://nc.cdn.traveliq.co/map/Cctv/4213',
    'https://x.stage.traveliq.co/map/Cctv/4213',
  ])
    assert.equal(
      state511ImageUrl(NC, raw),
      'https://www.drivenc.gov/map/Cctv/4213',
      raw,
    );
  for (const raw of [
    'https://evil.test/map/Cctv/1',
    'https://www.drivenc.gov.evil.test/map/Cctv/1',
    'https://x.traveliq.co.evil.test/map/Cctv/1',
    'https://eviltraveliq.co/map/Cctv/1',
    'https://traveliq.co/map/Cctv/1',
    'https://511.idaho.gov/map/Cctv/1',
    'https://www.drivenc.gov/map/Cctv/1/extra',
    'https://www.drivenc.gov/map/Cctv/a%2Fb',
    'https://www.drivenc.gov/map/Cctv/',
    'https://www.drivenc.gov/api/v2/get/cameras',
    'https://user:pw@www.drivenc.gov/map/Cctv/1',
    'https://www.drivenc.gov:8443/map/Cctv/1',
    'https://x.traveliq.co:8443/map/Cctv/1',
    'ftp://www.drivenc.gov/map/Cctv/1',
    '/map/Cctv/1',
    '',
    null,
    42,
  ])
    assert.equal(state511ImageUrl(NC, raw), '', String(raw));
});

test('rows without a usable position or view are skipped', () => {
  const view = NC_ROW.Views[0];
  for (const row of [
    { ...NC_ROW, Latitude: 0 },
    { ...NC_ROW, Latitude: 40.1 },
    { ...NC_ROW, Latitude: 'north' },
    { ...NC_ROW, Views: [] },
    { ...NC_ROW, Views: 'x' },
    { ...NC_ROW, Views: [{ ...view, Status: 'Disabled' }] },
    { ...NC_ROW, Views: [{ ...view, Url: 'https://evil.test/map/Cctv/1' }] },
    null,
    7,
  ])
    assert.equal(
      parseState511Cameras(NC, [row]).cameras.length,
      0,
      JSON.stringify(row),
    );
  const text = parseState511Cameras(NC, [{ ...NC_ROW, Latitude: '35.7796' }]);
  assert.equal(text.cameras.length, 1);
  assert.equal(text.cameras[0].lat, 35.7796);
  const twice = parseState511Cameras(NC, [
    NC_ROW,
    { ...NC_ROW, Location: 'Second copy' },
  ]);
  assert.deepEqual(
    twice.cameras.map((c) => [c.id, c.name]),
    [['drivenc-4213', 'I-40 at Wade Ave']],
  );
});

test('without its key a site makes no request and says so once', async (t) => {
  _resetState511KeyNoticeForTest();
  const { logs, warns } = capture(t);
  const calls = mockFetch(t, () => Response.json([]));
  const budgets = grantingBudgets();
  for (const site of STATE_511_SITES) {
    assert.deepEqual(await loadState511Sources(site, { budgets }, {}), []);
    assert.deepEqual(
      await loadState511Sources(site, { budgets }, { [site.keyEnv]: '   ' }),
      [],
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(budgets.calls.length, 0);
  assert.deepEqual(
    logs,
    STATE_511_SITES.map(
      (site) => `[CCTV] ${site.label} cameras off: ${site.keyEnv} not set`,
    ),
  );
  assert.equal(
    logs[0],
    '[CCTV] North Carolina cameras off: DRIVENC_API_KEY not set',
  );
  assert.equal(logs[1], '[CCTV] Idaho cameras off: IDAHO_511_API_KEY not set');
  assert.deepEqual(warns, []);
});

test('with a key one request carries it in the key parameter and nowhere else', async (t) => {
  const { logs, warns } = capture(t);
  const calls = mockFetch(t, () => Response.json([NC_ROW]));
  const result = await loadState511Sources(NC, {}, ENV);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url.origin, 'https://www.drivenc.gov');
  assert.equal(url.pathname, '/api/v2/get/cameras');
  assert.deepEqual([...url.searchParams.entries()].sort(), [
    ['format', 'json'],
    ['key', KEY],
  ]);
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(init.headers, { Accept: 'application/json' });
  assert.deepEqual(
    result.map((c) => c.id),
    ['drivenc-4213'],
  );
  assert.deepEqual(logs, [
    '[CCTV] Loaded North Carolina camera sources: 1 views at 1 sites (using nearest 1)',
  ]);
  assert.deepEqual(warns, []);
  const text = [...logs, ...warns, JSON.stringify(result)].join('\n');
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes('key='), false);
});

test('a refused key, a redirect, a large body, a bad answer and a network error give reason words', async (t) => {
  const cases = [
    {
      answer: () => new Response('Invalid Key', { status: 400 }),
      reason: 'http-400',
      warn: '[CCTV] North Carolina camera download failed: 400 (check DRIVENC_API_KEY)',
    },
    {
      answer: () => new Response('slow down', { status: 429 }),
      reason: 'http-429',
      warn: '[CCTV] North Carolina camera download failed: 429',
    },
    {
      answer: () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://elsewhere.test/' },
        }),
      reason: 'redirect',
      warn: '[CCTV] North Carolina camera list redirected; redirects are not followed',
    },
    {
      answer: () => new Response('x'.repeat(STATE_LIST_MAX_CATALOG_BYTES + 1)),
      reason: 'too-large',
      warn: '[CCTV] North Carolina camera download error: too-large',
    },
    {
      answer: () => Response.json({ error: 'x' }),
      reason: 'bad-payload',
      warn: '[CCTV] North Carolina camera download error: bad-payload',
    },
    {
      answer: () => {
        throw new TypeError(
          `fetch failed https://www.drivenc.gov/api/v2/get/cameras?key=${KEY}`,
        );
      },
      reason: 'network',
      warn: '[CCTV] North Carolina camera download error: network',
    },
    {
      answer: () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      },
      reason: 'timeout',
      warn: '[CCTV] North Carolina camera download error: timeout',
    },
  ];
  const { logs, warns } = capture(t);
  let answer = null;
  const calls = mockFetch(t, (url, init) => answer(url, init));
  for (const item of cases) {
    answer = item.answer;
    calls.length = 0;
    logs.length = 0;
    warns.length = 0;
    const result = await loadState511Sources(NC, {}, ENV);
    assert.equal(result.length, 0, item.reason);
    assert.equal(result.loadError, item.reason);
    assert.equal(calls.length, 1, item.reason);
    assert.deepEqual(warns, [item.warn]);
    assert.equal([...logs, ...warns].join('\n').includes(KEY), false);
  }
});

test('the request budget is taken first and a refusal makes no request', async (t) => {
  const { logs } = capture(t);
  const order = [];
  const calls = mockFetch(t, () => {
    order.push('fetch');
    return Response.json([NC_ROW]);
  });

  const args = [];
  const granted = await loadState511Sources(
    NC,
    {
      budgets: {
        acquire: async (...a) => {
          order.push('budget');
          args.push(a);
          return { ok: true };
        },
      },
    },
    ENV,
  );
  assert.equal(granted.length, 1);
  assert.deepEqual(args, [['drivenc', { maxWaitMs: 2000 }]]);
  assert.deepEqual(order, ['budget', 'fetch']);

  calls.length = 0;
  logs.length = 0;
  const refused = await loadState511Sources(
    NC,
    {
      budgets: {
        acquire: async () => ({
          ok: false,
          reason: 'budget',
          retryAfterMs: 4200,
        }),
      },
    },
    ENV,
  );
  assert.equal(calls.length, 0);
  assert.equal(refused.length, 0);
  assert.equal(refused.loadError, 'rate-limited');
  assert.equal(refused.retryAfterMs, 4200);
  assert.deepEqual(logs, [
    '[CCTV] North Carolina camera list deferred: request budget in use',
  ]);

  logs.length = 0;
  const thrown = await loadState511Sources(
    NC,
    {
      budgets: {
        acquire: async () => {
          throw new Error('disk full');
        },
      },
    },
    ENV,
  );
  assert.equal(calls.length, 0);
  assert.equal(thrown.length, 0);
  assert.equal(thrown.loadError, 'rate-limited');
  assert.equal(thrown.retryAfterMs, undefined);
  assert.deepEqual(logs, [
    '[CCTV] North Carolina camera list deferred: request budget in use',
  ]);
});

test('cameras are ordered nearest a city first and capped by the setting', async (t) => {
  const rows = Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    return {
      ...NC_ROW,
      Id: n,
      Latitude: 35.2271 + n * 0.01,
      Longitude: -80.8431,
      Location: `Camera ${n}`,
      Views: [{ ...NC_ROW.Views[0], Id: n, Url: `${NC.imageOrigin}${n}` }],
    };
  }).reverse();
  capture(t);
  mockFetch(t, () => Response.json(rows));
  const eight = await loadState511Sources(
    NC,
    {},
    {
      ...ENV,
      CCTV_NORTH_CAROLINA_MAX_SOURCES: '8',
    },
  );
  assert.deepEqual(
    eight.map((c) => c.id),
    Array.from({ length: 8 }, (_, i) => `drivenc-${i + 1}`),
  );
  assert.equal(eight.available, 12);
  const low = await loadState511Sources(
    NC,
    {},
    {
      ...ENV,
      CCTV_NORTH_CAROLINA_MAX_SOURCES: '2',
    },
  );
  assert.equal(low.length, 8);
  const nonsense = await loadState511Sources(
    NC,
    {},
    {
      ...ENV,
      CCTV_NORTH_CAROLINA_MAX_SOURCES: 'nonsense',
    },
  );
  assert.equal(nonsense.length, 12);
});

test('a list with no usable view says why', async (t) => {
  const { warns } = capture(t);
  mockFetch(t, () =>
    Response.json([
      { ...NC_ROW, Views: [{ ...NC_ROW.Views[0], Status: 'Disabled' }] },
    ]),
  );
  const result = await loadState511Sources(NC, {}, ENV);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, undefined);
  assert.deepEqual(warns, [
    '[CCTV] North Carolina camera list had no usable views: 1 cameras, 1 views, 0 enabled',
  ]);
});

test('the same loader serves every site', async (t) => {
  capture(t);
  const calls = mockFetch(t, (url) => {
    const site = STATE_511_SITES.find(
      (s) => new URL(s.listUrl).origin === url.origin,
    );
    return Response.json([
      {
        Id: 77,
        Roadway: 'Main road',
        Latitude: site.anchors[0].lat,
        Longitude: site.anchors[0].lon,
        Location: 'Main road at the anchor',
        Views: [
          {
            Id: 77,
            Url: `${site.imageOrigin}77`,
            Status: 'Enabled',
            Description: '',
          },
        ],
      },
    ]);
  });
  for (const site of STATE_511_SITES) {
    const budgets = grantingBudgets();
    const key = `test-key-${site.pack}`;
    const before = calls.length;
    const result = await loadState511Sources(
      site,
      { budgets },
      {
        [site.keyEnv]: key,
      },
    );
    assert.equal(result.length, 1, site.pack);
    const [camera] = result;
    assert.equal(camera.id, `${site.idPrefix}-77`);
    assert.equal(camera.url, `${site.imageOrigin}77`);
    assert.equal(camera.provider, site.provider);
    assert.equal(camera.cityId, site.pack);
    assert.equal(camera.sourceKind, site.sourceKind);
    assert.equal(camera.license, site.license);
    assert.equal(calls.length, before + 1);
    const { url } = calls.at(-1);
    assert.equal(url.origin, new URL(site.listUrl).origin);
    assert.equal(url.searchParams.get('key'), key);
    assert.deepEqual(
      budgets.calls.map(([name]) => name),
      [site.budget],
    );
  }
});
