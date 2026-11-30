import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkProject } from '../src/server/projectCheck.mjs';
import { createFakeProject } from './helpers/fakeProject.js';

async function fake(t, options) {
  const project = await createFakeProject(options);
  t.after(project.cleanup);
  return project;
}

function withThrowing(method, error) {
  if (method === 'realpathSync.native') {
    const realpathSync = (...args) => fs.realpathSync(...args);
    realpathSync.native = () => {
      throw error;
    };
    return { ...fs, realpathSync };
  }
  return {
    ...fs,
    [method]: () => {
      throw error;
    },
  };
}

test('checkProject accepts a checkout with dependencies', async (t) => {
  const { root } = await fake(t);
  assert.deepEqual(checkProject(root), {
    ok: true,
    root: fs.realpathSync.native(root),
    version: '0.0.0-test',
  });
});

test('checkProject explains what is wrong', async (t) => {
  const missing = path.join(os.tmpdir(), 'gev-desktop-test-does-not-exist-0');
  assert.deepEqual(checkProject(missing), {
    ok: false,
    code: 'missing',
    path: missing,
  });

  const other = await fake(t, { name: 'other' });
  assert.deepEqual(checkProject(other.root), {
    ok: false,
    code: 'not-gev',
    path: other.root,
  });

  const noPackage = await fake(t);
  fs.rmSync(path.join(noPackage.root, 'package.json'));
  assert.deepEqual(checkProject(noPackage.root), {
    ok: false,
    code: 'not-gev',
    path: noPackage.root,
  });

  const broken = await fake(t);
  fs.writeFileSync(path.join(broken.root, 'package.json'), '{');
  assert.equal(checkProject(broken.root).code, 'not-gev');

  const noDeps = await fake(t, { withVite: false });
  assert.deepEqual(checkProject(noDeps.root), {
    ok: false,
    code: 'no-deps',
    path: noDeps.root,
  });

  const good = await fake(t);
  assert.deepEqual(
    checkProject(good.root, {
      fs: withThrowing('realpathSync.native', { code: 'EPERM' }),
    }),
    { ok: false, code: 'no-access', path: good.root },
  );
  assert.deepEqual(
    checkProject(good.root, {
      fs: withThrowing('accessSync', { code: 'EACCES' }),
    }),
    { ok: false, code: 'read-only', path: good.root },
  );
  assert.deepEqual(
    checkProject(good.root, {
      fs: withThrowing('readFileSync', { code: 'EPERM' }),
    }),
    { ok: false, code: 'no-access', path: good.root },
  );
  assert.deepEqual(
    checkProject(good.root, {
      fs: withThrowing('statSync', { code: 'EACCES' }),
    }),
    { ok: false, code: 'no-access', path: good.root },
  );

  const file = path.join(good.root, 'vite.config.js');
  assert.equal(checkProject(file).ok, false);
});

test('checkProject passes on an unexpected error', async (t) => {
  const { root } = await fake(t);
  assert.throws(
    () =>
      checkProject(root, {
        fs: withThrowing(
          'realpathSync.native',
          Object.assign(new Error('odd'), { code: 'EIO' }),
        ),
      }),
    /odd/,
  );
});

test('the fake project carries a stub Vite', async (t) => {
  const { root } = await fake(t, { withDesktop: true });
  assert.ok(fs.statSync(path.join(root, 'desktop')).isDirectory());
  const vitePkg = JSON.parse(
    fs.readFileSync(path.join(root, 'node_modules/vite/package.json'), 'utf8'),
  );
  assert.equal(vitePkg.exports['.'].import, './dist/node/index.js');
  assert.ok(path.basename(root).startsWith('gev-desktop-test-'));
});
