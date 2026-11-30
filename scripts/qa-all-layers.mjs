#!/usr/bin/env node
/**
 * The all-layers harness: the end-of-night proof that God's Eye View boots
 * with a clean console, that each registered layer loads or is cleanly off for
 * a named reason, that every camera pack serves, and that a feature whose key
 * is missing says so quietly. One script with a pure, unit-tested core
 * (src/qaAllLayers.test.mjs imports it; nothing runs on import).
 *
 * Usage (from the repository root):
 *   node scripts/qa-all-layers.mjs --url http://localhost:4320 --label dev \
 *     [--server-stderr <file>] [--server-stdout <file>] [--baseline <file>] \
 *     [--require-packs austin,tfl] [--tolerate pack:tarktee,layer:rail@austin]
 *   node scripts/qa-all-layers.mjs --connect http://127.0.0.1:9339 --label app
 *   node scripts/qa-all-layers.mjs --warm-terrain --url http://localhost:4320
 *   node scripts/qa-all-layers.mjs --compare report-dev.json report-app.json
 *
 * The base address is --url, else QA_BASE_URL, else http://localhost:4173.
 * Exit codes: 0 every item passed or was skipped for a named reason; 1 an
 * item failed; 2 the run is not valid (target unreachable, hidden window,
 * locked screen, the tree changed under the run, a named log unreadable);
 * 3 the harness itself crashed (an unknown flag included).
 *
 * Key state is read from the server's own status JSON, never from .env, and
 * every string the harness prints or saves passes the scrub below first.
 * docs/QA-ALL-LAYERS.md explains every flag, status and allowlist entry.
 */
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redact, hookRenderErrors } from './qa-browserEvidence.mjs';
import { chromeExecutablePath } from './qa-chrome.mjs';
import { KEY_SETUP_KEYS } from '../src/keySetupCore.mjs';

export const EXIT = Object.freeze({ OK: 0, FAILED: 1, INVALID: 2, CRASHED: 3 });

/** An error that ends the run with a chosen exit code (2: not a valid run). */
export class HarnessExit extends Error {
  constructor(message, exitCode = EXIT.INVALID) {
    super(message);
    this.name = 'HarnessExit';
    this.exitCode = exitCode;
  }
}

/** A command line the harness cannot read; printed without a stack. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ── Q1: arguments ─────────────────────────────────────────────────────────

const DEFAULT_URL = 'http://localhost:4173';
const DEFAULT_OUT_DIR = 'qa-artifacts/all-layers';
const LABEL_PATTERN = /^[a-z0-9-]{1,24}$/;

/** Flags that take one value, and the option field each one fills. */
const VALUE_FLAGS = Object.freeze({
  '--url': 'url',
  '--connect': 'connect',
  '--label': 'label',
  '--out-dir': 'outDir',
  '--json': 'json',
  '--md': 'md',
  '--only': 'only',
  '--skip': 'skip',
  '--origin': 'origin',
  '--tolerate': 'tolerate',
  '--require-packs': 'requirePacks',
  '--per-pack': 'perPack',
  '--server-stderr': 'serverStderr',
  '--server-stdout': 'serverStdout',
  '--server-log': 'serverLog',
  '--desktop-log': 'desktopLog',
  '--baseline': 'baseline',
  '--write-baseline': 'writeBaseline',
  '--warm-max-min': 'warmMaxMin',
  '--expect-keys': 'expectKeys',
  '--expect-unset': 'expectUnset',
});

/** Switches, and the option field each one sets to the given value. */
const SWITCHES = Object.freeze({
  '--no-layers': ['layers', false],
  '--no-features': ['features', false],
  '--no-cameras': ['cameras', false],
  '--no-frames': ['frames', false],
  '--no-frame-state': ['requireFrameState', false],
  '--no-pack-status': ['requirePackStatus', false],
  '--software-gl': ['softwareGl', true],
  '--headful': ['headful', true],
});

const listOf = (value) =>
  String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

function addTolerations(tolerate, value) {
  for (const item of listOf(value)) {
    if (item === 'terrain-backfill') tolerate.terrainBackfill = true;
    else if (/^layer:[a-z0-9-]+(@[a-z0-9-]+)?$/.test(item))
      tolerate.layers.add(item.slice('layer:'.length));
    else if (/^pack:[a-z0-9-]+$/.test(item))
      tolerate.packs.add(item.slice('pack:'.length));
    else
      throw new UsageError(
        `Unknown toleration: ${item} (use layer:<id>, layer:<id>@<view>, pack:<pack> or terrain-backfill)`,
      );
  }
}

/**
 * Read the command line into one options object (Q1 table). Throws on an
 * unknown flag, a missing value, a bad label or a bad origin.
 * @param {string[]} argv the arguments after the script path
 * @param {Record<string, string|undefined>} [env]
 */
export function parseArgs(argv, env = process.env) {
  const envUrl = typeof env?.QA_BASE_URL === 'string' ? env.QA_BASE_URL : '';
  const options = {
    mode: 'run',
    url: envUrl || DEFAULT_URL,
    urlGiven: envUrl.length > 0,
    connect: null,
    label: null,
    outDir: DEFAULT_OUT_DIR,
    json: null,
    md: null,
    only: [],
    skip: [],
    layers: true,
    features: true,
    cameras: true,
    frames: true,
    softwareGl: false,
    headful: false,
    origin: 'user',
    tolerate: { layers: new Set(), packs: new Set(), terrainBackfill: false },
    requirePacks: [],
    expectKeys: [],
    expectUnset: [],
    perPack: 2,
    requireFrameState: true,
    requirePackStatus: true,
    serverStderr: null,
    serverStdout: null,
    serverLog: null,
    desktopLog: null,
    baseline: null,
    writeBaseline: null,
    warmMaxMin: 60,
    compare: null,
  };
  const modes = new Set();
  const args = [...argv];
  for (let index = 0; index < args.length; index += 1) {
    let flag = String(args[index]);
    let inline = null;
    const equals = flag.indexOf('=');
    if (flag.startsWith('--') && equals > 2) {
      inline = flag.slice(equals + 1);
      flag = flag.slice(0, equals);
    }
    const value = () => {
      if (inline !== null) return inline;
      const next = args[index + 1];
      if (next === undefined || String(next).startsWith('--'))
        throw new UsageError(`Missing value for ${flag}`);
      index += 1;
      return String(next);
    };
    if (Object.hasOwn(SWITCHES, flag) && inline === null) {
      const [field, setTo] = SWITCHES[flag];
      options[field] = setTo;
    } else if (flag === '--warm-terrain' && inline === null) {
      modes.add('warm-terrain');
    } else if (flag === '--compare' && inline === null) {
      const a = args[index + 1];
      const b = args[index + 2];
      if (
        a === undefined ||
        b === undefined ||
        String(a).startsWith('--') ||
        String(b).startsWith('--')
      )
        throw new UsageError(
          '--compare needs two report files: --compare <a.json> <b.json>',
        );
      options.compare = [String(a), String(b)];
      index += 2;
      modes.add('compare');
    } else if (Object.hasOwn(VALUE_FLAGS, flag)) {
      const field = VALUE_FLAGS[flag];
      const text = value();
      switch (field) {
        case 'url':
          options.url = text;
          options.urlGiven = true;
          break;
        case 'only':
        case 'skip':
        case 'requirePacks':
        case 'expectKeys':
        case 'expectUnset':
          options[field].push(...listOf(text));
          break;
        case 'tolerate':
          addTolerations(options.tolerate, text);
          break;
        case 'perPack': {
          const n = Number(text);
          if (!Number.isInteger(n) || n < 1)
            throw new UsageError(
              `--per-pack needs a whole number of at least 1, not ${text}`,
            );
          options.perPack = Math.min(2, n);
          break;
        }
        case 'warmMaxMin': {
          const n = Number(text);
          if (!Number.isFinite(n) || n <= 0)
            throw new UsageError(
              `--warm-max-min needs a positive number of minutes, not ${text}`,
            );
          options.warmMaxMin = n;
          break;
        }
        case 'origin':
          if (text !== 'user' && text !== 'programmatic')
            throw new UsageError(
              `--origin must be user or programmatic, not ${text}`,
            );
          options.origin = text;
          break;
        default:
          options[field] = text;
      }
    } else {
      throw new UsageError(`Unknown argument: ${flag}`);
    }
  }
  if (modes.size > 1)
    throw new UsageError('--warm-terrain and --compare cannot be combined');
  if (modes.size === 1) options.mode = [...modes][0];
  const httpAddress = (text, name) => {
    const url = parseUrl(text);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
      throw new UsageError(`${name} must be an http(s) address, not "${text}"`);
  };
  const urlFromFlag = !envUrl || options.url !== envUrl;
  httpAddress(options.url, urlFromFlag ? '--url' : 'QA_BASE_URL');
  if (options.connect !== null) httpAddress(options.connect, '--connect');
  if (
    options.connect !== null &&
    !options.layers &&
    !options.features &&
    !options.urlGiven
  )
    throw new UsageError(
      '--connect with --no-layers --no-features needs --url: no window is attached to read the app address from',
    );
  if (
    options.mode === 'warm-terrain' &&
    options.connect !== null &&
    !options.urlGiven
  )
    throw new UsageError(
      "--warm-terrain needs --url: it asks the app's server directly and attaches no window",
    );
  options.url = String(options.url).replace(/\/+$/, '');
  options.outDir = String(options.outDir).replace(/\/+$/, '') || '.';
  if (options.label === null) options.label = options.connect ? 'app' : 'dev';
  if (!LABEL_PATTERN.test(options.label))
    throw new UsageError(
      `--label must be 1 to 24 lower-case letters, digits or dashes, not "${options.label}"`,
    );
  options.json ??= `${options.outDir}/report-${options.label}.json`;
  options.md ??= `${options.outDir}/report-${options.label}.md`;
  return options;
}

// ── Q1: views and the layer plan ──────────────────────────────────────────

/**
 * Camera positions where a layer was observed to load (F5). `home` is the
 * boot camera, read by the boot check, so it is not listed here.
 */
export const VIEWS = Object.freeze({
  austin: Object.freeze({
    lat: 30.2672,
    lon: -97.7431,
    alt: 2500,
    heading: 0,
    pitch: -40,
  }),
  sandiego: Object.freeze({
    lat: 32.7,
    lon: -117.18,
    alt: 25000,
    heading: 0,
    pitch: -90,
  }),
  helsinki: Object.freeze({
    lat: 60.1699,
    lon: 24.9384,
    alt: 60000,
    heading: 0,
    pitch: -90,
  }),
});

const DEFAULT_MAX_SEC = 30;

function planEntry(id, kind, views, extras = {}) {
  return Object.freeze({
    id,
    kind,
    views: Object.freeze([...views]),
    maxSec: DEFAULT_MAX_SEC,
    ...extras,
  });
}

const HOME = ['home'];

/**
 * Every registered layer, in the order the layer phase visits them (Q1). A
 * layer the running app has and this list does not is a failure ("no plan").
 * kind: data | data-or-empty | key | config | interactive | hidden | cameras.
 */
export const LAYER_PLAN = Object.freeze([
  planEntry('flights', 'data', HOME, { keyCheck: 'opensky' }),
  ...[
    'military',
    'earthquakes',
    'air-quality',
    's2-ghostmaps',
    'drone-airspace',
    'news',
    'wildlife-sightings',
    'satellites',
    'rocket-launches',
    'radio',
    'wind',
    'weather-radar',
    'weather-satellite',
    'weather-lightning',
    'sea-marks',
    'ski-pistes',
    'local-datacenters',
    'local-dams',
    'telegeography-submarine-cables',
  ].map((id) => planEntry(id, 'data', HOME)),
  planEntry('shipwrecks', 'data', HOME, { maxSec: 60 }),
  ...['fire-perimeters', 'gnss-integrity', 'weather-cyclones'].map((id) =>
    planEntry(id, 'data-or-empty', HOME),
  ),
  planEntry('military-installations', 'data', ['home', 'sandiego']),
  // bikeshare needs a view below 48 km.
  planEntry('alpr-cameras', 'data', ['austin']),
  planEntry('bikeshare', 'data', ['austin']),
  planEntry('street-level', 'data', ['austin'], { keyCheck: 'mapillary' }),
  planEntry('traffic', 'data', ['austin'], {
    maxSec: 45,
    fallbackKey: 'tomtom',
  }),
  planEntry('transit', 'data', ['helsinki', 'austin'], { allViews: true }),
  planEntry('rail', 'data', ['helsinki', 'austin'], { allViews: true }),
  // The layer waits up to 30 s for its first position (src/layers/vessels/policy.js:14).
  planEntry('ais-live-vessels', 'key', HOME, { key: 'aisstream', maxSec: 60 }),
  // With a key the server reads three sources in turn (server/providers/firms.js).
  planEntry('local-firms', 'key', HOME, { key: 'firms', maxSec: 120 }),
  planEntry('osm-places', 'config', HOME, { configNote: /Overpass server/ }),
  ...['directions', 'recent-imagery', 'local-adsb'].map((id) =>
    planEntry(id, 'interactive', HOME),
  ),
  ...['bhote-koshi-2026', 'bhote-koshi-locator', 'military-awareness'].map(
    (id) => planEntry(id, 'hidden', HOME),
  ),
  // Last, and once per run: a cold catalog load took 45 s.
  planEntry('cctv', 'cameras', ['austin'], { maxSec: 120 }),
]);

const PLAN_BY_ID = new Map(LAYER_PLAN.map((entry) => [entry.id, entry]));

/** The plan entry of a layer, or null for a layer the plan does not know. */
export function planFor(id) {
  return PLAN_BY_ID.get(id) ?? null;
}

/**
 * Failures that were already there before tonight's changes, with their
 * evidence. They are still failures: the list only lets a named toleration be
 * accepted (Q5 tolerationEvidence).
 */
export const PRE_EXISTING = Object.freeze([
  Object.freeze({
    item: 'layer:transit@austin',
    evidence:
      'probe 2026-11-20 17:38 (austin.log): CapMetro feed unavailable, /api/transit/vehicles/capmetro-austin answered 504',
    until: 'C1',
  }),
  Object.freeze({
    item: 'layer:rail@austin',
    evidence:
      'probe 2026-11-20 17:38 (austin.log): CapMetro feed unavailable, /api/rail/trains/capmetro-rail answered 504',
    until: 'C1',
  }),
  Object.freeze({
    item: 'pack:tarktee',
    evidence:
      'dev server log 2026-11-20, unmodified code, all three catalog loads: [CCTV] Tarktee DATEX download error: The operation was aborted due to timeout',
    until: 'the provider answers',
  }),
  Object.freeze({
    item: 'pack:taiwan',
    evidence:
      'dev server log 2026-11-20, unmodified code, two of three catalog loads: [CCTV] Taiwan Freeway camera download failed (fetch failed); the pack ran on its Highway Bureau list',
    until: 'the provider answers',
  }),
]);

// ── Q1: layer verdicts ────────────────────────────────────────────────────

/** Layer statuses that are user guidance, not feed faults (src/loadingFeedback.js GUIDANCE_STATUSES). */
export const GUIDANCE_STATUSES = Object.freeze(['zoom-in', 'empty', 'idle']);

/** Statuses that pass, are skipped for a named reason, or fail (Q1, Q6). */
export const LAYER_PASS = Object.freeze([
  'LOADED',
  'LOADED-EMPTY',
  'LOADED-PARTIAL',
  'LOADED-FALLBACK',
]);
export const LAYER_SKIP = Object.freeze([
  'KEY NOT SET',
  'NOT CONFIGURED',
  'NEEDS INPUT',
]);

/** The status of a verdict that is not settled yet (only without `final`). */
export const PENDING = 'PENDING';

const ENV_VARS_BY_KEY = new Map(
  KEY_SETUP_KEYS.map((entry) => [entry.id, [...entry.envVars]]),
);

const textOf = (value) => {
  if (value === null || value === undefined || value === false) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && typeof value.message === 'string')
    return value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

function feedOf(row, stats) {
  const state = row?.feedState;
  if (state === 'fallback' || state === 'stale' || state === 'partial')
    return state;
  if (stats.mode === 'sim' || stats.fallback === true) return 'fallback';
  if (stats.stale === true) return 'stale';
  if (stats.partial === true) return 'partial';
  return '';
}

function keyNoteIsClean(plan, row) {
  if (!row) return false;
  const envVars = ENV_VARS_BY_KEY.get(plan.key) ?? [];
  const title = String(row.title ?? '');
  return (
    row.feedState === 'key-required' &&
    /KEY REQUIRED/i.test(String(row.chip ?? '')) &&
    envVars.length > 0 &&
    envVars.every((name) => title.includes(name)) &&
    !String(row.meta ?? '').startsWith('UNAVAILABLE')
  );
}

/**
 * One layer's verdict from one reading of the page (Q1 rules, first match
 * wins). Without `final` a reading that may still change is "not settled";
 * with `final` the same reading fails, so nothing passes by timing out.
 * @param {object|null} plan a LAYER_PLAN entry
 * @param {{enabled:boolean, lifecycleState:string, enableDone:boolean, enableError:?string, stats:object,
 *   row:?{chip:string, feedState:string, meta:string, title:string}, extra:object}} snap
 * @param {Record<string, boolean|null>} keys registry id -> set
 * @param {{final?:boolean}} [options]
 * @returns {{status:string, count:number, note:string, settled:boolean}}
 */
export function classifyLayer(plan, snap, keys = {}, { final = false } = {}) {
  const kind = plan?.kind ?? 'data';
  const maxSec = plan?.maxSec ?? DEFAULT_MAX_SEC;
  const stats = snap?.stats && typeof snap.stats === 'object' ? snap.stats : {};
  const row = snap?.row ?? null;
  const extra = snap?.extra ?? {};
  const keyState = keys ?? {};
  const count = Number(stats.count) || 0;
  const note = row
    ? textOf(row.meta)
    : textOf(stats.error || stats.statusMessage || stats.loadingLabel);
  const done = (status, text = note) => ({
    status,
    count,
    note: text,
    settled: true,
  });
  const waitOr = (failNote) =>
    final
      ? done('FAILED', failNote)
      : { status: PENDING, count, note, settled: false };

  // 1. Not on (yet). A layer is not `enabled` until its first load finished.
  if (snap?.enabled !== true) {
    if (snap?.enableDone !== true || snap?.lifecycleState === 'enabling')
      return waitOr(`still switching on after ${maxSec} s`);
    const why = textOf(snap?.enableError);
    return done(
      'FAILED',
      why ? `did not switch on: ${why}` : 'did not switch on',
    );
  }
  // 2. The layer says it needs a key.
  if (stats.keyRequired === true) {
    if (stats.keyRejected === true)
      return done('FAILED', `the provider refused the key: ${note}`);
    if (kind === 'key' && keyState[plan.key] !== true) {
      if (keyNoteIsClean(plan, row)) return done('KEY NOT SET');
      return waitOr(
        `key note not clean: chip ${row ? textOf(row.chip) : 'none'}, text ${row ? textOf(row.meta) : 'none (no row)'}`,
      );
    }
    return done(
      'FAILED',
      kind === 'key'
        ? 'key required although the server reports the key set'
        : 'key required for a layer the plan does not gate',
    );
  }
  // 3. A configuration gate, not a key.
  if (
    kind === 'config' &&
    stats.sourceUnavailable === true &&
    plan?.configNote instanceof RegExp &&
    plan.configNote.test(textOf(stats.error))
  )
    return done('NOT CONFIGURED');
  // 4. Still loading.
  if (stats.loading === true) return waitOr(`still loading after ${maxSec} s`);
  // 5. An error that is not guidance.
  const guidance = GUIDANCE_STATUSES.includes(stats.status);
  const error = stats.error || stats.managerRefreshError;
  if (error && !guidance) return done('FAILED', textOf(error));
  // 6. Layers that wait for the user, and hidden story layers.
  if (kind === 'interactive' || kind === 'config') return done('NEEDS INPUT');
  if (kind === 'hidden') return done('LOADED');
  // 7. Items on the globe.
  if (count > 0) {
    if (
      plan?.keyCheck &&
      keyState[plan.keyCheck] === true &&
      typeof extra.keyNotInUse === 'string'
    )
      return done('FAILED', `key set but not in use: ${extra.keyNotInUse}`);
    const feed = feedOf(row, stats);
    if (feed === 'fallback') {
      if (plan?.fallbackKey && keyState[plan.fallbackKey] === true)
        return done('FAILED', `key set but not in use: ${note}`);
      return done('LOADED-FALLBACK');
    }
    if (feed === 'stale') return done('STALE');
    if (feed === 'partial') return done('LOADED-PARTIAL');
    return done('LOADED');
  }
  // 8, 9. A feed that answered with nothing.
  if ((kind === 'data-or-empty' || kind === 'key') && stats.lastUpdate)
    return done('LOADED-EMPTY');
  // 10. Nothing yet.
  return waitOr(
    guidance
      ? textOf(stats.statusMessage || stats.error) || note || stats.status
      : 'no items',
  );
}

// ── Q2: console and network events ────────────────────────────────────────

const FAILED_LOAD = /^Failed to load resource:/;
const RAIL_OPTIONAL_PACK =
  /^\/api\/rail\/(paths|schedule|updates)\/[a-z0-9-]+$/;
const STORY_EMBED_HOSTS = Object.freeze([
  'youtube-nocookie.com',
  'youtube.com',
  'ytimg.com',
  'googlevideo.com',
  'doubleclick.net',
]);
const VOICE_ROUTES = Object.freeze({
  '/api/realtime/token': 'openai',
  '/api/openai/chat': 'openai',
  '/api/gemini/token': 'gemini',
  '/api/gemini/chat': 'gemini',
});

function parseUrl(url) {
  if (!url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const hostIs = (hostname, domain) =>
  hostname === domain || hostname.endsWith(`.${domain}`);

/**
 * Console and network lines a run may see, each scoped and with its reason.
 * Everything not matched here fails (Q2 rule 5).
 */
export const CONSOLE_ALLOWLIST = Object.freeze([
  Object.freeze({
    id: 'rail-optional-pack',
    kinds: Object.freeze(['console.error']),
    test: (event, context) => {
      if (context.layerId !== 'rail') return false;
      const text = String(event.text ?? '');
      const url = parseUrl(event.url);
      return (
        FAILED_LOAD.test(text) &&
        text.includes(' 404 ') &&
        Boolean(url) &&
        RAIL_OPTIONAL_PACK.test(url.pathname)
      );
    },
    why: 'optional rail packs are not built in this checkout and the layer reads 404 as "none" (src/layers/rail/source.js); residual R4',
  }),
  Object.freeze({
    id: 'story-iframe-allow',
    kinds: Object.freeze(['console.warn']),
    test: (event, context) =>
      context.layerId === 'bhote-koshi-2026' &&
      event.text ===
        "Allow attribute will take precedence over 'allowfullscreen'.",
    why: 'Chrome advisory about a test-pinned attribute of the story video frame (src/data/bhoteKoshiEmbeddedMedia.test.mjs)',
  }),
  Object.freeze({
    id: 'story-embed',
    kinds: Object.freeze(['console.error', 'console.warn']),
    test: (event, context) => {
      if (context.layerId !== 'bhote-koshi-2026') return false;
      const url = parseUrl(event.url);
      return (
        Boolean(url) &&
        STORY_EMBED_HOSTS.some((domain) => hostIs(url.hostname, domain))
      );
    },
    why: 'messages from inside the third-party video player frame of the story layer',
  }),
  Object.freeze({
    id: 'vite-client',
    kinds: Object.freeze(['console.error', 'console.warn']),
    test: (event) => parseUrl(event.url)?.pathname === '/@vite/client',
    why: "the dev server's own client, not the application (precedent scripts/qa-stub-boot.mjs)",
  }),
  Object.freeze({
    id: 'gl-software-fallback',
    kinds: Object.freeze(['console.warn']),
    test: (event, context) =>
      context.softwareGl === true &&
      String(event.text ?? '').includes(
        'Automatic fallback to software WebGL has been deprecated',
      ),
    why: "Chrome's notice when SwiftShader is forced (--software-gl only)",
  }),
  Object.freeze({
    id: 'gl-driver-perf',
    kinds: Object.freeze(['console.warn']),
    test: (event, context) =>
      context.softwareGl === true &&
      String(event.text ?? '').includes('GL Driver Message') &&
      String(event.text ?? '').includes('GPU stall due to ReadPixels'),
    why: 'ANGLE performance note under SwiftShader (--software-gl only)',
  }),
  Object.freeze({
    id: 'voice-token-keyless',
    kinds: Object.freeze(['console.error']),
    test: (event, context) => {
      if (context.step !== 'voice' && context.step !== 'chat') return false;
      const text = String(event.text ?? '');
      const url = parseUrl(event.url);
      if (!FAILED_LOAD.test(text) || !text.includes(' 503 ') || !url)
        return false;
      if (url.origin !== context.origin) return false;
      const key = VOICE_ROUTES[url.pathname];
      return Boolean(key) && context.keys?.[key] === false;
    },
    why: 'residual R1: without an OpenAI or Gemini key the mic press or chat send itself asks once and is answered 503',
  }),
]);

/** Registry id -> host names on which a refused key shows (401 or 403). */
export const KEY_HOSTS = Object.freeze({
  'cesium-ion': Object.freeze(['api.cesium.com', 'assets.ion.cesium.com']),
  'google-maps': Object.freeze(['tile.googleapis.com', 'maps.googleapis.com']),
  mapillary: Object.freeze(['graph.mapillary.com', 'tiles.mapillary.com']),
});

/**
 * Judge one browser event (Q2 rules, in order). `fail` is the default.
 * @param {{kind:'console.error'|'console.warn'|'pageerror'|'requestfailed'|'response', text:string, url?:string, status?:number}} event
 * @param {{origin:string, layerId:?string, step:?string, softwareGl:boolean, keys:Record<string, boolean|null>}} context
 * @returns {{verdict:'fail'|'allowed'|'third-party'|'ignored'|'terrain', rule:?string}}
 */
export function classifyEvent(event, context) {
  const ctx = { keys: {}, ...context };
  const kind = event?.kind;
  const text = String(event?.text ?? '');
  const url = parseUrl(event?.url);
  // Without an address the event is the page's own (fail closed).
  const sameOrigin = url ? url.origin === ctx.origin : true;
  if (kind === 'pageerror') return { verdict: 'fail', rule: null };
  if (kind === 'requestfailed') {
    if (text.includes('net::ERR_ABORTED'))
      return { verdict: 'ignored', rule: 'aborted' };
    return sameOrigin
      ? { verdict: 'fail', rule: null }
      : { verdict: 'third-party', rule: null };
  }
  if (kind === 'response') {
    const status = Number(event.status);
    if (!sameOrigin && url && (status === 401 || status === 403)) {
      for (const [id, hosts] of Object.entries(KEY_HOSTS)) {
        if (
          ctx.keys[id] === true &&
          hosts.some((host) => hostIs(url.hostname, host))
        )
          return { verdict: 'fail', rule: `key-refused:${id}` };
      }
    }
    return { verdict: 'ignored', rule: null };
  }
  if (kind === 'console.error' && FAILED_LOAD.test(text)) {
    if (!sameOrigin) return { verdict: 'third-party', rule: null };
    if (url?.pathname === '/api/terrain/heights' && /\b(429|502)\b/.test(text))
      return { verdict: 'terrain', rule: 'terrain-heights' };
  }
  for (const entry of CONSOLE_ALLOWLIST) {
    if (entry.kinds.includes(kind) && entry.test(event, ctx))
      return { verdict: 'allowed', rule: entry.id };
  }
  return { verdict: 'fail', rule: null };
}

// ── Q2: the server's output ───────────────────────────────────────────────

/** Server error lines a run may see, each with its reason (D14, R7). */
export const SERVER_LOG_ALLOWLIST = Object.freeze([
  Object.freeze({
    id: 'cctv-catalog-cap',
    test: (line) =>
      String(line).startsWith('[CCTV] source catalog exceeds cap'),
    why: 'it says the catalog was trimmed to its cap and names nothing to fix; the camera server prints it as information, and as a warning only if its two test edits were not allowed (R7)',
  }),
]);

/** Words that mark a line worth reading in a file that holds both output streams. */
export const LOG_HINT_PATTERN =
  /\b(errors?|failed|failure|unavailable|aborted|timed? ?out|timeout|exceeds|refus\w+|skipped|incomplete|pausing|stale|invalid|rejected|denied|deprecat\w*|warn\w*|rate.?limit\w*|EADDRINUSE|ECONN\w+|ENOTFOUND|Unhandled|TypeError|ReferenceError|SyntaxError|RangeError)\b|\bHTTP (429|5\d\d)\b/i;

/**
 * Information lines the server prints only on stdout, which the dev run never
 * judges. In a file with both streams and no marker (the app's server.log) a
 * keyword would fail them, so the same server output passed on the web and
 * failed in the app (app run 2026-11-21: cat-sct-sc29 timed out in both).
 * The frame broker's createFrameFailureLog writes them with console.log
 * (server/providers/cctv/frameBroker.js); a pinned test checks that.
 */
export const STDOUT_INFO_LINES = Object.freeze([
  /^\[CCTV\] camera frame unavailable: id=/,
  /^\[CCTV\] more camera frames are unavailable; not listing them for /,
]);

/** Lines that say the tree changed under the run (D15; the desktop spec's list). */
export const RESTART_PATTERN =
  /restarting server|server restarted|hmr update|page reload|optimized dependencies changed/i;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ISO_TIME =
  /^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*/;

/**
 * Take colour codes, a leading ISO time and a stream marker off a log line.
 * @returns {{text:string, marker:'err'|'out'|null, timed:boolean}}
 */
export function stripLogLine(line) {
  let text = String(line ?? '')
    .replace(ANSI, '')
    .replace(/\r$/, '');
  const time = ISO_TIME.exec(text);
  let marker = null;
  if (time) {
    text = text.slice(time[0].length);
    const mark = /^(err|out) /.exec(text);
    if (mark) {
      marker = mark[1];
      text = text.slice(mark[0].length);
    }
  }
  return { text: text.trim(), marker, timed: Boolean(time) };
}

const PREFIX_OWNERS = Object.freeze([
  ['[transit-proxy]', 'layer:transit'],
  ['[rail-proxy]', 'layer:rail'],
  ['[firms-proxy]', 'layer:local-firms'],
  ['[AISStream]', 'layer:ais-live-vessels'],
  ['[terrain-heights-proxy]', 'terrain-backfill'],
  // Only /api/launches (the rocket-launches layer) is served by it; without
  // this its refresh line failed the run again beside the layer's own STALE
  // row, and a tolerated outage could never be explained (live run 2026-11-21).
  ['[launch-library-proxy]', 'layer:rocket-launches'],
]);

/** Title words many camera lines share; they name no pack. */
const SHARED_TITLE_WORDS = new Set([
  'camera',
  'cameras',
  'traffic',
  'open',
  'data',
  'city',
  'county',
  'state',
  'roads',
  'live',
]);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (needle) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`,
    'iu',
  );

/**
 * The report item a server line belongs to, or null.
 * @param {string} line
 * @param {Array<{pack:string, title?:string}>} packs the camera pack rows
 * @returns {string|null} 'layer:<id>' | 'pack:<pack>' | 'terrain-backfill' | null
 */
export function logOwner(line, packs = []) {
  const { text } = stripLogLine(line);
  for (const [prefix, owner] of PREFIX_OWNERS)
    if (text.startsWith(prefix)) return owner;
  if (!text.startsWith('[CCTV]')) return null;
  const body = text.slice('[CCTV]'.length);
  const rows = (Array.isArray(packs) ? packs : []).filter(
    (row) => row && typeof row.pack === 'string' && row.pack,
  );
  const byId = [...rows].sort((a, b) => b.pack.length - a.pack.length);
  for (const row of byId) {
    const names = new Set([row.pack, row.pack.replace(/-/g, ' ')]);
    for (const name of names)
      if (wholeWord(name).test(body)) return `pack:${row.pack}`;
  }
  const words = [];
  for (const row of rows) {
    for (const word of String(row.title ?? '').split(/[^\p{L}\p{N}]+/u)) {
      const lower = word.toLowerCase();
      if ((lower.match(/\p{L}/gu) ?? []).length < 3) continue;
      if (SHARED_TITLE_WORDS.has(lower)) continue;
      words.push({ word: lower, pack: row.pack });
    }
  }
  words.sort((a, b) => b.word.length - a.word.length);
  for (const { word, pack } of words)
    if (wholeWord(word).test(body)) return `pack:${pack}`;
  return null;
}

const NOT_WORKING = new Set(['FAILED', 'TOLERATED', 'STALE']);
const STATUS_RANK = Object.freeze({ FAILED: 4, STALE: 3, TOLERATED: 2 });

/** An item's status; a layer's status is the worst of its views. */
function ownerStatus(items, owner) {
  if (!owner || !(items instanceof Map)) return undefined;
  if (items.has(owner)) return items.get(owner);
  let worst;
  for (const [item, status] of items) {
    if (!item.startsWith(`${owner}@`)) continue;
    if (
      worst === undefined ||
      (STATUS_RANK[status] ?? 0) > (STATUS_RANK[worst] ?? 0)
    )
      worst = status;
  }
  return worst;
}

// The camera server logs `[CCTV] <Pack> cameras off: <ENV> not set` (ottawa.js,
// sources.js for Ontario 511, ohgo.js); the spec's older wordings stay
// accepted. It only excuses a line of a pack whose status is KEY NOT SET.
const KEY_NOTE =
  /not set|needs a (free )?(developer )?key|needs a certificate/i;

/**
 * Judge one line of the server's output (Q2, in order).
 * @param {string} line
 * @param {{packs:Array<object>, items:Map<string,string>, tolerated:Set<string>, combined:boolean}} context
 * @returns {{verdict:'allowed'|'explained'|'fail'|'info', rule:?string, owner:?string}}
 */
export function classifyServerLine(line, context = {}) {
  const { text, marker } = stripLogLine(line);
  // A blank line (or one that held only a time and a marker) says nothing.
  if (!text) return { verdict: 'info', rule: null, owner: null };
  const combined = context.combined === true;
  if (combined && marker !== 'err') {
    if (
      marker === 'out' ||
      !LOG_HINT_PATTERN.test(text) ||
      (marker === null && STDOUT_INFO_LINES.some((line) => line.test(text)))
    )
      return { verdict: 'info', rule: null, owner: null };
  }
  for (const entry of SERVER_LOG_ALLOWLIST)
    if (entry.test(text))
      return { verdict: 'allowed', rule: entry.id, owner: null };
  const owner = logOwner(text, context.packs);
  const status = ownerStatus(context.items, owner);
  if (
    owner?.startsWith('pack:') &&
    status === 'KEY NOT SET' &&
    KEY_NOTE.test(text)
  )
    return { verdict: 'allowed', rule: 'key-note', owner };
  if (
    owner &&
    (NOT_WORKING.has(status) ||
      (context.tolerated instanceof Set && context.tolerated.has(owner)))
  )
    return { verdict: 'explained', rule: null, owner };
  return { verdict: 'fail', rule: null, owner };
}

// ── Q2: the scrub ─────────────────────────────────────────────────────────

const SECRET_NAME =
  /(key|token|secret|signature|certificate|password|accesscode)$/i;
/** The names whose `name: value` is masked: the secret names and `authorization`. */
const SECRET_COLON_NAME =
  /(key|token|secret|signature|certificate|password|accesscode|authorization)$/i;
// name=value, with optional spaces around `=` and an optional opening quote.
const NAME_VALUE =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)([ \t]*=[ \t]*)(["']?)([^&\s"')]*)/g;
const NAME_COLON_STRING =
  /(["']?)(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\1(\s*:\s*)(["'])((?:\\.|(?!\4)[^\\])*)\4/g;
// A bare `name: value` (header or env style). Words that say a key is absent
// stay readable, so a note such as "key: not set" keeps its meaning.
const NAME_COLON_BARE =
  /(["']?)(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\1([ \t]*:[ \t]*)(?!["'])(?!(?:not|no|none|null|undefined|true|false|set|unset|missing|required|REDACTED)\b)([^\s"',;)}\]&]+)/gi;
// The password of URL userinfo: //user:password@host
const URL_USERINFO = /(\/\/[^\s/:@]+:)[^\s/@]+@/g;
const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /[0-9a-f]{24,}/gi;
// Anchored at a token start and bounded, so a long run of `eyJ` stays linear.
const JWT =
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{0,2048}/g;

/**
 * Mask key material in an identifier or URL: the repository's `redact`, plus
 * every name=value whose name ends like a secret, authorization values, the
 * FIRMS path key, URL passwords and "name": "value" or bare name: value
 * pairs (Q2).
 */
export function scrub(text) {
  return redact(text)
    .replace(NAME_VALUE, (whole, name, equals, quote, value) =>
      SECRET_NAME.test(name) && value
        ? `${name}${equals}${quote}REDACTED`
        : whole,
    )
    .replace(URL_USERINFO, '$1REDACTED@')
    .replace(/(authorization\s*:\s*)[^\r\n]*/gi, '$1REDACTED')
    .replace(
      /\b(APIKEY|ApiKey|apikey|Bearer|bearer|Basic)(\s+)(?!REDACTED\b)\S+/g,
      '$1$2REDACTED',
    )
    .replace(/(\/api\/area\/csv\/)[^/?#\s"']+/g, '$1REDACTED')
    .replace(NAME_COLON_STRING, (whole, quote, name, colon, open, value) =>
      SECRET_COLON_NAME.test(name) && value
        ? `${quote}${name}${quote}${colon}${open}REDACTED${open}`
        : whole,
    )
    .replace(NAME_COLON_BARE, (whole, quote, name, colon) =>
      SECRET_COLON_NAME.test(name)
        ? `${quote}${name}${quote}${colon}REDACTED`
        : whole,
    );
}

/** Mask key material in free text: `scrub`, then UUIDs, long hex runs and JWTs. */
export function scrubText(text) {
  return scrub(text)
    .replace(UUID, 'REDACTED')
    .replace(LONG_HEX, 'REDACTED')
    .replace(JWT, 'REDACTED');
}

/** Keys whose strings are identifiers (camera ids may look like tokens). */
const IDENTIFIER_KEYS = new Set([
  'id',
  'ids',
  'pack',
  'layer',
  'view',
  'sampleId',
  'status',
  'kind',
]);
/** Keys whose strings are excerpts of server output, cut after scrubbing. */
const EXCERPT_KEYS = new Set(['excerpt', 'line']);
export const EXCERPT_LIMIT = 200;

function scrubValue(value, key, seen) {
  if (typeof value === 'string') {
    if (IDENTIFIER_KEYS.has(key)) return scrub(value);
    const masked = scrubText(value);
    return EXCERPT_KEYS.has(key) ? masked.slice(0, EXCERPT_LIMIT) : masked;
  }
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof RegExp) return scrubText(String(value));
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value))
      return value.map((item) => scrubValue(item, key, seen));
    // JSON.stringify writes a Set or a Map as {}: a Set becomes an array and
    // a Map a plain object, so the saved report keeps what they held.
    if (value instanceof Set)
      return [...value].map((item) => scrubValue(item, key, seen));
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value)
        Object.defineProperty(out, scrub(String(k)), {
          value: scrubValue(v, typeof k === 'string' ? k : key, seen),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return out;
    }
    if (value instanceof Error)
      return { name: value.name, message: scrubText(value.message) };
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubValue(v, k, seen);
    return out;
  } finally {
    seen.delete(value);
  }
}

/** A deep copy of the report with every string scrubbed (the one place, D16). */
export function scrubReport(report) {
  return scrubValue(report, '', new Set());
}

// ── Q3: browser session, key state and the boot check ─────────────────────
// Puppeteer is imported only here. openSession is exercised live; the page
// rule, the key mapping, the visibility read and the boot check are
// unit-tested with fake pages.

async function loadPuppeteer() {
  const module = await import('puppeteer');
  return module.default ?? module;
}

/** Print one progress line, scrubbed. */
function say(text) {
  console.log(scrubText(text));
}

/** Evaluate in the page, bounded: {ok, value} or {ok:false, reason}. */
async function evalBounded(page, fn, arg, ms = 8000) {
  let timer;
  try {
    const value = await Promise.race([
      page.evaluate(fn, arg),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`page unresponsive (${ms} ms)`)),
          ms,
        );
      }),
    ]);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(url, ms, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

async function fetchJson(url, ms = 15000) {
  try {
    const response = await fetchWithTimeout(url, ms, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return { status: response.status, body: null };
    return { status: response.status, body: await response.json() };
  } catch (error) {
    return { status: 0, body: null, error: String(error?.message || error) };
  }
}

/** The Chrome flags of a launched browser (Q3, D10). */
export function launchArgs({
  platform = process.platform,
  softwareGl = false,
} = {}) {
  const realGpu = platform === 'darwin' && !softwareGl;
  const gl = realGpu
    ? ['--use-angle=metal', '--enable-gpu']
    : [
        '--disable-setuid-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
      ];
  return {
    softwareGl: !realGpu,
    args: [
      '--no-sandbox',
      ...gl,
      '--lang=en-US',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  };
}

async function launchExecutable(puppeteer) {
  if (process.env.PUPPETEER_EXECUTABLE_PATH)
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  let managed;
  try {
    managed = await Promise.resolve(puppeteer.executablePath());
  } catch {
    managed = undefined;
  }
  if (managed && existsSync(managed)) return managed;
  return chromeExecutablePath();
}

/** The longest event text or URL kept; a page can log a megabyte in one line. */
export const EVENT_TEXT_LIMIT = 2000;

/**
 * Listeners that record every console, page and network event, scrubbed and
 * cut to EVENT_TEXT_LIMIT. Note for the camera phase: `url` passes
 * `scrubText`, so a UUID-shaped camera id in it reads REDACTED; carry the id
 * in its own `id`/`sampleId` field and never match on `event.url`.
 */
export function watchEvents(page, origin, startedAt) {
  const events = [];
  const at = () => Date.now() - startedAt;
  // Scrub a generous prefix (bounded work), then keep the first part of the
  // scrubbed text: a key cut in half at the first cut is never kept.
  const clip = (text) =>
    scrubText(String(text).slice(0, EVENT_TEXT_LIMIT * 10)).slice(
      0,
      EVENT_TEXT_LIMIT,
    );
  const push = (event) => {
    const clean = { t: at(), ...event };
    clean.text = clip(clean.text ?? '');
    if (clean.url) clean.url = clip(clean.url);
    events.push(clean);
  };
  page.on('console', (message) => {
    const type = message.type();
    if (type !== 'error' && type !== 'warn' && type !== 'warning') return;
    push({
      kind: type === 'error' ? 'console.error' : 'console.warn',
      text: message.text(),
      url: message.location()?.url || '',
    });
  });
  page.on('pageerror', (error) =>
    push({
      kind: 'pageerror',
      text: String(error?.stack || error?.message || error),
    }),
  );
  page.on('requestfailed', (request) =>
    push({
      kind: 'requestfailed',
      text: request.failure()?.errorText || 'failed',
      url: request.url(),
    }),
  );
  page.on('response', (response) => {
    const status = response.status();
    const url = response.url();
    let flights = false;
    try {
      const parsed = new URL(url);
      flights = parsed.origin === origin && parsed.pathname === '/api/flights';
    } catch {
      /* not a URL */
    }
    const authMode = flights
      ? response.headers()['x-opensky-auth-mode-used']
      : undefined;
    if (status < 400 && !authMode) return;
    push({
      kind: 'response',
      text: '',
      url,
      status,
      ...(authMode ? { authMode } : {}),
    });
  });
  return events;
}

async function waitForApp(page, origin, timeoutMs = 120_000) {
  const started = Date.now();
  await page.goto(`${origin}/?welcome=0`, {
    waitUntil: 'domcontentloaded',
    timeout: timeoutMs,
  });
  await page.waitForFunction(
    () =>
      Boolean(
        window.__godsEyeView?.viewer &&
        window.__godsEyeView?.dataManager &&
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      ),
    {
      timeout: Math.max(1000, timeoutMs - (Date.now() - started)),
      polling: 1000,
    },
  );
  return (Date.now() - started) / 1000;
}

/** The origin of an app page: http on localhost or 127.0.0.1 with a port. */
function localOrigin(pageUrl) {
  const url = parseUrl(pageUrl);
  if (!url || url.protocol !== 'http:' || !url.port) return null;
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return null;
  return url.origin;
}

/**
 * The page of the app among a browser's page URLs (connect mode, Q3): the
 * first http://localhost:<port>/… or http://127.0.0.1:<port>/… page, and,
 * when --url was given, the one whose origin is exactly that (localhost and
 * 127.0.0.1 are not the same origin).
 * @param {string[]} urls
 * @param {?string} wantedOrigin
 * @returns {{index:number, origin:string}|null}
 */
export function pickAppPage(urls, wantedOrigin = null) {
  const list = Array.isArray(urls) ? urls : [];
  for (let index = 0; index < list.length; index += 1) {
    const origin = localOrigin(list[index]);
    if (origin && (!wantedOrigin || origin === wantedOrigin))
      return { index, origin };
  }
  return null;
}

/**
 * Open the page the run measures: a launched browser on --url, or the
 * packaged app's own window through --connect. Listeners are attached before
 * any navigation; the page is left on <origin>/?welcome=0 with the app ready.
 * @returns {Promise<{browser, page, origin, mode:'launch'|'connect', gl, softwareGl, startUrl, events, startedAt, attachedAt, bootSeconds, close()}>}
 */
async function openSession(options) {
  const puppeteer = await loadPuppeteer();
  const startedAt = Date.now();
  let browser;
  let page;
  let origin;
  let mode;
  let softwareGl = false;
  let startUrl = null;
  if (!options.connect) {
    mode = 'launch';
    try {
      await fetchWithTimeout(options.url, 15_000);
    } catch {
      throw new HarnessExit(`Target not reachable at ${options.url}`);
    }
    const launch = launchArgs({ softwareGl: options.softwareGl });
    softwareGl = launch.softwareGl;
    browser = await puppeteer.launch({
      headless: !options.headful,
      executablePath: await launchExecutable(puppeteer),
      defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      protocolTimeout: 420_000,
      args: launch.args,
      // The harness's own handler owns shutdown (it closes the browser after
      // its cleanups); Puppeteer's would exit the process before they finish.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    page = await browser.newPage();
    origin = new URL(options.url).origin;
  } else {
    mode = 'connect';
    const connect = options.connect.replace(/\/+$/, '');
    const deadline = Date.now() + 60_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      const version = await fetchJson(`${connect}/json/version`, 5000);
      ready = version.status === 200;
      if (!ready) await sleep(1000);
    }
    if (!ready)
      throw new HarnessExit(
        `No debugging endpoint answered at ${connect}/json/version within 60 s`,
      );
    browser = await puppeteer.connect({
      browserURL: connect,
      defaultViewport: null,
      protocolTimeout: 420_000,
    });
    const wanted = options.urlGiven ? new URL(options.url).origin : null;
    const pageDeadline = Date.now() + 180_000;
    let seen = [];
    while (!page && Date.now() < pageDeadline) {
      const pages = await browser.pages();
      seen = pages.map((candidate) => candidate.url());
      const picked = pickAppPage(seen, wanted);
      if (picked) {
        page = pages[picked.index];
        origin = picked.origin;
      } else await sleep(1000);
    }
    if (!page) {
      browser.disconnect();
      throw new HarnessExit(
        `No Mixantir window found through ${connect}; pages: ${seen.join(', ') || 'none'}`,
      );
    }
    const setup = await fetchJson(`${origin}/api/setup/status`);
    if (setup.status !== 200 || !Array.isArray(setup.body?.keys)) {
      browser.disconnect();
      throw new HarnessExit(`no Mixantir dev server at ${origin}`);
    }
    await page.bringToFront();
    startUrl = page.url();
  }
  const events = watchEvents(page, origin, startedAt);
  // From here on the harness sees the page's own events; a desktop-log line
  // from before this moment is judged by its text (D13).
  const attachedAt = Date.now();
  await hookRenderErrors(page);
  let browserVersion = null;
  try {
    browserVersion = await browser.version();
  } catch {
    browserVersion = null;
  }
  // The GL the page draws with: forced software, the Mac's GPU, or the app's own.
  const gl = softwareGl ? 'swiftshader' : mode === 'connect' ? 'app' : 'metal';
  let closed = false;
  const session = {
    browser,
    page,
    origin,
    mode,
    gl,
    browserVersion,
    softwareGl,
    startUrl,
    events,
    startedAt,
    attachedAt,
    bootSeconds: null,
    async close() {
      if (closed) return;
      closed = true;
      if (mode === 'connect') {
        if (startUrl)
          await page
            .goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
            .catch(() => {});
        browser.disconnect();
      } else {
        await browser.close().catch(() => {});
      }
    },
  };
  try {
    session.bootSeconds = await waitForApp(page, origin);
  } catch (error) {
    session.bootError = String(error?.message || error);
  }
  return session;
}

/**
 * The key state, from the server's own status JSON (D12): booleans only.
 * @returns {Promise<{source:'setup-status'|'status-routes', keys:Record<string, boolean|null>}>}
 */
export async function readKeys(origin, getJson = fetchJson) {
  const keys = Object.fromEntries(
    KEY_SETUP_KEYS.filter((entry) => !entry.hidden).map((entry) => [
      entry.id,
      null,
    ]),
  );
  const setup = await getJson(`${origin}/api/setup/status`);
  if (setup.status === 200 && Array.isArray(setup.body?.keys)) {
    for (const row of setup.body.keys)
      if (row && typeof row.id === 'string')
        keys[row.id] = typeof row.set === 'boolean' ? row.set : null;
    return { source: 'setup-status', keys };
  }
  const routes = [
    ['firms', '/api/firms/status', 'hasKey'],
    ['tomtom', '/api/tomtom/status', 'hasKey'],
    ['mapillary', '/api/mapillary/status', 'configured'],
    ['openai', '/api/openai/hud-summary/status', 'configured'],
    ['aisstream', '/api/vessels/status', 'hasKey'],
  ];
  await Promise.all(
    routes.map(async ([id, path, field]) => {
      const answer = await getJson(`${origin}${path}`);
      const value = answer.body?.[field];
      keys[id] = typeof value === 'boolean' ? value : null;
    }),
  );
  return { source: 'status-routes', keys };
}

/**
 * The page's visibility, three ways: `visible`; `hidden` (the page answered
 * and is not visible, after one bring-to-front); or `unreadable` (the page
 * did not answer: crashed, closed or frozen). Only `hidden` is "the window
 * cannot be measured" (exit 2); `unreadable` is a failure of the app.
 * @param {{waitMs?:number, evalMs?:number}} [timing] for the unit tests
 * @returns {Promise<{state:'visible'|'hidden'|'unreadable', reason?:string}>}
 */
export async function ensureVisible(
  page,
  { waitMs = 1000, evalMs = 8000 } = {},
) {
  const read = async () => {
    const result = await evalBounded(
      page,
      () => document.visibilityState,
      null,
      evalMs,
    );
    if (!result.ok) return { state: 'unreadable', reason: result.reason };
    return { state: result.value === 'visible' ? 'visible' : 'hidden' };
  };
  const first = await read();
  if (first.state !== 'hidden') return first;
  let timer;
  await Promise.race([
    Promise.resolve().then(() => page.bringToFront()),
    new Promise((done) => {
      timer = setTimeout(done, evalMs);
    }),
  ])
    .catch(() => {})
    .finally(() => clearTimeout(timer));
  await sleep(waitMs);
  return read();
}

/**
 * Keep the Mac awake for the life of this process (darwin). In connect mode
 * and with --headful the display is switched on and kept on as well.
 * @param {'launch'|'headful'|'connect'} mode
 */
function keepAwake(mode) {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/caffeinate'))
    return null;
  const display = mode === 'connect' || mode === 'headful' ? ['-d', '-u'] : [];
  try {
    const child = spawn(
      '/usr/bin/caffeinate',
      ['-i', ...display, '-w', String(process.pid)],
      { stdio: 'ignore' },
    );
    child.on('error', () => {});
    child.unref();
    process.once('exit', () => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    });
    return child;
  } catch {
    return null;
  }
}

/** True when the macOS screen is locked, false when not, null when unknown. */
function screenLocked() {
  if (process.platform !== 'darwin') return null;
  try {
    const out = execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(out);
  } catch {
    return null;
  }
}

/** The run stops when the window cannot be measured (Q3). */
function hiddenExit(after, locked) {
  return new HarnessExit(
    locked
      ? 'the screen is locked: a window cannot be measured'
      : `the app window is hidden (covered, minimised or behind a locked screen); nothing was measured after ${after}`,
  );
}

/**
 * The boot check: a settled, visible, English page that draws a frame, and
 * every event so far judged with no layer on.
 * @returns {Promise<{ok, seconds, painted, renderer, events:Array<object>, camera, canvas, locked, error?}>}
 */
export async function bootCheck(session, options = {}) {
  const { page } = session;
  const {
    settleMs = 10_000,
    visibility: visibilityTiming,
    renderErrorsMs = 8000,
  } = options.timing ?? {};
  const context = {
    origin: session.origin,
    layerId: null,
    step: null,
    softwareGl: session.softwareGl,
    keys: options.keys ?? {},
  };
  const locked = options.locked ?? null;
  const result = {
    ok: false,
    seconds: session.bootSeconds,
    painted: false,
    renderer: null,
    events: [],
    camera: null,
    canvas: null,
    locked,
  };
  const unresponsive = (reason) => `page unresponsive at boot: ${reason}`;
  if (!session.bootError) await sleep(settleMs);
  // Hidden (the page answered) or locked with no frame: the window cannot be
  // measured, exit 2. A page that does not answer is the app failing (exit 1).
  const visibility = await ensureVisible(page, visibilityTiming);
  if (visibility.state === 'hidden') throw hiddenExit('boot', locked === true);
  if (visibility.state === 'unreadable') {
    result.error = session.bootError
      ? `the app did not become ready: ${session.bootError}; ${unresponsive(visibility.reason)}`
      : unresponsive(visibility.reason);
  } else if (session.bootError) {
    if (locked === true) throw hiddenExit('boot', true);
    result.error = `the app did not become ready: ${session.bootError}`;
  } else {
    const lang = await evalBounded(
      page,
      () => document.documentElement.lang,
      null,
    );
    if (!lang.ok) result.error = unresponsive(lang.reason);
    else if (!/^en\b/i.test(String(lang.value || '')))
      throw new HarnessExit('start the app in English for this run');
  }
  if (!result.error && !session.bootError) {
    const paint = await evalBounded(
      page,
      async () => {
        const g = window.__godsEyeView;
        const scene = g.viewer.scene;
        const painted = await new Promise((done) => {
          let finished = false;
          const stop = scene.postRender.addEventListener(() => {
            if (finished) return;
            finished = true;
            setTimeout(() => {
              try {
                stop();
              } catch {
                /* removed */
              }
              done(true);
            }, 0);
          });
          scene.requestRender();
          setTimeout(() => {
            if (finished) return;
            finished = true;
            try {
              stop();
            } catch {
              /* removed */
            }
            done(false);
          }, 20_000);
        });
        let renderer = null;
        try {
          const gl = scene.context?._gl ?? g.viewer.canvas.getContext('webgl2');
          const info = gl?.getExtension('WEBGL_debug_renderer_info');
          renderer = info
            ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
            : (gl?.getParameter(gl.RENDERER) ?? null);
        } catch {
          renderer = null;
        }
        const canvas = scene.canvas;
        return {
          painted,
          width: canvas?.width ?? 0,
          height: canvas?.height ?? 0,
          renderer,
          camera: g.styleManager?.getCameraState?.() ?? null,
        };
      },
      null,
      45_000,
    );
    if (paint.ok) {
      result.painted =
        paint.value.painted === true &&
        paint.value.width > 0 &&
        paint.value.height > 0;
      result.renderer = paint.value.renderer;
      result.camera = paint.value.camera;
      result.canvas = { width: paint.value.width, height: paint.value.height };
    } else {
      result.error = unresponsive(paint.reason);
    }
    if (!result.painted && locked === true) throw hiddenExit('boot', true);
  }
  // Bounded: a hung page must not hold the run until the protocol timeout.
  // A page that did not answer above is not asked again.
  const renderErrors =
    visibility.state === 'unreadable'
      ? { ok: true, value: [] }
      : await evalBounded(
          page,
          () => window.__qaRenderErrors ?? [],
          null,
          renderErrorsMs,
        );
  result.renderErrors = (
    renderErrors.ok && Array.isArray(renderErrors.value)
      ? renderErrors.value
      : []
  ).map((text) => scrubText(String(text)));
  const mark = session.events.length;
  const classified = session.events.slice(0, mark).map((event) => ({
    ...event,
    ...classifyEvent(event, context),
  }));
  // The report keeps what was judged; ignored events are only counted.
  result.events = classified.filter((event) => event.verdict !== 'ignored');
  result.counts = {};
  for (const event of classified)
    result.counts[event.verdict] = (result.counts[event.verdict] ?? 0) + 1;
  const failing = result.events.filter((event) => event.verdict === 'fail');
  result.errors = failing.filter(
    (event) => event.kind !== 'console.warn',
  ).length;
  result.warnings = failing.filter(
    (event) => event.kind === 'console.warn',
  ).length;
  result.mark = mark;
  result.ok =
    !result.error &&
    result.painted &&
    failing.length === 0 &&
    result.renderErrors.length === 0;
  return result;
}

// ── Q5: camera samples, frames and pack verdicts (pure) ───────────────────

const numericOrder = (a, b) =>
  String(a).localeCompare(String(b), undefined, { numeric: true });
const feedTypeOf = (source) => String(source?.feedType || 'image');

/** The shortest gap between two samples of one camera: its refresh, at least a minute. */
const resampleMs = (source) =>
  Math.max(Number(source?.frameRefreshMs) || 0, 60_000);

/**
 * Group the catalog by pack, then source kind, and choose the cameras to
 * sample: one per feed type first, then the middle of the sorted list, never
 * a camera sampled within its refresh window (`recent`: id -> time).
 * @returns {Array<{pack, sourceKind, provider, feedTypes:string[], cameras:number, samples:Array<{id, feedType}>}>}
 */
export function pickCameras(
  sources,
  { perPack = 2, single = ['nsw'], recent = {}, now = Date.now() } = {},
) {
  const limit = Math.max(1, Math.min(2, Math.floor(Number(perPack) || 2)));
  const groups = new Map();
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || source.id === undefined || source.id === null) continue;
    if (typeof source.pack !== 'string' || !source.pack) continue;
    const sourceKind = String(source.sourceKind || '');
    const key = `${source.pack}\u0000${sourceKind}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        pack: source.pack,
        sourceKind,
        provider: String(source.provider || ''),
        list: [],
      };
      groups.set(key, group);
    }
    group.list.push(source);
  }
  const singles = new Set(single ?? []);
  const singleDone = new Set();
  const out = [];
  for (const group of groups.values()) {
    const list = [...group.list].sort((a, b) => numericOrder(a.id, b.id));
    const feedTypes = [...new Set(list.map(feedTypeOf))];
    const candidates = list.filter((source) => {
      const at = Number(recent?.[source.id]);
      return !Number.isFinite(at) || now - at >= resampleMs(source);
    });
    const isSingle = singles.has(group.pack);
    const want = isSingle ? (singleDone.has(group.pack) ? 0 : 1) : limit;
    const samples = [];
    const taken = new Set();
    const take = (source) => {
      taken.add(String(source.id));
      samples.push({ id: String(source.id), feedType: feedTypeOf(source) });
    };
    for (const type of feedTypes) {
      if (samples.length >= want) break;
      const first = candidates.find(
        (source) =>
          feedTypeOf(source) === type && !taken.has(String(source.id)),
      );
      if (first) take(first);
    }
    while (samples.length < want) {
      const middle = candidates[Math.floor(candidates.length / 2)];
      let pick = middle && !taken.has(String(middle.id)) ? middle : null;
      if (!pick) {
        const rest = candidates.filter(
          (source) => !taken.has(String(source.id)),
        );
        pick = rest[Math.floor(rest.length / 2)] ?? null;
      }
      if (!pick) break;
      take(pick);
    }
    if (isSingle && samples.length) singleDone.add(group.pack);
    out.push({
      pack: group.pack,
      sourceKind: group.sourceKind,
      provider: group.provider,
      feedTypes,
      cameras: list.length,
      samples,
    });
  }
  return out;
}

/** The image type from the first 16 bytes. */
export function sniffImage(bytes) {
  if (!bytes || typeof bytes.length !== 'number' || bytes.length === 0)
    return 'unknown';
  const head = Array.from(
    typeof bytes.subarray === 'function'
      ? bytes.subarray(0, 16)
      : Array.prototype.slice.call(bytes, 0, 16),
  );
  const ascii = (from, to) => String.fromCharCode(...head.slice(from, to));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (ascii(0, 4) === 'GIF8') return 'gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'avif';
  let start = 0;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
  const text = ascii(start, 16).replace(/^\s+/, '');
  if (text.startsWith('<svg') || text.startsWith('<?xml')) return 'svg';
  return 'unknown';
}

/** X-CCTV-Frame-State values whose body is a camera frame (F3.20). */
export const FRAME_STATE_LIVE = new Set(['live', 'stale']);

/** Packs whose cameras have no frame on purpose, with the reason. */
export const NO_FRAME_BY_DESIGN = Object.freeze({
  quebec:
    'no frame URL is registered; the browser links to Québec 511 (server/providers/cctv/quebec.js:112-116)',
});

const RASTER = new Set(['jpeg', 'png', 'gif', 'webp', 'avif']);

/**
 * One frame answer: a camera picture, a placeholder card, the provider's
 * refresh window, or an error (Q5 rules, in order).
 * @returns {'LIVE'|'PLACEHOLDER'|'WAITING'|'ERROR'}
 */
export function classifyFrame({
  http,
  source,
  frameState,
  sniff,
  bytes,
  text,
} = {}) {
  if (http !== 200) return 'ERROR';
  if (
    sniff === 'svg' &&
    /WAITING FOR NEXT (FRAME|PICTURE)/.test(String(text ?? ''))
  )
    return 'WAITING';
  if (
    sniff === 'svg' ||
    source === 'synthetic' ||
    source === 'provider-maintenance'
  )
    return 'PLACEHOLDER';
  if (sniff === 'unknown' || !(Number(bytes) >= 512)) return 'ERROR';
  if (source === 'upstream-image' && RASTER.has(sniff)) {
    if (
      frameState !== undefined &&
      frameState !== null &&
      frameState !== '' &&
      !FRAME_STATE_LIVE.has(frameState)
    )
      return 'PLACEHOLDER';
    return 'LIVE';
  }
  if (source === 'streetview') return 'PLACEHOLDER';
  return 'ERROR';
}

/** The camera server's status text for a pack the keyed slot limit thinned or left without room. */
export const KEYED_SLOTS_FULL = 'the keyed camera slots are full';

/**
 * A pack's status row decides before any frame is asked (Q5): a refused or
 * missing key, a pack that is off, a failed or saved list, or a keyed pack
 * that does not really use its key. A keyed pack the keyed slot limit left
 * without a camera is SKIPPED. null: sample its frames.
 * @param {object} row one pack status row
 * @returns {?{status:'KEY NOT SET'|'OFF'|'FAILED'|'SKIPPED', note:string}}
 */
export function packStateVerdict(row) {
  if (!row || typeof row !== 'object')
    return { status: 'FAILED', note: 'no pack status row' };
  const message = textOf(row.message);
  const count = Number(row.count) || 0;
  if (row.keyRejected === true)
    return {
      status: 'FAILED',
      note: `the provider rejected the key: ${message || row.keyEnv || 'no message'}`,
    };
  switch (row.state) {
    case 'key-missing':
      return { status: 'KEY NOT SET', note: message };
    case 'disabled':
    case 'opt-in':
      return { status: 'OFF', note: message };
    case 'error':
    case 'empty':
      return { status: 'FAILED', note: message || `state ${row.state}` };
    case 'stale':
      return { status: 'FAILED', note: `serving a saved list: ${message}` };
    case 'loading':
      // The runner waits out `loading` first; one still loading after that is
      // not a pack that works (fail closed).
      return {
        status: 'FAILED',
        note: `still loading after the wait: ${message || 'Loading'}`,
      };
    case 'ok':
      break;
    default:
      return {
        status: 'FAILED',
        note: `unknown pack state ${textOf(row.state) || 'none'}${message ? `: ${message}` : ''}`,
      };
  }
  // A keyed pack the slot limit left without room: nothing to sample, nothing broken.
  if (count === 0 && message.includes(KEYED_SLOTS_FULL))
    return { status: 'SKIPPED', note: message };
  if (count === 0)
    return { status: 'FAILED', note: 'the pack reports ok with no cameras' };
  if (row.keySet === true) {
    const publicSized =
      (row.pack === 'wsdot' || row.pack === 'tfl') && count <= 250;
    if (
      (row.lastError !== null && row.lastError !== undefined) ||
      message.startsWith('Working with a fallback') ||
      publicSized
    )
      return {
        status: 'FAILED',
        note: `keyed API not in use: ${message || `${count} cameras, what the pack shows without its key`}`,
      };
  }
  return null;
}

/** The "via" column: 'key', 'no key (optional)' or empty. */
export function keyedVia(row) {
  if (row?.keySet === true) return 'key';
  if (row?.keySet === false && row?.state === 'ok') return 'no key (optional)';
  return '';
}

function sampleReason(result) {
  const id = result?.id ?? '?';
  if (result?.kind === 'stream' && result?.started !== true)
    return `${id}: stream did not start${result?.note ? ` (${result.note})` : ''}`;
  const parts = [result?.frame || 'no answer'];
  if (result?.http !== undefined && result?.http !== 200)
    parts.push(`HTTP ${result.http}`);
  if (result?.source) parts.push(result.source);
  if (result?.note) parts.push(result.note);
  return `${id}: ${parts.join(', ')}`;
}

/**
 * A camera group's verdict from its samples and its pack's baseline row.
 * @returns {{status:'LIVE'|'STREAM'|'BY-DESIGN'|'LISTED'|'NOT SAMPLED'|'FAILED', note:string}}
 */
export function packVerdict(
  group,
  results,
  { byDesign = NO_FRAME_BY_DESIGN, baselineRow = null, frames = true } = {},
) {
  const list = Array.isArray(results) ? results : [];
  if (baselineRow && baselineRow.ok === false)
    return {
      status: 'FAILED',
      note: `lost cameras against the baseline: kept ${baselineRow.kept} of ${baselineRow.before}`,
    };
  if (!frames) return { status: 'LISTED', note: '' };
  const notes = [];
  for (const result of list) {
    const who = result.id ? `${result.id}: ` : '';
    if (result.frame === 'LIVE' && result.frameState === 'stale')
      notes.push(
        `${who}stale, ${Math.round((Number(result.ageMs) || 0) / 1000)} s old`,
      );
    if (Number(result.ms) > 4000)
      notes.push(`${who}slow, ${Math.round(result.ms)} ms`);
    if (result.frame === 'LIVE' && result.note)
      notes.push(`${who}${result.note}`);
  }
  const note = notes.join('; ');
  if (list.some((result) => result.frame === 'LIVE'))
    return { status: 'LIVE', note };
  if (
    list.some((result) => result.kind === 'stream' && result.started === true)
  )
    return { status: 'STREAM', note };
  if (
    list.length > 0 &&
    Object.hasOwn(byDesign ?? {}, group?.pack) &&
    list.every(
      (result) =>
        result.frame === 'PLACEHOLDER' && (result.http ?? 200) === 200,
    )
  )
    return { status: 'BY-DESIGN', note: byDesign[group.pack] };
  if (list.length === 0)
    return {
      status: 'NOT SAMPLED',
      note: 'no camera left to sample (each was sampled within its refresh window)',
    };
  if (list.every((result) => result.frame === 'WAITING'))
    return {
      status: 'NOT SAMPLED',
      note: "inside the provider's refresh window",
    };
  return { status: 'FAILED', note: list.map(sampleReason).join('; ') };
}

function countBy(list, key) {
  const out = {};
  for (const item of list) {
    const value = String(item?.[key] || (key === 'feedType' ? 'image' : ''));
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

/**
 * The catalog per pack: counts, ids, source kinds and feed types. Accepts the
 * body of /api/cctv/sources or a summary this function wrote.
 * @returns {{total:number, packs:Record<string,{count:number, ids:string[], sourceKinds:object, feedTypes:object}>}}
 */
export function summarizeCatalog(body) {
  if (body && typeof body === 'object' && Array.isArray(body.sources)) {
    const byPack = new Map();
    for (const source of body.sources) {
      if (!source || typeof source.pack !== 'string' || !source.pack) continue;
      if (!byPack.has(source.pack)) byPack.set(source.pack, []);
      byPack.get(source.pack).push(source);
    }
    const packs = {};
    let total = 0;
    for (const [pack, list] of byPack) {
      total += list.length;
      packs[pack] = {
        count: list.length,
        ids: list.map((source) => String(source.id)),
        sourceKinds: countBy(list, 'sourceKind'),
        feedTypes: countBy(list, 'feedType'),
      };
    }
    return { total, packs };
  }
  if (
    body &&
    typeof body === 'object' &&
    body.packs &&
    typeof body.packs === 'object' &&
    !Array.isArray(body.packs)
  ) {
    const packs = {};
    let total = 0;
    for (const [pack, row] of Object.entries(body.packs)) {
      const ids = Array.isArray(row?.ids) ? row.ids.map(String) : [];
      const count = Number.isFinite(Number(row?.count))
        ? Number(row.count)
        : ids.length;
      total += count;
      packs[pack] = {
        count,
        ids,
        sourceKinds: { ...(row?.sourceKinds ?? {}) },
        feedTypes: { ...(row?.feedTypes ?? {}) },
      };
    }
    return {
      total: Number.isFinite(Number(body.total)) ? Number(body.total) : total,
      packs,
    };
  }
  return { total: 0, packs: {} };
}

/** Baseline packs whose cameras another pack may serve instead, under the same ids. */
export const SUPERSEDED_PACKS = Object.freeze({
  'world-cameras': Object.freeze({ by: 'oregon' }),
});

/**
 * Every pack of the baseline against the current catalog: count and ids. For
 * a pack of `superseded`, a baseline id that its `by` pack serves now counts
 * as kept, and the row says how many moved there.
 * @returns {Array<{pack, before, after, kept, lost, added, ok, note, moved?, movedTo?}>}
 */
export function compareCatalog(
  before,
  after,
  { slack = 0.05, superseded = SUPERSEDED_PACKS } = {},
) {
  const was = summarizeCatalog(before).packs;
  const now = summarizeCatalog(after).packs;
  const rows = [];
  for (const [pack, row] of Object.entries(was)) {
    if (!(row.count > 0)) continue;
    const current = now[pack];
    const currentIds = new Set(current?.ids ?? []);
    const previousIds = new Set(row.ids);
    // The pack that may serve this pack's cameras instead, when it serves any.
    const by =
      superseded && Object.hasOwn(superseded, pack)
        ? superseded[pack]?.by
        : undefined;
    const byIds =
      typeof by === 'string' && by !== pack
        ? new Set(now[by]?.ids ?? [])
        : null;
    const moved = byIds
      ? row.ids.filter((id) => !currentIds.has(id) && byIds.has(id)).length
      : 0;
    const kept = row.ids.filter((id) => currentIds.has(id)).length + moved;
    const added = (current?.ids ?? []).filter(
      (id) => !previousIds.has(id),
    ).length;
    const count = current?.count ?? 0;
    const allowed = Math.max(1, Math.floor(row.count * slack));
    const ok = count >= 1 && kept >= row.count - allowed;
    const note = ok
      ? `kept ${kept} of ${row.count}`
      : count === 0
        ? `no cameras now (kept ${kept} of ${row.count})`
        : `kept ${kept} of ${row.count}; at most ${allowed} may go`;
    rows.push({
      pack,
      before: row.count,
      after: count,
      kept,
      lost: row.count - kept,
      added,
      ok,
      note: moved > 0 ? `${note} (${moved} now served by ${by})` : note,
      ...(moved > 0 ? { moved, movedTo: by } : {}),
    });
  }
  for (const [pack, row] of Object.entries(now)) {
    if (Object.hasOwn(was, pack) && was[pack].count > 0) continue;
    rows.push({
      pack,
      before: 0,
      after: row.count,
      kept: 0,
      lost: 0,
      added: row.count,
      ok: true,
      note: 'not in the baseline',
    });
  }
  return rows;
}

const PROVIDER_DOWN = /^(http-5\d\d|http-429|timeout|network|rate-limited)$/;
const KEY_REFUSED = new Set(['http-400', 'http-401', 'http-403']);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The evidence that lets a named toleration be accepted, or null (D9). A
 * refused key never has any.
 * @returns {?string}
 */
export function tolerationEvidence(item, facts = {}) {
  const name = String(item ?? '');
  if (name.startsWith('pack:')) {
    const row = facts.row ?? null;
    if (row?.keyRejected === true) return null;
    if (row?.keySet === true && KEY_REFUSED.has(row?.lastError)) return null;
    if (facts.preExisting?.evidence) return facts.preExisting.evidence;
    if (PROVIDER_DOWN.test(String(row?.lastError ?? '')))
      return `provider not answering: ${row.lastError}`;
    const baselineRow = facts.baselineRow;
    // A lost catalog needs provider evidence (rules 1 and 2): the live share
    // of other packs says nothing about this pack's camera list (D9).
    if (baselineRow?.ok === false) return null;
    if (
      row?.keySet !== true &&
      baselineRow !== undefined &&
      (baselineRow === null || !(Number(baselineRow.before) > 0))
    )
      return 'no cameras in the baseline either';
    const share = Number(facts.liveShare);
    if (Number(baselineRow?.before) > 0 && share >= 0.8)
      return `${Math.round(share * 100)} % of the other packs served live pictures in the same run`;
    return null;
  }
  if (name.startsWith('layer:')) {
    if (facts.preExisting?.evidence) return facts.preExisting.evidence;
    const proxy = (facts.statuses ?? []).find((status) =>
      [502, 503, 504].includes(Number(status)),
    );
    if (proxy !== undefined)
      return `the app's own proxy answered ${proxy} for the provider`;
    if (facts.stale)
      return `the feed serves older data: ${textOf(facts.rowText)}`;
    return null;
  }
  if (name === 'terrain-backfill') {
    const warm = facts.warm;
    if (!warm) return 'terrain warm-up was not run';
    const now = Number.isFinite(facts.now) ? facts.now : Date.now();
    const finished =
      typeof warm.finishedAt === 'number'
        ? warm.finishedAt
        : Date.parse(warm.finishedAt);
    if (warm.complete === true) {
      if (Number.isFinite(finished) && now - finished < DAY_MS) return null;
      return `terrain warm-up is older than 24 h (${textOf(warm.finishedAt) || 'no time'}); run --warm-terrain again`;
    }
    // Only chunks the service did not answer are evidence. A run whose
    // chunks were all answered but whose cache check failed (verifyFailed)
    // has nothing left to excuse, and neither has a record without its list.
    if (!Array.isArray(warm.incomplete) || warm.incomplete.length === 0)
      return null;
    return `terrain warm-up incomplete: ${warm.incomplete.length} of ${warm.chunks ?? '?'} chunks`;
  }
  return null;
}

/** Why `--tolerate terrain-backfill` was refused, from the warm-up record. */
export function terrainRefusalNote(warm) {
  if (warm && warm.complete !== true)
    return 'toleration refused: no evidence (every chunk of the warm-up was answered, but its cache check failed or its record lists no chunk: run --warm-terrain again)';
  return 'toleration refused: no evidence (the warm-up finished complete less than 24 h ago, so a refusal is a real failure)';
}

/**
 * Q4 step 3: a named toleration with evidence turns a failed layer record
 * into TOLERATED (D9). A refused key never has evidence, and neither has a
 * layer that waits for its key: its own keyless answers are the regression
 * (key not set, but not silent), not a provider outage. Mutates and returns
 * `record`.
 */
export function layerToleration(record, { named = false } = {}) {
  if (!record?.fails || !named) return record;
  const note = textOf(record.note);
  const refusedKey = /refused the key|rejected the key/.test(note);
  const waitsForKey =
    record.loadStatus === 'KEY NOT SET' ||
    note.startsWith('key not set, but not silent') ||
    note.startsWith('the HUD line ');
  const item = String(record.item ?? '');
  const evidence =
    refusedKey || waitsForKey
      ? null
      : tolerationEvidence(item, {
          preExisting: PRE_EXISTING.find((entry) => entry.item === item),
          statuses: record.providerStatuses ?? [],
          stale: record.loadStatus === 'STALE',
          rowText: record.row?.meta,
        });
  if (evidence) {
    record.failedAs = { status: record.status, note: record.note };
    record.status = 'TOLERATED';
    record.evidence = evidence;
    record.fails = false;
  } else record.toleration = 'toleration refused: no evidence';
  return record;
}

/** At least `minIntervalMs` between the starts of two requests. */
export function createPacer({
  minIntervalMs = 1000,
  now = Date.now,
  sleep: wait = sleep,
} = {}) {
  let last = null;
  return async function pace() {
    if (last !== null) {
      const gap = last + minIntervalMs - now();
      if (gap > 0) await wait(gap);
    }
    last = now();
  };
}

/** The first segment address of an HLS playlist, or null. */
export function playlistSegment(text) {
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith('#')) return line;
  }
  return null;
}

// ── Q4: the layer phase ───────────────────────────────────────────────────

const RENDER_FAILURE = /^\[Render\] The globe stopped drawing/;
const KEPT_EVENTS = 20;
/**
 * The HUD redraws its summary line on a 15 s timer (src/hud.js
 * HUD_SUMMARY_INTERVAL_MS) and on camera moves, not when a layer switches on.
 * A reading of #hud-summary proves K4b only when it was taken at least this
 * long after the layer settled, so a timer redraw fell in between.
 */
export const HUD_PROOF_AFTER_MS = 16000;

/**
 * One attempt of one layer: its verdict plus the events of its turn (Q4
 * steps 3 and 4). A failing event, an unexcused terrain refusal, or a key
 * that is not set but not silent fails the attempt.
 * @param {{plan:object, verdict:{status:string, note:string, count:number}, events:Array<object>,
 *   origin:string, terrainAccepted?:boolean, hudSummary?:?string,
 *   hudReadings?:Array<{afterMs:number, text:string}>}} input
 *   `hudReadings` are the #hud-summary texts, each with the time since the
 *   layer settled as KEY NOT SET; only those of HUD_PROOF_AFTER_MS or more are
 *   judged, and at least one is needed. `hudSummary` is one untimed reading,
 *   judged as it is (used only when `hudReadings` is not given).
 */
export function judgeAttempt({
  plan,
  verdict,
  events = [],
  origin,
  terrainAccepted = false,
  hudSummary = null,
  hudReadings,
}) {
  const errors = [];
  const allowed = [];
  const terrain = [];
  const thirdParty = {};
  const statuses = [];
  const providerStatuses = [];
  for (const event of events) {
    if (event.verdict === 'fail') errors.push(event);
    else if (event.verdict === 'allowed') allowed.push(event);
    else if (event.verdict === 'terrain') terrain.push(event);
    else if (event.verdict === 'third-party') {
      const host = parseUrl(event.url)?.hostname || 'unknown';
      thirdParty[host] = (thirdParty[host] ?? 0) + 1;
    }
    const url = parseUrl(event.url);
    if (
      event.kind === 'response' &&
      Number(event.status) >= 400 &&
      url?.origin === origin
    ) {
      statuses.push(Number(event.status));
      // The ground-height route is not the layer's provider: its refusals are
      // judged as terrain events and never excuse the layer (D9).
      if (url.pathname !== '/api/terrain/heights')
        providerStatuses.push(Number(event.status));
    }
  }
  let status = verdict?.status ?? 'FAILED';
  let note = textOf(verdict?.note);
  if (status === 'KEY NOT SET' && plan?.kind === 'key') {
    if (errors.length > 0 || statuses.length > 0) {
      status = 'FAILED';
      note = `key not set, but not silent: ${errors.length} failing event(s), same-origin answers ${statuses.join(', ') || 'none'} (${note})`;
    } else if (Array.isArray(hudReadings)) {
      const late = hudReadings.filter(
        (reading) => Number(reading?.afterMs) >= HUD_PROOF_AFTER_MS,
      );
      const loud = late.find((reading) =>
        String(reading?.text ?? '').startsWith('UNAVAILABLE'),
      );
      if (loud) {
        status = 'FAILED';
        note = `the HUD line still says UNAVAILABLE for a layer that only waits for its key: ${String(loud.text).slice(0, 120)}`;
      } else if (!late.length) {
        status = 'FAILED';
        note = `the HUD line was not read ${HUD_PROOF_AFTER_MS / 1000} s or more after the layer settled, so K4b is not proved (${note})`;
      }
    } else if (
      typeof hudSummary === 'string' &&
      hudSummary.startsWith('UNAVAILABLE')
    ) {
      status = 'FAILED';
      note = `the HUD line still says UNAVAILABLE for a layer that only waits for its key: ${hudSummary.slice(0, 120)}`;
    }
  }
  const terrainFails = terrain.length > 0 && !terrainAccepted;
  if (
    status !== 'FAILED' &&
    status !== 'STALE' &&
    (errors.length > 0 || terrainFails)
  ) {
    const why = [];
    if (errors.length)
      why.push(`${errors.length} failing console or network event(s)`);
    if (terrainFails)
      why.push(
        `${terrain.length} terrain height refusal(s) without an accepted terrain-backfill toleration`,
      );
    note = `${status} but ${why.join(' and ')}${note ? ` (${note})` : ''}`;
    status = 'FAILED';
  }
  return {
    status,
    note,
    count: Number(verdict?.count) || 0,
    fails: status === 'FAILED' || status === 'STALE',
    errors,
    allowed,
    terrain,
    thirdParty,
    statuses,
    providerStatuses,
  };
}

/** Read one layer's state, its row and its extras in one bounded evaluate. */
function readLayer(page, id, extraKind) {
  return evalBounded(
    page,
    ({ id: layerId, extraKind: kind }) => {
      const dm = window.__godsEyeView.dataManager;
      const entry = dm.getAll().find((layer) => layer.id === layerId) ?? null;
      const plain = (value) =>
        JSON.parse(
          JSON.stringify(value ?? {}, (_, item) =>
            item instanceof Error ? item.message : item,
          ),
        );
      const rowEl = document.querySelector(
        `.data-toggle-row[data-layer-id="${CSS.escape(layerId)}"]`,
      );
      const button = rowEl?.querySelector('.data-toggle-btn');
      const squash = (text) =>
        String(text ?? '')
          .replace(/\s+/g, ' ')
          .trim();
      const row = rowEl
        ? {
            chip: squash(button?.textContent),
            feedState: button?.dataset?.feedState || '',
            meta: squash(rowEl.querySelector('.data-toggle-meta')?.textContent),
            title: button?.getAttribute('title') || '',
          }
        : null;
      const slot = window.__qaEnable ?? {};
      const mine = slot.id === layerId && slot.on === true;
      const extra = {};
      if (kind === 'street-level') {
        const ui = dm.layers?.get?.(layerId)?.module?.getUIState?.();
        const mapillary = Array.isArray(ui?.providers)
          ? ui.providers.find((provider) => provider.id === 'mapillary')
          : null;
        if (mapillary?.keyRejected === true)
          extra.keyNotInUse = 'Mapillary refused the token';
        else if (mapillary && mapillary.configured === false)
          extra.keyNotInUse = 'the server reports no Mapillary token';
        extra.mapillaryChipTitle =
          document
            .querySelector('#sl-provider-chips [data-chip-id="mapillary"]')
            ?.getAttribute('title') ?? null;
      }
      if (kind === 'key')
        extra.hudSummary = squash(
          document.querySelector('#hud-summary')?.textContent,
        );
      return {
        present: Boolean(entry),
        enabled: entry?.enabled === true,
        lifecycleState: entry?.lifecycleState ?? 'missing',
        stats: plain(entry?.stats),
        enableDone: mine && slot.done === true,
        enableError: mine ? (slot.error ?? null) : null,
        row,
        extra,
      };
    },
    { id, extraKind },
  );
}

/** Start setEnabled in the page and return at once; the poll observes it. */
function startToggle(page, id, on, origin) {
  return evalBounded(
    page,
    ({ id: layerId, on: wanted, origin: how }) => {
      const dm = window.__godsEyeView.dataManager;
      const slot = {
        id: layerId,
        on: wanted,
        done: false,
        result: null,
        error: null,
      };
      window.__qaEnable = slot;
      Promise.resolve()
        .then(() => dm.setEnabled(layerId, wanted, { origin: how }))
        .then(
          (result) =>
            Object.assign(slot, { done: true, result: result !== false }),
          (error) =>
            Object.assign(slot, {
              done: true,
              error: String(error?.message || error),
            }),
        );
      return true;
    },
    { id, on, origin },
  );
}

const renderErrorCount = async (page) => {
  const read = await evalBounded(
    page,
    () => (window.__qaRenderErrors ?? []).length,
    null,
  );
  return read.ok ? Number(read.value) || 0 : null;
};

const flyTo = (page, view) =>
  evalBounded(
    page,
    (state) => {
      const g = window.__godsEyeView;
      try {
        g.viewer.camera.cancelFlight();
      } catch {
        /* nothing in flight */
      }
      g.styleManager.applyCameraState(state, 1.2);
      return true;
    },
    view,
  );

/** The events of one turn, judged with that layer on. */
function judgeEvents(events, context, dropWindow = null) {
  return events
    .filter((event) => {
      if (!dropWindow) return true;
      if (event.t < dropWindow.from || event.t > dropWindow.to + 2000)
        return true;
      if (event.kind !== 'console.error' && event.kind !== 'requestfailed')
        return true;
      let path = parseUrl(event.url)?.pathname ?? '';
      try {
        path = decodeURIComponent(path);
      } catch {
        /* keep it as it is */
      }
      // Event URLs are scrubbed (a UUID id reads REDACTED): compare both forms.
      return path !== dropWindow.path && path !== scrubText(dropWindow.path);
    })
    .map((event) => ({ ...event, ...classifyEvent(event, context) }));
}

function keepSome(list) {
  return list
    .slice(0, KEPT_EVENTS)
    .map(({ t, kind, text, url, status, verdict, rule }) => ({
      t,
      kind,
      text,
      ...(url ? { url } : {}),
      ...(status !== undefined ? { status } : {}),
      verdict,
      ...(rule ? { rule } : {}),
    }));
}

/**
 * Switch every layer on, one at a time, the way a click does, and judge it
 * (Q4). Records are pushed into `records` as they are made, so a run that
 * stops early still reports what it measured.
 * @returns {Promise<Array<object>>} the records
 */
/**
 * The layers a run measures: the plan's order, then any the app has that the
 * plan does not, narrowed by --only and --skip. `missing` holds each --only
 * id that is neither planned nor present.
 */
export function layerOrder({ present = new Map(), only = [], skip = [] } = {}) {
  const planned = LAYER_PLAN.map((entry) => entry.id);
  const unknown = [...present.keys()].filter((id) => !planFor(id));
  let order = [...planned, ...unknown];
  if (only.length) order = order.filter((id) => only.includes(id));
  if (skip.length) order = order.filter((id) => !skip.includes(id));
  const missing = [...new Set(only)].filter(
    (id) => !planFor(id) && !present.has(id),
  );
  return { order, missing };
}

/** Q4 step 1: every layer that is on or switching on goes off, the same way. */
export async function isolateLayers(
  page,
  how,
  { settleMs = 1500, evalMs = 60_000 } = {},
) {
  const result = await evalBounded(
    page,
    async (by) => {
      const dm = window.__godsEyeView.dataManager;
      await Promise.allSettled(
        dm
          .getAll()
          .filter(
            (layer) =>
              layer.enabled === true || layer.lifecycleState === 'enabling',
          )
          .map((layer) => dm.setEnabled(layer.id, false, { origin: by })),
      );
      return true;
    },
    how,
    evalMs,
  );
  if (settleMs) await sleep(settleMs);
  return result;
}

/**
 * Wait until one layer reads off: {off:true}, {off:false} when it is still
 * on at the end, or {off:null} when the page could not be read.
 */
export async function waitLayerOff(
  page,
  id,
  { timeoutMs = 15_000, pollMs = 500, evalMs = 8000 } = {},
) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const read = await evalBounded(
      page,
      (layerId) => {
        const entry = window.__godsEyeView.dataManager
          .getAll()
          .find((layer) => layer.id === layerId);
        return {
          enabled: entry?.enabled === true,
          lifecycleState: entry?.lifecycleState ?? 'missing',
        };
      },
      id,
      evalMs,
    );
    if (!read.ok) return { off: null, reason: read.reason };
    if (
      read.value.enabled === false &&
      read.value.lifecycleState === 'disabled'
    )
      return { off: true };
    if (Date.now() >= until) return { off: false };
    await sleep(pollMs);
  }
}

/** A layer still on after the switch-off wait fails its attempt (Q4 step 1). */
export function markStuckOn(attempt) {
  attempt.status = 'FAILED';
  attempt.note = `did not switch off within 15 s${attempt.note ? `; ${attempt.note}` : ''}`;
  attempt.fails = true;
  return attempt;
}

/** Stop the in-page camera check's 100 ms gap meter. */
export function stopGapMeter(page) {
  return evalBounded(
    page,
    () => {
      clearInterval(window.__qaGapTimer);
      delete window.__qaGapTimer;
      delete window.__qaGap;
      return true;
    },
    null,
  );
}

async function runLayers(
  session,
  {
    keys,
    home,
    options,
    records = [],
    terrainAccepted = false,
    onCameras = null,
    notVerified = [],
  },
) {
  const { page, origin } = session;
  const how = options.origin;
  const context = (layerId) => ({
    origin,
    layerId,
    step: null,
    softwareGl: session.softwareGl,
    keys,
  });
  const listing = await evalBounded(
    page,
    () =>
      window.__godsEyeView.dataManager
        .getAll()
        .map((layer) => ({ id: layer.id, enabled: layer.enabled === true })),
    null,
  );
  if (!listing.ok) {
    records.push({
      item: 'layers',
      id: null,
      status: 'FAILED',
      note: `page unresponsive before the layer phase: ${listing.reason}`,
    });
    return records;
  }
  const present = new Map(
    listing.value.map((layer) => [layer.id, layer.enabled]),
  );
  const wanted = [...present];
  const camera = await evalBounded(
    page,
    () => window.__godsEyeView.styleManager?.getCameraState?.() ?? null,
    null,
  );
  const homeView = home ?? (camera.ok ? camera.value : null);
  let restored = false;
  const restore = async () => {
    if (restored) return;
    restored = true;
    await stopGapMeter(page);
    await evalBounded(
      page,
      async ({ wanted: list, origin: by }) => {
        const dm = window.__godsEyeView.dataManager;
        const now = new Map(
          dm.getAll().map((layer) => [layer.id, layer.enabled === true]),
        );
        await Promise.allSettled(
          list
            .filter(([id, on]) => now.has(id) && now.get(id) !== on)
            .map(([id, on]) => dm.setEnabled(id, on, { origin: by })),
        );
        return true;
      },
      { wanted, origin: how },
      60_000,
    );
    if (homeView) await flyTo(page, homeView);
  };
  cleanups.push(restore);
  try {
    // Nothing else on, so no other layer's events are blamed on the one under test.
    await isolateLayers(page, how);
    const { order, missing } = layerOrder({
      present,
      only: options.only,
      skip: options.skip,
    });
    // An --only id that is neither planned nor in the app (a typo) measured nothing.
    for (const id of missing) {
      records.push({
        item: `layer:${id}`,
        id,
        view: null,
        status: 'FAILED',
        note: `no such layer: ${id}`,
        count: 0,
        seconds: 0,
      });
      say(`  ${id}  FAILED  no such layer`);
    }
    for (let index = 0; index < order.length; index += 1) {
      const id = order[index];
      const plan = planFor(id);
      if (!present.has(id)) {
        records.push({
          item: `layer:${id}`,
          id,
          view: null,
          status: 'FAILED',
          note: 'the app has no layer with this id (LAYER_PLAN lists it)',
          count: 0,
          seconds: 0,
        });
        say(`  ${id}  FAILED  the app has no layer with this id`);
        continue;
      }
      const effective = plan ?? {
        id,
        kind: 'data',
        views: ['home'],
        maxSec: DEFAULT_MAX_SEC,
      };
      const attempts = [];
      try {
        for (const view of effective.views) {
          const attempt = await runAttempt(session, {
            id,
            plan: effective,
            view,
            home: homeView,
            keys,
            how,
            context: context(id),
            terrainAccepted,
            onCameras: id === 'cctv' ? onCameras : null,
          });
          attempts.push(attempt);
          if (!plan) {
            attempt.status = 'FAILED';
            attempt.note = `no plan for this layer: add it to LAYER_PLAN (it read ${attempt.loadStatus}: ${attempt.note})`;
            attempt.fails = true;
          }
          if (attempt.reloaded)
            say(`  reloaded the page after a render failure during ${id}`);
          if (!effective.allViews && !attempt.fails) break;
        }
      } catch (error) {
        if (error instanceof HarnessExit) {
          for (const rest of order.slice(index))
            notVerified.push({
              item: `layer:${rest}`,
              why: 'could not verify (window hidden)',
            });
        }
        throw error;
      }
      const toRecord = (attempt, item) => {
        const name = item.slice('layer:'.length);
        return layerToleration(
          { item, id, ...attempt },
          {
            named:
              options.tolerate.layers.has(name) ||
              options.tolerate.layers.has(id),
          },
        );
      };
      const made = effective.allViews
        ? attempts.map((attempt) =>
            toRecord(attempt, `layer:${id}@${attempt.view}`),
          )
        : [
            {
              ...toRecord(attempts.at(-1), `layer:${id}`),
              ...(attempts.length > 1
                ? {
                    attempts: attempts
                      .slice(0, -1)
                      .map(
                        ({
                          view,
                          status,
                          note,
                          count,
                          seconds,
                          errorCount,
                        }) => ({
                          view,
                          status,
                          note,
                          count,
                          seconds,
                          errorCount,
                        }),
                      ),
                  }
                : {}),
            },
          ];
      for (const record of made) {
        records.push(record);
        say(
          `  ${record.id} @${record.view}  ${record.status}  ${record.count}  ${record.seconds} s  ${String(record.note).slice(0, 160)}${record.evidence ? `  [evidence: ${record.evidence}]` : ''}${record.toleration ? `  [${record.toleration}]` : ''}`,
        );
      }
    }
  } finally {
    await restore();
  }
  return records;
}

/** One layer in one view: fly, switch on, poll, judge, switch off (Q4 step 2). */
async function runAttempt(
  session,
  { id, plan, view, home, keys, how, context, terrainAccepted, onCameras },
) {
  const { page, origin } = session;
  const visible = await ensureVisible(page);
  if (visible.state === 'hidden') throw hiddenExit(id, screenLocked() === true);
  const started = Date.now();
  const base = {
    view,
    row: null,
    extra: {},
    seconds: 0,
    count: 0,
    errors: [],
    allowed: [],
    thirdParty: {},
    terrain: [],
    statuses: [],
  };
  if (visible.state === 'unreadable') {
    const recovered = await recoverPage(session, how);
    return {
      ...base,
      status: 'FAILED',
      loadStatus: 'FAILED',
      note: `page unresponsive: ${visible.reason}`,
      fails: true,
      reloaded: recovered,
    };
  }
  const target = view === 'home' ? home : VIEWS[view];
  if (target) await flyTo(page, target);
  await sleep(4500);
  const mark = session.events.length;
  const renderMark = await renderErrorCount(page);
  const enabledAt = Date.now();
  const toggle = await startToggle(page, id, true, how);
  const extraKind =
    id === 'street-level' ? 'street-level' : plan.kind === 'key' ? 'key' : null;
  let snap = null;
  let verdict = null;
  let unresponsive = toggle.ok ? null : toggle.reason;
  const flightsExtra = () => {
    if (id !== 'flights') return {};
    const modes = session.events
      .slice(mark)
      .filter((event) => event.kind === 'response' && event.authMode)
      .map((event) => String(event.authMode));
    return modes.length && !modes.includes('oauth')
      ? { keyNotInUse: `OpenSky answered as ${modes.at(-1)}` }
      : {};
  };
  // K4b: a key layer that settles as KEY NOT SET is read on until a HUD
  // timer redraw has passed (HUD_PROOF_AFTER_MS after it settled).
  const hudReadings = plan.kind === 'key' ? [] : null;
  let keySettledAt = null;
  while (!unresponsive) {
    const readStart = Date.now();
    const read = await readLayer(page, id, extraKind);
    if (!read.ok) {
      unresponsive = read.reason;
      break;
    }
    snap = read.value;
    snap.extra = { ...snap.extra, ...flightsExtra() };
    verdict = classifyLayer(plan, snap, keys);
    const now = Date.now();
    const elapsed = now - enabledAt;
    const waitsForKey = verdict.settled && verdict.status === 'KEY NOT SET';
    if (hudReadings) {
      // The time since settling is counted from the end of the first
      // settled reading and to the start of each read: never overstated.
      if (keySettledAt !== null && waitsForKey)
        hudReadings.push({
          afterMs: readStart - keySettledAt,
          text: textOf(snap.extra?.hudSummary),
        });
      if (!waitsForKey) keySettledAt = null;
      else if (keySettledAt === null) keySettledAt = now;
    }
    const hudProved =
      !hudReadings ||
      !waitsForKey ||
      hudReadings.some((reading) => reading.afterMs >= HUD_PROOF_AFTER_MS);
    if (verdict.settled && elapsed >= 5000 && hudProved) break;
    const limitMs =
      plan.maxSec * 1000 +
      (hudReadings && waitsForKey ? HUD_PROOF_AFTER_MS + 2000 : 0);
    if (elapsed >= limitMs) break;
    await sleep(1000);
  }
  if (snap) verdict = classifyLayer(plan, snap, keys, { final: true });
  let pageRecord = null;
  if (!unresponsive && onCameras)
    try {
      pageRecord = await onCameras(session);
    } finally {
      await stopGapMeter(page);
    }
  // Switch off, the same way, and wait until it is off.
  const off = unresponsive
    ? { ok: false }
    : await startToggle(page, id, false, how);
  let stuckOn = false;
  if (off.ok) {
    stuckOn = (await waitLayerOff(page, id)).off === false;
    await sleep(1500);
  }
  const events = judgeEvents(
    session.events.slice(mark),
    context,
    pageRecord?.dropWindow ?? null,
  );
  const renderAfter = unresponsive ? null : await renderErrorCount(page);
  const renderLine = events.find((event) =>
    RENDER_FAILURE.test(String(event.text ?? '')),
  );
  const renderFailed =
    (renderMark !== null && renderAfter !== null && renderAfter > renderMark) ||
    Boolean(renderLine);
  const judged = judgeAttempt({
    plan,
    verdict: unresponsive
      ? {
          status: 'FAILED',
          note: `page unresponsive: ${unresponsive}`,
          count: verdict?.count ?? 0,
        }
      : verdict,
    events,
    origin,
    terrainAccepted,
    ...(hudReadings ? { hudReadings } : {}),
  });
  const attempt = {
    ...base,
    status: judged.status,
    loadStatus: verdict?.status ?? 'FAILED',
    note: judged.note,
    count: judged.count,
    seconds: Math.round((Date.now() - enabledAt) / 100) / 10,
    row: snap?.row ?? null,
    extra: snap?.extra ?? {},
    errorCount: judged.errors.length,
    errors: keepSome(judged.errors),
    allowed: keepSome(judged.allowed),
    allowedRules: countRules(judged.allowed),
    thirdParty: judged.thirdParty,
    terrain: keepSome(judged.terrain),
    terrainCount: judged.terrain.length,
    statuses: judged.statuses,
    providerStatuses: judged.providerStatuses,
    fails: judged.fails,
  };
  // K4b evidence: the last HUD readings, with their time since settling.
  if (hudReadings?.length) attempt.hudReadings = hudReadings.slice(-3);
  if (pageRecord) attempt.cameraPage = pageRecord;
  if (stuckOn) {
    // The next layer must not run beside this one.
    markStuckOn(attempt);
    await isolateLayers(page, how);
  }
  if (renderFailed) {
    const text =
      renderLine?.text ??
      (
        await evalBounded(
          page,
          (n) => (window.__qaRenderErrors ?? []).slice(n).join(' | '),
          renderMark ?? 0,
        )
      ).value ??
      'render error';
    attempt.status = 'FAILED';
    attempt.note = `render failure: ${String(text).slice(0, 300)}`;
    attempt.fails = true;
  }
  if (renderFailed || unresponsive)
    attempt.reloaded = await recoverPage(session, how);
  // A failing verdict in a window that has gone hidden measured nothing (Q3).
  if (attempt.fails && !attempt.reloaded) {
    const again = await ensureVisible(page);
    if (again.state === 'hidden') throw hiddenExit(id, screenLocked() === true);
  }
  attempt.totalSeconds = Math.round((Date.now() - started) / 100) / 10;
  return attempt;
}

function countRules(list) {
  const out = {};
  for (const event of list)
    if (event.rule) out[event.rule] = (out[event.rule] ?? 0) + 1;
  return out;
}

/**
 * Reload the app after a render failure or a hung page; true when it came
 * back. The app restores saved layer choices on boot, so the layer that hung
 * may be on again: step 1's switch-off runs once more before the next layer.
 */
async function recoverPage(session, how) {
  try {
    await waitForApp(session.page, session.origin);
    await sleep(3000);
  } catch {
    return false;
  }
  await isolateLayers(session.page, how);
  return true;
}

// ── Q5: the camera runner and the in-page camera check ────────────────────

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Read the baseline file named by --baseline; one that cannot be read is exit 2. */
function readBaseline(path) {
  let body;
  try {
    body = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new HarnessExit(
      `the baseline file cannot be read: ${scrub(path)} (${error?.message || error})`,
    );
  }
  const summary = summarizeCatalog(body);
  if (Object.keys(summary.packs).length === 0)
    throw new HarnessExit(
      `the baseline file holds no camera packs: ${scrub(path)}`,
    );
  return summary;
}

const busyRow = (row) =>
  row?.state === 'loading' ||
  (row?.state === 'stale' && /refreshing$/.test(String(row?.message ?? '')));
const catalogBusy = (body) =>
  (Array.isArray(body?.packs) && body.packs.some(busyRow)) ||
  body?.catalog?.refreshing === true;

const STILL_TYPES = new Set(['image', 'mjpeg']);
const VIDEO_TYPES = new Set(['mp4', 'webm']);

/**
 * The camera phase against the app's own server (Q5 runner): pack status
 * rows, the baseline, paced frame and stream samples, the request budgets.
 * The harness never calls a provider itself.
 */
async function runCameras(
  origin,
  options,
  { baseline = null, now = Date.now } = {},
) {
  const record = {
    catalog: null,
    packs: [],
    groups: [],
    requiredPacksMissing: [],
    packStatusMissing: false,
    statusMissing: [],
    baseline: null,
    budgets: { before: null, after: null },
    frames: { before: null, after: null },
    requests: { total: 0, byPack: {} },
    tolerations: [],
    tolerated: [],
    notes: [],
    error: null,
  };
  const count = (pack) => {
    record.requests.total += 1;
    record.requests.byPack[pack] = (record.requests.byPack[pack] ?? 0) + 1;
  };
  // 1. At most one camera phase a minute against one server.
  const pacingFile = `${options.outDir}/pacing.json`;
  const pacing = readJsonFile(pacingFile) ?? {};
  pacing.cameraPhaseAt =
    pacing.cameraPhaseAt && typeof pacing.cameraPhaseAt === 'object'
      ? pacing.cameraPhaseAt
      : {};
  pacing.sampledAt =
    pacing.sampledAt && typeof pacing.sampledAt === 'object'
      ? pacing.sampledAt
      : {};
  const last = Number(pacing.cameraPhaseAt[origin]);
  if (Number.isFinite(last) && now() - last < 60_000 && now() >= last) {
    const wait = 60_000 - (now() - last);
    say(
      `CAMERAS  waiting ${Math.ceil(wait / 1000)} s: a camera phase ran against ${origin} less than a minute ago`,
    );
    await sleep(wait);
  }
  // 2. The status before (it waits for the first catalog load, like every camera route).
  const before = await fetchJson(`${origin}/api/cctv/status`, 120_000);
  record.budgets.before = Array.isArray(before.body?.budgets)
    ? before.body.budgets
    : null;
  record.frames.before = before.body?.frames ?? null;
  // The final contract: the status route answers with budgets and counters.
  const beforeProblem = statusRouteProblem(before, options);
  if (beforeProblem)
    record.statusMissing.push(`${beforeProblem} (before the camera phase)`);
  else if (before.status !== 200)
    record.notes.push(
      `GET /api/cctv/status answered ${before.status || before.error}: no budget or frame counters`,
    );
  // 3. The catalog, once nothing is loading.
  let answer = await fetchJson(`${origin}/api/cctv/sources`, 90_000);
  if (answer.status === 200 && catalogBusy(answer.body)) {
    const deadline = now() + 120_000;
    let status;
    do {
      await sleep(2000);
      status = await fetchJson(`${origin}/api/cctv/status`, 30_000);
    } while (
      now() < deadline &&
      (status.status !== 200 || catalogBusy(status.body))
    );
    answer = await fetchJson(`${origin}/api/cctv/sources`, 90_000);
  }
  if (answer.status !== 200 || !Array.isArray(answer.body?.sources)) {
    record.error = `GET /api/cctv/sources answered ${answer.status || answer.error || 'nothing'}`;
    return record;
  }
  const body = answer.body;
  const sources = body.sources;
  const sourcesOf = new Map();
  for (const source of sources) {
    if (!sourcesOf.has(source.pack)) sourcesOf.set(source.pack, []);
    sourcesOf.get(source.pack).push(source);
  }
  record.catalog = {
    ...(body.catalog && typeof body.catalog === 'object' ? body.catalog : {}),
    served: sources.length,
    trimmedPacks: Array.isArray(body.trimmedPacks)
      ? body.trimmedPacks.length
      : null,
  };
  const rows = Array.isArray(body.packs) ? body.packs : null;
  if (!rows && options.requirePackStatus) record.packStatusMissing = true;
  const rowOf = new Map((rows ?? []).map((row) => [row.pack, row]));
  if (options.writeBaseline) {
    writeReportFile(
      options.writeBaseline,
      `${JSON.stringify(summarizeCatalog(body))}\n`,
    );
    record.notes.push(`baseline written: ${scrub(options.writeBaseline)}`);
  }
  for (const name of options.requirePacks)
    if (!(sourcesOf.get(name)?.length > 0))
      record.requiredPacksMissing.push(name);
  // 4. The baseline.
  const baselineOf = new Map();
  if (baseline) {
    const rowsCompared = compareCatalog(baseline, summarizeCatalog(body));
    for (const row of rowsCompared) baselineOf.set(row.pack, row);
    record.baseline = {
      file: options.baseline ? scrub(options.baseline) : null,
      ok: rowsCompared.every((row) => row.ok),
      rows: rowsCompared,
    };
  } else {
    record.baseline = {
      note: 'no baseline: could not verify that the keyless packs kept their cameras',
    };
  }
  // Every pack the server names or serves, and every pack of the baseline.
  const packNames = [
    ...new Set([
      ...(rows ?? []).map((row) => row.pack),
      ...sourcesOf.keys(),
      ...baselineOf.keys(),
    ]),
  ];
  const stateVerdicts = new Map();
  for (const pack of packNames) {
    const row = rowOf.get(pack);
    if (row) {
      const verdict = packStateVerdict(row);
      if (verdict) stateVerdicts.set(pack, verdict);
    }
  }
  // 5. Frames and streams, paced.
  const recent = pacing.sampledAt;
  const groups = pickCameras(sources, {
    perPack: options.perPack,
    recent,
    now: now(),
  }).filter((group) => !stateVerdicts.has(group.pack));
  const pace = createPacer({ minIntervalMs: 1000 });
  const sampledNow = {};
  const still = async (pack, id) => {
    await pace();
    count(pack);
    sampledNow[id] = now();
    const startedAt = Date.now();
    try {
      const response = await fetchWithTimeout(
        `${origin}/api/cctv/frame/${encodeURIComponent(id)}?lastGood=1`,
        15_000,
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      const ms = Date.now() - startedAt;
      const sniff = sniffImage(bytes);
      const svg =
        sniff === 'svg'
          ? new TextDecoder().decode(bytes.subarray(0, 65_536))
          : undefined;
      const headers = response.headers;
      const frameState = headers.get('x-cctv-frame-state');
      const age = headers.get('x-cctv-frame-age-ms');
      const result = {
        id,
        sampleId: id,
        kind: 'still',
        http: response.status,
        source: headers.get('x-cctv-source'),
        frameState: frameState ?? null,
        ageMs: age === null ? null : Number(age),
        contentType: headers.get('content-type'),
        bytes: bytes.length,
        ms,
        sniff,
        ...(svg !== undefined ? { text: svg.slice(0, 2000) } : {}),
      };
      result.frame = classifyFrame({
        ...result,
        frameState: frameState ?? undefined,
        text: svg,
      });
      if (
        result.frame === 'LIVE' &&
        result.contentType &&
        !String(result.contentType).includes(sniff === 'jpeg' ? 'jpeg' : sniff)
      )
        result.note = `served as ${result.contentType}, bytes are ${sniff}`;
      if (options.requireFrameState && response.status === 200 && !frameState) {
        result.headerMissing = true;
      }
      return result;
    } catch (error) {
      return {
        id,
        sampleId: id,
        kind: 'still',
        frame: 'ERROR',
        http: 0,
        ms: Date.now() - startedAt,
        note: `no answer: ${error?.message || error}`,
      };
    }
  };
  const hls = async (pack, id) => {
    const lease = randomUUID();
    const url = `${origin}/api/cctv/media/${encodeURIComponent(id)}?lease=${lease}`;
    const startedAt = Date.now();
    const deadline = startedAt + 40_000;
    let started = false;
    let note = 'the stream did not start within 40 s';
    sampledNow[id] = now();
    try {
      while (Date.now() < deadline) {
        await pace();
        count(pack);
        let response;
        try {
          response = await fetchWithTimeout(
            url,
            Math.max(1000, deadline - Date.now()),
          );
        } catch (error) {
          note = `no answer: ${error?.message || error}`;
          break;
        }
        if (response.status === 503) {
          await response.arrayBuffer().catch(() => {});
          const retry =
            Math.min(10, Number(response.headers.get('retry-after')) || 2) *
            1000;
          await sleep(Math.min(retry, Math.max(0, deadline - Date.now())));
          continue;
        }
        const type = response.headers.get('content-type') || '';
        const text = await response.text();
        if (response.status !== 200 || !/mpegurl/i.test(type)) {
          note = `playlist answered ${response.status} ${type}`.trim();
          break;
        }
        const segment = playlistSegment(text);
        if (!segment) {
          note = 'the playlist names no segment';
          break;
        }
        await pace();
        count(pack);
        const answer = await fetchWithTimeout(
          new URL(segment, origin).href,
          15_000,
        );
        const bytes = new Uint8Array(await answer.arrayBuffer());
        const segmentType = answer.headers.get('content-type') || '';
        if (
          answer.status === 200 &&
          /video\/mp2t/i.test(segmentType) &&
          bytes[0] === 0x47
        ) {
          started = true;
          note = `${bytes.length} bytes of MPEG-TS`;
        } else
          note = `the first segment answered ${answer.status} ${segmentType}, first byte ${bytes[0] ?? 'none'}`;
        break;
      }
    } catch (error) {
      note = `stream check failed: ${error?.message || error}`;
    } finally {
      count(pack);
      await fetchWithTimeout(url, 10_000, { method: 'DELETE' }).catch(() => {});
    }
    return {
      id,
      sampleId: id,
      kind: 'stream',
      feedType: 'hls',
      started,
      note,
      ms: Date.now() - startedAt,
      source: started ? 'hls-pull' : null,
    };
  };
  const video = async (pack, id, feedType) => {
    await pace();
    count(pack);
    sampledNow[id] = now();
    const startedAt = Date.now();
    try {
      const response = await fetchWithTimeout(
        `${origin}/api/cctv/media/${encodeURIComponent(id)}`,
        15_000,
        { headers: { Range: 'bytes=0-4095' } },
      );
      const type = response.headers.get('content-type') || '';
      await response.body?.cancel().catch(() => {});
      const started =
        (response.status === 200 || response.status === 206) &&
        /^video\//i.test(type);
      return {
        id,
        sampleId: id,
        kind: 'stream',
        feedType,
        started,
        http: response.status,
        contentType: type,
        ms: Date.now() - startedAt,
        note: started ? '' : `answered ${response.status} ${type}`.trim(),
      };
    } catch (error) {
      return {
        id,
        sampleId: id,
        kind: 'stream',
        feedType,
        started: false,
        ms: Date.now() - startedAt,
        note: `no answer: ${error?.message || error}`,
      };
    }
  };
  const packEntries = new Map();
  for (const group of groups) {
    const results = [];
    if (options.frames) {
      const list = (sourcesOf.get(group.pack) ?? [])
        .filter(
          (source) => String(source.sourceKind || '') === group.sourceKind,
        )
        .sort((a, b) => numericOrder(a.id, b.id));
      const used = new Set(group.samples.map((sample) => sample.id));
      for (const sample of group.samples) {
        const feedType = sample.feedType;
        let result;
        if (feedType === 'hls') {
          result = await hls(group.pack, sample.id);
          results.push(result);
          if (!result.started) results.push(await still(group.pack, sample.id));
          continue;
        }
        if (VIDEO_TYPES.has(feedType)) {
          result = await video(group.pack, sample.id, feedType);
          results.push(result);
          if (!result.started) results.push(await still(group.pack, sample.id));
          continue;
        }
        result = await still(group.pack, sample.id);
        results.push(result);
        if (result.frame === 'WAITING') {
          const next = list.find((source) => {
            const id = String(source.id);
            const at = Number(recent[id]);
            return (
              !used.has(id) &&
              STILL_TYPES.has(feedTypeOf(source)) &&
              (!Number.isFinite(at) || now() - at >= resampleMs(source))
            );
          });
          if (next) {
            used.add(String(next.id));
            results.push(await still(group.pack, String(next.id)));
          }
        }
      }
    }
    const baselineRow = baseline ? (baselineOf.get(group.pack) ?? null) : null;
    let verdict = packVerdict(group, results, {
      baselineRow,
      frames: options.frames,
    });
    // Without --no-frame-state every frame answer must say its state (F3.20).
    const unmarked = results
      .filter((result) => result.headerMissing)
      .map((result) => result.id);
    if (unmarked.length)
      verdict = {
        status: 'FAILED',
        note: `frame state header missing (${unmarked.join(', ')})${verdict.note ? `; ${verdict.status}: ${verdict.note}` : `; otherwise ${verdict.status}`}`,
      };
    const row = rowOf.get(group.pack) ?? null;
    const first = results[0] ?? {};
    const entry = {
      pack: group.pack,
      sourceKind: group.sourceKind,
      provider: group.provider,
      status: verdict.status,
      note: verdict.note,
      via: keyedVia(row),
      feed: group.feedTypes.join('+'),
      cameras: group.cameras,
      baseline: baselineRow
        ? { kept: baselineRow.kept, before: baselineRow.before }
        : null,
      sampleId: first.id ?? null,
      source: first.source ?? null,
      frameState: first.frameState ?? null,
      contentType: first.contentType ?? null,
      bytes: first.bytes ?? null,
      ms: first.ms ?? null,
      samples: results,
    };
    record.groups.push(entry);
    if (!packEntries.has(group.pack)) packEntries.set(group.pack, []);
    packEntries.get(group.pack).push(entry);
    say(
      `  ${group.pack}/${group.sourceKind}  ${entry.status}  ${entry.via || '-'}  ${entry.feed}  ${entry.cameras}  ${entry.sampleId ?? '-'}  ${entry.source ?? '-'}  ${entry.frameState ?? '-'}  ${String(entry.note || '').slice(0, 160)}`,
    );
  }
  // One row per pack: its status row's verdict, or the worst of its groups.
  const rank = { FAILED: 5, 'NOT SAMPLED': 2, 'BY-DESIGN': 1 };
  for (const pack of packNames) {
    const row = rowOf.get(pack) ?? null;
    const baselineRow = baseline ? (baselineOf.get(pack) ?? null) : null;
    const entries = packEntries.get(pack) ?? [];
    let status;
    let note;
    if (stateVerdicts.has(pack)) ({ status, note } = stateVerdicts.get(pack));
    else if (entries.length) {
      const worst = [...entries].sort(
        (a, b) => (rank[b.status] ?? 0) - (rank[a.status] ?? 0),
      )[0];
      const good = entries.find((entry) =>
        ['LIVE', 'STREAM', 'LISTED'].includes(entry.status),
      );
      const chosen = worst.status === 'FAILED' ? worst : (good ?? worst);
      status = chosen.status;
      note = chosen.note;
    } else {
      status = 'FAILED';
      note = sourcesOf.get(pack)?.length
        ? 'no camera group was sampled'
        : 'the pack serves no cameras';
    }
    if (
      baselineRow &&
      !baselineRow.ok &&
      !String(note ?? '').includes('against the baseline')
    ) {
      note = `lost cameras against the baseline: kept ${baselineRow.kept} of ${baselineRow.before}${note ? `; ${note}` : ''}`;
      status = 'FAILED';
    }
    record.packs.push({
      pack,
      title: row?.title ?? pack,
      state: row?.state ?? null,
      status,
      note: note ?? '',
      via: keyedVia(row),
      count: row?.count ?? sourcesOf.get(pack)?.length ?? 0,
      served: sourcesOf.get(pack)?.length ?? 0,
      keyEnv: row?.keyEnv ?? null,
      keySet: row?.keySet ?? null,
      keyRejected: row?.keyRejected ?? null,
      lastError: row?.lastError ?? null,
      source: row?.source ?? null,
      message: row?.message ?? '',
      baseline: baselineRow
        ? {
            ok: baselineRow.ok,
            kept: baselineRow.kept,
            before: baselineRow.before,
          }
        : null,
      sampled: entries.length > 0,
    });
    if (!entries.length)
      say(
        `  ${pack}  ${status}  ${keyedVia(row) || '-'}  ${String(note || '').slice(0, 160)}`,
      );
  }
  // 6. The status after: budgets and the last-good counters.
  const after = await fetchJson(`${origin}/api/cctv/status`, 60_000);
  record.budgets.after = Array.isArray(after.body?.budgets)
    ? after.body.budgets
    : null;
  record.frames.after = after.body?.frames ?? null;
  const afterProblem = statusRouteProblem(after, options);
  if (afterProblem)
    record.statusMissing.push(`${afterProblem} (after the camera phase)`);
  // 7. Tolerations, each with its evidence or refused.
  const sampledPacks = record.packs.filter((entry) => entry.sampled);
  for (const pack of options.tolerate.packs) {
    const item = `pack:${pack}`;
    const entry = record.packs.find((candidate) => candidate.pack === pack);
    const others = sampledPacks.filter((candidate) => candidate.pack !== pack);
    const liveShare = others.length
      ? others.filter(
          (candidate) =>
            candidate.status === 'LIVE' || candidate.status === 'STREAM',
        ).length / others.length
      : 0;
    const evidence = tolerationEvidence(item, {
      row: rowOf.get(pack) ?? null,
      baselineRow: baseline ? (baselineOf.get(pack) ?? null) : undefined,
      preExisting: PRE_EXISTING.find((candidate) => candidate.item === item),
      liveShare,
    });
    if (evidence) {
      record.tolerated.push(item);
      if (entry?.status === 'FAILED') {
        entry.failedAs = { status: entry.status, note: entry.note };
        entry.status = 'TOLERATED';
        entry.evidence = evidence;
        for (const group of record.groups)
          if (group.pack === pack && group.status === 'FAILED') {
            group.failedAs = { status: group.status, note: group.note };
            group.status = 'TOLERATED';
            group.evidence = evidence;
          }
      }
      record.tolerations.push({ item, accepted: true, evidence });
    } else
      record.tolerations.push({
        item,
        accepted: false,
        note:
          baseline && baselineOf.get(pack)?.ok === false
            ? 'toleration refused: a lost catalog needs provider evidence'
            : 'toleration refused: no evidence',
      });
  }
  // 8. The pacing file: this phase and every camera sampled; a day at most.
  const cutoff = now() - DAY_MS;
  const sampledAt = {};
  for (const [id, at] of Object.entries({ ...pacing.sampledAt, ...sampledNow }))
    if (Number(at) >= cutoff) sampledAt[id] = Number(at);
  const phases = {};
  for (const [key, at] of Object.entries(pacing.cameraPhaseAt))
    if (Number(at) >= cutoff) phases[key] = Number(at);
  phases[origin] = now();
  try {
    writeReportFile(
      pacingFile,
      `${JSON.stringify({ cameraPhaseAt: phases, sampledAt }, null, 2)}\n`,
    );
  } catch (error) {
    record.notes.push(
      `could not write the pacing file: ${error?.message || error}`,
    );
  }
  return record;
}

/**
 * What is wrong with an answer of `GET /api/cctv/status`, or null. The camera
 * server's final contract (F3.20) is the default: the route answers 200 with
 * `budgets` and `frames.lastGoodRequests`. Only `--no-pack-status` (an older
 * server) turns this into a note, which the caller then writes itself.
 * @param {{status?:number, error?:string, body?:object}} answer from fetchJson
 * @param {{requirePackStatus?:boolean}} options
 * @returns {string|null}
 */
export function statusRouteProblem(answer, options = {}) {
  if (options.requirePackStatus === false) return null;
  if (answer?.status !== 200)
    return `GET /api/cctv/status answered ${answer?.status || answer?.error || 'nothing'}`;
  const body = answer.body;
  const missing = [];
  if (!Array.isArray(body?.budgets)) missing.push('no budgets');
  if (!body?.frames || typeof body.frames !== 'object')
    missing.push('no frame counters');
  else if (!Number.isFinite(Number(body.frames.lastGoodRequests)))
    missing.push('no last-good request counter');
  return missing.length
    ? `GET /api/cctv/status has ${missing.join(' and ')}`
    : null;
}

/**
 * The last-good claim of the in-page check (Q5 step 1): the server's
 * `frames.lastGoodRequests` must grow while the page shows pictures. A
 * missing counter fails by default (final contract); with
 * `--no-pack-status` it is a "could not verify" note.
 * @returns {{lastGood:?{before:number, after:number}, failure:?string, note:?string}}
 */
export function lastGoodCheck(statusBefore, statusAfter, options = {}) {
  const readCounter = (status) => {
    const value = status?.frames?.lastGoodRequests;
    return value === null || value === undefined || value === ''
      ? NaN
      : Number(value);
  };
  const before = readCounter(statusBefore);
  const after = readCounter(statusAfter);
  if (Number.isFinite(before) && Number.isFinite(after))
    return {
      lastGood: { before, after },
      failure:
        after > before
          ? null
          : "the page's pictures are not last-good requests",
      note: null,
    };
  return options.requirePackStatus === false
    ? {
        lastGood: null,
        failure: null,
        note: 'the server has no last-good request counter: could not verify',
      }
    : {
        lastGood: null,
        failure:
          'the server has no last-good request counter (GET /api/cctv/status frames.lastGoodRequests)',
        note: null,
      };
}

/**
 * The camera panel's picture address must ask for a last-good frame
 * (`lastGood=1`, the camera client's contract, F3.20). An address that is not
 * a frame picture (a stream, a data URL, none) says nothing.
 * @param {?string} src the `src` attribute of `#cctv-panel img`
 * @param {{required?:boolean}} options false with `--no-frame-state`
 * @returns {string|null}
 */
export function frameSrcProblem(src, { required = true } = {}) {
  if (!required || typeof src !== 'string' || !src) return null;
  let url;
  try {
    url = new URL(src, 'http://localhost');
  } catch {
    return null;
  }
  if (!url.pathname.startsWith('/api/cctv/frame/')) return null;
  if (url.searchParams.get('lastGood') === '1') return null;
  return `the camera panel's picture is not a last-good request (no lastGood=1): ${String(src).slice(0, 200)}`;
}

/**
 * The images of #cctv-panel counted (Q5 steps 3 and 6). An image is shown
 * when it has a src and is really visible (laid out, not transparent, not
 * hidden): the panel keeps its empty #cctv-frame slot at opacity 0 and with
 * no src while no picture is settled, and that slot is not a broken image.
 * A shown image is complete with pixels, or broken when loaded with none.
 * @param {Array<{src:?string, displayed:boolean, opacity:string,
 *   visibility:string, complete:boolean, naturalWidth:number}>} images
 * @returns {{shown:number, complete:number, broken:string[]}}
 */
export function panelImages(images) {
  const shown = asList(images).filter(
    (img) =>
      typeof img?.src === 'string' &&
      img.src !== '' &&
      img.displayed === true &&
      !(Number(img.opacity) <= 0) &&
      img.visibility !== 'hidden',
  );
  return {
    shown: shown.length,
    complete: shown.filter(
      (img) => img.complete === true && Number(img.naturalWidth) > 0,
    ).length,
    broken: shown
      .filter((img) => img.complete === true && Number(img.naturalWidth) === 0)
      .map((img) => String(img.src).slice(0, 200)),
  };
}

/**
 * After the held picture is released (Q5 step 6), the panel has recovered
 * only when it draws a newly settled picture: a src that is not empty and
 * not the one on screen at the release (the client keeps its last good
 * picture through every failure), complete with pixels, and no broken image.
 */
export function recoveredAfterHold(releaseReading, reading) {
  const src = reading?.src;
  return (
    typeof src === 'string' &&
    src !== '' &&
    src !== (releaseReading?.src ?? null) &&
    reading.srcComplete === true &&
    asList(reading.broken).length === 0
  );
}

/**
 * A reading during the hold against the first one taken after the request
 * was held. A changed picture of the same camera means a request got past
 * the interception (fail); a picture cleared to the placeholder does not; a
 * changed active camera leaves the hold unproved.
 * @returns {?{kind:'fail'|'unverified', text:string}}
 */
export function holdReadingProblem(baseline, reading) {
  if (!baseline || !reading) return null;
  if (String(reading.activeId ?? '') !== String(baseline.activeId ?? ''))
    return {
      kind: 'unverified',
      text: `the active camera changed during the hold (${baseline.activeId} to ${reading.activeId}), so the held picture proves nothing`,
    };
  // A cleared picture (the placeholder) needs no request; a new one does.
  if (
    typeof reading.src === 'string' &&
    reading.src !== '' &&
    reading.src !== (baseline.src ?? null)
  )
    return {
      kind: 'fail',
      text: 'the picture changed while it was held, so a request got past the interception',
    };
  return null;
}

/** The held-picture step's status: a hold that held nothing is not a pass. */
export function heldStepStatus({ held, failures, unverified } = {}) {
  if (asList(failures).length) return 'FAILED';
  if (!held || unverified) return 'not run';
  return 'PASS';
}

/**
 * The in-page camera check, while Cameras is on over Austin (Q5): the frame
 * loop runs, the active picture refreshes by itself, no image is broken, the
 * page does not stall, keyed packs without their key say so, and a held and
 * then failed picture leaves the page working (launch mode only).
 */
async function cameraPageCheck(
  session,
  {
    sourcesById = new Map(),
    packRows = [],
    requirePackStatus = true,
    requireFrameState = true,
  } = {},
) {
  const { page, origin, mode } = session;
  const record = {
    status: 'PASS',
    failures: [],
    notes: [],
    activeId: null,
    readings: [],
    maxGapMs: null,
    packNotes: null,
    lastGood: null,
    refresh: null,
    slowStep: null,
    dropWindow: null,
  };
  const fail = (text) => record.failures.push(text);
  const readStatus = async () =>
    (await fetchJson(`${origin}/api/cctv/status`, 60_000)).body;
  const statusBefore = await readStatus();
  const resetGap = () =>
    evalBounded(
      page,
      () => {
        clearInterval(window.__qaGapTimer);
        const meter = { last: performance.now(), max: 0 };
        window.__qaGap = meter;
        window.__qaGapTimer = setInterval(() => {
          const t = performance.now();
          meter.max = Math.max(meter.max, t - meter.last);
          meter.last = t;
        }, 100);
        return true;
      },
      null,
    );
  const readUi = async () => {
    const read = await evalBounded(
      page,
      () => {
        const ui = window.__godsEyeView?.dataManager?.layers
          ?.get?.('cctv')
          ?.module?.getUIState?.();
        const images = [...document.querySelectorAll('#cctv-panel img')].map(
          (img) => {
            const style = getComputedStyle(img);
            return {
              src: img.getAttribute('src'),
              displayed: img.offsetParent !== null,
              opacity: style.opacity,
              visibility: style.visibility,
              complete: img.complete === true,
              naturalWidth: img.naturalWidth,
            };
          },
        );
        const frame =
          document.querySelector('#cctv-frame') ??
          document.querySelector('#cctv-panel img');
        return {
          ui: Boolean(ui),
          count: ui?.count ?? 0,
          cards: ui?.ambientCards?.count ?? 0,
          fetches: ui?.ambientCards?.frameFetches ?? 0,
          activeId: ui?.activeCameraId ?? null,
          hasActive: Boolean(ui?.activeCamera),
          frameAt: ui?.activeCamera?.frameAt ?? null,
          src: frame?.getAttribute('src') ?? null,
          srcComplete: Boolean(
            frame?.getAttribute('src') &&
            frame.complete === true &&
            frame.naturalWidth > 0,
          ),
          images,
          gap: window.__qaGap?.max ?? null,
          error: ui?.error ? String(ui.error) : null,
        };
      },
      null,
    );
    if (!read.ok) return read;
    const { images, ...value } = read.value;
    return { ...read, value: { ...value, ...panelImages(images) } };
  };
  // 1. The frame loop runs and there is an active camera.
  let ready = null;
  for (let i = 0; i < 30; i += 1) {
    const read = await readUi();
    if (!read.ok) {
      fail(`page unresponsive with Cameras on: ${read.reason}`);
      break;
    }
    ready = read.value;
    if (
      ready.count > 0 &&
      ready.cards > 0 &&
      ready.fetches > 0 &&
      ready.hasActive
    )
      break;
    await sleep(1000);
  }
  if (
    ready &&
    !(
      ready.count > 0 &&
      ready.cards > 0 &&
      ready.fetches > 0 &&
      ready.hasActive
    )
  ) {
    const missing = [];
    if (!ready.ui) missing.push('the camera layer exposed no UI state');
    if (!(ready.count > 0)) missing.push('0 cameras registered');
    if (!(ready.cards > 0)) missing.push('0 ambient cards');
    if (!(ready.fetches > 0)) missing.push('0 frame fetches');
    if (!ready.hasActive) missing.push('no active camera');
    fail(
      `within 30 s: ${missing.join(', ')}${ready.error ? ` (error: ${ready.error})` : ''}`,
    );
  }
  record.activeId = ready?.activeId ?? null;
  if (ready?.hasActive && !record.failures.length) {
    // 2-4. Three readings 15 s apart, no input in between.
    await resetGap();
    for (let i = 0; i < 3; i += 1) {
      if (i > 0) await sleep(15_000);
      const read = await readUi();
      if (!read.ok) {
        fail(`page unresponsive with Cameras on: ${read.reason}`);
        break;
      }
      record.readings.push(read.value);
    }
    const [first, , lastReading] = record.readings;
    if (first && lastReading) {
      const refreshMs = Number(
        sourcesById.get(String(record.activeId))?.frameRefreshMs,
      );
      if (refreshMs > 20_000)
        record.refresh = `could not verify (the active camera refreshes every ${Math.round(refreshMs / 1000)} s)`;
      else if (
        first.src === lastReading.src &&
        first.frameAt === lastReading.frameAt
      )
        fail(
          `the active camera's picture did not refresh in 30 s (src and frameAt unchanged)`,
        );
      else record.refresh = 'refreshed by itself';
      if (lastReading.fetches < first.fetches)
        fail(
          `the frame fetch count went down (${first.fetches} to ${lastReading.fetches})`,
        );
      record.maxGapMs = Math.round(Number(lastReading.gap) || 0);
      if (record.maxGapMs > 3000)
        fail(`the page stalled for ${record.maxGapMs} ms with Cameras on`);
      else if (record.maxGapMs > 1000)
        record.notes.push(`longest pause ${record.maxGapMs} ms`);
    }
    const broken = record.readings.flatMap((reading) => reading.broken);
    if (broken.length) fail(`a broken image in the camera panel: ${broken[0]}`);
    // The panel's picture asks for a last-good frame (the client's lastGood=1).
    const notLastGood = record.readings
      .map((reading) =>
        frameSrcProblem(reading.src, { required: requireFrameState }),
      )
      .find(Boolean);
    if (notLastGood) fail(notLastGood);
  }
  const statusAfter = await readStatus();
  const lastGood = lastGoodCheck(statusBefore, statusAfter, {
    requirePackStatus,
  });
  record.lastGood = lastGood.lastGood;
  if (lastGood.failure) fail(lastGood.failure);
  if (lastGood.note) record.notes.push(lastGood.note);
  // 5. Key notes in the camera panel.
  const notes = await evalBounded(
    page,
    () => {
      const list = document.querySelector('#cctv-pack-notes');
      const panel = document.querySelector('#cctv-panel');
      return {
        from: list ? '#cctv-pack-notes' : panel ? '#cctv-panel' : null,
        text: (list ?? panel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      };
    },
    null,
  );
  record.packNotes = notes.ok ? notes.value : null;
  // The status route's rows, else the rows /api/cctv/sources carried.
  const rows = Array.isArray(statusAfter?.packs)
    ? statusAfter.packs
    : Array.isArray(statusBefore?.packs)
      ? statusBefore.packs
      : asList(packRows);
  for (const row of rows.filter(
    (candidate) => candidate.state === 'key-missing',
  ))
    if (
      !record.packNotes ||
      !record.packNotes.text.includes(String(row.keyEnv))
    )
      fail(`no key note in the camera panel for ${row.pack} (${row.keyEnv})`);
  // 6. A held, then failed picture, without depending on the client's markup.
  if (mode !== 'launch')
    record.slowStep = {
      status: 'not run',
      note: "not run in the app: the page code is the web version's",
    };
  else if (!record.activeId)
    record.slowStep = { status: 'not run', note: 'no active camera' };
  else
    record.slowStep = await heldPictureStep(session, record.activeId, {
      readUi,
      resetGap,
      fail,
      refreshMs: Number(
        sourcesById.get(String(record.activeId))?.frameRefreshMs,
      ),
    });
  if (record.slowStep?.dropWindow)
    record.dropWindow = record.slowStep.dropWindow;
  await stopGapMeter(page);
  record.status = record.failures.length ? 'FAILED' : 'PASS';
  return record;
}

async function heldPictureStep(
  session,
  activeId,
  { readUi, resetGap, fail, refreshMs = NaN },
) {
  const { page } = session;
  const target = `/api/cctv/frame/${activeId}`;
  const step = {
    status: 'PASS',
    held: false,
    failedAfter: 0,
    readings: 0,
    maxGapMs: null,
    recoveredMs: null,
    holdSrc: null,
    releaseSrc: null,
  };
  let heldRequest = null;
  let timer = null;
  const handler = (request) => {
    let path = '';
    try {
      path = decodeURIComponent(new URL(request.url()).pathname);
    } catch {
      path = '';
    }
    if (path === target) {
      if (!heldRequest) {
        heldRequest = request;
        step.held = true;
        timer = setTimeout(
          () => request.abort('failed').catch(() => {}),
          30_000,
        );
      } else {
        step.failedAfter += 1;
        request.abort('failed').catch(() => {});
      }
      return;
    }
    request.continue().catch(() => {});
  };
  const from = Date.now() - session.startedAt;
  const failures = [];
  const local = (text) => {
    failures.push(text);
    fail(text);
  };
  // The first reading after the request was held: nothing may change after it.
  let baseline = null;
  let releaseReading = null;
  try {
    await page.setRequestInterception(true);
    page.on('request', handler);
    await resetGap();
    for (let i = 0; i < 9; i += 1) {
      await sleep(5000);
      const read = await readUi();
      step.readings += 1;
      if (!read.ok) {
        local(`page unresponsive while a picture was held: ${read.reason}`);
        break;
      }
      if (read.value.broken.length) {
        local(
          `a broken image while a picture was held or failed: ${read.value.broken[0]}`,
        );
        break;
      }
      step.maxGapMs = Math.round(Number(read.value.gap) || 0);
      if (!step.held) continue;
      if (!baseline) {
        baseline = { src: read.value.src, activeId: read.value.activeId };
        step.holdSrc = baseline.src;
        continue;
      }
      const problem = holdReadingProblem(baseline, read.value);
      if (problem?.kind === 'fail') {
        local(problem.text);
        break;
      }
      if (problem?.kind === 'unverified') {
        step.unverified = problem.text;
        break;
      }
    }
    if (step.maxGapMs > 3000)
      local(
        `the page stalled for ${step.maxGapMs} ms while a picture was held`,
      );
  } catch (error) {
    local(`the held-picture step could not run: ${error?.message || error}`);
  } finally {
    page.off('request', handler);
    clearTimeout(timer);
    if (heldRequest) await heldRequest.abort('failed').catch(() => {});
    await page.setRequestInterception(false).catch(() => {});
    // The picture on screen when interception was switched off.
    const atRelease = await readUi().catch(() => null);
    if (atRelease?.ok) {
      releaseReading = { src: atRelease.value.src };
      step.releaseSrc = atRelease.value.src;
    }
  }
  const to = Date.now() - session.startedAt;
  // Within 60 s the panel draws a newly settled, complete picture again.
  if (step.held && !step.unverified && !failures.length) {
    if (!releaseReading)
      local('the page did not answer when the held picture was released');
    else if (Number(refreshMs) > 50_000)
      step.unverified = `could not verify the recovery (the active camera refreshes every ${Math.round(Number(refreshMs) / 1000)} s)`;
    else {
      const recoverStart = Date.now();
      let recovered = false;
      while (Date.now() - recoverStart < 60_000) {
        const read = await readUi();
        if (read.ok && recoveredAfterHold(releaseReading, read.value)) {
          recovered = true;
          break;
        }
        await sleep(2000);
      }
      if (recovered) step.recoveredMs = Date.now() - recoverStart;
      else
        local('no new picture within 60 s after the held picture was released');
    }
  }
  if (!step.held)
    step.note =
      'the active camera asked for no picture while it was held (nothing to hold)';
  else if (step.unverified) step.note = step.unverified;
  step.status = heldStepStatus({
    held: step.held,
    failures,
    unverified: step.unverified,
  });
  // Only the console lines of the requests this step failed are dropped.
  step.dropWindow = { from, to, path: target };
  return step;
}

// ── Q6: the report, the counts, the server logs and the comparison ────────

/** Statuses that pass, and statuses skipped for a named reason (Q6 counting). */
export const PASS_STATUSES = Object.freeze([
  ...LAYER_PASS,
  'PASS',
  'LIVE',
  'STREAM',
  'LISTED',
]);
export const SKIP_STATUSES = Object.freeze([
  ...LAYER_SKIP,
  'OFF',
  'BY-DESIGN',
  'NOT SAMPLED',
  'TOLERATED',
  'SKIPPED',
]);
const PASSES = new Set(PASS_STATUSES);
const SKIPS = new Set(SKIP_STATUSES);

/** The eight keys the user said will come, in the user's order. */
export const USER_KEYS = Object.freeze(
  [
    {
      name: 'Ottawa certificate',
      envVars: ['OTTAWA_CAMERA_CERTIFICATE'],
      pack: 'ottawa',
      unset: ['KEY NOT SET'],
      from: 'the ottawa pack status row (keySet)',
      noteFrom: 'the camera panel note and the pack line',
    },
    {
      name: 'Cesium ion',
      envVars: ['CESIUM_ION_TOKEN'],
      registry: 'cesium-ion',
      feature: 'map-sources',
      unset: ['PASS'],
      from: 'registry cesium-ion',
      noteFrom: 'features step map-sources',
    },
    {
      name: 'AISStream',
      envVars: ['AISSTREAM_API_KEY'],
      registry: 'aisstream',
      layer: 'ais-live-vessels',
      unset: ['KEY NOT SET'],
      from: 'registry aisstream',
      noteFrom: 'layer ais-live-vessels',
    },
    {
      name: 'NASA FIRMS',
      envVars: ['FIRMS_MAP_KEY'],
      registry: 'firms',
      layer: 'local-firms',
      unset: ['KEY NOT SET'],
      from: 'registry firms',
      noteFrom: 'layer local-firms',
    },
    {
      name: 'TomTom',
      envVars: ['TOMTOM_API_KEY'],
      registry: 'tomtom',
      layer: 'traffic',
      unset: ['LOADED-FALLBACK'],
      from: 'registry tomtom',
      noteFrom: 'layer traffic (the row says "add TomTom key for live")',
    },
    {
      name: 'Mapillary',
      envVars: ['MAPILLARY_CLIENT_TOKEN'],
      registry: 'mapillary',
      feature: 'street-level',
      layer: 'street-level',
      unset: ['PASS', ...LAYER_PASS],
      from: 'registry mapillary',
      noteFrom: 'the Mapillary chip title read during the street-level turn',
    },
    {
      name: 'OpenSky',
      envVars: ['OPENSKY_CLIENT_ID', 'OPENSKY_CLIENT_SECRET'],
      registry: 'opensky',
      layer: 'flights',
      unset: [...LAYER_PASS],
      optional: true,
      from: 'registry opensky',
      noteFrom:
        'layer flights (it loads without the key; the key only raises the quota)',
    },
    {
      name: 'World News API',
      envVars: ['WORLDNEWSAPI_KEY'],
      registry: 'worldnewsapi',
      feature: 'news-local',
      unset: ['PASS'],
      from: 'registry worldnewsapi',
      noteFrom: 'features step news-local',
    },
  ].map((entry) =>
    Object.freeze({
      ...entry,
      envVars: Object.freeze(entry.envVars),
      unset: Object.freeze(entry.unset),
    }),
  ),
);

const asList = (value) => (Array.isArray(value) ? value : []);
const layerItem = (record) => record?.item ?? `layer:${record?.id}`;
const layerRecords = (report) =>
  asList(report?.layers).filter(
    (record) => record && record.id !== null && record.item !== 'layers',
  );

/** The server log lines of one stream, whatever shape the report holds. */
function logLines(section) {
  if (Array.isArray(section)) return section;
  return asList(section?.lines);
}

/** One row per key the user named: where its state and its note are read. */
export function userKeyRows(report) {
  const packs = asList(report?.cameras?.packs);
  const features = asList(report?.features);
  const layers = layerRecords(report);
  return USER_KEYS.map((key) => {
    let set = null;
    let item = null;
    if (key.pack) {
      item = packs.find((row) => row.pack === key.pack) ?? null;
      set = typeof item?.keySet === 'boolean' ? item.keySet : null;
    } else {
      const value = report?.keys?.[key.registry];
      set = typeof value === 'boolean' ? value : null;
      item =
        (key.feature
          ? features.find((step) => step.step === key.feature)
          : null) ??
        (key.layer ? layers.find((record) => record.id === key.layer) : null) ??
        null;
    }
    const status = item?.status ?? null;
    const note = textOf(item?.note);
    let shows = status ? `${status}${note ? ` · ${note}` : ''}` : 'not run';
    if (key.optional && set !== true)
      shows = `works without the key (the key only raises the quota): ${shows}`;
    let clean = null;
    if (status) {
      if (set === true) clean = PASSES.has(status);
      else {
        clean = key.unset.includes(status);
        if (clean && key.pack) {
          const missingNote = asList(report?.cameras?.page?.failures).some(
            (text) => String(text).includes(`for ${key.pack} `),
          );
          if (missingNote) clean = false;
        }
      }
    }
    return {
      name: key.name,
      envVars: [...key.envVars],
      set,
      shows,
      clean,
      from: key.from,
      noteFrom: key.noteFrom,
    };
  });
}

/**
 * Count passed, failed and skipped items and list every failure with where
 * it is (Q6 counting). exitCode 1 when anything failed.
 */
/**
 * The phases at the end of a run: one still 'started' was cut short, and one
 * the run asked for but never reached was not run. Both then show under
 * "Could not verify", so a crash cannot pass for a finished phase.
 */
export function settlePhases(phases = {}, requested = [], reason = null) {
  const why = reason ? ` (${reason})` : '';
  const out = { ...phases };
  for (const [phase, state] of Object.entries(out))
    if (state === 'started')
      out[phase] = `cut short: the run stopped during this phase${why}`;
  for (const phase of requested)
    if (out[phase] === undefined)
      out[phase] = `not run: the run stopped before this phase${why}`;
  return out;
}

export function summarize(report) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const failures = [];
  const judge = (where, status, what, evidence) => {
    if (PASSES.has(status)) passed += 1;
    else if (SKIPS.has(status)) skipped += 1;
    else {
      failed += 1;
      failures.push({
        where,
        what: what || status || 'failed',
        ...(evidence ? { evidence } : {}),
      });
    }
  };
  const fail = (where, what, evidence) =>
    judge(where, 'FAILED', what, evidence);
  // Keys the caller says must be set (or unset): a key the server reports
  // otherwise, or not at all, fails, so a lost key cannot pass as "not set".
  for (const [ids, want] of [
    [report?.expectKeys, true],
    [report?.expectUnset, false],
  ])
    for (const id of asList(ids)) {
      const value = report?.keys?.[id];
      if (value === want) passed += 1;
      else
        fail(
          `key:${id}`,
          `expected ${want ? 'set' : 'unset'}, the server reports ${typeof value === 'boolean' ? (value ? 'set' : 'unset') : 'nothing'}`,
        );
    }
  const boot = report?.boot;
  if (boot?.status === 'PASS') passed += 1;
  else if (boot && boot.status && boot.status !== 'not run')
    fail(
      'boot',
      boot.error ||
        `${boot.errors ?? 0} errors, ${boot.warnings ?? 0} warnings${boot.painted === false ? ', no frame drawn' : ''}`,
    );
  for (const record of asList(report?.layers)) {
    if (record?.item === 'layers') {
      fail('layers', record.note);
      continue;
    }
    judge(
      layerItem(record),
      record?.status,
      `${record?.status}: ${textOf(record?.note)}`,
      record?.evidence,
    );
  }
  const cameras = report?.cameras;
  if (cameras) {
    if (cameras.error) fail('cameras', cameras.error);
    if (cameras.packStatusMissing)
      fail('cameras', 'the server sent no pack status');
    for (const problem of asList(cameras.statusMissing))
      fail('cameras', problem);
    const grouped = new Set();
    for (const group of asList(cameras.groups)) {
      grouped.add(group.pack);
      judge(
        `pack:${group.pack}`,
        group.status,
        `${group.pack}/${group.sourceKind} ${group.status}: ${textOf(group.note)}`,
        group.evidence,
      );
    }
    for (const row of asList(cameras.packs))
      if (!grouped.has(row.pack))
        judge(
          `pack:${row.pack}`,
          row.status,
          `${row.pack} ${row.status}: ${textOf(row.note)}`,
          row.evidence,
        );
    for (const name of asList(cameras.requiredPacksMissing))
      fail(`pack:${name}`, `pack ${name} has no cameras`);
    if (cameras.page?.status === 'FAILED')
      fail(
        'cameras:page',
        asList(cameras.page.failures).join('; ') ||
          'the in-page camera check failed',
      );
    const over = new Map();
    for (const budget of [
      ...asList(cameras.budgets?.before),
      ...asList(cameras.budgets?.after),
    ])
      if (Number(budget?.used) > Number(budget?.limit))
        over.set(budget.name, `${budget.used}/${budget.limit}`);
    for (const [name, use] of over)
      fail(`budget:${name}`, `request budget exceeded: ${name} ${use}`);
  }
  for (const step of asList(report?.features)) {
    const status = step?.status === 'FAIL' ? 'FAILED' : step?.status;
    judge(
      `feature:${step?.step}`,
      status,
      `${step?.step}: ${textOf(step?.note)}`,
    );
  }
  const log = report?.serverLog ?? {};
  for (const name of ['stderr', 'mixed'])
    for (const line of logLines(log[name]))
      if (line.verdict === 'fail')
        fail(
          'log',
          `${name}: ${textOf(line.line)}${line.count > 1 ? ` (×${line.count})` : ''}`,
        );
  for (const line of asList(log.desktop?.failures))
    fail('log', `desktop: ${textOf(line.line)}`);
  // A run the harness could not finish verified nothing past the crash.
  if (report?.crashed)
    fail('run', `the harness crashed: ${textOf(report.crashed)}`);
  return {
    passed,
    failed,
    skipped,
    failures,
    exitCode: failed > 0 ? EXIT.FAILED : EXIT.OK,
  };
}

/** How often each allowlist rule matched in this run. */
function ruleCounts(report) {
  const counts = {};
  const add = (rule, n = 1) => {
    if (rule) counts[rule] = (counts[rule] ?? 0) + n;
  };
  const events = (list) => {
    for (const event of asList(list))
      if (event?.verdict === 'allowed') add(event.rule);
  };
  events(report?.boot?.events);
  for (const record of asList(report?.layers)) {
    if (record?.allowedRules && typeof record.allowedRules === 'object')
      for (const [rule, n] of Object.entries(record.allowedRules))
        add(rule, Number(n) || 0);
    else events(record?.allowed);
    add(
      'terrain',
      Number(record?.terrainCount ?? asList(record?.terrain).length) || 0,
    );
  }
  for (const step of asList(report?.features)) events(step?.events);
  const log = report?.serverLog ?? {};
  for (const name of ['stderr', 'mixed'])
    for (const line of logLines(log[name]))
      if (line.verdict === 'allowed') add(line.rule, Number(line.count) || 1);
  return counts;
}

/** The residuals left on purpose (D14), each with the rule that counts it. */
const RESIDUALS = Object.freeze([
  {
    id: 'R1',
    rule: 'voice-token-keyless',
    why: 'one 503 "Failed to load resource" line per mic press or chat send without an OpenAI or Gemini key (D5); only on that action',
  },
  {
    id: 'R4',
    rule: 'rail-optional-pack',
    why: 'one 404 line when the page asks for a rail pack that does not exist (F4.5); C2 ends it for path packs',
  },
  {
    id: 'R6',
    rule: 'terrain',
    why: 'a terrain point the community service has no height for costs one 502 line per camera enable until the service has one (F4.2)',
  },
  {
    id: 'R7',
    rule: 'cctv-catalog-cap',
    why: 'the "[CCTV] source catalog exceeds cap" line, allowed by name only while it is still a warning',
  },
]);

const fmt = (value) =>
  value === null || value === undefined || value === '' ? '-' : String(value);
const cut = (value, n = 160) => {
  const text = textOf(value);
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};
const mdCell = (value) =>
  fmt(value)
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');

/** The stdout table; its last line is the one RESULT line L9 reads. */
export function renderTable(report) {
  const r = scrubReport(report ?? {});
  const summary = summarize(r);
  const lines = [];
  lines.push(
    `qa-all-layers  ${fmt(r.target?.origin)}  mode ${fmt(r.target?.mode)}  label ${fmt(r.label)}  renderer ${fmt(r.gl)}`,
  );
  const boot = r.boot;
  if (boot)
    lines.push(
      boot.status === 'not run'
        ? 'BOOT  not run'
        : `BOOT  ${fmt(boot.status)}  ${fmt(boot.seconds)} s, ${boot.errors ?? 0} errors, ${boot.warnings ?? 0} warnings${boot.error ? `, ${cut(boot.error)}` : ''}`,
    );
  if (asList(r.layers).length) {
    lines.push('LAYERS');
    for (const record of asList(r.layers))
      lines.push(
        `  ${fmt(record.id ?? record.item)} @${fmt(record.view)}  ${fmt(record.status)}  ${record.count ?? 0}  ${fmt(record.seconds)} s  ${cut(record.note)}${record.evidence ? `  [evidence: ${cut(record.evidence, 120)}]` : ''}${record.toleration ? `  [${record.toleration}]` : ''}`,
      );
  }
  const cameras = r.cameras;
  if (cameras) {
    lines.push(
      `CAMERAS  ${fmt(cameras.catalog?.served ?? cameras.catalog?.count)} cameras served${cameras.error ? `  ${cut(cameras.error)}` : ''}`,
    );
    const grouped = new Set();
    for (const group of asList(cameras.groups)) {
      grouped.add(group.pack);
      lines.push(
        `  ${group.pack}/${fmt(group.sourceKind)}  ${fmt(group.status)}  via ${fmt(group.via)}  feed ${fmt(group.feed)}  cameras ${fmt(group.cameras)}  baseline ${group.baseline ? `${group.baseline.kept}/${group.baseline.before}` : '-'}  sample ${fmt(group.sampleId)}  ${fmt(group.source)}  ${fmt(group.frameState)}  ${fmt(group.contentType)}  ${group.bytes ?? '-'} B  ${group.ms ?? '-'} ms  ${cut(group.note)}${group.evidence ? `  [evidence: ${cut(group.evidence, 120)}]` : ''}`,
      );
    }
    for (const row of asList(cameras.packs))
      if (!grouped.has(row.pack))
        lines.push(
          `  ${row.pack}  ${fmt(row.status)}  via ${fmt(row.via)}  cameras ${fmt(row.count)}  baseline ${row.baseline ? `${row.baseline.kept}/${row.baseline.before}` : '-'}  ${cut(row.note)}${row.evidence ? `  [evidence: ${cut(row.evidence, 120)}]` : ''}`,
        );
    for (const name of asList(cameras.requiredPacksMissing))
      lines.push(`  ${name}  MISSING  required pack has no cameras`);
    if (cameras.baseline?.note)
      lines.push(`  baseline: ${cameras.baseline.note}`);
    const page = cameras.page;
    if (page)
      lines.push(
        `  in-page check  ${fmt(page.status)}  active ${fmt(page.activeId)}  refresh ${fmt(page.refresh)}  longest pause ${fmt(page.maxGapMs)} ms  held picture ${fmt(page.slowStep?.status)}${asList(page.failures).length ? `  ${cut(asList(page.failures).join('; '), 300)}` : ''}`,
      );
    for (const [label, list] of [
      ['before', cameras.budgets?.before],
      ['after', cameras.budgets?.after],
    ])
      if (asList(list).length)
        lines.push(
          `  budgets ${label}: ${asList(list)
            .map(
              (budget) =>
                `${budget.name} ${budget.used}/${budget.limit} per ${Math.round(Number(budget.windowMs) / 1000)} s`,
            )
            .join(', ')}`,
        );
    if (cameras.requests)
      lines.push(`  requests by this run: ${cameras.requests.total ?? 0}`);
  }
  if (asList(r.features).length) {
    lines.push('FEATURES');
    for (const step of asList(r.features))
      lines.push(`  ${fmt(step.step)}  ${fmt(step.status)}  ${cut(step.note)}`);
  }
  const log = r.serverLog;
  if (log) {
    for (const name of ['stderr', 'mixed']) {
      const list = logLines(log[name]);
      if (!log[name]) continue;
      const failing = list.filter(
        (line) => line.verdict === 'fail' || !line.verdict,
      );
      lines.push(
        `SERVER LOG ${name}${log[name]?.mode ? ` (${log[name].mode})` : ''}: ${list.length} distinct lines, ${failing.length} failing or unjudged${Array.isArray(log[name].hints) ? `, ${log[name].hints.length} hints` : ''}`,
      );
      for (const line of failing)
        lines.push(
          `  ${line.verdict ?? 'line'}  ${cut(line.line, 200)}${line.count > 1 ? `  ×${line.count}` : ''}`,
        );
    }
    if (log.stdout)
      lines.push(
        `SERVER LOG stdout: ${asList(log.stdout.keyNotes).length} key notes, ${asList(log.stdout.hints).length} hints`,
      );
    if (log.desktop) {
      lines.push(
        `DESKTOP LOG: ${asList(log.desktop.failures).length} failing lines${log.desktop.earlier ? `, ${log.desktop.earlier} earlier lines read by an earlier run` : ''}`,
      );
      for (const line of asList(log.desktop.earlierLines))
        lines.push(
          `  earlier  ${cut(line.line, 200)}${line.count > 1 ? `  ×${line.count}` : ''}`,
        );
    }
  }
  for (const entry of asList(r.couldNotVerify))
    lines.push(`could not verify  ${fmt(entry.item)}  ${cut(entry.why)}`);
  for (const [phase, state] of Object.entries(r.phases ?? {}))
    if (state && state !== 'ran')
      lines.push(`phase ${phase}  ${cut(state, 300)}`);
  if (r.invalid) lines.push(`NOT A VALID RUN: ${cut(r.invalid, 300)}`);
  if (r.interrupted) lines.push(`INTERRUPTED: ${r.interrupted}`);
  if (summary.failures.length) {
    lines.push('FAILURES');
    for (const failure of summary.failures)
      lines.push(
        `  ${failure.where}  ${cut(failure.what, 240)}${failure.evidence ? `  [${cut(failure.evidence, 160)}]` : ''}`,
      );
  }
  if (r.crashed) lines.push(`HARNESS CRASHED: ${cut(r.crashed, 300)}`);
  lines.push(
    `RESULT: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped`,
  );
  return `${lines.join('\n')}\n`;
}

/** The morning report, nine sections in a fixed order (Q6). */
export function renderMarkdown(report) {
  const r = scrubReport(report ?? {});
  const summary = summarize(r);
  const out = [];
  const layers = layerRecords(r);
  const cameras = r.cameras ?? {};
  const groups = asList(cameras.groups);
  const packs = asList(cameras.packs);
  out.push(
    `# All layers: ${fmt(r.label)} (${fmt(r.target?.mode)} ${fmt(r.target?.origin)})`,
  );
  out.push('');
  out.push(
    `${fmt(r.startedAt)} to ${fmt(r.finishedAt)}, renderer ${fmt(r.gl)}, code ${fmt(r.code?.head)}${r.code?.dirty ? ' (uncommitted changes)' : ''}.`,
  );
  out.push('');
  out.push(
    `**RESULT: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped.**${r.invalid ? ` Not a valid run: ${r.invalid}` : ''}${r.interrupted ? ` Interrupted (${r.interrupted}).` : ''}${r.crashed ? ` Harness crashed: ${cut(r.crashed, 300)}` : ''}`,
  );
  out.push('');
  out.push('## What works');
  out.push('');
  if (r.boot?.status === 'PASS')
    out.push(
      `- The app boots with a clean console (${fmt(r.boot.seconds)} s).`,
    );
  for (const record of layers.filter(
    (item) => PASSES.has(item.status) && item.status !== 'LOADED-FALLBACK',
  ))
    out.push(
      `- ${record.id} @${fmt(record.view)}: ${record.status}, ${record.count ?? 0} items${record.note ? ` (${cut(record.note, 120)})` : ''}`,
    );
  for (const row of packs.filter((item) => PASSES.has(item.status))) {
    const group =
      groups.find(
        (candidate) =>
          candidate.pack === row.pack && candidate.status === row.status,
      ) ?? groups.find((candidate) => candidate.pack === row.pack);
    out.push(
      `- Camera pack ${row.pack}: ${row.status}, ${fmt(row.count)} cameras, sample ${fmt(group?.sampleId)}${row.via ? `, via ${row.via}` : ''}`,
    );
  }
  if (cameras.page?.status === 'PASS')
    out.push(
      `- Camera pictures refresh on their own, no image is broken, the page does not stall (longest pause ${fmt(cameras.page.maxGapMs)} ms).`,
    );
  for (const step of asList(r.features).filter(
    (item) => item.status === 'PASS',
  ))
    out.push(`- ${step.step}: ${cut(step.note, 160) || 'PASS'}`);
  out.push('');
  out.push('## Works with a stand-in until a key is added');
  out.push('');
  const standIns = layers.filter((item) => item.status === 'LOADED-FALLBACK');
  if (!standIns.length) out.push('- Nothing.');
  for (const record of standIns)
    out.push(
      `- ${record.id}: ${record.count ?? 0} items, ${cut(record.note, 200)}`,
    );
  out.push('');
  out.push('## Waiting on keys');
  out.push('');
  out.push('| Key | Variable | Set | Shows | Clean | Note read from |');
  out.push('|---|---|---|---|---|---|');
  for (const row of userKeyRows(r))
    out.push(
      `| ${mdCell(row.name)} | ${mdCell(row.envVars.join(' + '))} | ${row.set === null ? 'unknown' : row.set ? 'yes' : 'no'} | ${mdCell(cut(row.shows, 200))} | ${row.clean === null ? 'not verified' : row.clean ? 'yes' : 'no'} | ${mdCell(row.noteFrom)} |`,
    );
  const named = new Set(USER_KEYS.map((key) => key.registry).filter(Boolean));
  const others = Object.entries(r.keys ?? {}).filter(
    ([id, set]) => set === false && !named.has(id),
  );
  out.push('');
  out.push(
    others.length
      ? `Other keys not set: ${others.map(([id]) => `${id} (${(ENV_VARS_BY_KEY.get(id) ?? []).join(', ') || 'no variable'})`).join(', ')}.`
      : 'Other keys not set: none.',
  );
  out.push('');
  out.push('## Could not verify');
  out.push('');
  const cannot = [];
  for (const record of layers.filter((item) => item.status === 'TOLERATED'))
    cannot.push(
      `- ${layerItem(record)}: tolerated, ${cut(record.failedAs?.note ?? record.note, 160)}. Evidence: ${cut(record.evidence, 240)}`,
    );
  for (const row of packs.filter((item) => item.status === 'TOLERATED'))
    cannot.push(
      `- pack ${row.pack}: tolerated, ${cut(row.failedAs?.note ?? row.note, 160)}. Evidence: ${cut(row.evidence, 240)}`,
    );
  for (const group of groups.filter((item) => item.status === 'NOT SAMPLED'))
    cannot.push(
      `- pack ${group.pack}/${fmt(group.sourceKind)}: not sampled, ${cut(group.note, 160)}`,
    );
  for (const row of packs.filter(
    (item) =>
      item.status === 'NOT SAMPLED' &&
      !groups.some((group) => group.pack === item.pack),
  ))
    cannot.push(`- pack ${row.pack}: not sampled, ${cut(row.note, 160)}`);
  for (const step of asList(r.features).filter(
    (item) => item.status === 'SKIPPED',
  ))
    cannot.push(`- Feature ${step.step}: skipped, ${cut(step.note, 200)}`);
  for (const entry of asList(r.couldNotVerify))
    cannot.push(`- ${fmt(entry.item)}: ${cut(entry.why, 240)}`);
  for (const tol of asList(r.tolerations).filter(
    (item) => item.accepted === false,
  ))
    cannot.push(
      `- ${tol.item}: ${tol.note ?? 'toleration refused: no evidence'}`,
    );
  if (cameras.baseline?.note) cannot.push(`- ${cameras.baseline.note}`);
  if (cameras.page?.refresh && /could not verify/.test(cameras.page.refresh))
    cannot.push(`- Camera refresh: ${cameras.page.refresh}`);
  if (cameras.page?.slowStep?.status === 'not run')
    cannot.push(
      `- Slow and failed pictures in the page: ${cameras.page.slowStep.note}`,
    );
  for (const note of asList(cameras.page?.notes).filter((text) =>
    /could not verify/.test(text),
  ))
    cannot.push(`- ${note}`);
  for (const [phase, state] of Object.entries(r.phases ?? {}))
    if (state && state !== 'ran') cannot.push(`- The ${phase} phase: ${state}`);
  const keyed = Object.entries(r.keys ?? {})
    .filter(([, set]) => set !== true)
    .map(([id]) => id);
  if (keyed.length)
    cannot.push(
      `- The keyed paths of ${keyed.join(', ')}: those keys are not set, so only their keyless behaviour was measured.`,
    );
  if (r.serverLog?.mixed?.mode === 'checked by keyword')
    cannot.push(
      "- The app's server log holds both output streams without markers: it was checked by keyword, not line by line.",
    );
  out.push(...(cannot.length ? cannot : ['- Nothing.']));
  out.push('');
  out.push('## Failed');
  out.push('');
  if (!summary.failures.length) out.push('- Nothing.');
  for (const failure of summary.failures)
    out.push(
      `- ${failure.where}: ${cut(failure.what, 300)}${failure.evidence ? ` (evidence: ${cut(failure.evidence, 200)})` : ''}`,
    );
  out.push('');
  out.push('## Left on purpose');
  out.push('');
  const counts = ruleCounts(r);
  for (const entry of CONSOLE_ALLOWLIST)
    out.push(
      `- \`${entry.id}\` (browser console; seen ${counts[entry.id] ?? 0} times): ${entry.why}`,
    );
  for (const entry of SERVER_LOG_ALLOWLIST)
    out.push(
      `- \`${entry.id}\` (server log; seen ${counts[entry.id] ?? 0} times): ${entry.why}`,
    );
  out.push(
    `- \`key-note\` (server log; seen ${counts['key-note'] ?? 0} times): the camera server's own "key not set" line for a pack that waits for its key`,
  );
  for (const residual of RESIDUALS)
    out.push(
      `- ${residual.id} (seen ${counts[residual.rule] ?? 0} times): ${residual.why}`,
    );
  out.push('');
  out.push('## Provider limits');
  out.push('');
  const budgets = cameras.budgets ?? {};
  if (asList(budgets.before).length || asList(budgets.after).length) {
    out.push('| Budget | Limit | Window | Used before | Used after |');
    out.push('|---|---|---|---|---|');
    const names = [
      ...new Set(
        [...asList(budgets.before), ...asList(budgets.after)].map(
          (budget) => budget.name,
        ),
      ),
    ];
    for (const name of names) {
      const b = asList(budgets.before).find((budget) => budget.name === name);
      const a = asList(budgets.after).find((budget) => budget.name === name);
      const any = a ?? b;
      out.push(
        `| ${mdCell(name)} | ${fmt(any?.limit)} | ${Math.round(Number(any?.windowMs) / 1000)} s | ${fmt(b?.used)} | ${fmt(a?.used)} |`,
      );
    }
  } else
    out.push('- The server reported no request budgets: could not verify.');
  out.push('');
  const byPack = cameras.requests?.byPack ?? {};
  out.push(
    `Requests this run made to the app's camera routes: ${cameras.requests?.total ?? 0}${
      Object.keys(byPack).length
        ? ` (${Object.entries(byPack)
            .map(([pack, n]) => `${pack} ${n}`)
            .join(', ')})`
        : ''
    }. The harness itself never calls a provider.`,
  );
  if (cameras.frames?.before || cameras.frames?.after)
    out.push(
      `Frame counters before: ${JSON.stringify(cameras.frames.before ?? null)}; after: ${JSON.stringify(cameras.frames.after ?? null)}.`,
    );
  out.push('');
  out.push('## Server log');
  out.push('');
  const log = r.serverLog ?? {};
  let anyLog = false;
  for (const name of ['stderr', 'mixed']) {
    if (!log[name]) continue;
    anyLog = true;
    const list = logLines(log[name]);
    out.push(
      `${name}${log[name]?.mode ? ` (${log[name].mode})` : ''}: ${list.length} distinct lines added during the run.`,
    );
    const byClass = {};
    for (const line of list)
      (byClass[line.verdict ?? 'unjudged'] ??= []).push(line);
    for (const [verdict, entries] of Object.entries(byClass))
      for (const line of entries)
        out.push(
          `- ${verdict}${line.rule ? ` (${line.rule})` : ''}${line.owner ? ` [${line.owner}]` : ''}: ${cut(line.line, 200)}${line.count > 1 ? ` ×${line.count}` : ''}`,
        );
    for (const line of asList(log[name]?.before))
      out.push(
        `- before this run: ${cut(line.line, 200)}${line.count > 1 ? ` ×${line.count}` : ''}`,
      );
    for (const line of asList(log[name]?.hints))
      out.push(
        `- ${name} hint: ${cut(line.line, 200)}${line.count > 1 ? ` ×${line.count}` : ''}`,
      );
  }
  if (log.stdout) {
    anyLog = true;
    for (const line of asList(log.stdout.keyNotes))
      out.push(`- stdout key note: ${cut(line.line, 200)}`);
    for (const line of asList(log.stdout.hints))
      out.push(`- stdout hint: ${cut(line.line, 200)}`);
  }
  if (log.desktop) {
    anyLog = true;
    for (const line of asList(log.desktop.failures))
      out.push(`- desktop log: ${cut(line.line, 200)}`);
    for (const line of asList(log.desktop.earlierLines))
      out.push(
        `- desktop log, read by an earlier run (not judged again): ${cut(line.line, 200)}${line.count > 1 ? ` ×${line.count}` : ''}`,
      );
  }
  if (!anyLog)
    out.push("- No server log was named: the server's output was not checked.");
  if (asList(r.changes).length) {
    out.push('');
    out.push('## Changed since the last run');
    out.push('');
    for (const change of r.changes)
      out.push(
        `- ${change.item}: ${fmt(change.before)} → ${fmt(change.after)}`,
      );
  }
  out.push('');
  return out.join('\n');
}

/**
 * Every item of a report with its status: boot, layers, packs, features,
 * and the run-level checks that summarize also fails on: the in-page camera
 * check (`cameras:page`), each request budget (`budget:<name>`) and the
 * server log (`log`, when a log was read).
 */
function itemStatuses(report) {
  const items = new Map();
  if (report?.boot?.status && report.boot.status !== 'not run')
    items.set('boot', report.boot.status);
  for (const record of layerRecords(report))
    items.set(layerItem(record), record.status);
  for (const row of asList(report?.cameras?.packs))
    items.set(`pack:${row.pack}`, row.status);
  for (const step of asList(report?.features))
    items.set(
      `feature:${step.step}`,
      step.status === 'FAIL' ? 'FAILED' : step.status,
    );
  const cameras = report?.cameras;
  if (cameras?.page?.status)
    items.set(
      'cameras:page',
      cameras.page.status === 'PASS' ? 'PASS' : 'FAILED',
    );
  const failures = summarize(report).failures;
  const failedAt = new Set(failures.map((entry) => entry.where));
  for (const budget of [
    ...asList(cameras?.budgets?.before),
    ...asList(cameras?.budgets?.after),
  ])
    if (budget?.name)
      items.set(
        `budget:${budget.name}`,
        failedAt.has(`budget:${budget.name}`) ? 'FAILED' : 'PASS',
      );
  const log = report?.serverLog ?? {};
  if (failedAt.has('log') || log.stderr || log.mixed || log.desktop)
    items.set('log', failedAt.has('log') ? 'FAILED' : 'PASS');
  return items;
}

const passesOrSkips = (status) => PASSES.has(status) || SKIPS.has(status);

/**
 * The web version against the app, item by item (D20). A regression is an
 * item that passes or is skipped in `a` and fails or is missing in `b`.
 */
export function compareReports(a, b) {
  const left = itemStatuses(a);
  const right = itemStatuses(b);
  const rows = [];
  for (const item of new Set([...left.keys(), ...right.keys()])) {
    const sa = left.get(item) ?? null;
    const sb = right.get(item) ?? null;
    rows.push({ item, a: sa, b: sb, same: sa === sb });
  }
  const regressions = rows
    .filter(
      (row) =>
        row.a !== null &&
        passesOrSkips(row.a) &&
        (row.b === null || !passesOrSkips(row.b)),
    )
    .map(({ item, a: sa, b: sb }) => ({ item, a: sa, b: sb }));
  return {
    rows,
    regressions,
    exitCode: regressions.length ? EXIT.FAILED : EXIT.OK,
  };
}

/** The comparison file: every item with both statuses, the differences first. */
export function renderCompare(a, b, result) {
  const ra = scrubReport(a ?? {});
  const rb = scrubReport(b ?? {});
  const out = [
    `# ${fmt(ra.label)} against ${fmt(rb.label)}`,
    '',
    `${fmt(ra.target?.origin)} (${fmt(ra.target?.mode)}) and ${fmt(rb.target?.origin)} (${fmt(rb.target?.mode)}).`,
    '',
  ];
  out.push(
    result.regressions.length
      ? `**${result.regressions.length} regression(s)**: ${result.regressions.map((row) => row.item).join(', ')}.`
      : '**No regression**: everything that passes or is skipped in the first passes or is skipped in the second.',
  );
  out.push('');
  out.push(`| Item | ${mdCell(ra.label)} | ${mdCell(rb.label)} | Same |`);
  out.push('|---|---|---|---|');
  const sorted = [...result.rows].sort(
    (x, y) => Number(x.same) - Number(y.same),
  );
  for (const row of sorted)
    out.push(
      `| ${mdCell(row.item)} | ${fmt(row.a)} | ${fmt(row.b)} | ${row.same ? 'yes' : 'no'} |`,
    );
  out.push('');
  return out.join('\n');
}

/** What changed since the last report with the same label. */
export function diffReports(previous, next) {
  if (!previous || !next) return [];
  const before = itemStatuses(previous);
  const after = itemStatuses(next);
  const out = [];
  for (const item of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(item) ?? null;
    const now = after.get(item) ?? null;
    if (was !== now) out.push({ item, before: was, after: now });
  }
  return out;
}

/** What was added to a file since it had `startSize` bytes (all of it when it shrank). */
export function readAppended(file, startSize) {
  const buffer = readFileSync(file);
  const start = Number(startSize) || 0;
  if (start > buffer.length || start < 0) return buffer.toString('utf8');
  return buffer.subarray(start).toString('utf8');
}

/** Lines of server output, grouped and judged (Q2 classifyServerLine). */
export function classifyServerLog(text, context = {}) {
  const groups = new Map();
  let markers = false;
  let restart = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const stripped = stripLogLine(raw);
    if (stripped.marker) markers = true;
    if (!stripped.text) continue;
    if (!restart && RESTART_PATTERN.test(stripped.text))
      restart = stripped.text;
    const judged = classifyServerLine(raw, context);
    const key = `${stripped.marker ?? ''}\u0000${stripped.text}`;
    const entry = groups.get(key);
    if (entry) entry.count += 1;
    else
      groups.set(key, {
        line: stripped.text,
        count: 1,
        ...(stripped.marker ? { stream: stripped.marker } : {}),
        ...judged,
      });
  }
  const lines = [...groups.values()];
  return {
    lines,
    failed: lines.filter((line) => line.verdict === 'fail').length,
    markers,
    restart,
    combined: context.combined === true,
  };
}

const STDOUT_KEY_NOTE = /cameras off: \S+ not set/;

/** Server stdout is information: the restart line, key notes and hints. */
export function stdoutNotes(text) {
  let restart = null;
  const keyNotes = new Map();
  const hints = new Map();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const { text: line } = stripLogLine(raw);
    if (!line) continue;
    if (!restart && RESTART_PATTERN.test(line)) restart = line;
    const into = STDOUT_KEY_NOTE.test(line)
      ? keyNotes
      : LOG_HINT_PATTERN.test(line)
        ? hints
        : null;
    if (into) into.set(line, (into.get(line) ?? 0) + 1);
  }
  const list = (map) => [...map].map(([line, count]) => ({ line, count }));
  return { restart, keyNotes: list(keyNotes), hints: list(hints) };
}

const DESKTOP_LINE = /^\s*(\d{4}-\d{2}-\d{2}T\S+)\s+(\S+)\s*(.*)$/;

/**
 * When the harness began to see the page's events: the attach, not the
 * session start (connect mode waits up to four minutes in between).
 */
export function attachTime(session, fallback) {
  return session?.attachedAt ?? session?.startedAt ?? fallback;
}

/** The first line of a desktop log: `app pid=… version=…`, or null. */
function desktopAppLine(text) {
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(ANSI, '').trim();
    const match = DESKTOP_LINE.exec(line);
    if (!match) continue;
    return match[2] === 'app' && /^pid=\d+/.test(match[3]) ? line : null;
  }
  return null;
}

/**
 * Where a run stopped reading the desktop log: its length in bytes and its
 * first line (the app session's `app pid=` line), kept in the report so the
 * next run of the same label skips only what this one already read.
 */
export function desktopLogMark(text) {
  return {
    bytes: Buffer.byteLength(String(text ?? ''), 'utf8'),
    appLine: desktopAppLine(text),
  };
}

const validMark = (mark) =>
  Number.isSafeInteger(mark?.bytes) &&
  mark.bytes >= 0 &&
  typeof mark.appLine === 'string' &&
  mark.appLine.length > 0
    ? { bytes: mark.bytes, appLine: mark.appLine }
    : null;

/**
 * What the previous connect-mode report of this label read of the desktop
 * log. A run that does not stand as proof (invalid, interrupted, crashed)
 * passes on only what the last valid run read: its own verdicts were void.
 */
export function desktopSeen(previous) {
  const desktop = previous?.serverLog?.desktop;
  if (!desktop || previous?.target?.mode !== 'connect') return null;
  return validMark(reportProblem(previous) ? desktop.inherited : desktop.seen);
}

/**
 * The desktop log (D13): `failure <kind>` fails; a page line from before the
 * harness attached is judged by its text; later ones the harness saw itself.
 * `seen` is the previous valid run's mark (desktopSeen): a page line wholly
 * inside those bytes of the same app session's log was judged by that run
 * and is only listed as `earlier`. Without it a second run against the same
 * app window failed the first run's warnings again without their layer (app
 * run 2026-11-21). Anything else, such as a fresh app whose first load failed
 * and was retried before the attach, is judged by its text as before.
 */

export function desktopLogFindings(
  text,
  {
    attachedAt = null,
    seen = null,
    origin = '',
    keys = {},
    softwareGl = false,
  } = {},
) {
  const failures = [];
  const judged = [];
  const earlierLines = new Map();
  let later = 0;
  let earlier = 0;
  const mark = validMark(seen);
  const body = String(text ?? '');
  const seenBytes =
    mark &&
    Buffer.byteLength(body, 'utf8') >= mark.bytes &&
    desktopAppLine(body) === mark.appLine
      ? mark.bytes
      : 0;
  let offset = 0;
  for (const line of body.split('\n')) {
    const end = offset + Buffer.byteLength(line, 'utf8');
    offset = end + 1;
    const raw = line.replace(/\r$/, '');
    const match = DESKTOP_LINE.exec(raw.replace(ANSI, ''));
    if (!match) continue;
    const [, time, word, rest] = match;
    if (word === 'failure') {
      failures.push({
        line: `failure ${rest}`.trim(),
        kind: rest.split(/\s/)[0] || 'unknown',
      });
      continue;
    }
    if (word !== 'page-error' && word !== 'page-warning') continue;
    const at = Date.parse(time);
    if (
      Number.isFinite(at) &&
      Number.isFinite(attachedAt) &&
      at >= attachedAt
    ) {
      later += 1;
      continue;
    }
    if (end <= seenBytes) {
      earlier += 1;
      const entry = `${word} ${rest}`.trim();
      earlierLines.set(entry, (earlierLines.get(entry) ?? 0) + 1);
      continue;
    }
    const event = {
      kind: word === 'page-error' ? 'console.error' : 'console.warn',
      text: rest,
    };
    const verdict = classifyEvent(event, {
      origin,
      layerId: null,
      step: null,
      softwareGl,
      keys,
    });
    const entry = { line: `${word} ${rest}`.trim(), ...verdict };
    if (verdict.verdict === 'fail') failures.push(entry);
    else judged.push(entry);
  }
  return {
    failures,
    judged,
    later,
    earlier,
    earlierLines: [...earlierLines].map(([line, count]) => ({ line, count })),
  };
}

/**
 * Lines of a combined server log judged as information that still carry a
 * hint word (the frame broker's STDOUT_INFO_LINES among them): listed, as
 * stdoutNotes lists the hints of the dev run's stdout, never failed.
 */
export function logHints(lines) {
  return asList(lines)
    .filter(
      (line) => line?.verdict === 'info' && LOG_HINT_PATTERN.test(line.line),
    )
    .map(({ line, count }) => ({ line, count }));
}

const LOG_FLAGS = Object.freeze({
  serverStderr: '--server-stderr',
  serverStdout: '--server-stdout',
  serverLog: '--server-log',
  desktopLog: '--desktop-log',
});

/** Note the size of each named log at the start; one that cannot be read is exit 2. */
function markServerLogs(options) {
  const marks = {};
  for (const [field, flag] of Object.entries(LOG_FLAGS)) {
    const path = options[field];
    if (!path) continue;
    try {
      readFileSync(path, { flag: 'r' }).length;
      marks[field] = statSync(path).size;
    } catch (error) {
      throw new HarnessExit(
        `the file named by ${flag} cannot be read: ${scrub(path)} (${error?.code || error?.message || error})`,
      );
    }
  }
  return marks;
}

/** The server's output added during the run, judged once the items are known. */
function collectServerLogs(options, marks, context) {
  const out = {};
  let restart = null;
  const read = (field) => {
    try {
      const whole = readFileSync(options[field]);
      const start = Number(marks[field]) || 0;
      const rotated = start > whole.length;
      return {
        before: rotated ? '' : whole.subarray(0, start).toString('utf8'),
        added: rotated
          ? whole.toString('utf8')
          : whole.subarray(start).toString('utf8'),
      };
    } catch (error) {
      throw new HarnessExit(
        `the file named by ${LOG_FLAGS[field]} cannot be read at the end of the run: ${scrub(options[field])} (${error?.code || error?.message || error})`,
      );
    }
  };
  if (options.serverStderr) {
    const { before, added } = read('serverStderr');
    const judged = classifyServerLog(added, { ...context, combined: false });
    const earlier = classifyServerLog(before, {
      ...context,
      combined: false,
    }).lines.map(({ line, count }) => ({ line, count }));
    out.stderr = {
      file: options.serverStderr,
      mode: 'line by line',
      lines: judged.lines,
      failed: judged.failed,
      before: earlier,
    };
    restart ??= judged.restart;
  }
  if (options.serverStdout) {
    const { added } = read('serverStdout');
    out.stdout = { file: options.serverStdout, ...stdoutNotes(added) };
    restart ??= out.stdout.restart;
  }
  if (options.serverLog) {
    const { added } = read('serverLog');
    const judged = classifyServerLog(added, { ...context, combined: true });
    out.mixed = {
      file: options.serverLog,
      mode: judged.markers
        ? 'line by line (stream markers)'
        : 'checked by keyword',
      lines: judged.lines.filter((line) => line.verdict !== 'info'),
      failed: judged.failed,
      hints: logHints(judged.lines),
    };
    restart ??= judged.restart;
  }
  if (options.desktopLog) {
    let text = '';
    try {
      text = readFileSync(options.desktopLog, 'utf8');
    } catch (error) {
      throw new HarnessExit(
        `the file named by --desktop-log cannot be read at the end of the run: ${scrub(options.desktopLog)} (${error?.code || error?.message || error})`,
      );
    }
    out.desktop = {
      file: options.desktopLog,
      ...desktopLogFindings(text, context),
      // Where this run stopped reading, and what it skipped (desktopSeen).
      seen: desktopLogMark(text),
      inherited: context.seen ?? null,
    };
  }
  return { serverLog: out, restart };
}

// ── Q8: feature notes that are not layers ─────────────────────────────────

/** The features phase, in the order it runs (Q8). */
export const FEATURE_STEPS = Object.freeze([
  'map-sources',
  'voice',
  'chat',
  'news-local',
  'street-level',
  'camera-key-notes',
]);

const BING_AERIAL = 'bing-aerial';
const BING_TITLE = 'Needs CESIUM_ION_TOKEN — add it in Provider Settings';
const OPENAI_KEY_NOTE = 'Needs OPENAI_API_KEY — add it in Provider Settings';
const VOICE_KEY_NOTES = Object.freeze({
  openai: OPENAI_KEY_NOTE,
  gemini: 'Add a Gemini API key in Provider Settings',
});
const VOICE_TOKEN_PATHS = Object.freeze({
  openai: '/api/realtime/token',
  gemini: '/api/gemini/token',
});
/** The chat send goes to the selected provider's own route (src/voice/textProtocol.js). */
const CHAT_PATHS = Object.freeze({
  openai: '/api/openai/chat',
  gemini: '/api/gemini/chat',
});
const KEY_ENV = Object.freeze({
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
});
const chatKeyNote = (provider) =>
  `Needs ${KEY_ENV[provider]} — add it in Provider Settings`;
const aiProvider = (value) => (value === 'gemini' ? 'gemini' : 'openai');

/** Where the page keeps the OpenAI voice sign-in mode (src/voice/cloudVoiceAuth.js). */
const CLOUD_VOICE_AUTH_KEY = 'godsEyeView.voice.cloudAuth';

/**
 * Which of the voice and chat steps press anything: only for the provider
 * the page has selected (#gev-voice-provider), and only when the server says
 * that provider's key is not set. A set key would start a paid session; an
 * unknown key state verifies nothing (the judge reports both as SKIPPED).
 * Two keyless presses are not harmless either, and get `voiceSkip` (the
 * SKIPPED note) instead: OpenAI voice with ChatGPT sign-in selected (the
 * token route takes its OAuth branch, which needs no OPENAI_API_KEY, and a
 * real session starts), and Gemini in the packaged app (`connect`), which
 * opens the microphone before it asks for its token, so the press can raise
 * the real macOS prompt; the launched browser has fake media. Typed chat
 * always uses the API key (src/voice/chatControl.js), so it is unaffected.
 * @param {?string} selected the select's value, or null when it was not read
 * @param {object} keys the server's key states
 * @param {{cloudAuth?:?string, cloudAuthRead?:boolean, mode?:?string}} page
 *   the stored sign-in mode (null when unset), whether it could be read, and
 *   the session mode ('launch' or 'connect')
 */
export function aiStepPlan(
  selected,
  keys,
  { cloudAuth = null, cloudAuthRead = true, mode = null } = {},
) {
  const provider = aiProvider(selected);
  const keyless = keys?.[provider] === false;
  const plan = { provider, voice: keyless, chat: keyless };
  if (!keyless) return plan;
  let voiceSkip = null;
  if (provider === 'openai' && !cloudAuthRead)
    voiceSkip =
      'could not verify: the voice sign-in setting could not be read, so a real session might start';
  else if (
    provider === 'openai' &&
    String(cloudAuth ?? '')
      .trim()
      .toLowerCase() === 'oauth'
  )
    voiceSkip = 'ChatGPT sign-in is selected: a real session would start';
  else if (provider === 'gemini' && mode === 'connect')
    voiceSkip =
      'could not verify: Gemini opens the microphone before it asks for its token';
  if (voiceSkip) Object.assign(plan, { voice: false, voiceSkip });
  return plan;
}

/**
 * After the voice press: a session that did not end in its key note (it is
 * connecting or live) is stopped with a second press; idle and error are
 * left alone (a press on idle would start one).
 */
export function voiceStopNeeded(status) {
  return typeof status === 'string' && !['', 'idle', 'error'].includes(status);
}

/** FAIL note when one press asked its route more than once (R1 allows one). */
function asksOnce(events, route) {
  const asks = events.allowed.filter(
    (event) => event.rule === 'voice-token-keyless',
  ).length;
  return asks > 1
    ? `the press asked the ${route} route ${asks} times; R1 allows one`
    : '';
}
const NEWS_KEY_TEXTS = Object.freeze([
  'World News API key required',
  'WORLDNEWSAPI_KEY',
]);
/** Where News Local is read: France, from 900 km up (Q8 step 4). */
export const NEWS_LOCAL_VIEW = Object.freeze({
  lat: 46.6,
  lon: 2.4,
  alt: 900000,
  heading: 0,
  pitch: -90,
});

/**
 * The events of one features step, already classified (classifyEvent with
 * the step in the context). An `allowed` event on a route that is not this
 * step's own fails: the shared voice rule covers three routes, and each step
 * may cause only its own (the voice press asks the token route, the chat send
 * the chat route). A terrain refusal fails unless terrain-backfill was
 * accepted, as in the layer phase.
 * @param {Array<object>} events classified events
 * @param {{origin:string, allowedPaths?:?string[], terrainAccepted?:boolean}} options
 */
export function judgeStepEvents(
  events = [],
  { origin, allowedPaths = null, terrainAccepted = false } = {},
) {
  const failing = [];
  const allowed = [];
  const thirdParty = {};
  const statuses = [];
  for (const event of asList(events)) {
    const url = parseUrl(event.url);
    // Without an origin every error answer counts as the app's own (fail closed).
    if (
      event.kind === 'response' &&
      Number(event.status) >= 400 &&
      (!origin || url?.origin === origin)
    )
      statuses.push(Number(event.status));
    if (event.verdict === 'fail') failing.push(event);
    else if (event.verdict === 'terrain') {
      if (!terrainAccepted) failing.push(event);
    } else if (event.verdict === 'allowed') {
      if (
        allowedPaths &&
        event.rule === 'voice-token-keyless' &&
        !allowedPaths.includes(url?.pathname ?? '')
      )
        failing.push({ ...event, verdict: 'fail', rule: 'not-this-step' });
      else allowed.push(event);
    } else if (event.verdict === 'third-party') {
      const host = url?.hostname || 'unknown';
      thirdParty[host] = (thirdParty[host] ?? 0) + 1;
    }
  }
  return { all: asList(events), failing, allowed, thirdParty, statuses };
}

/** "<n> failing console or network event(s): <the first>", or '' when none. */
function failingNote(failing) {
  if (!failing.length) return '';
  const first = failing[0];
  const what = [
    first.kind,
    first.status ?? '',
    cut(first.text, 120),
    cut(first.url, 120),
    first.rule ? `[${first.rule}]` : '',
  ]
    .filter((part) => part !== '' && part !== null && part !== undefined)
    .join(' ');
  return `${failing.length} failing console or network event(s): ${what}`;
}

const stepResult = (status, note) => ({ status, note: textOf(note) });
const keyUnknown = (envVar) =>
  stepResult(
    'SKIPPED',
    `could not verify: the server did not say whether ${envVar} is set`,
  );

function judgeMapSources(obs, keys) {
  const set = keys?.['cesium-ion'];
  if (typeof set !== 'boolean') return keyUnknown('CESIUM_ION_TOKEN');
  const chip = obs?.chip;
  const events = judgeStepEvents(obs?.events, obs?.judging);
  const problems = [];
  if (!chip?.found)
    return stepResult(
      'FAIL',
      'no Bing Aerial chip (#map-stack-chips .map-stack-chip[data-stack-id="bing-aerial"])',
    );
  if (!set) {
    if (chip.ariaDisabled !== 'true')
      problems.push(
        `the Bing Aerial chip is not disabled (aria-disabled ${fmt(chip.ariaDisabled)})`,
      );
    if (chip.title !== BING_TITLE)
      problems.push(`the chip title reads "${cut(chip.title, 120)}"`);
    if (obs.activeAfter !== obs.activeBefore)
      problems.push(
        `a click switched the map from ${fmt(obs.activeBefore)} to ${fmt(obs.activeAfter)} although the key is not set`,
      );
  } else {
    if (chip.ariaDisabled === 'true')
      problems.push('the Bing Aerial chip is disabled although the key is set');
    if (obs.activeAfter !== BING_AERIAL)
      problems.push(
        `a click did not switch the map to Bing Aerial within 15 s (active: ${fmt(obs.activeAfter)})`,
      );
    if (obs.restored !== true)
      problems.push(
        `could not switch the map back to ${fmt(obs.activeBefore)}`,
      );
  }
  if (events.failing.length) problems.push(failingNote(events.failing));
  if (problems.length) return stepResult('FAIL', problems.join('; '));
  return set
    ? stepResult(
        'PASS',
        `Bing Aerial switched on with the key and back to ${fmt(obs.activeBefore)}`,
      )
    : stepResult(
        'PASS',
        `Bing Aerial chip disabled, a click is inert: ${BING_TITLE}`,
      );
}

function judgeVoice(obs, keys) {
  const provider = aiProvider(obs?.provider);
  const set = keys?.[provider];
  const envVar = KEY_ENV[provider];
  if (set === true)
    return stepResult(
      'SKIPPED',
      `${envVar} is set: a real voice session costs money, so it is not started`,
    );
  if (typeof set !== 'boolean') return keyUnknown(envVar);
  const events = judgeStepEvents(obs?.events, {
    ...obs?.judging,
    allowedPaths: [VOICE_TOKEN_PATHS[provider]],
  });
  const problems = [];
  if (obs?.status !== 'error')
    return stepResult(
      'FAIL',
      `the voice control did not reach its key note within 10 s (status ${fmt(obs?.status)})${events.failing.length ? `; ${failingNote(events.failing)}` : ''}`,
    );
  const expected = VOICE_KEY_NOTES[provider];
  if (textOf(obs.detail) !== expected)
    problems.push(
      `the note reads "${cut(obs.detail, 120)}", not "${expected}"`,
    );
  if (obs.trayKind !== 'key')
    problems.push(
      `the tray has no data-kind="key" (it reads ${fmt(obs.trayKind)})`,
    );
  if (textOf(obs.header) !== 'KEY REQUIRED')
    problems.push(`the tray header reads "${cut(obs.header, 60)}"`);
  const repeated = asksOnce(events, 'token');
  if (repeated) problems.push(repeated);
  if (events.failing.length) problems.push(failingNote(events.failing));
  if (problems.length) return stepResult('FAIL', problems.join('; '));
  return stepResult(
    'PASS',
    `KEY REQUIRED · ${expected}${events.allowed.length ? ` (${events.allowed.length} allowed token answer, R1)` : ''}`,
  );
}

function judgeChat(obs, keys) {
  // The chat goes to the provider the page has selected (OpenAI by default).
  const provider = aiProvider(obs?.provider);
  const envVar = KEY_ENV[provider];
  const set = keys?.[provider];
  if (set === true)
    return stepResult(
      'SKIPPED',
      `${envVar} is set: a real chat reply costs money, so nothing is sent`,
    );
  if (typeof set !== 'boolean') return keyUnknown(envVar);
  if (!obs?.hadButton)
    return stepResult('FAIL', 'no chat button (#gev-chat-button)');
  const events = judgeStepEvents(obs.events, {
    ...obs.judging,
    allowedPaths: [CHAT_PATHS[provider]],
  });
  const expected = chatKeyNote(provider);
  const problems = [];
  if (textOf(obs.status) !== expected)
    problems.push(
      `the chat status reads "${cut(obs.status, 120)}" after 10 s, not "${expected}"`,
    );
  const repeated = asksOnce(events, 'chat');
  if (repeated) problems.push(repeated);
  if (events.failing.length) problems.push(failingNote(events.failing));
  if (problems.length) return stepResult('FAIL', problems.join('; '));
  return stepResult('PASS', expected);
}

function judgeNewsLocal(obs, keys) {
  const set = keys?.worldnewsapi;
  if (typeof set !== 'boolean') return keyUnknown('WORLDNEWSAPI_KEY');
  const text = textOf(obs?.text);
  const events = judgeStepEvents(obs?.events, obs?.judging);
  const problems = [];
  if (obs?.error) problems.push(obs.error);
  if (!set) {
    const absent = NEWS_KEY_TEXTS.filter((part) => !text.includes(part));
    if (absent.length)
      problems.push(
        `the Local panel does not say ${absent.map((part) => `"${part}"`).join(' and ')} (it reads "${cut(text, 160)}")`,
      );
    if (events.statuses.length)
      problems.push(
        `the Local read still asked the server and got ${events.statuses.join(', ')}`,
      );
  } else {
    if (!text) problems.push('the Local panel is empty');
    else if (/key required/i.test(text))
      problems.push(
        `the Local panel still says the key is required although WORLDNEWSAPI_KEY is set: "${cut(text, 160)}"`,
      );
  }
  if (events.failing.length) problems.push(failingNote(events.failing));
  if (problems.length) return stepResult('FAIL', problems.join('; '));
  return set
    ? stepResult('PASS', `Local reads its reports: "${cut(text, 120)}"`)
    : stepResult(
        'PASS',
        'World News API key required · Needs WORLDNEWSAPI_KEY, with no request and no console line',
      );
}

function judgeStreetLevelNote(obs, keys) {
  const set = keys?.mapillary;
  const record = obs?.record ?? null;
  if (!record)
    return stepResult(
      'SKIPPED',
      obs?.why || 'could not verify: the layer phase did not run',
    );
  if (typeof set !== 'boolean') return keyUnknown('MAPILLARY_CLIENT_TOKEN');
  const loaded = LAYER_PASS.includes(record.status);
  const title = textOf(record.extra?.mapillaryChipTitle);
  if (!set) {
    const problems = [];
    if (!title.includes('MAPILLARY_CLIENT_TOKEN'))
      problems.push(
        `the Mapillary chip title does not name MAPILLARY_CLIENT_TOKEN (it reads "${cut(title, 120) || 'nothing'}")`,
      );
    if (!loaded)
      problems.push(
        `the layer did not load on another provider (${fmt(record.status)}: ${cut(record.note, 120)})`,
      );
    if (problems.length) return stepResult('FAIL', problems.join('; '));
    return stepResult(
      'PASS',
      `${title}; the layer loaded without it (${record.count ?? 0} items)`,
    );
  }
  if (!loaded)
    return stepResult(
      'FAIL',
      `the layer did not load with the key set (${fmt(record.status)}: ${cut(record.note, 120)})`,
    );
  return stepResult(
    'PASS',
    `the layer loaded with the key set (${record.count ?? 0} items)`,
  );
}

function judgeCameraKeyNotes(obs) {
  const page = obs?.page ?? null;
  if (!page)
    return stepResult(
      'SKIPPED',
      obs?.why ||
        'could not verify: cctv did not run, so the camera panel was not read',
    );
  const packs = asList(obs?.packs);
  if (!packs.length)
    return stepResult(
      'SKIPPED',
      'could not verify: the server sent no pack status, so no pack says it waits for a key',
    );
  const waiting = packs.filter((row) => row.state === 'key-missing');
  if (!waiting.length)
    return stepResult('PASS', 'no camera pack waits for a key');
  const text = textOf(page.packNotes?.text);
  const missing = waiting.filter(
    (row) => !page.packNotes || !text.includes(String(row.keyEnv)),
  );
  if (missing.length)
    return stepResult(
      'FAIL',
      missing
        .map(
          (row) =>
            `no key note in the camera panel for ${row.pack} (${row.keyEnv})`,
        )
        .join('; '),
    );
  return stepResult(
    'PASS',
    `key notes shown in ${fmt(page.packNotes.from)} for ${waiting
      .map((row) => `${row.pack} (${row.keyEnv})`)
      .join(', ')}`,
  );
}

const FEATURE_JUDGES = Object.freeze({
  'map-sources': judgeMapSources,
  voice: judgeVoice,
  chat: judgeChat,
  'news-local': judgeNewsLocal,
  'street-level': judgeStreetLevelNote,
  'camera-key-notes': judgeCameraKeyNotes,
});

/**
 * Judge one features step from what the runner observed (Q8). Pure.
 * @param {string} step one of FEATURE_STEPS
 * @param {object} obs what the step read; `events` are classified events
 * @param {Record<string, boolean|null>} keys registry id -> set
 * @returns {{status:'PASS'|'FAIL'|'SKIPPED', note:string}}
 */
export function judgeFeature(step, obs = {}, keys = {}) {
  const judge = FEATURE_JUDGES[step];
  if (!judge)
    return stepResult('FAIL', `no judge for the features step ${step}`);
  try {
    return judge(obs ?? {}, keys ?? {});
  } catch (error) {
    return stepResult(
      'FAIL',
      `the judge failed: ${String(error?.message || error)}`,
    );
  }
}

/**
 * A click the way a user makes one, else the element's own click().
 * Puppeteer clicks the centre coordinates without a hit test, so a covered
 * element is found first in the page (elementFromPoint) and gets its own
 * click(); a mouse click aimed at it would land on whatever covers it.
 * A mouse click still pending after 5 s counts as failed, with no second
 * click that could press the control twice.
 */
async function clickElement(page, selector, { real = true } = {}) {
  if (real) {
    const hit = await evalBounded(
      page,
      (sel) => {
        const element = document.querySelector(sel);
        if (!element) return 'missing';
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const box = element.getBoundingClientRect();
        if (!(box.width > 0 && box.height > 0)) return 'hidden';
        const top = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return top && (top === element || element.contains(top))
          ? 'clear'
          : 'covered';
      },
      selector,
    );
    if (hit.ok && hit.value === 'missing') return false;
    if (hit.ok && hit.value === 'clear') {
      let timer;
      let timedOut = false;
      try {
        await Promise.race([
          page.click(selector),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(new Error('click timed out'));
            }, 5000);
          }),
        ]);
        return true;
      } catch {
        // Timed out: the click may still land, so no second one.
        if (timedOut) return false;
        /* refused before any mouse event: the element's own click() below */
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const read = await evalBounded(
    page,
    (sel) => {
      const element = document.querySelector(sel);
      if (!element) return false;
      element.click();
      return true;
    },
    selector,
  );
  return read.ok && read.value === true;
}

/** Poll `fn` in the page every 500 ms until it returns truthy or `ms` pass. */
async function waitInPage(page, fn, arg, ms) {
  const until = Date.now() + ms;
  let last = null;
  while (Date.now() < until) {
    const read = await evalBounded(page, fn, arg);
    if (!read.ok) return { ok: false, reason: read.reason, value: last };
    last = read.value;
    if (last) return { ok: true, value: last };
    await sleep(500);
  }
  return { ok: true, value: last, timedOut: true };
}

async function mapSourcesStep(page) {
  const readChip = () =>
    evalBounded(
      page,
      (id) => {
        const chip = document.querySelector(
          `#map-stack-chips .map-stack-chip[data-stack-id="${id}"]`,
        );
        return {
          chip: chip
            ? {
                found: true,
                ariaDisabled: chip.getAttribute('aria-disabled'),
                title: chip.getAttribute('title') || '',
              }
            : null,
          active: window.__godsEyeView.mapStackController.getActiveId(),
        };
      },
      BING_AERIAL,
    );
  const before = await readChip();
  if (!before.ok) return { error: `page unresponsive: ${before.reason}` };
  const obs = {
    chip: before.value.chip,
    activeBefore: before.value.active,
    activeAfter: before.value.active,
  };
  if (!obs.chip) return obs;
  const selector = `#map-stack-chips .map-stack-chip[data-stack-id="${BING_AERIAL}"]`;
  // The chip sits in the Visual Presets tray, which may be folded away.
  await clickElement(page, selector, { real: false });
  const enabled = obs.chip.ariaDisabled !== 'true';
  const after = await waitInPage(
    page,
    ({ wanted, wait }) => {
      const active = window.__godsEyeView.mapStackController.getActiveId();
      return wait && active !== wanted ? null : active;
    },
    { wanted: BING_AERIAL, wait: enabled },
    enabled ? 15_000 : 2_000,
  );
  if (!enabled) await sleep(2000);
  const now = await evalBounded(
    page,
    () => window.__godsEyeView.mapStackController.getActiveId(),
    null,
  );
  obs.activeAfter = now.ok ? now.value : (after.value ?? null);
  if (obs.activeAfter !== obs.activeBefore && obs.activeBefore) {
    // Put the remembered stack back, whatever the verdict.
    await evalBounded(
      page,
      async (id) => {
        await window.__godsEyeView.mapStackController.setStack(id);
        return true;
      },
      obs.activeBefore,
      30_000,
    );
    const back = await waitInPage(
      page,
      (id) => window.__godsEyeView.mapStackController.getActiveId() === id,
      obs.activeBefore,
      15_000,
    );
    obs.restored = back.value === true;
  } else obs.restored = true;
  return obs;
}

async function voiceStep(page) {
  const provider = await evalBounded(
    page,
    () => document.getElementById('gev-voice-provider')?.value ?? null,
    null,
  );
  const obs = { provider: provider.ok ? provider.value : null };
  if (!(await clickElement(page, '#gev-voice-button')))
    return { ...obs, status: 'no voice button (#gev-voice-button)' };
  const reached = await waitInPage(
    page,
    () =>
      document.querySelector('#gev-voice-control[data-status="error"]')
        ? true
        : null,
    null,
    10_000,
  );
  // The token answer and its console lines arrive together; give the
  // diagnostics a moment so a late line is seen inside this step.
  await sleep(1500);
  const read = await evalBounded(
    page,
    () => {
      const tray = document.querySelector('.gev-voice-error-tray');
      const squash = (text) =>
        String(text ?? '')
          .replace(/\s+/g, ' ')
          .trim();
      return {
        status:
          document.getElementById('gev-voice-control')?.dataset?.status ?? null,
        detail: squash(
          document.getElementById('gev-voice-error-detail')?.textContent,
        ),
        trayKind: tray?.dataset?.kind ?? null,
        header: squash(
          tray?.querySelector('.gev-voice-error-header span')?.textContent,
        ),
      };
    },
    null,
  );
  if (!read.ok) return { ...obs, status: `page unresponsive: ${read.reason}` };
  Object.assign(obs, read.value);
  obs.reached = reached.value === true;
  if (voiceStopNeeded(obs.status)) {
    // No key note: a session may be live. Stop it before anything else.
    obs.stopped = await clickElement(page, '#gev-voice-button');
    await sleep(1000);
  } else await clickElement(page, '.gev-voice-error-dismiss', { real: false });
  return obs;
}

async function chatStep(page, provider = 'openai') {
  const opened = await clickElement(page, '#gev-chat-button');
  if (!opened) return { provider, hadButton: false };
  const obs = { provider, hadButton: true, status: null };
  await waitInPage(
    page,
    () => document.getElementById('gev-chat-panel')?.hidden === false,
    null,
    5000,
  );
  let typed = false;
  try {
    await page.focus('#gev-chat-input');
    await page.type('#gev-chat-input', 'hello');
    typed = true;
  } catch {
    /* not focusable: set the text the way an input event carries it */
  }
  if (!typed)
    await evalBounded(
      page,
      () => {
        const input = document.getElementById('gev-chat-input');
        if (!input) return false;
        input.value = 'hello';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      null,
    );
  await sleep(300);
  await clickElement(page, '#gev-chat-send');
  const status = await waitInPage(
    page,
    (expected) => {
      const text = String(
        document.getElementById('gev-chat-status')?.textContent ?? '',
      )
        .replace(/\s+/g, ' ')
        .trim();
      return text === expected ? text : null;
    },
    chatKeyNote(provider),
    10_000,
  );
  await sleep(1000);
  const last = await evalBounded(
    page,
    () =>
      String(document.getElementById('gev-chat-status')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
    null,
  );
  obs.status = status.value || (last.ok ? last.value : null);
  await clickElement(page, '#gev-chat-close', { real: false });
  return obs;
}

async function newsLocalStep(page, { how, home }) {
  const before = await evalBounded(
    page,
    () => {
      const dm = window.__godsEyeView.dataManager;
      return {
        enabled: dm.isEnabled('news') === true,
        section: dm.getLayerParams('news')?.filters?.section ?? null,
      };
    },
    null,
  );
  if (!before.ok) return { error: `page unresponsive: ${before.reason}` };
  const remembered = before.value;
  const obs = { text: '' };
  try {
    await flyTo(page, NEWS_LOCAL_VIEW);
    await sleep(4500);
    const on = await evalBounded(
      page,
      async (by) => {
        const dm = window.__godsEyeView.dataManager;
        await Promise.race([
          dm.setEnabled('news', true, { origin: by }),
          new Promise((done) => setTimeout(done, 25_000)),
        ]);
        return dm.isEnabled('news') === true;
      },
      how,
      30_000,
    );
    if (!on.ok || on.value !== true) {
      obs.error = `the news layer did not switch on${on.ok ? '' : `: ${on.reason}`}`;
      return obs;
    }
    await evalBounded(
      page,
      (by) =>
        window.__godsEyeView.dataManager.setLayerParams(
          'news',
          { filters: { section: 'local' } },
          { origin: by },
        ),
      how,
    );
    const startedAt = Date.now();
    const read = () =>
      evalBounded(
        page,
        () =>
          String(document.getElementById('news-panel-body')?.innerText ?? '')
            .replace(/\s+/g, ' ')
            .trim(),
        null,
      );
    // Up to 25 s; at least 8 s, so a request the Local read makes is seen.
    while (Date.now() - startedAt < 25_000) {
      const text = await read();
      if (!text.ok) {
        obs.error = `page unresponsive: ${text.reason}`;
        break;
      }
      obs.text = text.value;
      const settled =
        NEWS_KEY_TEXTS.every((part) => obs.text.includes(part)) ||
        /News from/.test(obs.text);
      if (settled && Date.now() - startedAt >= 8000) break;
      await sleep(1000);
    }
    return obs;
  } finally {
    await evalBounded(
      page,
      async ({ by, section, enabled }) => {
        const dm = window.__godsEyeView.dataManager;
        try {
          dm.setLayerParams(
            'news',
            { filters: { section: section || 'conflicts' } },
            { origin: by },
          );
        } catch {
          /* the layer may already be gone */
        }
        if (!enabled)
          await Promise.race([
            dm.setEnabled('news', false, { origin: by }),
            new Promise((done) => setTimeout(done, 15_000)),
          ]);
        return true;
      },
      { by: how, ...remembered },
      20_000,
    );
    if (home) await flyTo(page, home);
    await sleep(1500);
  }
}

/**
 * The features phase (Q8): key notes of features that are not layers. Each
 * step marks the event list, acts, waits, judges the events since the mark
 * with its own step name, and puts back what it changed. Records are pushed
 * into `records` as they are made.
 * @returns {Promise<Array<{step, status:'PASS'|'FAIL'|'SKIPPED', note, events}>>}
 */
async function runFeatures(
  session,
  {
    keys,
    layerRecords = null,
    cameras = null,
    home = null,
    options,
    records = [],
    terrainAccepted = false,
    why = {},
  },
) {
  const { page, origin } = session;
  const how = options.origin;
  const visible = await ensureVisible(page);
  if (visible.state === 'hidden')
    throw hiddenExit(
      'the start of the features phase',
      screenLocked() === true,
    );
  const push = (step, result, events = []) => {
    const record = {
      step,
      status: result.status,
      note: result.note,
      events: keepSome(events.filter((event) => event.verdict !== 'ignored')),
    };
    records.push(record);
    say(`  ${step}  ${record.status}  ${String(record.note).slice(0, 200)}`);
    return record;
  };
  const judgingFor = { origin, terrainAccepted };
  const act = async (step, layerId, fn) => {
    const mark = session.events.length;
    let obs;
    try {
      obs = await fn();
    } catch (error) {
      obs = { error: String(error?.message || error) };
    }
    const events = session.events.slice(mark).map((event) => ({
      ...event,
      ...classifyEvent(event, {
        origin,
        layerId,
        step,
        softwareGl: session.softwareGl,
        keys,
      }),
    }));
    let result =
      visible.state === 'unreadable'
        ? stepResult('FAIL', `page unresponsive: ${visible.reason}`)
        : judgeFeature(step, { ...obs, events, judging: judgingFor }, keys);
    // The news judge reports its own errors beside what it read.
    if (obs?.error && step !== 'news-local')
      result = stepResult('FAIL', obs.error);
    const record = push(step, result, events);
    // A failing step in a window that has gone hidden measured nothing (Q3).
    if (record.status === 'FAIL') {
      const again = await ensureVisible(page);
      if (again.state === 'hidden')
        throw hiddenExit(step, screenLocked() === true);
    }
    return record;
  };
  // Steps judged from what the layer and camera phases recorded.
  const fromRecords = (step, result) => push(step, result);
  // 1. Map sources (Cesium ion).
  await act('map-sources', null, () => mapSourcesStep(page));
  // 2. Voice: never started with a key (a real session costs money).
  const voiceProvider = await evalBounded(
    page,
    () => document.getElementById('gev-voice-provider')?.value ?? null,
    null,
  );
  const cloudAuth = await evalBounded(
    page,
    (name) => {
      try {
        return localStorage.getItem(name);
      } catch {
        return null; // the app reads this as the default, the API key
      }
    },
    CLOUD_VOICE_AUTH_KEY,
  );
  // Voice and chat both use the selected provider (#gev-voice-provider).
  const plan = aiStepPlan(voiceProvider.ok ? voiceProvider.value : null, keys, {
    cloudAuth: cloudAuth.ok ? cloudAuth.value : null,
    cloudAuthRead: cloudAuth.ok,
    mode: session.mode,
  });
  if (plan.voice) await act('voice', null, () => voiceStep(page));
  else if (plan.voiceSkip)
    fromRecords('voice', stepResult('SKIPPED', plan.voiceSkip));
  else
    fromRecords(
      'voice',
      judgeFeature('voice', { provider: plan.provider }, keys),
    );
  // 3. Chat: nothing is sent with the selected provider's key.
  if (plan.chat) await act('chat', null, () => chatStep(page, plan.provider));
  else
    fromRecords(
      'chat',
      judgeFeature('chat', { provider: plan.provider }, keys),
    );
  // 4. News Local (World News API).
  if (typeof keys?.worldnewsapi === 'boolean')
    await act('news-local', 'news', () => newsLocalStep(page, { how, home }));
  else fromRecords('news-local', judgeFeature('news-local', {}, keys));
  // 5. Street Level's Mapillary chip, read during the layer phase.
  const streetRecord = Array.isArray(layerRecords)
    ? (layerRecords.find((record) => record?.id === 'street-level') ?? null)
    : null;
  fromRecords(
    'street-level',
    judgeFeature(
      'street-level',
      {
        record: streetRecord,
        why: !Array.isArray(layerRecords)
          ? 'could not verify: the layer phase did not run'
          : 'could not verify: the street-level layer was not part of this run',
      },
      keys,
    ),
  );
  // 6. Camera key notes, from the in-page camera check.
  fromRecords(
    'camera-key-notes',
    judgeFeature(
      'camera-key-notes',
      {
        page: cameras?.page ?? null,
        packs: asList(cameras?.packs),
        why: why.cameraKeyNotes,
      },
      keys,
    ),
  );
  return records;
}

// ── Q9: the terrain warm-up ───────────────────────────────────────────────

const WARM_CHUNK = 64;
/** An answer slower than this went upstream (Q9 step 2). */
const WARM_UPSTREAM_MS = 250;
/** The pause before a request that got no answer is asked again. */
const WARM_NO_ANSWER_PAUSE_MS = 5000;

/**
 * One `points` value per terrain request for every camera position, in the
 * form the page sends (`<lon.toFixed(5)>,<lat.toFixed(5)>`, F3.30);
 * duplicates dropped, order kept, `size` points per request.
 * @param {Array<{lat:number, lon:number}>} sources
 * @returns {string[]}
 */
export function terrainChunks(sources, { size = WARM_CHUNK } = {}) {
  const seen = new Set();
  const points = [];
  for (const source of asList(sources)) {
    const { lat, lon } = source ?? {};
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const point = `${lon.toFixed(5)},${lat.toFixed(5)}`;
    if (seen.has(point)) continue;
    seen.add(point);
    points.push(point);
  }
  const chunks = [];
  for (let i = 0; i < points.length; i += size)
    chunks.push(points.slice(i, i + size).join(';'));
  return chunks;
}

/** How many points of a refused chunk still have no height. */
function missingPoints(body, size) {
  const partial = body?.partial;
  if (Array.isArray(partial) && partial.length === size)
    return partial.filter((value) => value === null || value === undefined)
      .length;
  return size;
}

/**
 * --warm-terrain (Q9): ask the app's own server for the ground height of
 * every camera position, one chunk at a time, waiting out the community
 * service's pauses, and write `<outDir>/terrain-warm.json`. The harness
 * never contacts that service itself; the server asks it only for what it
 * has not cached. `deps` replace the network, the clock and the file write
 * in the unit tests.
 * @returns {Promise<object>} the record it writes
 */
export async function runWarmTerrain(origin, options = {}, deps = {}) {
  const {
    fetchImpl = fetch,
    sleep: wait = sleep,
    now = Date.now,
    write = null,
    log = say,
  } = deps;
  const maxMs = Math.max(0, Number(options.warmMaxMin ?? 60)) * 60_000;
  const startMs = now();
  const deadline = startMs + maxMs;
  const get = async (path, ms) => {
    const t0 = now();
    try {
      const response = await fetchImpl(`${origin}${path}`, {
        signal: AbortSignal.timeout(ms),
      });
      const text = await response.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      return {
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        body,
        ms: now() - t0,
      };
    } catch (error) {
      return {
        status: 0,
        error: String(error?.message || error),
        body: null,
        ms: now() - t0,
      };
    }
  };
  // 1. The camera list (on a cold server, one catalog load). A server that
  // does not answer at all is told apart from one that drops the list (it
  // restarted, or the tree changed under the run): both are exit 2.
  const reach = await get('/', 15_000);
  if (reach.status === 0)
    throw new HarnessExit(`Target not reachable at ${origin}`);
  const listFailed = (answer) =>
    answer.status !== 200 || !Array.isArray(answer.body?.sources);
  const listError = (answer) =>
    new HarnessExit(
      `the camera list did not load from ${origin}/api/cctv/sources (${answer.status ? `HTTP ${answer.status}` : answer.error || 'no answer'}); repeat the warm-up when the server is quiet`,
    );
  let list = await get('/api/cctv/sources', 90_000);
  if (listFailed(list)) throw listError(list);
  // A pack still loading or refreshing is served without its cameras (as
  // in the camera phase): wait for the server to settle, then read again.
  if (catalogBusy(list.body)) {
    log(
      'terrain warm-up: the camera list is still loading; waiting up to 120 s',
    );
    const until = now() + 120_000;
    let status;
    do {
      await wait(2000);
      status = await get('/api/cctv/status', 30_000);
    } while (
      now() < until &&
      (status.status !== 200 || catalogBusy(status.body))
    );
    list = await get('/api/cctv/sources', 90_000);
    if (listFailed(list)) throw listError(list);
    if (catalogBusy(list.body)) {
      const busy = asList(list.body.packs)
        .filter(busyRow)
        .map((row) => textOf(row.pack))
        .filter(Boolean);
      throw new HarnessExit(
        `the camera list is still loading after 120 s${busy.length ? ` (${busy.join(', ')})` : ''}; repeat the warm-up when the server is quiet`,
      );
    }
  }
  const sources = list.body.sources;
  const chunks = terrainChunks(sources);
  if (!chunks.length)
    throw new HarnessExit(
      `the camera list from ${origin}/api/cctv/sources has no camera with a position; repeat the warm-up when the server is quiet`,
    );
  const sizes = chunks.map((chunk) => chunk.split(';').length);
  const record = {
    origin,
    startedAt: new Date(startMs).toISOString(),
    finishedAt: null,
    cameras: sources.length,
    points: sizes.reduce((sum, n) => sum + n, 0),
    chunks: chunks.length,
    upstreamChunks: 0,
    waits: 0,
    incomplete: [],
    complete: false,
    stoppedBy: null,
    verify: [],
    verifyFailed: false,
  };
  const ask = (index) =>
    get(
      `/api/terrain/heights?points=${encodeURIComponent(chunks[index])}`,
      60_000,
    );
  // No HTTP answer at all (the server restarted, crashed or hung) is not a
  // refusal: recording it would let terrain-backfill excuse real refusals as
  // an outage (D9). After a short pause the server must still load its page
  // and answer the same chunk; otherwise the run is not valid and no record
  // is written.
  const heights = async (index) => {
    const first = await ask(index);
    if (first.status !== 0) return first;
    await wait(WARM_NO_ANSWER_PAUSE_MS);
    const page = await get('/', 15_000);
    const again = page.status === 0 ? page : await ask(index);
    if (again.status !== 0) return again;
    throw new HarnessExit(
      `the server stopped answering during the warm-up (chunk ${index + 1} of ${chunks.length}: ${again.error || first.error || 'no answer'}); repeat the warm-up when the server is quiet`,
    );
  };
  log(
    `terrain warm-up: ${record.cameras} cameras, ${record.points} points in ${record.chunks} chunks (limit ${Math.round(maxMs / 60_000)} min)`,
  );
  // 2-3. Every chunk in order, each until it is answered or given up.
  let index = 0;
  for (; index < chunks.length; index += 1) {
    if (now() >= deadline) break;
    let asked = 0;
    let last = null;
    let done = false;
    while (!done) {
      if (now() >= deadline) break;
      asked += 1;
      last = await heights(index);
      if (last.status === 200) {
        if (last.ms > WARM_UPSTREAM_MS) {
          record.upstreamChunks += 1;
          await wait(2000);
        }
        done = true;
      } else if (last.status === 502 || last.status === 429) {
        const missing = missingPoints(last.body, sizes[index]);
        if (missing <= 3 && asked >= 3) {
          // The service answered and has no height for these points now (R6).
          record.incomplete.push({ index, status: last.status, missing });
          done = true;
        } else {
          const seconds = Number(last.retryAfter);
          const pause =
            Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 65_000;
          const left = deadline - now();
          if (left <= 0) break;
          record.waits += 1;
          await wait(Math.min(pause, left));
        }
      } else {
        record.incomplete.push({
          index,
          status: last.status || 'no answer',
          missing: sizes[index],
        });
        done = true;
      }
    }
    if (!done) {
      // Time ran out while this chunk was still refused.
      record.stoppedBy = 'time limit';
      record.incomplete.push({
        index,
        status: last?.status || 'not reached',
        missing: last ? missingPoints(last.body, sizes[index]) : sizes[index],
      });
      index += 1;
      break;
    }
    if ((index + 1) % 10 === 0)
      log(
        `terrain warm-up: chunk ${index + 1} of ${chunks.length}, ${record.upstreamChunks} went upstream, ${record.waits} waits`,
      );
  }
  if (index < chunks.length) {
    record.stoppedBy = 'time limit';
    for (; index < chunks.length; index += 1)
      record.incomplete.push({
        index,
        status: 'not reached',
        missing: sizes[index],
      });
  }
  // 4. The server writes its cache every 15 s; then the first, the middle
  // and the last chunk must come from it: 200 in under 250 ms.
  await wait(20_000);
  if (chunks.length) {
    const picks = [
      ...new Set([0, Math.floor((chunks.length - 1) / 2), chunks.length - 1]),
    ];
    for (const pick of picks) {
      const answer = await heights(pick);
      record.verify.push({
        index: pick,
        status: answer.status,
        ms: answer.ms,
        ok: answer.status === 200 && answer.ms < WARM_UPSTREAM_MS,
      });
    }
  }
  // A check fails on its own only for a chunk that was answered; a chunk
  // already in `incomplete` is expected to miss the cache.
  const unanswered = new Set(record.incomplete.map((entry) => entry.index));
  const failedChecks = record.verify.filter(
    (entry) => !entry.ok && !unanswered.has(entry.index),
  ).length;
  record.verifyFailed = failedChecks > 0;
  if (record.verifyFailed && !record.stoppedBy)
    record.stoppedBy = 'cache check';
  record.complete =
    record.incomplete.length === 0 && record.verify.every((entry) => entry.ok);
  record.finishedAt = new Date(now()).toISOString();
  if (write) write(record);
  else {
    const path = `${options.outDir ?? DEFAULT_OUT_DIR}/terrain-warm.json`;
    writeReportFile(path, `${JSON.stringify(scrubReport(record), null, 2)}\n`);
    // A path the caller chose: `scrub` keeps the folder's own ids readable.
    console.log(`  wrote ${scrub(path)}`);
  }
  const answered = record.chunks - record.incomplete.length;
  for (const entry of record.verify.filter((item) => !item.ok))
    log(
      `terrain warm-up: chunk ${entry.index} was not answered from the cache afterwards (HTTP ${entry.status}, ${entry.ms} ms)`,
    );
  log(
    `terrain warm-up: ${answered} of ${record.chunks} chunks answered, ${record.upstreamChunks} went upstream, ${record.waits} waits${record.verifyFailed ? `; the cache check failed (${failedChecks} of ${record.verify.length} checked chunks not from the cache): run --warm-terrain again` : ''}`,
  );
  return record;
}

// ── main ──────────────────────────────────────────────────────────────────

/** Work to undo on every exit path, including SIGINT and SIGTERM (D11). */
const cleanups = [];
let signalled = null;
async function runCleanups() {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try {
      await fn();
    } catch (error) {
      console.error(scrubText(`cleanup failed: ${error?.message || error}`));
    }
  }
}
function onSignal(signal) {
  if (signalled) return;
  signalled = signal;
  console.error(
    `\n  qa-all-layers: ${signal}, restoring, writing the report and stopping`,
  );
  runCleanups().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
}

function codeState() {
  const run = (args) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  try {
    return {
      head: run(['rev-parse', '--short', 'HEAD']).trim() || null,
      dirty: run(['status', '--porcelain']).trim().length > 0,
    };
  } catch {
    return { head: null, dirty: null };
  }
}

function writeReportFile(path, text) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, text);
}

/** The report at --json from an earlier run with the same label, read before it is overwritten. */
function readPrevious(path, label) {
  const previous = readJsonFile(path);
  return previous?.tool === 'qa-all-layers' && previous.label === label
    ? previous
    : null;
}

/** The items and tolerations the server log check reads (Q2 context). */
function logContext(report, terrain) {
  const items = new Map();
  for (const record of asList(report.layers))
    if (record?.item && record.item !== 'layers')
      items.set(record.item, record.status);
  for (const row of asList(report.cameras?.packs))
    items.set(`pack:${row.pack}`, row.status);
  const tolerated = new Set(asList(report.cameras?.tolerated));
  for (const record of asList(report.layers))
    if (record?.status === 'TOLERATED') tolerated.add(record.item);
  if (terrain.accepted) {
    items.set('terrain-backfill', 'TOLERATED');
    tolerated.add('terrain-backfill');
  }
  return { packs: asList(report.cameras?.packs), items, tolerated };
}

async function run(options) {
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const startedAt = new Date();
  keepAwake(
    options.connect ? 'connect' : options.headful ? 'headful' : 'launch',
  );
  const locked = screenLocked();
  // Everything that makes a run invalid before it starts is checked first.
  const baseline =
    options.baseline && options.cameras ? readBaseline(options.baseline) : null;
  const marks = markServerLogs(options);
  const previous = readPrevious(options.json, options.label);
  // terrain-backfill is accepted only with the warm-up's own record as evidence.
  const warm = readJsonFile(`${options.outDir}/terrain-warm.json`);
  const terrain = {
    requested: options.tolerate.terrainBackfill,
    accepted: false,
    evidence: null,
  };
  if (terrain.requested) {
    terrain.evidence = tolerationEvidence('terrain-backfill', { warm });
    terrain.accepted = Boolean(terrain.evidence);
  }
  const report = {
    tool: 'qa-all-layers',
    version: 2,
    label: options.label,
    target: {
      origin: options.connect ? null : new URL(options.url).origin,
      mode: options.connect ? 'connect' : 'launch',
    },
    code: codeState(),
    gl: null,
    browser: null,
    screenLocked: locked,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    seconds: null,
    keys: null,
    keySource: null,
    expectKeys: [...options.expectKeys],
    expectUnset: [...options.expectUnset],
    userKeys: [],
    boot: null,
    layers: [],
    features: [],
    cameras: null,
    serverLog: {},
    leftOnPurpose: [],
    tolerations: [],
    changes: [],
    couldNotVerify: [],
    phases: {},
    summary: null,
    failures: [],
  };
  if (terrain.requested)
    report.tolerations.push(
      terrain.accepted
        ? {
            item: 'terrain-backfill',
            accepted: true,
            evidence: terrain.evidence,
          }
        : {
            item: 'terrain-backfill',
            accepted: false,
            note: terrainRefusalNote(warm),
          },
    );
  let summary = null;
  let written = false;
  const finish = async () => {
    if (written) return;
    written = true;
    const finishedAt = new Date();
    report.finishedAt = finishedAt.toISOString();
    report.seconds = Math.round((finishedAt - startedAt) / 100) / 10;
    if (signalled) report.interrupted = signalled;
    report.phases = settlePhases(
      report.phases,
      ['layers', 'cameras', 'features'].filter((phase) => options[phase]),
      report.crashed
        ? `the harness crashed: ${report.crashed}`
        : report.invalid
          ? `not a valid run: ${report.invalid}`
          : report.interrupted
            ? `interrupted: ${report.interrupted}`
            : null,
    );
    report.tolerations.push(...asList(report.cameras?.tolerations));
    report.userKeys = userKeyRows(report);
    report.changes = diffReports(previous, report);
    const counts = ruleCounts(report);
    report.leftOnPurpose = [
      ...CONSOLE_ALLOWLIST.map((entry) => ({
        id: entry.id,
        why: entry.why,
        seen: counts[entry.id] ?? 0,
      })),
      ...SERVER_LOG_ALLOWLIST.map((entry) => ({
        id: entry.id,
        why: entry.why,
        seen: counts[entry.id] ?? 0,
      })),
      ...RESIDUALS.map((entry) => ({
        id: entry.id,
        why: entry.why,
        seen: counts[entry.rule] ?? 0,
      })),
    ];
    summary = summarize(report);
    report.summary = {
      passed: summary.passed,
      failed: summary.failed,
      skipped: summary.skipped,
      exitCode: summary.exitCode,
    };
    report.failures = summary.failures;
    const clean = scrubReport(report);
    process.stdout.write(`\n${renderTable(clean)}`);
    for (const [path, text] of [
      [options.json, `${JSON.stringify(clean, null, 2)}\n`],
      [options.md, renderMarkdown(clean)],
    ]) {
      try {
        writeReportFile(path, text);
        // A path the caller chose: `scrub` keeps the folder's own ids readable.
        console.log(`  wrote ${scrub(path)}`);
      } catch (error) {
        console.error(
          scrubText(`could not write ${path}: ${error?.message || error}`),
        );
      }
    }
  };
  // At the bottom of the stack: it runs last, after the restore and the close.
  cleanups.push(finish);
  try {
    let session = null;
    let origin;
    if (!options.layers && !options.features) {
      // No window is attached, so the address is --url in both modes.
      origin = new URL(options.url).origin;
      report.target.origin = origin;
      try {
        await fetchWithTimeout(options.url, 15_000);
      } catch {
        throw new HarnessExit(`Target not reachable at ${options.url}`);
      }
      const state = await readKeys(origin);
      report.keys = state.keys;
      report.keySource = state.source;
      report.boot = { status: 'not run', ok: null };
      say(
        `qa-all-layers  ${origin}  mode ${report.target.mode}  label ${options.label}  (no browser)`,
      );
      say('BOOT  not run (--no-layers --no-features)');
    } else {
      session = await openSession(options);
      cleanups.push(() => session.close());
      origin = session.origin;
      report.target = { origin, mode: session.mode };
      report.browser = session.browserVersion;
      const state = await readKeys(origin);
      report.keys = state.keys;
      report.keySource = state.source;
      const boot = await bootCheck(session, {
        ...options,
        keys: state.keys,
        locked,
      });
      report.gl = boot.renderer;
      report.boot = { status: boot.ok ? 'PASS' : 'FAILED', ...boot };
      say(
        `qa-all-layers  ${origin}  mode ${session.mode}  label ${options.label}  renderer ${boot.renderer ?? 'unknown'}`,
      );
      say(
        `BOOT  ${boot.ok ? 'PASS' : 'FAILED'}  ${boot.seconds ?? '?'} s, ${boot.errors} errors, ${boot.warnings} warnings${boot.painted ? '' : ', no frame drawn'}${boot.error ? `, ${boot.error}` : ''}`,
      );
      for (const event of boot.events.filter((item) => item.verdict === 'fail'))
        say(
          `  fail  ${event.kind}  ${event.text.slice(0, 300)}  ${event.url ?? ''}`,
        );
    }
    say(
      `keys (${report.keySource}): ${Object.entries(report.keys ?? {})
        .map(
          ([id, set]) => `${id}=${set === null ? '?' : set ? 'set' : 'unset'}`,
        )
        .join(' ')}`,
    );
    const bootBroken = Boolean(report.boot?.error);
    let pageRecord = null;
    if (options.layers) {
      if (bootBroken) {
        report.phases.layers = `not run: the boot failed (${report.boot.error})`;
      } else {
        say('LAYERS');
        report.phases.layers = 'started';
        let sourcesById = null;
        let packRows = [];
        await runLayers(session, {
          keys: report.keys,
          home: report.boot?.camera ?? null,
          options,
          records: report.layers,
          terrainAccepted: terrain.accepted,
          notVerified: report.couldNotVerify,
          onCameras: options.cameras
            ? async (current) => {
                if (!sourcesById) {
                  const answer = await fetchJson(
                    `${origin}/api/cctv/sources`,
                    90_000,
                  );
                  sourcesById = new Map(
                    asList(answer.body?.sources).map((source) => [
                      String(source.id),
                      source,
                    ]),
                  );
                  packRows = asList(answer.body?.packs);
                }
                say(
                  '  cameras in the page: checking the frame loop, refresh, broken images, stalls and key notes (about 2 minutes)',
                );
                pageRecord = await cameraPageCheck(current, {
                  sourcesById,
                  packRows,
                  requirePackStatus: options.requirePackStatus,
                  requireFrameState: options.requireFrameState,
                });
                say(
                  `  in-page camera check ${pageRecord.status}${pageRecord.failures.length ? `: ${pageRecord.failures.join('; ')}` : ''}`,
                );
                return pageRecord;
              }
            : null,
        });
        if (
          options.cameras &&
          !pageRecord &&
          (!options.only.length || options.only.includes('cctv')) &&
          !options.skip.includes('cctv')
        )
          report.couldNotVerify.push({
            item: 'cameras:page',
            why: 'the in-page camera check did not run (the cctv turn did not reach it)',
          });
        report.phases.layers = 'ran';
      }
    }
    if (options.cameras) {
      say('CAMERAS');
      report.phases.cameras = 'started';
      report.cameras = await runCameras(origin, options, { baseline });
      if (pageRecord) report.cameras.page = pageRecord;
      report.phases.cameras = 'ran';
    }
    if (options.features) {
      if (bootBroken) {
        report.phases.features = `not run: the boot failed (${report.boot.error})`;
      } else {
        say('FEATURES');
        report.phases.features = 'started';
        cleanups.push(() => {
          // Steps a hidden window kept from running are listed, not counted.
          const ran = new Set(report.features.map((step) => step.step));
          for (const step of FEATURE_STEPS)
            if (!ran.has(step) && report.invalid)
              report.couldNotVerify.push({
                item: `feature:${step}`,
                why: 'could not verify (window hidden)',
              });
        });
        const cctvInRun =
          (!options.only.length || options.only.includes('cctv')) &&
          !options.skip.includes('cctv');
        await runFeatures(session, {
          keys: report.keys ?? {},
          layerRecords: options.layers ? report.layers : null,
          cameras: report.cameras,
          home: report.boot?.camera ?? null,
          options,
          records: report.features,
          terrainAccepted: terrain.accepted,
          why: {
            cameraKeyNotes: !options.layers
              ? 'could not verify: the layer phase did not run, so the camera panel was not read'
              : !options.cameras
                ? 'could not verify: the camera phase was switched off (--no-cameras)'
                : !cctvInRun
                  ? 'could not verify: the cctv layer was not part of this run'
                  : null,
          },
        });
        report.phases.features = 'ran';
      }
    }
    const context = {
      ...logContext(report, terrain),
      attachedAt: attachTime(session, startedAt.getTime()),
      seen: options.desktopLog ? desktopSeen(previous) : null,
      origin,
      keys: report.keys ?? {},
      softwareGl: session?.softwareGl ?? false,
    };
    const logs = collectServerLogs(options, marks, context);
    report.serverLog = logs.serverLog;
    if (logs.restart)
      report.invalid = `the tree changed during the run (${logs.restart}); repeat the run when the tree is quiet`;
  } catch (error) {
    if (error instanceof HarnessExit) report.invalid = error.message;
    else report.crashed = String(error?.message || error);
    throw error;
  } finally {
    await runCleanups();
  }
  if (report.invalid) throw new HarnessExit(report.invalid);
  return summary?.exitCode ?? EXIT.CRASHED;
}

/** Why a report cannot stand as proof of a run, or null when it can. */
export function reportProblem(report) {
  if (report?.crashed) return `the harness crashed: ${textOf(report.crashed)}`;
  if (report?.invalid) return `not a valid run: ${textOf(report.invalid)}`;
  if (report?.interrupted) return `interrupted: ${textOf(report.interrupted)}`;
  return null;
}

/** --compare <a.json> <b.json>: one file listing every item of both runs. */
function runCompare(options) {
  const [fileA, fileB] = options.compare;
  const load = (path) => {
    const body = readJsonFile(path);
    if (!body || body.tool !== 'qa-all-layers')
      throw new HarnessExit(`not a qa-all-layers report: ${scrub(path)}`);
    // A run the harness itself refused proves nothing about "the same".
    const problem = reportProblem(body);
    if (problem)
      throw new HarnessExit(
        scrubText(`${scrub(path)} cannot be compared: ${problem}`),
      );
    return body;
  };
  const a = load(fileA);
  const b = load(fileB);
  const result = compareReports(a, b);
  const safe = (label) =>
    LABEL_PATTERN.test(String(label)) ? label : 'report';
  const path = `${options.outDir}/compare-${safe(a.label)}-${safe(b.label)}.md`;
  writeReportFile(path, renderCompare(a, b, result));
  const differences = result.rows.filter((row) => !row.same);
  console.log(
    scrubText(
      `compare ${a.label} against ${b.label}: ${result.rows.length} items, ${differences.length} differ, ${result.regressions.length} regressions`,
    ),
  );
  for (const row of differences)
    console.log(
      scrubText(
        `  ${row.item}  ${row.a ?? 'missing'} -> ${row.b ?? 'missing'}`,
      ),
    );
  console.log(`  wrote ${scrub(path)}`);
  return result.exitCode;
}

/** --warm-terrain: no browser; exit 0 when every chunk was answered (Q9). */
async function runWarm(options) {
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  keepAwake('launch');
  const origin = new URL(options.url).origin;
  const record = await runWarmTerrain(origin, options);
  return record.complete ? EXIT.OK : EXIT.FAILED;
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.mode === 'compare') return runCompare(options);
  if (options.mode === 'warm-terrain') return runWarm(options);
  return run(options);
}

// Run only when invoked directly, so the pure core above can be imported and
// pinned by the unit suite (mirrors scripts/qa-l9-matrix.mjs).
const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : '';
if (import.meta.url === invokedPath) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      const code = error instanceof HarnessExit ? error.exitCode : EXIT.CRASHED;
      const text =
        error instanceof HarnessExit || error instanceof UsageError
          ? error.message
          : error?.stack || error?.message || error;
      console.error(scrubText(`\n  qa-all-layers: ${text}\n`));
      process.exit(code);
    });
}
