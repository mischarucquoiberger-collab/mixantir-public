import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';

import { FAKE_ENGINES, createFakeProject } from './helpers/fakeProject.js';
import { computeBuildInfo, findNodeOnPath } from '../scripts/prepare-build.mjs';
import {
  ICONSET,
  ICON_SOURCES,
  MARK_SHARE,
  TILE,
  iconNeedsBuild,
  iconStamp,
  markPlacement,
  markSource,
} from '../scripts/make-icon.mjs';

async function fakeWithDesktop(t, options = {}) {
  const project = await createFakeProject({ withDesktop: true, ...options });
  t.after(project.cleanup);
  const desktopDir = path.join(project.root, 'desktop');
  await fs.writeFile(
    path.join(desktopDir, 'package.json'),
    `${JSON.stringify({ name: 'gods-eye-view-desktop', version: '0.1.0' })}\n`,
  );
  return { ...project, desktopDir };
}

test('computeBuildInfo records the folder above desktop/', async (t) => {
  const { root, desktopDir } = await fakeWithDesktop(t);
  const now = new Date(Date.UTC(2026, 10, 20, 23, 30, 0));
  const info = computeBuildInfo({
    desktopDir,
    now,
    node: { path: '/opt/homebrew/bin/node', version: '26.9.0' },
  });
  assert.equal(info.projectRoot, realpathSync(root));
  assert.equal(info.projectVersion, '0.0.0-test');
  assert.equal(info.desktopVersion, '0.1.0');
  assert.equal(info.builtAt, '2026-11-20T23:30:00.000Z');
  assert.deepEqual(info.node, {
    path: '/opt/homebrew/bin/node',
    version: '26.9.0',
    engines: FAKE_ENGINES,
  });
});

test('computeBuildInfo leaves the node entry out when told there is none', async (t) => {
  const { desktopDir } = await fakeWithDesktop(t);
  const info = computeBuildInfo({ desktopDir, node: null });
  assert.equal(Object.hasOwn(info, 'node'), false);
  assert.match(info.builtAt, /^\d{4}-\d\d-\d\dT/);
});

test('computeBuildInfo records engines as null when the project has none', async (t) => {
  const { root, desktopDir } = await fakeWithDesktop(t);
  await fs.writeFile(
    path.join(root, 'package.json'),
    `${JSON.stringify({ name: 'gods-eye-view', version: '1.2.3' })}\n`,
  );
  const info = computeBuildInfo({
    desktopDir,
    node: { path: '/opt/homebrew/bin/node', version: '26.9.0' },
  });
  assert.equal(info.projectVersion, '1.2.3');
  assert.equal(info.node.engines, null);
});

test('computeBuildInfo refuses a folder that is not the project', async (t) => {
  const { desktopDir } = await fakeWithDesktop(t, { name: 'other' });
  assert.throws(
    () =>
      computeBuildInfo({
        desktopDir,
        node: { path: '/x/node', version: '26.9.0' },
      }),
    (error) =>
      error instanceof Error && error.message.includes('gods-eye-view'),
  );
});

test('computeBuildInfo uses the injected file functions', () => {
  const reads = [];
  const files = {
    '/p/package.json': JSON.stringify({
      name: 'gods-eye-view',
      version: '9.9.9',
      engines: { node: '>=26' },
    }),
    '/p/desktop/package.json': JSON.stringify({ version: '0.2.0' }),
  };
  const info = computeBuildInfo({
    desktopDir: '/p/desktop',
    now: new Date(0),
    realpath: (p) => p,
    readFile: (p) => {
      reads.push(p);
      if (!(p in files))
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files[p];
    },
    node: { path: '/b/node', version: '26.9.0' },
  });
  assert.deepEqual(info, {
    projectRoot: '/p',
    projectVersion: '9.9.9',
    desktopVersion: '0.2.0',
    builtAt: '1970-01-01T00:00:00.000Z',
    node: { path: '/b/node', version: '26.9.0', engines: '>=26' },
  });
  assert.deepEqual(reads.sort(), [
    '/p/desktop/package.json',
    '/p/package.json',
  ]);
});

test('findNodeOnPath prefers the name on the PATH', () => {
  const execPath = '/cellar/node/26.9.0/bin/node';
  const realpath = (p) => (p === '/b/node' ? execPath : p);
  const isExecutable = (p) => p === '/b/node';
  assert.equal(
    findNodeOnPath({ pathEnv: '/a:/b', execPath, realpath, isExecutable }),
    '/b/node',
  );
  assert.equal(
    findNodeOnPath({
      pathEnv: '/a:/b',
      execPath,
      realpath: (p) => (p === '/b/node' ? '/somewhere/else/node' : p),
      isExecutable,
    }),
    execPath,
  );
});

test('findNodeOnPath survives empty, relative and broken PATH entries', () => {
  const execPath = '/cellar/node/26.9.0/bin/node';
  const calls = [];
  const result = findNodeOnPath({
    pathEnv: '::relative:/broken:/ok',
    execPath,
    realpath: (p) => {
      calls.push(p);
      if (p === '/broken/node') throw new Error('ELOOP');
      return p === '/ok/node' ? execPath : p;
    },
    isExecutable: (p) => p === '/broken/node' || p === '/ok/node',
  });
  assert.equal(result, '/ok/node');
  assert.equal(calls.includes('relative/node'), false);
  assert.equal(findNodeOnPath({ pathEnv: undefined, execPath }), execPath);
});

test('ICONSET is the set iconutil needs', () => {
  assert.deepEqual(ICONSET, [
    { file: 'icon_16x16.png', size: 16 },
    { file: 'icon_16x16@2x.png', size: 32 },
    { file: 'icon_32x32.png', size: 32 },
    { file: 'icon_32x32@2x.png', size: 64 },
    { file: 'icon_128x128.png', size: 128 },
    { file: 'icon_128x128@2x.png', size: 256 },
    { file: 'icon_256x256.png', size: 256 },
    { file: 'icon_256x256@2x.png', size: 512 },
    { file: 'icon_512x512.png', size: 512 },
    { file: 'icon_512x512@2x.png', size: 1024 },
  ]);
  assert.equal(ICONSET.length, 10);
});

test('prepare-build builds the launch overlay’s files after the logo, before the icon', async () => {
  const source = await fs.readFile(
    path.join(
      path.dirname(new URL(import.meta.url).pathname),
      '../scripts/prepare-build.mjs',
    ),
    'utf8',
  );
  assert.match(
    source,
    /import \{ buildIntroBundle \} from '\.\/intro-bundle\.mjs';/,
  );
  const main = source.slice(source.indexOf('async function main()'));
  const logo = main.indexOf("'logo.svg'");
  const bundle = main.indexOf('await buildIntroBundle({');
  const icon = main.indexOf('makeIcon(');
  assert.ok(logo > 0 && bundle > logo && icon > bundle, 'order');
  assert.match(
    main,
    /await buildIntroBundle\(\{\s*projectRoot: info\.projectRoot,\s*outDir: path\.join\(generated, 'intro'\),/,
  );
  // A thrown error (a missing source file) ends main() with its message.
  assert.match(
    source,
    /console\.error\(`prepare-build: \$\{error\.message\}`\);/,
  );
});

// The icon is git-ignored build output: the owner's project still holds the
// one made from the old logo on 20 November, and a merge does not touch it.
// It is made again whenever its sources differ from the record beside it.
test('iconStamp hashes every icon source, null for a missing one', async (t) => {
  const project = await createFakeProject({ withDesktop: true });
  t.after(project.cleanup);
  await fs.mkdir(path.join(project.root, 'public'), { recursive: true });
  await fs.writeFile(path.join(project.root, 'public/logo.svg'), '<svg/>');
  await fs.mkdir(path.join(project.root, 'desktop/scripts'), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(project.root, 'desktop/scripts/make-icon.mjs'),
    '// v1',
  );
  const stamp = iconStamp({ projectRoot: project.root });
  assert.deepEqual(Object.keys(stamp.sources), [...ICON_SOURCES]);
  assert.equal(stamp.version, 1);
  assert.equal(
    stamp.sources['public/logo.svg'],
    createHash('sha256').update('<svg/>').digest('hex'),
  );
  assert.equal(stamp.sources['public/icons/icon-512.png'], null);
  // The same files give the same stamp; another logo another one.
  assert.deepEqual(iconStamp({ projectRoot: project.root }), stamp);
  await fs.writeFile(
    path.join(project.root, 'public/logo.svg'),
    '<svg id="new"/>',
  );
  assert.notEqual(
    iconStamp({ projectRoot: project.root }).sources['public/logo.svg'],
    stamp.sources['public/logo.svg'],
  );
});

test('iconNeedsBuild: missing, no record, the same sources, changed sources', () => {
  const current = {
    version: 1,
    sources: {
      'public/logo.svg': 'a'.repeat(64),
      'public/icons/icon-512.png': null,
      'desktop/scripts/make-icon.mjs': 'b'.repeat(64),
    },
  };
  const same = JSON.stringify(current);
  assert.deepEqual(
    iconNeedsBuild({ iconExists: false, recorded: same, current }),
    {
      build: true,
      why: 'missing',
    },
  );
  // The owner's icon of 20 November has no record: made again.
  for (const recorded of [null, '', 'not json', '{"version":2}', '[]'])
    assert.deepEqual(
      iconNeedsBuild({ iconExists: true, recorded, current }),
      { build: true, why: 'no-record' },
      String(recorded),
    );
  assert.deepEqual(
    iconNeedsBuild({ iconExists: true, recorded: same, current }),
    {
      build: false,
      why: 'same',
    },
  );
  const newLogo = {
    ...current,
    sources: { ...current.sources, 'public/logo.svg': 'c'.repeat(64) },
  };
  assert.deepEqual(
    iconNeedsBuild({ iconExists: true, recorded: same, current: newLogo }),
    { build: true, why: 'changed', changed: ['public/logo.svg'] },
  );
  const newScript = {
    ...current,
    sources: {
      ...current.sources,
      'desktop/scripts/make-icon.mjs': 'd'.repeat(64),
      'public/icons/icon-512.png': 'e'.repeat(64),
    },
  };
  assert.deepEqual(
    iconNeedsBuild({ iconExists: true, recorded: same, current: newScript })
      .changed,
    ['public/icons/icon-512.png', 'desktop/scripts/make-icon.mjs'],
  );
});

test('prepare-build makes the icon by the record, and make-icon writes it last', async () => {
  const dir = path.dirname(new URL(import.meta.url).pathname);
  const prepare = await fs.readFile(
    path.join(dir, '../scripts/prepare-build.mjs'),
    'utf8',
  );
  assert.doesNotMatch(
    prepare,
    /if \(!fs\.existsSync\(path\.join\(desktopDir, 'build', 'icon\.icns'\)\)\)/,
  );
  assert.match(prepare, /const icon = iconNeedsBuild\(\{/);
  assert.match(prepare, /if \(icon\.build\) \{/);
  const make = await fs.readFile(
    path.join(dir, '../scripts/make-icon.mjs'),
    'utf8',
  );
  const body = make.slice(make.indexOf('export async function makeIcon'));
  assert.ok(
    body.indexOf("'/usr/bin/iconutil'") < body.indexOf('ICON_STAMP_FILE'),
    'the record is written after the icon',
  );
});

// SPEC 11 point 21 and the design critic: the mark on a true
// black tile, larger: its bright part about 80 % of the tile's width, drawn
// from public/brand/mark.svg (public/logo.svg when it is missing).
test('the icon: true black tile, the mark from brand/mark.svg, about 80 % of the tile wide', async (t) => {
  assert.equal(TILE.fill, '#000000');
  assert.equal(MARK_SHARE, 0.8);
  assert.ok(ICON_SOURCES.includes('public/brand/mark.svg'));
  assert.ok(ICON_SOURCES.includes('public/logo.svg'));
  const project = await createFakeProject({ withDesktop: true });
  t.after(project.cleanup);
  await fs.mkdir(path.join(project.root, 'public/brand'), { recursive: true });
  await fs.writeFile(path.join(project.root, 'public/logo.svg'), '<svg/>');
  assert.equal(
    markSource(project.root),
    path.join(project.root, 'public/logo.svg'),
  );
  await fs.writeFile(
    path.join(project.root, 'public/brand/mark.svg'),
    '<svg/>',
  );
  assert.equal(
    markSource(project.root),
    path.join(project.root, 'public/brand/mark.svg'),
  );
  // The bright box of the mark, measured on a render at density 72 (its
  // own size), is scaled to MARK_SHARE of the tile and centred on it.
  const place = markPlacement({
    size: { width: 775, height: 520 },
    bright: { left: 50, top: 100, width: 690, height: 320 },
    master: 1024,
    tile: TILE,
    share: 0.8,
  });
  const scale = (TILE.size * 0.8) / 690;
  assert.ok(Math.abs(place.scale - scale) < 1e-9);
  assert.equal(place.width, Math.round(775 * scale));
  assert.equal(place.height, Math.round(520 * scale));
  // The bright box's centre lands on the master's centre.
  assert.equal(place.left, Math.round(512 - (50 + 345) * scale));
  assert.equal(place.top, Math.round(512 - (100 + 160) * scale));
});
