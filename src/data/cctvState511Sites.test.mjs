import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CCTV_FLOORED_FRAME_PACKS,
  CCTV_KEYED_SLOT_PRIORITY,
  CCTV_RATE_BUDGETS,
  CCTV_SECRET_ENV_NAMES,
  DEFAULT_OREGON_MAX_SOURCES,
  ODOT_LIST_REFRESH_MS,
  ODOT_LIST_STALE_MAX_MS,
  ODOT_MIN_SAVED_MATCH_PERCENT,
  ODOT_TRIPCHECK_INVENTORY_URL,
  OREGON_ANCHORS,
  OREGON_MAX_SOURCES_CEILING,
  STATE_511_FRAME_REFRESH_MS,
  STATE_LIST_FETCH_TIMEOUT_MS,
  STATE_LIST_MAX_CATALOG_BYTES,
  TRIPCHECK_FRAME_REFRESH_MS,
} from '../../server/providers/cctv/constants.js';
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

const PREFIXES_IN_USE = [
  'ca',
  'calgary',
  'cat',
  'deldot',
  'drivebc',
  'ee',
  'fi',
  'fl',
  'hk',
  'houston',
  'is',
  'it',
  'kingcounty',
  'lithuania',
  'no',
  'nsw',
  'nyc',
  'ohgo',
  'on',
  'ottawa',
  'qc',
  'tfl',
  'tln',
  'toronto',
  'tw',
  'tx',
  'txdot',
  'warendorf',
  'world',
  'wsdot',
];

const NEW_SECRET_NAMES = [
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
];

test('the table lists seven sites with the agreed variable names', () => {
  assert.deepEqual(
    STATE_511_SITES.map((s) => [s.pack, s.keyEnv, s.budget]),
    [
      ['north-carolina', 'DRIVENC_API_KEY', 'drivenc'],
      ['idaho', 'IDAHO_511_API_KEY', 'idaho-511'],
      ['georgia', 'GA511_API_KEY', 'ga-511'],
      ['utah', 'UDOT_API_KEY', 'udot'],
      ['arizona', 'AZ511_API_KEY', 'az-511'],
      ['nevada', 'NEVADA_511_API_KEY', 'nevada-511'],
      ['louisiana', 'LA511_API_KEY', 'la-511'],
    ],
  );
  assert.deepEqual(
    STATE_511_SITES.map((s) => s.title),
    [
      'North Carolina (DriveNC)',
      'Idaho 511',
      'Georgia (511GA)',
      'Utah (UDOT Traffic)',
      'Arizona (AZ511)',
      'Nevada 511',
      'Louisiana (511LA)',
    ],
  );
});

test('every site has what a pack needs', () => {
  assert.ok(Object.isFrozen(STATE_511_SITES));
  for (const site of STATE_511_SITES) {
    assert.match(site.pack, /^[a-z0-9-]{1,40}$/);
    assert.ok(site.title.length <= 40, site.title);
    const list = new URL(site.listUrl);
    assert.equal(list.protocol, 'https:');
    assert.equal(list.pathname, '/api/v2/get/cameras');
    assert.equal(list.search, '?format=json');
    assert.equal(list.hostname, site.imageHosts[0]);
    assert.equal(site.imageOrigin, `https://${site.imageHosts[0]}/map/Cctv/`);
    for (const host of site.imageHosts) assert.equal(host, host.toLowerCase());
    assert.match(site.idPrefix, /^[a-z][a-z0-9]{1,11}$/);
    assert.equal(PREFIXES_IN_USE.includes(site.idPrefix), false, site.idPrefix);
    const { minLat, maxLat, minLon, maxLon } = site.bounds;
    assert.ok(minLat < maxLat && minLon < maxLon, site.pack);
    assert.ok(site.anchors.length >= 4, site.pack);
    for (const anchor of site.anchors) {
      assert.ok(
        anchor.lat >= minLat &&
          anchor.lat <= maxLat &&
          anchor.lon >= minLon &&
          anchor.lon <= maxLon,
        `${site.pack} ${anchor.lat},${anchor.lon}`,
      );
      assert.ok(Object.isFrozen(anchor));
    }
    assert.ok(site.defaultMaxSources >= 8);
    assert.ok(site.defaultMaxSources <= site.maxSourcesCeiling);
    assert.ok(Object.isFrozen(site));
    assert.ok(Object.isFrozen(site.imageHosts));
    assert.ok(Object.isFrozen(site.bounds));
    assert.ok(Object.isFrozen(site.anchors));
    assert.doesNotMatch(site.title, /\b(?:live|roads|list|api)\b/i);
  }
  for (const field of [
    'pack',
    'idPrefix',
    'keyEnv',
    'budget',
    'envToken',
    'sourceKind',
  ]) {
    assert.equal(new Set(STATE_511_SITES.map((s) => s[field])).size, 7, field);
  }
});

test('each site has its own budget of 9 calls per 60 seconds', () => {
  for (const site of STATE_511_SITES)
    assert.deepEqual(CCTV_RATE_BUDGETS[site.budget], {
      limit: 9,
      windowMs: 60000,
    });
  assert.deepEqual(CCTV_RATE_BUDGETS['odot-tripcheck'], {
    limit: 4,
    windowMs: 86400000,
  });
  assert.deepEqual(Object.keys(CCTV_RATE_BUDGETS), [
    'ontario-511',
    'tfl',
    'tfl-anonymous',
    'ohgo',
    'wsdot-traveler',
    'drivenc',
    'idaho-511',
    'ga-511',
    'udot',
    'az-511',
    'nevada-511',
    'la-511',
    'odot-tripcheck',
  ]);
  assert.deepEqual(
    ['ontario-511', 'tfl', 'tfl-anonymous', 'ohgo', 'wsdot-traveler'].map(
      (name) => [
        CCTV_RATE_BUDGETS[name].limit,
        CCTV_RATE_BUDGETS[name].windowMs,
      ],
    ),
    [
      [9, 60000],
      [450, 60000],
      [30, 60000],
      [20, 60000],
      [6, 60000],
    ],
  );
});

test('the eight key names are never saved', () => {
  assert.deepEqual(CCTV_SECRET_ENV_NAMES.slice(0, 7), [
    'ONTARIO_511_API_KEY',
    'OTTAWA_CAMERA_CERTIFICATE',
    'TFL_APP_KEY',
    'WSDOT_API_KEY',
    'OHGO_API_KEY',
    'GOOGLE_MAPS_SERVER_API_KEY',
    'GOOGLE_MAPS_API_KEY',
  ]);
  assert.deepEqual(CCTV_SECRET_ENV_NAMES.slice(7), NEW_SECRET_NAMES);
});

test('the timing and guard constants', () => {
  assert.equal(STATE_511_FRAME_REFRESH_MS, 60000);
  assert.equal(TRIPCHECK_FRAME_REFRESH_MS, 300000);
  assert.equal(ODOT_LIST_REFRESH_MS, 86400000);
  assert.equal(ODOT_LIST_STALE_MAX_MS, 604800000);
  assert.equal(STATE_LIST_FETCH_TIMEOUT_MS, 30000);
  assert.equal(STATE_LIST_MAX_CATALOG_BYTES, 16777216);
  assert.equal(ODOT_MIN_SAVED_MATCH_PERCENT, 60);
  assert.equal(DEFAULT_OREGON_MAX_SOURCES, 2000);
  assert.equal(OREGON_MAX_SOURCES_CEILING, 4000);
  assert.equal(OREGON_ANCHORS.length, 5);
  assert.ok(Object.isFrozen(OREGON_ANCHORS));
  for (const anchor of OREGON_ANCHORS) assert.ok(Object.isFrozen(anchor));
  assert.deepEqual(CCTV_FLOORED_FRAME_PACKS, ['world-cameras', 'oregon']);
  assert.equal(
    ODOT_TRIPCHECK_INVENTORY_URL,
    'https://api.odot.state.or.us/tripcheck/Cctv/Inventory',
  );
});

test('the keyed-slot order is the agreed one', () => {
  assert.deepEqual(CCTV_KEYED_SLOT_PRIORITY, [
    'tfl',
    'ontario',
    'ottawa',
    'wsdot',
    'ohio',
    'north-carolina',
    'idaho',
    'oregon',
    'georgia',
    'utah',
    'arizona',
    'nevada',
    'louisiana',
  ]);
  assert.ok(Object.isFrozen(CCTV_KEYED_SLOT_PRIORITY));
  for (const site of STATE_511_SITES)
    assert.ok(CCTV_KEYED_SLOT_PRIORITY.includes(site.pack), site.pack);
  assert.ok(CCTV_KEYED_SLOT_PRIORITY.includes('oregon'));
  assert.equal(new Set(CCTV_KEYED_SLOT_PRIORITY).size, 13);
});
