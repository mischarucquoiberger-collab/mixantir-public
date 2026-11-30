import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import {
  OHGO_CAMERAS_URL,
  OHGO_IMAGE_ORIGIN,
  OHGO_MAX_CATALOG_BYTES,
} from '../../server/providers/cctv/constants.js';
import { fetchWithinHost } from '../../server/providers/cctv/media.js';
import { fallbackHeadingFromId } from '../../server/providers/cctv/normalize.js';
import {
  _resetOhgoKeyNoticeForTest,
  loadOhgoSources,
  ohgoViewToSource,
} from '../../server/providers/cctv/ohgo.js';

/** The five key variables, removed so no real key can reach a test. */
const NO_KEYS = {
  WSDOT_API_KEY: undefined,
  OHGO_API_KEY: undefined,
  ONTARIO_511_API_KEY: undefined,
  TFL_APP_KEY: undefined,
  OTTAWA_CAMERA_CERTIFICATE: undefined,
};

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries({ ...NO_KEYS, ...env })) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Capture console.log and console.warn separately. */
function capture(t) {
  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  return { logs, warns };
}

const KEY = { OHGO_API_KEY: 'test-key' };

/** The sample record of the spec, in the live camelCase shape. */
const sample = (over = {}) => ({
  links: [],
  id: '00000000000001',
  latitude: 41.50557,
  longitude: -82.84921,
  location: 'SR-2 at S Lightner Rd, 5060',
  description: 'SR-2 at S Lightner Rd, 5060',
  cameraViews: [
    {
      direction: 'View',
      smallUrl:
        'https://itscameras.dot.state.oh.us:443/images/toledo/SR2-EB-WestSign.jpg',
      largeUrl:
        'https://itscameras.dot.state.oh.us:443/images/toledo/SR2-EB-WestSign.jpg',
      mainRoute: 'SR-2 at S Lightner Rd, 5060',
    },
  ],
  ...over,
});

/** Re-key a camelCase value the way the documentation names it (PascalCase). */
function pascal(value) {
  if (Array.isArray(value)) return value.map(pascal);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key[0].toUpperCase() + key.slice(1),
      pascal(inner),
    ]),
  );
}

/** A list answer in the live shape. */
const listBody = (cameras, over = {}) => ({
  links: [],
  lastUpdated: '2026-11-20T10:00:00Z',
  totalPageCount: 1,
  totalResultCount: cameras.length,
  currentResultCount: cameras.length,
  results: cameras,
  ...over,
});

/** A camera at a small offset from Columbus with one image. */
function camera(n, over = {}) {
  return sample({
    id: String(n).padStart(14, '0'),
    latitude: 39.9612 + n * 0.01,
    longitude: -82.9988,
    location: `Camera ${n}, ${1000 + n}`,
    description: `Camera ${n}, ${1000 + n}`,
    cameraViews: [
      {
        direction: 'View',
        smallUrl: `${OHGO_IMAGE_ORIGIN}columbus/cam-${n}.jpg`,
        largeUrl: `${OHGO_IMAGE_ORIGIN}columbus/cam-${n}.jpg`,
        mainRoute: `Camera ${n}`,
      },
    ],
    ...over,
  });
}

/** A fetch mock answering the list URL with `body` (an object or a Response factory). */
function mockList(t, answer) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    if (typeof answer === 'function') return answer(url, init);
    return Response.json(answer);
  });
  return calls;
}

test('an OHGO camera maps to a source on the pinned image host', () => {
  const record = sample();
  const source = ohgoViewToSource(record, record.cameraViews[0], 0);
  assert.equal(source.id, 'ohgo-1');
  assert.equal(source.name, 'SR-2 at S Lightner Rd');
  assert.equal(
    source.url,
    'https://itscameras.dot.state.oh.us/images/toledo/SR2-EB-WestSign.jpg',
  );
  assert.equal(source.snapshotUrl, source.url);
  assert.equal(source.lat, 41.50557);
  assert.equal(source.lon, -82.84921);
  assert.equal(source.headingConfidence, 'low');
  assert.equal(source.headingDeg, fallbackHeadingFromId('ohgo-1'));
  assert.equal(source.pitchDeg, -18);
  assert.equal(source.fovDeg, 44);
  assert.equal(source.rangeM, 145);
  assert.equal(source.mountHeightM, 8);
  assert.equal(source.groundElevationM, 250);
  assert.equal(source.provider, 'OHGO (Ohio DOT)');
  assert.equal(source.sourceKind, 'ohgo-open-data');
  assert.equal(source.city, 'Ohio');
  assert.equal(source.cityId, 'ohio');
  assert.equal(source.feedType, 'image');
  assert.equal(
    source.license,
    'OHGO Public API, Ohio Department of Transportation',
  );
  assert.equal(source.frameRefreshMs, undefined);
});

test('the documented PascalCase names map the same way', () => {
  const camel = sample();
  const record = pascal(camel);
  assert.ok(record.CameraViews[0].LargeUrl);
  assert.deepEqual(
    ohgoViewToSource(record, record.CameraViews[0], 0),
    ohgoViewToSource(camel, camel.cameraViews[0], 0),
  );
});

test('each view of a site is its own record with a stable id', () => {
  const views = ['North', 'PTZ', 'NB'].map((direction, i) => ({
    direction,
    smallUrl: `${OHGO_IMAGE_ORIGIN}toledo/site17-${i}.jpg`,
    largeUrl: `${OHGO_IMAGE_ORIGIN}toledo/site17-${i}.jpg`,
    mainRoute: 'I-75',
  }));
  const site = sample({ id: '00000000000017', cameraViews: views });
  const sources = views.map((view, i) => ohgoViewToSource(site, view, i));
  assert.deepEqual(
    sources.map((s) => s.id),
    ['ohgo-17', 'ohgo-17-v2', 'ohgo-17-v3'],
  );
  assert.equal(sources[0].headingDeg, 0);
  assert.equal(sources[0].headingConfidence, 'high');
  assert.equal(sources[0].fovDeg, 56);
  assert.equal(sources[0].pitchDeg, -24);
  assert.equal(sources[0].rangeM, 210);
  assert.equal(sources[0].mountHeightM, 10);
  assert.equal(sources[1].headingDeg, fallbackHeadingFromId('ohgo-17-v2'));
  assert.equal(sources[1].headingConfidence, 'low');
  assert.equal(sources[2].headingDeg, 0);
  assert.equal(sources[2].headingConfidence, 'high');
  assert.match(sources[0].name, / \(North\)$/);
  assert.match(sources[1].name, / \(view 2\)$/);
  assert.match(sources[2].name, / \(NB\)$/);

  // A long direction that still reads as a facing is cut in the name.
  const long = ohgoViewToSource(
    site,
    { ...views[2], direction: `${'x'.repeat(3000)} NB` },
    3,
  );
  assert.equal(long.id, 'ohgo-17-v4');
  assert.ok(long.name.length <= 160 + 27, `name length ${long.name.length}`);
  assert.match(long.name, / \(x{24}\)$/);
});

test('ids keep at least one digit and other spellings are lower-cased', () => {
  const ids = [
    ['00000000000001', 'ohgo-1'],
    ['000', 'ohgo-0'],
    [' 42 ', 'ohgo-42'],
    ['Cam_A-1', 'ohgo-cam_a-1'],
  ];
  for (const [raw, expected] of ids) {
    const record = sample({ id: raw });
    assert.equal(
      ohgoViewToSource(record, record.cameraViews[0], 0)?.id,
      expected,
      raw,
    );
  }
});

test('rows off the pinned directory or with unusable data are dropped', () => {
  const urls = [
    'https://evil.test/images/toledo/a.jpg',
    'http://itscameras.dot.state.oh.us/images/toledo/a.jpg',
    'https://user:pass@itscameras.dot.state.oh.us/images/toledo/a.jpg',
    'https://itscameras.dot.state.oh.us:8443/images/toledo/a.jpg',
    'https://itscameras.dot.state.oh.us/other/x.jpg',
    'https://itscameras.dot.state.oh.us/images/../x.jpg',
    'https://itscameras.dot.state.oh.us/images/a%2Fb.jpg',
    'https://itscameras.dot.state.oh.us/images/toledo/a.jpg?x=1',
    'https://itscameras.dot.state.oh.us/images/toledo/a.jpg#x',
    'https://itscameras.dot.state.oh.us/images/toledo/a.php',
    'https://itscameras.dot.state.oh.us/images/x.jpg',
    '',
  ];
  for (const url of urls) {
    const view = { direction: 'View', largeUrl: url, smallUrl: url };
    const record = sample({ cameraViews: [view] });
    assert.equal(ohgoViewToSource(record, view, 0), null, url);
  }
  for (const id of ['', 'a b', '<script>', 'a'.repeat(41)]) {
    const record = sample({ id });
    assert.equal(ohgoViewToSource(record, record.cameraViews[0], 0), null, id);
  }
  for (const [latitude, longitude] of [
    [null, -82.8],
    ['41.5', -82.8],
    [0, 0],
    [34.05, -118.24],
  ]) {
    const record = sample({ latitude, longitude });
    assert.equal(
      ohgoViewToSource(record, record.cameraViews[0], 0),
      null,
      `${latitude}/${longitude}`,
    );
  }
});

test('a camera whose views are not an array yields no record', async (t) => {
  withEnv(t, { CCTV_OHIO_MAX_SOURCES: undefined });
  capture(t);
  mockList(t, listBody([sample({ cameraViews: { a: 1 } }), camera(2)]));
  const rows = await loadOhgoSources({}, KEY);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['ohgo-2'],
  );
});

test('without OHGO_API_KEY the pack makes no request and says so once', async (t) => {
  withEnv(t, {});
  _resetOhgoKeyNoticeForTest();
  const { logs, warns } = capture(t);
  const calls = mockList(t, listBody([sample()]));
  // A missing key takes no budget slot: the gate comes before the budget.
  const acquired = [];
  const budgets = {
    acquire: async (...args) => {
      acquired.push(args);
      return { ok: true };
    },
  };
  assert.deepEqual(await loadOhgoSources({ budgets }, {}), []);
  assert.deepEqual(
    await loadOhgoSources({ budgets }, { OHGO_API_KEY: '  ' }),
    [],
  );
  assert.equal(calls.length, 0);
  assert.equal(acquired.length, 0);
  assert.equal(warns.length, 0);
  assert.deepEqual(logs, ['[CCTV] Ohio cameras off: OHGO_API_KEY not set']);
});

test('the list is requested once, with the key in the Authorization header and redirects refused', async (t) => {
  withEnv(t, { CCTV_OHIO_MAX_SOURCES: undefined });
  const { logs, warns } = capture(t);
  const calls = mockList(t, listBody([sample()]));
  const records = await loadOhgoSources({}, KEY);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [calls[0].url, calls[0].init.redirect],
    [OHGO_CAMERAS_URL, 'manual'],
  );
  assert.equal(calls[0].init.headers.Authorization, 'APIKEY test-key');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.ok(calls[0].init.signal);
  assert.doesNotMatch(calls[0].url, /test-key/);
  assert.doesNotMatch(JSON.stringify(records), /test-key/);
  assert.doesNotMatch([...logs, ...warns].join('\n'), /test-key/);
  assert.deepEqual(
    records.map((r) => r.id),
    ['ohgo-1'],
  );
  assert.deepEqual(logs, [
    '[CCTV] Loaded OHGO camera sources: 1 views at 1 sites (using nearest 1)',
  ]);
});

test('a rejected key is named by variable, other failures are not', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  mockList(t, () => Response.json({ message: 'invalid' }, { status: 401 }));
  const rejected = await loadOhgoSources({}, KEY);
  assert.deepEqual(rejected, []);
  assert.equal(rejected.loadError, 'http-401');
  t.mock.restoreAll();
  const second = capture(t);
  mockList(t, () => Response.json({}, { status: 429 }));
  const limited = await loadOhgoSources({}, KEY);
  assert.equal(limited.loadError, 'http-429');
  assert.deepEqual(warns, [
    '[CCTV] OHGO camera download failed: 401 (check OHGO_API_KEY)',
  ]);
  assert.deepEqual(second.warns, ['[CCTV] OHGO camera download failed: 429']);
  assert.doesNotMatch(
    [...logs, ...warns, ...second.logs, ...second.warns].join('\n'),
    /test-key/,
  );
});

test('redirects, oversized, malformed and failed answers fail soft with a reason', async (t) => {
  withEnv(t, {});
  const { warns } = capture(t);
  let cancelled = false;
  const redirect = () =>
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 302, headers: { location: 'https://evil.test/' } },
    );
  const cases = [
    [redirect, 'redirect'],
    [
      () =>
        new Response('x'.repeat(OHGO_MAX_CATALOG_BYTES + 1), {
          headers: { 'content-type': 'application/json' },
        }),
      'too-large',
    ],
    [() => new Response('<html>'), 'bad-payload'],
    [() => Response.json({ results: {} }), 'bad-payload'],
    [
      () => {
        throw new TypeError('fetch failed');
      },
      'network',
    ],
    [
      () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
      'timeout',
    ],
  ];
  for (const [answer, reason] of cases) {
    t.mock.method(globalThis, 'fetch', async () => answer());
    const result = await loadOhgoSources({}, KEY);
    assert.deepEqual(result, [], reason);
    assert.equal(result.loadError, reason);
  }
  assert.equal(cancelled, true);
  assert.ok(
    warns.includes(
      '[CCTV] OHGO catalog redirected; redirects are not followed',
    ),
  );
  assert.ok(warns.includes('[CCTV] OHGO camera download error: network'));
  assert.ok(warns.includes('[CCTV] OHGO camera download error: too-large'));
  // Both bad payloads (not JSON, JSON of the wrong shape) say so.
  assert.equal(
    warns.filter(
      (line) => line === '[CCTV] OHGO camera download error: bad-payload',
    ).length,
    2,
  );
  assert.doesNotMatch(warns.join('\n'), /fetch failed/);
});

test('a partial page is used and said once', async (t) => {
  withEnv(t, { CCTV_OHIO_MAX_SOURCES: undefined });
  const { logs } = capture(t);
  mockList(t, pascal(listBody([camera(1), camera(2)], { totalPageCount: 3 })));
  const rows = await loadOhgoSources({}, KEY);
  assert.equal(rows.length, 2);
  assert.equal(
    logs.filter(
      (line) =>
        line === '[CCTV] OHGO answered with a partial page; using what arrived',
    ).length,
    1,
  );
});

test('duplicate ids keep the first view', async (t) => {
  withEnv(t, { CCTV_OHIO_MAX_SOURCES: undefined });
  capture(t);
  const first = camera(5);
  const again = camera(5, { latitude: 40.5 });
  mockList(t, listBody([first, again]));
  const rows = await loadOhgoSources({}, KEY);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lat, first.latitude);
});

test('a spent budget makes no request', async (t) => {
  withEnv(t, {});
  for (const refusal of [
    { ok: false, reason: 'budget', retryAfterMs: 4000 },
    { ok: false, reason: 'lock', retryAfterMs: 1000 },
  ]) {
    const { logs } = capture(t);
    const calls = mockList(t, listBody([sample()]));
    const acquired = [];
    const budgets = {
      acquire: async (...args) => {
        acquired.push(args);
        return refusal;
      },
    };
    const result = await loadOhgoSources({ budgets }, KEY);
    assert.equal(calls.length, 0);
    assert.deepEqual(result, []);
    assert.equal(result.loadError, 'rate-limited');
    assert.equal(result.retryAfterMs, refusal.retryAfterMs);
    assert.deepEqual(acquired, [['ohgo', { maxWaitMs: 2000 }]]);
    assert.deepEqual(logs, [
      '[CCTV] OHGO camera list deferred: request budget in use',
    ]);
    t.mock.restoreAll();
  }
});

test('a budget that throws counts as a refusal', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const calls = mockList(t, listBody([sample()]));
  const budgets = {
    acquire: async () => {
      throw new Error('boom');
    },
  };
  const result = await loadOhgoSources({ budgets }, KEY);
  assert.equal(calls.length, 0);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'rate-limited');
  assert.deepEqual(logs, [
    '[CCTV] OHGO camera list deferred: request budget in use',
  ]);
  assert.deepEqual(warns, []);
});

test('an admitted budget lets the request through', async (t) => {
  withEnv(t, { CCTV_OHIO_MAX_SOURCES: undefined });
  capture(t);
  const calls = mockList(t, listBody([sample()]));
  const budgets = { acquire: async () => ({ ok: true, waitedMs: 0 }) };
  const rows = await loadOhgoSources({ budgets }, KEY);
  assert.equal(calls.length, 1);
  assert.equal(rows.length, 1);
});

test('the cap defaults to 1500, clamps to 8..3000 and keeps the nearest cameras', async (t) => {
  withEnv(t, {});
  capture(t);
  const cameras = Array.from({ length: 12 }, (_, i) => camera(i + 1));
  mockList(t, listBody(cameras));
  const capped = await loadOhgoSources(
    {},
    { ...KEY, CCTV_OHIO_MAX_SOURCES: '8' },
  );
  assert.equal(capped.length, 8);
  assert.equal(capped.available, 12);
  assert.deepEqual(
    capped.map((row) => row.id),
    Array.from({ length: 8 }, (_, i) => `ohgo-${i + 1}`),
  );
  assert.equal(
    (await loadOhgoSources({}, { ...KEY, CCTV_OHIO_MAX_SOURCES: 'abc' }))
      .length,
    12,
  );
  assert.equal(
    (await loadOhgoSources({}, { ...KEY, CCTV_OHIO_MAX_SOURCES: '2' })).length,
    8,
  );
});

test('a redirect on the Ohio frame host stays inside /images/', async () => {
  const frame = `${OHGO_IMAGE_ORIGIN}toledo/a.jpg`;
  const redirectTo = (location) => async (url) =>
    url === frame
      ? new Response(null, { status: 302, headers: { location } })
      : new Response('frame', { headers: { 'content-type': 'image/jpeg' } });
  for (const location of ['/other/x.jpg', '/'])
    assert.equal(
      await fetchWithinHost(frame, {}, redirectTo(location)),
      null,
      location,
    );
  const followed = await fetchWithinHost(
    frame,
    {},
    redirectTo('/images/toledo/b.jpg'),
  );
  assert.equal(await followed.text(), 'frame');
});

test('the catalog adds Ohio only with a key and CCTV_OHIO_ENABLED=0 skips the request', async (t) => {
  capture(t);
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-ohio-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    ...KEY,
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_CALTRANS_DISTRICTS: undefined,
    CCTV_TFL_ENABLED: undefined,
    CCTV_QUEBEC_ENABLED: '0',
    CCTV_WORLD_CAMERAS_ENABLED: '0',
    CCTV_OHIO_ENABLED: undefined,
    CCTV_OHIO_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    if (String(url) !== OHGO_CAMERAS_URL)
      return new Response('unavailable', { status: 503 });
    return Response.json(listBody([sample()]));
  });

  const catalog = createCctvCatalog({ sourceRoot });
  t.after(() => catalog.dispose());
  const sources = await catalog();
  assert.deepEqual(
    sources.map((source) => source.id),
    ['ohgo-1'],
  );
  assert.equal(sources[0].pack, 'ohio');
  assert.deepEqual(
    requested.filter(([url]) => url === OHGO_CAMERAS_URL),
    [[OHGO_CAMERAS_URL, 'manual']],
  );
  const ohio = catalog.packStatus().find((row) => row.pack === 'ohio');
  assert.equal(ohio.state, 'ok');
  assert.equal(ohio.count, 1);
  assert.equal(ohio.keySet, true);

  process.env.CCTV_OHIO_ENABLED = '0';
  requested.length = 0;
  const off = createCctvCatalog({ sourceRoot });
  t.after(() => off.dispose());
  assert.deepEqual(await off(), []);
  assert.ok(requested.length > 0, 'the other live packs still load');
  assert.equal(
    requested.some(([url]) => url === OHGO_CAMERAS_URL),
    false,
    'a disabled pack makes no request',
  );

  delete process.env.CCTV_OHIO_ENABLED;
  delete process.env.OHGO_API_KEY;
  requested.length = 0;
  const keyless = createCctvCatalog({ sourceRoot });
  t.after(() => keyless.dispose());
  assert.deepEqual(await keyless(), []);
  assert.equal(
    requested.some(([url]) => url === OHGO_CAMERAS_URL),
    false,
    'without the key no request is made',
  );
  assert.equal(
    keyless.packStatus().find((row) => row.pack === 'ohio').state,
    'key-missing',
  );
});
