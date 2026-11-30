// Pins for the pure core of the all-layers harness (scripts/qa-all-layers.mjs).
//
// The harness is the end-of-night proof that every layer, every camera pack
// and every missing key behaves. The bug class that matters is a check that
// reports green without verifying anything, or that prints a key value; each
// block below locks one of those paths. Mirrors src/qaL9MatrixVerdicts.test.mjs,
// which likewise pins logic that lives under scripts/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EXIT,
  parseArgs,
  VIEWS,
  LAYER_PLAN,
  planFor,
  PRE_EXISTING,
  classifyLayer,
  CONSOLE_ALLOWLIST,
  KEY_HOSTS,
  classifyEvent,
  SERVER_LOG_ALLOWLIST,
  LOG_HINT_PATTERN,
  logOwner,
  classifyServerLine,
  scrub,
  scrubText,
  scrubReport,
  GUIDANCE_STATUSES,
  launchArgs,
  RESTART_PATTERN,
  stripLogLine,
  HarnessExit,
  pickAppPage,
  readKeys,
  ensureVisible,
  bootCheck,
  watchEvents,
  EVENT_TEXT_LIMIT,
  pickCameras,
  sniffImage,
  classifyFrame,
  NO_FRAME_BY_DESIGN,
  FRAME_STATE_LIVE,
  packStateVerdict,
  keyedVia,
  packVerdict,
  summarizeCatalog,
  compareCatalog,
  tolerationEvidence,
  createPacer,
  playlistSegment,
  judgeAttempt,
  USER_KEYS,
  userKeyRows,
  summarize,
  renderTable,
  renderMarkdown,
  compareReports,
  diffReports,
  readAppended,
  classifyServerLog,
  stdoutNotes,
  desktopLogFindings,
  desktopLogMark,
  desktopSeen,
  logHints,
  FEATURE_STEPS,
  judgeStepEvents,
  judgeFeature,
  terrainChunks,
  runWarmTerrain,
  aiStepPlan,
  settlePhases,
  attachTime,
  reportProblem,
  layerOrder,
  waitLayerOff,
  isolateLayers,
  markStuckOn,
  stopGapMeter,
  statusRouteProblem,
  lastGoodCheck,
  frameSrcProblem,
  panelImages,
  recoveredAfterHold,
  holdReadingProblem,
  heldStepStatus,
  layerToleration,
  HUD_PROOF_AFTER_MS,
  terrainRefusalNote,
  voiceStopNeeded,
} from '../scripts/qa-all-layers.mjs';
import { KEY_SETUP_KEYS } from './keySetupCore.mjs';
import { createCctvSource } from './layers/cctv/source.js';
import { createFrameFailureLog } from '../server/providers/cctv/frameBroker.js';
import { GUIDANCE_STATUSES as APP_GUIDANCE_STATUSES } from './loadingFeedback.js';

const SCRIPT = fileURLToPath(
  new URL('../scripts/qa-all-layers.mjs', import.meta.url),
);

// ── Q1: arguments ─────────────────────────────────────────────────────────
test('arguments: the defaults', () => {
  const options = parseArgs([], {});
  assert.equal(options.mode, 'run');
  assert.equal(options.url, 'http://localhost:4173');
  assert.equal(options.urlGiven, false);
  assert.equal(options.connect, null);
  assert.equal(options.label, 'dev');
  assert.equal(options.outDir, 'qa-artifacts/all-layers');
  assert.equal(options.json, 'qa-artifacts/all-layers/report-dev.json');
  assert.equal(options.md, 'qa-artifacts/all-layers/report-dev.md');
  assert.equal(options.layers, true);
  assert.equal(options.features, true);
  assert.equal(options.cameras, true);
  assert.equal(options.frames, true);
  assert.equal(options.softwareGl, false);
  assert.equal(options.headful, false);
  assert.equal(options.origin, 'user');
  assert.equal(options.perPack, 2);
  assert.equal(options.requireFrameState, true);
  assert.equal(options.requirePackStatus, true);
  assert.deepEqual(options.only, []);
  assert.deepEqual(options.skip, []);
  assert.deepEqual(options.requirePacks, []);
  assert.equal(options.tolerate.layers.size, 0);
  assert.equal(options.tolerate.packs.size, 0);
  assert.equal(options.tolerate.terrainBackfill, false);
  assert.equal(options.serverStderr, null);
  assert.equal(options.serverStdout, null);
  assert.equal(options.serverLog, null);
  assert.equal(options.desktopLog, null);
  assert.equal(options.baseline, null);
  assert.equal(options.writeBaseline, null);
  assert.equal(options.warmMaxMin, 60);
  assert.equal(options.compare, null);
});

test('arguments: the base address comes from QA_BASE_URL without its slash', () => {
  const options = parseArgs([], { QA_BASE_URL: 'http://localhost:4200/' });
  assert.equal(options.url, 'http://localhost:4200');
  assert.equal(options.urlGiven, true);
  const flagged = parseArgs(['--url', 'http://localhost:4320/'], {});
  assert.equal(flagged.url, 'http://localhost:4320');
  assert.equal(flagged.urlGiven, true);
});

test('arguments: connect mode is labelled app', () => {
  const options = parseArgs(['--connect', 'http://127.0.0.1:9339'], {});
  assert.equal(options.connect, 'http://127.0.0.1:9339');
  assert.equal(options.label, 'app');
  assert.equal(options.urlGiven, false);
  assert.equal(options.json, 'qa-artifacts/all-layers/report-app.json');
});

test('arguments: tolerations, limits and modes', () => {
  const options = parseArgs(
    [
      '--tolerate',
      'layer:transit@austin,layer:rail,pack:catalonia,terrain-backfill',
    ],
    {},
  );
  assert.deepEqual(
    options.tolerate.layers,
    new Set(['transit@austin', 'rail']),
  );
  assert.deepEqual(options.tolerate.packs, new Set(['catalonia']));
  assert.equal(options.tolerate.terrainBackfill, true);
  assert.throws(
    () => parseArgs(['--tolerate', 'catalonia'], {}),
    /Unknown toleration/,
  );
  assert.equal(parseArgs(['--per-pack', '9'], {}).perPack, 2);
  assert.equal(parseArgs(['--per-pack', '1'], {}).perPack, 1);
  assert.equal(parseArgs(['--warm-terrain'], {}).mode, 'warm-terrain');
  assert.equal(
    parseArgs(['--warm-terrain', '--warm-max-min', '15'], {}).warmMaxMin,
    15,
  );
  const compare = parseArgs(['--compare', 'a.json', 'b.json'], {});
  assert.equal(compare.mode, 'compare');
  assert.deepEqual(compare.compare, ['a.json', 'b.json']);
  assert.throws(() => parseArgs(['--compare', 'a.json'], {}), /--compare/);
});

test('arguments: switches, lists and paths', () => {
  const options = parseArgs(
    [
      '--no-layers',
      '--no-features',
      '--no-cameras',
      '--no-frames',
      '--no-frame-state',
      '--no-pack-status',
      '--software-gl',
      '--headful',
      '--origin',
      'programmatic',
      '--only',
      'flights, rail',
      '--skip',
      'cctv',
      '--require-packs',
      'austin,tfl',
      '--out-dir',
      'qa-artifacts/x/',
      '--label',
      'keyless',
      '--server-stderr',
      '/tmp/e.log',
      '--server-stdout',
      '/tmp/o.log',
      '--baseline',
      'b.json',
    ],
    {},
  );
  assert.equal(options.layers, false);
  assert.equal(options.features, false);
  assert.equal(options.cameras, false);
  assert.equal(options.frames, false);
  assert.equal(options.requireFrameState, false);
  assert.equal(options.requirePackStatus, false);
  assert.equal(options.softwareGl, true);
  assert.equal(options.headful, true);
  assert.equal(options.origin, 'programmatic');
  assert.deepEqual(options.only, ['flights', 'rail']);
  assert.deepEqual(options.skip, ['cctv']);
  assert.deepEqual(options.requirePacks, ['austin', 'tfl']);
  assert.equal(options.json, 'qa-artifacts/x/report-keyless.json');
  assert.equal(options.md, 'qa-artifacts/x/report-keyless.md');
  assert.equal(options.serverStderr, '/tmp/e.log');
  assert.equal(options.serverStdout, '/tmp/o.log');
  assert.equal(options.baseline, 'b.json');
  assert.throws(() => parseArgs(['--origin', 'voice'], {}), /--origin/);
});

test('arguments: an unknown flag or a bad label is refused', () => {
  assert.throws(() => parseArgs(['--nope'], {}), /Unknown argument: --nope/);
  assert.throws(() => parseArgs(['--label', 'Bad Label'], {}));
  assert.throws(() => parseArgs(['--url'], {}), /Missing value for --url/);
});

test('arguments: an address that is not http(s) is refused in words, not a stack', () => {
  assert.throws(
    () => parseArgs(['--url', 'foo'], {}),
    /--url must be an http\(s\) address, not "foo"/,
  );
  assert.throws(() => parseArgs(['--url='], {}), /--url must be an http\(s\)/);
  assert.throws(
    () => parseArgs(['--url', 'file:///tmp/x'], {}),
    /--url must be an http\(s\)/,
  );
  assert.throws(
    () => parseArgs([], { QA_BASE_URL: 'nope' }),
    /QA_BASE_URL must be an http\(s\) address/,
  );
  assert.throws(
    () => parseArgs(['--connect', '9339'], {}),
    /--connect must be an http\(s\) address/,
  );
  assert.equal(
    parseArgs(['--url', 'https://localhost:4320/'], {}).url,
    'https://localhost:4320',
  );
});

test('arguments: connect mode without a window needs --url, never the default port', () => {
  const bare = [
    '--connect',
    'http://127.0.0.1:9339',
    '--no-layers',
    '--no-features',
  ];
  assert.throws(
    () => parseArgs(bare, {}),
    /--connect with --no-layers --no-features needs --url/,
  );
  const given = parseArgs([...bare, '--url', 'http://127.0.0.1:4400'], {});
  assert.equal(given.url, 'http://127.0.0.1:4400');
  assert.equal(given.urlGiven, true);
  // With a window attached the page's own origin is used; no --url needed.
  assert.equal(
    parseArgs(['--connect', 'http://127.0.0.1:9339'], {}).urlGiven,
    false,
  );
});

test('the script exits 3 on an unknown flag, without a browser', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--nope'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, EXIT.CRASHED);
  assert.match(result.stderr, /Unknown argument: --nope/);
});

// ── Q1: the plan ──────────────────────────────────────────────────────────
test('the plan: 41 layers, cameras last, every view and key known', () => {
  const ids = LAYER_PLAN.map((entry) => entry.id);
  assert.equal(ids.length, 41);
  assert.equal(new Set(ids).size, 41);
  assert.equal(ids.at(-1), 'cctv');
  assert.ok(Object.isFrozen(LAYER_PLAN));
  assert.ok(Object.isFrozen(VIEWS));
  assert.equal('home' in VIEWS, false);
  const registry = new Set(KEY_SETUP_KEYS.map((entry) => entry.id));
  for (const entry of LAYER_PLAN) {
    assert.ok(entry.views.length > 0, entry.id);
    for (const view of entry.views) {
      if (view !== 'home') assert.ok(view in VIEWS, `${entry.id} @${view}`);
    }
    for (const field of ['key', 'fallbackKey', 'keyCheck']) {
      if (entry[field] !== undefined)
        assert.ok(registry.has(entry[field]), `${entry.id}.${field}`);
    }
    assert.ok(Number.isFinite(entry.maxSec) && entry.maxSec > 0, entry.id);
  }
  assert.equal(planFor('not-a-layer'), null);
  assert.equal(planFor('traffic').maxSec, 45);
  assert.equal(planFor('traffic').fallbackKey, 'tomtom');
  assert.equal(planFor('local-firms').key, 'firms');
  assert.equal(planFor('cctv').maxSec, 120);
  assert.equal(planFor('transit').allViews, true);
  assert.deepEqual(VIEWS.austin, {
    lat: 30.2672,
    lon: -97.7431,
    alt: 2500,
    heading: 0,
    pitch: -40,
  });
});

test('the plan: every pre-existing failure names a planned item and evidence', () => {
  assert.equal(PRE_EXISTING.length, 4);
  for (const entry of PRE_EXISTING) {
    assert.ok(entry.evidence.length > 0, entry.item);
    const layer = /^layer:([a-z0-9-]+)@([a-z]+)$/.exec(entry.item);
    const pack = /^pack:[a-z0-9-]+$/.test(entry.item);
    assert.ok(layer || pack, entry.item);
    if (layer) {
      const plan = planFor(layer[1]);
      assert.ok(plan, entry.item);
      assert.ok(plan.views.includes(layer[2]), entry.item);
    }
  }
});

// ── Q1: verdicts ──────────────────────────────────────────────────────────
const KEYS = Object.freeze({
  firms: false,
  aisstream: false,
  tomtom: false,
  opensky: false,
  mapillary: false,
});
const snap = (over = {}) => ({
  enabled: true,
  lifecycleState: 'enabled',
  enableDone: true,
  enableError: null,
  stats: {},
  row: null,
  extra: {},
  ...over,
});
const DATA = planFor('earthquakes');
const FIRMS = planFor('local-firms');
const FIRMS_TITLE = 'Needs FIRMS_MAP_KEY — add it in Provider Settings';
const FIRMS_STATS = Object.freeze({
  count: 0,
  keyRequired: true,
  error: 'KEY REQUIRED',
});

test('verdicts: a loaded layer', () => {
  const verdict = classifyLayer(
    DATA,
    snap({ stats: { count: 6112, loading: false } }),
    KEYS,
  );
  assert.equal(verdict.status, 'LOADED');
  assert.equal(verdict.count, 6112);
  assert.equal(verdict.settled, true);
});

test('verdicts: a layer still switching on is waited for, then failed', () => {
  const enabling = snap({
    enabled: false,
    lifecycleState: 'enabling',
    enableDone: false,
    stats: { loading: true },
  });
  assert.equal(classifyLayer(DATA, enabling, KEYS).settled, false);
  const final = classifyLayer(DATA, enabling, KEYS, { final: true });
  assert.equal(final.status, 'FAILED');
  assert.match(final.note, /still switching on/);
  const queued = snap({
    enabled: false,
    lifecycleState: 'disabled',
    enableDone: false,
  });
  assert.equal(classifyLayer(DATA, queued, KEYS).settled, false);
});

test('verdicts: an enable that returned with the layer off failed', () => {
  for (const plan of LAYER_PLAN) {
    const verdict = classifyLayer(
      plan,
      snap({ enabled: false, lifecycleState: 'disabled' }),
      KEYS,
    );
    assert.equal(verdict.status, 'FAILED', plan.id);
    assert.equal(verdict.note, 'did not switch on', plan.id);
  }
  const withError = classifyLayer(
    DATA,
    snap({ enabled: false, lifecycleState: 'disabled', enableError: 'boom' }),
    KEYS,
  );
  assert.match(withError.note, /^did not switch on.*boom/);
});

test('verdicts: guidance is not a load', () => {
  const zoom = snap({
    stats: {
      count: 0,
      loading: false,
      status: 'zoom-in',
      statusMessage: 'Fly below 48 km to a covered city',
    },
  });
  assert.equal(classifyLayer(DATA, zoom, KEYS).settled, false);
  const final = classifyLayer(DATA, zoom, KEYS, { final: true });
  assert.equal(final.status, 'FAILED');
  assert.equal(final.note, 'Fly below 48 km to a covered city');
  const guidanceError = snap({
    stats: {
      count: 0,
      status: 'zoom-in',
      error: 'Zoom in to load mapped cameras',
    },
  });
  assert.equal(classifyLayer(DATA, guidanceError, KEYS).settled, false);
  assert.equal(
    classifyLayer(DATA, guidanceError, KEYS, { final: true }).status,
    'FAILED',
  );
});

test('verdicts: a keyless layer with a clean key note', () => {
  const clean = snap({
    stats: FIRMS_STATS,
    row: {
      chip: 'KEY REQUIRED',
      feedState: 'key-required',
      meta: 'NASA FIRMS · LIVE · KEY REQUIRED',
      title: FIRMS_TITLE,
    },
  });
  const verdict = classifyLayer(FIRMS, clean, KEYS);
  assert.equal(verdict.status, 'KEY NOT SET');
  assert.equal(verdict.note, 'NASA FIRMS · LIVE · KEY REQUIRED');
  assert.equal(verdict.settled, true);

  const today = snap({
    stats: FIRMS_STATS,
    row: {
      chip: 'UNAVAILABLE',
      feedState: 'unavailable',
      meta: 'UNAVAILABLE · NASA FIRMS · LIVE · KEY REQUIRED',
      title: FIRMS_TITLE,
    },
  });
  assert.equal(classifyLayer(FIRMS, today, KEYS).settled, false);
  const final = classifyLayer(FIRMS, today, KEYS, { final: true });
  assert.equal(final.status, 'FAILED');
  assert.match(final.note, /key note not clean/);

  const noRow = snap({ stats: FIRMS_STATS });
  assert.equal(classifyLayer(FIRMS, noRow, KEYS).settled, false);

  const keyed = classifyLayer(FIRMS, clean, { ...KEYS, firms: true });
  assert.equal(keyed.status, 'FAILED');
  assert.match(keyed.note, /reports the key set/);
});

test('verdicts: a key note on a layer the plan does not gate, or a refused key', () => {
  const gated = classifyLayer(
    DATA,
    snap({ stats: { count: 0, keyRequired: true } }),
    KEYS,
  );
  assert.equal(gated.status, 'FAILED');
  const refused = classifyLayer(
    DATA,
    snap({ stats: { count: 0, keyRequired: true, keyRejected: true } }),
    KEYS,
  );
  assert.equal(refused.status, 'FAILED');
  assert.match(refused.note, /refused the key/);
  const refusedKeyLayer = classifyLayer(
    FIRMS,
    snap({ stats: { ...FIRMS_STATS, keyRejected: true } }),
    KEYS,
  );
  assert.match(refusedKeyLayer.note, /refused the key/);
});

test('verdicts: configuration, empty feeds, input and hidden layers', () => {
  const config = classifyLayer(
    planFor('osm-places'),
    snap({
      stats: {
        sourceUnavailable: true,
        status: 'unavailable',
        error: 'Needs an operator-configured Overpass server',
      },
    }),
    KEYS,
  );
  assert.equal(config.status, 'NOT CONFIGURED');
  const empty = classifyLayer(
    planFor('weather-cyclones'),
    snap({ stats: { count: 0, lastUpdate: 1795163892026, empty: true } }),
    KEYS,
  );
  assert.equal(empty.status, 'LOADED-EMPTY');
  const input = classifyLayer(
    planFor('directions'),
    snap({ stats: { count: 0, status: 'idle' } }),
    KEYS,
  );
  assert.equal(input.status, 'NEEDS INPUT');
  const hidden = classifyLayer(
    planFor('military-awareness'),
    snap({ stats: { count: 0 } }),
    KEYS,
  );
  assert.equal(hidden.status, 'LOADED');
  const keyEmpty = classifyLayer(
    planFor('ais-live-vessels'),
    snap({ stats: { count: 0, lastUpdate: 1795163892026 } }),
    { ...KEYS, aisstream: true },
  );
  assert.equal(keyEmpty.status, 'LOADED-EMPTY');
});

test('verdicts: errors and loading', () => {
  const failed = classifyLayer(
    planFor('transit'),
    snap({
      stats: { count: 0, error: 'CapMetro feed unavailable', retryInSec: 5 },
    }),
    KEYS,
  );
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.note, 'CapMetro feed unavailable');
  const loading = snap({ stats: { count: 0, loading: true } });
  assert.equal(classifyLayer(DATA, loading, KEYS).settled, false);
  const final = classifyLayer(DATA, loading, KEYS, { final: true });
  assert.equal(final.status, 'FAILED');
  assert.match(final.note, /still loading/);
  const nothing = classifyLayer(DATA, snap({ stats: { count: 0 } }), KEYS, {
    final: true,
  });
  assert.equal(nothing.status, 'FAILED');
  assert.equal(nothing.note, 'no items');
  const refreshError = classifyLayer(
    DATA,
    snap({ stats: { count: 4, managerRefreshError: 'refresh threw' } }),
    KEYS,
  );
  assert.equal(refreshError.status, 'FAILED');
  assert.equal(refreshError.note, 'refresh threw');
});

test('verdicts: a stand-in is named, and a set key must be in use', () => {
  const traffic = planFor('traffic');
  const simulated = snap({
    stats: { count: 889, mode: 'sim' },
    row: {
      chip: 'FALLBACK',
      feedState: 'fallback',
      meta: 'FALLBACK · OpenStreetMap · SIMULATED — add TomTom key for live · Roads: OpenStreetMap',
      title: '',
    },
  });
  assert.equal(
    classifyLayer(traffic, simulated, KEYS).status,
    'LOADED-FALLBACK',
  );
  const keyed = classifyLayer(traffic, simulated, { ...KEYS, tomtom: true });
  assert.equal(keyed.status, 'FAILED');
  assert.match(keyed.note, /key set but not in use/);
  // The stats alone also name a stand-in.
  assert.equal(
    classifyLayer(traffic, snap({ stats: { count: 3, fallback: true } }), KEYS)
      .status,
    'LOADED-FALLBACK',
  );

  const flights = planFor('flights');
  const anon = snap({
    stats: { count: 6112 },
    extra: { keyNotInUse: 'OpenSky answered as anon' },
  });
  assert.equal(classifyLayer(flights, anon, KEYS).status, 'LOADED');
  const flightsKeyed = classifyLayer(flights, anon, { ...KEYS, opensky: true });
  assert.equal(flightsKeyed.status, 'FAILED');
  assert.match(flightsKeyed.note, /OpenSky answered as anon/);
});

test('verdicts: stale and partial feeds', () => {
  assert.equal(
    classifyLayer(DATA, snap({ stats: { count: 12, stale: true } }), KEYS)
      .status,
    'STALE',
  );
  assert.equal(
    classifyLayer(DATA, snap({ stats: { count: 12, partial: true } }), KEYS)
      .status,
    'LOADED-PARTIAL',
  );
  assert.equal(
    classifyLayer(
      DATA,
      snap({
        stats: { count: 12 },
        row: { chip: 'STALE', feedState: 'stale', meta: 'x', title: '' },
      }),
      KEYS,
    ).status,
    'STALE',
  );
});

test("verdicts: the guidance statuses are the app's own", () => {
  assert.deepEqual([...GUIDANCE_STATUSES], [...APP_GUIDANCE_STATUSES]);
});

// ── Q3: the browser flags ─────────────────────────────────────────────────
test('the Mac draws on its GPU; software GL elsewhere or on request', () => {
  const mac = launchArgs({ platform: 'darwin' });
  assert.equal(mac.softwareGl, false);
  assert.ok(mac.args.includes('--use-angle=metal'));
  assert.ok(mac.args.includes('--enable-gpu'));
  assert.equal(
    mac.args.some((arg) => /swiftshader/.test(arg)),
    false,
  );
  assert.ok(mac.args.includes('--lang=en-US'));
  for (const forced of [
    launchArgs({ platform: 'darwin', softwareGl: true }),
    launchArgs({ platform: 'linux' }),
  ]) {
    assert.equal(forced.softwareGl, true);
    assert.ok(forced.args.includes('--use-angle=swiftshader'));
    assert.ok(forced.args.includes('--enable-unsafe-swiftshader'));
    assert.equal(forced.args.includes('--use-angle=metal'), false);
  }
  // The exact lists of the spec (Q3), in order.
  const tail = [
    '--lang=en-US',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ];
  assert.deepEqual(mac.args, [
    '--no-sandbox',
    '--use-angle=metal',
    '--enable-gpu',
    ...tail,
  ]);
  assert.deepEqual(launchArgs({ platform: 'darwin', softwareGl: true }).args, [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    ...tail,
  ]);
});

// ── Q3: the connect path, the key state, visibility and the boot check ────
test('connect: the app page is a local http page with a port, and --url must match it exactly', () => {
  assert.deepEqual(pickAppPage(['http://localhost:5174/?welcome=0']), {
    index: 0,
    origin: 'http://localhost:5174',
  });
  assert.deepEqual(pickAppPage(['about:blank', 'http://127.0.0.1:4321/']), {
    index: 1,
    origin: 'http://127.0.0.1:4321',
  });
  for (const refused of [
    'https://localhost:5174/',
    'file:///Applications/GodsEyeView.app/index.html',
    'devtools://devtools/bundled/inspector.html',
    'about:blank',
    'http://example.com:5174/',
    'http://localhost/',
    'chrome-error://chromewebdata/',
    '',
  ])
    assert.equal(pickAppPage([refused]), null, refused);
  // --url on localhost does not match a 127.0.0.1 page, nor another port.
  assert.equal(
    pickAppPage(['http://127.0.0.1:4321/'], 'http://localhost:4321'),
    null,
  );
  assert.equal(
    pickAppPage(['http://localhost:4322/'], 'http://localhost:4321'),
    null,
  );
  assert.deepEqual(
    pickAppPage(
      ['http://localhost:4322/', 'http://localhost:4321/x'],
      'http://localhost:4321',
    ),
    { index: 1, origin: 'http://localhost:4321' },
  );
  assert.equal(pickAppPage(undefined), null);
});

const fakeJson = (answers) => {
  const asked = [];
  const getJson = async (url) => {
    asked.push(url);
    const path = new URL(url).pathname;
    return Object.hasOwn(answers, path)
      ? { status: 200, body: answers[path] }
      : { status: 404, body: null };
  };
  return { asked, getJson };
};

test('key state: the setup status maps id to set, booleans only', async () => {
  const { asked, getJson } = fakeJson({
    '/api/setup/status': {
      keys: [
        { id: 'firms', set: true },
        { id: 'tomtom', set: false },
        { id: 'mapillary', set: 'yes' },
        { id: 'openai' },
        null,
        { set: true },
      ],
    },
  });
  const state = await readKeys('http://localhost:4323', getJson);
  assert.equal(state.source, 'setup-status');
  assert.equal(state.keys.firms, true);
  assert.equal(state.keys.tomtom, false);
  assert.equal(state.keys.mapillary, null);
  assert.equal(state.keys.openai, null);
  assert.deepEqual(asked, ['http://localhost:4323/api/setup/status']);
  for (const entry of KEY_SETUP_KEYS.filter((item) => !item.hidden))
    assert.ok(Object.hasOwn(state.keys, entry.id), entry.id);
  assert.ok(
    Object.values(state.keys).every(
      (v) => v === null || typeof v === 'boolean',
    ),
  );
});

test('key state: without the setup status, the status routes fill what they know', async () => {
  const { asked, getJson } = fakeJson({
    '/api/firms/status': { hasKey: true },
    '/api/tomtom/status': { hasKey: false },
    '/api/mapillary/status': { configured: true },
    '/api/openai/hud-summary/status': { configured: 'maybe' },
    // /api/vessels/status does not answer
  });
  const state = await readKeys('http://127.0.0.1:4400', getJson);
  assert.equal(state.source, 'status-routes');
  assert.equal(state.keys.firms, true);
  assert.equal(state.keys.tomtom, false);
  assert.equal(state.keys.mapillary, true);
  assert.equal(state.keys.openai, null);
  assert.equal(state.keys.aisstream, null);
  assert.ok(asked.every((url) => url.startsWith('http://127.0.0.1:4400/')));
});

/** A fake page: each evaluate takes the next answer ('hang' never returns). */
function fakePage(answers) {
  const queue = [...answers];
  const page = {
    fronted: 0,
    evaluated: 0,
    async evaluate() {
      page.evaluated += 1;
      const next = queue.length ? queue.shift() : 'hang';
      if (next === 'hang') return new Promise(() => {});
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next() : next;
    },
    async bringToFront() {
      page.fronted += 1;
    },
  };
  return page;
}
const FAST = { waitMs: 0, evalMs: 50 };

test('visibility: visible, hidden after one bring-to-front, or unreadable', async () => {
  assert.deepEqual(await ensureVisible(fakePage(['visible']), FAST), {
    state: 'visible',
  });
  const hidden = fakePage(['hidden', 'hidden']);
  assert.deepEqual(await ensureVisible(hidden, FAST), { state: 'hidden' });
  assert.equal(hidden.fronted, 1);
  const raised = fakePage(['hidden', 'visible']);
  assert.deepEqual(await ensureVisible(raised, FAST), { state: 'visible' });
  const crashed = fakePage([new Error('Target closed')]);
  const gone = await ensureVisible(crashed, FAST);
  assert.equal(gone.state, 'unreadable');
  assert.match(gone.reason, /Target closed/);
  assert.equal(crashed.fronted, 0);
  const frozen = await ensureVisible(fakePage(['hang']), FAST);
  assert.equal(frozen.state, 'unreadable');
  assert.match(frozen.reason, /page unresponsive \(50 ms\)/);
});

const BOOT_TIMING = {
  settleMs: 0,
  visibility: FAST,
  renderErrorsMs: 50,
};
const fakeSession = (page, over = {}) => ({
  page,
  origin: ORIGIN_Q3,
  softwareGl: false,
  bootSeconds: 4,
  events: [],
  ...over,
});
const ORIGIN_Q3 = 'http://localhost:4323';
const painted = {
  painted: true,
  width: 1440,
  height: 900,
  renderer: 'ANGLE Metal Renderer',
  camera: { lat: 0 },
};

test('boot: a crashed or frozen page is a failed boot, not a hidden window', async () => {
  for (const answer of [new Error('Target closed'), 'hang']) {
    const result = await bootCheck(fakeSession(fakePage([answer])), {
      timing: BOOT_TIMING,
      locked: false,
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /^page unresponsive at boot: /);
  }
  // A locked screen does not excuse a page that does not answer.
  const locked = await bootCheck(fakeSession(fakePage(['hang'])), {
    timing: BOOT_TIMING,
    locked: true,
  });
  assert.match(locked.error, /page unresponsive at boot/);
  // A failed lang read is the same failure, not a skipped check.
  const lang = await bootCheck(
    fakeSession(
      fakePage(['visible', new Error('Execution context was destroyed')]),
    ),
    { timing: BOOT_TIMING },
  );
  assert.match(lang.error, /page unresponsive at boot: Execution context/);
  assert.equal(lang.ok, false);
});

test('boot: a page that answers hidden, or a locked screen, cannot be measured (exit 2)', async () => {
  await assert.rejects(
    bootCheck(fakeSession(fakePage(['hidden', 'hidden'])), {
      timing: BOOT_TIMING,
      locked: false,
    }),
    (error) =>
      error instanceof HarnessExit &&
      error.exitCode === EXIT.INVALID &&
      /window is hidden/.test(error.message),
  );
  await assert.rejects(
    bootCheck(fakeSession(fakePage(['hidden', 'hidden'])), {
      timing: BOOT_TIMING,
      locked: true,
    }),
    /the screen is locked: a window cannot be measured/,
  );
  // The app never became ready behind a locked screen: exit 2 as well.
  await assert.rejects(
    bootCheck(fakeSession(fakePage(['visible']), { bootError: 'timeout' }), {
      timing: BOOT_TIMING,
      locked: true,
    }),
    (error) =>
      error instanceof HarnessExit && /screen is locked/.test(error.message),
  );
  // ...and behind a hidden window.
  await assert.rejects(
    bootCheck(
      fakeSession(fakePage(['hidden', 'hidden']), { bootError: 'timeout' }),
      {
        timing: BOOT_TIMING,
        locked: false,
      },
    ),
    /window is hidden/,
  );
});

test('boot: an app that never became ready fails, and a hung page does not hold the run', async () => {
  const started = Date.now();
  const result = await bootCheck(
    fakeSession(fakePage(['visible', 'hang']), {
      bootError: 'Waiting failed: 120000ms exceeded',
    }),
    { timing: BOOT_TIMING, locked: false },
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /the app did not become ready: Waiting failed/);
  assert.deepEqual(result.renderErrors, []);
  assert.ok(Date.now() - started < 5000);
});

test('boot: a clean boot passes; ignored events are counted, not kept', async () => {
  const ignored = {
    t: 1,
    kind: 'requestfailed',
    text: 'net::ERR_ABORTED',
    url: `${ORIGIN_Q3}/api/google/tiles-token`,
  };
  const clean = await bootCheck(
    fakeSession(fakePage(['visible', 'en', painted, []]), {
      events: [ignored],
    }),
    { timing: BOOT_TIMING, keys: {} },
  );
  assert.equal(clean.ok, true, clean.error);
  assert.equal(clean.painted, true);
  assert.equal(clean.renderer, 'ANGLE Metal Renderer');
  assert.deepEqual(clean.events, []);
  assert.deepEqual(clean.counts, { ignored: 1 });
  assert.equal(clean.errors, 0);
  assert.equal(clean.mark, 1);

  const failing = await bootCheck(
    fakeSession(fakePage(['visible', 'en', painted, []]), {
      events: [ignored, { t: 2, kind: 'pageerror', text: 'TypeError: x' }],
    }),
    { timing: BOOT_TIMING, keys: {} },
  );
  assert.equal(failing.ok, false);
  assert.equal(failing.events.length, 1);
  assert.equal(failing.events[0].verdict, 'fail');
  assert.equal(failing.errors, 1);
  assert.deepEqual(failing.counts, { ignored: 1, fail: 1 });

  const noFrame = await bootCheck(
    fakeSession(
      fakePage(['visible', 'en', { ...painted, painted: false }, []]),
    ),
    { timing: BOOT_TIMING, locked: false },
  );
  assert.equal(noFrame.ok, false);
  assert.equal(noFrame.painted, false);
  await assert.rejects(
    bootCheck(
      fakeSession(fakePage(['visible', 'en', { ...painted, painted: false }])),
      { timing: BOOT_TIMING, locked: true },
    ),
    /screen is locked/,
  );
  await assert.rejects(
    bootCheck(fakeSession(fakePage(['visible', 'de'])), {
      timing: BOOT_TIMING,
    }),
    /start the app in English/,
  );
});

test('events: each text and URL is scrubbed, then cut', () => {
  const handlers = {};
  const page = { on: (name, fn) => (handlers[name] = fn) };
  const events = watchEvents(page, ORIGIN_Q3, Date.now());
  handlers.console({
    type: () => 'error',
    text: () => `upstream ?app_key=FAKEAPPKEY12345 ${'x'.repeat(50_000)}`,
    location: () => ({ url: `${ORIGIN_Q3}/src/a.js?token=FAKETOKEN1` }),
  });
  handlers.console({
    type: () => 'log',
    text: () => 'ignored',
    location: () => ({}),
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'console.error');
  assert.ok(events[0].text.length <= EVENT_TEXT_LIMIT);
  assert.equal(events[0].text.includes('FAKEAPPKEY12345'), false);
  assert.equal(events[0].url.includes('FAKETOKEN1'), false);
});

// ── Q2: console and network ───────────────────────────────────────────────
const ORIGIN = 'http://localhost:4173';
const ctx = (over = {}) => ({
  origin: ORIGIN,
  layerId: null,
  step: null,
  softwareGl: false,
  keys: { openai: false, gemini: false, 'cesium-ion': false },
  ...over,
});
const failedLoad = (status) =>
  `Failed to load resource: the server responded with a status of ${status}`;

test('console: the keyless-globe warning fails', () => {
  const verdict = classifyEvent(
    {
      kind: 'console.warn',
      text: '[Init] Google 3D Tiles unavailable, using the keyless globe: Error: Google 3D tokens are not offered',
      url: `${ORIGIN}/src/app/scene.js`,
    },
    ctx(),
  );
  assert.equal(verdict.verdict, 'fail');
});

test('console: a same-origin 503 fails, a rail optional pack only while rail is on', () => {
  assert.equal(
    classifyEvent(
      {
        kind: 'console.error',
        text: `${failedLoad(503)} (Service Unavailable)`,
        url: `${ORIGIN}/api/firms`,
      },
      ctx({ layerId: 'local-firms' }),
    ).verdict,
    'fail',
  );
  const rail = {
    kind: 'console.error',
    text: `${failedLoad(404)} (Not Found)`,
    url: `${ORIGIN}/api/rail/paths/fintraffic-vr`,
  };
  assert.deepEqual(classifyEvent(rail, ctx({ layerId: 'rail' })), {
    verdict: 'allowed',
    rule: 'rail-optional-pack',
  });
  assert.equal(
    classifyEvent(rail, ctx({ layerId: 'flights' })).verdict,
    'fail',
  );
});

test('console: terrain refusals are their own class', () => {
  const at = `${ORIGIN}/api/terrain/heights?points=1,2;3,4`;
  const event = (status, text) => ({
    kind: 'console.error',
    text: `${failedLoad(status)} (${text})`,
    url: at,
  });
  assert.equal(
    classifyEvent(event(429, 'Too Many Requests'), ctx({ layerId: 'cctv' }))
      .verdict,
    'terrain',
  );
  assert.equal(
    classifyEvent(event(502, 'Bad Gateway'), ctx({ layerId: 'cctv' })).verdict,
    'terrain',
  );
  assert.equal(
    classifyEvent(event(500, 'Internal Server Error'), ctx({ layerId: 'cctv' }))
      .verdict,
    'fail',
  );
  assert.equal(
    classifyEvent(
      {
        kind: 'console.error',
        text: `${failedLoad(429)} (Too Many Requests)`,
        url: 'https://terrain.reearth.land/cesium-mesh/ellipsoid/3/1/2.terrain',
      },
      ctx({ layerId: 'cctv' }),
    ).verdict,
    'third-party',
  );
});

test('network: a set key refused by its provider fails; other answers are judged by their console line', () => {
  const refused = {
    kind: 'response',
    status: 401,
    url: 'https://api.cesium.com/v1/assets/2/endpoint',
  };
  assert.deepEqual(
    classifyEvent(refused, ctx({ keys: { 'cesium-ion': true } })),
    { verdict: 'fail', rule: 'key-refused:cesium-ion' },
  );
  assert.equal(
    classifyEvent(refused, ctx({ keys: { 'cesium-ion': false } })).verdict,
    'ignored',
  );
  assert.equal(
    classifyEvent(
      { kind: 'response', status: 503, url: `${ORIGIN}/api/firms` },
      ctx(),
    ).verdict,
    'ignored',
  );
  assert.deepEqual(KEY_HOSTS['cesium-ion'], [
    'api.cesium.com',
    'assets.ion.cesium.com',
  ]);
});

test('console: the story iframe advisory only while the story layer is on', () => {
  const advisory = {
    kind: 'console.warn',
    text: "Allow attribute will take precedence over 'allowfullscreen'.",
    url: `${ORIGIN}/`,
  };
  assert.equal(
    classifyEvent(advisory, ctx({ layerId: 'bhote-koshi-2026' })).verdict,
    'allowed',
  );
  assert.equal(classifyEvent(advisory, ctx()).verdict, 'fail');
  const embed = {
    kind: 'console.error',
    text: 'something inside the player',
    url: 'https://www.youtube-nocookie.com/embed/x',
  };
  assert.equal(
    classifyEvent(embed, ctx({ layerId: 'bhote-koshi-2026' })).verdict,
    'allowed',
  );
  assert.equal(classifyEvent(embed, ctx()).verdict, 'fail');
});

test('console: software GL notices only under software GL; the dev client always', () => {
  const texts = [
    '[]Automatic fallback to software WebGL has been deprecated. Please use the --enable-unsafe-swiftshader flag to opt in to lower security guarantees for trusted content.',
    '[.WebGL-0x1040a337c00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels',
  ];
  for (const text of texts) {
    const event = { kind: 'console.warn', text, url: `${ORIGIN}/` };
    assert.equal(
      classifyEvent(event, ctx({ softwareGl: true })).verdict,
      'allowed',
    );
    assert.equal(
      classifyEvent(event, ctx({ softwareGl: false })).verdict,
      'fail',
    );
  }
  assert.equal(
    classifyEvent(
      {
        kind: 'console.error',
        text: 'WebSocket connection failed',
        url: `${ORIGIN}/@vite/client`,
      },
      ctx(),
    ).verdict,
    'allowed',
  );
});

test('network: aborted requests are ignored, other same-origin failures fail', () => {
  assert.equal(
    classifyEvent(
      {
        kind: 'requestfailed',
        text: 'net::ERR_ABORTED',
        url: `${ORIGIN}/api/google/tiles-token`,
      },
      ctx(),
    ).verdict,
    'ignored',
  );
  assert.equal(
    classifyEvent(
      {
        kind: 'requestfailed',
        text: 'net::ERR_CONNECTION_REFUSED',
        url: `${ORIGIN}/api/flights`,
      },
      ctx(),
    ).verdict,
    'fail',
  );
  assert.equal(
    classifyEvent(
      {
        kind: 'requestfailed',
        text: 'net::ERR_CONNECTION_REFUSED',
        url: 'https://tile.example.org/1/2/3.png',
      },
      ctx(),
    ).verdict,
    'third-party',
  );
});

test('console: the keyless voice token line only on a press, only without the key', () => {
  const token = {
    kind: 'console.error',
    text: `${failedLoad(503)} (Service Unavailable)`,
    url: `${ORIGIN}/api/realtime/token?tier=standard`,
  };
  assert.deepEqual(classifyEvent(token, ctx({ step: 'voice' })), {
    verdict: 'allowed',
    rule: 'voice-token-keyless',
  });
  assert.equal(classifyEvent(token, ctx({ step: null })).verdict, 'fail');
  assert.equal(
    classifyEvent(
      token,
      ctx({ step: 'voice', keys: { openai: true, gemini: false } }),
    ).verdict,
    'fail',
  );
  const gemini = { ...token, url: `${ORIGIN}/api/gemini/token` };
  assert.equal(
    classifyEvent(
      gemini,
      ctx({ step: 'voice', keys: { openai: true, gemini: false } }),
    ).verdict,
    'allowed',
  );
  const chat = { ...token, url: `${ORIGIN}/api/openai/chat` };
  assert.equal(classifyEvent(chat, ctx({ step: 'chat' })).verdict, 'allowed');
});

test('console: a page error fails in every context', () => {
  const error = { kind: 'pageerror', text: 'TypeError: x' };
  for (const context of [
    ctx(),
    ctx({ layerId: 'rail' }),
    ctx({ layerId: 'bhote-koshi-2026', softwareGl: true, step: 'voice' }),
  ]) {
    assert.equal(classifyEvent(error, context).verdict, 'fail');
  }
});

test('every allowlist entry says why', () => {
  for (const entry of [...CONSOLE_ALLOWLIST, ...SERVER_LOG_ALLOWLIST]) {
    assert.equal(typeof entry.id, 'string');
    assert.ok(entry.why && entry.why.trim().length > 0, entry.id);
    assert.equal(typeof entry.test, 'function', entry.id);
  }
  for (const entry of CONSOLE_ALLOWLIST)
    assert.ok(Array.isArray(entry.kinds) && entry.kinds.length > 0, entry.id);
  assert.deepEqual(
    SERVER_LOG_ALLOWLIST.map((entry) => entry.id),
    ['cctv-catalog-cap'],
  );
});

// ── Q2: server lines ──────────────────────────────────────────────────────
const PACKS = [
  { pack: 'tarktee', title: 'Tarktee' },
  { pack: 'taiwan', title: 'Taiwan' },
  { pack: 'world-cameras', title: 'World cameras' },
  { pack: 'kingcounty', title: 'King County' },
];
const TARKTEE =
  '[CCTV] Tarktee DATEX download error: The operation was aborted due to timeout';
const CAP =
  '[CCTV] source catalog exceeds cap 7350; shared round-robin across packs';
const TRANSIT =
  '[transit-proxy] capmetro-austin unavailable: upstream redirect left https://data.texas.gov — next attempt in 5s';
const TERRAIN =
  '[terrain-heights-proxy] refresh incomplete (HTTP 429; pausing upstream for 60 s) — serving stale points when available';
const DEPRECATION = '(node:123) [DEP0040] DeprecationWarning: x';
// server/providers/space/launch-library.js, seen live 2026-11-21 (LL2 answered 502).
const LAUNCHES =
  '[launch-library-proxy] refresh failed (HTTP 502) — serving stale cache';
// The camera server's own note (server/providers/cctv/ottawa.js, console.log).
const OTTAWA = '[CCTV] Ottawa cameras off: OTTAWA_CAMERA_CERTIFICATE not set';

test('server lines: each provider line is placed with its item', () => {
  assert.equal(logOwner(TARKTEE, PACKS), 'pack:tarktee');
  assert.equal(
    logOwner(
      '[CCTV] Taiwan Freeway camera download failed (fetch failed); using 600 Highway Bureau cameras as fallback, next attempt in 1 h',
      PACKS,
    ),
    'pack:taiwan',
  );
  assert.equal(
    logOwner('[CCTV] World camera catalog unavailable: x', PACKS),
    'pack:world-cameras',
  );
  assert.equal(
    logOwner('[CCTV] King County camera download failed: 503', PACKS),
    'pack:kingcounty',
  );
  assert.equal(logOwner(CAP, PACKS), null);
  assert.equal(logOwner('[CCTV] Unknown provider cameras failed', PACKS), null);
  assert.equal(logOwner(TRANSIT, PACKS), 'layer:transit');
  assert.equal(logOwner('[rail-proxy] x failed', PACKS), 'layer:rail');
  assert.equal(
    logOwner('[firms-proxy] mapkey status failed', PACKS),
    'layer:local-firms',
  );
  assert.equal(
    logOwner('[AISStream] socket closed', PACKS),
    'layer:ais-live-vessels',
  );
  assert.equal(logOwner(TERRAIN, PACKS), 'terrain-backfill');
  // The Launch Library proxy serves only the rocket-launches layer.
  assert.equal(logOwner(LAUNCHES, PACKS), 'layer:rocket-launches');
  assert.equal(logOwner(DEPRECATION, PACKS), null);
  // An id with a dash also matches with a space, and the longest id wins.
  assert.equal(
    logOwner('[CCTV] World cameras refreshed late', [
      { pack: 'world', title: 'World' },
      { pack: 'world-cameras', title: 'World cameras' },
    ]),
    'pack:world-cameras',
  );
});

test('server lines: a blank line says nothing, in either mode', () => {
  for (const combined of [false, true])
    for (const line of [
      '',
      '   ',
      '\u001b[31m\u001b[0m',
      '2026-11-20T10:00:00.000Z err ',
    ])
      assert.deepEqual(
        classifyServerLine(line, {
          packs: [],
          items: new Map(),
          tolerated: new Set(),
          combined,
        }),
        { verdict: 'info', rule: null, owner: null },
        JSON.stringify(line),
      );
});

test('server lines: stderr is strict', () => {
  const packs = [...PACKS, { pack: 'ottawa', title: 'Ottawa' }];
  const context = (items = [], tolerated = []) => ({
    packs,
    items: new Map(items),
    tolerated: new Set(tolerated),
    combined: false,
  });
  assert.deepEqual(classifyServerLine(CAP, context()), {
    verdict: 'allowed',
    rule: 'cctv-catalog-cap',
    owner: null,
  });
  assert.equal(
    classifyServerLine(TARKTEE, context([['pack:tarktee', 'TOLERATED']]))
      .verdict,
    'explained',
  );
  assert.equal(
    classifyServerLine(TARKTEE, context([['pack:tarktee', 'LIVE']])).verdict,
    'fail',
  );
  assert.equal(
    classifyServerLine(
      TARKTEE,
      context([['pack:tarktee', 'LIVE']], ['pack:tarktee']),
    ).verdict,
    'explained',
  );
  assert.deepEqual(
    classifyServerLine(OTTAWA, context([['pack:ottawa', 'KEY NOT SET']])),
    { verdict: 'allowed', rule: 'key-note', owner: 'pack:ottawa' },
  );
  assert.equal(
    classifyServerLine(TRANSIT, context([['layer:transit', 'FAILED']])).verdict,
    'explained',
  );
  assert.equal(
    classifyServerLine(TRANSIT, context([['layer:transit', 'LOADED']])).verdict,
    'fail',
  );
  // The layer's own STALE row already shows the provider failure.
  assert.equal(
    classifyServerLine(LAUNCHES, context([['layer:rocket-launches', 'STALE']]))
      .verdict,
    'explained',
  );
  assert.equal(
    classifyServerLine(LAUNCHES, context([['layer:rocket-launches', 'LOADED']]))
      .verdict,
    'fail',
  );
  // A layer's status is the worst of its views.
  assert.equal(
    classifyServerLine(
      TRANSIT,
      context([
        ['layer:transit@helsinki', 'LOADED'],
        ['layer:transit@austin', 'FAILED'],
      ]),
    ).verdict,
    'explained',
  );
  assert.equal(
    classifyServerLine(TERRAIN, context([['terrain-backfill', 'TOLERATED']]))
      .verdict,
    'explained',
  );
  assert.equal(classifyServerLine(TERRAIN, context()).verdict, 'fail');
  assert.equal(classifyServerLine(DEPRECATION, context()).verdict, 'fail');
  // Time and colour codes are taken off first.
  assert.equal(
    classifyServerLine(
      `2026-11-20T10:00:00.000Z \u001b[33m${CAP}\u001b[39m`,
      context(),
    ).verdict,
    'allowed',
  );
});

// The camera server's real "key not set" notes, read from its source so this
// test breaks when the server's wording changes (no network, no server).
const SERVER_KEY_NOTE_FILES = [
  ['ottawa', '../server/providers/cctv/ottawa.js', 'OTTAWA_CAMERA_CERTIFICATE'],
  ['ontario', '../server/providers/cctv/sources.js', 'ONTARIO_511_API_KEY'],
  ['ohio', '../server/providers/cctv/ohgo.js', 'OHGO_API_KEY'],
];
// The pack ids and titles of server/providers/cctv/catalog.js.
const REAL_PACKS = [
  ['austin', 'Austin, Texas'],
  ['caltrans', 'California (Caltrans)'],
  ['tfl', 'London (TfL JamCams)'],
  ['ontario', 'Ontario 511'],
  ['fintraffic', 'Finland (Fintraffic)'],
  ['drivebc', 'British Columbia (DriveBC)'],
  ['ottawa', 'Ottawa'],
  ['txdot', 'Texas (TxDOT)'],
  ['tallinn', 'Tallinn'],
  ['tarktee', 'Estonia (Tarktee)'],
  ['warendorf', 'Warendorf'],
  ['nsw', 'New South Wales'],
  ['calgary', 'Calgary'],
  ['catalonia', 'Catalonia'],
  ['iceland', 'Iceland'],
  ['hk', 'Hong Kong'],
  ['deldot', 'Delaware (DelDOT)'],
  ['kingcounty', 'King County, Washington'],
  ['wsdot', 'Washington State (WSDOT)'],
  ['vegvesen', 'Norway (Statens vegvesen)'],
  ['nyc', 'New York City'],
  ['toronto', 'Toronto'],
  ['lithuania', 'Lithuania'],
  ['florida', 'Florida (FL511)'],
  ['taiwan', 'Taiwan'],
  ['houston', 'Houston'],
  ['quebec', 'Québec'],
  ['world-cameras', 'Oregon and Japan (World)'],
  ['a22', 'Brenner motorway (A22)'],
  ['ohio', 'Ohio (OHGO)'],
].map(([pack, title]) => ({ pack, title }));

test("server lines: the camera server's own key notes are read as key notes", () => {
  assert.equal(
    OTTAWA,
    '[CCTV] Ottawa cameras off: OTTAWA_CAMERA_CERTIFICATE not set',
  );
  const notes = [];
  for (const [pack, file, env] of SERVER_KEY_NOTE_FILES) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const found = [
      ...source.matchAll(
        /'(\[CCTV\] [^'\n]* cameras off: [A-Z0-9_]+ not set)'/g,
      ),
    ].map((match) => match[1]);
    assert.equal(found.length, 1, `${file} logs one key note`);
    assert.ok(found[0].includes(env), `${file} names ${env}`);
    notes.push([pack, found[0]]);
  }
  assert.equal(notes.find(([pack]) => pack === 'ottawa')[1], OTTAWA);
  const context = (status, combined = false) => ({
    packs: REAL_PACKS,
    items: new Map(REAL_PACKS.map((row) => [`pack:${row.pack}`, 'LIVE'])).set(
      ...status,
    ),
    tolerated: new Set(),
    combined,
  });
  for (const [pack, line] of notes) {
    assert.equal(logOwner(line, REAL_PACKS), `pack:${pack}`, line);
    // As a warning in a stderr file (either console level passes, R7).
    assert.deepEqual(
      classifyServerLine(line, context([`pack:${pack}`, 'KEY NOT SET'])),
      { verdict: 'allowed', rule: 'key-note', owner: `pack:${pack}` },
      line,
    );
    // The server prints it with console.log: information in a file with both streams.
    for (const prefixed of [
      `2026-11-21T10:00:00.000Z out ${line}`,
      `2026-11-21T10:00:00.000Z ${line}`,
    ])
      assert.equal(
        classifyServerLine(
          prefixed,
          context([`pack:${pack}`, 'KEY NOT SET'], true),
        ).verdict,
        'info',
        prefixed,
      );
    // A key note from a pack whose key is set is not excused.
    assert.equal(
      classifyServerLine(line, context([`pack:${pack}`, 'LIVE'])).verdict,
      'fail',
      line,
    );
  }
  const out = stdoutNotes(notes.map(([, line]) => line).join('\n'));
  assert.deepEqual(
    out.keyNotes.map((entry) => entry.line),
    notes.map(([, line]) => line),
  );
  assert.equal(out.hints.length, 0);
});

test('server lines: a file with both streams is read by keyword', () => {
  const context = {
    packs: PACKS,
    items: new Map(),
    tolerated: new Set(),
    combined: true,
  };
  assert.equal(
    classifyServerLine(
      '2026-11-20T10:00:00.000Z [CCTV] Loaded TxDOT camera sources: 567 online across AUS,SAT (using nearest 500)',
      context,
    ).verdict,
    'info',
  );
  assert.equal(
    classifyServerLine(
      '2026-11-20T10:00:00.000Z [AISStream] Invalid AISSTREAM_BOUNDING_BOXES; using default.',
      context,
    ).verdict,
    'fail',
  );
  assert.equal(
    classifyServerLine('2026-11-20T10:00:00.000Z err [x] anything', context)
      .verdict,
    'fail',
  );
  assert.equal(
    classifyServerLine(
      '2026-11-20T10:00:00.000Z out [x] error words here',
      context,
    ).verdict,
    'info',
  );
  assert.equal(LOG_HINT_PATTERN.test('567 online'), false);
  assert.deepEqual(stripLogLine('2026-11-20T10:00:00.000Z err [x] anything'), {
    text: '[x] anything',
    marker: 'err',
    timed: true,
  });
  assert.equal(
    RESTART_PATTERN.test('[vite] .env changed, restarting server...'),
    true,
  );
  assert.equal(RESTART_PATTERN.test('[CCTV] Loaded 12 cameras'), false);
  assert.equal(LOG_HINT_PATTERN.test('upstream HTTP 503 again'), true);
});

test('server lines: the camera frame information lines stay information in a file with both streams', () => {
  // The frame broker prints them with console.log only (the web run had them
  // on stdout, which is never judged); the app's server.log has no markers.
  const calls = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  for (const name of Object.keys(saved))
    console[name] = (line) => calls.push([name, String(line)]);
  try {
    const frameLog = createFrameFailureLog({ burst: 1 });
    frameLog.note({
      cameraId: 'cat-sct-sc29',
      pack: 'catalonia',
      reason: 'timeout',
      failures: 1,
    });
    frameLog.note({
      cameraId: 'cat-sct-sc30',
      pack: 'catalonia',
      reason: 'timeout',
      failures: 1,
    });
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(
    calls.map(([name]) => name),
    ['log', 'log'],
  );
  const packs = [...PACKS, { pack: 'catalonia', title: 'Catalonia' }];
  const items = new Map([['pack:catalonia', 'LIVE']]);
  const mixed = { packs, items, tolerated: new Set(), combined: true };
  for (const [, line] of calls) {
    assert.match(line, /^\[CCTV\] /);
    assert.equal(LOG_HINT_PATTERN.test(line), true);
    assert.equal(
      classifyServerLine(`2026-11-21T09:43:30.242Z ${line}`, mixed).verdict,
      'info',
    );
    // A line marked as error output, or one in the stderr file, is still judged.
    assert.equal(
      classifyServerLine(`2026-11-21T09:43:30.242Z err ${line}`, mixed).verdict,
      'fail',
    );
    assert.equal(
      classifyServerLine(line, { packs, items, tolerated: new Set() }).verdict,
      'fail',
    );
  }
  // Other keyword lines of the same pack still fail in a file with both streams.
  assert.equal(
    classifyServerLine(
      '2026-11-21T09:43:30.242Z [CCTV] Catalonia camera list download failed (timeout)',
      mixed,
    ).verdict,
    'fail',
  );
});

// ── Q2: the scrub ─────────────────────────────────────────────────────────
const FAKE_VALUES = [
  'FAKEAPPKEY12345',
  'FAKECERT12345',
  '11111111-2222-3333-4444-555555555555',
  'FAKEOHGOKEY12345',
  'FAKEOHGOKEY67890',
  'FAKEBEARER12345',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  'FAKESUB12345',
  'FAKETOMTOM12345',
  'FAKENEWSKEY12345',
  'cccccccc-dddd-eeee-ffff-000000000000',
  'dddddddddddddddddddddddddddddddd',
];
const MORE_FAKE_VALUES = [
  'FAKEQUOTED1',
  'FAKEQUOTED2',
  'FAKEHEADER3',
  'FAKEHEADER4',
  'FAKEHEADER5',
  'FAKEENV7',
  'FAKE19',
  'FAKEPASS23',
];
const SAMPLE_ID = 'txdot-aus-TFAtMSBAIEJvd21hbiBBdmUgKDI2MDApIDU1';

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value instanceof Map)
    for (const [k, v] of value) strings(v, strings(k, out));
  else if (value instanceof Set) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

test('nothing that looks like a key survives the scrub', () => {
  const report = {
    label: 'dev',
    layers: [
      {
        id: 'cctv',
        status: 'FAILED',
        note: 'tfl https://api.tfl.gov.uk/Place/Type/JamCam?app_key=FAKEAPPKEY12345 failed',
        url: 'https://traffic.ottawa.ca/camera?id=1&certificate=FAKECERT12345',
      },
    ],
    cameras: {
      groups: [
        {
          pack: 'austin',
          sampleId: SAMPLE_ID,
          note: 'wsdot https://wsdot.wa.gov/x?AccessCode=11111111-2222-3333-4444-555555555555 then ?api-key=FAKEOHGOKEY12345',
        },
      ],
    },
    serverLog: {
      stderr: [
        {
          line: 'request with Authorization: APIKEY FAKEOHGOKEY67890',
          count: 1,
        },
        { line: 'upstream said Bearer FAKEBEARER12345 was bad', count: 2 },
        {
          line: 'firms ?MAP_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa and https://firms.modaps.eosdis.nasa.gov/api/area/csv/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/VIIRS_NOAA20_NRT/world/2',
          count: 1,
        },
        {
          line: 'tomtom ?subscription-key=FAKESUB12345&key=FAKETOMTOM12345 body {"x-api-key":"FAKENEWSKEY12345"}',
          count: 1,
        },
        {
          line: 'lease cccccccc-dddd-eeee-ffff-000000000000 hash dddddddddddddddddddddddddddddddd',
          count: 1,
        },
      ],
    },
    hints: new Map([['monitor', 'monitor=1 port=4173']]),
    tolerated: new Set(['pack:tarktee']),
    // Spellings outside tonight's four key forms (review, batch 1).
    more: [
      'api_key="FAKEQUOTED1"',
      "certificate='FAKEQUOTED2'",
      '{"authorization":"FAKEHEADER3"}',
      'x-api-key: FAKEHEADER4',
      'AccessCode: FAKEHEADER5',
      'TFL_APP_KEY: FAKEENV7',
      'key = FAKE19',
      'https://user:FAKEPASS23@host/path',
    ],
  };
  const scrubbed = scrubReport(report);
  const json = JSON.stringify(scrubbed);
  const all = strings(scrubbed).join('\n');
  // The table and the morning report, from the scrubbed copy and (they
  // scrub again themselves) from the raw report.
  const rendered = {
    table: renderTable(scrubbed),
    markdown: renderMarkdown(scrubbed),
    'raw table': renderTable(report),
    'raw markdown': renderMarkdown(report),
  };
  for (const value of [...FAKE_VALUES, ...MORE_FAKE_VALUES]) {
    assert.equal(json.includes(value), false, `JSON keeps ${value}`);
    assert.equal(all.includes(value), false, `a string keeps ${value}`);
    for (const [name, text] of Object.entries(rendered))
      assert.equal(text.includes(value), false, `the ${name} keeps ${value}`);
  }
  // The renderers really print the notes and the log lines (masked).
  assert.match(rendered.table, /app_key=REDACTED/);
  assert.match(rendered.markdown, /Authorization: REDACTED/);
  assert.ok(rendered.table.includes(SAMPLE_ID), 'the sample id is readable');
  assert.equal(scrubbed.cameras.groups[0].sampleId, SAMPLE_ID);
  // A Map is saved as a plain object and a Set as an array (JSON writes {}).
  assert.equal(scrubbed.hints.monitor, 'monitor=1 port=4173');
  assert.deepEqual(scrubbed.tolerated, ['pack:tarktee']);
  assert.match(json, /"hints":\{"monitor":"monitor=1 port=4173"\}/);
  // A note that says a key is absent stays readable.
  assert.equal(scrub('Mapillary key: not set'), 'Mapillary key: not set');
  assert.equal(
    scrub('pack:tarktee layer:rail@austin'),
    'pack:tarktee layer:rail@austin',
  );
  // Bounded work on a long run of JWT starts.
  const started = Date.now();
  scrubText('eyJ'.repeat(66_666));
  assert.ok(Date.now() - started < 1000, 'the JWT rule is not quadratic');
  // The source is not changed.
  assert.match(report.layers[0].note, /FAKEAPPKEY12345/);
  // Each form on its own.
  assert.equal(scrub('?app_key=FAKE1&x=1'), '?app_key=REDACTED&x=1');
  assert.equal(scrub('Authorization: APIKEY FAKE2'), 'Authorization: REDACTED');
  assert.equal(scrub('Bearer FAKE3 tail'), 'Bearer REDACTED tail');
  assert.equal(
    scrub("{'subscription-key': 'FAKE4'}"),
    "{'subscription-key': 'REDACTED'}",
  );
  assert.equal(scrub('/api/area/csv/FAKE5/x'), '/api/area/csv/REDACTED/x');
  assert.equal(scrub('monitor=1 port=4173'), 'monitor=1 port=4173');
  assert.equal(
    scrubText('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl end'),
    'token REDACTED end',
  );
  assert.equal(scrubText(SAMPLE_ID), SAMPLE_ID);
});

test('excerpts of server output are cut after scrubbing', () => {
  const long = `${'x'.repeat(300)} key=FAKE6`;
  const scrubbed = scrubReport({ serverLog: { stderr: [{ excerpt: long }] } });
  assert.ok(scrubbed.serverLog.stderr[0].excerpt.length <= 200);
  assert.equal(scrubbed.serverLog.stderr[0].excerpt.includes('FAKE6'), false);
});

// ── Q5: camera samples, frames and pack verdicts ──────────────────────────
function cam(id, pack, sourceKind, feedType = 'image', extra = {}) {
  return { id, pack, sourceKind, feedType, provider: pack, ...extra };
}
const CAMERA_SOURCES = [
  ...['354', '12', '90', '7', '1001'].map((id) =>
    cam(id, 'austin', 'austin-open-data', 'image', { frameRefreshMs: 10_000 }),
  ),
  ...['n1', 'n2', 'n3'].map((id) => cam(id, 'nsw', 'nsw-livetraffic')),
  cam('a', 'vegvesen', 'vegvesen-datex', 'image'),
  cam('b', 'vegvesen', 'vegvesen-datex', 'image'),
  cam('c', 'vegvesen', 'vegvesen-datex', 'hls'),
  cam('d', 'vegvesen', 'vegvesen-datex', 'hls'),
  cam('w1', 'warendorf', 'municipal-webcam'),
];
const samplesOf = (groups, pack) =>
  groups
    .filter((group) => group.pack === pack)
    .flatMap((group) => group.samples);

test('cameras: two samples per group, one per feed type first, one NSW request', () => {
  const now = 1_800_000_000_000;
  const groups = pickCameras(CAMERA_SOURCES, { now });
  assert.deepEqual(
    samplesOf(groups, 'austin').map((sample) => sample.id),
    ['7', '90'],
  );
  assert.equal(samplesOf(groups, 'nsw').length, 1);
  assert.deepEqual(
    samplesOf(groups, 'vegvesen')
      .map((sample) => sample.feedType)
      .sort(),
    ['hls', 'image'],
  );
  assert.equal(samplesOf(groups, 'warendorf').length, 1);
  const austin = groups.find((group) => group.pack === 'austin');
  assert.equal(austin.cameras, 5);
  assert.equal(austin.sourceKind, 'austin-open-data');
  assert.deepEqual(austin.feedTypes, ['image']);
  // A camera sampled within its refresh window (at least a minute) is passed over.
  const recent = pickCameras(CAMERA_SOURCES, {
    now,
    recent: { 7: now - 5000 },
  });
  assert.equal(
    samplesOf(recent, 'austin').some((sample) => sample.id === '7'),
    false,
  );
  assert.equal(samplesOf(recent, 'austin').length, 2);
  const none = pickCameras(CAMERA_SOURCES, { now, recent: { w1: now - 1000 } });
  assert.equal(samplesOf(none, 'warendorf').length, 0);
  assert.ok(none.some((group) => group.pack === 'warendorf'));
  // Older than a minute: sampled again.
  const old = pickCameras(CAMERA_SOURCES, {
    now,
    recent: { w1: now - 61_000 },
  });
  assert.equal(samplesOf(old, 'warendorf').length, 1);
  assert.equal(pickCameras([], { now }).length, 0);
  assert.equal(
    pickCameras(CAMERA_SOURCES, { now, perPack: 1 }).find(
      (group) => group.pack === 'austin',
    ).samples.length,
    1,
  );
});

test('cameras: the image type is read from the first bytes', () => {
  const bytes = (...values) => Uint8Array.from(values);
  const ascii = (text) => new TextEncoder().encode(text);
  assert.equal(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0)), 'jpeg');
  assert.equal(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)), 'png');
  assert.equal(sniffImage(ascii('GIF89a......')), 'gif');
  assert.equal(
    sniffImage(ascii('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ')),
    'webp',
  );
  assert.equal(sniffImage(ascii('\u0000\u0000\u0000 ftypavif')), 'avif');
  assert.equal(sniffImage(ascii('<svg xmlns="x">')), 'svg');
  assert.equal(sniffImage(ascii('<?xml version="1.0"?>')), 'svg');
  assert.equal(sniffImage(new Uint8Array(16)), 'unknown');
  assert.equal(sniffImage(null), 'unknown');
});

test('cameras: a frame is live, a placeholder, a wait or an error', () => {
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'upstream-image',
      contentType: 'image/jpeg',
      sniff: 'jpeg',
      bytes: 177977,
    }),
    'LIVE',
  );
  const card = {
    http: 200,
    source: 'synthetic',
    contentType: 'image/svg+xml',
    sniff: 'svg',
    bytes: 2051,
  };
  assert.equal(classifyFrame(card), 'PLACEHOLDER');
  assert.equal(
    classifyFrame({
      ...card,
      text: '<svg><text>WAITING FOR NEXT FRAME</text></svg>',
    }),
    'WAITING',
  );
  assert.equal(
    classifyFrame({
      ...card,
      text: '<svg><text>WAITING FOR NEXT PICTURE</text></svg>',
    }),
    'WAITING',
  );
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'provider-maintenance',
      sniff: 'svg',
      bytes: 2037,
    }),
    'PLACEHOLDER',
  );
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'upstream-image',
      contentType: 'image/jpeg',
      sniff: 'gif',
      bytes: 5892,
    }),
    'LIVE',
  );
  assert.equal(classifyFrame({ http: 500 }), 'ERROR');
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'upstream-image',
      sniff: 'jpeg',
      bytes: 100,
    }),
    'ERROR',
  );
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'streetview',
      sniff: 'jpeg',
      bytes: 40000,
    }),
    'PLACEHOLDER',
  );
  const live = {
    http: 200,
    source: 'upstream-image',
    sniff: 'jpeg',
    bytes: 40000,
  };
  assert.equal(classifyFrame({ ...live, frameState: 'live' }), 'LIVE');
  assert.equal(classifyFrame({ ...live, frameState: 'stale' }), 'LIVE');
  assert.equal(
    classifyFrame({ ...live, frameState: 'offline' }),
    'PLACEHOLDER',
  );
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'something-else',
      sniff: 'jpeg',
      bytes: 40000,
    }),
    'ERROR',
  );
  assert.equal(
    classifyFrame({
      http: 200,
      source: 'upstream-image',
      sniff: 'unknown',
      bytes: 40000,
    }),
    'ERROR',
  );
  assert.deepEqual([...FRAME_STATE_LIVE].sort(), ['live', 'stale']);
  assert.match(NO_FRAME_BY_DESIGN.quebec, /quebec\.js/);
});

test('cameras: a pack is judged by its group samples and its baseline', () => {
  const live = { frame: 'LIVE', ms: 300 };
  const card = { frame: 'PLACEHOLDER', ms: 300 };
  const wait = { frame: 'WAITING', ms: 300 };
  assert.equal(packVerdict({ pack: 'austin' }, [live, card]).status, 'LIVE');
  assert.equal(
    packVerdict({ pack: 'quebec' }, [card, card]).status,
    'BY-DESIGN',
  );
  const catalonia = packVerdict({ pack: 'catalonia' }, [
    { ...card, id: 'c1' },
    { ...card, id: 'c2' },
  ]);
  assert.equal(catalonia.status, 'FAILED');
  assert.match(catalonia.note, /c1/);
  assert.equal(
    packVerdict({ pack: 'vegvesen' }, [{ kind: 'stream', started: true }])
      .status,
    'STREAM',
  );
  const waiting = packVerdict({ pack: 'nsw' }, [wait, wait]);
  assert.equal(waiting.status, 'NOT SAMPLED');
  assert.match(waiting.note, /refresh window/);
  assert.equal(packVerdict({ pack: 'nsw' }, []).status, 'NOT SAMPLED');
  const lost = packVerdict({ pack: 'austin' }, [live], {
    baselineRow: { ok: false, before: 245, kept: 100 },
  });
  assert.equal(lost.status, 'FAILED');
  assert.match(lost.note, /kept 100 of 245/);
  assert.equal(
    packVerdict({ pack: 'austin' }, [], {
      frames: false,
      baselineRow: { ok: true, before: 245, kept: 245 },
    }).status,
    'LISTED',
  );
  const notes = packVerdict({ pack: 'austin' }, [
    { frame: 'LIVE', frameState: 'stale', ageMs: 42_000, ms: 4500 },
  ]);
  assert.match(notes.note, /stale, 42 s old/);
  assert.match(notes.note, /slow, 4500 ms/);
  // A failed stream with nothing else is a failure, not a pass.
  assert.equal(
    packVerdict({ pack: 'deldot' }, [
      { kind: 'stream', started: false, note: 'no playlist' },
    ]).status,
    'FAILED',
  );
});

test("cameras: a pack's status row decides before any frame is asked", () => {
  assert.deepEqual(
    packStateVerdict({
      pack: 'ottawa',
      state: 'key-missing',
      keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
      keySet: false,
      count: 0,
      message: 'Key not set: add OTTAWA_CAMERA_CERTIFICATE to .env',
    }),
    {
      status: 'KEY NOT SET',
      note: 'Key not set: add OTTAWA_CAMERA_CERTIFICATE to .env',
    },
  );
  assert.equal(
    packStateVerdict({
      pack: 'nyc',
      state: 'opt-in',
      message: 'Off by default: set CCTV_NYC_ENABLED=1 to turn on',
    }).status,
    'OFF',
  );
  assert.equal(
    packStateVerdict({
      pack: 'ohio',
      state: 'error',
      keySet: true,
      count: 0,
      lastError: 'http-401',
      message: 'The provider rejected the key: check OHGO_API_KEY',
    }).status,
    'FAILED',
  );
  assert.deepEqual(
    packStateVerdict({
      pack: 'ontario',
      state: 'ok',
      keySet: true,
      count: 0,
      lastError: null,
      message: '',
    }),
    { status: 'FAILED', note: 'the pack reports ok with no cameras' },
  );
  const fallback = packStateVerdict({
    pack: 'wsdot',
    state: 'ok',
    keySet: true,
    count: 245,
    lastError: 'http-503',
    source: 'live',
    message:
      'Working with a fallback; the last keyed request failed (HTTP 503)',
  });
  assert.equal(fallback.status, 'FAILED');
  assert.ok(fallback.note.startsWith('keyed API not in use'));
  assert.equal(
    packStateVerdict({
      pack: 'wsdot',
      state: 'ok',
      keySet: true,
      count: 250,
      lastError: null,
      message: '',
    }).status,
    'FAILED',
  );
  assert.equal(
    packStateVerdict({
      pack: 'tfl',
      state: 'ok',
      keySet: true,
      count: 250,
      lastError: null,
      message: '',
    }).status,
    'FAILED',
  );
  assert.equal(
    packStateVerdict({
      pack: 'tfl',
      state: 'ok',
      keySet: true,
      count: 806,
      lastError: null,
      message: '',
    }),
    null,
  );
  const rejected = packStateVerdict({
    pack: 'wsdot',
    state: 'ok',
    keySet: true,
    keyRejected: true,
    count: 250,
    lastError: 'http-401',
    message:
      'The provider rejected the key: check WSDOT_API_KEY (showing the public list)',
  });
  assert.equal(rejected.status, 'FAILED');
  assert.ok(rejected.note.startsWith('the provider rejected the key'));
  assert.equal(
    packStateVerdict({
      pack: 'wsdot',
      state: 'ok',
      keySet: true,
      count: 1627,
      lastError: null,
      source: 'saved',
      message: '',
    }),
    null,
  );
  assert.equal(
    packStateVerdict({
      pack: 'tfl',
      state: 'stale',
      keySet: true,
      count: 250,
      lastError: 'timeout',
      message: 'Showing the saved list; the last refresh failed (timed out)',
    }).status,
    'FAILED',
  );
  assert.equal(
    packStateVerdict({
      pack: 'austin',
      state: 'ok',
      keyEnv: null,
      keySet: null,
      count: 230,
      message: '',
    }),
    null,
  );
  const optional = {
    pack: 'tfl',
    state: 'ok',
    keySet: false,
    count: 250,
    message: 'No key set (optional: TFL_APP_KEY)',
  };
  assert.equal(packStateVerdict(optional), null);
  assert.equal(keyedVia(optional), 'no key (optional)');
  assert.equal(keyedVia({ state: 'ok', keySet: true }), 'key');
  assert.equal(keyedVia({ state: 'key-missing', keySet: false }), '');
  // Still loading after the wait, or a state nobody knows: fail closed.
  assert.equal(
    packStateVerdict({
      pack: 'ontario',
      state: 'loading',
      count: 0,
      message: 'Waiting for the request budget',
    }).status,
    'FAILED',
  );
  assert.equal(
    packStateVerdict({ pack: 'x', state: 'weird', count: 3 }).status,
    'FAILED',
  );
  assert.equal(
    packStateVerdict({ pack: 'x', state: 'disabled', message: 'Turned off' })
      .status,
    'OFF',
  );
});

test('cameras: the catalog is compared with the baseline pack by pack', () => {
  const ids = (prefix, n) =>
    Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  const sources = (packs) =>
    Object.entries(packs).flatMap(([pack, list]) =>
      list.map((id) => cam(id, pack, `${pack}-kind`)),
    );
  const before = summarizeCatalog({
    sources: sources({
      austin: ids('a', 245),
      a22: ids('t', 13),
      warendorf: ['w'],
    }),
  });
  assert.equal(before.total, 259);
  assert.equal(before.packs.austin.count, 245);
  assert.deepEqual(before.packs.austin.sourceKinds, { 'austin-kind': 245 });
  assert.deepEqual(before.packs.austin.feedTypes, { image: 245 });
  const grown = summarizeCatalog({
    sources: sources({
      austin: ids('a', 245),
      a22: ids('t', 13),
      warendorf: ['w'],
      ohio: ids('o', 1121),
    }),
  });
  const rows = compareCatalog(before, grown);
  assert.ok(rows.every((row) => row.ok));
  const ohio = rows.find((row) => row.pack === 'ohio');
  assert.equal(ohio.before, 0);
  assert.equal(ohio.after, 1121);
  const fewer = (packs) =>
    compareCatalog(before, summarizeCatalog({ sources: sources(packs) }));
  const austinLost = fewer({
    austin: ids('a', 230),
    a22: ids('t', 13),
    warendorf: ['w'],
  });
  const austin = austinLost.find((row) => row.pack === 'austin');
  assert.equal(austin.ok, false);
  assert.equal(austin.kept, 230);
  assert.equal(austin.lost, 15);
  assert.match(austin.note, /230 of 245/);
  assert.equal(
    fewer({ austin: ids('a', 245), a22: ids('t', 12), warendorf: ['w'] }).find(
      (row) => row.pack === 'a22',
    ).ok,
    true,
  );
  assert.equal(
    fewer({ austin: ids('a', 245), a22: ids('t', 11), warendorf: ['w'] }).find(
      (row) => row.pack === 'a22',
    ).ok,
    false,
  );
  const gone = fewer({ austin: ids('a', 245), a22: ids('t', 13) }).find(
    (row) => row.pack === 'warendorf',
  );
  assert.equal(gone.ok, false);
  assert.equal(gone.after, 0);
  // Same ids moved to another pack are not kept.
  const moved = compareCatalog(
    before,
    summarizeCatalog({
      sources: sources({
        austin: ids('a', 245),
        other: ids('t', 13),
        warendorf: ['w'],
      }),
    }),
  );
  assert.equal(moved.find((row) => row.pack === 'a22').ok, false);
  // A summary written by summarizeCatalog and read back compares the same.
  const reread = summarizeCatalog(JSON.parse(JSON.stringify(before)));
  assert.deepEqual(compareCatalog(reread, grown), rows);
  assert.deepEqual(summarizeCatalog(null), { total: 0, packs: {} });
});

test('cameras: a toleration needs evidence, and a refused key never has any', () => {
  const tarktee = PRE_EXISTING.find((entry) => entry.item === 'pack:tarktee');
  const transit = PRE_EXISTING.find(
    (entry) => entry.item === 'layer:transit@austin',
  );
  assert.equal(
    tolerationEvidence('pack:ohio', {
      row: { keySet: true, lastError: 'http-401' },
    }),
    null,
  );
  assert.equal(
    tolerationEvidence('pack:wsdot', {
      row: { keySet: true, keyRejected: true, lastError: null },
      preExisting: { evidence: 'x' },
    }),
    null,
  );
  assert.match(
    tolerationEvidence('pack:hk', { row: { lastError: 'timeout' } }),
    /not answering: timeout/,
  );
  assert.match(
    tolerationEvidence('pack:hk', { row: { lastError: 'http-503' } }),
    /not answering: http-503/,
  );
  assert.equal(
    tolerationEvidence('pack:tarktee', { preExisting: tarktee }),
    tarktee.evidence,
  );
  assert.equal(
    tolerationEvidence('pack:catalonia', {
      row: { lastError: null },
      baselineRow: { before: 36 },
      liveShare: 0.5,
    }),
    null,
  );
  assert.match(
    tolerationEvidence('pack:catalonia', {
      row: { lastError: null },
      baselineRow: { before: 36 },
      liveShare: 0.9,
    }),
    /90 %/,
  );
  assert.equal(
    tolerationEvidence('pack:ohio', {
      row: { keySet: true, lastError: null },
      baselineRow: null,
      liveShare: 0.95,
    }),
    null,
  );
  assert.match(
    tolerationEvidence('pack:lithuania', {
      row: { keySet: null, lastError: null },
      baselineRow: null,
      liveShare: 0.1,
    }),
    /baseline/,
  );
  // No baseline file at all: rule 3 does not apply.
  assert.equal(
    tolerationEvidence('pack:lithuania', {
      row: { keySet: null, lastError: null },
      liveShare: 0.1,
    }),
    null,
  );
  assert.equal(
    tolerationEvidence('layer:transit@austin', { preExisting: transit }),
    transit.evidence,
  );
  assert.match(tolerationEvidence('layer:rail', { statuses: [504] }), /504/);
  assert.equal(tolerationEvidence('layer:flights', { statuses: [] }), null);
  assert.match(
    tolerationEvidence('layer:transit', { stale: true, rowText: 'STALE · x' }),
    /older data: STALE/,
  );
  const now = Date.now();
  assert.match(
    tolerationEvidence('terrain-backfill', { warm: null }),
    /not run/,
  );
  assert.equal(
    tolerationEvidence('terrain-backfill', {
      warm: { complete: true, finishedAt: now - 3600_000 },
    }),
    null,
  );
  assert.match(
    tolerationEvidence('terrain-backfill', {
      warm: { complete: false, chunks: 171, incomplete: [1, 2, 3] },
    }),
    /3 of 171/,
  );
  // A complete warm-up older than a day is no longer proof either way.
  assert.match(
    tolerationEvidence('terrain-backfill', {
      warm: {
        complete: true,
        finishedAt: new Date(now - 30 * 3600_000).toISOString(),
      },
    }),
    /older than 24 h/,
  );
  assert.equal(tolerationEvidence('something-else', {}), null);
});

test('cameras: the pacer keeps a second between request starts', async () => {
  let clock = 0;
  const slept = [];
  const wait = createPacer({
    minIntervalMs: 1000,
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  await wait();
  await wait();
  await wait();
  assert.deepEqual(slept, [1000, 1000]);
  // Time that already passed is not slept again.
  const later = [];
  const paced = createPacer({
    now: () => clock,
    sleep: async (ms) => later.push(ms),
  });
  await paced();
  clock += 400;
  await paced();
  clock += 5000;
  await paced();
  assert.deepEqual(later, [600]);
});

test('cameras: the first segment of a playlist', () => {
  assert.equal(
    playlistSegment(
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n/api/cctv/media/7/seg_3.ts?session=s&lease=l\n',
    ),
    '/api/cctv/media/7/seg_3.ts?session=s&lease=l',
  );
  assert.equal(playlistSegment('#EXTM3U\n#EXT-X-ENDLIST\n'), null);
  assert.equal(playlistSegment(''), null);
});

// ── Q4: one attempt of one layer ──────────────────────────────────────────
test('layers: an attempt fails on its status, a failing event or an unexcused terrain refusal', () => {
  const origin = 'http://localhost:4173';
  const plan = planFor('flights');
  const loaded = { status: 'LOADED', note: '', count: 5, settled: true };
  const ok = judgeAttempt({ plan, verdict: loaded, events: [], origin });
  assert.equal(ok.fails, false);
  assert.equal(ok.status, 'LOADED');
  const failing = judgeAttempt({
    plan,
    verdict: loaded,
    origin,
    events: [{ kind: 'console.error', text: 'x', verdict: 'fail' }],
  });
  assert.equal(failing.fails, true);
  assert.equal(failing.errors.length, 1);
  const terrain = [
    {
      kind: 'console.error',
      text: 'Failed to load resource: 429',
      url: `${origin}/api/terrain/heights?points=1`,
      verdict: 'terrain',
    },
  ];
  assert.equal(
    judgeAttempt({ plan, verdict: loaded, events: terrain, origin }).fails,
    true,
  );
  assert.equal(
    judgeAttempt({
      plan,
      verdict: loaded,
      events: terrain,
      origin,
      terrainAccepted: true,
    }).fails,
    false,
  );
  const thirdParty = judgeAttempt({
    plan,
    verdict: loaded,
    origin,
    events: [
      {
        kind: 'console.error',
        text: 'Failed to load resource',
        url: 'https://tiles.example.com/a.png',
        verdict: 'third-party',
      },
      {
        kind: 'console.error',
        text: 'Failed to load resource',
        url: 'https://tiles.example.com/b.png',
        verdict: 'third-party',
      },
    ],
  });
  assert.equal(thirdParty.fails, false);
  assert.deepEqual(thirdParty.thirdParty, { 'tiles.example.com': 2 });
  for (const status of ['FAILED', 'STALE'])
    assert.equal(
      judgeAttempt({ plan, verdict: { ...loaded, status }, events: [], origin })
        .fails,
      true,
    );
  const statuses = judgeAttempt({
    plan,
    verdict: loaded,
    origin,
    events: [
      {
        kind: 'response',
        status: 504,
        url: `${origin}/api/transit/vehicles/x`,
        verdict: 'ignored',
      },
      {
        kind: 'response',
        status: 404,
        url: 'https://elsewhere.example/x',
        verdict: 'ignored',
      },
    ],
  });
  assert.deepEqual(statuses.statuses, [504]);
});

test('layers: a key that is not set must be silent, and the HUD line must not say UNAVAILABLE', () => {
  const origin = 'http://localhost:4173';
  const plan = planFor('local-firms');
  const keyNotSet = {
    status: 'KEY NOT SET',
    note: 'NASA FIRMS · LIVE · KEY REQUIRED',
    count: 0,
    settled: true,
  };
  assert.equal(
    judgeAttempt({
      plan,
      verdict: keyNotSet,
      events: [],
      origin,
      hudSummary: 'NORMAL GLOBAL SECTOR',
    }).status,
    'KEY NOT SET',
  );
  const loud = judgeAttempt({
    plan,
    verdict: keyNotSet,
    origin,
    events: [
      {
        kind: 'response',
        status: 503,
        url: `${origin}/api/firms`,
        verdict: 'ignored',
      },
    ],
  });
  assert.equal(loud.status, 'FAILED');
  assert.match(loud.note, /not silent/);
  assert.equal(loud.fails, true);
  const hud = judgeAttempt({
    plan,
    verdict: keyNotSet,
    events: [],
    origin,
    hudSummary: 'UNAVAILABLE | NORMAL GLOBAL SECTOR',
  });
  assert.equal(hud.status, 'FAILED');
  assert.match(hud.note, /UNAVAILABLE/);
});

// ── Q6: the report, the counts and the comparison ────────────────────────
function sampleReport(overrides = {}) {
  return {
    tool: 'qa-all-layers',
    version: 2,
    label: 'dev',
    target: { origin: 'http://localhost:4320', mode: 'launch' },
    gl: 'ANGLE Metal Renderer',
    keys: {
      'google-maps': false,
      openai: false,
      gemini: false,
      aisstream: false,
      firms: false,
      liveuamap: false,
      worldnewsapi: false,
      tomtom: false,
      'cesium-ion': false,
      opensky: false,
      mapillary: false,
      'launch-library': false,
    },
    boot: { status: 'PASS', seconds: 4, errors: 0, warnings: 0, events: [] },
    layers: [
      {
        item: 'layer:flights',
        id: 'flights',
        view: 'home',
        status: 'LOADED',
        count: 6112,
        seconds: 6,
        note: 'OpenSky Network · just now',
      },
      {
        item: 'layer:traffic',
        id: 'traffic',
        view: 'austin',
        status: 'LOADED-FALLBACK',
        count: 889,
        seconds: 9,
        note: 'FALLBACK · OpenStreetMap · SIMULATED — add TomTom key for live',
      },
      {
        item: 'layer:local-firms',
        id: 'local-firms',
        view: 'home',
        status: 'KEY NOT SET',
        count: 0,
        seconds: 6,
        note: 'NASA FIRMS · LIVE · KEY REQUIRED',
      },
    ],
    cameras: {
      packs: [
        { pack: 'austin', status: 'LIVE', count: 245 },
        { pack: 'quebec', status: 'BY-DESIGN', count: 1120 },
        { pack: 'nsw', status: 'NOT SAMPLED', count: 245 },
      ],
      groups: [
        {
          pack: 'austin',
          sourceKind: 'austin-open-data',
          status: 'LIVE',
          sampleId: '354',
        },
        {
          pack: 'quebec',
          sourceKind: 'quebec-511-browser',
          status: 'BY-DESIGN',
          sampleId: 'q1',
        },
        {
          pack: 'nsw',
          sourceKind: 'nsw-livetraffic',
          status: 'NOT SAMPLED',
          note: "inside the provider's refresh window",
        },
      ],
      requiredPacksMissing: [],
      budgets: {
        before: [{ name: 'ontario-511', limit: 9, windowMs: 60000, used: 1 }],
        after: [{ name: 'ontario-511', limit: 9, windowMs: 60000, used: 1 }],
      },
    },
    features: [],
    serverLog: { stderr: { lines: [] } },
    ...overrides,
  };
}

test('report: the counts and the failures with where they are', () => {
  const report = sampleReport({
    layers: [
      ...sampleReport().layers,
      {
        item: 'layer:transit@austin',
        id: 'transit',
        view: 'austin',
        status: 'FAILED',
        note: 'CapMetro feed unavailable',
      },
      {
        item: 'layer:weather-radar',
        id: 'weather-radar',
        view: 'home',
        status: 'STALE',
        note: 'older frames',
      },
    ],
  });
  report.cameras.requiredPacksMissing = ['ohio'];
  report.serverLog = {
    stderr: {
      lines: [
        { line: '(node:1) DeprecationWarning: x', count: 2, verdict: 'fail' },
        {
          line: '[CCTV] source catalog exceeds cap 7350',
          count: 1,
          verdict: 'allowed',
          rule: 'cctv-catalog-cap',
        },
      ],
    },
  };
  const summary = summarize(report);
  assert.equal(summary.passed, 4);
  assert.equal(summary.failed, 4);
  assert.equal(summary.skipped, 3);
  assert.equal(summary.exitCode, 1);
  assert.deepEqual(
    summary.failures.map((failure) => failure.where),
    ['layer:transit@austin', 'layer:weather-radar', 'pack:ohio', 'log'],
  );
  assert.ok(summary.failures.every((failure) => failure.what));
  assert.equal(summarize(sampleReport()).exitCode, 0);
  assert.equal(summarize(sampleReport()).failed, 0);
});

test('report: other things that fail a run', () => {
  const over = sampleReport();
  over.cameras.budgets.after = [
    { name: 'ontario-511', limit: 9, windowMs: 60000, used: 10 },
  ];
  const overSummary = summarize(over);
  assert.equal(overSummary.exitCode, 1);
  assert.match(
    overSummary.failures[0].what,
    /request budget exceeded: ontario-511 10\/9/,
  );
  const page = sampleReport();
  page.cameras.page = {
    status: 'FAILED',
    failures: ['the page stalled for 4200 ms with Cameras on'],
  };
  assert.equal(summarize(page).failures[0].where, 'cameras:page');
  const noStatus = sampleReport();
  noStatus.cameras.packStatusMissing = true;
  assert.match(summarize(noStatus).failures[0].what, /no pack status/);
  const boot = sampleReport({
    boot: { status: 'FAILED', error: 'no frame drawn' },
  });
  assert.equal(summarize(boot).failures[0].where, 'boot');
  const feature = sampleReport({
    features: [
      { step: 'voice', status: 'FAIL', note: 'tray says error' },
      { step: 'chat', status: 'SKIPPED', note: 'key set' },
      { step: 'news-local', status: 'PASS' },
    ],
  });
  const featureSummary = summarize(feature);
  assert.equal(featureSummary.failures[0].where, 'feature:voice');
  assert.equal(featureSummary.passed, 4 + 1);
  assert.equal(featureSummary.skipped, 3 + 1);
  // A pack judged by its status row alone (no groups) is counted once.
  const ottawa = sampleReport();
  ottawa.cameras.packs.push({
    pack: 'ottawa',
    status: 'KEY NOT SET',
    count: 0,
  });
  assert.equal(summarize(ottawa).skipped, 4);
  // A tolerated item is skipped, with its evidence kept.
  const tolerated = sampleReport();
  tolerated.cameras.packs.push({
    pack: 'tarktee',
    status: 'TOLERATED',
    evidence: 'provider not answering: timeout',
  });
  assert.equal(summarize(tolerated).skipped, 4);
  assert.equal(summarize(tolerated).exitCode, 0);
  // The boot not run (no browser) counts as nothing.
  assert.equal(
    summarize(sampleReport({ boot: { status: 'not run' } })).passed,
    3,
  );
});

test('report: the table starts with the target and ends with the RESULT line', () => {
  const report = sampleReport();
  const table = renderTable(report);
  const first = table.split('\n')[0];
  assert.ok(first.includes('http://localhost:4320'));
  assert.ok(first.includes('launch'));
  assert.match(table, /^RESULT: \d+ passed, \d+ failed, \d+ skipped$/m);
  assert.equal(
    table.trimEnd().split('\n').at(-1),
    'RESULT: 4 passed, 0 failed, 3 skipped',
  );
  assert.equal(table.match(/^RESULT:/gm).length, 1);
  assert.match(table, /local-firms/);
  assert.match(table, /austin\/austin-open-data/);
});

test('report: the morning report has its sections in order', () => {
  const report = sampleReport();
  report.cameras.packs.push({
    pack: 'tarktee',
    status: 'TOLERATED',
    evidence: 'provider not answering: timeout',
  });
  const headings = (text) =>
    text.split('\n').filter((line) => line.startsWith('## '));
  const md = renderMarkdown(report);
  assert.deepEqual(headings(md), [
    '## What works',
    '## Works with a stand-in until a key is added',
    '## Waiting on keys',
    '## Could not verify',
    '## Failed',
    '## Left on purpose',
    '## Provider limits',
    '## Server log',
  ]);
  const section = (text, name) => text.split(`## ${name}`)[1].split('\n## ')[0];
  assert.match(
    section(md, 'Could not verify'),
    /tarktee.*provider not answering: timeout/,
  );
  const left = section(md, 'Left on purpose');
  for (const entry of [...CONSOLE_ALLOWLIST, ...SERVER_LOG_ALLOWLIST])
    assert.ok(left.includes(entry.id), `Left on purpose lists ${entry.id}`);
  for (const residual of ['R1', 'R4', 'R6', 'R7'])
    assert.ok(left.includes(residual), `Left on purpose lists ${residual}`);
  assert.match(
    section(md, 'Works with a stand-in until a key is added'),
    /traffic/,
  );
  assert.match(section(md, 'What works'), /flights/);
  const changed = renderMarkdown({
    ...report,
    changes: [
      {
        item: 'layer:ais-live-vessels',
        before: 'KEY NOT SET',
        after: 'LOADED',
      },
    ],
  });
  assert.equal(headings(changed).at(-1), '## Changed since the last run');
  assert.match(changed, /ais-live-vessels.*KEY NOT SET.*LOADED/);
});

test("report: one row for each key the user named, in the user's order", () => {
  assert.equal(USER_KEYS.length, 8);
  const report = sampleReport();
  report.cameras.packs.push({
    pack: 'ottawa',
    state: 'key-missing',
    keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
    keySet: false,
    status: 'KEY NOT SET',
    note: 'Key not set: add OTTAWA_CAMERA_CERTIFICATE to .env',
  });
  const rows = userKeyRows(report);
  assert.equal(rows.length, 8);
  assert.equal(rows[0].name, 'Ottawa certificate');
  assert.equal(rows.at(-1).name, 'World News API');
  assert.deepEqual(rows[0].envVars, ['OTTAWA_CAMERA_CERTIFICATE']);
  assert.ok(rows.every((row) => row.set === false));
  const opensky = rows.find((row) => row.name === 'OpenSky');
  assert.deepEqual(opensky.envVars, [
    'OPENSKY_CLIENT_ID',
    'OPENSKY_CLIENT_SECRET',
  ]);
  assert.match(opensky.shows, /works without the key/);
  assert.equal(rows.find((row) => row.name === 'NASA FIRMS').clean, true);
  assert.equal(rows.find((row) => row.name === 'TomTom').clean, true);
  // Every variable named is a real one.
  const known = new Set([
    ...KEY_SETUP_KEYS.flatMap((entry) => entry.envVars),
    'OTTAWA_CAMERA_CERTIFICATE',
  ]);
  for (const row of rows)
    for (const name of row.envVars) assert.ok(known.has(name), name);
});

test('report: the web version and the app compared item by item', () => {
  const a = sampleReport({
    layers: [
      { item: 'layer:flights', status: 'LOADED' },
      { item: 'layer:rail@austin', status: 'LOADED' },
      { item: 'layer:local-firms', status: 'KEY NOT SET' },
    ],
  });
  const b = sampleReport({
    label: 'app',
    layers: [
      { item: 'layer:flights', status: 'LOADED' },
      { item: 'layer:rail@austin', status: 'FAILED' },
      { item: 'layer:local-firms', status: 'KEY NOT SET' },
    ],
  });
  b.cameras.packs = b.cameras.packs.filter((row) => row.pack !== 'nsw');
  const result = compareReports(a, b);
  const row = (item) => result.rows.find((entry) => entry.item === item);
  assert.equal(row('layer:flights').same, true);
  assert.equal(row('layer:local-firms').same, true);
  assert.equal(row('layer:rail@austin').same, false);
  assert.deepEqual(result.regressions.map((entry) => entry.item).sort(), [
    'layer:rail@austin',
    'pack:nsw',
  ]);
  assert.equal(result.exitCode, 1);
  assert.equal(row('boot').same, true);
  const same = compareReports(a, a);
  assert.equal(same.exitCode, 0);
  assert.equal(same.regressions.length, 0);
  // An item that fails in a and passes in b is a difference, not a regression.
  assert.equal(compareReports(b, a).regressions.length, 0);
});

test('report: what changed since the last run', () => {
  const before = sampleReport({
    layers: [{ item: 'layer:ais-live-vessels', status: 'KEY NOT SET' }],
  });
  const after = sampleReport({
    layers: [{ item: 'layer:ais-live-vessels', status: 'LOADED' }],
  });
  assert.deepEqual(diffReports(before, after), [
    { item: 'layer:ais-live-vessels', before: 'KEY NOT SET', after: 'LOADED' },
  ]);
  assert.deepEqual(diffReports(after, after), []);
  assert.deepEqual(diffReports(null, after), []);
});

test('report: what was added to a log file since the run started', async () => {
  const { mkdtempSync, writeFileSync, appendFileSync, rmSync } =
    await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'qa-all-layers-'));
  try {
    const file = join(dir, 'server.err.log');
    writeFileSync(file, '0123456789');
    appendFileSync(file, 'abcdefghijklmno');
    assert.equal(readAppended(file, 10), 'abcdefghijklmno');
    assert.equal(readAppended(file, 100), '0123456789abcdefghijklmno');
    assert.equal(readAppended(file, 0), '0123456789abcdefghijklmno');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('server logs: lines are grouped, judged and the tree change is caught', () => {
  const context = {
    packs: [{ pack: 'tarktee', title: 'Tarktee' }],
    items: new Map([['pack:tarktee', 'TOLERATED']]),
    tolerated: new Set(),
  };
  const text = [
    '[CCTV] source catalog exceeds cap 7350; shared round-robin across packs',
    '(node:1) [DEP0040] DeprecationWarning: x',
    '(node:1) [DEP0040] DeprecationWarning: x',
    '[CCTV] Tarktee DATEX download error: The operation was aborted due to timeout',
    '',
  ].join('\n');
  const log = classifyServerLog(text, { ...context, combined: false });
  assert.equal(log.failed, 1);
  const dep = log.lines.find((line) => line.line.includes('DEP0040'));
  assert.equal(dep.count, 2);
  assert.equal(dep.verdict, 'fail');
  assert.equal(
    log.lines.find((line) => line.line.includes('exceeds cap')).verdict,
    'allowed',
  );
  assert.equal(
    log.lines.find((line) => line.line.includes('Tarktee')).verdict,
    'explained',
  );
  assert.equal(log.restart, null);
  const mixed = classifyServerLog(
    '2026-11-20T10:00:00.000Z [CCTV] Loaded TxDOT camera sources: 567 online\n2026-11-20T10:00:01.000Z [vite] .env changed, restarting server...\n',
    { ...context, combined: true },
  );
  assert.match(mixed.restart, /restarting server/);
  assert.equal(mixed.markers, false);
  assert.equal(
    classifyServerLog('2026-11-20T10:00:00.000Z out [x] fine\n', {
      combined: true,
    }).markers,
    true,
  );
  const out = stdoutNotes(
    '[vite] ready\n[CCTV] Ottawa cameras off: OTTAWA_CAMERA_CERTIFICATE not set\n[x] upstream timeout once\n',
  );
  assert.equal(out.restart, null);
  assert.equal(out.keyNotes.length, 1);
  assert.equal(out.hints.length, 1);
  assert.match(
    stdoutNotes('3:04:05 PM [vite] page reload src/x.js\n').restart,
    /page reload/,
  );
});

test('desktop log: a failure line fails, early page lines are judged, later ones were seen live', () => {
  const attachedAt = Date.parse('2026-11-20T10:00:10.000Z');
  const text = [
    '2026-11-20T10:00:00.000Z page-error TypeError: x is not a function',
    '2026-11-20T10:00:01.000Z page-warning [Init] Google 3D Tiles unavailable',
    '2026-11-20T10:00:20.000Z page-error TypeError: seen by the harness itself',
    '2026-11-20T10:00:21.000Z failure render-process-gone',
    '2026-11-20T10:00:22.000Z window ready',
  ].join('\n');
  const found = desktopLogFindings(text, {
    attachedAt,
    origin: 'http://localhost:4311',
    keys: {},
  });
  assert.equal(found.failures.length, 3);
  assert.ok(
    found.failures.some((entry) => /render-process-gone/.test(entry.line)),
  );
  assert.ok(
    found.failures.every((entry) => !/seen by the harness/.test(entry.line)),
  );
});

test('layers: a terrain refusal is never the provider evidence for a layer toleration', () => {
  const origin = 'http://localhost:4173';
  const judged = judgeAttempt({
    plan: planFor('cctv'),
    verdict: { status: 'LOADED', note: '', count: 7350, settled: true },
    origin,
    events: [
      {
        kind: 'response',
        status: 502,
        url: `${origin}/api/terrain/heights?points=1`,
        verdict: 'ignored',
      },
      {
        kind: 'response',
        status: 504,
        url: `${origin}/api/rail/trains/capmetro-rail`,
        verdict: 'ignored',
      },
    ],
  });
  assert.deepEqual(judged.statuses, [502, 504]);
  assert.deepEqual(judged.providerStatuses, [504]);
  const terrainOnly = judgeAttempt({
    plan: planFor('cctv'),
    verdict: { status: 'LOADED', note: '', count: 7350, settled: true },
    origin,
    events: [
      {
        kind: 'response',
        status: 502,
        url: `${origin}/api/terrain/heights?points=1`,
        verdict: 'ignored',
      },
    ],
  });
  assert.equal(
    tolerationEvidence('layer:cctv', {
      statuses: terrainOnly.providerStatuses,
    }),
    null,
  );
});

// ── Q8: feature notes that are not layers ─────────────────────────────────
const FEATURE_ORIGIN = 'http://localhost:4173';
const UNSET = {
  'cesium-ion': false,
  openai: false,
  gemini: false,
  worldnewsapi: false,
  mapillary: false,
};
const BING_TITLE = 'Needs CESIUM_ION_TOKEN — add it in Provider Settings';
const OPENAI_NOTE = 'Needs OPENAI_API_KEY — add it in Provider Settings';
const judgedEvent = (event, step, keys = UNSET, layerId = null) => ({
  ...event,
  ...classifyEvent(event, {
    origin: FEATURE_ORIGIN,
    layerId,
    step,
    softwareGl: false,
    keys,
  }),
});
const tokenLine = (path) => ({
  kind: 'console.error',
  text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
  url: `${FEATURE_ORIGIN}${path}`,
});

test('features: the steps, in order', () => {
  assert.deepEqual(
    [...FEATURE_STEPS],
    [
      'map-sources',
      'voice',
      'chat',
      'news-local',
      'street-level',
      'camera-key-notes',
    ],
  );
});

test('features: the events of a step are judged, and only its own route may answer 503', () => {
  const voice = judgeStepEvents(
    [
      judgedEvent(tokenLine('/api/realtime/token?tier=standard'), 'voice'),
      judgedEvent(
        {
          kind: 'response',
          status: 503,
          url: `${FEATURE_ORIGIN}/api/realtime/token?tier=standard`,
        },
        'voice',
      ),
    ],
    { origin: FEATURE_ORIGIN, allowedPaths: ['/api/realtime/token'] },
  );
  assert.equal(voice.failing.length, 0);
  assert.equal(voice.allowed.length, 1);
  assert.deepEqual(voice.statuses, [503]);
  // The chat route is allowed by the shared rule, but not during the voice step.
  const wrongRoute = judgeStepEvents(
    [judgedEvent(tokenLine('/api/openai/chat'), 'voice')],
    { origin: FEATURE_ORIGIN, allowedPaths: ['/api/realtime/token'] },
  );
  assert.equal(wrongRoute.failing.length, 1);
  const warn = judgeStepEvents(
    [
      judgedEvent(
        { kind: 'console.warn', text: '[x] broke', url: '' },
        'map-sources',
      ),
      judgedEvent(
        {
          kind: 'console.error',
          text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
          url: 'https://tiles.example.org/1/2/3.png',
        },
        'map-sources',
      ),
    ],
    { origin: FEATURE_ORIGIN },
  );
  assert.equal(warn.failing.length, 1);
  assert.deepEqual(warn.thirdParty, { 'tiles.example.org': 1 });
  const terrain = judgeStepEvents(
    [
      judgedEvent(
        {
          kind: 'console.error',
          text: 'Failed to load resource: the server responded with a status of 429 (Too Many Requests)',
          url: `${FEATURE_ORIGIN}/api/terrain/heights?points=1`,
        },
        'news-local',
      ),
    ],
    { origin: FEATURE_ORIGIN },
  );
  assert.equal(terrain.failing.length, 1);
  assert.equal(
    judgeStepEvents(terrain.all, {
      origin: FEATURE_ORIGIN,
      terrainAccepted: true,
    }).failing.length,
    0,
  );
});

test('features: map sources without a Cesium ion token', () => {
  const clean = {
    chip: { found: true, ariaDisabled: 'true', title: BING_TITLE },
    activeBefore: 'esri-imagery',
    activeAfter: 'esri-imagery',
    events: [],
  };
  const pass = judgeFeature('map-sources', clean, UNSET);
  assert.equal(pass.status, 'PASS');
  assert.match(pass.note, /CESIUM_ION_TOKEN/);
  assert.equal(
    judgeFeature('map-sources', { ...clean, chip: null }, UNSET).status,
    'FAIL',
  );
  assert.match(
    judgeFeature(
      'map-sources',
      { ...clean, chip: { ...clean.chip, ariaDisabled: 'false' } },
      UNSET,
    ).note,
    /not disabled/,
  );
  assert.equal(
    judgeFeature(
      'map-sources',
      { ...clean, chip: { ...clean.chip, title: 'Bing Aerial' } },
      UNSET,
    ).status,
    'FAIL',
  );
  assert.match(
    judgeFeature('map-sources', { ...clean, activeAfter: 'bing-aerial' }, UNSET)
      .note,
    /switched the map/,
  );
  const noisy = judgeFeature(
    'map-sources',
    {
      ...clean,
      events: [
        judgedEvent(
          { kind: 'console.warn', text: 'x', url: '' },
          'map-sources',
        ),
      ],
    },
    UNSET,
  );
  assert.equal(noisy.status, 'FAIL');
  assert.match(noisy.note, /failing console or network event/);
  assert.equal(
    judgeFeature('map-sources', clean, { ...UNSET, 'cesium-ion': null }).status,
    'SKIPPED',
  );
});

test('features: map sources with a Cesium ion token switch over and back', () => {
  const keys = { ...UNSET, 'cesium-ion': true };
  const good = {
    chip: { found: true, ariaDisabled: 'false', title: 'Bing Aerial' },
    activeBefore: 'esri-imagery',
    activeAfter: 'bing-aerial',
    restored: true,
    events: [],
  };
  assert.equal(judgeFeature('map-sources', good, keys).status, 'PASS');
  assert.match(
    judgeFeature(
      'map-sources',
      { ...good, chip: { ...good.chip, ariaDisabled: 'true' } },
      keys,
    ).note,
    /disabled although/,
  );
  assert.equal(
    judgeFeature('map-sources', { ...good, activeAfter: 'esri-imagery' }, keys)
      .status,
    'FAIL',
  );
  assert.match(
    judgeFeature('map-sources', { ...good, restored: false }, keys).note,
    /back to esri-imagery/,
  );
  const refused = judgeFeature(
    'map-sources',
    {
      ...good,
      events: [
        judgedEvent(
          {
            kind: 'response',
            status: 401,
            url: 'https://api.cesium.com/v1/assets/2/endpoint',
          },
          'map-sources',
          keys,
        ),
      ],
    },
    keys,
  );
  assert.equal(refused.status, 'FAIL');
  assert.match(refused.note, /key-refused:cesium-ion|refused/);
});

test('features: voice without a key shows the key note and asks once', () => {
  const clean = {
    provider: 'openai',
    status: 'error',
    detail: OPENAI_NOTE,
    trayKind: 'key',
    header: 'KEY REQUIRED',
    events: [
      judgedEvent(tokenLine('/api/realtime/token?tier=standard'), 'voice'),
    ],
  };
  const pass = judgeFeature('voice', clean, UNSET);
  assert.equal(pass.status, 'PASS');
  assert.match(pass.note, /KEY REQUIRED/);
  assert.match(
    judgeFeature('voice', { ...clean, status: 'idle' }, UNSET).note,
    /did not reach/,
  );
  assert.equal(
    judgeFeature('voice', { ...clean, detail: 'Something else' }, UNSET).status,
    'FAIL',
  );
  // Today's tray, before K5: red header, no data-kind.
  const before = judgeFeature(
    'voice',
    { ...clean, trayKind: null, header: 'VOICE SYSTEM ERROR' },
    UNSET,
  );
  assert.equal(before.status, 'FAIL');
  assert.match(before.note, /data-kind|VOICE SYSTEM ERROR/);
  const loud = judgeFeature(
    'voice',
    {
      ...clean,
      events: [
        ...clean.events,
        judgedEvent(
          {
            kind: 'console.error',
            text: '[GEV Realtime] [object Object]',
            url: `${FEATURE_ORIGIN}/src/voice/realtimeDiagnostics.js`,
          },
          'voice',
        ),
      ],
    },
    UNSET,
  );
  assert.equal(loud.status, 'FAIL');
  // A real session costs money: never started with a key.
  assert.equal(
    judgeFeature('voice', clean, { ...UNSET, openai: true }).status,
    'SKIPPED',
  );
  assert.equal(
    judgeFeature('voice', clean, { ...UNSET, openai: null }).status,
    'SKIPPED',
  );
  // The Gemini provider reads its own key and its own note.
  const gemini = {
    ...clean,
    provider: 'gemini',
    detail: 'Add a Gemini API key in Provider Settings',
    events: [judgedEvent(tokenLine('/api/gemini/token'), 'voice')],
  };
  assert.equal(judgeFeature('voice', gemini, UNSET).status, 'PASS');
  assert.equal(
    judgeFeature('voice', gemini, { ...UNSET, gemini: true }).status,
    'SKIPPED',
  );
  assert.equal(
    judgeFeature('voice', { ...gemini, provider: 'openai' }, UNSET).status,
    'FAIL',
  );
});

test('features: chat without a key says so in its status line', () => {
  const clean = {
    hadButton: true,
    status: OPENAI_NOTE,
    events: [judgedEvent(tokenLine('/api/openai/chat'), 'chat')],
  };
  assert.equal(judgeFeature('chat', clean, UNSET).status, 'PASS');
  assert.match(
    judgeFeature('chat', { ...clean, hadButton: false }, UNSET).note,
    /no chat button/,
  );
  assert.equal(
    judgeFeature('chat', { ...clean, status: 'Thinking…' }, UNSET).status,
    'FAIL',
  );
  assert.equal(
    judgeFeature(
      'chat',
      {
        ...clean,
        events: [
          judgedEvent(tokenLine('/api/realtime/token?tier=standard'), 'chat'),
        ],
      },
      UNSET,
    ).status,
    'FAIL',
  );
  assert.equal(
    judgeFeature('chat', clean, { ...UNSET, openai: true }).status,
    'SKIPPED',
  );
});

test('features: News Local without a key is a quiet note', () => {
  const text =
    'News from France World News API key required Needs WORLDNEWSAPI_KEY — add it in Provider Settings';
  const clean = { text, events: [] };
  assert.equal(judgeFeature('news-local', clean, UNSET).status, 'PASS');
  assert.equal(
    judgeFeature('news-local', { ...clean, text: 'News from France' }, UNSET)
      .status,
    'FAIL',
  );
  // Today's behaviour, before K6: the Local read still asks and gets a 503.
  const before = judgeFeature(
    'news-local',
    {
      text,
      events: [
        judgedEvent(
          {
            kind: 'response',
            status: 503,
            url: `${FEATURE_ORIGIN}/api/news/feed?at=46.45%2C2.4`,
          },
          'news-local',
          UNSET,
          'news',
        ),
      ],
    },
    UNSET,
  );
  assert.equal(before.status, 'FAIL');
  assert.match(before.note, /503/);
  const keyed = { ...UNSET, worldnewsapi: true };
  assert.equal(
    judgeFeature(
      'news-local',
      { text: 'News from France 12 reports', events: [] },
      keyed,
    ).status,
    'PASS',
  );
  assert.equal(judgeFeature('news-local', clean, keyed).status, 'FAIL');
  assert.equal(
    judgeFeature('news-local', { text: '', events: [] }, keyed).status,
    'FAIL',
  );
  assert.equal(
    judgeFeature('news-local', clean, { ...UNSET, worldnewsapi: null }).status,
    'SKIPPED',
  );
});

test('features: the Mapillary note comes from the street-level turn', () => {
  const record = {
    item: 'layer:street-level',
    id: 'street-level',
    status: 'LOADED',
    count: 616,
    note: 'Mapillary · KartaView · Panoramax · never',
    extra: {
      mapillaryChipTitle:
        'Mapillary: Needs MAPILLARY_CLIENT_TOKEN — add it in Provider Settings',
      keyNotInUse: 'the server reports no Mapillary token',
    },
  };
  const pass = judgeFeature('street-level', { record }, UNSET);
  assert.equal(pass.status, 'PASS');
  assert.match(pass.note, /MAPILLARY_CLIENT_TOKEN/);
  assert.match(
    judgeFeature('street-level', { record: null }, UNSET).note,
    /the layer phase did not run/,
  );
  assert.equal(
    judgeFeature('street-level', { record: null }, UNSET).status,
    'SKIPPED',
  );
  assert.equal(
    judgeFeature(
      'street-level',
      { record: { ...record, extra: { mapillaryChipTitle: null } } },
      UNSET,
    ).status,
    'FAIL',
  );
  assert.match(
    judgeFeature(
      'street-level',
      { record: { ...record, status: 'FAILED', count: 0 } },
      UNSET,
    ).note,
    /did not load/,
  );
  const keyed = { ...UNSET, mapillary: true };
  assert.equal(
    judgeFeature(
      'street-level',
      {
        record: {
          ...record,
          extra: { mapillaryChipTitle: 'Mapillary imagery on' },
        },
      },
      keyed,
    ).status,
    'PASS',
  );
  assert.equal(
    judgeFeature(
      'street-level',
      { record: { ...record, status: 'FAILED' } },
      keyed,
    ).status,
    'FAIL',
  );
});

test('features: the camera key notes come from the in-page camera check', () => {
  const packs = [
    {
      pack: 'ottawa',
      state: 'key-missing',
      keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
      status: 'KEY NOT SET',
    },
    { pack: 'austin', state: 'ok', keyEnv: null, status: 'LIVE' },
  ];
  const page = {
    status: 'PASS',
    failures: [],
    packNotes: {
      from: '#cctv-pack-notes',
      text: 'Ottawa KEY NOT SET add OTTAWA_CAMERA_CERTIFICATE to .env',
    },
  };
  const pass = judgeFeature('camera-key-notes', { page, packs }, UNSET);
  assert.equal(pass.status, 'PASS');
  assert.match(pass.note, /ottawa \(OTTAWA_CAMERA_CERTIFICATE\)/);
  const missing = judgeFeature(
    'camera-key-notes',
    {
      page: { ...page, packNotes: { from: '#cctv-panel', text: 'Austin' } },
      packs,
    },
    UNSET,
  );
  assert.equal(missing.status, 'FAIL');
  assert.match(
    missing.note,
    /no key note in the camera panel for ottawa \(OTTAWA_CAMERA_CERTIFICATE\)/,
  );
  assert.equal(
    judgeFeature(
      'camera-key-notes',
      { page: { ...page, packNotes: null }, packs },
      UNSET,
    ).status,
    'FAIL',
  );
  const none = judgeFeature(
    'camera-key-notes',
    { page, packs: packs.slice(1) },
    UNSET,
  );
  assert.equal(none.status, 'PASS');
  assert.match(none.note, /no camera pack waits for a key/);
  assert.match(
    judgeFeature('camera-key-notes', { page: null, packs }, UNSET).note,
    /cctv did not run/,
  );
  assert.equal(
    judgeFeature('camera-key-notes', { page, packs: [] }, UNSET).status,
    'SKIPPED',
  );
});

test('features: a step the harness does not know fails closed', () => {
  assert.equal(judgeFeature('not-a-step', {}, UNSET).status, 'FAIL');
});

test('features: the steps count in the report and fill the key rows', () => {
  const report = {
    keys: UNSET,
    boot: { status: 'PASS' },
    layers: [],
    features: [
      {
        step: 'map-sources',
        status: 'PASS',
        note: 'Bing Aerial chip disabled',
        events: [],
      },
      {
        step: 'voice',
        status: 'PASS',
        note: 'KEY REQUIRED',
        events: [{ verdict: 'allowed', rule: 'voice-token-keyless' }],
      },
      { step: 'chat', status: 'FAIL', note: 'x', events: [] },
      {
        step: 'street-level',
        status: 'SKIPPED',
        note: 'could not verify',
        events: [],
      },
    ],
  };
  const summary = summarize(report);
  assert.equal(summary.passed, 3);
  assert.equal(summary.failed, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.failures[0].where, 'feature:chat');
  const rows = userKeyRows(report);
  assert.equal(rows.find((row) => row.name === 'Cesium ion').clean, true);
  const markdown = renderMarkdown(report);
  assert.match(markdown, /street-level: skipped, could not verify/);
});

// ── Q9: the terrain warm-up ───────────────────────────────────────────────
test('terrain: one points value per request, in the form the page sends', () => {
  const sources = [];
  for (let i = 0; i < 127; i += 1)
    sources.push({ id: `c${i}`, lat: 30 + i / 1000, lon: -97 - i / 1000 });
  sources.splice(5, 0, { id: 'no-lat', lon: -97.1 });
  sources.push({ ...sources[0], id: 'again-0' });
  sources.push({ ...sources[40], id: 'again-40' });
  assert.equal(sources.length, 130);
  const chunks = terrainChunks(sources);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].split(';').length, 64);
  assert.equal(chunks[1].split(';').length, 63);
  for (const chunk of chunks) assert.ok(!chunk.endsWith(';'));
  assert.equal(chunks[0].split(';')[0], '-97.00000,30.00000');
  assert.deepEqual(terrainChunks([{ lat: 30.267119, lon: -97.743172 }]), [
    '-97.74317,30.26712',
  ]);
  assert.deepEqual(terrainChunks([]), []);
  // The warm-up asks a server directly: in connect mode it must be told which.
  assert.throws(
    () =>
      parseArgs(['--warm-terrain', '--connect', 'http://127.0.0.1:9339'], {}),
    /--warm-terrain needs --url/,
  );
  assert.equal(
    parseArgs(
      [
        '--warm-terrain',
        '--connect',
        'http://127.0.0.1:9339',
        '--url',
        'http://localhost:4311',
      ],
      {},
    ).url,
    'http://localhost:4311',
  );
  assert.deepEqual(
    terrainChunks([
      { lat: Number.NaN, lon: 1 },
      { lat: '5', lon: 2 },
    ]),
    [],
  );
  assert.equal(terrainChunks(sources, { size: 100 }).length, 2);
});

/**
 * A fake app server for the warm-up: `answers` maps a request number (from
 * 0, terrain requests only) to {status, ms, retryAfter, partial}; anything
 * not listed answers 200 at once. The clock moves only by fetch time and sleeps.
 */
function warmFixture({
  cameras = 3,
  answers = {},
  verify = {},
  lists = null,
  statuses = [],
} = {}) {
  let clock = Date.now();
  const sleeps = [];
  const urls = [];
  const written = [];
  const lines = [];
  let terrainCount = 0;
  let listCount = 0;
  let statusCount = 0;
  let warmDone = false;
  const sources = Array.from({ length: cameras }, (_, i) => ({
    id: `cam-${i}`,
    lat: 30 + i / 100,
    lon: -97 - i / 100,
  }));
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const parsed = new URL(url);
    if (parsed.pathname === '/') return new Response('<!doctype html>');
    if (parsed.pathname === '/api/cctv/sources') {
      // `lists` are served in turn (the last one repeats); else every camera.
      const body = lists ? (lists[listCount] ?? lists.at(-1)) : { sources };
      listCount += 1;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (parsed.pathname === '/api/cctv/status') {
      const body = statuses[statusCount] ?? statuses.at(-1) ?? { packs: [] };
      statusCount += 1;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const n = terrainCount;
    terrainCount += 1;
    const answer = (warmDone ? verify[n] : answers[n]) ?? {
      status: 200,
      ms: 5,
    };
    clock += answer.ms ?? 5;
    const headers = { 'content-type': 'application/json' };
    if (answer.retryAfter) headers['retry-after'] = String(answer.retryAfter);
    const size = parsed.searchParams.get('points').split(';').length;
    const body =
      answer.status === 200
        ? { results: Array.from({ length: size }, () => 100) }
        : {
            error: 'x',
            ...(answer.partial ? { partial: answer.partial(size) } : {}),
          };
    return new Response(JSON.stringify(body), {
      status: answer.status,
      headers,
    });
  };
  return {
    sleeps,
    urls,
    written,
    lines,
    deps: {
      fetchImpl,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
        if (ms === 20_000) warmDone = true;
      },
      write: (record) => written.push(record),
      log: (line) => lines.push(line),
    },
  };
}

const WARM_ORIGIN = 'http://localhost:4320';

test('terrain warm-up: a cached catalog is answered at once and checked again', async () => {
  const fx = warmFixture({ cameras: 130 });
  const record = await runWarmTerrain(WARM_ORIGIN, { warmMaxMin: 60 }, fx.deps);
  assert.equal(record.complete, true);
  assert.equal(record.chunks, 3);
  assert.equal(record.points, 130);
  assert.equal(record.cameras, 130);
  assert.equal(record.upstreamChunks, 0);
  assert.equal(record.waits, 0);
  assert.deepEqual(record.incomplete, []);
  assert.deepEqual(fx.sleeps, [20_000]);
  // The page, the catalog, 3 chunks, then the first, the middle and the last again.
  assert.equal(fx.urls.length, 8);
  assert.equal(fx.urls[0], `${WARM_ORIGIN}/`);
  assert.equal(fx.urls[1], `${WARM_ORIGIN}/api/cctv/sources`);
  for (const url of fx.urls) assert.ok(url.startsWith(`${WARM_ORIGIN}/`));
  assert.ok(
    fx.urls[2].startsWith(
      `${WARM_ORIGIN}/api/terrain/heights?points=-97.00000%2C30.00000%3B`,
    ),
  );
  assert.deepEqual(
    record.verify.map((entry) => entry.index),
    [0, 1, 2],
  );
  assert.equal(fx.written.length, 1);
  assert.equal(fx.written[0], record);
  assert.equal(typeof record.startedAt, 'string');
  assert.ok(Number.isFinite(Date.parse(record.finishedAt)));
  assert.equal(record.origin, WARM_ORIGIN);
  assert.equal(
    fx.lines.at(-1),
    'terrain warm-up: 3 of 3 chunks answered, 0 went upstream, 0 waits',
  );
  // The record is what the terrain-backfill toleration reads: complete and
  // fresh, so a terrain refusal is a real failure.
  assert.equal(tolerationEvidence('terrain-backfill', { warm: record }), null);
});

test('terrain warm-up: an answer that went upstream is followed by a pause', async () => {
  const fx = warmFixture({
    cameras: 3,
    answers: { 0: { status: 200, ms: 7000 } },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.equal(record.upstreamChunks, 1);
  assert.deepEqual(fx.sleeps, [2000, 20_000]);
  assert.equal(record.complete, true);
});

test('terrain warm-up: a refusal is waited out and the same chunk asked again', async () => {
  const fx = warmFixture({
    cameras: 3,
    answers: {
      0: { status: 429, retryAfter: 10 },
      1: { status: 502 },
      2: { status: 200, ms: 9000 },
    },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.deepEqual(fx.sleeps, [10_000, 65_000, 2000, 20_000]);
  assert.equal(record.waits, 2);
  assert.equal(record.upstreamChunks, 1);
  assert.equal(record.complete, true);
  const chunkRequests = fx.urls.filter((url) => url.includes('/api/terrain/'));
  assert.equal(new Set(chunkRequests.slice(0, 3)).size, 1);
});

test('terrain warm-up: a few points without a height are recorded after three asks', async () => {
  const twoMissing = (size) =>
    Array.from({ length: size }, (_, i) => (i < 2 ? null : 100));
  const fx = warmFixture({
    cameras: 70,
    answers: {
      0: { status: 502, partial: twoMissing },
      1: { status: 502, partial: twoMissing },
      2: { status: 502, partial: twoMissing },
    },
    // After the cache write chunk 0 is asked again (request 4) and still lacks them.
    verify: { 4: { status: 502, partial: twoMissing } },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.deepEqual(record.incomplete, [{ index: 0, status: 502, missing: 2 }]);
  assert.deepEqual(fx.sleeps, [65_000, 65_000, 20_000]);
  assert.equal(record.complete, false);
  assert.match(
    tolerationEvidence('terrain-backfill', { warm: record }),
    /1 of 2/,
  );
  assert.equal(
    fx.lines.at(-1),
    'terrain warm-up: 1 of 2 chunks answered, 0 went upstream, 2 waits',
  );
});

test('terrain warm-up: many missing points keep waiting; another answer is recorded and passed', async () => {
  const allMissing = (size) => Array.from({ length: size }, () => null);
  const fx = warmFixture({
    cameras: 70,
    answers: {
      0: { status: 502, partial: allMissing },
      1: { status: 502, partial: allMissing },
      2: { status: 502, partial: allMissing },
      3: { status: 200 },
      4: { status: 400 },
    },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.equal(record.waits, 3);
  assert.deepEqual(record.incomplete, [{ index: 1, status: 400, missing: 6 }]);
  assert.equal(record.complete, false);
});

test('terrain warm-up: the time limit ends it and lists the chunks not reached', async () => {
  const answers = {};
  for (let i = 0; i < 50; i += 1) answers[i] = { status: 429 };
  const fx = warmFixture({ cameras: 130, answers });
  const record = await runWarmTerrain(WARM_ORIGIN, { warmMaxMin: 3 }, fx.deps);
  assert.equal(record.complete, false);
  assert.equal(record.stoppedBy, 'time limit');
  // Chunk 0 was still refused when time ran out; 1 and 2 were never asked.
  assert.deepEqual(record.incomplete, [
    { index: 0, status: 429, missing: 64 },
    { index: 1, status: 'not reached', missing: 64 },
    { index: 2, status: 'not reached', missing: 2 },
  ]);
  // No wait runs past the limit.
  const waited = fx.sleeps
    .filter((ms) => ms !== 20_000)
    .reduce((a, b) => a + b, 0);
  assert.ok(waited <= 3 * 60_000, `waited ${waited} ms`);
});

test('terrain warm-up: the check after the cache write must be fast and 200', async () => {
  const fx = warmFixture({
    cameras: 3,
    verify: { 1: { status: 200, ms: 900 } },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.deepEqual(record.incomplete, []);
  assert.equal(record.verify.length, 1);
  assert.equal(record.verify[0].ok, false);
  assert.equal(record.complete, false);
});

test('terrain warm-up: a server that does not answer is not a valid run', async () => {
  const fx = warmFixture();
  await assert.rejects(
    runWarmTerrain(
      WARM_ORIGIN,
      {},
      {
        ...fx.deps,
        fetchImpl: async () => {
          throw new TypeError('fetch failed');
        },
      },
    ),
    (error) =>
      error instanceof HarnessExit &&
      error.exitCode === EXIT.INVALID &&
      /Target not reachable at http:\/\/localhost:4320/.test(error.message),
  );
  assert.equal(fx.written.length, 0);
  // Reachable, but the list was dropped (the server restarted mid-request).
  const dropped = warmFixture();
  const listFetch = dropped.deps.fetchImpl;
  await assert.rejects(
    runWarmTerrain(
      WARM_ORIGIN,
      {},
      {
        ...dropped.deps,
        fetchImpl: async (url) => {
          if (String(url).endsWith('/api/cctv/sources'))
            throw new TypeError('fetch failed');
          return listFetch(url);
        },
      },
    ),
    (error) =>
      error instanceof HarnessExit &&
      error.exitCode === EXIT.INVALID &&
      /the camera list did not load .*fetch failed.*repeat the warm-up/.test(
        error.message,
      ),
  );
  assert.equal(dropped.written.length, 0);
});

// ── Review fixes, second pass (2026-11-21) ─────────────────────────────────
const GEMINI_CHAT_NOTE = 'Needs GEMINI_API_KEY — add it in Provider Settings';

test('features: chat with the Gemini provider reads the Gemini key, note and route', () => {
  const clean = {
    provider: 'gemini',
    hadButton: true,
    status: GEMINI_CHAT_NOTE,
    events: [judgedEvent(tokenLine('/api/gemini/chat'), 'chat')],
  };
  // The keyless Gemini chat answer is the same residual R1 line.
  assert.equal(clean.events[0].rule, 'voice-token-keyless');
  assert.equal(judgeFeature('chat', clean, UNSET).status, 'PASS');
  assert.equal(judgeFeature('chat', clean, UNSET).note, GEMINI_CHAT_NOTE);
  // The OpenAI key does not decide a Gemini chat.
  assert.equal(
    judgeFeature('chat', clean, { ...UNSET, openai: true }).status,
    'PASS',
  );
  // A set Gemini key: nothing is sent (a real reply costs money).
  const keyed = judgeFeature('chat', clean, { ...UNSET, gemini: true });
  assert.equal(keyed.status, 'SKIPPED');
  assert.match(keyed.note, /GEMINI_API_KEY is set/);
  assert.equal(
    judgeFeature('chat', clean, { ...UNSET, gemini: null }).status,
    'SKIPPED',
  );
  // The OpenAI note, or the OpenAI route, under the Gemini provider fails.
  assert.equal(
    judgeFeature('chat', { ...clean, status: OPENAI_NOTE }, UNSET).status,
    'FAIL',
  );
  assert.equal(
    judgeFeature(
      'chat',
      {
        ...clean,
        events: [judgedEvent(tokenLine('/api/openai/chat'), 'chat')],
      },
      UNSET,
    ).status,
    'FAIL',
  );
  // No provider read: the default, OpenAI, as before.
  assert.equal(
    judgeFeature('chat', { ...clean, provider: null }, UNSET).status,
    'FAIL',
  );
});

test('features: voice and chat run only for the selected provider without its key', () => {
  assert.deepEqual(aiStepPlan('gemini', { ...UNSET, gemini: true }), {
    provider: 'gemini',
    voice: false,
    chat: false,
  });
  assert.deepEqual(aiStepPlan('gemini', { ...UNSET, openai: true }), {
    provider: 'gemini',
    voice: true,
    chat: true,
  });
  assert.deepEqual(aiStepPlan('openai', { ...UNSET, gemini: true }), {
    provider: 'openai',
    voice: true,
    chat: true,
  });
  assert.deepEqual(aiStepPlan(null, { ...UNSET, openai: true }), {
    provider: 'openai',
    voice: false,
    chat: false,
  });
  // Unknown key state: nothing is pressed.
  assert.deepEqual(aiStepPlan('gemini', {}), {
    provider: 'gemini',
    voice: false,
    chat: false,
  });
});

test('features: one press asks the token route once (R1); two asks fail', () => {
  const twice = [
    judgedEvent(tokenLine('/api/realtime/token?tier=standard'), 'voice'),
    judgedEvent(tokenLine('/api/realtime/token?tier=standard'), 'voice'),
  ];
  const voice = judgeFeature(
    'voice',
    {
      provider: 'openai',
      status: 'error',
      detail: OPENAI_NOTE,
      trayKind: 'key',
      header: 'KEY REQUIRED',
      events: twice,
    },
    UNSET,
  );
  assert.equal(voice.status, 'FAIL');
  assert.match(voice.note, /asked the token route 2 times; R1 allows one/);
  const chat = judgeFeature(
    'chat',
    {
      hadButton: true,
      status: OPENAI_NOTE,
      events: [
        judgedEvent(tokenLine('/api/openai/chat'), 'chat'),
        judgedEvent(tokenLine('/api/openai/chat'), 'chat'),
      ],
    },
    UNSET,
  );
  assert.equal(chat.status, 'FAIL');
  assert.match(chat.note, /asked the chat route 2 times; R1 allows one/);
});

const busyList = (sources, packs) => ({ sources, packs });
const warmCameras = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `cam-${i}`,
    lat: 40 + i / 100,
    lon: -80 - i / 100,
  }));

test('terrain warm-up: a camera list still loading is waited out, then read again', async () => {
  const fx = warmFixture({
    lists: [
      busyList(warmCameras(10), [
        { pack: 'ohio', state: 'ok' },
        { pack: 'ontario', state: 'loading' },
      ]),
      busyList(warmCameras(70), [
        { pack: 'ohio', state: 'ok' },
        { pack: 'ontario', state: 'ok' },
      ]),
    ],
    statuses: [
      { packs: [{ pack: 'ontario', state: 'loading' }] },
      { packs: [{ pack: 'ontario', state: 'ok' }] },
    ],
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.equal(record.cameras, 70);
  assert.equal(record.chunks, 2);
  assert.equal(record.complete, true);
  const paths = fx.urls.map((url) => new URL(url).pathname);
  assert.deepEqual(paths.slice(0, 5), [
    '/',
    '/api/cctv/sources',
    '/api/cctv/status',
    '/api/cctv/status',
    '/api/cctv/sources',
  ]);
  assert.deepEqual(fx.sleeps.slice(0, 2), [2000, 2000]);
});

test('terrain warm-up: a list still loading after 120 s, or with no camera, is not a valid run', async () => {
  const loading = busyList(warmCameras(10), [
    { pack: 'ontario', state: 'loading' },
    { pack: 'tarktee', state: 'stale', message: 'saved list; refreshing' },
  ]);
  const fx = warmFixture({ lists: [loading], statuses: [loading] });
  await assert.rejects(
    runWarmTerrain(WARM_ORIGIN, {}, fx.deps),
    (error) =>
      error instanceof HarnessExit &&
      error.exitCode === EXIT.INVALID &&
      /still loading after 120 s \(ontario, tarktee\).*repeat the warm-up when the server is quiet/.test(
        error.message,
      ),
  );
  assert.equal(fx.written.length, 0);
  const waited = fx.sleeps.reduce((a, b) => a + b, 0);
  assert.ok(waited >= 120_000 && waited <= 124_000, `waited ${waited} ms`);
  // No terrain request was made from a list still loading.
  assert.ok(!fx.urls.some((url) => url.includes('/api/terrain/')));
  for (const sources of [[], [{ id: 'x', lat: null, lon: 2 }]]) {
    const empty = warmFixture({ lists: [{ sources, packs: [] }] });
    await assert.rejects(
      runWarmTerrain(WARM_ORIGIN, {}, empty.deps),
      (error) =>
        error instanceof HarnessExit &&
        error.exitCode === EXIT.INVALID &&
        /no camera with a position.*repeat the warm-up when the server is quiet/.test(
          error.message,
        ),
    );
    assert.equal(empty.written.length, 0);
  }
});

test('terrain warm-up: time running out on the last chunk says so', async () => {
  const answers = {};
  for (let i = 0; i < 50; i += 1) answers[i] = { status: 429 };
  // Four points: more than R6's three, so the chunk keeps waiting.
  const fx = warmFixture({ cameras: 4, answers });
  const record = await runWarmTerrain(WARM_ORIGIN, { warmMaxMin: 3 }, fx.deps);
  assert.equal(record.stoppedBy, 'time limit');
  assert.deepEqual(record.incomplete, [{ index: 0, status: 429, missing: 4 }]);
  assert.equal(record.complete, false);
});

// ── Review fixes (2026-11-21) ─────────────────────────────────────────────
test('report: a crashed run fails, and both renderers name the crash', () => {
  const report = sampleReport({ crashed: 'TypeError: boom' });
  const summary = summarize(report);
  assert.ok(summary.failed >= 1);
  assert.equal(summary.exitCode, EXIT.FAILED);
  assert.ok(
    summary.failures.some(
      (entry) =>
        entry.where === 'run' && /crashed: TypeError: boom/.test(entry.what),
    ),
  );
  const table = renderTable(report);
  const lines = table.trimEnd().split('\n');
  assert.match(lines.at(-2), /^HARNESS CRASHED: TypeError: boom/);
  assert.match(lines.at(-1), /^RESULT: \d+ passed, [1-9]\d* failed/);
  const md = renderMarkdown(report);
  assert.match(md, /\*\*RESULT:[^\n]*Harness crashed: TypeError: boom/);
  const failed = md.slice(
    md.indexOf('## Failed'),
    md.indexOf('## Left on purpose'),
  );
  assert.match(failed, /run: the harness crashed: TypeError: boom/);
  // A clean report is unchanged.
  assert.equal(summarize(sampleReport()).exitCode, EXIT.OK);
  assert.doesNotMatch(renderTable(sampleReport()), /CRASHED/);
});

test('report: a phase cut short or never reached is listed under Could not verify', () => {
  const phases = settlePhases(
    { layers: 'ran', cameras: 'started' },
    ['layers', 'cameras', 'features'],
    'the harness crashed: TypeError: boom',
  );
  assert.equal(phases.layers, 'ran');
  assert.match(phases.cameras, /^cut short: .*crashed: TypeError: boom/);
  assert.match(phases.features, /^not run: .*crashed: TypeError: boom/);
  // A phase that the run did not ask for is not added.
  assert.deepEqual(settlePhases({ layers: 'ran' }, ['layers'], null), {
    layers: 'ran',
  });
  // A phase still 'started' with no reason is still cut short.
  assert.match(
    settlePhases({ cameras: 'started' }, ['cameras'], null).cameras,
    /^cut short/,
  );
  const md = renderMarkdown(sampleReport({ phases }));
  const cannot = md.slice(
    md.indexOf('## Could not verify'),
    md.indexOf('## Failed'),
  );
  assert.match(cannot, /The cameras phase: cut short/);
  assert.match(cannot, /The features phase: not run/);
  assert.match(
    renderTable(sampleReport({ phases })),
    /phase cameras {2}cut short/,
  );
});

test('desktop log: a page error between the harness start and the attach is judged', () => {
  const start = Date.parse('2026-11-20T10:00:00.000Z');
  const attach = Date.parse('2026-11-20T10:01:30.000Z');
  // The attach time wins over the session start; without a session, the run start.
  assert.equal(attachTime({ startedAt: start, attachedAt: attach }, 1), attach);
  assert.equal(attachTime({ startedAt: start }, 1), start);
  assert.equal(attachTime(null, 7), 7);
  const text = [
    '2026-11-20T10:00:40.000Z page-error TypeError: cold first load broke',
    '2026-11-20T10:00:41.000Z page-warning [Init] Google 3D Tiles unavailable',
    '2026-11-20T10:01:40.000Z page-error TypeError: seen by the harness itself',
  ].join('\n');
  const found = desktopLogFindings(text, {
    attachedAt: attachTime({ startedAt: start, attachedAt: attach }, start),
    origin: 'http://localhost:4311',
    keys: {},
  });
  assert.ok(found.failures.some((entry) => /cold first load/.test(entry.line)));
  assert.equal(found.later, 1);
  // The keyless-globe warning from the same gap is judged too (and fails).
  assert.ok(found.failures.some((entry) => /3D Tiles/.test(entry.line)));
  assert.equal(found.failures.length, 2);
});

test('desktop log: a fresh start whose first load failed is judged in full, with no previous report', () => {
  // The app retries a failed load and reloads after a renderer crash
  // (desktop/src/main.js), so the first document's lines can precede the
  // attached one; with no earlier run of the same label nothing is skipped.
  const attachedAt = Date.parse('2026-11-21T09:33:30.000Z');
  const text = [
    '2026-11-21T09:32:38.481Z app pid=1 version=0.1.0 packaged=true',
    '2026-11-21T09:32:40.000Z page-error load failed -102 ERR_CONNECTION_REFUSED',
    '2026-11-21T09:32:41.000Z page-error Uncaught TypeError: boot broke in the first document',
  ].join('\n');
  const found = desktopLogFindings(text, {
    attachedAt,
    // A document time skips nothing (the earlier rule of 2026-11-21 did).
    documentAt: Date.parse('2026-11-21T09:32:42.000Z'),
    seen: desktopSeen(null),
    origin: 'http://127.0.0.1:4311',
    keys: {},
  });
  assert.equal(found.failures.length, 2);
  assert.equal(found.earlier, 0);
  assert.deepEqual(found.earlierLines, []);
});

test('desktop log: only the bytes an earlier valid run of the same app read are earlier', () => {
  const head = [
    '2026-11-21T09:32:38.481Z app pid=29855 version=0.1.0 packaged=true',
    '2026-11-21T09:40:01.475Z page-warning [Data:Transit] capmetro-austin poll failed: transit proxy HTTP 504',
    '2026-11-21T09:41:40.958Z page-warning Allow attribute will take precedence over ‘allowfullscreen’.',
    '2026-11-21T09:45:00.000Z failure server-exit',
    '',
  ].join('\n');
  // The first run's report recorded where the log ended when it read it.
  const mark = desktopLogMark(head);
  assert.deepEqual(mark, {
    bytes: Buffer.byteLength(head),
    appLine:
      '2026-11-21T09:32:38.481Z app pid=29855 version=0.1.0 packaged=true',
  });
  // The record survives the report scrub unchanged.
  assert.deepEqual(scrubReport({ serverLog: { desktop: { seen: mark } } }), {
    serverLog: { desktop: { seen: mark } },
  });
  const text = `${head}${[
    '2026-11-21T09:47:00.000Z page-error load failed -102 ERR_CONNECTION_REFUSED',
    '2026-11-21T09:48:15.000Z page-error TypeError: the attached document broke',
    '2026-11-21T09:54:03.205Z page-warning [Data:Transit] capmetro-austin poll failed: transit proxy HTTP 504',
  ].join('\n')}`;
  const attachedAt = Date.parse('2026-11-21T09:48:20.000Z');
  const previous = sampleReport({
    target: { origin: 'http://127.0.0.1:4311', mode: 'connect' },
    serverLog: { desktop: { seen: mark, inherited: null } },
  });
  const options = {
    attachedAt,
    origin: 'http://127.0.0.1:4311',
    keys: {},
  };
  const found = desktopLogFindings(text, {
    ...options,
    seen: desktopSeen(previous),
  });
  assert.equal(found.earlier, 2);
  assert.deepEqual(
    found.earlierLines.map((entry) => entry.line),
    [
      'page-warning [Data:Transit] capmetro-austin poll failed: transit proxy HTTP 504',
      'page-warning Allow attribute will take precedence over ‘allowfullscreen’.',
    ],
  );
  assert.equal(found.later, 1);
  // A failure line always fails; a page line after the mark is judged by text.
  assert.deepEqual(
    found.failures.map((entry) => entry.line),
    [
      'failure server-exit',
      'page-error load failed -102 ERR_CONNECTION_REFUSED',
      'page-error TypeError: the attached document broke',
    ],
  );
  // Without a previous report every early line is judged, as before.
  assert.equal(desktopLogFindings(text, options).failures.length, 5);
  // Another app session (its own first line) or a log shorter than the mark
  // (started afresh or rotated) is not the log the earlier run read.
  const other = text.replace('pid=29855', 'pid=31000');
  assert.equal(
    desktopLogFindings(other, { ...options, seen: mark }).failures.length,
    5,
  );
  const short = head.slice(0, 120);
  assert.equal(
    desktopLogFindings(short, { ...options, seen: mark }).earlier,
    0,
  );
  const rotated = text.split('\n').slice(1).join('\n');
  assert.equal(desktopLogMark(rotated).appLine, null);
  assert.equal(
    desktopLogFindings(rotated, {
      ...options,
      seen: { bytes: 10, appLine: null },
    }).failures.length,
    5,
  );
});

test('desktop log: an invalid previous run passes on only what the last valid run read', () => {
  const mark = { bytes: 400, appLine: '2026-11-21T09:32:38.481Z app pid=1' };
  const own = { bytes: 900, appLine: mark.appLine };
  const connect = { origin: 'http://127.0.0.1:4311', mode: 'connect' };
  const valid = sampleReport({
    target: connect,
    serverLog: { desktop: { seen: own, inherited: mark } },
  });
  assert.deepEqual(desktopSeen(valid), own);
  // Its verdicts do not stand, so what it alone read is judged again.
  const invalid = { ...valid, invalid: 'the tree changed during the run' };
  assert.deepEqual(desktopSeen(invalid), mark);
  assert.deepEqual(desktopSeen({ ...valid, crashed: 'TypeError: boom' }), mark);
  assert.equal(
    desktopSeen({
      ...invalid,
      serverLog: { desktop: { seen: own, inherited: null } },
    }),
    null,
  );
  // A launch-mode report, a missing section or a malformed mark is no record.
  assert.equal(
    desktopSeen(sampleReport({ serverLog: { desktop: { seen: own } } })),
    null,
  );
  assert.equal(desktopSeen(sampleReport({ target: connect })), null);
  for (const seen of [
    { bytes: -1, appLine: mark.appLine },
    { bytes: '400', appLine: mark.appLine },
    { bytes: 400, appLine: '' },
    { bytes: 400 },
    'x',
  ])
    assert.equal(
      desktopSeen(
        sampleReport({ target: connect, serverLog: { desktop: { seen } } }),
      ),
      null,
    );
});

test('report: earlier desktop-log lines and the hints of a combined server log are listed', () => {
  const report = sampleReport({
    serverLog: {
      mixed: {
        file: 'server.log',
        mode: 'checked by keyword',
        lines: [],
        failed: 0,
        hints: [
          {
            line: '[CCTV] camera frame unavailable: id=cat-sct-sc29 pack=catalonia reason=timeout',
            count: 2,
          },
        ],
      },
      desktop: {
        file: 'desktop.log',
        failures: [],
        judged: [],
        later: 3,
        earlier: 2,
        earlierLines: [
          {
            line: 'page-warning [Data:Transit] capmetro-austin poll failed: transit proxy HTTP 504',
            count: 2,
          },
        ],
      },
    },
  });
  const table = renderTable(report);
  assert.match(
    table,
    /SERVER LOG mixed \(checked by keyword\): 0 distinct lines, 0 failing or unjudged, 1 hints/,
  );
  assert.match(
    table,
    /DESKTOP LOG: 0 failing lines, 2 earlier lines read by an earlier run/,
  );
  assert.match(
    table,
    /\n {2}earlier {2}page-warning \[Data:Transit\] capmetro-austin poll failed: transit proxy HTTP 504 {2}×2/,
  );
  const md = renderMarkdown(report);
  assert.match(
    md,
    /- mixed hint: \[CCTV\] camera frame unavailable: id=cat-sct-sc29 pack=catalonia reason=timeout ×2/,
  );
  assert.match(
    md,
    /- desktop log, read by an earlier run \(not judged again\): page-warning \[Data:Transit\] capmetro-austin poll failed: transit proxy HTTP 504 ×2/,
  );
  // Lines the server log judged as information but that carry a hint word.
  const judged = classifyServerLog(
    [
      '[CCTV] camera frame unavailable: id=cat-sct-sc29 pack=catalonia reason=timeout',
      '[CCTV] camera frame unavailable: id=cat-sct-sc29 pack=catalonia reason=timeout',
      '[vite] ready in 250 ms',
    ].join('\n'),
    { combined: true, packs: [], items: new Map(), tolerated: new Set() },
  );
  assert.deepEqual(logHints(judged.lines), [
    {
      line: '[CCTV] camera frame unavailable: id=cat-sct-sc29 pack=catalonia reason=timeout',
      count: 2,
    },
  ]);
});

test('compare: a report the harness declared invalid, interrupted or crashed is refused', async () => {
  assert.equal(reportProblem(sampleReport()), null);
  assert.match(
    reportProblem(sampleReport({ invalid: 'the tree changed' })),
    /not a valid run: the tree changed/,
  );
  assert.match(
    reportProblem(sampleReport({ interrupted: 'SIGINT' })),
    /interrupted: SIGINT/,
  );
  assert.match(
    reportProblem(sampleReport({ crashed: 'boom' })),
    /the harness crashed: boom/,
  );
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'qa-all-layers-compare-'));
  try {
    const a = join(dir, 'a.json');
    const b = join(dir, 'b.json');
    writeFileSync(a, JSON.stringify(sampleReport()));
    writeFileSync(
      b,
      JSON.stringify(
        sampleReport({
          label: 'app',
          invalid: 'the tree changed during the run',
        }),
      ),
    );
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--compare', a, b, '--out-dir', dir],
      {
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    assert.equal(result.status, EXIT.INVALID);
    assert.match(result.stderr, /b\.json.*not a valid run: the tree changed/);
    const clean = spawnSync(
      process.execPath,
      [SCRIPT, '--compare', a, a, '--out-dir', dir],
      {
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    assert.equal(clean.status, EXIT.OK);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('layers: an --only id the app does not have is a failed record, not nothing', () => {
  const present = new Map([
    ['flights', false],
    ['cctv', false],
    ['extra-layer', false],
  ]);
  const plain = layerOrder({ present, only: [], skip: [] });
  assert.ok(plain.order.includes('flights'));
  assert.ok(plain.order.includes('extra-layer'));
  assert.deepEqual(plain.missing, []);
  const typo = layerOrder({ present, only: ['flight', 'cctv'], skip: [] });
  assert.deepEqual(typo.order, ['cctv']);
  assert.deepEqual(typo.missing, ['flight']);
  // A planned id is not "missing" here: the loop records that one itself.
  const planned = layerOrder({ present, only: ['weather-radar'], skip: [] });
  assert.deepEqual(planned.order, ['weather-radar']);
  assert.deepEqual(planned.missing, []);
  assert.deepEqual(
    layerOrder({ present, only: [], skip: ['cctv'] }).order.includes('cctv'),
    false,
  );
});

function evalPage(answers) {
  const queue = [...answers];
  const page = {
    calls: [],
    async evaluate(fn, arg) {
      page.calls.push(arg);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === 'function' ? next() : next;
    },
  };
  return page;
}

test('layers: a layer still on after the switch-off wait fails its attempt, and the rest are switched off', async () => {
  const on = { enabled: true, lifecycleState: 'enabled' };
  const off = { enabled: false, lifecycleState: 'disabled' };
  assert.deepEqual(
    await waitLayerOff(evalPage([on, off]), 'flights', {
      timeoutMs: 1000,
      pollMs: 0,
    }),
    { off: true },
  );
  const stuck = await waitLayerOff(evalPage(Array(200).fill(on)), 'flights', {
    timeoutMs: 30,
    pollMs: 1,
  });
  assert.equal(stuck.off, false);
  // An unreadable page is not "still on": the next check reads it.
  const gone = await waitLayerOff(
    {
      evaluate: async () => {
        throw new Error('Target closed');
      },
    },
    'flights',
    { timeoutMs: 30, pollMs: 1 },
  );
  assert.equal(gone.off, null);
  const attempt = { status: 'LOADED', note: 'OpenSky', fails: false };
  markStuckOn(attempt);
  assert.equal(attempt.status, 'FAILED');
  assert.equal(attempt.fails, true);
  assert.match(attempt.note, /did not switch off within 15 s/);
  assert.match(attempt.note, /OpenSky/);
  const page = evalPage([true]);
  const done = await isolateLayers(page, 'user', { settleMs: 0 });
  assert.equal(done.ok, true);
  assert.deepEqual(page.calls, ['user']);
});

test('cameras: the gap meter is stopped after the in-page camera check', async () => {
  const had = Object.hasOwn(globalThis, 'window');
  const before = globalThis.window;
  let ticks = 0;
  globalThis.window = {
    __qaGapTimer: setInterval(() => (ticks += 1), 5),
    __qaGap: { max: 0 },
  };
  try {
    const page = { evaluate: async (fn, arg) => fn(arg) };
    const result = await stopGapMeter(page);
    assert.equal(result.ok, true);
    assert.equal(Object.hasOwn(globalThis.window, '__qaGapTimer'), false);
    assert.equal(Object.hasOwn(globalThis.window, '__qaGap'), false);
    const seen = ticks;
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(ticks, seen);
  } finally {
    if (had) globalThis.window = before;
    else delete globalThis.window;
  }
});

test('cameras: a lost catalog is tolerated only on provider evidence, never on the live share', () => {
  const lost = { before: 36, kept: 0, ok: false };
  assert.equal(
    tolerationEvidence('pack:catalonia', {
      row: { keySet: null, lastError: null },
      baselineRow: lost,
      liveShare: 0.9,
    }),
    null,
  );
  assert.match(
    tolerationEvidence('pack:catalonia', {
      row: { keySet: null, lastError: 'timeout' },
      baselineRow: lost,
      liveShare: 0.9,
    }),
    /not answering: timeout/,
  );
  assert.equal(
    tolerationEvidence('pack:catalonia', {
      row: { keySet: null, lastError: null },
      baselineRow: lost,
      preExisting: { evidence: 'known since 2026-11-01' },
    }),
    'known since 2026-11-01',
  );
  // The approved tolerations still hold (rule 1).
  for (const item of ['pack:tarktee', 'pack:taiwan']) {
    const pre = PRE_EXISTING.find((entry) => entry.item === item);
    if (!pre) continue;
    assert.equal(
      tolerationEvidence(item, {
        row: { lastError: null },
        baselineRow: lost,
        preExisting: pre,
      }),
      pre.evidence,
    );
  }
});

// ── The camera server's final contract is the default ─────────────────────
test('cameras: /api/cctv/status must answer unless --no-pack-status', () => {
  const full = {
    status: 200,
    body: {
      packs: [],
      catalog: {},
      budgets: [{ name: 'ontario-511', limit: 9, windowMs: 60000, used: 0 }],
      frames: { held: 0, lastGoodRequests: 0, plainRequests: 0 },
    },
  };
  const required = { requirePackStatus: true };
  assert.equal(statusRouteProblem(full, required), null);
  assert.match(
    statusRouteProblem({ status: 404, body: { error: 'not found' } }, required),
    /GET \/api\/cctv\/status answered 404/,
  );
  assert.match(
    statusRouteProblem({ status: 0, error: 'timeout' }, required),
    /answered timeout/,
  );
  assert.match(
    statusRouteProblem({ status: 200, body: { packs: [] } }, required),
    /no budgets.*no frame counters/,
  );
  assert.match(
    statusRouteProblem(
      { status: 200, body: { ...full.body, frames: { held: 0 } } },
      required,
    ),
    /no last-good request counter/,
  );
  // An older server: only with the switch, and then a note, not a failure.
  assert.equal(
    statusRouteProblem({ status: 404 }, { requirePackStatus: false }),
    null,
  );
  assert.equal(parseArgs([], {}).requirePackStatus, true);
  const missing = sampleReport();
  missing.cameras.statusMissing = [
    'GET /api/cctv/status answered 404 (before the camera phase)',
  ];
  const summary = summarize(missing);
  assert.equal(summary.exitCode, 1);
  assert.deepEqual(
    summary.failures.map((failure) => [failure.where, failure.what]),
    [
      [
        'cameras',
        'GET /api/cctv/status answered 404 (before the camera phase)',
      ],
    ],
  );
  assert.equal(summarize(sampleReport()).exitCode, 0);
});

test("cameras: the page's pictures must be last-good requests", () => {
  const status = (lastGoodRequests) => ({
    frames: { held: 1, lastGoodRequests, plainRequests: 0 },
  });
  const required = { requirePackStatus: true };
  assert.deepEqual(lastGoodCheck(status(3), status(9), required), {
    lastGood: { before: 3, after: 9 },
    failure: null,
    note: null,
  });
  assert.equal(
    lastGoodCheck(status(3), status(3), required).failure,
    "the page's pictures are not last-good requests",
  );
  assert.match(
    lastGoodCheck({ frames: {} }, null, required).failure,
    /no last-good request counter/,
  );
  const old = lastGoodCheck({}, {}, { requirePackStatus: false });
  assert.equal(old.failure, null);
  assert.match(old.note, /could not verify/);

  const on = { required: true };
  assert.equal(
    frameSrcProblem(
      '/api/cctv/frame/354?label=Cam&city=Austin&ts=176&lastGood=1',
      on,
    ),
    null,
  );
  assert.equal(
    frameSrcProblem(
      'http://localhost:4311/api/cctv/frame/txdot-aus-1?lastGood=1&ts=2',
      on,
    ),
    null,
  );
  assert.match(
    frameSrcProblem('/api/cctv/frame/354?label=Cam&ts=176', on),
    /not a last-good request/,
  );
  assert.match(
    frameSrcProblem('/api/cctv/frame/354?lastGood=0', on),
    /not a last-good request/,
  );
  // Not a frame picture, or nothing to read: nothing to say.
  for (const src of [
    null,
    '',
    '/api/cctv/media/1?ts=3',
    'data:image/svg+xml,x',
  ])
    assert.equal(frameSrcProblem(src, on), null, String(src));
  assert.equal(
    frameSrcProblem('/api/cctv/frame/354?ts=176', { required: false }),
    null,
  );
});

// ── Review fixes (2026-11-21) ─────────────────────────────────────────────
test('cameras: only a picture that really shows and has a src can be broken', () => {
  const img = (over = {}) => ({
    src: '/api/cctv/frame/354?ts=1&lastGood=1',
    displayed: true,
    opacity: '1',
    visibility: 'visible',
    complete: true,
    naturalWidth: 640,
    ...over,
  });
  // The hidden slot while no picture is settled: no src, opacity 0.
  const empty = panelImages([
    img({ src: null, opacity: '0', naturalWidth: 0 }),
  ]);
  assert.deepEqual(empty, { shown: 0, complete: 0, broken: [] });
  // A src but transparent, or hidden: not shown, so not broken.
  assert.deepEqual(
    panelImages([img({ opacity: '0', naturalWidth: 0 })]).broken,
    [],
  );
  assert.deepEqual(
    panelImages([img({ visibility: 'hidden', naturalWidth: 0 })]).broken,
    [],
  );
  assert.deepEqual(
    panelImages([img({ displayed: false, naturalWidth: 0 })]).broken,
    [],
  );
  assert.deepEqual(panelImages([img({ src: '', naturalWidth: 0 })]).broken, []);
  // Shown, with a src, loaded, and no pixels: broken.
  assert.deepEqual(panelImages([img({ naturalWidth: 0 })]), {
    shown: 1,
    complete: 0,
    broken: ['/api/cctv/frame/354?ts=1&lastGood=1'],
  });
  // A good picture, and one still loading.
  assert.deepEqual(
    panelImages([img(), img({ complete: false, naturalWidth: 0 })]),
    {
      shown: 2,
      complete: 1,
      broken: [],
    },
  );
  assert.deepEqual(panelImages(null), { shown: 0, complete: 0, broken: [] });
});

test('cameras: the picture recovers after the hold only with a new, complete src', () => {
  const release = { src: '/api/cctv/frame/354?ts=10&lastGood=1' };
  const reading = (over = {}) => ({
    src: '/api/cctv/frame/354?ts=12&lastGood=1',
    srcComplete: true,
    broken: [],
    ...over,
  });
  // The old picture kept on screen is not a recovery.
  assert.equal(
    recoveredAfterHold(release, reading({ src: release.src })),
    false,
  );
  // A newly settled picture is.
  assert.equal(recoveredAfterHold(release, reading()), true);
  // No picture at all is not.
  assert.equal(recoveredAfterHold(release, reading({ src: '' })), false);
  assert.equal(recoveredAfterHold(release, reading({ src: null })), false);
  // A new src that is not drawn yet, or a broken image beside it, is not.
  assert.equal(
    recoveredAfterHold(release, reading({ srcComplete: false })),
    false,
  );
  assert.equal(recoveredAfterHold(release, reading({ broken: ['/x'] })), false);
  // Nothing on screen at the release: any complete picture is new.
  assert.equal(recoveredAfterHold({ src: null }, reading()), true);
  assert.equal(recoveredAfterHold(null, reading()), true);
});

test('cameras: a picture that changes during the hold got past the interception', () => {
  const baseline = {
    src: '/api/cctv/frame/354?ts=10&lastGood=1',
    activeId: '354',
  };
  assert.equal(holdReadingProblem(baseline, { ...baseline }), null);
  assert.equal(holdReadingProblem(null, { ...baseline }), null);
  assert.deepEqual(
    holdReadingProblem(baseline, {
      src: '/api/cctv/frame/354?ts=11&lastGood=1',
      activeId: '354',
    }),
    {
      kind: 'fail',
      text: 'the picture changed while it was held, so a request got past the interception',
    },
  );
  // The placeholder instead of the picture needs no request.
  assert.equal(
    holdReadingProblem(baseline, { src: null, activeId: '354' }),
    null,
  );
  assert.equal(
    holdReadingProblem(baseline, { src: '', activeId: '354' }),
    null,
  );
  const moved = holdReadingProblem(baseline, {
    src: '/api/cctv/frame/9?ts=11&lastGood=1',
    activeId: '9',
  });
  assert.equal(moved.kind, 'unverified');
  assert.match(
    moved.text,
    /active camera changed during the hold \(354 to 9\)/,
  );
});

test('cameras: a hold with nothing held is not a pass', () => {
  assert.equal(heldStepStatus({ held: false, failures: [] }), 'not run');
  assert.equal(heldStepStatus({ held: true, failures: [] }), 'PASS');
  assert.equal(heldStepStatus({ held: true, failures: ['x'] }), 'FAILED');
  assert.equal(heldStepStatus({ held: false, failures: ['x'] }), 'FAILED');
  assert.equal(
    heldStepStatus({ held: true, failures: [], unverified: 'camera moved' }),
    'not run',
  );
  // renderMarkdown lists a hold with nothing held under "Could not verify".
  const report = sampleReport();
  report.cameras.page = {
    status: 'PASS',
    failures: [],
    notes: [],
    slowStep: {
      status: heldStepStatus({ held: false, failures: [] }),
      note: 'the active camera asked for no picture while it was held (nothing to hold)',
    },
  };
  const md = renderMarkdown(report);
  const cannot = md.slice(
    md.indexOf('## Could not verify'),
    md.indexOf('## Failed'),
  );
  assert.match(
    cannot,
    /Slow and failed pictures in the page: the active camera asked for no picture/,
  );
});

test('layers: the HUD line is judged only after a HUD redraw could have happened', () => {
  assert.equal(HUD_PROOF_AFTER_MS, 16000);
  const origin = 'http://localhost:4173';
  const plan = planFor('local-firms');
  const keyNotSet = {
    status: 'KEY NOT SET',
    note: 'NASA FIRMS · LIVE · KEY REQUIRED',
    count: 0,
    settled: true,
  };
  const judge = (hudReadings) =>
    judgeAttempt({ plan, verdict: keyNotSet, events: [], origin, hudReadings });
  // A reading before the HUD interval has passed is not proof.
  const early = judge([{ afterMs: 5000, text: 'NORMAL GLOBAL SECTOR' }]);
  assert.equal(early.status, 'FAILED');
  assert.match(early.note, /not read 16 s or more after the layer settled/);
  assert.equal(judge([]).status, 'FAILED');
  // A late clean reading is proof; an early UNAVAILABLE was drawn before.
  assert.equal(
    judge([
      { afterMs: 3000, text: 'UNAVAILABLE | NORMAL GLOBAL SECTOR' },
      { afterMs: 16200, text: 'NORMAL GLOBAL SECTOR' },
    ]).status,
    'KEY NOT SET',
  );
  // Any late reading that still says UNAVAILABLE fails.
  const late = judge([
    { afterMs: 16200, text: 'NORMAL GLOBAL SECTOR' },
    { afterMs: 17300, text: 'UNAVAILABLE | NORMAL GLOBAL SECTOR' },
  ]);
  assert.equal(late.status, 'FAILED');
  assert.match(late.note, /still says UNAVAILABLE/);
  // A layer whose key is set is not judged on the HUD line.
  assert.equal(
    judgeAttempt({
      plan,
      verdict: { status: 'LOADED', note: '', count: 4, settled: true },
      events: [],
      origin,
      hudReadings: [],
    }).status,
    'LOADED',
  );
});

test('layers: a noisy keyless layer is never tolerated as a provider outage', () => {
  const origin = 'http://localhost:4173';
  const judged = judgeAttempt({
    plan: planFor('local-firms'),
    verdict: {
      status: 'KEY NOT SET',
      note: 'NASA FIRMS · LIVE · KEY REQUIRED',
      count: 0,
      settled: true,
    },
    origin,
    events: [
      {
        kind: 'response',
        status: 503,
        url: `${origin}/api/firms`,
        verdict: 'ignored',
      },
      { kind: 'console', text: 'fail', verdict: 'fail' },
    ],
  });
  assert.equal(judged.status, 'FAILED');
  const record = {
    item: 'layer:local-firms',
    status: judged.status,
    loadStatus: 'KEY NOT SET',
    note: judged.note,
    fails: true,
    providerStatuses: judged.providerStatuses,
  };
  const out = layerToleration({ ...record }, { named: true });
  assert.equal(out.status, 'FAILED');
  assert.equal(out.fails, true);
  assert.equal(out.toleration, 'toleration refused: no evidence');
  // Even when the load status was lost, the note alone refuses it.
  assert.equal(
    layerToleration({ ...record, loadStatus: 'FAILED' }, { named: true })
      .status,
    'FAILED',
  );
  // A refused key is refused, as before.
  assert.equal(
    layerToleration(
      {
        item: 'layer:flights',
        status: 'FAILED',
        loadStatus: 'FAILED',
        note: 'OpenSky refused the key',
        fails: true,
        providerStatuses: [503],
      },
      { named: true },
    ).status,
    'FAILED',
  );
  // A real provider outage on a named layer is still tolerated.
  const outage = layerToleration(
    {
      item: 'layer:weather-radar',
      status: 'FAILED',
      loadStatus: 'FAILED',
      note: 'radar feed unavailable',
      fails: true,
      providerStatuses: [503],
    },
    { named: true },
  );
  assert.equal(outage.status, 'TOLERATED');
  assert.equal(
    outage.evidence,
    "the app's own proxy answered 503 for the provider",
  );
  // Not named: untouched.
  assert.equal(
    layerToleration(
      {
        item: 'layer:x',
        status: 'FAILED',
        note: '',
        fails: true,
        providerStatuses: [503],
      },
      { named: false },
    ).status,
    'FAILED',
  );
});

test('report: the compare also covers the in-page camera check, budgets and the server log', () => {
  const a = sampleReport();
  a.cameras.page = { status: 'PASS', failures: [] };
  const b = sampleReport({ label: 'app' });
  b.cameras.page = {
    status: 'FAILED',
    failures: ['a broken image in the camera panel: /x'],
  };
  const result = compareReports(a, b);
  const row = (item) => result.rows.find((entry) => entry.item === item);
  assert.deepEqual(row('cameras:page'), {
    item: 'cameras:page',
    a: 'PASS',
    b: 'FAILED',
    same: false,
  });
  assert.deepEqual(
    result.regressions.map((entry) => entry.item),
    ['cameras:page'],
  );
  assert.equal(result.exitCode, 1);
  assert.equal(row('budget:ontario-511').same, true);
  assert.equal(row('log').a, 'PASS');
  // A budget overrun and a failing server log line only in b are regressions.
  const c = sampleReport({ label: 'app' });
  c.cameras.budgets.after = [
    { name: 'ontario-511', limit: 9, windowMs: 60000, used: 12 },
  ];
  c.serverLog = {
    stderr: { lines: [{ line: 'TypeError: x', count: 1, verdict: 'fail' }] },
  };
  assert.deepEqual(
    compareReports(sampleReport(), c)
      .regressions.map((entry) => entry.item)
      .sort(),
    ['budget:ontario-511', 'log'],
  );
  // Both the same: no regression.
  assert.equal(compareReports(a, a).exitCode, 0);
});

// ── Review fixes, third pass (2026-11-21) ──────────────────────────────────
/** The warm fixture's fetch, failing the terrain requests `fails` picks. */
function failingTerrain(fx, fails, { rootDown = false } = {}) {
  const inner = fx.deps.fetchImpl;
  let terrain = 0;
  let roots = 0;
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === '/') {
      roots += 1;
      if (rootDown && roots > 1) throw new TypeError('fetch failed');
    }
    if (path === '/api/terrain/heights') {
      const n = terrain;
      terrain += 1;
      if (fails(n, fx)) {
        fx.urls.push(String(url));
        throw new TypeError('fetch failed');
      }
    }
    return inner(url);
  };
}

test('terrain warm-up: one dropped answer is asked again after a short pause', async () => {
  const fx = warmFixture({ cameras: 3 });
  const record = await runWarmTerrain(
    WARM_ORIGIN,
    {},
    { ...fx.deps, fetchImpl: failingTerrain(fx, (n) => n === 0) },
  );
  assert.equal(record.complete, true);
  assert.deepEqual(record.incomplete, []);
  assert.deepEqual(fx.sleeps, [5000, 20_000]);
  // The server is asked whether it is still there before the chunk again.
  const paths = fx.urls.map((url) => new URL(url).pathname);
  assert.deepEqual(paths.slice(0, 5), [
    '/',
    '/api/cctv/sources',
    '/api/terrain/heights',
    '/',
    '/api/terrain/heights',
  ]);
  assert.equal(fx.written.length, 1);
});

test('terrain warm-up: a server that stops answering mid-run writes no record (exit 2)', async () => {
  const stopped = (error) =>
    error instanceof HarnessExit &&
    error.exitCode === EXIT.INVALID &&
    /the server stopped answering during the warm-up.*repeat the warm-up when the server is quiet/.test(
      error.message,
    );
  // The same chunk gets no answer twice, though the page still loads.
  const twice = warmFixture({ cameras: 130 });
  await assert.rejects(
    runWarmTerrain(
      WARM_ORIGIN,
      {},
      { ...twice.deps, fetchImpl: failingTerrain(twice, (n) => n >= 1) },
    ),
    stopped,
  );
  assert.equal(twice.written.length, 0);
  // The server itself is gone after one dropped chunk.
  const gone = warmFixture({ cameras: 130 });
  await assert.rejects(
    runWarmTerrain(
      WARM_ORIGIN,
      {},
      {
        ...gone.deps,
        fetchImpl: failingTerrain(gone, (n) => n === 1, { rootDown: true }),
      },
    ),
    stopped,
  );
  assert.equal(gone.written.length, 0);
  // Gone during the cache check after the cache write.
  const late = warmFixture({ cameras: 3 });
  await assert.rejects(
    runWarmTerrain(
      WARM_ORIGIN,
      {},
      {
        ...late.deps,
        fetchImpl: failingTerrain(late, (_, fx) => fx.sleeps.includes(20_000)),
      },
    ),
    stopped,
  );
  assert.equal(late.written.length, 0);
});

test('terrain warm-up: a slow cache check is recorded as such and excuses nothing', async () => {
  const fx = warmFixture({
    cameras: 3,
    verify: { 1: { status: 200, ms: 400 } },
  });
  const record = await runWarmTerrain(WARM_ORIGIN, {}, fx.deps);
  assert.deepEqual(record.incomplete, []);
  assert.equal(record.complete, false);
  assert.equal(record.verifyFailed, true);
  assert.equal(record.stoppedBy, 'cache check');
  assert.equal(
    fx.lines.at(-1),
    'terrain warm-up: 1 of 1 chunks answered, 0 went upstream, 0 waits; the cache check failed (1 of 1 checked chunks not from the cache): run --warm-terrain again',
  );
  // Every chunk was answered: nothing is left to excuse.
  assert.equal(tolerationEvidence('terrain-backfill', { warm: record }), null);
  assert.match(
    terrainRefusalNote(record),
    /cache check failed.*--warm-terrain again/,
  );
  // An older record without the flag, and one with no list, excuse nothing.
  assert.equal(
    tolerationEvidence('terrain-backfill', {
      warm: { complete: false, chunks: 3, incomplete: [] },
    }),
    null,
  );
  assert.equal(
    tolerationEvidence('terrain-backfill', { warm: { complete: false } }),
    null,
  );
  // A complete, fresh run keeps the old refusal note; so does a good run.
  assert.match(terrainRefusalNote({ complete: true }), /less than 24 h ago/);
  const good = warmFixture({ cameras: 3 });
  const done = await runWarmTerrain(WARM_ORIGIN, {}, good.deps);
  assert.equal(done.verifyFailed, false);
  assert.equal(done.stoppedBy, null);
  // A chunk left incomplete with a failed check still has its evidence.
  assert.match(
    tolerationEvidence('terrain-backfill', {
      warm: {
        complete: false,
        chunks: 3,
        incomplete: [{ index: 1 }],
        verifyFailed: true,
      },
    }),
    /1 of 3/,
  );
});

test('features: voice is not pressed where the press is not harmless', () => {
  const OAUTH = 'ChatGPT sign-in is selected: a real session would start';
  const MIC =
    'could not verify: Gemini opens the microphone before it asks for its token';
  // ChatGPT sign-in selected: the token route would start a real session.
  assert.deepEqual(aiStepPlan('openai', UNSET, { cloudAuth: 'oauth' }), {
    provider: 'openai',
    voice: false,
    chat: true,
    voiceSkip: OAUTH,
  });
  assert.equal(
    aiStepPlan(null, UNSET, { cloudAuth: ' OAuth ' }).voiceSkip,
    OAUTH,
  );
  // Gemini in the packaged app: the real microphone prompt.
  assert.deepEqual(aiStepPlan('gemini', UNSET, { mode: 'connect' }), {
    provider: 'gemini',
    voice: false,
    chat: true,
    voiceSkip: MIC,
  });
  // Safe: Gemini in the launched browser (fake media), ChatGPT sign-in
  // applies to OpenAI voice only; OpenAI with the API key in the app.
  assert.deepEqual(
    aiStepPlan('gemini', UNSET, { mode: 'launch', cloudAuth: 'oauth' }),
    { provider: 'gemini', voice: true, chat: true },
  );
  assert.deepEqual(
    aiStepPlan('openai', UNSET, { mode: 'connect', cloudAuth: 'api-key' }),
    { provider: 'openai', voice: true, chat: true },
  );
  assert.deepEqual(aiStepPlan('openai', UNSET, { cloudAuth: null }), {
    provider: 'openai',
    voice: true,
    chat: true,
  });
  // The setting could not be read: nothing is pressed for OpenAI voice.
  assert.match(
    aiStepPlan('openai', UNSET, { cloudAuthRead: false }).voiceSkip,
    /could not verify/,
  );
  assert.equal(
    aiStepPlan('openai', UNSET, { cloudAuthRead: false }).voice,
    false,
  );
  // A set key is the judge's SKIPPED, as before: no extra reason.
  assert.deepEqual(
    aiStepPlan('openai', { ...UNSET, openai: true }, { cloudAuth: 'oauth' }),
    { provider: 'openai', voice: false, chat: false },
  );
});

test('features: a voice session that did not end in its key note is stopped', () => {
  for (const status of ['connecting', 'listening', 'live', 'speaking'])
    assert.equal(voiceStopNeeded(status), true, status);
  for (const status of ['idle', 'error', null, undefined, ''])
    assert.equal(voiceStopNeeded(status), false, String(status));
});

// ── Final camera contract, read from the real code (2026-11-21) ───────────
test("cameras: the defaults match the camera client's and server's real contract", () => {
  // Defaults: frame-state header, status route and lastGood=1 are required.
  const options = parseArgs([], {});
  assert.equal(options.requireFrameState, true);
  assert.equal(options.requirePackStatus, true);

  // The camera client's own picture address passes the lastGood=1 check.
  const camera = {
    id: 'txdot-aus-1',
    name: 'Cam 1',
    city: 'Austin',
    lat: 30.27,
    lon: -97.74,
    headingDeg: 90,
    fovDeg: 60,
    pitchDeg: -10,
  };
  const src = createCctvSource({
    fetchImpl: () => {
      throw new Error('no network in unit tests');
    },
  }).getFrameUrl(camera, 10_000);
  assert.ok(src.startsWith('/api/cctv/frame/'), src);
  assert.equal(frameSrcProblem(src, { required: true }), null, src);

  // Every literal frame state the server sends is one the harness knows.
  const server = readFileSync(
    new URL('../server/providers/cctv.js', import.meta.url),
    'utf8',
  );
  const states = new Set(
    [...server.matchAll(/'X-CCTV-Frame-State':\s*'([a-z]+)'/g)].map(
      (match) => match[1],
    ),
  );
  assert.ok(states.size > 0, 'the server names its frame states');
  for (const state of states)
    assert.ok(
      FRAME_STATE_LIVE.has(state) || state === 'offline',
      `unknown frame state ${state}`,
    );
  const picture = {
    http: 200,
    source: 'upstream-image',
    sniff: 'jpeg',
    bytes: 40000,
  };
  for (const state of ['live', 'stale'])
    assert.equal(classifyFrame({ ...picture, frameState: state }), 'LIVE');
  assert.equal(
    classifyFrame({ ...picture, frameState: 'offline' }),
    'PLACEHOLDER',
  );

  // The status route serves budgets and the last-good counter.
  const statusBlock = server.slice(
    server.indexOf("url.pathname === '/status'"),
  );
  assert.match(statusBlock.slice(0, 600), /budgets:/);
  assert.match(statusBlock.slice(0, 600), /lastGoodRequests/);
  const status = {
    status: 200,
    body: {
      packs: [],
      budgets: [{ name: 'ontario511', limit: 10, windowMs: 60000, used: 0 }],
      frames: { lastGoodRequests: 0, plainRequests: 0 },
    },
  };
  assert.equal(statusRouteProblem(status, options), null);
});

test('keys: --expect-keys and --expect-unset fail a key the server reports otherwise', () => {
  const options = parseArgs([
    '--expect-keys',
    'firms,aisstream',
    '--expect-unset=openai',
  ]);
  assert.deepEqual(options.expectKeys, ['firms', 'aisstream']);
  assert.deepEqual(options.expectUnset, ['openai']);
  assert.deepEqual(parseArgs([]).expectKeys, []);
  const base = {
    boot: { status: 'PASS' },
    keys: { firms: true, aisstream: false, openai: false },
    expectKeys: ['firms', 'aisstream'],
    expectUnset: ['openai'],
  };
  const summary = summarize(base);
  assert.equal(summary.exitCode, 1);
  assert.deepEqual(
    summary.failures.map((f) => f.where),
    ['key:aisstream'],
  );
  assert.equal(summary.passed, 3);
  const unknown = summarize({ ...base, keys: {}, expectKeys: ['firms'] });
  assert.ok(unknown.failures.some((f) => f.where === 'key:firms'));
  assert.ok(unknown.failures.some((f) => f.where === 'key:openai'));
  assert.equal(
    summarize({ ...base, keys: { ...base.keys, aisstream: true } }).exitCode,
    0,
  );
});
