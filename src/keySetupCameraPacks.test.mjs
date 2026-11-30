// The camera rows of Provider Settings and the camera server's pack table
// name the same keys: every keyEnv of a pack is a row, every row's variable
// is a pack's keyEnv, and every row's pack exists. Read from the table the
// server serves at /api/cctv/status, with no network (a local camera list
// keeps every live pack from loading).
//
// Run with: node --test src/keySetupCameraPacks.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CAMERA_KEY_SETUP_KEYS } from './keySetupCore.mjs';
import { cctvProxy } from '../server/providers/cctv.js';
import { CCTV_SECRET_ENV_NAMES } from '../server/providers/cctv/constants.js';
import { STATE_PACKS } from '../server/providers/cctv/statePacks.js';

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

/** The pack rows of /api/cctv/status from a throw-away, offline proxy. */
async function servedPackRows(t) {
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-camera-keys-'));
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: 'absent-source-file.json',
    CCTV_SOURCES_JSON: JSON.stringify([
      {
        id: 'fixture-camera',
        name: 'Fixture camera',
        city: 'Austin',
        lat: 30.27,
        lon: -97.74,
        feedType: 'image',
        url: 'https://cams.upstream.invalid/fixture.jpg',
      },
    ]),
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: '0',
    ...Object.fromEntries(
      CCTV_SECRET_ENV_NAMES.map((name) => [name, undefined]),
    ),
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error(`unexpected network request: ${url}`);
  });
  let handler = null;
  let onClose = null;
  cctvProxy({ sourceRoot }).configureServer({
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
  const body = await new Promise((resolve, reject) => {
    let text = '';
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(status) {
        this.statusCode = status;
        this.headersSent = true;
      },
      write(chunk) {
        text += chunk;
      },
      end(chunk = '') {
        text += chunk;
        try {
          resolve(JSON.parse(text));
        } catch (error) {
          reject(error);
        }
      },
    };
    Promise.resolve(
      handler({ url: '/status', method: 'GET', headers: {} }, res),
    ).catch(reject);
  });
  assert.ok(Array.isArray(body.packs) && body.packs.length > 0);
  return body.packs;
}

test('the camera rows and the pack table name the same key variables', async (t) => {
  const packs = await servedPackRows(t);
  const packNames = new Set(packs.map((row) => row.pack));
  const tableKeys = new Map(
    packs.filter((row) => row.keyEnv).map((row) => [row.keyEnv, row.pack]),
  );
  const rowKeys = new Map(
    CAMERA_KEY_SETUP_KEYS.map((entry) => [entry.envVars[0], entry.pack]),
  );
  assert.deepEqual(
    [...rowKeys.keys()].sort(),
    [...tableKeys.keys()].sort(),
    'the set of variables equals the set of keyEnv names',
  );
  for (const entry of CAMERA_KEY_SETUP_KEYS) {
    assert.ok(packNames.has(entry.pack), `${entry.pack} is a pack`);
    assert.equal(
      tableKeys.get(entry.envVars[0]),
      entry.pack,
      `${entry.envVars[0]} belongs to ${entry.pack}`,
    );
  }
});

test('the state packs and the secret list agree with the camera rows', () => {
  const rowKeys = new Map(
    CAMERA_KEY_SETUP_KEYS.map((entry) => [entry.envVars[0], entry.pack]),
  );
  for (const pack of STATE_PACKS)
    assert.equal(rowKeys.get(pack.keyEnv), pack.name, pack.name);
  // Every camera key is a secret the saved camera lists must never contain;
  // the two Google keys there belong to the Street View fallback.
  const secrets = new Set(CCTV_SECRET_ENV_NAMES);
  for (const name of rowKeys.keys()) assert.ok(secrets.has(name), name);
  assert.deepEqual(
    CCTV_SECRET_ENV_NAMES.filter((name) => !rowKeys.has(name)).sort(),
    ['GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_SERVER_API_KEY'],
  );
});
