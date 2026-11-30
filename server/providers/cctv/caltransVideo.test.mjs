import assert from 'node:assert/strict';
import test from 'node:test';

import { loadCaltransSourcesFromOpenData } from './sources.js';

const STILL =
  'https://cwwp2.dot.ca.gov/data/d4/cctv/image/tve73us101spenceravenue/tve73us101spenceravenue.jpg';
const STREAM =
  'https://wzmedia.dot.ca.gov/D4/N101_at_Spencer_Av.stream/playlist.m3u8';

/** The real district 4 row of "US-101 : Spencer Avenue" (feed of 2026-11-29). */
const row = (streamingVideoURL) => ({
  cctv: {
    inService: 'true',
    location: {
      district: '4',
      locationName: 'TVE73 -- US-101 : Spencer Avenue',
      nearbyPlace: 'Sausalito',
      longitude: '-122.48975',
      latitude: '37.85081',
      elevation: '623',
      direction: 'North',
    },
    imageData: {
      streamingVideoURL,
      static: { currentImageURL: STILL },
    },
  },
});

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

async function load(t, streamingVideoURL, env = {}) {
  withEnv(t, {
    CCTV_CALTRANS_DISTRICTS: '4',
    CCTV_CALTRANS_VIDEO: undefined,
    ...env,
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: [row(streamingVideoURL)] }),
  );
  const cameras = await loadCaltransSourcesFromOpenData();
  assert.equal(cameras.length, 1);
  return cameras[0];
}

test('a Caltrans camera with an official stream plays as live HLS, the still kept as poster and fallback', async (t) => {
  const camera = await load(t, STREAM);
  assert.equal(camera.id, 'ca-d4-tve73');
  assert.equal(camera.feedType, 'hls');
  assert.equal(camera.url, STREAM);
  assert.equal(camera.snapshotUrl, STILL);
});

test('the only thing a stream changes is feedType and url', async (t) => {
  const still = await load(t, '');
  t.mock.restoreAll();
  const live = await load(t, STREAM);
  assert.deepEqual(
    { ...live, feedType: still.feedType, url: still.url },
    still,
  );
  assert.equal(still.feedType, 'image');
  assert.equal(still.url, STILL);
  assert.equal(still.snapshotUrl, STILL);
  assert.equal(still.name, 'US-101 : Spencer Avenue (Sausalito)');
});

test('the default :443 port the feed writes on two rows is the same official address', async (t) => {
  const camera = await load(
    t,
    'https://wzmedia.dot.ca.gov:443/D4/N242_at_Concord_Av.stream/playlist.m3u8',
  );
  assert.equal(camera.feedType, 'hls');
  assert.equal(
    camera.url,
    'https://wzmedia.dot.ca.gov/D4/N242_at_Concord_Av.stream/playlist.m3u8',
  );
});

const REFUSED = [
  ['empty', ''],
  ['missing', undefined],
  ['not a string', { href: STREAM }],
  ['malformed', 'not a url'],
  ['plain http', STREAM.replace('https:', 'http:')],
  ['foreign host', STREAM.replace('wzmedia.dot.ca.gov', 'evil.example')],
  [
    'look-alike host',
    STREAM.replace('wzmedia.dot.ca.gov', 'wzmedia.dot.ca.gov.evil.example'),
  ],
  ['credentials', STREAM.replace('https://', 'https://user:pw@')],
  ['other port', STREAM.replace('.gov/', '.gov:8443/')],
  ['query', `${STREAM}?token=abc`],
  ['empty query', `${STREAM}?`],
  ['fragment', `${STREAM}#x`],
  [
    'path traversal',
    'https://wzmedia.dot.ca.gov/D4/x/../../D4/N101.stream/playlist.m3u8',
  ],
  [
    'encoded traversal',
    'https://wzmedia.dot.ca.gov/D4/%2e%2e/N101.stream/playlist.m3u8',
  ],
  ['encoded name', 'https://wzmedia.dot.ca.gov/D4/N%31.stream/playlist.m3u8'],
  ['backslash', 'https://wzmedia.dot.ca.gov/D4\\N101.stream/playlist.m3u8'],
  [
    'other district than the feed',
    'https://wzmedia.dot.ca.gov/D7/N101_at_Spencer_Av.stream/playlist.m3u8',
  ],
  [
    'not a playlist',
    'https://wzmedia.dot.ca.gov/D4/N101_at_Spencer_Av.stream/seg_1.ts',
  ],
  [
    'chunklist instead of playlist',
    'https://wzmedia.dot.ca.gov/D4/N101_at_Spencer_Av.stream/chunklist.m3u8',
  ],
  [
    'other application',
    'https://wzmedia.dot.ca.gov/vod/N101.stream/playlist.m3u8',
  ],
  ['dot-only name', 'https://wzmedia.dot.ca.gov/D4/...stream/playlist.m3u8'],
  ['surrounding spaces', ` ${STREAM}`],
];

for (const [label, value] of REFUSED) {
  test(`a Caltrans row whose stream address is ${label} stays a still camera`, async (t) => {
    const camera = await load(t, value);
    assert.equal(camera.feedType, 'image');
    assert.equal(camera.url, STILL);
    assert.equal(camera.snapshotUrl, STILL);
  });
}

test('CCTV_CALTRANS_VIDEO=0 keeps every Caltrans camera a still', async (t) => {
  const camera = await load(t, STREAM, { CCTV_CALTRANS_VIDEO: '0' });
  assert.equal(camera.feedType, 'image');
  assert.equal(camera.url, STILL);
});
