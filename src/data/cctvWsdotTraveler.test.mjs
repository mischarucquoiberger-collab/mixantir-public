import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import {
  CCTV_SOURCE_CACHE_MS,
  WSDOT_CAMERAS_URL,
  WSDOT_TRAVELER_CAMERAS_URL,
  WSDOT_TRAVELER_MAX_CATALOG_BYTES,
} from '../../server/providers/cctv/constants.js';
import { fallbackHeadingFromId } from '../../server/providers/cctv/normalize.js';
import { loadWsdotSourcesFromOpenData } from '../../server/providers/cctv/sources.js';
import {
  loadWsdotLayerCameras,
  loadWsdotSources,
  loadWsdotTravelerCameras,
  wsdotCameraSource,
  wsdotLayerFeatureToSource,
  wsdotTravelerCameraToSource,
} from '../../server/providers/cctv/wsdot.js';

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
    CCTV_WSDOT_MAX_SOURCES: undefined,
    CCTV_WSDOT_KEYED_MAX_SOURCES: undefined,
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

const KEY = { WSDOT_API_KEY: 'test-code' };

/** Web Mercator metres for a WGS84 coordinate (inverse of the loader's math). */
function mercator(lat, lon) {
  const R = 6378137;
  return {
    x: (lon * Math.PI * R) / 180,
    y: R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
  };
}

/** A public-layer feature. */
function feature(id, lat, lon, attributes = {}, geometry) {
  return {
    attributes: {
      CameraID: id,
      CameraTitle: `Camera ${id}`,
      CompassDirection: 'B',
      ImageURL: `https://images.wsdot.wa.gov/nw/${id}.jpg`,
      ...attributes,
    },
    geometry: geometry === undefined ? mercator(lat, lon) : geometry,
  };
}

/** A Traveler API row, shaped like the measured sample. */
function apiRow(id, lat, lon, over = {}) {
  const { CameraLocation = {}, ...rest } = over;
  return {
    CameraID: id,
    CameraLocation: {
      Description: null,
      Direction: 'B',
      Latitude: lat,
      Longitude: lon,
      MilePost: 165,
      RoadName: 'I-5',
      ...CameraLocation,
    },
    CameraOwner: null,
    Description: null,
    DisplayLatitude: lat,
    DisplayLongitude: lon,
    ImageHeight: 249,
    ImageURL: `https://images.wsdot.wa.gov/nw/${id}.jpg`,
    ImageWidth: 335,
    IsActive: true,
    OwnerURL: null,
    Region: 'NW',
    SortOrder: 1000,
    Title: `Camera ${id}`,
    ...rest,
  };
}

/** The 9520 sample record of the spec. */
const SAMPLE = {
  CameraID: 9520,
  CameraLocation: {
    Description: null,
    Direction: 'B',
    Latitude: 47.605166,
    Longitude: -122.330316,
    MilePost: 165,
    RoadName: 'I-5',
  },
  CameraOwner: null,
  Description: null,
  DisplayLatitude: 47.605166,
  DisplayLongitude: -122.330316,
  ImageHeight: 249,
  ImageURL: 'https://images.wsdot.wa.gov/nw/005vc16547.jpg',
  ImageWidth: 335,
  IsActive: true,
  OwnerURL: null,
  Region: 'NW',
  SortOrder: 1000,
  Title: 'I-5 at MP 165.4: 5th Ave/Columbia',
};

/** Serialize a payload as raw Windows-1252 bytes, as the public layer ships it. */
function cp1252Response(payload) {
  const text = JSON.stringify(payload);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes[i] = code === 0x2013 ? 0x96 : code;
  }
  return new Response(bytes, {
    headers: { 'Content-Type': 'application/json' },
  });
}

const API_ORIGIN = new URL(WSDOT_TRAVELER_CAMERAS_URL).origin;

/**
 * Answer the public layer and the Traveler API separately. `layer` and `api`
 * are feature/row arrays, a status number, or a function returning a Response.
 */
function mockFeeds(t, { layer, api }) {
  const calls = [];
  const answer = (spec, body) => {
    if (typeof spec === 'function') return spec();
    if (typeof spec === 'number')
      return new Response('Bad Request', { status: spec });
    return body(spec);
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (href === WSDOT_CAMERAS_URL)
      return answer(layer, (features) => cp1252Response({ features }));
    if (new URL(href).origin === API_ORIGIN)
      return answer(api, (rows) => Response.json(rows));
    throw new Error(`unexpected request ${href}`);
  });
  return calls;
}

test('a Traveler API camera maps like the public feed', () => {
  const source = wsdotTravelerCameraToSource(SAMPLE);
  assert.equal(source.id, 'wsdot-9520');
  assert.equal(source.name, 'I-5 at MP 165.4: 5th Ave/Columbia');
  assert.equal(source.lat, 47.605166);
  assert.equal(source.lon, -122.330316);
  assert.equal(source.url, 'https://images.wsdot.wa.gov/nw/005vc16547.jpg');
  assert.equal(source.snapshotUrl, source.url);
  assert.equal(source.provider, 'WSDOT');
  assert.equal(source.city, 'Washington');
  assert.equal(source.cityId, 'washington-state');
  assert.equal(source.sourceKind, 'wsdot-open-data');
  assert.equal(source.feedType, 'image');
  assert.equal(source.headingConfidence, 'low');
  assert.equal(source.fovDeg, 44);
  assert.equal(source.headingDeg, fallbackHeadingFromId('wsdot-9520'));
  assert.equal(source.license, 'WSDOT Traveler Information API camera data');
  assert.equal(source.groundElevationM, undefined);
  assert.equal(source.credit, undefined);

  const south = wsdotTravelerCameraToSource({
    ...SAMPLE,
    CameraLocation: { ...SAMPLE.CameraLocation, Direction: 'S' },
  });
  assert.equal(south.headingDeg, 180);
  assert.equal(south.headingConfidence, 'high');
  assert.equal(south.pitchDeg, -24);
  assert.equal(south.fovDeg, 56);
  assert.equal(south.rangeM, 210);
  assert.equal(south.mountHeightM, 10);
});

test('both feeds give one camera the same record', () => {
  const layerSource = wsdotLayerFeatureToSource(
    feature(9520, SAMPLE.DisplayLatitude, SAMPLE.DisplayLongitude, {
      CompassDirection: 'S',
      ImageURL: SAMPLE.ImageURL,
      CameraTitle: SAMPLE.Title,
    }),
  );
  const apiSource = wsdotTravelerCameraToSource({
    ...SAMPLE,
    CameraLocation: { ...SAMPLE.CameraLocation, Direction: 'S' },
  });
  const strip = ({ license, lat, lon, ...rest }) => rest;
  assert.deepEqual(strip(layerSource), strip(apiSource));
  assert.ok(Math.abs(layerSource.lat - apiSource.lat) < 1e-9);
  assert.ok(Math.abs(layerSource.lon - apiSource.lon) < 1e-9);
  assert.equal(
    layerSource.license,
    'WSDOT Travel Center camera data (public low-volume feed)',
  );
});

test('the shared mapping equals what the keyless loader builds', async (t) => {
  withEnv(t, {});
  capture(t);
  const features = [
    feature(1001, 47.6097, -122.3331, { CompassDirection: 'S' }),
    feature(9059, 47.66, -117.43),
  ];
  mockFeeds(t, { layer: features, api: [] });
  const keyless = await loadWsdotSourcesFromOpenData();
  const mapped = features.map(wsdotLayerFeatureToSource);
  for (const source of mapped)
    assert.deepEqual(
      source,
      keyless.find((row) => row.id === source.id),
    );
  assert.equal(
    wsdotCameraSource({
      cameraId: 1001,
      title: '  ',
      imageUrl: 'https://images.wsdot.wa.gov/nw/1001.jpg',
      lat: 47.6,
      lon: -122.3,
      direction: null,
      license: 'x',
    }).name,
    'WSDOT camera 1001',
  );
});

test('the fallback list is exactly what the public loader returns', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const features = [
    feature(2001, 47.61, -122.33, { CompassDirection: 'N' }),
    feature(2002, 34.05, -118.24),
    feature(2003, 47.62, -122.34, {
      ImageURL: 'https://www.seattle.gov/cams/x.jpg',
    }),
    feature(2004, 47.7, -122.4),
    feature(2005, 47.7, -122.4),
  ];
  mockFeeds(t, { layer: features, api: 503 });
  const keyed = await loadWsdotSources({}, KEY);
  const keyless = await loadWsdotSourcesFromOpenData();
  assert.deepEqual([...keyed], [...keyless]);
  assert.equal(keyed.available, keyless.available);
  assert.equal(keyed.via, 'open-data');
  assert.equal(keyed.warning, 'http-503');
  assert.equal(keyed.refreshMs, CCTV_SOURCE_CACHE_MS);
  assert.equal(keyed.reservedCount, undefined);
  assert.deepEqual(Object.keys(keyed), Object.keys(keyless));
  assert.ok(
    warns.includes('[CCTV] WSDOT Traveler API camera download failed: 503'),
  );
  assert.ok(
    logs.includes(
      '[CCTV] WSDOT Traveler API unavailable; using the public WSDOT feed',
    ),
  );
});

test('partner-hosted, inactive, malformed and out-of-state rows are dropped', () => {
  const bad = [
    apiRow(3001, 47.6, -122.3, { ImageURL: 'https://www.seattle.gov/x.jpg' }),
    apiRow(3002, 47.6, -122.3, { IsActive: false }),
    apiRow('1003', 47.6, -122.3),
    apiRow(0, 47.6, -122.3),
    apiRow(1.5, 47.6, -122.3),
    apiRow(3003, 47.6, -122.3, { DisplayLatitude: null }),
    apiRow(3004, 34.05, -118.24),
  ];
  for (const row of bad)
    assert.equal(wsdotTravelerCameraToSource(row), null, JSON.stringify(row));
  assert.equal(wsdotTravelerCameraToSource(null), null);
  assert.equal(
    wsdotLayerFeatureToSource(feature(3005, 47.6, -122.3, {}, null)),
    null,
  );
  assert.ok(wsdotTravelerCameraToSource(apiRow(3006, 47.6, -122.3)));
});

test('the keyed request carries the access code, refuses redirects, and the code never leaves it', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const calls = mockFeeds(t, {
    layer: [feature(1001, 47.61, -122.33)],
    api: [apiRow(1001, 47.61, -122.33)],
  });
  const rows = await loadWsdotSources({}, KEY);
  assert.equal(calls.length, 2);
  const apiCall = calls.find((call) => call.url !== WSDOT_CAMERAS_URL);
  const url = new URL(apiCall.url);
  assert.equal(url.origin, 'https://wsdot.wa.gov');
  assert.equal(
    url.pathname,
    '/Traffic/api/HighwayCameras/HighwayCamerasREST.svc/GetCamerasAsJson',
  );
  assert.equal(url.searchParams.get('AccessCode'), 'test-code');
  assert.equal(apiCall.init.redirect, 'manual');
  assert.ok(apiCall.init.signal);
  const layerCall = calls.find((call) => call.url === WSDOT_CAMERAS_URL);
  assert.equal(layerCall.init.redirect, 'manual');
  assert.doesNotMatch(JSON.stringify(rows), /test-code/);
  assert.doesNotMatch([...logs, ...warns].join('\n'), /test-code/);
});

test('with a key the list is the union, and cameras only the public layer lists are kept', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  mockFeeds(t, {
    layer: [
      feature(1001, 47.61, -122.33),
      feature(1002, 47.62, -122.33),
      feature(4008, 47.66, -117.43),
    ],
    api: [
      apiRow(1001, 47.61, -122.33),
      apiRow(1002, 47.62, -122.33),
      apiRow(1003, 47.63, -122.33),
    ],
  });
  const rows = await loadWsdotSources({}, KEY);
  assert.deepEqual(
    new Set(rows.map((row) => row.id)),
    new Set(['wsdot-1001', 'wsdot-1002', 'wsdot-1003', 'wsdot-4008']),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(
    byId.get('wsdot-1001').license,
    'WSDOT Traveler Information API camera data',
  );
  assert.equal(
    byId.get('wsdot-4008').license,
    'WSDOT Travel Center camera data (public low-volume feed)',
  );
  assert.equal(rows.via, 'traveler-api');
  assert.equal(rows.refreshMs, undefined);
  assert.equal(rows.reservedCount, 0);
  assert.equal(rows.available, 4);
  assert.deepEqual(Object.keys(rows), ['0', '1', '2', '3']);
  assert.ok(
    logs.includes(
      '[CCTV] Loaded WSDOT camera sources: 4 published (using nearest 4) via the Traveler Information API',
    ),
  );
});

test('with a key the nearest-first order is the keyless order', async (t) => {
  withEnv(t, {});
  capture(t);
  // Three cameras at one coordinate (A, B, C) plus two farther ones.
  const here = [47.6, -122.33];
  const layer = [
    feature(5001, ...here),
    feature(5002, ...here),
    feature(5003, ...here),
    feature(5004, 47.9, -122.33),
    feature(5005, 48.2, -122.33),
  ];
  const api = [
    apiRow(5003, ...here),
    apiRow(5001, ...here),
    apiRow(5002, ...here),
    apiRow(5005, 48.2, -122.33),
    apiRow(5004, 47.9, -122.33),
  ];
  mockFeeds(t, { layer, api });
  const rows = await loadWsdotSources({}, KEY);
  assert.deepEqual(
    rows.slice(0, 3).map((row) => row.id),
    ['wsdot-5001', 'wsdot-5002', 'wsdot-5003'],
  );

  // Twelve cameras with ties; the first 8 keyed rows are the keyless list.
  t.mock.restoreAll();
  capture(t);
  const layer12 = [];
  for (let i = 0; i < 12; i += 1)
    layer12.push(feature(6000 + i, 47.6 + Math.floor(i / 3) * 0.05, -122.33));
  const api12 = layer12
    .map((f) =>
      apiRow(
        f.attributes.CameraID,
        47.6 + Math.floor((f.attributes.CameraID - 6000) / 3) * 0.05,
        -122.33,
      ),
    )
    .reverse();
  mockFeeds(t, { layer: layer12, api: api12 });
  withEnv(t, { CCTV_WSDOT_MAX_SOURCES: '8' });
  const keyed = await loadWsdotSources(
    {},
    { ...KEY, CCTV_WSDOT_MAX_SOURCES: '8' },
  );
  const keyless = await loadWsdotSourcesFromOpenData();
  assert.equal(keyed.length, 12);
  assert.equal(keyless.length, 8);
  assert.deepEqual(
    keyed.slice(0, 8).map((row) => row.id),
    keyless.map((row) => row.id),
  );
});

test('with a key every camera is offered and the extra ones are reserved', async (t) => {
  withEnv(t, {});
  capture(t);
  const make = (count) => ({
    layer: Array.from({ length: count }, (_, i) =>
      feature(7000 + i, 46 + i * 0.005, -120),
    ),
    api: Array.from({ length: count }, (_, i) =>
      apiRow(7000 + i, 46 + i * 0.005, -120),
    ),
  });
  const cases = [
    [300, {}, 300, 50],
    [300, { CCTV_WSDOT_KEYED_MAX_SOURCES: '260' }, 260, 10],
    [100, {}, 100, 0],
    [300, { CCTV_WSDOT_MAX_SOURCES: '8' }, 300, 292],
  ];
  for (const [count, env, length, reserved] of cases) {
    mockFeeds(t, make(count));
    const rows = await loadWsdotSources({}, { ...KEY, ...env });
    assert.equal(rows.length, length, JSON.stringify(env));
    assert.equal(rows.reservedCount, reserved, JSON.stringify(env));
    assert.equal(rows.available, count);
  }
});

test('without a key the public loader runs unchanged', async (t) => {
  withEnv(t, {});
  capture(t);
  const calls = mockFeeds(t, {
    layer: [feature(1001, 47.61, -122.33)],
    api: () => {
      throw new Error('the API must not be asked');
    },
  });
  // A missing key takes no budget slot.
  const acquired = [];
  const budgets = {
    acquire: async (...args) => {
      acquired.push(args);
      return { ok: true };
    },
  };
  const rows = await loadWsdotSources({ budgets }, {});
  assert.equal(acquired.length, 0);
  assert.deepEqual(
    calls.map((call) => call.url),
    [WSDOT_CAMERAS_URL],
  );
  assert.equal(rows.reservedCount, undefined);
  assert.equal(rows.via, undefined);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['wsdot-1001'],
  );
  const blank = await loadWsdotSources({}, { WSDOT_API_KEY: '  ' });
  assert.equal(blank.via, undefined);
});

test('when the Traveler API fails and a keyed list is held, the held list is kept', async (t) => {
  withEnv(t, {});
  capture(t);
  mockFeeds(t, { layer: [feature(1001, 47.61, -122.33)], api: 503 });
  const result = await loadWsdotSources(
    { previous: { via: 'traveler-api', count: 1627, ageMs: 21600001 } },
    KEY,
  );
  assert.equal(result.loadError, 'http-503');
  assert.deepEqual(result, []);

  // A held list that came from the public feed does not hold.
  const fallback = await loadWsdotSources(
    { previous: { via: 'open-data', count: 250, ageMs: 1 } },
    KEY,
  );
  assert.equal(fallback.via, 'open-data');
  assert.equal(fallback.length, 1);
});

test('when only the public layer fails the Traveler cameras are served and refreshed sooner', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  mockFeeds(t, {
    layer: 503,
    api: [apiRow(1001, 47.61, -122.33), apiRow(1002, 47.62, -122.33)],
  });
  const rows = await loadWsdotSources({}, KEY);
  assert.equal(rows.length, 2);
  assert.equal(rows.via, 'traveler-api');
  assert.equal(rows.refreshMs, CCTV_SOURCE_CACHE_MS);
  assert.equal(
    logs.filter((line) => line.includes('public layer unavailable')).length,
    1,
  );
  assert.ok(
    logs.includes(
      '[CCTV] WSDOT public layer unavailable (http-503); cameras only it lists are skipped until the next refresh',
    ),
  );
  assert.equal(warns.length, 0);
});

test('when both feeds fail the API failure is returned', async (t) => {
  withEnv(t, {});
  capture(t);
  mockFeeds(t, { layer: 503, api: 500 });
  const result = await loadWsdotSources({}, KEY);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'http-500');
});

test('an empty public layer counts as unavailable and the list is refreshed sooner', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  mockFeeds(t, { layer: [], api: [apiRow(1001, 47.61, -122.33)] });
  const rows = await loadWsdotSources({}, KEY);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['wsdot-1001'],
  );
  assert.equal(rows.via, 'traveler-api');
  assert.equal(rows.refreshMs, CCTV_SOURCE_CACHE_MS);
  assert.ok(
    logs.includes(
      '[CCTV] WSDOT public layer unavailable (empty); cameras only it lists are skipped until the next refresh',
    ),
  );
  assert.equal(warns.length, 0);
});

test('an empty Traveler API answer is a failure: the held list holds, else the public feed is used', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  mockFeeds(t, {
    layer: [feature(1001, 47.61, -122.33), feature(1002, 47.62, -122.33)],
    api: [],
  });
  const fallback = await loadWsdotSources({}, KEY);
  assert.equal(fallback.via, 'open-data');
  assert.equal(fallback.warning, 'empty');
  assert.equal(fallback.refreshMs, CCTV_SOURCE_CACHE_MS);
  assert.equal(fallback.reservedCount, undefined);
  assert.equal(fallback.length, 2);
  assert.ok(
    logs.includes(
      '[CCTV] WSDOT Traveler API unavailable; using the public WSDOT feed',
    ),
  );

  const held = await loadWsdotSources(
    { previous: { via: 'traveler-api', count: 1627, ageMs: 21600001 } },
    KEY,
  );
  assert.deepEqual(held, []);
  assert.equal(held.loadError, 'empty');
});

test('when both feeds are empty the failure says so', async (t) => {
  withEnv(t, {});
  capture(t);
  mockFeeds(t, { layer: [], api: [] });
  const result = await loadWsdotSources({}, KEY);
  assert.deepEqual(result, []);
  assert.equal(result.loadError, 'empty');
});

test('a rejected key falls back and says which variable', async (t) => {
  withEnv(t, {});
  const { warns } = capture(t);
  mockFeeds(t, { layer: [feature(1001, 47.61, -122.33)], api: 400 });
  const rows = await loadWsdotSources({}, KEY);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['wsdot-1001'],
  );
  assert.equal(rows.warning, 'http-400');
  assert.ok(
    warns.includes(
      '[CCTV] WSDOT Traveler API camera download failed: 400 (check WSDOT_API_KEY)',
    ),
  );
  assert.doesNotMatch(warns.join('\n'), /test-code/);
});

test('a spent budget is a failure like any other', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  const calls = mockFeeds(t, {
    layer: [feature(1001, 47.61, -122.33)],
    api: () => {
      throw new Error('the API must not be asked');
    },
  });
  const acquired = [];
  const budgets = {
    acquire: async (...args) => {
      acquired.push(args);
      return { ok: false, reason: 'budget', retryAfterMs: 9000 };
    },
  };
  const direct = await loadWsdotTravelerCameras({ budgets }, KEY);
  assert.equal(direct.loadError, 'rate-limited');
  assert.equal(direct.retryAfterMs, 9000);
  assert.deepEqual(acquired[0], ['wsdot-traveler', { maxWaitMs: 2000 }]);
  assert.ok(
    logs.includes(
      '[CCTV] WSDOT Traveler API camera list deferred: request budget in use',
    ),
  );

  const rows = await loadWsdotSources({ budgets }, KEY);
  assert.deepEqual(
    calls.map((call) => call.url),
    [WSDOT_CAMERAS_URL],
  );
  assert.equal(rows.via, 'open-data');
  assert.equal(rows.warning, 'rate-limited');
  assert.deepEqual(
    rows.map((row) => row.id),
    ['wsdot-1001'],
  );
});

test('a budget that throws counts as a refusal and keeps the public layer', async (t) => {
  withEnv(t, {});
  const { logs } = capture(t);
  const calls = mockFeeds(t, {
    layer: [feature(1001, 47.61, -122.33)],
    api: () => {
      throw new Error('the API must not be asked');
    },
  });
  const budgets = {
    acquire: async () => {
      throw new Error('boom');
    },
  };
  const direct = await loadWsdotTravelerCameras({ budgets }, KEY);
  assert.deepEqual(direct, []);
  assert.equal(direct.loadError, 'rate-limited');

  const rows = await loadWsdotSources({ budgets }, KEY);
  assert.deepEqual(
    calls.map((call) => call.url),
    [WSDOT_CAMERAS_URL],
  );
  assert.equal(rows.via, 'open-data');
  assert.equal(rows.warning, 'rate-limited');
  assert.deepEqual(
    rows.map((row) => row.id),
    ['wsdot-1001'],
  );
  assert.doesNotMatch(logs.join('\n'), /boom/);
});

test('titles keep their non-ASCII characters and an oversized body is refused', async (t) => {
  withEnv(t, {});
  capture(t);
  const title = 'Ed Carlson Memorial – S Lewis County Airport East';
  mockFeeds(t, {
    layer: [feature(1001, 46.5, -122.8, { CameraTitle: title })],
    api: [apiRow(1001, 46.5, -122.8, { Title: title })],
  });
  const layer = await loadWsdotLayerCameras();
  const api = await loadWsdotTravelerCameras({}, KEY);
  assert.equal(layer[0].name, title);
  assert.equal(api[0].name, title);

  t.mock.restoreAll();
  capture(t);
  mockFeeds(t, {
    layer: [],
    api: () => new Response('x'.repeat(WSDOT_TRAVELER_MAX_CATALOG_BYTES + 1)),
  });
  const big = await loadWsdotTravelerCameras({}, KEY);
  assert.deepEqual(big, []);
  assert.equal(big.loadError, 'too-large');
});

test('the readers fail soft with a reason word', async (t) => {
  withEnv(t, {});
  const { logs, warns } = capture(t);
  const cases = [
    [
      () => new Response(null, { status: 301, headers: { location: '/' } }),
      'redirect',
    ],
    [() => new Response('<html>'), 'bad-payload'],
    [() => Response.json({ features: 'no' }), 'bad-payload'],
    [
      () => {
        throw new TypeError('fetch failed');
      },
      'network',
    ],
  ];
  for (const [answer, reason] of cases) {
    mockFeeds(t, { layer: answer, api: answer });
    const layer = await loadWsdotLayerCameras();
    assert.deepEqual(layer, []);
    assert.equal(layer.loadError, reason, `layer ${reason}`);
    const api = await loadWsdotTravelerCameras({}, KEY);
    assert.deepEqual(api, []);
    assert.equal(api.loadError, reason, `api ${reason}`);
  }
  // The layer reader prints nothing; the API reader names no URL or message.
  assert.equal(logs.length, 0);
  assert.equal(
    warns.filter(
      (line) =>
        line === '[CCTV] WSDOT Traveler API camera download error: bad-payload',
    ).length,
    2,
  );
  assert.doesNotMatch(warns.join('\n'), /fetch failed|https?:/);
});

test('duplicate Traveler ids keep the first row', async (t) => {
  withEnv(t, {});
  capture(t);
  mockFeeds(t, {
    layer: [],
    api: [apiRow(1001, 47.61, -122.33), apiRow(1001, 47.7, -122.33)],
  });
  const api = await loadWsdotTravelerCameras({}, KEY);
  assert.equal(api.length, 1);
  assert.equal(api[0].lat, 47.61);
});

test('with a key the catalog serves the union and falls back to the public feed', async (t) => {
  capture(t);
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-wsdot-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    ...KEY,
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_WSDOT_ENABLED: undefined,
    CCTV_QUEBEC_ENABLED: '0',
    CCTV_WORLD_CAMERAS_ENABLED: '0',
  });
  const layer = [
    feature(1001, 47.61, -122.33),
    feature(1002, 47.62, -122.33),
    feature(4008, 47.66, -117.43),
  ];
  const wsdotIds = (sources) =>
    sources
      .filter((source) => source.pack === 'wsdot')
      .map((source) => source.id)
      .sort();

  mockFeeds(t, {
    layer,
    api: [apiRow(1001, 47.61, -122.33), apiRow(1002, 47.62, -122.33)],
  });
  const keyed = createCctvCatalog({ sourceRoot });
  t.after(() => keyed.dispose());
  assert.deepEqual(wsdotIds(await keyed()), [
    'wsdot-1001',
    'wsdot-1002',
    'wsdot-4008',
  ]);
  const row = keyed.packStatus().find((status) => status.pack === 'wsdot');
  assert.equal(row.state, 'ok');
  assert.equal(row.keySet, true);
  assert.equal(row.message, '');

  mockFeeds(t, { layer, api: 503 });
  const fallback = createCctvCatalog({ sourceRoot });
  t.after(() => fallback.dispose());
  assert.deepEqual(wsdotIds(await fallback()), [
    'wsdot-1001',
    'wsdot-1002',
    'wsdot-4008',
  ]);
  const warned = fallback
    .packStatus()
    .find((status) => status.pack === 'wsdot');
  assert.equal(warned.state, 'ok');
  assert.equal(warned.lastError, 'http-503');
  assert.equal(
    warned.message,
    'Working with a fallback; the last keyed request failed (HTTP 503)',
  );
});
