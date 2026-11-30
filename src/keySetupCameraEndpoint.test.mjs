// /api/setup/status and /api/setup/keys with the camera keys: the rows carry
// the same `managed` attribution as the other rows, a camera key is saved and
// removed through the same owner-only atomic write, an externally supplied
// one stays read-only, and the gate refuses exactly what it refused before.
// Every value is made up and every store is a fresh temporary folder.
//
// Run with: node --test src/keySetupCameraEndpoint.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CAMERA_VARS = [
  'ONTARIO_511_API_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
  'TFL_APP_KEY',
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
];

// The module captures the boot environment when it loads: start it with no
// camera key at all, except one "exported in the shell" for the external case.
for (const name of CAMERA_VARS) delete process.env[name];
delete process.env.GEV_LAUNCHER;
delete process.env.GEV_KEY_SETUP_EXTERNAL_KEYS;
process.env.UDOT_API_KEY = 'shell-fixture-udot';
const { keySetupEndpoint } = await import('../server/standalone/key-setup.js');

function install(plugin) {
  const routes = new Map();
  plugin.configureServer({
    middlewares: { use: (route, handler) => routes.set(route, handler) },
    restart: async () => {},
  });
  return routes;
}

function request(
  handler,
  {
    method = 'GET',
    body = '',
    origin = 'http://localhost:4173',
    host = 'localhost:4173',
    remoteAddress = '127.0.0.1',
    contentType = 'application/json',
    extraHeaders = {},
  } = {},
) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    Object.assign(req, {
      method,
      url: '/',
      headers: {
        host,
        ...(origin === null ? {} : { origin }),
        'content-type': contentType,
        ...extraHeaders,
      },
      socket: { remoteAddress },
    });
    const headers = {};
    const res = {
      statusCode: 200,
      setHeader(name, value) {
        headers[name.toLowerCase()] = value;
      },
      end(text = '') {
        resolve({
          status: this.statusCode,
          headers,
          body: String(text),
          json: () => JSON.parse(String(text)),
        });
      },
    };
    try {
      handler(req, res);
    } catch (error) {
      reject(error);
    }
  });
}

function env(t, name, value) {
  const old = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  });
}

function root(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gev-camera-keys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Restore every camera variable a save sets live on process.env. */
function guardCameraEnv(t) {
  for (const name of CAMERA_VARS) env(t, name, process.env[name]);
}

/** Fail the test if anything is logged at console.error. */
function noConsoleError(t) {
  const seen = [];
  t.mock.method(console, 'error', (...args) => seen.push(args));
  t.after(() => assert.deepEqual(seen, []));
}

test('status lists the camera rows with presence and attribution only', async (t) => {
  guardCameraEnv(t);
  noConsoleError(t);
  const dir = root(t);
  writeFileSync(path.join(dir, '.env'), 'OHGO_API_KEY=file-fixture-ohgo\n');
  env(t, 'OHGO_API_KEY', 'file-fixture-ohgo');
  env(t, 'TFL_APP_KEY', 'shell-differs-from-file');
  const routes = install(keySetupEndpoint({ sourceRoot: dir }));
  const res = await request(routes.get('/api/setup/status'));
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const status = res.json();
  assert.equal(status.cameraTotal, 13);
  assert.equal(status.cameraSetCount, 3);
  const row = (name) =>
    status.cameraKeys.find((key) => key.envVars[0] === name);
  assert.equal(row('OHGO_API_KEY').managed, 'file');
  assert.equal(row('OHGO_API_KEY').pack, 'ohio');
  assert.equal(row('TFL_APP_KEY').managed, 'external');
  assert.equal(
    row('UDOT_API_KEY').managed,
    'external',
    'set in the shell at boot',
  );
  assert.equal(row('GA511_API_KEY').managed, null);
  assert.equal(row('GA511_API_KEY').set, false);
  for (const value of [
    'file-fixture-ohgo',
    'shell-differs-from-file',
    'shell-fixture-udot',
  ])
    assert.equal(res.body.includes(value), false, 'a value leaked');
  // The first registry's count is what it was: no camera row in it.
  assert.equal(
    status.keys.some((key) => CAMERA_VARS.includes(key.envVars[0])),
    false,
  );
  assert.equal(status.total, status.keys.length);
});

test('a camera key saves owner-only into the store, live and switched on', async (t) => {
  guardCameraEnv(t);
  noConsoleError(t);
  const dir = root(t);
  // The hand-edited file: the key left off by a leading "# ".
  writeFileSync(
    path.join(dir, '.env'),
    '# Road cameras\n# GA511_API_KEY=old-fixture\nOPENAI_API_KEY=untouched-fixture\n',
  );
  const handler = install(keySetupEndpoint({ sourceRoot: dir })).get(
    '/api/setup/keys',
  );
  const saved = await request(handler, {
    method: 'POST',
    body: JSON.stringify({ GA511_API_KEY: '  ga-fixture-value-1  ' }),
  });
  assert.equal(saved.status, 200);
  const payload = saved.json();
  assert.deepEqual(payload.saved, ['GA511_API_KEY']);
  assert.equal(payload.restarting, true);
  assert.equal(saved.body.includes('ga-fixture-value-1'), false);
  assert.equal(
    readFileSync(path.join(dir, '.env'), 'utf8'),
    '# Road cameras\nGA511_API_KEY=ga-fixture-value-1\nOPENAI_API_KEY=untouched-fixture\n',
  );
  if (process.platform !== 'win32')
    assert.equal(statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['.env'], 'no temp file is left behind');
  assert.equal(process.env.GA511_API_KEY, 'ga-fixture-value-1');
  const georgia = payload.status.cameraKeys.find(
    (key) => key.pack === 'georgia',
  );
  assert.equal(georgia.set, true);
  assert.equal(georgia.managed, 'file');

  // REMOVE comments it back out and blanks it live.
  const removed = await request(handler, {
    method: 'POST',
    body: JSON.stringify({ GA511_API_KEY: null }),
  });
  assert.equal(removed.status, 200);
  assert.equal(
    readFileSync(path.join(dir, '.env'), 'utf8'),
    '# Road cameras\n# GA511_API_KEY=\nOPENAI_API_KEY=untouched-fixture\n',
  );
  assert.equal(process.env.GA511_API_KEY, '');
  assert.equal(
    removed.json().status.cameraKeys.find((key) => key.pack === 'georgia').set,
    false,
  );
});

test('a camera key configured outside the store can be neither replaced nor removed', async (t) => {
  guardCameraEnv(t);
  const dir = root(t);
  const handler = install(keySetupEndpoint({ sourceRoot: dir })).get(
    '/api/setup/keys',
  );
  for (const value of ['replacement-fixture', null]) {
    const res = await request(handler, {
      method: 'POST',
      body: JSON.stringify({ UDOT_API_KEY: value }),
    });
    assert.equal(res.status, 409);
    assert.equal(res.json().code, 'external');
    assert.deepEqual(res.json().params, { name: 'UDOT_API_KEY' });
  }
  assert.deepEqual(readdirSync(dir), [], 'nothing was written');
  assert.equal(process.env.UDOT_API_KEY, 'shell-fixture-udot');
});

test('the gate refuses a camera key exactly as it refuses any other', async (t) => {
  guardCameraEnv(t);
  const dir = root(t);
  const handler = install(keySetupEndpoint({ sourceRoot: dir })).get(
    '/api/setup/keys',
  );
  const body = JSON.stringify({ TFL_APP_KEY: 'tfl-fixture-value' });
  const cases = [
    [{ origin: 'https://example.com' }, 403, 'cross-origin'],
    [{ origin: null }, 403, 'origin-required'],
    [{ remoteAddress: '192.168.1.20' }, 403, 'not-loopback'],
    [{ host: 'evil.example:4173' }, 403, 'not-local-host'],
    [{ contentType: 'text/plain' }, 415, 'content-type'],
    [{ extraHeaders: { 'x-forwarded-for': '203.0.113.9' } }, 403, 'proxied'],
  ];
  for (const [options, status, code] of cases) {
    const res = await request(handler, { method: 'POST', body, ...options });
    assert.equal(res.status, status, code);
    assert.equal(res.json().code, code);
  }
  // Same for the status route, which also answers only this machine.
  const statusRoute = install(keySetupEndpoint({ sourceRoot: dir })).get(
    '/api/setup/status',
  );
  const lan = await request(statusRoute, { remoteAddress: '192.168.1.20' });
  assert.equal(lan.status, 403);
  assert.equal('cameraKeys' in lan.json(), false);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(process.env.TFL_APP_KEY, undefined);
});
