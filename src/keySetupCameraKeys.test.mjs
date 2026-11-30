// Camera keys in Provider Settings: the second registry (CAMERA_KEY_SETUP_KEYS),
// its status rows and its place in the write allowlist. The first registry,
// the chip's count and every existing row keep their meaning.
//
// Run with: node --test src/keySetupCameraKeys.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CAMERA_KEY_SETUP_KEYS,
  KEY_SETUP_KEYS,
  KEY_SETUP_UPDATE_LIMIT,
  KEY_SETUP_VALUE_LIMIT,
  keySetupRequirement,
  keySetupStatus,
  knownKeySetupEnvVars,
  upsertDotenvValues,
  validateKeySetupUpdates,
} from './keySetupCore.mjs';

/** The 13 camera key variables and their packs, as the task names them. */
const CAMERA_KEYS = Object.freeze({
  ONTARIO_511_API_KEY: 'ontario',
  OTTAWA_CAMERA_CERTIFICATE: 'ottawa',
  TFL_APP_KEY: 'tfl',
  WSDOT_API_KEY: 'wsdot',
  OHGO_API_KEY: 'ohio',
  ODOT_TRIPCHECK_API_KEY: 'oregon',
  DRIVENC_API_KEY: 'north-carolina',
  IDAHO_511_API_KEY: 'idaho',
  GA511_API_KEY: 'georgia',
  UDOT_API_KEY: 'utah',
  AZ511_API_KEY: 'arizona',
  NEVADA_511_API_KEY: 'nevada',
  LA511_API_KEY: 'louisiana',
});

const LOCALES = [
  'ar',
  'de',
  'es',
  'fr',
  'he',
  'it',
  'ja',
  'pt',
  'ru',
  'sv',
  'uk',
  'zh-CN',
  'zh-Hant',
];

const readText = (relative) =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

/** The status a set of keys gives when only the first registry counts. */
function firstRegistryStatus(env) {
  const visible = KEY_SETUP_KEYS.filter((entry) => !entry.hidden);
  const setCount = visible.filter((entry) =>
    entry.envVars.every((name) => String(env[name] ?? '').trim() !== ''),
  ).length;
  return { setCount, total: visible.length };
}

test('one frozen entry per camera key, each naming its pack', () => {
  assert.ok(Object.isFrozen(CAMERA_KEY_SETUP_KEYS));
  assert.equal(CAMERA_KEY_SETUP_KEYS.length, 13);
  const byEnv = Object.fromEntries(
    CAMERA_KEY_SETUP_KEYS.map((entry) => [entry.envVars[0], entry.pack]),
  );
  assert.deepEqual(byEnv, { ...CAMERA_KEYS });
  for (const entry of CAMERA_KEY_SETUP_KEYS) {
    assert.ok(Object.isFrozen(entry), `${entry.id} is frozen`);
    assert.ok(Object.isFrozen(entry.envVars), `${entry.id} envVars frozen`);
    assert.equal(entry.envVars.length, 1, `${entry.id} names one variable`);
    assert.equal(entry.tier, 'free');
    assert.equal(typeof entry.id, 'string');
    assert.match(entry.id, /^[a-z0-9-]+$/);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.trim().length > 0);
    assert.equal(
      entry.title,
      entry.title.toUpperCase(),
      'titles read like the provider names',
    );
    assert.equal(typeof entry.unlocks, 'string');
    assert.ok(entry.unlocks.length > 10);
    assert.match(entry.getUrl, /^https:\/\/[a-z0-9.-]+\//);
    assert.equal(entry.hidden, undefined, 'a camera row is never hidden');
    assert.equal(
      entry.clientExposed,
      undefined,
      'camera keys stay on the server',
    );
  }
});

test('ids are unique across both registries, and the first registry is unchanged', () => {
  const ids = [...KEY_SETUP_KEYS, ...CAMERA_KEY_SETUP_KEYS].map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  // No camera key slipped into the first registry (the chip's count, the QA
  // harness and the docs read that one).
  const firstVars = new Set(KEY_SETUP_KEYS.flatMap((entry) => entry.envVars));
  for (const name of Object.keys(CAMERA_KEYS))
    assert.equal(
      firstVars.has(name),
      false,
      `${name} is not in KEY_SETUP_KEYS`,
    );
  assert.deepEqual(
    KEY_SETUP_KEYS.map(({ id }) => id),
    [
      'google-maps',
      'google-maps-server',
      'openai',
      'gemini',
      'aisstream',
      'firms',
      'liveuamap',
      'worldnewsapi',
      'tomtom',
      'cesium-ion',
      'opensky',
      'mapillary',
      'launch-library',
    ],
  );
  // Guidance stays about the first registry only.
  assert.equal(keySetupRequirement(CAMERA_KEY_SETUP_KEYS[0].id), '');
});

test('every sign-up page is one the project documents (never invented)', () => {
  const documented = [
    readText('../docs/CCTV-KEYED-PACKS.md'),
    readText('../DATA_SOURCES.md'),
    readText('../.env.example'),
  ].join('\n');
  for (const entry of CAMERA_KEY_SETUP_KEYS) {
    const bare = entry.getUrl.replace(/^https:\/\//, '').replace(/\/$/, '');
    assert.ok(
      documented.includes(bare),
      `${entry.envVars[0]}: ${entry.getUrl} is not named in the docs`,
    );
  }
});

test('status keeps keys, setCount and total, and adds the camera rows', () => {
  const env = {
    GOOGLE_MAPS_API_KEY: 'fixture-google-value',
    TFL_APP_KEY: 'fixture-tfl-value',
    OHGO_API_KEY: 'fixture-ohgo-value',
    GA511_API_KEY: '   ',
  };
  const status = keySetupStatus(env);
  assert.deepEqual(Object.keys(status), [
    'keys',
    'setCount',
    'total',
    'cameraKeys',
    'cameraSetCount',
    'cameraTotal',
  ]);
  const expected = firstRegistryStatus(env);
  assert.equal(status.setCount, expected.setCount);
  assert.equal(status.total, expected.total);
  assert.equal(status.keys.length, expected.total);
  for (const key of status.keys)
    assert.equal(
      key.envVars.some((name) => name in CAMERA_KEYS),
      false,
    );
  // The first part is byte for byte what it is without any camera key.
  const withoutCameras = keySetupStatus({
    GOOGLE_MAPS_API_KEY: 'fixture-google-value',
  });
  assert.deepEqual(status.keys, withoutCameras.keys);
  assert.equal(status.setCount, withoutCameras.setCount);

  assert.equal(status.cameraTotal, 13);
  assert.equal(status.cameraKeys.length, 13);
  assert.equal(status.cameraSetCount, 2, 'blank GA511_API_KEY is not set');
  const tfl = status.cameraKeys.find((key) => key.envVars[0] === 'TFL_APP_KEY');
  assert.deepEqual(Object.keys(tfl), [
    'id',
    'title',
    'unlocks',
    'getUrl',
    'envVars',
    'tier',
    'clientExposed',
    'set',
    'pack',
  ]);
  assert.equal(tfl.set, true);
  assert.equal(tfl.pack, 'tfl');
  assert.equal(tfl.clientExposed, false);
  assert.equal(
    status.cameraKeys.find((key) => key.envVars[0] === 'GA511_API_KEY').set,
    false,
  );
});

test('the camera rows carry no value, suffix or other credential material', () => {
  const env = Object.fromEntries(
    Object.keys(CAMERA_KEYS).map((name, index) => [
      name,
      `fixture-${index}-QwErTy${index}9z`,
    ]),
  );
  const status = keySetupStatus(env);
  assert.equal(status.cameraSetCount, 13);
  const serialized = JSON.stringify(status);
  Object.values(env).forEach((value) => {
    assert.equal(serialized.includes(value), false, 'a value leaked');
    assert.equal(
      serialized.includes(value.slice(-4)),
      false,
      'a suffix leaked',
    );
  });
  assert.equal(serialized.includes('QwErTy'), false);
  // Status is the same object shape whatever the values are.
  const other = keySetupStatus(
    Object.fromEntries(Object.keys(env).map((name) => [name, 'x'])),
  );
  assert.deepEqual(status, other);
});

test('the write allowlist and the validator take the 13 names with the same rules', () => {
  const known = knownKeySetupEnvVars();
  for (const name of Object.keys(CAMERA_KEYS)) {
    assert.ok(known.has(name), `${name} is writable`);
    assert.deepEqual(validateKeySetupUpdates({ [name]: '  abc-123_XYZ  ' }), {
      ok: true,
      updates: { [name]: 'abc-123_XYZ' },
    });
    assert.deepEqual(validateKeySetupUpdates({ [name]: null }), {
      ok: true,
      updates: { [name]: null },
    });
    for (const bad of [
      '',
      '   ',
      'a b',
      'a\nb',
      'kéy',
      '#on',
      'a$b',
      'a"b',
      "a'b",
      'a\\b',
      'a`b',
    ])
      assert.equal(
        validateKeySetupUpdates({ [name]: bad }).ok,
        false,
        `${name} refuses ${JSON.stringify(bad)}`,
      );
    assert.equal(
      validateKeySetupUpdates({ [name]: 'x'.repeat(KEY_SETUP_VALUE_LIMIT + 1) })
        .code,
      'too-long',
    );
    assert.equal(validateKeySetupUpdates({ [name]: 42 }).code, 'not-string');
  }
  // Still refused: names outside both registries, a camera pack's own
  // settings among them.
  for (const name of [
    'PATH',
    'CCTV_OHIO_ENABLED',
    'CCTV_MAX_SOURCES',
    'CCTV_SOURCES_JSON',
  ])
    assert.equal(
      validateKeySetupUpdates({ [name]: '1' }).code,
      'unknown-key',
      name,
    );
  // The per-save limit is unchanged.
  const many = Object.fromEntries(
    [...known].slice(0, KEY_SETUP_UPDATE_LIMIT + 1).map((name) => [name, 'v']),
  );
  assert.equal(validateKeySetupUpdates(many).code, 'too-many');
});

test('saving a camera key switches a commented-out line back on in place', () => {
  // The hand-edited case: a key left off by a leading "# ".
  const before = [
    '# Camera keys',
    '# OHGO_API_KEY=old-fixture-value',
    'TFL_APP_KEY=kept-fixture',
    '',
  ].join('\n');
  assert.equal(
    upsertDotenvValues(before, { OHGO_API_KEY: 'new-fixture-value' }),
    [
      '# Camera keys',
      'OHGO_API_KEY=new-fixture-value',
      'TFL_APP_KEY=kept-fixture',
      '',
    ].join('\n'),
  );
  assert.equal(
    upsertDotenvValues(before, { TFL_APP_KEY: null }),
    [
      '# Camera keys',
      '# OHGO_API_KEY=old-fixture-value',
      '# TFL_APP_KEY=',
      '',
    ].join('\n'),
  );
});

test('every camera row sentence is translated in all 13 locale files', () => {
  for (const locale of LOCALES) {
    const catalog = JSON.parse(readText(`./i18n/locales/${locale}.json`));
    for (const entry of CAMERA_KEY_SETUP_KEYS) {
      const value = catalog[entry.unlocks];
      assert.equal(typeof value, 'string', `${locale}: "${entry.unlocks}"`);
      assert.ok(value.trim().length > 0);
      assert.notEqual(value, entry.unlocks, `${locale} keeps the English`);
    }
  }
});
