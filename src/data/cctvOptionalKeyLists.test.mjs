// A pack whose key is optional (London TfL, Washington WSDOT) reuses its saved
// list for six hours only while its key is set. Without the key it is a
// keyless list and is refreshed every 15 minutes, as before the keyed packs.
//
// Run with: node --import=./build/registerVue.js --test src/data/cctvOptionalKeyLists.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import {
  CCTV_KEYED_LIST_REFRESH_MS,
  CCTV_SOURCE_CACHE_MS,
} from '../../server/providers/cctv/constants.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const T0 = 1_000_000;
const KEY_ENV = 'GEV_FXA_OPTIONAL_TEST_KEY';

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  const all = {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    [KEY_ENV]: undefined,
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

/** A fake clock, quiet console, a temporary cache folder and a catalog factory. */
function setup(t, env = {}) {
  withEnv(t, env);
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  const clock = { t: T0 };
  t.mock.method(Date, 'now', () => clock.t);
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-cctv-optional-key-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  const dir = path.join(base, 'cache');
  const make = (livePacks) => {
    const catalog = createCctvCatalog({
      sourceRoot: root,
      cacheDir: dir,
      livePacks,
    });
    t.after(() => catalog.dispose());
    return catalog;
  };
  return { clock, make };
}

/** A pack shaped like the London and Washington entries: optional key, keyed refresh time. */
function optionalKeyPack(name = 'alpha') {
  const pack = {
    name,
    title: `Pack ${name}`,
    envToken: name.toUpperCase(),
    flag: null,
    optIn: false,
    keyEnv: KEY_ENV,
    keyRequired: false,
    refreshMs: CCTV_KEYED_LIST_REFRESH_MS,
    enabled: () => true,
    calls: 0,
  };
  pack.load = async () => {
    pack.calls += 1;
    return Array.from({ length: 3 }, (_, i) => ({
      id: `${name}-${i}`,
      name: `${name} camera ${i}`,
      lat: 40 + i * 0.001,
      lon: -80,
      feedType: 'image',
      url: '',
    }));
  };
  return pack;
}

const status = (catalog, name, sources) =>
  catalog.packStatus(sources).find((row) => row.pack === name);

test('without its optional key a list is refreshed after 15 minutes', async (t) => {
  const s = setup(t);
  const first = optionalKeyPack();
  await s.make([first])();
  assert.equal(first.calls, 1);

  s.clock.t = T0 + CCTV_SOURCE_CACHE_MS - 1;
  const b = optionalKeyPack();
  const catalogB = s.make([b]);
  const servedB = await catalogB();
  assert.equal(servedB.length, 3);
  await sleep(30);
  assert.equal(b.calls, 0, 'inside 15 minutes the saved list is used');
  assert.equal(status(catalogB, 'alpha', servedB).state, 'ok');

  s.clock.t = T0 + CCTV_SOURCE_CACHE_MS + 1;
  const c = optionalKeyPack();
  const catalogC = s.make([c]);
  const servedC = await catalogC();
  assert.equal(servedC.length, 3);
  assert.equal(status(catalogC, 'alpha', servedC).state, 'stale');
  assert.ok(
    await until(() => c.calls === 1),
    'past 15 minutes the provider is asked again',
  );
});

test('with its optional key set a list is reused for six hours', async (t) => {
  const s = setup(t, { [KEY_ENV]: 'fixture-key' });
  const first = optionalKeyPack();
  await s.make([first])();
  assert.equal(first.calls, 1);

  s.clock.t = T0 + CCTV_SOURCE_CACHE_MS + 1;
  const b = optionalKeyPack();
  const catalogB = s.make([b]);
  const servedB = await catalogB();
  await sleep(30);
  assert.equal(b.calls, 0, 'past 15 minutes the keyed list is still fresh');
  assert.equal(status(catalogB, 'alpha', servedB).state, 'ok');

  s.clock.t = T0 + 5 * HOUR + 59 * MINUTE;
  const c = optionalKeyPack();
  const catalogC = s.make([c]);
  await catalogC();
  await sleep(30);
  assert.equal(c.calls, 0);

  s.clock.t = T0 + CCTV_KEYED_LIST_REFRESH_MS + 1;
  const d = optionalKeyPack();
  const catalogD = s.make([d]);
  const servedD = await catalogD();
  assert.equal(status(catalogD, 'alpha', servedD).state, 'stale');
  assert.ok(await until(() => d.calls === 1));
});

test('a blank optional key counts as not set', async (t) => {
  const s = setup(t, { [KEY_ENV]: '   ' });
  await s.make([optionalKeyPack()])();
  s.clock.t = T0 + CCTV_SOURCE_CACHE_MS + 1;
  const b = optionalKeyPack();
  const catalogB = s.make([b]);
  const served = await catalogB();
  assert.equal(status(catalogB, 'alpha', served).state, 'stale');
  assert.ok(await until(() => b.calls === 1));
});
