import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OTTAWA_CAMERAS_URL,
  TFL_JAMCAM_URL,
} from '../../server/providers/cctv/constants.js';
import {
  _resetOttawaCertificateWarningForTest,
  loadOttawaSourcesFromOpenData,
} from '../../server/providers/cctv/ottawa.js';
import {
  _resetOntarioKeyWarningForTest,
  loadOntarioSourcesFromOpenData,
  loadTflSourcesFromOpenData,
} from '../../server/providers/cctv/sources.js';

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
  const all = {
    ...NO_KEYS,
    CCTV_TFL_MAX_SOURCES: undefined,
    CCTV_TFL_KEYED_MAX_SOURCES: undefined,
    CCTV_ONTARIO_MAX_SOURCES: undefined,
    CCTV_OTTAWA_MAX_SOURCES: undefined,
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

/** Capture console.log and console.warn separately. */
function capture(t) {
  const logs = [];
  const warns = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  return { logs, warns };
}

/** A budgets double that answers `grant` and records its calls. */
function budgetsAnswering(grant) {
  const calls = [];
  return {
    calls,
    acquire: async (...args) => {
      calls.push(args);
      return grant;
    },
  };
}

const ONTARIO_KEY = { ONTARIO_511_API_KEY: 'test-key' };
const ONTARIO_ROW = {
  Id: '42',
  Latitude: 43.6532,
  Longitude: -79.3832,
  Location: 'Hwy 401 near Yonge St',
  Direction: 'Eastbound',
  Views: [
    {
      Status: 'Enabled',
      Url: 'https://511on.ca/map/Cctv/4201',
      Description: 'Eastbound',
    },
  ],
};

/** A JamCam place in the TfL API shape. */
const jamCam = (n) => ({
  id: `JamCams_00001.${String(n).padStart(5, '0')}`,
  commonName: `Camera ${n}`,
  lat: 51.5072 + n * 0.001,
  lon: -0.1276,
  additionalProperties: [
    { key: 'available', value: 'true' },
    {
      key: 'imageUrl',
      value: `https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.${String(n).padStart(5, '0')}.jpg`,
    },
  ],
});
const jamCams = (count) =>
  Array.from({ length: count }, (_, i) => jamCam(i + 1));

/** One documented Ottawa camera row. */
const ottawaRow = (number) => ({
  camera_number: number,
  name: `Camera ${number}`,
  cameraOwner: 'CITY',
  latitude: 45.4215,
  longitude: -75.6972,
});

test('Ontario takes one slot from the ontario-511 budget before its request', async (t) => {
  withEnv(t, {});
  capture(t);
  const budgets = budgetsAnswering({ ok: true, waitedMs: 0 });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([ONTARIO_ROW]),
  );
  const rows = await loadOntarioSourcesFromOpenData({ budgets }, ONTARIO_KEY);
  assert.deepEqual(budgets.calls, [['ontario-511', { maxWaitMs: 2000 }]]);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(rows.length, 1);
});

test('Ontario with a spent budget makes no request', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const budgets = budgetsAnswering({
    ok: false,
    reason: 'budget',
    retryAfterMs: 30000,
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([ONTARIO_ROW]),
  );
  const result = await loadOntarioSourcesFromOpenData({ budgets }, ONTARIO_KEY);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'rate-limited');
  assert.equal(result.retryAfterMs, 30000);
  assert.deepEqual(
    [...logs, ...warns],
    [
      '[CCTV] Ontario 511 camera list deferred: request budget in use (9 per 60 s)',
    ],
  );
});

test('Ontario with a budget that throws makes no request', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const budgets = {
    acquire: async () => {
      throw new Error('boom');
    },
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([ONTARIO_ROW]),
  );
  const result = await loadOntarioSourcesFromOpenData({ budgets }, ONTARIO_KEY);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'rate-limited');
  assert.deepEqual(
    [...logs, ...warns],
    [
      '[CCTV] Ontario 511 camera list deferred: request budget in use (9 per 60 s)',
    ],
  );
});

test('Ontario failures carry a reason', async (t) => {
  withEnv(t, {});
  capture(t);
  const cases = [
    [
      () => Response.json({ Message: 'Invalid Key' }, { status: 401 }),
      'http-401',
    ],
    [() => Response.json({}, { status: 503 }), 'http-503'],
    [() => Response.json({}), 'bad-payload'],
    [() => new Response('<html>'), 'bad-payload'],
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
    const result = await loadOntarioSourcesFromOpenData({}, ONTARIO_KEY);
    assert.deepEqual(result, [], reason);
    assert.equal(result.loadError, reason);
  }
});

test('without a budget object Ontario behaves as before', async (t) => {
  withEnv(t, {});
  capture(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([ONTARIO_ROW]),
  );
  const rows = await loadOntarioSourcesFromOpenData({}, ONTARIO_KEY);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'on-42');
  assert.equal(rows.loadError, undefined);
});

test('TFL_APP_KEY is sent as app_key and never returned or logged', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    return Response.json(jamCams(3));
  });
  const keyed = await loadTflSourcesFromOpenData(
    {},
    { TFL_APP_KEY: 'test-key' },
  );
  await loadTflSourcesFromOpenData({}, {});
  assert.deepEqual(requested, [
    'https://api.tfl.gov.uk/Place/Type/JamCam?app_key=test-key',
    TFL_JAMCAM_URL,
  ]);
  assert.equal(keyed.length, 3);
  assert.doesNotMatch(JSON.stringify(keyed), /test-key/);
  assert.doesNotMatch([...logs, ...warns].join('\n'), /test-key/);
});

test('TfL reads its key from the environment it is given', async (t) => {
  withEnv(t, { TFL_APP_KEY: 'process-key' });
  capture(t);
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    return Response.json(jamCams(1));
  });
  await loadTflSourcesFromOpenData({}, {});
  await loadTflSourcesFromOpenData();
  assert.deepEqual(requested, [
    TFL_JAMCAM_URL,
    'https://api.tfl.gov.uk/Place/Type/JamCam?app_key=process-key',
  ]);
});

test('TfL uses the keyed budget with a key and the anonymous one without', async (t) => {
  withEnv(t, {});
  capture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json(jamCams(1)));
  const budgets = budgetsAnswering({ ok: true, waitedMs: 0 });
  await loadTflSourcesFromOpenData({ budgets }, { TFL_APP_KEY: 'test-key' });
  await loadTflSourcesFromOpenData({ budgets }, {});
  assert.deepEqual(budgets.calls, [
    ['tfl', { maxWaitMs: 2000 }],
    ['tfl-anonymous', { maxWaitMs: 2000 }],
  ]);
});

test('TfL with a spent budget makes no request', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(jamCams(1)),
  );
  const budgets = budgetsAnswering({
    ok: false,
    reason: 'lock',
    retryAfterMs: 1000,
  });
  const result = await loadTflSourcesFromOpenData({ budgets }, {});
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'rate-limited');
  assert.equal(result.retryAfterMs, 1000);
  assert.deepEqual(logs, [
    '[CCTV] TfL JamCam list deferred: request budget in use',
  ]);
});

test('TfL with a budget that throws makes no request', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const budgets = {
    acquire: async () => {
      throw new Error('boom');
    },
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(jamCams(1)),
  );
  const result = await loadTflSourcesFromOpenData(
    { budgets },
    { TFL_APP_KEY: 'test-key' },
  );
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'rate-limited');
  assert.deepEqual(logs, [
    '[CCTV] TfL JamCam list deferred: request budget in use',
  ]);
  assert.equal(warns.length, 0);
});

test('TfL failures carry a reason', async (t) => {
  withEnv(t, {});
  const { warns } = capture(t);
  const cases = [
    [() => Response.json({}, { status: 503 }), 'http-503'],
    [() => Response.json({ places: [] }), 'bad-payload'],
    [
      () => {
        throw new TypeError('fetch failed');
      },
      'network',
    ],
    [
      () => {
        throw new DOMException('aborted', 'AbortError');
      },
      'timeout',
    ],
  ];
  for (const [answer, reason] of cases) {
    t.mock.method(globalThis, 'fetch', async () => answer());
    const result = await loadTflSourcesFromOpenData({}, {});
    assert.deepEqual(result, [], reason);
    assert.equal(result.loadError, reason);
  }
  // The existing failure lines keep their text.
  assert.ok(warns.includes('[CCTV] TfL JamCam download failed: 503'));
  assert.ok(warns.includes('[CCTV] TfL JamCam download error: fetch failed'));
});

test('without a key London is unchanged', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json(jamCams(300)));
  const rows = await loadTflSourcesFromOpenData({}, {});
  assert.equal(rows.length, 250);
  assert.equal(rows.reservedCount, undefined);
  assert.equal(rows.via, undefined);
  assert.equal(rows.available, 300);
  assert.deepEqual(logs, [
    '[CCTV] Loaded TfL JamCam sources: 300 available (using nearest 250)',
  ]);
});

test('with a key London offers every camera and reserves the extra ones', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  let answer = jamCams(300);
  t.mock.method(globalThis, 'fetch', async () => Response.json(answer));
  const keyless = await loadTflSourcesFromOpenData({}, {});
  const key = { TFL_APP_KEY: 'test-key' };
  const keyed = await loadTflSourcesFromOpenData({}, key);
  assert.equal(keyed.length, 300);
  assert.equal(keyed.reservedCount, 50);
  assert.equal(keyed.via, 'keyed');
  assert.equal(keyed.available, 300);
  assert.deepEqual(
    keyed.slice(0, 250).map((row) => row.id),
    keyless.map((row) => row.id),
  );
  assert.deepEqual(Object.keys(keyed).length, 300);
  assert.ok(
    logs.includes(
      '[CCTV] Loaded TfL JamCam sources: 300 available (using nearest 300)',
    ),
  );

  const narrow = await loadTflSourcesFromOpenData(
    {},
    { ...key, CCTV_TFL_KEYED_MAX_SOURCES: '260' },
  );
  assert.equal(narrow.length, 260);
  assert.equal(narrow.reservedCount, 10);

  const small = await loadTflSourcesFromOpenData(
    {},
    { ...key, CCTV_TFL_MAX_SOURCES: '8' },
  );
  assert.equal(small.length, 300);
  assert.equal(small.reservedCount, 292);

  answer = jamCams(100);
  const few = await loadTflSourcesFromOpenData({}, key);
  assert.equal(few.length, 100);
  assert.equal(few.reservedCount, 0);
});

test('Ottawa failures carry a reason', async (t) => {
  withEnv(t, {});
  capture(t);
  const cert = { OTTAWA_CAMERA_CERTIFICATE: 'CERT123' };
  const cases = [
    [() => Response.json({}, { status: 503 }), 'http-503'],
    [() => Response.json({ cameras: null }), 'bad-payload'],
    [
      () => {
        throw new TypeError('fetch failed');
      },
      'network',
    ],
  ];
  for (const [answer, reason] of cases) {
    t.mock.method(globalThis, 'fetch', async () => answer());
    const result = await loadOttawaSourcesFromOpenData({}, cert);
    assert.deepEqual(result, [], reason);
    assert.equal(result.loadError, reason);
  }
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    return Response.json({ cameras: [ottawaRow(1)] });
  });
  const ok = await loadOttawaSourcesFromOpenData({}, cert);
  assert.deepEqual(requested, [OTTAWA_CAMERAS_URL]);
  assert.equal(ok.length, 1);

  _resetOttawaCertificateWarningForTest();
  const missing = await loadOttawaSourcesFromOpenData({}, {});
  assert.deepEqual(missing, []);
  assert.equal(missing.loadError, undefined);
});

test('a missing Ontario key is a plain empty result', async (t) => {
  withEnv(t, {});
  capture(t);
  _resetOntarioKeyWarningForTest();
  const result = await loadOntarioSourcesFromOpenData({}, {});
  assert.deepEqual(result, []);
  assert.equal(result.loadError, undefined);
});

test('the key-not-set notes are information lines with one wording', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  _resetOntarioKeyWarningForTest();
  _resetOttawaCertificateWarningForTest();
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('no request expected');
  });
  // A missing key takes no budget slot: the gate comes before the budget.
  const budgets = budgetsAnswering({ ok: true });
  await loadOntarioSourcesFromOpenData({ budgets }, {});
  await loadOntarioSourcesFromOpenData({ budgets }, {});
  await loadOttawaSourcesFromOpenData({ budgets }, {});
  await loadOttawaSourcesFromOpenData({ budgets }, {});
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(budgets.calls.length, 0);
  assert.deepEqual(logs, [
    '[CCTV] Ontario 511 cameras off: ONTARIO_511_API_KEY not set',
    '[CCTV] Ottawa cameras off: OTTAWA_CAMERA_CERTIFICATE not set',
  ]);
  assert.equal(warns.length, 0);
});
