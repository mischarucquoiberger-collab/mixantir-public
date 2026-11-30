// The project is published on a public GitHub repository, so two leaks found
// before its first push must not come back: an absolute path of a machine's
// folders in public/jarvis/SNAPSHOT.json (scripts/sync-jarvis.mjs records the
// source relative to the repository root), and a test fixture shaped like a
// real provider key, which secret scanners (GitHub's push protection among
// them) refuse even when it is fake. Those fixtures are built from parts at
// run time instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));

/** Key shapes of the providers the scanners know (Google, AWS, OpenAI, GitHub, Slack). */
const PROVIDER_KEY_SHAPES = Object.freeze([
  /AIza[0-9A-Za-z_-]{35}/,
  /AKIA[0-9A-Z]{16}/,
  /sk-[A-Za-z0-9_-]{20,}/,
  /ghp_[A-Za-z0-9]{30,}/,
  /xox[baprs]-/,
]);

/** The test files whose key-shaped fixtures were built from parts. */
const FIXTURE_FILES = Object.freeze([
  'src/qaCameraWall.test.mjs',
  'src/search/placeSuggestions.test.mjs',
  'src/tooling/streetLevelQa.test.mjs',
  'src/tooling/localServices.test.mjs',
  'src/voice/voiceKeyStatus.test.mjs',
  'desktop/test/diagnostics.test.js',
  'desktop/test/serverLogView.test.js',
  'src/tooling/publishedSourceLeaks.test.mjs',
]);

const isAbsoluteAnywhere = (value) =>
  path.posix.isAbsolute(value) ||
  path.win32.isAbsolute(value) ||
  value.startsWith('~');

test('public/jarvis/SNAPSHOT.json records its source without an absolute path', () => {
  const { source } = JSON.parse(
    readFileSync(path.join(REPO, 'public', 'jarvis', 'SNAPSHOT.json'), 'utf8'),
  );
  assert.equal(typeof source, 'string');
  assert.equal(isAbsoluteAnywhere(source), false, `source is "${source}"`);
  assert.equal(isAbsoluteAnywhere('/home/someone/JARVIS/public'), true);
  assert.equal(isAbsoluteAnywhere('C:\\Users\\someone\\JARVIS'), true);
  assert.equal(isAbsoluteAnywhere('../elsewhere/JARVIS/public'), false);
});

test('the fixture files hold no literal shaped like a provider key', () => {
  for (const rel of FIXTURE_FILES) {
    const lines = readFileSync(
      path.join(REPO, ...rel.split('/')),
      'utf8',
    ).split('\n');
    lines.forEach((line, i) => {
      for (const shape of PROVIDER_KEY_SHAPES)
        // The line number only: the value itself is never printed.
        assert.equal(
          shape.test(line),
          false,
          `${rel}:${i + 1} matches ${shape}`,
        );
    });
  }
  // Each shape still catches its kind, built from parts like the fixtures.
  const samples = [
    'AIza' + 'x'.repeat(35),
    'AKIA' + 'X'.repeat(16),
    'sk-' + 'x'.repeat(20),
    'ghp_' + 'x'.repeat(30),
    'xo' + 'xb-1',
  ];
  samples.forEach((sample, i) =>
    assert.equal(PROVIDER_KEY_SHAPES[i].test(sample), true, String(i)),
  );
});
