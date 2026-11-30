#!/usr/bin/env node
/**
 * FOLLOW THE SUN with controlled answers: every camera route is answered in
 * the page (six cameras of six operators around the world), so no camera
 * provider is reached and no key is needed. Two of them fail on purpose,
 * chosen from the hour's world pick when the run starts (`patrolRoles`):
 * the tour's second stop answers offline to every request, so the wall finds
 * it offline before the tour starts, and the first stop left after that
 * answers the wall with a picture but the panel and the plane with the
 * offline card (a camera that went down after the wall saw it). Each tour
 * starts from the wall once the wall has answered every tile. Checks
 * that the patrol activates the cameras in the order the layer's world pick
 * gives without the camera the wall found offline (polish round A1; its
 * daylight places when there are at least two), at least 15 s after a stop
 * with a picture and at least 8 s after an offline stop, flies the eye within
 * 5 km of each, shows a loaded picture at each live stop, leaves the offline
 * stop 5 s after the panel says offline but not before 8 s (A2), makes
 * the pill read STOP while it runs and LIVE after, shows its start toast on
 * screen, ends after one lap, stops on a click on the globe with the globe in
 * view and no further change for 40 s, stops when the compass takes the
 * camera (another navigation) and activates no camera for 26 s after it,
 * asks each camera's panel and plane
 * pictures at most once per 10 s bucket and never after it has left the
 * camera, asks for the camera list once, and logs no console error. It
 * prints what the tour's memory guard reads before and after the lap (an
 * [INFO] line, not a check; on the keyless globe its tile count is null).
 * Screenshots: 0-rest, 1-start-toast, stop-<n>-<id>, lap-end, after-stop,
 * after-compass.
 *
 * Never starts a server. Run against a stub dev server on a free port:
 *   env -u HOST PORT=4205 CCTV_PREFER_AUSTIN=0 CCTV_ONTARIO_ENABLED=0 npm run dev -- --strictPort
 *   QA_BASE_URL=http://localhost:4205 node scripts/qa-camera-patrol.mjs
 * or attached to the Mac app (started with GEV_DESKTOP_E2E=1 and a
 * --remote-debugging-port), which also records the app's memory before the
 * lap, after it and after Cameras is switched off, and the longest frame gap:
 *   node scripts/qa-camera-patrol.mjs --connect http://127.0.0.1:<debug port> [--app-pid <pid>]
 * Options: --url <origin> (default QA_BASE_URL or http://localhost:4173),
 * --connect <devtools address>, --app-pid <pid> (sums the RSS of that process
 * and its children with ps), --shots <dir> (default qa-shots/camera-patrol).
 * Exit code: 0 all passed (a [SKIP] is not a failure), 2 the page reloaded
 * during the run, 1 otherwise.
 *
 * Browser bring-up (2026-11-22): the panel's picture address carries the
 * 10 s wall-clock bucket (`ts`), so its first refresh after any camera
 * selection comes at the next boundary, 0 to 10 s after the first picture.
 * Request pacing is therefore judged per 10 s bucket (never two requests of
 * one camera and kind in one bucket), plus: a camera the patrol has left is
 * not asked again, and every panel and plane address asks for the last good
 * picture. The toast is read from #toast while it is shown (it is upper case
 * on screen and hidden after 2 s), and must be on screen and uncovered. The
 * after-stop screenshot waits for the flight in progress to land, and the
 * globe must then be in view. The pure judges are exported for
 * src/qaCameraPatrol.test.mjs; importing the file runs nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { redact } from './qa-browserEvidence.mjs';
import { pickWorldCameras } from '../src/data/cctvWorldPick.js';

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const connectAddress = option('--connect')?.replace(/\/+$/, '') || null;
const appPid = Number(option('--app-pid')) || 0;
const shots = option('--shots') || 'qa-shots/camera-patrol';
let origin = (
  option('--url') ||
  process.env.QA_BASE_URL ||
  'http://localhost:4173'
).replace(/\/+$/, '');

const PANEL_TICK_MS = 10000;
// Timing jitter of the request log itself (Node sees a request a few ms
// after the page sent it).
const JITTER_MS = 100;
const MIN_GAP_MS = 15000;
const OFFLINE_MIN_MS = 8000;
const OFFLINE_AFTER_MS = 5000;
const PACE_SLACK_MS = JITTER_MS + 200;
const EYE_MAX_M = 5000;

// Six operators, far apart, east to west.
const sources = [
  [
    'qa-patrol-sydney',
    'Harbour Bridge',
    'Sydney',
    -33.8523,
    151.2108,
    'QA Operator Sydney',
  ],
  [
    'qa-patrol-tokyo',
    'Shibuya Crossing',
    'Tokyo',
    35.6595,
    139.7005,
    'QA Operator Tokyo',
  ],
  [
    'qa-patrol-delhi',
    'India Gate',
    'Delhi',
    28.6129,
    77.2295,
    'QA Operator Delhi',
  ],
  [
    'qa-patrol-berlin',
    'Alexanderplatz',
    'Berlin',
    52.5219,
    13.4132,
    'QA Operator Berlin',
  ],
  [
    'qa-patrol-newyork',
    'Times Square',
    'New York',
    40.758,
    -73.9855,
    'QA Operator New York',
  ],
  [
    'qa-patrol-losangeles',
    'Hollywood Blvd',
    'Los Angeles',
    34.1016,
    -118.3267,
    'QA Operator Los Angeles',
  ],
].map(([id, name, city, lat, lon, provider], index) => ({
  id,
  name,
  city,
  cityId: city.toLowerCase().replace(/\W+/g, '-'),
  lat,
  lon,
  provider,
  headingDeg: (index * 60) % 360,
  feedType: 'snapshot',
  feedConfigured: true,
  pitchDeg: -18,
  fovDeg: 60,
  rangeM: 300,
  mountHeightM: 8,
}));
const byId = new Map(sources.map((camera) => [camera.id, camera]));

const packs = [
  {
    pack: 'qa-patrol',
    title: 'QA patrol fixture',
    state: 'ok',
    enabled: true,
    keyEnv: null,
    keyRequired: false,
    keySet: null,
    keyRejected: false,
    count: sources.length,
    available: sources.length,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: null,
    source: 'live',
    message: '',
  },
];
const catalog = {
  version: 'qapatrol00000001',
  count: sources.length,
  cap: 7350,
  liveSources: true,
  generatedAt: Date.now(),
  ttlMs: 900000,
  refreshing: false,
};
const LIVE_ROW = Object.freeze({
  status: 'ok',
  sourceKind: 'snapshot',
  label: 'QA camera fixture',
  message: 'Upstream snapshot active',
  state: 'live',
  frameAgeMs: 2000,
  failures: 0,
});
const offlineRow = (now) => ({
  status: 'degraded',
  sourceKind: 'synthetic',
  label: 'QA camera fixture',
  message: 'Upstream unavailable',
  state: 'offline',
  failures: 3,
  nextRetryAt: now + 40000,
});

const colours = [
  '#16364d',
  '#254b32',
  '#4d3316',
  '#3a1f4d',
  '#1f4d4a',
  '#4d1f2b',
];
const svg = (id, offline = false) => {
  const fill = offline
    ? '#2a2a2a'
    : colours[sources.findIndex((camera) => camera.id === id) % colours.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${fill}"/><path d="M0 260L640 130M240 0L420 360" stroke="#97acb7" stroke-width="26"/><text x="30" y="55" fill="white" font-size="28">${offline ? 'OFFLINE ' : ''}${id.toUpperCase()} ${Date.now()}</text></svg>`;
};

// Request log: every camera request, by kind.
//   plane: the projection's image (projTs); wall: the camera wall's fetch;
//   panel: the panel's <img> in the 10 s bucket; card: anything else.
const frameLog = [];
let sourcesRequests = 0;

let failures = 0;
const check = (name, ok, detail) => {
  console.log(
    `[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
  );
  if (!ok) failures++;
};
const info = (name, detail) =>
  console.log(`[INFO] ${name} — ${JSON.stringify(detail)}`);
const skip = (name, why) => console.log(`[SKIP] ${name} — ${why}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** RSS in MB of a process and every descendant (ps, read only). */
function processTreeMb(pid) {
  if (!pid) return null;
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number));
    const tree = new Set([pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [child, parent] of rows)
        if (tree.has(parent) && !tree.has(child)) {
          tree.add(child);
          grew = true;
        }
    }
    const kb = rows
      .filter(([id]) => tree.has(id))
      .reduce((sum, [, , rss]) => sum + (rss || 0), 0);
    return Math.round(kb / 1024);
  } catch {
    return null;
  }
}

/**
 * One console line as the run keeps and prints it: the text, then the source
 * address without its query, both through the repository's `redact`
 * (scripts/qa-browserEvidence.mjs), so a browser key or token in either never
 * reaches the output.
 * @param {*} text
 * @param {string} [url]
 * @returns {string}
 */
export function consoleEvidence(text, url = '') {
  const address = String(url || '').split('?')[0];
  return `${redact(text)}${address ? ` @ ${redact(address)}` : ''}`;
}

/**
 * The stops FOLLOW THE SUN takes from the world pick (src/ui/cameraPatrol.js):
 * without the cameras the wall found offline (polish round A1), then its
 * daylight places when there are at least two, otherwise what is left of the
 * pick. The six cameras here lie around the world, so some are at night. The
 * fixture has no spare cameras, so no replacement takes a place here.
 * @param {Array<{id: string, daylight?: boolean}>} tiles
 * @param {string[]} [offline] Cameras the wall found offline.
 * @returns {string[]}
 */
export function patrolStops(tiles, offline = []) {
  const list = (Array.isArray(tiles) ? tiles : []).filter(
    (tile) => !offline.includes(String(tile?.id)),
  );
  const day = list.filter((tile) => tile?.daylight === true);
  return (day.length >= 2 ? day : list).map((tile) => String(tile.id));
}

/**
 * The two cameras that fail on purpose, from the hour's pick: the second
 * stop of a tour that knew nothing (`wallOffline`: offline to every request,
 * so the wall finds it offline first) and the first stop of the tour that
 * leaves it out (`panelOffline`: a picture for the wall, the offline card
 * for the panel and the plane). `expected` is that tour's order.
 * @param {Array<{id: string, daylight?: boolean}>} tiles
 */
export function patrolRoles(tiles) {
  const plain = patrolStops(tiles);
  const wallOffline = plain[1] ?? null;
  const expected = patrolStops(tiles, wallOffline ? [wallOffline] : []);
  return { plain, wallOffline, panelOffline: expected[0] ?? null, expected };
}

/**
 * Activations that came too soon after the stop before: under 15 s after a
 * stop with a picture, under 8 s after an offline stop (polish round A2),
 * with `slackMs` for the recorder's own timing.
 * @param {{id: string, at: number}[]} stops
 * @param {string[]} offlineIds
 */
export function paceProblems(
  stops,
  offlineIds,
  {
    pictureFloorMs = MIN_GAP_MS,
    offlineFloorMs = OFFLINE_MIN_MS,
    slackMs = PACE_SLACK_MS,
  } = {},
) {
  const list = stops || [];
  return list
    .slice(1)
    .map((stop, index) => ({
      from: list[index].id,
      to: stop.id,
      gapMs: stop.at - list[index].at,
      floorMs: (offlineIds || []).includes(list[index].id)
        ? offlineFloorMs
        : pictureFloorMs,
    }))
    .filter((gap) => gap.gapMs < gap.floorMs - slackMs);
}

/**
 * The stop of `id` (its first one): how long it lasted and when, after its
 * activation, the panel first said offline or unavailable; null when the
 * camera was not flown to or was the last stop.
 * @param {{id: string, at: number}[]} stops
 * @param {{id: string, state: string, at: number}[]} feed The panel's word
 *   for the active camera, each change.
 */
export function offlineCut(stops, feed, id) {
  const list = stops || [];
  const index = list.findIndex((stop) => stop.id === id);
  if (index < 0 || index >= list.length - 1) return null;
  const from = list[index].at;
  const to = list[index + 1].at;
  const said = (feed || []).find(
    (entry) =>
      entry.id === id &&
      entry.at >= from &&
      entry.at <= to &&
      (entry.state === 'offline' || entry.state === 'unavailable'),
  );
  return { dwellMs: to - from, saidMs: said ? said.at - from : null };
}

/**
 * Whether an offline stop was cut short as polish round A2 says: left 5 s
 * after the panel said offline, never sooner than 8 s after it began (1.5 s
 * for the patrol's 0.5 s tick and the recorder's 0.2 s sampling), and well
 * before the 15 s of a stop with a picture.
 * @param {?{dwellMs: number, saidMs: ?number}} cut
 */
export function offlineCutOk(cut) {
  if (!cut || cut.saidMs === null || cut.saidMs === undefined) return false;
  return (
    cut.dwellMs >= OFFLINE_MIN_MS - PACE_SLACK_MS &&
    cut.dwellMs <=
      Math.max(OFFLINE_MIN_MS, cut.saidMs + OFFLINE_AFTER_MS) + 1500 &&
    cut.dwellMs < MIN_GAP_MS - PACE_SLACK_MS
  );
}

/** The start toast's text, as the catalog has it (the page shows it upper case). */
export const START_TOAST = 'Following the sun · click the globe to stop';

/**
 * Whether a toast with exactly `text` was shown at or after `since`.
 * @param {{text: string, at: number}[]} toasts What #toast showed, in order.
 */
export function toastSeen(toasts, text, since = 0) {
  return (toasts || []).some(
    (toast) => toast.at >= since && toast.text === text,
  );
}

/**
 * Requests of one camera and kind that share a 10 s bucket (`ts`): the
 * panel and the plane ask at most once per bucket.
 * @param {{id: string, kind: string, ts: number, at: number}[]} log
 * @param {string[]} [kinds]
 */
export function sameBucketRepeats(log, kinds = ['panel', 'plane']) {
  const seen = new Map();
  const repeats = [];
  for (const entry of log || []) {
    if (!kinds.includes(entry.kind)) continue;
    const key = `${entry.id} ${entry.kind} ${entry.ts}`;
    if (seen.has(key))
      repeats.push({
        key,
        gapMs: entry.at - seen.get(key),
      });
    seen.set(key, entry.at);
  }
  return repeats;
}

/**
 * The cameras active at any moment of [from, to], from the recorder's
 * changes ({id, at}, in time order; id null when none is active).
 */
export function activeBetween(changes, from, to) {
  const ids = new Set();
  let before = null;
  for (const change of changes || []) {
    if (change.at <= from) before = change.id;
    else if (change.at <= to && change.id) ids.add(change.id);
  }
  if (before) ids.add(before);
  return ids;
}

/** Whether the recorder saw `id` active at or before `at`. */
const seenActiveBy = (changes, id, at) =>
  (changes || []).some((change) => change.id === id && change.at <= at);

/** Panel and plane requests inside [from, to]. */
const pictureRequests = (log, from, to) =>
  (log || []).filter(
    (entry) =>
      (entry.kind === 'panel' || entry.kind === 'plane') &&
      entry.at >= from &&
      entry.at <= to,
  );

/**
 * Panel and plane requests, inside [from, to], for a camera that had been
 * active and was not active within `graceMs` either side of the request
 * (the recorder samples every 200 ms, and a request already on its way when
 * the patrol moved on is allowed): a camera that was left, or a stopped
 * patrol's camera, asked again.
 */
export function polledAfterLeaving(
  log,
  changes,
  { from = -Infinity, to = Infinity, graceMs = 1500 } = {},
) {
  return pictureRequests(log, from, to).filter(
    (entry) =>
      seenActiveBy(changes, entry.id, entry.at + graceMs) &&
      !activeBetween(changes, entry.at - graceMs, entry.at + graceMs).has(
        entry.id,
      ),
  );
}

/**
 * Panel and plane requests, inside [from, to], for a camera the recorder
 * never saw active up to `graceMs` after the request. Switching Cameras on
 * makes the layer's opening camera active for less than one 200 ms sample
 * before the patrol's first stop replaces it, and its plane asks one
 * picture; anything else here is a picture nobody looks at.
 */
export function polledNeverActive(
  log,
  changes,
  { from = -Infinity, to = Infinity, graceMs = 1500 } = {},
) {
  return pictureRequests(log, from, to).filter(
    (entry) => !seenActiveBy(changes, entry.id, entry.at + graceMs),
  );
}

/**
 * Whether requests for never-active cameras are only the opening camera's
 * of one Cameras switch-on: one camera, at most one plane and one panel
 * request, none later than `latest`.
 */
export function onlyOpeningCamera(entries, latest) {
  const list = entries || [];
  return (
    new Set(list.map((entry) => entry.id)).size <= 1 &&
    list.filter((entry) => entry.kind === 'plane').length <= 1 &&
    list.filter((entry) => entry.kind === 'panel').length <= 1 &&
    list.every((entry) => entry.at <= latest)
  );
}

async function main() {
  // The cameras that fail on purpose, from the pick of the hour the run
  // starts in, as the page's layer makes it (every fixture camera is a
  // still camera).
  const roles = patrolRoles(
    pickWorldCameras(
      sources.map((camera) => ({ ...camera, still: true })),
      { nowMs: Date.now(), count: 10, bench: 0 },
    ).tiles,
  );
  info('cameras that fail on purpose', {
    wallOffline: roles.wallOffline,
    panelOffline: roles.panelOffline,
  });
  /** Whether a camera request is answered with the offline card. */
  const answersOffline = (id, kind) =>
    id === roles.wallOffline || (id === roles.panelOffline && kind !== 'wall');
  let browser;
  let page;
  let startUrl = null;
  if (connectAddress) {
    const deadline = Date.now() + 60_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      ready = await fetch(`${connectAddress}/json/version`)
        .then((response) => response.ok)
        .catch(() => false);
      if (!ready) await sleep(1000);
    }
    if (!ready) {
      console.log(
        `[FAIL] no debugging endpoint at ${connectAddress} within 60 s`,
      );
      process.exit(1);
    }
    browser = await puppeteer.connect({
      browserURL: connectAddress,
      defaultViewport: null,
      protocolTimeout: 300_000,
    });
    const pages = await browser.pages();
    page = pages.find((candidate) => {
      try {
        const url = new URL(candidate.url());
        return (
          url.protocol === 'http:' &&
          Boolean(url.port) &&
          (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
        );
      } catch {
        return false;
      }
    });
    if (!page) {
      console.log(`[FAIL] no Mixantir window through ${connectAddress}`);
      browser.disconnect();
      process.exit(1);
    }
    startUrl = page.url();
    origin = new URL(startUrl).origin;
    await page.bringToFront();
  } else {
    browser = await puppeteer.launch({
      headless: true,
      protocolTimeout: 300_000,
      args: [
        '--no-sandbox',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        ...(process.platform === 'darwin'
          ? ['--use-angle=metal', '--enable-gpu']
          : ['--use-gl=angle', '--use-angle=swiftshader']),
      ],
    });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
  }

  const errors = [];
  const warnings = [];
  page.on('pageerror', (error) => errors.push(consoleEvidence(error.message)));
  // Each console line carries its source address (no query), so a failure
  // names who answered with an error. Keys are masked in both.
  const line = (message) =>
    consoleEvidence(message.text(), message.location?.()?.url);
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(line(message));
    else if (message.type() === 'warn' || message.type() === 'warning')
      warnings.push(line(message));
  });
  let documentLoads = 0;
  const cdp = await page.createCDPSession();
  await cdp.send('Page.enable');
  await cdp.send('Performance.enable').catch(() => {});
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (!frame.parentId) documentLoads++;
  });
  let reloaded = false;

  /**
   * What the tour's memory guard reads and decides (src/ui/cameraPatrol.js,
   * `memoryVerdict`): on the keyless globe `tiles` is null and the tour runs
   * as before; with a Cesium ion token it is the photoreal tile tree's size.
   */
  async function guardReading(label) {
    const reading = await page
      .evaluate(
        () =>
          window.__godsEyeView?.styleManager?._cameraPatrol?.memoryVerdict?.() ??
          null,
      )
      .catch(() => null);
    info(`memory guard ${label}`, reading);
    return reading;
  }

  /** JS heap after a forced collection, and the process tree when known. */
  async function memory(label) {
    await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
    await sleep(1000);
    const metrics = await cdp
      .send('Performance.getMetrics')
      .then(({ metrics: list }) =>
        Object.fromEntries(list.map(({ name, value }) => [name, value])),
      )
      .catch(() => ({}));
    const reading = {
      label,
      jsHeapUsedMb: metrics.JSHeapUsedSize
        ? Math.round(metrics.JSHeapUsedSize / 1048576)
        : null,
      jsHeapTotalMb: metrics.JSHeapTotalSize
        ? Math.round(metrics.JSHeapTotalSize / 1048576)
        : null,
      processTreeMb: processTreeMb(appPid),
    };
    info(`memory ${label}`, reading);
    return reading;
  }

  try {
    fs.mkdirSync(shots, { recursive: true });
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      let url;
      try {
        url = new URL(request.url());
      } catch {
        return void request.continue().catch(() => {});
      }
      if (url.origin !== origin) return void request.continue().catch(() => {});
      const json = (body, status = 200) =>
        request
          .respond({
            status,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify(body),
          })
          .catch(() => {});
      if (url.pathname === '/api/cctv/sources') {
        sourcesRequests++;
        return void json({ trimmedPacks: [], sources, packs, catalog });
      }
      if (url.pathname === '/api/cctv/health') {
        const now = Date.now();
        return void json({
          now,
          cameras: sources.map((camera) => ({
            id: camera.id,
            ...(camera.id === roles.wallOffline ||
            camera.id === roles.panelOffline
              ? offlineRow(now)
              : LIVE_ROW),
          })),
        });
      }
      if (url.pathname === '/api/cctv/status')
        return void json({ packs, budgets: [] });
      if (url.pathname.startsWith('/api/cctv/frame/')) {
        const id = decodeURIComponent(url.pathname.split('/').pop());
        const ts = Number(url.searchParams.get('ts'));
        const kind = url.searchParams.has('projTs')
          ? 'plane'
          : request.resourceType() === 'fetch'
            ? 'wall'
            : Math.abs(ts - Math.floor(Date.now() / PANEL_TICK_MS)) <= 1
              ? 'panel'
              : 'card';
        frameLog.push({
          id,
          kind,
          at: Date.now(),
          ts,
          lastGood: url.searchParams.get('lastGood') === '1',
        });
        const offline = answersOffline(id, kind);
        return void request
          .respond({
            status: 200,
            contentType: 'image/svg+xml',
            headers: {
              'Cache-Control': 'no-store',
              'X-CCTV-Source': offline ? 'synthetic' : 'upstream-image',
              'X-CCTV-Frame-State': offline ? 'offline' : 'live',
              ...(offline ? {} : { 'X-CCTV-Frame-Age-Ms': '2000' }),
            },
            body: svg(id, offline),
          })
          .catch(() => {});
      }
      if (url.pathname.startsWith('/api/cctv/media/'))
        return void json({ error: 'Live stream unavailable' }, 503);
      if (url.pathname === '/api/terrain/heights') {
        const points = (url.searchParams.get('points') || '')
          .split(';')
          .filter(Boolean);
        return void json({
          results: points.map((point) => {
            const [lon, lat] = point.split(',').map(Number);
            return { lon, lat, elevation: 0, geoid: 0, ellipsoid: 0 };
          }),
        });
      }
      if (url.pathname === '/api/openai/hud-summary')
        return void json({ summary: 'QA camera patrol' });
      void request.continue().catch(() => {});
    });

    await page.goto(`${origin}/?welcome=0&lang=en`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(
      () =>
        window.__godsEyeView?.styleManager &&
        window.__godsEyeView?.dataManager?.layers?.has('cctv') &&
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      { timeout: 90000 },
    );
    documentLoads = 1;
    await page.evaluate(() => {
      window.__qaCameraPatrolMark = true;
    });

    const until = (fn, timeout, arg) =>
      page.waitForFunction(fn, { timeout, polling: 100 }, arg).then(
        () => true,
        () => false,
      );
    const shot = (name) =>
      page
        .screenshot({ path: `${shots}/${name}.png` })
        .catch((error) =>
          console.log(
            `(screenshot ${name}: ${redact(error?.message || error)})`,
          ),
        );
    const pillText = () =>
      page.evaluate(
        () =>
          document.getElementById('camera-wall-open')?.textContent.trim() ??
          null,
      );
    const activeId = () =>
      page.evaluate(
        () =>
          window.__godsEyeView.dataManager.layers
            .get('cctv')
            .module.getUIState().activeCameraId ?? null,
      );

    // In-page recorder: active camera changes, eye distance to the active
    // camera, a loaded #cctv-frame of the active camera, the longest gap
    // between animation frames, and each toast as #toast shows it (its DOM
    // text; the page draws it upper case). The QA's own instrument; removed
    // at the end.
    await page.evaluate((cameras) => {
      const where = new Map(cameras.map((c) => [c.id, c]));
      const rec = {
        changes: [],
        feed: [],
        feedKey: '',
        toasts: [],
        toastShown: false,
        cancelled: [],
        eye: {},
        frameOk: {},
        maxFrameGapMs: 0,
        lastFrameAt: 0,
        measuringGap: false,
      };
      const R = 6371000;
      const rad = (d) => (d * Math.PI) / 180;
      const distance = (a, b) => {
        const dLat = rad(b.lat - a.lat);
        const dLon = rad(b.lon - a.lon);
        const h =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
      };
      let last = null;
      rec.timer = setInterval(() => {
        let id = null;
        try {
          id =
            window.__godsEyeView.dataManager.layers
              .get('cctv')
              .module.getUIState().activeCameraId ?? null;
        } catch {
          id = null;
        }
        if (id !== last) {
          rec.changes.push({ id, at: Date.now() });
          last = id;
        }
        // What the panel says of the active camera (#cctv-feed-note's
        // data-feed-state: the patrol's own reading, the store's feed),
        // each change.
        const word =
          document.getElementById('cctv-feed-note')?.dataset.feedState ?? '';
        if (`${id}|${word}` !== rec.feedKey) {
          rec.feed.push({ id, state: word, at: Date.now() });
          rec.feedKey = `${id}|${word}`;
        }
        const toast = document.getElementById('toast');
        const shown = Boolean(toast?.classList.contains('visible'));
        const text = toast?.textContent.trim() ?? '';
        if (
          shown &&
          text &&
          (!rec.toastShown || rec.toasts.at(-1)?.text !== text)
        )
          rec.toasts.push({ text, at: Date.now() });
        rec.toastShown = shown;
        // The load chip's LOAD CANCELLED (a layer switch-on that was
        // superseded), each time it appears.
        const chip = document.getElementById('global-loading-status');
        const cancelled = Boolean(
          chip && !chip.hidden && chip.dataset.state === 'cancelled',
        );
        if (cancelled && !rec.cancelledShown)
          rec.cancelled.push({ at: Date.now() });
        rec.cancelledShown = cancelled;
        if (!id) return;
        const camera = where.get(id);
        const c = window.__godsEyeView.viewer?.camera?.positionCartographic;
        if (camera && c) {
          const eye = {
            lat: (c.latitude * 180) / Math.PI,
            lon: (c.longitude * 180) / Math.PI,
          };
          const ground = distance(eye, camera);
          const metres = Math.hypot(ground, c.height || 0);
          rec.eye[id] = Math.min(rec.eye[id] ?? Infinity, metres);
        }
        const image = document.getElementById('cctv-frame');
        if (
          image?.dataset.cameraId === id &&
          image.complete &&
          image.naturalWidth > 0
        )
          rec.frameOk[id] = true;
      }, 200);
      const onFrame = (now) => {
        if (rec.measuringGap && rec.lastFrameAt)
          rec.maxFrameGapMs = Math.max(
            rec.maxFrameGapMs,
            now - rec.lastFrameAt,
          );
        rec.lastFrameAt = now;
        rec.raf = requestAnimationFrame(onFrame);
      };
      rec.raf = requestAnimationFrame(onFrame);
      window.__qaPatrolRec = rec;
    }, sources);
    const recorder = () =>
      page.evaluate(() => {
        const {
          changes,
          feed,
          toasts,
          cancelled,
          eye,
          frameOk,
          maxFrameGapMs,
        } = window.__qaPatrolRec;
        return {
          changes,
          feed,
          toasts,
          cancelled,
          eye,
          frameOk,
          maxFrameGapMs,
        };
      });
    // Where #toast stands now: shown, inside the window, and its own element
    // at its middle and both ends. It takes no pointer, so for this reading
    // only it is made to take one (restored in the same task, before paint).
    const toastPlace = () =>
      page.evaluate(() => {
        const toast = document.getElementById('toast');
        if (!toast?.classList.contains('visible')) return { shown: false };
        const r = toast.getBoundingClientRect();
        const inside =
          r.width > 0 &&
          r.left >= 0 &&
          r.top >= 0 &&
          r.right <= innerWidth &&
          r.bottom <= innerHeight;
        const before = toast.style.pointerEvents;
        toast.style.pointerEvents = 'auto';
        const covered = [0.08, 0.5, 0.92].filter((fx) => {
          const hit = document.elementFromPoint(
            r.left + r.width * fx,
            r.top + r.height * 0.5,
          );
          return !(hit && toast.contains(hit));
        });
        toast.style.pointerEvents = before;
        return {
          shown: true,
          inside,
          covered,
          box: [r.left, r.top, r.width, r.height].map(Math.round),
        };
      });

    // Starts a patrol the way a person does: the LIVE pill, then FOLLOW THE
    // SUN in the wall's header. Falls back to the shell's owner when the button
    // cannot be found, so the patrol's own checks still run.
    let followAt = 0;
    let toastAtStart = null;
    const startPatrol = async (label, toastShot = null) => {
      const pill = await until(
        () => Boolean(document.getElementById('camera-wall-open')),
        15000,
      );
      check(`${label}: the LIVE pill is present`, pill);
      let viaButton = false;
      if (pill) {
        await page.click('#camera-wall-open');
        viaButton = await until(
          () =>
            [...document.querySelectorAll('dialog[open] button')].some(
              (button) => /FOLLOW THE SUN/.test(button.textContent),
            ),
          10000,
        );
        if (viaButton) {
          // The tour leaves out what the wall already knows to be offline
          // (A1): FOLLOW THE SUN is pressed once every tile has its answer.
          const answered = await until(() => {
            const tiles = [
              ...document.querySelectorAll(
                '#camera-wall .camera-wall-tile[data-camera-id]',
              ),
            ];
            return (
              tiles.length > 0 &&
              tiles.every(
                (tile) =>
                  tile.dataset.state !== 'loading' &&
                  tile.dataset.state !== 'slow',
              )
            );
          }, 15000);
          const wallStates = await page.evaluate(() =>
            Object.fromEntries(
              [
                ...document.querySelectorAll(
                  '#camera-wall .camera-wall-tile[data-camera-id]',
                ),
              ].map((tile) => [tile.dataset.cameraId, tile.dataset.state]),
            ),
          );
          check(
            `${label}: the wall has answered every tile before FOLLOW THE SUN`,
            answered,
            wallStates,
          );
          // A reopened wall shows a kept picture older than the camera's
          // refresh time as its last frame (stale) until the new answer.
          check(
            `${label}: the wall shows the offline camera as offline and the other one with its picture`,
            wallStates[roles.wallOffline] === 'offline' &&
              ['live', 'stale'].includes(wallStates[roles.panelOffline]),
            wallStates,
          );
          followAt = Date.now();
          await page.evaluate(() => {
            [...document.querySelectorAll('dialog[open] button')]
              .find((button) => /FOLLOW THE SUN/.test(button.textContent))
              .click();
          });
          if (toastShot) {
            // The toast is up for 2 s; read and photograph it once it has
            // slid in (0.3 s).
            await sleep(500);
            toastAtStart = await toastPlace();
            await shot(toastShot);
          }
        }
      }
      check(`${label}: FOLLOW THE SUN is offered in the wall`, viaButton);
      if (!viaButton) {
        followAt = Date.now();
        const started = await page.evaluate(
          () =>
            window.__godsEyeView.styleManager._cameraPatrol?.start?.() ?? false,
        );
        if (!started) throw new Error('no way to start the patrol was found');
      }
      // A wall still open after the start is closed with its close button
      // (never Escape, which stops the patrol).
      await sleep(800);
      await page.evaluate(() => {
        document.querySelector('dialog[open] .ui-close-button')?.click();
      });
      return until(
        () =>
          /STOP/.test(
            document.getElementById('camera-wall-open')?.textContent || '',
          ),
        30000,
      );
    };

    // 1. At rest: the pill, no camera request. The screenshot waits for the
    //    loading cover to fade out (0.8 s, controls.css), as qa-camera-wall's.
    await until(() => {
      const cover = document.getElementById('loading-screen');
      return !cover || getComputedStyle(cover).visibility === 'hidden';
    }, 5000);
    await sleep(500);
    await shot('0-rest');
    check(
      '1. at rest: zero camera list requests before the patrol',
      sourcesRequests === 0,
      { sourcesRequests },
    );

    // 2. The expected order: the layer's world pick, read when it is on, kept
    //    to its daylight places as the patrol does (patrolStops). The pick is
    //    the same inside one UTC hour; a run across the hour is told.
    const before = connectAddress ? await memory('before the lap') : null;
    await guardReading('before the lap');
    await page.evaluate(() => {
      window.__qaPatrolRec.measuringGap = true;
    });
    const startedAt = Date.now();
    const startHour = Math.floor(startedAt / 3_600_000);
    const running = await startPatrol('2', '1-start-toast');
    const firstFollowAt = followAt;
    check('2. the pill reads STOP while the patrol runs', running, {
      pill: await pillText(),
    });
    const startToasts = (await recorder()).toasts;
    check(
      '2. the start toast says how to stop',
      toastSeen(startToasts, START_TOAST, firstFollowAt),
      startToasts,
    );
    check(
      '2. the toast is on screen and nothing covers it',
      toastAtStart?.shown === true &&
        toastAtStart.inside &&
        toastAtStart.covered.length === 0,
      toastAtStart,
    );
    const sampled = await page.evaluate(() => {
      const layer = window.__godsEyeView.dataManager.layers.get('cctv').module;
      if (typeof layer.worldSample !== 'function') return null;
      const sample = layer.worldSample({ count: 10, bench: 0, known: true });
      return {
        tiles: sample.tiles.map((tile) => ({
          id: tile.id,
          daylight: tile.daylight,
        })),
        known: Object.fromEntries(
          [...(sample.known ?? new Map())].map(([id, entry]) => [
            id,
            entry.picture,
          ]),
        ),
      };
    });
    const pick = sampled?.tiles ?? null;
    const expected = pick ? patrolStops(pick, [roles.wallOffline]) : null;
    info('expected stops', expected);
    if (!expected) throw new Error('the layer offers no worldSample()');
    // A1 in the page: the layer tells the tour what the wall found.
    check(
      '2. the wall told the tour: the offline camera without a picture, the other with one',
      sampled.known[roles.wallOffline] === false &&
        sampled.known[roles.panelOffline] === true,
      sampled.known,
    );
    const sameHour =
      JSON.stringify(patrolStops(pick)) === JSON.stringify(roles.plain);
    if (!sameHour)
      skip(
        '2. the offline camera is one of the stops a tour that knew nothing would take',
        'the pick changed since the run started (a new UTC hour)',
      );
    else
      check(
        '2. the offline camera is one of the stops a tour that knew nothing would take',
        patrolStops(pick).includes(roles.wallOffline),
        { plain: patrolStops(pick), wallOffline: roles.wallOffline },
      );

    // 3. One lap: wait for every stop, a screenshot at each.
    const lapDeadline = Date.now() + expected.length * 26_000 + 20_000;
    const shotFor = new Set();
    while (Date.now() < lapDeadline) {
      const id = await activeId();
      if (id && !shotFor.has(id)) {
        shotFor.add(id);
        await sleep(6000);
        await shot(`stop-${shotFor.size}-${id}`);
      }
      if (!/STOP/.test((await pillText()) || '')) break;
      await sleep(500);
    }
    const lapEndedAt = Date.now();
    const lap = await recorder();
    // FOLLOW THE SUN is pressed while the wall's own Cameras switch-on may
    // still run: the patrol joins it, so no load is cancelled.
    const cancelledLoads = lap.cancelled.filter(
      (entry) => entry.at >= firstFollowAt,
    );
    check(
      '2. starting from the wall cancels no Cameras load (no LOAD CANCELLED)',
      cancelledLoads.length === 0,
      cancelledLoads,
    );
    const stops = lap.changes.filter(
      (change) => change.id && change.at >= startedAt,
    );
    const order = stops.map((change) => change.id);
    if (Math.floor(lapEndedAt / 3_600_000) !== startHour)
      skip('3. stop order', 'the run crossed a UTC hour; the pick may differ');
    else
      check(
        '3. the cameras are activated in the expected order, once each',
        JSON.stringify(order) === JSON.stringify(expected),
        { order, expected },
      );
    check(
      '3. the camera the wall found offline is never flown to (A1)',
      !order.includes(roles.wallOffline),
      { order, wallOffline: roles.wallOffline },
    );
    const tooSoon = paceProblems(stops, [roles.panelOffline]);
    check(
      '3. activations are at least 15 s apart after a stop with a picture, at least 8 s after an offline stop',
      tooSoon.length === 0,
      tooSoon,
    );
    const cut = offlineCut(stops, lap.feed, roles.panelOffline);
    info(
      'the offline stop: ms it lasted, ms after its start the panel said offline',
      cut,
    );
    if (!cut)
      skip(
        '3. the offline stop is cut short',
        'it was not flown to or was the last stop',
      );
    else
      check(
        '3. the offline stop is left 5 s after the panel says offline, never before 8 s (A2)',
        offlineCutOk(cut),
        cut,
      );
    const far = order.filter((id) => !(lap.eye[id] <= EYE_MAX_M));
    check('3. the eye comes within 5 km of each camera', far.length === 0, {
      far,
      eye: lap.eye,
    });
    const noPicture = order.filter(
      (id) => id !== roles.panelOffline && !lap.frameOk[id],
    );
    check(
      '3. #cctv-frame is loaded at each live stop',
      noPicture.length === 0,
      {
        noPicture,
      },
    );
    const pillAfter = await pillText();
    check(
      '3. one lap, then it stops: the pill reads LIVE again',
      /LIVE/.test(pillAfter || '') && !/STOP/.test(pillAfter || ''),
      { pillAfter },
    );
    const lastId = await activeId();
    check('3. the last camera stays selected', lastId === order.at(-1), {
      lastId,
      last: order.at(-1),
    });
    info(
      'seconds at each stop (the last until the lap ended)',
      stops.map((change, index) => ({
        id: change.id,
        s: Number(
          (((stops[index + 1]?.at ?? lapEndedAt) - change.at) / 1000).toFixed(
            1,
          ),
        ),
      })),
    );
    await shot('lap-end');
    await sleep(30_000);
    const afterLap = await recorder();
    check(
      '3. it never loops: no change in the 30 s after the lap',
      afterLap.changes.length === lap.changes.length,
      afterLap.changes.slice(lap.changes.length),
    );
    // Switching Cameras on (the wall did, before the lap) makes the layer's
    // opening camera active for a moment (src/layers/cctv/lifecycle.js); its
    // plane may ask one picture just before the first stop replaces it.
    // That is the switch-on, judged apart from the cameras the patrol left.
    const firstStopAt = stops[0]?.at ?? firstFollowAt;
    const lapWindow = { from: firstFollowAt, to: Date.now() };
    const leftLap = polledAfterLeaving(frameLog, afterLap.changes, lapWindow);
    check(
      '3. a camera the patrol has left is not asked for its picture again',
      leftLap.length === 0,
      leftLap,
    );
    const neverLap = polledNeverActive(frameLog, afterLap.changes, lapWindow);
    if (neverLap.length)
      info('picture requests for a camera never seen active', neverLap);
    check(
      '3. no picture for a camera that was never active, beyond the opening camera of the Cameras switch-on',
      onlyOpeningCamera(neverLap, firstStopAt + 1000),
      neverLap,
    );
    info(
      'longest frame gap during the lap (ms)',
      Math.round(lap.maxFrameGapMs),
    );
    await page.evaluate(() => {
      window.__qaPatrolRec.measuringGap = false;
    });
    const afterLapMemory = connectAddress
      ? await memory('after the lap')
      : null;
    await guardReading('after the lap');

    // 4. A second patrol, stopped by a click on the globe.
    const again = await startPatrol('4');
    const secondFollowAt = followAt;
    check('4. a second patrol starts', again);
    const secondStart = Date.now();
    // A lap of two daylight stops has one change left after the start, so
    // the wait is for at most the stops left: the click must land while the
    // patrol still runs.
    await until(
      ({ since, needed }) =>
        window.__qaPatrolRec.changes.filter((c) => c.id && c.at >= since)
          .length >= needed,
      40_000,
      { since: secondStart, needed: Math.min(2, expected.length - 1) },
    );
    // The globe's own canvas (the one the patrol listens on), clicked where
    // no panel lies over it; the click usually lands while the third flight
    // is under way (in a lap of two, the second).
    const box = await page.evaluate(() => {
      const canvas =
        window.__godsEyeView.viewer?.scene?.canvas ??
        document.querySelector('#cesiumContainer canvas');
      const r = canvas?.getBoundingClientRect();
      if (!r) return null;
      const x = r.left + r.width * 0.5;
      const y = r.top + r.height * 0.62;
      return { x, y, onCanvas: document.elementFromPoint(x, y) === canvas };
    });
    if (!box) throw new Error('no globe canvas to click');
    check('4. the click point is on the globe canvas', box.onCanvas, box);
    const clickAt = Date.now();
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.up();
    await sleep(1000);
    const stoppedAt = (await recorder()).changes.length;
    const stoppedId = await activeId();
    const pillStopped = await pillText();
    check(
      '4. a click on the globe stops it: the pill reads LIVE',
      /LIVE/.test(pillStopped || '') && !/STOP/.test(pillStopped || ''),
      { pillStopped },
    );
    info(
      'active camera after the click (an empty click on the globe deselects, as it always has)',
      stoppedId,
    );
    // A flight under way at the click lands (3.5 s); then the globe must be
    // in view, not the sky.
    await sleep(3500);
    await shot('after-stop');
    const landed = await page.evaluate(() => {
      const viewer = window.__godsEyeView.viewer;
      const canvas = viewer?.scene?.canvas;
      const point = canvas
        ? viewer.camera.pickEllipsoid({
            x: canvas.clientWidth / 2,
            y: canvas.clientHeight / 2,
          })
        : null;
      return {
        centreSeesEarth: Boolean(point),
        heightM: Math.round(viewer?.camera?.positionCartographic?.height ?? -1),
      };
    });
    check(
      '4. after the stop the globe is in view (the screen centre sees the Earth)',
      landed.centreSeesEarth,
      landed,
    );
    await sleep(Math.max(0, clickAt + 41_000 - Date.now()));
    const later = await recorder();
    check(
      '4. no further camera change for 40 s after the click',
      later.changes.length === stoppedAt && (await activeId()) === stoppedId,
      later.changes.slice(stoppedAt),
    );
    const leftSecond = polledAfterLeaving(frameLog, later.changes, {
      from: secondFollowAt,
      to: Date.now(),
    });
    check(
      '4. after the stop no picture is asked for a camera that is not active',
      leftSecond.length === 0,
      leftSecond,
    );
    const neverSecond = polledNeverActive(frameLog, later.changes, {
      from: secondFollowAt,
      to: Date.now(),
    });
    check(
      '4. the second patrol (Cameras already on) asks no picture of a camera that was never active',
      neverSecond.length === 0,
      neverSecond,
    );

    // 4b. A third patrol, stopped by another navigation: the compass (north
    //     up) takes the camera through the shell's camera handoff, so the
    //     tour gives way at once and never flies on over it. The compass is
    //     not on the globe canvas, so only the handoff can stop the tour;
    //     without it the tour would move on within 25 s (8 to 13 s at an
    //     offline camera).
    const third = await startPatrol('4b');
    const thirdFollowAt = followAt;
    check('4b. a third patrol starts', third);
    // Its first stop (often active before the pill reads STOP, so counted
    // from the press of FOLLOW THE SUN): its flight lands (3.5 s) before the
    // compass is pressed, and the tour still has stops to fly to.
    await until(
      (since) =>
        window.__qaPatrolRec.changes.some((c) => c.id && c.at >= since),
      30_000,
      thirdFollowAt,
    );
    await sleep(4000);
    const compassId = await activeId();
    const compass = await page.evaluate(() => {
      const button = document.getElementById('north-up-view');
      const r = button?.getBoundingClientRect();
      if (!r || !(r.width > 0)) return null;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      return {
        x,
        y,
        onButton: Boolean(button.contains(document.elementFromPoint(x, y))),
      };
    });
    check(
      '4b. the compass is on screen and nothing covers it',
      compass?.onButton === true,
      compass,
    );
    const compassChanges = (await recorder()).changes.length;
    const compassAt = Date.now();
    if (compass?.onButton) await page.mouse.click(compass.x, compass.y);
    else
      await page.evaluate(() =>
        document.getElementById('north-up-view')?.click(),
      );
    await sleep(1000);
    const pillCompass = await pillText();
    check(
      '4b. the compass stops it: the pill reads LIVE',
      /LIVE/.test(pillCompass || '') && !/STOP/.test(pillCompass || ''),
      { pillCompass },
    );
    await sleep(Math.max(0, compassAt + 26_000 - Date.now()));
    await shot('after-compass');
    const afterCompass = await recorder();
    const flownOn = afterCompass.changes
      .slice(compassChanges)
      .filter((change) => change.id);
    check(
      '4b. no camera is activated for 26 s after the compass: the tour never flies on over it',
      flownOn.length === 0,
      flownOn,
    );
    info('active camera before and after the compass', {
      before: compassId,
      after: await activeId(),
    });
    const leftThird = polledAfterLeaving(frameLog, afterCompass.changes, {
      from: thirdFollowAt,
      to: Date.now(),
    });
    check(
      '4b. after the compass no picture is asked for a camera that is not active',
      leftThird.length === 0,
      leftThird,
    );

    // 5. Requests: per camera and kind, panel and plane pictures at most
    //    once per 10 s bucket (the address's ts; the first refresh after a
    //    selection comes at the next wall-clock boundary, so two requests may
    //    stand closer than 10 s across one, never inside one), every one of
    //    them asks for the last good picture; the camera list asked once.
    const repeats = sameBucketRepeats(frameLog);
    check(
      '5. panel and plane pictures of a camera: at most one request per 10 s bucket',
      repeats.length === 0,
      repeats,
    );
    const noLastGood = frameLog.filter(
      (entry) =>
        (entry.kind === 'panel' || entry.kind === 'plane') && !entry.lastGood,
    );
    check(
      '5. every panel and plane request asks for the last good picture (lastGood=1)',
      noLastGood.length === 0,
      noLastGood,
    );
    info(
      'frame requests by kind',
      frameLog.reduce(
        (sum, { kind }) => ({ ...sum, [kind]: (sum[kind] || 0) + 1 }),
        {},
      ),
    );
    check('5. /api/cctv/sources requested once', sourcesRequests === 1, {
      sourcesRequests,
    });

    // 6. The Mac app: memory after Cameras is switched off.
    if (connectAddress) {
      await page.evaluate(() =>
        window.__godsEyeView.dataManager.setEnabled('cctv', false, {
          origin: 'user',
        }),
      );
      await sleep(5000);
      const off = await memory('after Cameras off');
      info('memory summary', { before, afterLap: afterLapMemory, off });
    } else skip('6. app memory', 'only attached to the Mac app (--connect)');

    // 7. No console error, no reload.
    const marked = await page
      .evaluate(() => window.__qaCameraPatrolMark === true)
      .catch(() => false);
    if (documentLoads !== 1 || !marked) reloaded = true;
    check(
      '7. no console error or page error during the run',
      errors.length === 0,
      errors,
    );
    if (warnings.length) info('console warnings', warnings);
    if (reloaded)
      console.log(
        '[FAIL] the page reloaded during the run (another track saved a file?)',
      );
    else console.log('[PASS] 7. the page loaded exactly once');
  } catch (error) {
    failures++;
    console.log(
      `[FAIL] the run stopped: ${consoleEvidence(error?.message || error)}`,
    );
    if (documentLoads > 1) {
      reloaded = true;
      console.log(
        '[FAIL] the page reloaded during the run (another track saved a file?)',
      );
    }
  } finally {
    await page
      .evaluate(() => {
        const rec = window.__qaPatrolRec;
        if (rec) {
          clearInterval(rec.timer);
          cancelAnimationFrame(rec.raf);
          delete window.__qaPatrolRec;
        }
        window.__godsEyeView?.styleManager?._cameraPatrol?.stop?.('qa');
      })
      .catch(() => {});
    if (connectAddress) {
      await page.setRequestInterception(false).catch(() => {});
      if (startUrl)
        await page
          .goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
          .catch(() => {});
      browser.disconnect();
    } else await browser.close();
  }
  process.exitCode = reloaded ? 2 : failures ? 1 : 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
