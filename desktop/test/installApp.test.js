import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  APP_NAME,
  BUNDLE_ID,
  bundleRunning,
  installedAppCandidates,
  main,
  parseCdHash,
  parseInstallArgs,
  planInstall,
  processesInBundle,
  signatureValid,
} from '../scripts/install-app.mjs';

test('the names are the spec ones', () => {
  assert.equal(APP_NAME, 'Mixantir.app');
  assert.equal(BUNDLE_ID, 'local.godseyeview.desktop');
});

test('planInstall copies into an empty place', () => {
  assert.deepEqual(
    planInstall({ sourceValid: true, destDirWritable: true, existing: null }),
    { action: 'copy' },
  );
});

test('planInstall replaces its own earlier build', () => {
  assert.deepEqual(
    planInstall({
      sourceValid: true,
      destDirWritable: true,
      existing: { identifier: 'local.godseyeview.desktop', running: false },
    }),
    { action: 'replace' },
  );
});

test('planInstall never touches another app', () => {
  for (const identifier of ['com.example.other', null]) {
    assert.deepEqual(
      planInstall({
        sourceValid: true,
        destDirWritable: true,
        existing: { identifier, running: false },
      }),
      { action: 'refuse', reason: 'not-ours' },
    );
  }
  // Another app is never touched, running or not.
  assert.deepEqual(
    planInstall({
      sourceValid: true,
      destDirWritable: true,
      existing: { identifier: 'com.example.other', running: true },
    }),
    { action: 'refuse', reason: 'not-ours' },
  );
});

test('planInstall waits for a running copy to be quit', () => {
  assert.deepEqual(
    planInstall({
      sourceValid: true,
      destDirWritable: true,
      existing: { identifier: 'local.godseyeview.desktop', running: true },
    }),
    { action: 'refuse', reason: 'running' },
  );
});

test('planInstall checks the source and the folder first', () => {
  for (const existing of [
    null,
    { identifier: 'local.godseyeview.desktop', running: true },
    { identifier: 'com.example.other', running: false },
  ]) {
    assert.deepEqual(
      planInstall({ sourceValid: false, destDirWritable: true, existing }),
      { action: 'refuse', reason: 'source-invalid' },
    );
    assert.deepEqual(
      planInstall({ sourceValid: false, destDirWritable: false, existing }),
      { action: 'refuse', reason: 'source-invalid' },
    );
  }
  assert.deepEqual(
    planInstall({ sourceValid: true, destDirWritable: false, existing: null }),
    { action: 'refuse', reason: 'not-writable' },
  );
});

test('installedAppCandidates', () => {
  assert.deepEqual(installedAppCandidates('/Users/x'), [
    '/Applications/Mixantir.app',
    '/Users/x/Applications/Mixantir.app',
  ]);
});

test('parseCdHash reads the hash from codesign output', () => {
  const text =
    'Executable=/x\nIdentifier=local.godseyeview.desktop\nCandidateCDHash sha256=abc\nCDHash=c2b692ba05dfdb6ba381443d0976a69429f70cff\n';
  assert.equal(parseCdHash(text), 'c2b692ba05dfdb6ba381443d0976a69429f70cff');
  assert.equal(parseCdHash('Identifier=x\n'), null);
});

test('parseInstallArgs takes --dest only', () => {
  assert.deepEqual(parseInstallArgs([]), { dest: null });
  assert.deepEqual(parseInstallArgs(['--dest', '/tmp/a']), { dest: '/tmp/a' });
  assert.throws(() => parseInstallArgs(['--dest']), /needs a folder/);
  assert.throws(() => parseInstallArgs(['--other']), /unknown option/);
});

test('planInstall refuses when it cannot tell whether the copy runs', () => {
  assert.deepEqual(
    planInstall({
      sourceValid: true,
      destDirWritable: true,
      existing: { identifier: 'local.godseyeview.desktop', running: 'unknown' },
    }),
    { action: 'refuse', reason: 'running-unknown' },
  );
});

test('processesInBundle matches plain text, not a pattern', () => {
  const root = "/tmp/dest (paren's)/Mixantir.app";
  const psText = [
    `  101 ${root}/Contents/MacOS/Mixantir --x`,
    `  102 ${root}/Contents/Frameworks/Mixantir Helper.app/Contents/MacOS/Mixantir Helper`,
    "  103 /tmp/dest (paren's)/Mixantir.app2/Contents/MacOS/x",
    "  104 /tmp/dest paren's/Mixantir.app/Contents/MacOS/x",
    '  105 ./Mixantir.app/Contents/MacOS/Mixantir',
    '  106 /bin/zsh',
  ].join('\n');
  const lsofText = [
    'p105',
    'ftxt',
    `n${root}/Contents/MacOS/Mixantir`,
    'p107',
    'ftxt',
    "n/tmp/dest (paren's)/Mixantir.app2/Contents/MacOS/x",
    'p108',
    'ftxt',
    '/usr/lib/dyld',
  ].join('\n');
  assert.deepEqual(
    processesInBundle({ prefixes: [root], psText, lsofText }),
    [101, 102, 105],
  );
  assert.deepEqual(
    processesInBundle({ prefixes: [root, null], psText: '', lsofText: '' }),
    [],
  );
});

// main() against tiny ad-hoc-signed bundles in the temp folder: a copy of
// /bin/sleep as the executable. Nothing outside the temp folder is touched.
const onMac = process.platform === 'darwin';
const EXE = 'Contents/MacOS/Mixantir';

function makeBundle(bundle, identifier = BUNDLE_ID, marker = 'one') {
  fs.mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true });
  fs.copyFileSync('/bin/sleep', path.join(bundle, EXE));
  fs.writeFileSync(
    path.join(bundle, 'Contents/Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleExecutable</key><string>Mixantir</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>GEVTestMarker</key><string>${marker}</string>
</dict></plist>
`,
  );
  execFileSync('/usr/bin/codesign', ['-s', '-', '-f', bundle], {
    stdio: 'ignore',
  });
  return bundle;
}

const markerOf = (bundle) =>
  /<key>GEVTestMarker<\/key><string>([^<]*)</.exec(
    fs.readFileSync(path.join(bundle, 'Contents/Info.plist'), 'utf8'),
  )?.[1] ?? null;

function scratch(name = 'dest (paren)') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-desktop-test-'));
  const dest = path.join(base, name);
  fs.mkdirSync(dest);
  const source = makeBundle(
    path.join(base, 'build', APP_NAME),
    BUNDLE_ID,
    'new',
  );
  return { base, dest, source };
}

async function install(dest, source) {
  const lines = [];
  const code = await main(['--dest', dest], {
    source,
    write: (line) => lines.push(line),
  });
  return { code, lines };
}

async function withRunning(file, args, cwd, fn) {
  const child = spawn(file, args, { cwd, stdio: 'ignore' });
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    return await fn(child);
  } finally {
    child.kill('SIGKILL');
  }
}

test(
  'main copies into an empty folder and replaces its own copy',
  { skip: !onMac },
  async () => {
    const { base, dest, source } = scratch();
    try {
      const target = path.join(dest, APP_NAME);
      let result = await install(dest, source);
      assert.equal(result.code, 0, result.lines.join('\n'));
      assert.deepEqual(result.lines, [`installed: ${target}`]);
      assert.equal(await signatureValid(target), true);
      fs.rmSync(target, { recursive: true });
      makeBundle(target, BUNDLE_ID, 'old');
      result = await install(dest, source);
      assert.equal(result.code, 0, result.lines.join('\n'));
      assert.equal(markerOf(target), 'new');
      assert.equal(
        fs.existsSync(path.join(dest, `.${APP_NAME}.previous`)),
        false,
      );
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  },
);

test('main never touches another app', { skip: !onMac }, async () => {
  const { base, dest, source } = scratch();
  try {
    const target = makeBundle(
      path.join(dest, APP_NAME),
      'com.example.other',
      'other',
    );
    const result = await install(dest, source);
    assert.equal(result.code, 3);
    assert.match(result.lines[0], /different app/);
    assert.equal(markerOf(target), 'other');
    assert.equal(await signatureValid(target), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test(
  'main leaves a running copy alone, however it was started',
  { skip: !onMac },
  async () => {
    const { base, dest, source } = scratch();
    try {
      const target = makeBundle(path.join(dest, APP_NAME), BUNDLE_ID, 'old');
      // Absolute start from a folder whose name has regex characters.
      await withRunning(path.join(target, EXE), ['30'], base, async () => {
        assert.equal(await bundleRunning(target), true);
        const result = await install(dest, source);
        assert.equal(result.code, 3, result.lines.join('\n'));
        assert.match(result.lines[0], /is open/);
      });
      // Relative start: the command line does not hold the bundle's path.
      await withRunning(`./${APP_NAME}/${EXE}`, ['30'], dest, async () => {
        assert.equal(await bundleRunning(target), true);
        const result = await install(dest, source);
        assert.equal(result.code, 3, result.lines.join('\n'));
      });
      assert.equal(markerOf(target), 'old');
      assert.equal(await signatureValid(target), true);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  },
);

test(
  'main puts the earlier copy back when the new one fails',
  { skip: !onMac },
  async () => {
    const { base, dest, source } = scratch();
    try {
      const target = makeBundle(path.join(dest, APP_NAME), BUNDLE_ID, 'old');
      execFileSync('/usr/bin/xattr', [
        '-w',
        'com.apple.quarantine',
        '0081;00000000;gev-test;',
        source,
      ]);
      const result = await install(dest, source);
      assert.equal(result.code, 1, result.lines.join('\n'));
      assert.match(result.lines.at(-1), /quarantined/);
      assert.equal(markerOf(target), 'old');
      assert.equal(await signatureValid(target), true);
      assert.equal(
        fs.existsSync(path.join(dest, `.${APP_NAME}.previous`)),
        false,
      );
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  },
);

test(
  'main recovers a .previous left by an interrupted run',
  { skip: !onMac },
  async () => {
    const { base, dest, source } = scratch();
    const target = path.join(dest, APP_NAME);
    const previous = path.join(dest, `.${APP_NAME}.previous`);
    try {
      // Only the .previous is there: it is the earlier copy.
      makeBundle(previous, BUNDLE_ID, 'old');
      let result = await install(dest, source);
      assert.equal(result.code, 0, result.lines.join('\n'));
      assert.equal(markerOf(target), 'new');
      assert.equal(fs.existsSync(previous), false);

      // A half-finished copy in place (its seal is broken) and the earlier
      // copy in .previous: a failed install puts the earlier copy back.
      fs.rmSync(target, { recursive: true });
      makeBundle(previous, BUNDLE_ID, 'old');
      makeBundle(target, BUNDLE_ID, 'half');
      fs.appendFileSync(path.join(target, 'Contents/Info.plist'), '\n');
      assert.equal(await signatureValid(target), false);
      execFileSync('/usr/bin/xattr', [
        '-w',
        'com.apple.quarantine',
        '0081;00000000;gev-test;',
        source,
      ]);
      result = await install(dest, source);
      assert.equal(result.code, 1, result.lines.join('\n'));
      assert.equal(markerOf(target), 'old');
      assert.equal(await signatureValid(target), true);
      assert.equal(fs.existsSync(previous), false);

      // A .previous that is not this app is never removed.
      makeBundle(previous, 'com.example.other', 'other');
      result = await install(dest, source);
      assert.equal(result.code, 3, result.lines.join('\n'));
      assert.equal(markerOf(previous), 'other');
      assert.equal(markerOf(target), 'old');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  },
);
