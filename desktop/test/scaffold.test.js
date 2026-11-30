import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, skip, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return out;
    throw error;
  }
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, skip, out);
    else out.push(full);
  }
  return out;
}

function importTargets(source) {
  const targets = [];
  const patterns = [
    /\bimport\s+(?:[^'"`;]*?\s+from\s+)?['"`]([^'"`]+)['"`]/g,
    /\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\bexport\s+[^'"`;]*?\s+from\s+['"`]([^'"`]+)['"`]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) targets.push(match[1]);
  }
  return targets;
}

test('package.json pins the proven versions', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(DESK, 'package.json'), 'utf8'),
  );
  assert.equal(pkg.devDependencies.electron, '45.4.1');
  assert.equal(pkg.devDependencies['electron-builder'], '26.18.1');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.productName, 'Mixantir');
  assert.equal(Object.hasOwn(pkg, 'dependencies'), false);
});

test("no test file here can trip the project's test-discovery guard", () => {
  const files = walk(DESK, new Set(['node_modules', 'release']));
  assert.ok(files.length > 0);
  const offenders = files.filter((file) => file.endsWith('.test.mjs'));
  assert.deepEqual(offenders, []);
});

test('.gitignore hides generated output', () => {
  const lines = fs
    .readFileSync(path.join(DESK, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const expected of ['node_modules/', 'release/', 'generated/']) {
    assert.ok(lines.includes(expected), `missing ${expected}`);
  }
});

test('core and server code stay apart', () => {
  const sourceFile = /\.(?:js|mjs|cjs)$/;
  const core = walk(path.join(DESK, 'src', 'core'), new Set()).filter((f) =>
    sourceFile.test(f),
  );
  const server = walk(path.join(DESK, 'src', 'server'), new Set()).filter((f) =>
    sourceFile.test(f),
  );
  for (const file of core) {
    for (const target of importTargets(fs.readFileSync(file, 'utf8'))) {
      assert.ok(
        !target.includes('/server/'),
        `${path.relative(DESK, file)} imports ${target}`,
      );
    }
  }
  for (const file of server) {
    for (const target of importTargets(fs.readFileSync(file, 'utf8'))) {
      assert.ok(
        !target.includes('/core/'),
        `${path.relative(DESK, file)} imports ${target}`,
      );
      assert.ok(
        target !== 'electron' && !target.startsWith('electron/'),
        `${path.relative(DESK, file)} imports electron`,
      );
    }
  }
});

test('core code never imports Electron', () => {
  const core = walk(path.join(DESK, 'src', 'core'), new Set()).filter((f) =>
    /\.(?:js|mjs|cjs)$/.test(f),
  );
  assert.ok(core.length > 0);
  for (const file of core) {
    for (const target of importTargets(fs.readFileSync(file, 'utf8'))) {
      assert.ok(
        target !== 'electron' && !target.startsWith('electron/'),
        `${path.relative(DESK, file)} imports electron`,
      );
    }
  }
});
