// The clean-up and scan helpers of scripts/e2e.mjs, without an app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXTRAS_CHECKS,
  FOLLOW_SLACK_PX,
  INTRO_CHECKS,
  KEEP_SCREEN_REASON,
  OPT_IN_PHASES,
  SHELL_GLOBAL_PATTERN,
  cardAfterReveal,
  escapeKeyEvent,
  expectedSongEntry,
  groupWanted,
  homeFindings,
  introMenuLines,
  introViewMenuLines,
  keepScreenSkip,
  lineTime,
  openingOn,
  PHASES,
  checkDiagnosticsText,
  defaultPhases,
  lineMs,
  parseArgs,
  pgrepRunPids,
  pruneProfileCaches,
  songLines,
  scanRun,
  scanTargets,
  stopLeftovers,
} from '../scripts/e2e.mjs';

const tempDir = () =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'gev-desktop-test-'));

test('parseArgs takes --debug-ports, a range for the debugging ports', () => {
  assert.equal(parseArgs([]).debugPorts, null);
  assert.deepEqual(
    parseArgs(['--debug-ports', '5890-5899']).debugPorts,
    [5890, 5899],
  );
  assert.throws(
    () => parseArgs(['--debug-ports', '5899-5890']),
    /--debug-ports/,
  );
  assert.throws(() => parseArgs(['--debug-ports', '80-90']), /--debug-ports/);
  assert.throws(() => parseArgs(['--debug-ports', '5890']), /--debug-ports/);
});

test('songLines reads the song session lines in order (SPEC 17.2 point 6)', () => {
  assert.deepEqual(
    songLines([
      'intro end reason=ready ms=9000 veil=20',
      'song start way=opening at=37.1',
      'song start way=sideways at=1',
      'song end reason=ended ms=44000',
      'song start way=load at=32.05',
      'song end reason=own-sound ms=1200',
    ]).map(({ line, ...rest }) => rest),
    [
      { kind: 'start', way: 'opening', at: 37.1 },
      { kind: 'end', reason: 'ended', ms: 44000 },
      { kind: 'start', way: 'load', at: 32.05 },
      { kind: 'end', reason: 'own-sound', ms: 1200 },
    ],
  );
});

test('parseArgs takes --finder-real', () => {
  assert.equal(parseArgs([]).finderReal, false);
  assert.equal(parseArgs(['--finder-real']).finderReal, true);
  assert.throws(() => parseArgs(['--only', 'nope']), /unknown phase/);
});

test('pgrepRunPids: nothing matched is an empty list', async () => {
  const dir = tempDir();
  try {
    assert.deepEqual(await pgrepRunPids(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stopLeftovers stops a validated process of the run', async () => {
  const dir = tempDir();
  // The run folder is part of its command line, as for every process a run
  // starts.
  const child = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)', dir],
    { stdio: 'ignore' },
  );
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    await new Promise((resolve) => child.once('spawn', resolve));
    assert.deepEqual(await pgrepRunPids(dir), [child.pid]);
    const result = await stopLeftovers(dir);
    assert.deepEqual(result.found, [child.pid]);
    assert.deepEqual(result.remaining, []);
    await exited;
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeRun() {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, 'profile-1', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'profile-1', 'logs', 'desktop.log'), 'ok\n');
  fs.writeFileSync(path.join(dir, 'app-1.out.log'), 'output\n');
  fs.writeFileSync(path.join(dir, 'plain-4346.out.log'), 'output\n');
  fs.writeFileSync(path.join(dir, 'other.txt'), 'not scanned\n');
  return dir;
}

async function withScanEnv(file, fn) {
  const before = process.env.GEV_DESKTOP_SCAN_ENV_FILE;
  process.env.GEV_DESKTOP_SCAN_ENV_FILE = file;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.GEV_DESKTOP_SCAN_ENV_FILE;
    else process.env.GEV_DESKTOP_SCAN_ENV_FILE = before;
  }
}

test('scanTargets takes the logs folders and the captured output', () => {
  const dir = fakeRun();
  try {
    const { logs, all } = scanTargets(dir);
    assert.deepEqual(logs, [path.join(dir, 'profile-1', 'logs')]);
    assert.deepEqual(all, [
      path.join(dir, 'profile-1', 'logs'),
      path.join(dir, 'app-1.out.log'),
      path.join(dir, 'plain-4346.out.log'),
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scanRun: a value in the captured output is found', async () => {
  const dir = fakeRun();
  const envDir = tempDir();
  const value = `gevfake${'Q'.repeat(24)}`;
  try {
    fs.writeFileSync(path.join(envDir, '.env'), `GEV_TEST_KEY=${value}\n`);
    fs.appendFileSync(path.join(dir, 'app-1.out.log'), `x ${value} y\n`);
    const result = await withScanEnv(path.join(envDir, '.env'), () =>
      scanRun(dir),
    );
    assert.equal(result.kind, 'failed');
    assert.match(result.line, /scan-secrets exited 1/);
    assert.ok(!result.line.includes(value));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(envDir, { recursive: true, force: true });
  }
});

test('scanRun: no .env is not verified, no logs is said', async () => {
  const dir = fakeRun();
  const envDir = tempDir();
  try {
    let result = await withScanEnv(path.join(envDir, '.env'), () =>
      scanRun(dir),
    );
    assert.equal(result.kind, 'no-env');
    fs.writeFileSync(
      path.join(envDir, '.env'),
      'GEV_TEST_KEY=gevfakeabcdefghijklmnop\n',
    );
    result = await withScanEnv(path.join(envDir, '.env'), () => scanRun(dir));
    assert.equal(result.kind, 'ok');
    assert.match(result.line, /^secrets: 0 hits in 3 files/);
    fs.rmSync(path.join(dir, 'profile-1'), { recursive: true });
    result = await scanRun(dir);
    assert.equal(result.kind, 'no-logs');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(envDir, { recursive: true, force: true });
  }
});

// T16: the extras phase.

test('the default run has the extras phase, before final', () => {
  const phases = defaultPhases();
  assert.deepEqual(phases, [
    'boot',
    'caps',
    'persist',
    'recover',
    'attach',
    'fallback',
    'runtime',
    'extras',
    'final',
  ]);
  assert.deepEqual(EXTRAS_CHECKS, ['extras.diagnostics', 'extras.server-log']);
});

const DIAGNOSTICS_TEXT = [
  'appVersion: 0.1.0',
  'electron: 45.4.1',
  'chrome: 156.0.8078.100',
  'macos: 26.5.0',
  'mode: owned',
  'port: 4345',
  'preferredPort: 4345',
  'runtime: system',
  'node: 26.9.0',
  'projectRoot: /private/var/folders/x/gev-desktop-e2e-abc/gev-desktop-test-def',
  'projectVersion: 0.0.0-test',
  'logsDir: /private/var/folders/x/gev-desktop-e2e-abc/profile-9/logs',
  'lastFailure: none',
].join('\n');

test('checkDiagnosticsText accepts the file the app writes', () => {
  assert.equal(checkDiagnosticsText(`${DIAGNOSTICS_TEXT}\n`, 4345), null);
});

test('checkDiagnosticsText refuses what the app must not write', () => {
  assert.match(checkDiagnosticsText('', 4345), /13 lines/);
  assert.match(
    checkDiagnosticsText(
      DIAGNOSTICS_TEXT.replace('mode: owned', 'mode: attached'),
      4345,
    ),
    /mode: owned/,
  );
  assert.match(checkDiagnosticsText(DIAGNOSTICS_TEXT, 4346), /port: 4346/);
  const swapped = DIAGNOSTICS_TEXT.split('\n');
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.match(checkDiagnosticsText(swapped.join('\n'), 4345), /order/);
  assert.match(
    checkDiagnosticsText(`${DIAGNOSTICS_TEXT}\nextra: 1`, 4345),
    /13 lines/,
  );
});

test('scanTargets also reads a diagnostics file the app wrote', () => {
  const dir = fakeRun();
  try {
    fs.writeFileSync(
      path.join(dir, 'profile-1', 'diagnostics.txt'),
      DIAGNOSTICS_TEXT,
    );
    const { all } = scanTargets(dir);
    assert.ok(all.includes(path.join(dir, 'profile-1', 'diagnostics.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extras.server-log makes the server print, waits for the line and quits cleanly', () => {
  const page = fs.readFileSync(
    new URL('../src/ui/launcher.js', import.meta.url),
    'utf8',
  );
  assert.match(page, new RegExp(`var FOLLOW_SLACK_PX = ${FOLLOW_SLACK_PX};`));
  const script = fs.readFileSync(
    new URL('../scripts/e2e.mjs', import.meta.url),
    'utf8',
  );
  const phase = script.slice(
    script.indexOf('async function extrasPhase'),
    script.indexOf('// final (1 check).'),
  );
  assert.match(phase, /FAKE_VITE_MODE: 'print-on-request',/);
  assert.match(phase, /\/__print\?line=\$\{encodeURIComponent\(nonce\)\}/);
  assert.match(phase, /view\.fromEnd <= FOLLOW_SLACK_PX/);
  assert.match(
    phase,
    /expect\(exited && !forced, 'the app did not exit within 15 s'\);/,
  );
  assert.match(phase, /logEvents\(launchLog\(launch\)\)\.includes\('quit'\)/);
  // Still 2 checks: the full run stays at 50.
  assert.equal(EXTRAS_CHECKS.length, 2);
});

// The opening's phase (SPEC 6): only with --only intro.

test('the intro phase is opt-in like finder; the default run is unchanged', () => {
  assert.ok(PHASES.includes('intro'));
  assert.deepEqual([...OPT_IN_PHASES], ['finder', 'intro']);
  assert.equal(defaultPhases().includes('intro'), false);
  assert.deepEqual(parseArgs(['--only', 'intro']).only, ['intro']);
  assert.deepEqual(INTRO_CHECKS, [
    'intro.window-first',
    'intro.prefs-written',
    'intro.video-plays',
    'intro.page-held',
    'intro.smooth',
    'intro.shell-attr',
    'intro.dark-frame',
    'intro.handoff',
    'intro.view-menu',
    'intro.reload',
    'intro.restart',
    'intro.skip',
    'intro.silent-page',
    'intro.media-seek',
    'intro.close-window',
    'intro.server-fails',
    'intro.start-fails',
    'intro.default-off',
    'intro.menu',
    'intro.prefs-video-off',
    'intro.song-plays-on',
    'intro.song-ends',
    'intro.song-reload-ended',
    'intro.stop-music',
    'intro.song-restart-ended',
    'intro.song-own-sound',
    'intro.prefs-sound-off',
    'intro.prefs-broken',
    'intro.prefs-unreadable',
    'intro.overlay-crash',
    'intro.restart-loading',
    'intro.restart-tail',
    'intro.restart-video',
    'intro.escape-held',
    'intro.handoff-light',
    'intro.no-media',
    'intro.broken-overlay',
    'intro.song-webaudio',
    'intro.song-element',
    'intro.song-continues',
    'intro.real-page',
    'intro.name-home',
    'intro.real-no-card',
    'intro.second-window',
  ]);
  assert.equal(lineMs('intro shown ms=336 reason=first-frame'), 336);
  assert.ok(Number.isNaN(lineMs('intro start mode=video')));
});

test('the intro phase reads the menu lines and the log times', () => {
  assert.deepEqual(
    introMenuLines([
      'intro start mode=video sound=on e2e=1 ms=140',
      'intro menu opening-video=off opening-sound=on skip-opening=disabled shortcut=none below="Settings…"',
      'intro menu opening-video=on opening-sound=off skip-opening=enabled shortcut=Escape below="?"',
      'intro menu opening-video=maybe opening-sound=on skip-opening=enabled shortcut=Escape below="x"',
    ]),
    [
      {
        video: 'off',
        sound: 'on',
        skip: 'disabled',
        shortcut: 'none',
        below: 'Settings…',
      },
      {
        video: 'on',
        sound: 'off',
        skip: 'enabled',
        shortcut: 'Escape',
        below: '?',
      },
    ],
  );
  const log = [
    '2026-11-26T01:00:00.100Z app pid=1 version=0.1.0 packaged=true',
    '2026-11-26T01:00:00.600Z intro shown ms=500 reason=first-frame',
    '2026-11-26T01:00:01.900Z start mode=owned port=4173 project=/x',
    '',
  ].join('\n');
  assert.equal(
    lineTime(log, 'start mode=') - lineTime(log, 'intro shown'),
    1300,
  );
  assert.ok(Number.isNaN(lineTime(log, 'intro end')));
  assert.ok(Number.isNaN(lineTime('', 'intro shown')));
});

test('the fixture serves the speaking and the silent opening pages', async (t) => {
  const { createFakeProject } = await import('./helpers/fakeProject.js');
  const project = await createFakeProject();
  t.after(project.cleanup);
  const viteFile = path.join(
    project.root,
    'node_modules/vite/dist/node/index.js',
  );
  const before = process.env.FAKE_VITE_MODE;
  t.after(() => {
    if (before === undefined) delete process.env.FAKE_VITE_MODE;
    else process.env.FAKE_VITE_MODE = before;
  });
  for (const [mode, script] of [
    ['mx-speak', 'speak.js'],
    ['mx-silent', 'silent.js'],
  ]) {
    process.env.FAKE_VITE_MODE = mode;
    const vite = await import(`${viteFile}?mode=${mode}`);
    const server = await vite.createServer({
      root: project.root,
      server: { port: 0 },
    });
    server.httpServer.listen(0, '127.0.0.1');
    await new Promise((resolve) =>
      server.httpServer.once('listening', resolve),
    );
    const { port } = server.httpServer.address();
    const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.ok(
      page.startsWith(
        '<!doctype html><html><head><script src="/__mx/head.js">',
      ),
      mode,
    );
    assert.ok(page.includes(`/__mx/${script}`), mode);
    assert.ok(page.includes('<div id="loading-screen">'), mode);
    for (const file of ['head.js', script]) {
      const response = await fetch(`http://127.0.0.1:${port}/__mx/${file}`);
      assert.equal(response.headers.get('content-type'), 'text/javascript');
      new Function(await response.text()); // it parses
    }
    await server.close();
  }
});

// Every launch of the app by the end-to-end script is muted and uses the
// mock keychain (DELTAS: otherwise a test run of the renamed app writes a
// "Mixantir Safe Storage" entry into the login keychain), and keeps a
// covered window drawing.
test('every app launch of the e2e script is muted and uses the mock keychain', async () => {
  const e2e = await import('../scripts/e2e.mjs');
  for (const name of [
    '--mute-audio',
    '--use-mock-keychain',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-background-timer-throttling',
  ])
    assert.ok(e2e.APP_TEST_SWITCHES.includes(name), name);
  assert.deepEqual(e2e.ACTION_SWITCHES, [
    '--mute-audio',
    '--use-mock-keychain',
  ]);
  const source = fs.readFileSync(
    new URL('../scripts/e2e.mjs', import.meta.url),
    'utf8',
  );
  // startApp, openApp (through /usr/bin/open) and requestAction take them;
  // no other place spawns the app binary.
  assert.match(
    source,
    /`--remote-debugging-port=\$\{debugPort\}`,\s*\.\.\.APP_TEST_SWITCHES,/,
  );
  assert.match(source, /\.\.\.launch\.binary\.args,\s*\.\.\.ACTION_SWITCHES,/);
  assert.match(
    source,
    /--args',\s*`--remote-debugging-port=\$\{debugPort\}`,\s*\.\.\.APP_TEST_SWITCHES,/,
  );
  const spawns =
    source.match(/spawn\(\s*(binary\.file|launch\.binary\.file)/g) ?? [];
  assert.equal(spawns.length, 2);
});

// SPEC 13.3 point 21: the product's name only as a name a person reads; the
// pattern for globals a shell might add is built from APP_NAME, so that a
// new spelling is still one search-and-replace.
test('the pattern for globals of the shell is built from the app name', () => {
  const source = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../scripts/e2e.mjs',
    ),
    'utf8',
  );
  assert.doesNotMatch(source, /mixantir/);
  for (const key of [
    'mixantirShell',
    'MixantirShell',
    '__mxHead',
    'introState',
    'gevDesktop',
    'gev_desktop',
    'electronBridge',
  ])
    assert.ok(SHELL_GLOBAL_PATTERN.test(key), key);
  for (const key of ['application', 'location', 'Cesium'])
    assert.equal(SHELL_GLOBAL_PATTERN.test(key), false, key);
  assert.equal(SHELL_GLOBAL_PATTERN.flags, 'i');
});

// SPEC 13.3 point 18: a test run logs the View items' state; the intro
// phase reads it.
test('the intro phase reads the View menu lines', () => {
  assert.deepEqual(
    introViewMenuLines([
      'intro start mode=video sound=on e2e=1 ms=140',
      'intro view-menu reload=disabled devtools=disabled zoom=disabled',
      'intro view-menu reload=enabled devtools=enabled zoom=enabled',
      'intro view-menu reload=maybe devtools=enabled zoom=enabled',
    ]),
    [
      { reload: 'disabled', devtools: 'disabled', zoom: 'disabled' },
      { reload: 'enabled', devtools: 'enabled', zoom: 'enabled' },
    ],
  );
});

// SPEC 13.3 point 20c: the intro phase breaks the overlay's script in a
// clone of the built app by writing over it inside the archive, in place
// and with the same length (no unpacking, no second archive on disk).
test('breakArchiveFile writes a same-length script over one file of an archive', async () => {
  const { breakArchiveFile } = await import('../scripts/e2e.mjs');
  const { createRequire } = await import('node:module');
  const asar = createRequire(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'),
  )('@electron/asar');
  const dir = tempDir();
  try {
    const src = path.join(dir, 'src');
    fs.mkdirSync(path.join(src, 'generated/intro'), { recursive: true });
    const original = `(() => { window.__ok = ${'1'.repeat(200)}; })();\n`;
    fs.writeFileSync(path.join(src, 'generated/intro/overlay.js'), original);
    fs.writeFileSync(path.join(src, 'generated/intro/after.txt'), 'after\n');
    const archive = path.join(dir, 'app.asar');
    await asar.createPackage(src, archive);
    const before = fs.statSync(archive).size;
    breakArchiveFile(
      asar,
      archive,
      'generated/intro/overlay.js',
      "throw new Error('overlay broken on purpose');",
    );
    asar.uncacheAll();
    const now = asar
      .extractFile(archive, 'generated/intro/overlay.js')
      .toString();
    assert.equal(now.length, original.length);
    assert.match(now, /^throw new Error\('overlay broken on purpose'\);\/\*/);
    assert.match(now, /\*\/\n$/);
    // The file after it and the archive's size are untouched.
    assert.equal(
      asar.extractFile(archive, 'generated/intro/after.txt').toString(),
      'after\n',
    );
    assert.equal(fs.statSync(archive).size, before);
    // A script longer than the file it replaces is refused.
    assert.throws(
      () =>
        breakArchiveFile(
          asar,
          archive,
          'generated/intro/after.txt',
          'x'.repeat(100),
        ),
      /longer than/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// SPEC 13.5: single groups of the long "intro" phase can be run on their
// own (a planted fault is shown against the launches of one group, and a
// timing failure is repeated without the other 18 launches).
test('parseArgs takes --checks; a group runs when one of its checks is asked for', () => {
  assert.equal(parseArgs([]).checks, null);
  assert.deepEqual(
    parseArgs([
      '--only',
      'intro',
      '--checks',
      'intro.escape-held, intro.real-card',
    ]).checks,
    ['intro.escape-held', 'intro.real-card'],
  );
  assert.throws(() => parseArgs(['--checks', 'escape held']), /check name/);
  assert.throws(() => parseArgs(['--checks', '']), /check name/);
  const group = [{ name: 'intro.real-page' }, { name: 'intro.real-card' }];
  assert.equal(groupWanted(group, null), true);
  assert.equal(groupWanted(group, ['intro.real-card']), true);
  assert.equal(groupWanted(group, ['intro.escape-held']), false);
});

// SPEC 13.5 (the held Escape of 13.3 point 20a, in the real app): a key
// sent through the debugging port reaches the shell's before-input-event
// only with macOS's own key code. Measured on the built app: without it the
// overlay page got the press and all 22 repeats and the shell logged no
// skip; with it the shell logged one skip and the page got nothing.
test('the held Escape is sent as the keyboard sends it', () => {
  assert.deepEqual(escapeKeyEvent('rawKeyDown'), {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 53,
  });
  assert.equal(escapeKeyEvent('rawKeyDown', { repeat: true }).autoRepeat, true);
  assert.equal(escapeKeyEvent('keyUp').autoRepeat, undefined);
  assert.equal(escapeKeyEvent('keyUp').type, 'keyUp');
});

// SPEC 12.6 and 12.10 point 1 (the song critic's must-fix, in the real
// app): where a start must enter the song, from the place the last one kept.
test('the song entry a start must take', () => {
  const song = {
    duration: 81.608,
    starts: [
      0.048, 8.048, 16.049, 24.05, 32.05, 40.051, 48.052, 56.052, 64.053,
    ],
    strongStarts: [32.05, 40.051, 48.052, 56.052, 64.053],
    firstStart: 32.05,
  };
  assert.equal(expectedSongEntry(song, null), 32.05);
  assert.equal(expectedSongEntry(song, 42.3), 40.051);
  assert.equal(expectedSongEntry(song, 66), 64.053);
  // before every strong entry point, and near the song's end: firstStart
  assert.equal(expectedSongEntry(song, 12), 32.05);
  assert.equal(expectedSongEntry(song, 75), 32.05);
  // a song without strong entry points: the top, then the bar starts
  const plain = { duration: 81.608, starts: song.starts };
  assert.equal(expectedSongEntry(plain, null), 0);
  assert.equal(expectedSongEntry(plain, 9.9), 8.048);
  assert.equal(expectedSongEntry(plain, 75), 0);
});

// SPEC 18 (the name goes home) as the real page records it: the handoff's
// attribute changes and, at every frame from the cover on, the lettering's
// box on the page's cover, the black's opacity, the header title's opacity
// and box, and whether the first-run card is there.
const NAME = [400, 300, 480, 90];
const TITLE = [20, 14, 120, 30];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function homeRecord({
  cover = 'cover-dark',
  go = 1400,
  removedMs = 1050,
  titleOnWay = null,
  stays = false,
  nameOnCover = true,
  card = () => 'none',
} = {}) {
  const attrs = [
    ['data-mx-handoff', cover, 1000],
    ['data-mx-veil', 'up', 1100],
  ];
  if (go !== null) attrs.push(['data-mx-handoff', 'go', go]);
  const end = go ?? 1400;
  const removedAt = go === null ? null : go + removedMs;
  // the title's ink box (what the glide aims at): the title's box less its
  // letter spacing, its capitals' height
  const ink = [20, 19.5, 116, 20];
  const frames = [];
  for (let at = 1000; at <= end + 1900; at += 16) {
    const root = removedAt === null || at < removedAt;
    const after = at - end;
    let name = null;
    let black = null;
    let title = 1;
    if (root) {
      const t =
        go === null || after <= 0 || stays ? 0 : Math.min(1, after / 800);
      name = at < 1100 && !nameOnCover ? null : lerp(NAME, ink, t);
      if (!nameOnCover && at < end) name = null;
      black = go === null || after <= 0 ? 1 : Math.max(0, 1 - after / 600);
    }
    if (go !== null && after > 0)
      title = after < 600 ? 0 : Math.min(1, (after - 600) / 200);
    if (titleOnWay !== null && after > 0 && after < 500) title = titleOnWay;
    frames.push({
      at,
      root,
      name,
      black,
      title,
      titleBox: TITLE,
      card: card(at - (removedAt ?? end)),
    });
  }
  return { attrs, frames, removedAt };
}

test('homeFindings: the name goes home within the limit, the title hidden on its way', () => {
  const { problems, facts } = homeFindings(homeRecord());
  assert.deepEqual(problems, []);
  assert.equal(facts.cover, 'cover-dark');
  assert.equal(facts.removedMs, 1050);
  assert.ok(facts.hiddenFrames >= 3);
  assert.ok(facts.landPx <= 8);
  assert.ok(facts.titleShownMs > 600 && facts.titleShownMs <= 1600);
});

test('homeFindings: what breaks the new ending is named', () => {
  const has = (rec, pattern) =>
    assert.ok(
      homeFindings(rec).problems.some((p) => pattern.test(p)),
      JSON.stringify(homeFindings(rec).problems),
    );
  has(homeRecord({ cover: 'cover' }), /cover was cover, not cover-dark/);
  has(homeRecord({ go: null }), /no "go"/);
  has(homeRecord({ titleOnWay: 1 }), /title was shown/);
  has(homeRecord({ removedMs: 1700 }), /cover went 1700 ms after "go"/);
  has(homeRecord({ nameOnCover: false }), /without the lettering/);
  has(homeRecord({ stays: true }), /did not glide/);
});

test('cardAfterReveal: nothing of the first-run card after the reveal', () => {
  assert.deepEqual(cardAfterReveal(homeRecord()).seen, []);
  assert.ok(cardAfterReveal(homeRecord()).watchedMs >= 600);
  const late = homeRecord({ card: (ms) => (ms >= 300 ? 'visible' : 'none') });
  const first = cardAfterReveal(late).seen[0];
  assert.ok(first >= 300 && first < 316, String(first));
  assert.ok(cardAfterReveal(late).seen.length > 0);
  assert.equal(cardAfterReveal({ frames: [], removedAt: null }).watchedMs, 0);
});

// SPEC 15 point 14: the default set on a Mac somebody is working at. One of
// its checks, caps.fullscreen, puts the app into macOS full screen for about
// a second (it takes the screen and the keyboard, and afterwards the
// person's own full-screen app is no longer in front): `--keep-screen`
// reports it as skipped, through the check's own skip hook, with the reason,
// and runs everything else.
test('parseArgs takes --keep-screen; it leaves out only the check that takes the screen', () => {
  assert.equal(parseArgs([]).keepScreen, false);
  assert.equal(parseArgs(['--keep-screen']).keepScreen, true);
  assert.equal(parseArgs(['--keep-screen', '--port', '5730']).keepScreen, true);
  assert.throws(() => parseArgs(['--keep-screen=1']), /unknown option/);
  assert.equal(
    KEEP_SCREEN_REASON,
    'takes the screen; left out by --keep-screen',
  );
  assert.equal(
    keepScreenSkip('caps.fullscreen', { keepScreen: true }),
    KEEP_SCREEN_REASON,
  );
  assert.equal(keepScreenSkip('caps.fullscreen', { keepScreen: false }), null);
  assert.equal(keepScreenSkip('caps.fullscreen', {}), null);
  for (const other of [
    'caps.layer',
    'caps.open-link',
    'boot.window',
    'intro.smooth',
  ])
    assert.equal(keepScreenSkip(other, { keepScreen: true }), null, other);
  // The check itself asks the hook, and nothing else in the script does.
  const script = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../scripts/e2e.mjs',
    ),
    'utf8',
  );
  assert.match(
    script,
    /name: 'caps\.fullscreen',\s*skip: async \(\) => keepScreenSkip\('caps\.fullscreen', options\),\s*run: async \(\) => \{/,
  );
  assert.equal(script.split('keepScreenSkip(').length - 1, 2);
  // Said in the script's head comment.
  assert.match(script.slice(0, 2000), /--keep-screen/);
});

// The disk: a run of the opening makes 24 starts of about 100 MB of browser
// caches each; they go as soon as a start is over, the rest stays.
test('pruneProfileCaches deletes the caches of a profile and keeps the rest', () => {
  const profile = tempDir();
  try {
    for (const dir of ['Cache/Cache_Data', 'Code Cache/js', 'GPUCache'])
      fs.mkdirSync(path.join(profile, dir), { recursive: true });
    fs.mkdirSync(path.join(profile, 'Local Storage'), { recursive: true });
    fs.mkdirSync(path.join(profile, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'logs', 'desktop.log'), 'x\n');
    fs.writeFileSync(path.join(profile, 'intro-settings.json'), '{}\n');
    pruneProfileCaches(profile);
    assert.deepEqual(fs.readdirSync(profile).sort(), [
      'Local Storage',
      'intro-settings.json',
      'logs',
    ]);
    pruneProfileCaches('relative/path');
    pruneProfileCaches(null);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

// Since the dark ending (2026-11-29) the overlay's page, its view taken out
// of the window, still gets animation frames (about 120 a second, even with
// nothing in it; the white ending's gets none), so frames cannot tell
// whether an overlay is in a window. The shell puts one into a window only
// at an opening's start and takes it out before that opening's end.
test('openingOn: an opening is on from its start line to its end line', () => {
  assert.equal(openingOn([]), false);
  assert.equal(
    openingOn(['intro start mode=loading sound=on e2e=1 wait=folder ms=181']),
    true,
  );
  assert.equal(
    openingOn([
      'intro start mode=loading sound=on ms=181',
      'intro handoff ms=4344',
      'intro removed ms=4352 veil=page wait=8',
      'intro end reason=ready ms=4352 veil=8',
    ]),
    false,
  );
  // a second opening that has not ended (only a new start shows an overlay)
  assert.equal(
    openingOn([
      'intro start mode=video ms=10',
      'intro end reason=ready ms=30000',
      'intro start mode=loading ms=40000',
    ]),
    true,
  );
  // lines of other kinds do not count
  assert.equal(openingOn(['intro startled', 'intro ended']), false);
});
