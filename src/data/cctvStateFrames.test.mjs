// Frames of the state camera packs: an Oregon pack camera keeps the
// five-minute floor that the same camera has in the World pack, a 511
// camera's still is fetched from its pinned picture address through the
// frame broker, a redirect cannot leave a pinned 511 picture directory, and
// a camera whose upstream fails still gets a picture (the offline card).
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cctvProxy } from '../../server/providers/cctv.js';
import { fetchWithinHost } from '../../server/providers/cctv/media.js';
import { parseState511Cameras } from '../../server/providers/cctv/state511.js';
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

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
/** The PNG signature and an IHDR chunk header: enough for the type check. */
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00,
]);
const START = 1_800_000_000_000;

const NC = STATE_511_SITES.find((s) => s.pack === 'north-carolina');
const GA = STATE_511_SITES.find((s) => s.pack === 'georgia');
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
/** The T2 record of NC_ROW, as the 511 loader builds it. */
const NC_RECORD = parseState511Cameras(NC, [NC_ROW]).cameras[0];
const GA_RECORD = parseState511Cameras(GA, [
  {
    Id: 77,
    Roadway: 'I-75',
    Latitude: 33.749,
    Longitude: -84.388,
    Location: 'I-75 at Downtown Connector',
    Views: [
      {
        Id: 77,
        Url: `${GA.imageOrigin}77`,
        Status: 'Enabled',
        Description: '',
      },
    ],
  },
]).cameras[0];
const TRIPCHECK_URL =
  'https://www.tripcheck.com/roadcams/cams/3rd%20St%20at%20Harwood_pid3527.JPG';
const OREGON_RECORD = {
  id: 'world-or-764',
  name: '3rd St at Harwood MP18.35',
  city: 'Oregon',
  cityId: 'oregon',
  provider: 'TripCheck (ODOT)',
  lat: 44.3029,
  lon: -120.8549,
  headingConfidence: 'low',
  feedType: 'image',
  sourceKind: 'tripcheck-odot',
  url: TRIPCHECK_URL,
  snapshotUrl: TRIPCHECK_URL,
  frameRefreshMs: 300000,
  license: 'ODOT TripCheck API, CCTV inventory',
  credit: 'Oregon Department of Transportation',
};

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** No key, no local camera file; the live packs (the test's fakes) load. */
function baseEnv(t) {
  withEnv(t, {
    ...Object.fromEntries(KEY_NAMES.map((name) => [name, undefined])),
    GOOGLE_MAPS_SERVER_API_KEY: undefined,
    GOOGLE_MAPS_API_KEY: undefined,
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: '1',
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
  });
}

/** A recording response, the way the routes use one. */
function recordingResponse() {
  let finished;
  const done = new Promise((resolve) => {
    finished = resolve;
  });
  const res = {
    status: 0,
    statusCode: 0,
    headers: null,
    body: undefined,
    writeHead(status, headers) {
      res.status = status;
      res.statusCode = status;
      res.headers = headers;
    },
    setHeader(name, value) {
      res.headers = { ...(res.headers || {}), [name]: value };
    },
    end(body) {
      res.body = body;
      finished();
    },
  };
  return { res, done };
}

/** A fake pack for the `livePacks` seam that serves `rows`. */
const fakePack = (name, rows) => ({
  name,
  title: `Pack ${name}`,
  envToken: name.toUpperCase().replace(/-/g, '_'),
  enabled: () => true,
  load: async () => rows.map((row) => ({ ...row })),
});

/**
 * Mount the real provider on fake packs. `respond(url)` answers an upstream
 * request (null means HTTP 503); every request is recorded. Nothing reaches
 * the network.
 */
function mount(t, livePacks, respond) {
  baseEnv(t);
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const clock = { t: START };
  t.mock.method(Date, 'now', () => clock.t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    requests.push(href);
    return (await respond(href)) ?? new Response('down', { status: 503 });
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-state-frames-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let handler = null;
  let onClose = null;
  cctvProxy({ sourceRoot: root, livePacks }).configureServer({
    httpServer: {
      on(event, fn) {
        if (event === 'close') onClose = fn;
      },
    },
    middlewares: {
      use(_route, fn) {
        handler = fn;
      },
    },
  });
  t.after(() => onClose?.());
  assert.ok(handler);
  const call = async (url, headers) => {
    const { res, done } = recordingResponse();
    const req = { url, method: 'GET' };
    if (headers) req.headers = headers;
    await handler(req, res);
    await done;
    return res;
  };
  const hits = (href) => requests.filter((u) => u === href).length;
  return { call, hits, requests, clock };
}

const image = (body, type) =>
  new Response(body, { headers: { 'content-type': type } });

test('an Oregon pack camera keeps the five-minute floor', async (t) => {
  for (const [name, expected] of [
    ['oregon', 1],
    ['somewhere', 2],
  ]) {
    const app = mount(t, [fakePack(name, [OREGON_RECORD])], (href) =>
      href === TRIPCHECK_URL ? image(JPEG, 'image/jpeg') : null,
    );
    const sources = JSON.parse((await app.call('/sources')).body).sources;
    assert.equal(sources.length, 1);
    assert.equal(sources[0].pack, name);
    for (let i = 0; i < 2; i += 1) {
      app.clock.t += 1000;
      const res = await app.call('/frame/world-or-764');
      assert.equal(res.status, 200, `${name} request ${i + 1}`);
      assert.equal(res.headers['Content-Type'], 'image/jpeg');
      assert.equal(res.headers['X-CCTV-Frame-State'], 'live');
    }
    assert.equal(app.hits(TRIPCHECK_URL), expected, name);
  }
});

test("a state camera's picture is fetched from its pinned address through the broker", async (t) => {
  assert.equal(NC_RECORD.url, 'https://www.drivenc.gov/map/Cctv/4213');
  assert.equal(GA_RECORD.url, `${GA.imageOrigin}77`);
  const app = mount(
    t,
    [fakePack('north-carolina', [NC_RECORD]), fakePack('georgia', [GA_RECORD])],
    (href) => {
      if (href === NC_RECORD.url) return image(JPEG, 'image/jpeg');
      if (href === GA_RECORD.url) return image(PNG, 'image/png');
      return null;
    },
  );
  await app.call('/sources');
  const nc = await app.call('/frame/drivenc-4213?lastGood=1');
  assert.equal(nc.status, 200);
  assert.equal(nc.headers['Content-Type'], 'image/jpeg');
  assert.equal(nc.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal(nc.headers['X-CCTV-Frame-State'], 'live');
  assert.deepEqual(app.requests, ['https://www.drivenc.gov/map/Cctv/4213']);
  const ga = await app.call(`/frame/${GA_RECORD.id}?lastGood=1`);
  assert.equal(ga.status, 200);
  assert.equal(ga.headers['Content-Type'], 'image/png');
  assert.equal(ga.headers['X-CCTV-Frame-State'], 'live');
  assert.equal(app.hits(GA_RECORD.url), 1);
});

test('a redirect off a pinned state directory is refused', async () => {
  for (const site of STATE_511_SITES) {
    const host = new URL(site.imageOrigin).hostname;
    const redirectTo = (location) => {
      const asked = [];
      const fake = async (url) => {
        asked.push(url);
        if (asked.length === 1)
          return new Response(null, { status: 302, headers: { location } });
        return image(JPEG, 'image/jpeg');
      };
      return { fake, asked };
    };

    const placeholder = redirectTo(`https://${host}/Content/placeholder.png`);
    assert.equal(
      await fetchWithinHost(`${site.imageOrigin}1`, {}, placeholder.fake),
      null,
      site.pack,
    );
    assert.equal(placeholder.asked.length, 1, site.pack);

    const inside = redirectTo(`${site.imageOrigin}2`);
    const followed = await fetchWithinHost(
      `${site.imageOrigin}1`,
      {},
      inside.fake,
    );
    assert.equal(followed?.status, 200, site.pack);
    assert.deepEqual(
      inside.asked,
      [`${site.imageOrigin}1`, `${site.imageOrigin}2`],
      site.pack,
    );

    const elsewhere = redirectTo('https://elsewhere.test/map/Cctv/1');
    assert.equal(
      await fetchWithinHost(`${site.imageOrigin}1`, {}, elsewhere.fake),
      null,
      site.pack,
    );
  }
});

test('an unknown or offline state camera still gets a picture', async (t) => {
  const app = mount(t, [fakePack('north-carolina', [NC_RECORD])], () => null);
  await app.call('/sources');
  const res = await app.call('/frame/drivenc-4213?lastGood=1');
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Type'], 'image/svg+xml');
  assert.equal(res.headers['X-CCTV-Frame-State'], 'offline');
  assert.equal(app.hits(NC_RECORD.url), 1);
  const unknown = await app.call('/frame/drivenc-999999?lastGood=1');
  assert.equal(unknown.status, 200);
  assert.equal(unknown.headers['Content-Type'], 'image/svg+xml');
  assert.equal(unknown.headers['X-CCTV-Frame-State'], 'offline');
});
