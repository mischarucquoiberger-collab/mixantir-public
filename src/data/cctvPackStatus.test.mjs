import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPackStatus,
  packFailure,
  packFingerprint,
} from '../../server/providers/cctv/packStatus.js';
import { CCTV_LIST_SCHEMA } from '../../server/providers/cctv/constants.js';

const PACKS = {
  ohio: {
    name: 'ohio',
    title: 'Ohio (OHGO)',
    envToken: 'OHIO',
    flag: 'CCTV_OHIO_ENABLED',
    optIn: false,
    keyEnv: 'OHGO_API_KEY',
    keyRequired: true,
  },
  ontario: {
    name: 'ontario',
    title: 'Ontario 511',
    envToken: 'ONTARIO',
    flag: 'CCTV_ONTARIO_ENABLED',
    optIn: false,
    keyEnv: 'ONTARIO_511_API_KEY',
    keyRequired: true,
  },
  tfl: {
    name: 'tfl',
    title: 'London (TfL JamCams)',
    envToken: 'TFL',
    flag: 'CCTV_TFL_ENABLED',
    optIn: false,
    keyEnv: 'TFL_APP_KEY',
    keyRequired: false,
  },
  wsdot: {
    name: 'wsdot',
    title: 'Washington State (WSDOT)',
    envToken: 'WSDOT',
    flag: 'CCTV_WSDOT_ENABLED',
    optIn: false,
    keyEnv: 'WSDOT_API_KEY',
    keyRequired: false,
  },
  nyc: {
    name: 'nyc',
    title: 'New York City',
    envToken: 'NYC',
    flag: 'CCTV_NYC_ENABLED',
    optIn: true,
    keyEnv: null,
    keyRequired: false,
  },
  austin: {
    name: 'austin',
    title: 'Austin, Texas',
    envToken: 'AUSTIN',
    flag: null,
    optIn: false,
    keyEnv: null,
    keyRequired: false,
  },
};

const FRESH = { kind: 'fresh', lastError: null, pendingRefresh: false };

/** One status row with sensible defaults for everything a test does not name. */
function row(pack, over = {}) {
  return buildPackStatus({
    pack: PACKS[pack],
    enabled: true,
    env: {},
    liveSources: true,
    outcome: FRESH,
    lastRefreshAt: null,
    lastAttemptAt: null,
    source: null,
    count: 0,
    available: 0,
    ...over,
  });
}

test('a failure marker is an empty array that carries its reason', () => {
  const failed = packFailure('http-503');
  assert.deepEqual(failed, []);
  assert.ok(Array.isArray(failed));
  assert.equal(failed.loadError, 'http-503');
  assert.deepEqual(Object.keys(failed), []);
  assert.equal(failed.retryAfterMs, undefined);
  const limited = packFailure('rate-limited', { retryAfterMs: 4000 });
  assert.equal(limited.retryAfterMs, 4000);
  assert.equal(limited.loadError, 'rate-limited');
  assert.deepEqual(Object.keys(limited), []);
  assert.equal(JSON.stringify(limited), '[]');
});

test("the fingerprint follows the pack's own settings and key presence only", () => {
  const pack = PACKS.ontario;
  const base = { ONTARIO_511_API_KEY: 'a', CCTV_ONTARIO_MAX_SOURCES: '8' };
  const fingerprint = packFingerprint(pack, base);
  assert.match(fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(
    packFingerprint(pack, { ...base, ONTARIO_511_API_KEY: 'b' }),
    fingerprint,
  );
  assert.equal(
    packFingerprint(pack, { ...base, CCTV_OHIO_MAX_SOURCES: '5' }),
    fingerprint,
  );
  assert.equal(
    packFingerprint(pack, { ...base, FIRMS_MAP_KEY: 'zzz' }),
    fingerprint,
  );
  assert.notEqual(
    packFingerprint(pack, { ...base, CCTV_ONTARIO_MAX_SOURCES: '9' }),
    fingerprint,
  );
  assert.notEqual(
    packFingerprint(pack, { ONTARIO_511_API_KEY: '' }),
    packFingerprint(pack, { ONTARIO_511_API_KEY: 'k' }),
  );
  assert.equal(
    packFingerprint(pack, { ONTARIO_511_API_KEY: '  ' }),
    packFingerprint(pack, {}),
  );
  assert.notEqual(
    packFingerprint(PACKS.ohio, {}),
    packFingerprint({ ...PACKS.ohio, name: 'other' }, {}),
  );
  assert.match(packFingerprint(PACKS.austin, {}), /^[0-9a-f]{16}$/);
});

test('the fingerprint changes with the list schema', () => {
  const env = { OHGO_API_KEY: 'k' };
  const current = packFingerprint(PACKS.ohio, env);
  assert.equal(packFingerprint(PACKS.ohio, env, CCTV_LIST_SCHEMA), current);
  assert.notEqual(
    packFingerprint(PACKS.ohio, env, CCTV_LIST_SCHEMA + 1),
    current,
  );
});

test('a missing required key reads as key not set', () => {
  assert.deepEqual(row('ohio'), {
    pack: 'ohio',
    title: 'Ohio (OHGO)',
    state: 'key-missing',
    enabled: false,
    keyEnv: 'OHGO_API_KEY',
    keyRequired: true,
    keySet: false,
    keyRejected: false,
    count: 0,
    available: 0,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: null,
    source: null,
    message: 'Key not set: add OHGO_API_KEY to .env',
  });
  assert.equal(
    row('ohio', { env: { OHGO_API_KEY: '   ' } }).state,
    'key-missing',
  );
});

test('an optional key that is not set leaves the pack ok', () => {
  const status = row('tfl', { count: 250, available: 810, source: 'live' });
  assert.equal(status.state, 'ok');
  assert.equal(status.enabled, true);
  assert.equal(status.keyEnv, 'TFL_APP_KEY');
  assert.equal(status.keyRequired, false);
  assert.equal(status.keySet, false);
  assert.equal(status.keyRejected, false);
  assert.equal(status.message, 'No key set (optional: TFL_APP_KEY)');
  const keyed = row('tfl', { env: { TFL_APP_KEY: 'test-key' } });
  assert.equal(keyed.keySet, true);
  assert.equal(keyed.message, '');
  const keyless = row('austin');
  assert.equal(keyless.keyEnv, null);
  assert.equal(keyless.keySet, null);
  assert.equal(keyless.message, '');
});

test("off packs say how to change that, whatever the flag's spelling", () => {
  const optIn = row('nyc', { enabled: false });
  assert.equal(optIn.state, 'opt-in');
  assert.equal(optIn.enabled, false);
  assert.equal(
    optIn.message,
    'Off by default: set CCTV_NYC_ENABLED=1 to turn on',
  );
  const off = row('tfl', { enabled: false });
  assert.equal(off.state, 'disabled');
  assert.equal(off.enabled, false);
  assert.equal(off.message, 'Turned off (CCTV_TFL_ENABLED=0)');
  const local = row('ohio', {
    liveSources: false,
    env: { OHGO_API_KEY: 'test-key' },
  });
  assert.equal(local.state, 'disabled');
  assert.equal(local.message, 'Off: a local camera file is in use');
  assert.equal(row('ohio', { liveSources: false }).state, 'disabled');
  const always = row('austin', { enabled: true });
  assert.notEqual(always.state, 'disabled');
  assert.equal(always.state, 'ok');
});

test('a saved list and a failed refresh read as stale', () => {
  const failed = row('austin', {
    outcome: { kind: 'stale', lastError: 'http-503', pendingRefresh: false },
    source: 'saved',
    count: 3,
  });
  assert.equal(failed.state, 'stale');
  assert.equal(failed.enabled, true);
  assert.equal(failed.lastError, 'http-503');
  assert.equal(
    failed.message,
    'Showing the saved list; the last refresh failed (HTTP 503)',
  );
  const pending = row('austin', {
    outcome: { kind: 'stale', lastError: null, pendingRefresh: true },
  });
  assert.equal(pending.message, 'Showing the saved list; refreshing');
});

test('a rejected key names the variable in every state', () => {
  const ohio401 = row('ohio', {
    env: { OHGO_API_KEY: 'test-key' },
    outcome: { kind: 'failed', lastError: 'http-401', pendingRefresh: false },
  });
  assert.equal(ohio401.state, 'error');
  assert.equal(ohio401.enabled, true);
  assert.equal(ohio401.keyRejected, true);
  assert.equal(
    ohio401.message,
    'The provider rejected the key: check OHGO_API_KEY',
  );

  const ontario400 = row('ontario', {
    env: { ONTARIO_511_API_KEY: 'test-key' },
    outcome: { kind: 'stale', lastError: 'http-400', pendingRefresh: false },
  });
  assert.equal(ontario400.state, 'stale');
  assert.equal(ontario400.keyRejected, true);
  assert.equal(
    ontario400.message,
    'The provider rejected the key: check ONTARIO_511_API_KEY (showing the saved list)',
  );

  const wsdot400 = row('wsdot', {
    env: { WSDOT_API_KEY: 'test-code' },
    outcome: { kind: 'fresh', lastError: 'http-400', pendingRefresh: false },
  });
  assert.equal(wsdot400.state, 'ok');
  assert.equal(wsdot400.keyRejected, true);
  assert.equal(
    wsdot400.message,
    'The provider rejected the key: check WSDOT_API_KEY (showing the public list)',
  );

  const wsdot503 = row('wsdot', {
    env: { WSDOT_API_KEY: 'test-code' },
    outcome: { kind: 'fresh', lastError: 'http-503', pendingRefresh: false },
  });
  assert.equal(wsdot503.state, 'ok');
  assert.equal(wsdot503.keyRejected, false);
  assert.equal(
    wsdot503.message,
    'Working with a fallback; the last keyed request failed (HTTP 503)',
  );

  const ohio500 = row('ohio', {
    env: { OHGO_API_KEY: 'test-key' },
    outcome: { kind: 'failed', lastError: 'http-500', pendingRefresh: false },
  });
  assert.equal(ohio500.keyRejected, false);
  assert.equal(ohio500.message, 'No cameras: HTTP 500');

  const timeout = row('ohio', {
    env: { OHGO_API_KEY: 'test-key' },
    outcome: { kind: 'failed', lastError: 'timeout', pendingRefresh: false },
  });
  assert.equal(timeout.message, 'No cameras: timed out');

  // A 401 without a key set is not a rejected key.
  const keyless = row('austin', {
    outcome: { kind: 'failed', lastError: 'http-401', pendingRefresh: false },
  });
  assert.equal(keyless.keyRejected, false);
  assert.equal(keyless.message, 'No cameras: HTTP 401');
});

test('every failure reason has a plain text', () => {
  const texts = {
    timeout: 'timed out',
    network: 'network error',
    redirect: 'redirect refused',
    'too-large': 'answer too large',
    'bad-payload': 'unexpected answer',
    'rate-limited': 'request budget in use',
    empty: 'no cameras returned',
    exception: 'internal error',
    'http-429': 'HTTP 429',
  };
  for (const [reason, text] of Object.entries(texts)) {
    const status = row('austin', {
      outcome: { kind: 'failed', lastError: reason, pendingRefresh: false },
    });
    assert.equal(status.message, `No cameras: ${text}`, reason);
  }
  assert.equal(
    row('austin', {
      outcome: { kind: 'empty', lastError: 'empty', pendingRefresh: false },
    }).message,
    'The provider returned no cameras',
  );
  assert.equal(
    row('austin', {
      outcome: { kind: 'empty', lastError: 'empty', pendingRefresh: false },
    }).state,
    'empty',
  );
});

test('a pack that is still loading says so', () => {
  const loading = row('austin', {
    outcome: { kind: 'loading', lastError: null, pendingRefresh: true },
  });
  assert.equal(loading.state, 'loading');
  assert.equal(loading.enabled, true);
  assert.equal(loading.message, 'Loading');
  const waiting = row('austin', {
    outcome: {
      kind: 'loading',
      lastError: 'rate-limited',
      pendingRefresh: true,
    },
  });
  assert.equal(waiting.message, 'Waiting for the request budget');
});

test('no row carries a key value', () => {
  const secret = 'SECRET-123456';
  for (const pack of ['ohio', 'ontario', 'tfl', 'wsdot']) {
    const keyEnv = PACKS[pack].keyEnv;
    for (const kind of ['fresh', 'stale', 'failed', 'empty', 'loading']) {
      const status = row(pack, {
        env: { [keyEnv]: secret },
        outcome: { kind, lastError: 'http-401', pendingRefresh: false },
      });
      assert.equal(JSON.stringify(status).includes(secret), false);
    }
  }
  assert.equal(
    packFingerprint(PACKS.ohio, { OHGO_API_KEY: secret }).includes(secret),
    false,
  );
});

test('free-text errors are clamped and off rows ignore the record', () => {
  const secret = 'SECRET-123456';
  const leaky = row('wsdot', {
    env: { WSDOT_API_KEY: secret },
    outcome: {
      kind: 'failed',
      lastError: `fetch failed: https://wsdot.wa.gov/x?AccessCode=${secret}`,
      pendingRefresh: false,
    },
  });
  assert.equal(leaky.lastError, 'exception');
  assert.equal(leaky.message, 'No cameras: internal error');
  assert.equal(JSON.stringify(leaky).includes(secret), false);
  assert.equal(
    row('austin', {
      outcome: { kind: 'failed', lastError: 42, pendingRefresh: false },
    }).lastError,
    'exception',
  );
  const rejected = {
    kind: 'failed',
    lastError: 'http-401',
    pendingRefresh: false,
  };
  for (const over of [
    { enabled: false },
    { liveSources: false },
    { env: {} },
  ]) {
    const status = row('ohio', {
      env: { OHGO_API_KEY: secret },
      outcome: rejected,
      ...over,
    });
    assert.notEqual(status.state, 'error');
    assert.equal(status.lastError, null);
    assert.equal(status.keyRejected, false);
  }
});
