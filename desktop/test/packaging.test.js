import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { countHits, parseEnvValues } from '../scripts/scan-secrets.mjs';
import {
  USAGE_KEYS,
  checkAsarEntries,
  checkInfoPlist,
  checkReleaseFiles,
  checkSigningDetails,
  loadUsageStrings,
  locate,
  readUsageStrings,
} from '../scripts/verify-bundle.mjs';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_SCRIPT = path.join(DESK, 'scripts/scan-secrets.mjs');

/** The environment for a scan child: no test runner variables, no HOST. */
function scanEnv(envFile) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith('NODE_TEST') || name === 'NODE_OPTIONS') continue;
    if (name === 'HOST') continue;
    env[name] = value;
  }
  env.GEV_DESKTOP_SCAN_ENV_FILE = envFile;
  return env;
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gev-desktop-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function runScan(envFile, args) {
  return spawnSync(process.execPath, [SCAN_SCRIPT, ...args], {
    env: scanEnv(envFile),
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('the build makes an app folder only', async () => {
  const text = await fs.readFile(
    path.join(DESK, 'electron-builder.yml'),
    'utf8',
  );
  assert.ok(text.includes('target: dir'), 'target: dir');
  assert.ok(text.includes('identity: "-"'), 'identity: "-"');
  assert.ok(text.includes('hardenedRuntime: false'), 'hardenedRuntime: false');
  assert.ok(text.includes('src/server/**'), 'src/server/** is unpacked');
  assert.equal(text.includes('dmg'), false, 'no disk image');
});

test('the build packs the generated build info and every usage string', async () => {
  const text = await fs.readFile(
    path.join(DESK, 'electron-builder.yml'),
    'utf8',
  );
  assert.ok(text.includes('generated/**/*'), 'generated/**/* is packed');
  for (const key of [
    'NSMicrophoneUsageDescription',
    'NSLocationUsageDescription',
    'NSLocationWhenInUseUsageDescription',
    'NSDesktopFolderUsageDescription',
    'NSDocumentsFolderUsageDescription',
    'NSDownloadsFolderUsageDescription',
    'NSLocalNetworkUsageDescription',
  ]) {
    assert.ok(text.includes(`${key}:`), key);
  }
});

test('parseEnvValues reads values and nothing else', () => {
  const text =
    '# c\nA_KEY=sk-test-1234567890\nB="sk-test-quoted-0001"\nC=short\n\nD=sk-test-1234567890\nexport E_TOKEN=sk-test-exported-01\n';
  assert.deepEqual(parseEnvValues(text), [
    'sk-test-1234567890',
    'sk-test-quoted-0001',
    'sk-test-exported-01',
  ]);
});

test('parseEnvValues handles single quotes, CRLF and the length limit', () => {
  const text = "A='sk-test-single-001'\r\nB=sk-test-crlf-0001\r\nC=1234567\r\n";
  assert.deepEqual(parseEnvValues(text), [
    'sk-test-single-001',
    'sk-test-crlf-0001',
  ]);
  assert.deepEqual(parseEnvValues(text, { minLength: 7 }), [
    'sk-test-single-001',
    'sk-test-crlf-0001',
    '1234567',
  ]);
  assert.deepEqual(parseEnvValues(''), []);
});

test('countHits counts values, not occurrences', () => {
  assert.equal(
    countHits('x sk-test-1234567890 y sk-test-1234567890', [
      'sk-test-1234567890',
      'sk-test-absent-0001',
    ]),
    1,
  );
  assert.equal(countHits('x sk-test-1234567890 y', []), 0);
});

test('the scan reports file names and never a value', async (t) => {
  const dir = await tempDir(t);
  const envFile = path.join(dir, 'fixture.env');
  await fs.writeFile(envFile, 'FIXTURE_API_KEY=sk-test-fixture-0001\n');
  const scanned = path.join(dir, 'scanned');
  await fs.mkdir(scanned);
  const clean = path.join(scanned, 'clean.log');
  const dirty = path.join(scanned, 'dirty.log');
  await fs.writeFile(clean, 'nothing to see here\n');
  await fs.writeFile(dirty, 'request ?key=sk-test-fixture-0001 done\n');

  const all = runScan(envFile, [scanned]);
  assert.equal(all.status, 1, all.stderr);
  assert.ok(all.stdout.includes(dirty), 'names the file with the value');
  assert.equal(
    all.stdout.includes(clean),
    false,
    'does not name the clean file',
  );
  assert.equal(all.stdout.includes('sk-test-fixture-0001'), false);
  assert.equal(all.stdout.includes('sk-test'), false);
  assert.equal(all.stderr.includes('sk-test'), false);
  assert.match(all.stdout, /^secrets: 1 file\(s\) contain a key value:\n/);

  const one = runScan(envFile, [clean]);
  assert.equal(one.status, 0, one.stderr);
  assert.equal(one.stdout, 'secrets: 0 hits in 1 files\n');
});

test('the scan says so when there is no .env to compare with', async (t) => {
  const dir = await tempDir(t);
  const clean = path.join(dir, 'clean.log');
  await fs.writeFile(clean, 'nothing\n');
  const result = runScan(path.join(dir, 'missing.env'), [clean]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'secrets: no .env to compare with\n');
});

test('the scan refuses a path it cannot read instead of passing it', async (t) => {
  const dir = await tempDir(t);
  const envFile = path.join(dir, 'fixture.env');
  await fs.writeFile(envFile, 'FIXTURE_API_KEY=sk-test-fixture-0001\n');
  const result = runScan(envFile, [path.join(dir, 'does-not-exist')]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout.includes('sk-test'), false);
});

test('verify finds the project from its own location', () => {
  const where = locate();
  assert.equal(where.desk, DESK);
  assert.equal(where.project, path.resolve(DESK, '..'));
  assert.equal(where.app, path.join(DESK, 'release/mac-arm64/Mixantir.app'));
});

test('verify accepts an ad-hoc signature without the hardened runtime only', () => {
  const good =
    'Identifier=local.godseyeview.desktop\nCodeDirectory v=20400 size=1 flags=0x2(adhoc) hashes=1\nSignature=adhoc\n';
  assert.equal(checkSigningDetails(good), null);
  assert.match(
    checkSigningDetails(
      good.replace('flags=0x2(adhoc)', 'flags=0x10002(adhoc,runtime)'),
    ),
    /hardened/,
  );
  assert.match(
    checkSigningDetails(good.replace('Signature=adhoc', 'Authority=Apple')),
    /ad-hoc/,
  );
  assert.match(
    checkSigningDetails(good.replace('local.godseyeview.desktop', 'other.app')),
    /identifier/,
  );
});

test('verify wants the names, the icon and all seven usage strings in Info.plist', () => {
  const plist = {
    CFBundleName: 'Mixantir',
    CFBundleDisplayName: 'Mixantir',
    CFBundleIconFile: 'icon.icns',
  };
  Object.assign(plist, loadUsageStrings());
  assert.equal(USAGE_KEYS.length, 7);
  assert.equal(checkInfoPlist(plist), null);
  assert.match(
    checkInfoPlist({ ...plist, NSLocalNetworkUsageDescription: undefined }),
    /NSLocalNetworkUsageDescription/,
  );
  assert.match(
    checkInfoPlist({ ...plist, CFBundleDisplayName: 'Electron' }),
    /CFBundleDisplayName/,
  );
  assert.match(
    checkInfoPlist({ ...plist, CFBundleIconFile: 'electron.icns' }),
    /CFBundleIconFile/,
  );
});

test('verify wants the app files in the archive and no dependency or test folder', () => {
  const entries = [
    '/generated',
    '/generated/build-info.json',
    '/package.json',
    '/src',
    '/src/main.js',
    '/src/preload/appPreload.cjs',
    '/src/ui/launcher.html',
    '/src/ui/intro.html',
    '/src/preload/introPreload.cjs',
    '/generated/intro/overlay.js',
    '/generated/intro/intro.css',
    '/generated/intro/plate.png',
    '/generated/intro/poster.webp',
    '/generated/intro/wordmark.svg',
  ];
  assert.equal(checkAsarEntries(entries), null);
  assert.match(
    checkAsarEntries(entries.filter((e) => e !== '/src/ui/intro.html')),
    /src\/ui\/intro\.html/,
  );
  // The plate and the poster are the first picture and the logo: a build
  // that lost one (a linked file was left out before) fails.
  for (const picture of ['plate.png', 'poster.webp', 'wordmark.svg'])
    assert.match(
      checkAsarEntries(
        entries.filter((e) => e !== `/generated/intro/${picture}`),
      ),
      new RegExp(picture.replace('.', '\\.')),
    );
  assert.match(
    checkAsarEntries([...entries, '/node_modules', '/node_modules/x/index.js']),
    /node_modules/,
  );
  assert.match(
    checkAsarEntries([...entries, '/test/scaffold.test.js']),
    /test/,
  );
  assert.match(
    checkAsarEntries(entries.filter((e) => e !== '/src/main.js')),
    /src\/main\.js/,
  );
});

test('verify refuses anything under release/ that could trip the project', () => {
  const ok = [
    '/r/mac-arm64/A.app/Contents/Resources/LICENSES.chromium.html',
    '/r/builder-debug.yml',
  ];
  assert.equal(checkReleaseFiles(ok), null);
  assert.match(checkReleaseFiles([...ok, '/r/x.test.mjs']), /test file/);
  assert.match(checkReleaseFiles([...ok, '/r/Mixantir.dmg']), /disk image/);
  assert.match(checkReleaseFiles([...ok, '/r/launcher.html']), /loose page/);
});

// The second security review: the owner's release folder still held the
// old-name app of 21 November beside the new one. verify names it, so that
// an old bundle is never taken for the new build.
test('verify refuses another app bundle beside the built one', () => {
  const ours = [
    '/r/mac-arm64/Mixantir.app/Contents/Info.plist',
    '/r/mac-arm64/Mixantir.app/Contents/Resources/LICENSES.chromium.html',
    '/r/builder-debug.yml',
  ];
  assert.equal(checkReleaseFiles(ours, { app: 'Mixantir.app' }), null);
  assert.match(
    checkReleaseFiles(
      [...ours, "/r/mac-arm64/God's Eye View.app/Contents/Info.plist"],
      { app: 'Mixantir.app' },
    ),
    /another app God's Eye View\.app beside Mixantir\.app/,
  );
});

test('parseEnvValues also reads .env the way dotenv 16 does', () => {
  const text = [
    'HASH_KEY=fixture-abcdefgh#tail-0001',
    'COLON_TOKEN: fixture-colon-value-01',
    'ESC_SECRET="fixture-one-0001\\nfixture-two-0002"',
    'MULTI_SECRET="fixture-multi-line-01',
    'fixture-multi-line-02"',
    '',
  ].join('\n');
  const values = parseEnvValues(text);
  // dotenv's reading: cut at any '#', 'KEY: value', '\n' expanded.
  assert.ok(values.includes('fixture-abcdefgh'), 'value before #');
  assert.ok(values.includes('fixture-colon-value-01'), 'KEY: value');
  assert.ok(
    values.includes('fixture-one-0001\nfixture-two-0002'),
    'escaped newline expanded',
  );
  assert.ok(
    values.includes('fixture-multi-line-01\nfixture-multi-line-02'),
    'multi-line double-quoted value',
  );
  // The plain reading is kept as an extra needle.
  assert.ok(values.includes('fixture-abcdefgh#tail-0001'), 'whole value');
  assert.ok(
    values.includes('fixture-one-0001\\nfixture-two-0002'),
    'literal backslash-n',
  );
  assert.equal(new Set(values).size, values.length, 'no duplicates');
});

test('parseEnvValues finds every value that Vite loadEnv gives the server', async (t) => {
  let loadEnv;
  try {
    ({ loadEnv } = await import(
      pathToFileURL(path.join(DESK, '../node_modules/vite/dist/node/index.js'))
        .href
    ));
  } catch {
    t.skip('vite is not installed in the project');
    return;
  }
  const dir = await tempDir(t);
  const text = [
    '# comment',
    'GEVT_PLAIN=fixture-plain-value-01',
    'GEVT_HASH=fixture-abcdefgh#tail-0001',
    'GEVT_SPACED=fixture-spaced-value-01 # note',
    'GEVT_COLON: fixture-colon-value-01',
    'GEVT_ESC="fixture-one-0001\\nfixture-two-0002"',
    "GEVT_SINGLE='fixture-single-value-01'",
    'export GEVT_EXPORTED=fixture-exported-value-01',
    'GEVT_CRLF=fixture-crlf-value-0001\r',
    '',
  ].join('\n');
  await fs.writeFile(path.join(dir, '.env'), text);
  const loaded = loadEnv('production', dir, 'GEVT_');
  const names = Object.keys(loaded).filter((name) => !(name in process.env));
  assert.ok(names.length >= 8, `loadEnv read ${names.length} names`);
  const values = parseEnvValues(text);
  for (const name of names) {
    assert.ok(values.includes(loaded[name]), `the value of ${name}`);
  }
});

test('the scan finds a value that only dotenv reads', async (t) => {
  const dir = await tempDir(t);
  const envFile = path.join(dir, 'fixture.env');
  await fs.writeFile(
    envFile,
    'HASH_KEY=fixture-abcdefgh#tail-0001\nCOLON_TOKEN: fixture-colon-value-01\n',
  );
  const hash = path.join(dir, 'hash.log');
  const colon = path.join(dir, 'colon.log');
  await fs.writeFile(hash, 'GET /x?key=fixture-abcdefgh 200\n');
  await fs.writeFile(colon, 'Authorization: Token fixture-colon-value-01\n');
  const result = runScan(envFile, [hash, colon]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /^secrets: 2 file\(s\) contain a key value:\n/);
  assert.equal(result.stdout.includes('fixture-'), false);
});

test('parseEnvValues skips a value that .env.example gives the same variable', () => {
  const publicText =
    'OPENAI_MODEL=gpt-4.1-mini\nAIS_PATH=/api/vessels\nOPENAI_API_KEY=\nB_KEY=your-key-here-0001\n';
  const text =
    'OPENAI_MODEL=gpt-4.1-mini\nAIS_PATH=/api/vessels\nOPENAI_API_KEY=sk-test-real-0001\nB_KEY=sk-test-changed-01\nOTHER_KEY=gpt-4.1-mini\n';
  assert.deepEqual(parseEnvValues(text, { publicText }), [
    'sk-test-real-0001',
    'sk-test-changed-01',
    'gpt-4.1-mini',
  ]);
  // Without the public file every long value counts, as before.
  assert.deepEqual(parseEnvValues(text), [
    'gpt-4.1-mini',
    '/api/vessels',
    'sk-test-real-0001',
    'sk-test-changed-01',
  ]);
});

test('a .env copied from .env.example gives no needles', async () => {
  const example = await fs.readFile(path.join(DESK, '../.env.example'), 'utf8');
  assert.ok(parseEnvValues(example).length > 0, '.env.example has values');
  assert.deepEqual(parseEnvValues(example, { publicText: example }), []);
});

test('the scan ignores values that are public in the .env.example next to the .env', async (t) => {
  const dir = await tempDir(t);
  const envFile = path.join(dir, 'fixture.env');
  await fs.writeFile(
    envFile,
    'OPENAI_MODEL=gpt-4.1-mini\nFIXTURE_API_KEY=sk-test-fixture-0001\n',
  );
  await fs.writeFile(
    path.join(dir, '.env.example'),
    'OPENAI_MODEL=gpt-4.1-mini\n',
  );
  const model = path.join(dir, 'model.log');
  const key = path.join(dir, 'key.log');
  await fs.writeFile(model, 'model gpt-4.1-mini ready\n');
  await fs.writeFile(key, 'request ?key=sk-test-fixture-0001 done\n');
  const clean = runScan(envFile, [model]);
  assert.equal(clean.status, 0, clean.stdout);
  assert.equal(clean.stdout, 'secrets: 0 hits in 1 files\n');
  const dirty = runScan(envFile, [model, key]);
  assert.equal(dirty.status, 1, dirty.stdout);
  assert.ok(dirty.stdout.includes(key));
  assert.equal(dirty.stdout.includes(model), false);
});

test('verify reads the seven usage strings from electron-builder.yml', async () => {
  const text = await fs.readFile(
    path.join(DESK, 'electron-builder.yml'),
    'utf8',
  );
  const strings = readUsageStrings(text);
  assert.deepEqual(Object.keys(strings).sort(), [...USAGE_KEYS].sort());
  assert.equal(
    strings.NSMicrophoneUsageDescription,
    'Mixantir uses the microphone for voice control, only while voice is switched on.',
  );
  assert.equal(
    strings.NSLocalNetworkUsageDescription,
    'Mixantir connects to devices on your network only for voice calls and for local receivers you have configured.',
  );
  assert.deepEqual(loadUsageStrings(), strings);
  assert.deepEqual(
    readUsageStrings(
      'mac:\n  extendInfo:\n    NSA: \'it\'\'s quoted\'\n    NSB: "double \\"q\\""\n  other: x\nNSC: outside\n',
    ),
    { NSA: "it's quoted", NSB: 'double "q"' },
  );
});

test('verify refuses Electron stock usage text in Info.plist', () => {
  const plist = {
    CFBundleName: 'Mixantir',
    CFBundleDisplayName: 'Mixantir',
    CFBundleIconFile: 'icon.icns',
    ...loadUsageStrings(),
  };
  assert.equal(checkInfoPlist(plist), null);
  assert.match(
    checkInfoPlist({
      ...plist,
      NSMicrophoneUsageDescription: 'This app needs access to the microphone',
    }),
    /NSMicrophoneUsageDescription/,
  );
  assert.match(
    checkInfoPlist({ ...plist, NSLocationUsageDescription: '' }),
    /NSLocationUsageDescription/,
  );
});

test('electron-builder.yml survives prettier unchanged', async () => {
  const text = await fs.readFile(
    path.join(DESK, 'electron-builder.yml'),
    'utf8',
  );
  const lines = text.split('\n');
  const at = lines.indexOf('  identity: "-"');
  assert.ok(at > 0, 'identity line');
  assert.equal(lines[at - 1], '  # prettier-ignore');
  const prettier = await import(
    pathToFileURL(path.join(DESK, '../node_modules/prettier/index.mjs')).href
  );
  const formatted = await prettier.format(text, {
    parser: 'yaml',
    singleQuote: true,
  });
  assert.equal(formatted, text);
});

// The launch overlay in the package (SPEC 6).

test('the overlay’s media are unpacked; its page and script stay in the archive', async () => {
  const text = await fs.readFile(
    path.join(DESK, 'electron-builder.yml'),
    'utf8',
  );
  assert.match(
    text,
    /asarUnpack:\n {2}- src\/server\/\*\*\n {2}- generated\/intro\/media\/\*\*\n/,
  );
  const { ASAR_REQUIRED } = await import('../scripts/verify-bundle.mjs');
  for (const entry of [
    '/src/ui/intro.html',
    '/src/preload/introPreload.cjs',
    '/generated/intro/overlay.js',
    '/generated/intro/intro.css',
    '/generated/intro/plate.png',
    '/generated/intro/poster.webp',
    '/generated/intro/wordmark.svg',
  ])
    assert.ok(ASAR_REQUIRED.includes(entry), entry);
});

test('verify notes a build without the video or the song, and still passes it', async () => {
  const { introMediaNote } = await import('../scripts/verify-bundle.mjs');
  const both = [
    '/generated/intro/overlay.js',
    '/generated/intro/media/intro.mp4',
    '/generated/intro/media/loading.mp3',
  ];
  assert.equal(introMediaNote(both), null);
  assert.equal(
    introMediaNote(both.slice(0, 1)),
    'no intro.mp4 and loading.mp3 in this build: the opening starts at the logo, without its song (put the media into public/intro/media/ and build again)',
  );
  assert.match(
    introMediaNote([both[0], both[2]]),
    /^no intro\.mp4 in this build: the opening starts at the logo /,
  );
  assert.match(
    introMediaNote([both[0], both[1]]),
    /^no loading\.mp3 in this build: the opening has no song /,
  );
});

test('verify wants the overlay media beside the archive, with their size', async () => {
  const { checkIntroMedia } = await import('../scripts/verify-bundle.mjs');
  const entries = [
    '/generated/intro',
    '/generated/intro/overlay.js',
    '/generated/intro/media',
    '/generated/intro/media/intro.mp4',
    '/generated/intro/media/loading.mp3',
  ];
  const stats = {
    'generated/intro/media': { files: {} },
    'generated/intro/media/intro.mp4': { unpacked: true, size: 100 },
    'generated/intro/media/loading.mp3': { unpacked: true, size: 20 },
  };
  const disk = {
    'generated/intro/media/intro.mp4': 100,
    'generated/intro/media/loading.mp3': 20,
  };
  const stat = (entry) => stats[entry];
  const size = (entry) => disk[entry] ?? null;
  assert.equal(checkIntroMedia(entries, stat, size), null);
  // No media at all is allowed (the overlay starts at the logo, silent).
  assert.equal(checkIntroMedia(entries.slice(0, 2), stat, size), null);
  assert.match(
    checkIntroMedia(entries, (e) => ({ ...stats[e], unpacked: false }), size),
    /inside app\.asar/,
  );
  assert.match(
    checkIntroMedia(entries, stat, () => null),
    /not in app\.asar\.unpacked/,
  );
  assert.match(
    checkIntroMedia(entries, stat, (e) => (disk[e] ?? 0) + 1),
    /bytes, not/,
  );
});

// SPEC 13.3 point 20: verify wants every picture the look table names in the
// archive, so that a build that lost the light textures fails.
test('verify wants every picture of the look table in the archive', async () => {
  const { lookEntries } = await import('../scripts/verify-bundle.mjs');
  const entries = [
    '/generated/build-info.json',
    '/src/main.js',
    '/src/preload/appPreload.cjs',
    '/src/ui/launcher.html',
    '/src/ui/intro.html',
    '/src/preload/introPreload.cjs',
    '/generated/intro/overlay.js',
    '/generated/intro/intro.css',
    '/generated/intro/plate.png',
    '/generated/intro/poster.webp',
    '/generated/intro/wordmark.svg',
    '/generated/intro/ember.webp',
    '/generated/intro/heat.webp',
  ];
  const look = {
    video: { poster: 'poster.webp' },
    layers: [
      { id: 'plate', src: 'plate.png' },
      { id: 'ember', src: 'ember.webp' },
      { id: 'heat', src: 'heat.webp' },
      { id: 'flare', src: 'flare.webp' },
    ],
  };
  assert.deepEqual(lookEntries(look), [
    '/generated/intro/ember.webp',
    '/generated/intro/flare.webp',
    '/generated/intro/heat.webp',
    '/generated/intro/plate.png',
    '/generated/intro/poster.webp',
  ]);
  assert.match(
    checkAsarEntries(entries, { look }),
    /^missing \/generated\/intro\/flare\.webp$/,
  );
  assert.equal(
    checkAsarEntries([...entries, '/generated/intro/flare.webp'], { look }),
    null,
  );
  // Without a look table only the fixed list counts (as before).
  assert.equal(checkAsarEntries(entries), null);
  // The real check reads the project's look table; one it cannot read fails.
  const { readLook } = await import('../scripts/verify-bundle.mjs');
  const real = readLook(path.resolve(DESK, '..'));
  assert.equal(real.error, null);
  assert.ok(lookEntries(real.look).includes('/generated/intro/streak-l.webp'));
  const dir = await tempDir({ after: () => {} });
  const missing = readLook(dir);
  assert.equal(missing.look, null);
  assert.match(missing.error, /^cannot read src\/intro\/data\/look\.json/);
  await fs.rm(dir, { recursive: true, force: true });
  const verify = await fs.readFile(
    path.join(DESK, 'scripts/verify-bundle.mjs'),
    'utf8',
  );
  assert.match(
    verify,
    /const \{ look, error \} = readLook\(where\.project\);\s*if \(error\) return error;\s*const problem = checkAsarEntries\(entries, \{ look \}\);/,
  );
});

// The security judge's must-fix (SPEC 13.3 point 15): desktop/README.md is
// published with the project. No document or script of the desktop folder
// names a home folder (test fixtures such as /Users/x stay in test/).
test('the desktop folder names no home folder in its documents and scripts', async () => {
  const files = [
    'README.md',
    'electron-builder.yml',
    'package.json',
    ...(await fs.readdir(path.join(DESK, 'scripts'))).map(
      (name) => `scripts/${name}`,
    ),
  ];
  const home = /\/Users\/[A-Za-z][A-Za-z0-9._-]{1,}\//;
  for (const file of files) {
    const stat = await fs.stat(path.join(DESK, file));
    if (!stat.isFile()) continue;
    const text = await fs.readFile(path.join(DESK, file), 'utf8');
    const line = text.split('\n').find((l) => home.test(l));
    assert.equal(line, undefined, `${file} names a home folder: ${line}`);
  }
});
