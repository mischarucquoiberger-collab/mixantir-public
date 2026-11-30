// A keyed pack that the keyed camera slots could not hold in full says so
// in its status row ("Showing 1532 of 4000 cameras: the keyed camera slots
// are full"), also when it is left without room or serves a saved list.
//
// Run with: npm test   (node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPackStatus } from '../../server/providers/cctv/packStatus.js';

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

const GEORGIA = {
  name: 'georgia',
  title: 'Georgia (511GA)',
  flag: 'CCTV_GEORGIA_ENABLED',
  keyEnv: 'GA511_API_KEY',
  keyRequired: true,
};
const ENV = { GA511_API_KEY: 'test-key-ga' };

/** The status row of the Georgia pack for one outcome. */
const row = (over = {}) =>
  buildPackStatus({
    pack: GEORGIA,
    enabled: true,
    env: ENV,
    liveSources: true,
    outcome: { kind: 'fresh', lastError: null, pendingRefresh: false },
    lastRefreshAt: 1000,
    lastAttemptAt: 1000,
    source: 'live',
    count: 1532,
    available: 4000,
    ...over,
  });

test('a thinned pack says how many of its cameras are shown', () => {
  const status = row({ slotsFull: true });
  assert.equal(status.state, 'ok');
  assert.equal(
    status.message,
    'Showing 1532 of 4000 cameras: the keyed camera slots are full',
  );
  assert.equal(Object.keys(status).length, 15);
  assert.equal('slotsFull' in status, false);
});

test('a pack left without room says so', () => {
  const status = row({ count: 0, available: 2090, slotsFull: true });
  assert.equal(status.state, 'ok');
  assert.equal(
    status.message,
    'Showing 0 of 2090 cameras: the keyed camera slots are full',
  );
});

test('a thinned pack that serves its saved list says both', () => {
  const refreshing = row({
    outcome: { kind: 'stale', lastError: null, pendingRefresh: true },
    source: 'saved',
    slotsFull: true,
  });
  assert.equal(refreshing.state, 'stale');
  assert.equal(
    refreshing.message,
    'Showing the saved list; refreshing. Showing 1532 of 4000 cameras: the keyed camera slots are full',
  );
  const failed = row({
    outcome: { kind: 'stale', lastError: 'http-503', pendingRefresh: false },
    source: 'saved',
    slotsFull: true,
  });
  assert.equal(
    failed.message,
    'Showing the saved list; the last refresh failed (HTTP 503). Showing 1532 of 4000 cameras: the keyed camera slots are full',
  );
});

test('an existing ok message is kept in front', () => {
  const status = row({
    outcome: { kind: 'fresh', lastError: 'http-503', pendingRefresh: false },
    slotsFull: true,
  });
  assert.equal(status.state, 'ok');
  assert.ok(
    status.message.startsWith(
      'Working with a fallback; the last keyed request failed (HTTP 503). Showing 1532 of 4000 cameras:',
    ),
    status.message,
  );
});

test('other states ignore it and the default is off', () => {
  assert.equal(
    row({ env: {}, slotsFull: true }).message,
    'Key not set: add GA511_API_KEY to .env',
  );
  assert.equal(
    row({ enabled: false, slotsFull: true }).message,
    'Turned off (CCTV_GEORGIA_ENABLED=0)',
  );
  assert.equal(
    row({
      outcome: { kind: 'failed', lastError: 'timeout', pendingRefresh: false },
      count: 0,
      slotsFull: true,
    }).message,
    'No cameras: timed out',
  );
  assert.equal(row().message, '');
});
