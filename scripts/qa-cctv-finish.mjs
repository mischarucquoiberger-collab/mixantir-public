#!/usr/bin/env node
/**
 * The camera panel finish (T4) with controlled answers: every camera route is
 * answered in the page, so no camera provider is reached and no key is
 * needed. Checks that five KEY NOT SET notes fold into one summary row that
 * keeps every variable name in the list, that the CAMERA SOURCES shortcut
 * opens Provider Settings at its camera section with one status request,
 * that a catalog of 13,348 cameras reads with grouped digits, that the
 * bigger view (the camera theater, #cctv-theater) shows the panel's own
 * still, asks for nothing more and follows the panel's refresh, that Escape
 * closes it without folding the panel (with the focus in it or dropped on the
 * page), that Tab and Shift+Tab stay inside it, that save writes one PNG of the
 * shown picture at its own size without a request, that a save by keyboard
 * keeps focus on the save button and a second Enter writes a second PNG, that
 * an offline camera and live video get no tools, that a folded panel shows
 * none of it, that nothing lies over the bigger view's close button, the
 * notes and the bigger view in Arabic and at phone size (390x844, not when
 * attached to the app), and that the console stays clean.
 *
 * Never starts a server. Run against a stub dev server on a free port:
 *   env -u HOST PORT=4206 CCTV_PREFER_AUSTIN=0 CCTV_ONTARIO_ENABLED=0 npm run dev -- --strictPort
 *   QA_BASE_URL=http://localhost:4206 node scripts/qa-cctv-finish.mjs
 * or attached to the Mac app (started with GEV_DESKTOP_E2E=1 and a
 * --remote-debugging-port):
 *   node scripts/qa-cctv-finish.mjs --connect http://127.0.0.1:<debug port> \
 *     [--download-dir <the app's download folder>]
 * The app saves downloads to GEV_DESKTOP_DOWNLOAD_DIR, or under E2E to
 * <userData>/downloads; without --download-dir the save step is skipped there
 * (a save dialog could open). Options: --url <origin> (default QA_BASE_URL or
 * http://localhost:4173), --shots <dir> (default qa-shots/cctv-finish).
 * Exit code: 0 all passed (a [SKIP] is not a failure), 2 the page reloaded
 * during the run, 1 otherwise.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { redact } from './qa-browserEvidence.mjs';

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const connectAddress = option('--connect')?.replace(/\/+$/, '') || null;
const shots = option('--shots') || 'qa-shots/cctv-finish';
let origin = (
  option('--url') ||
  process.env.QA_BASE_URL ||
  'http://localhost:4173'
).replace(/\/+$/, '');
const downloadDir = path.resolve(
  option('--download-dir') ||
    (connectAddress ? '' : path.join(shots, 'downloads')),
);
const canSave = Boolean(option('--download-dir')) || !connectAddress;

const PANEL_TICK_MS = 10000;
const BIG_LIST_COUNT = 13348;

const fixture = (camera) => ({
  city: 'Austin',
  cityId: 'austin',
  provider: 'QA camera fixture',
  feedConfigured: true,
  pitchDeg: -18,
  fovDeg: 60,
  rangeM: 300,
  mountHeightM: 8,
  feedType: 'snapshot',
  ...camera,
});
const STILL = 'qa-still-a';
const OFFLINE = 'qa-still-off';
const VIDEO = 'qa-video-c';
const named = [
  fixture({
    id: STILL,
    name: 'QA Still A',
    lat: 30.2747,
    lon: -97.7403,
    headingDeg: 30,
  }),
  fixture({
    id: OFFLINE,
    name: 'QA Still Off',
    lat: 30.2672,
    lon: -97.7431,
    headingDeg: 200,
  }),
  fixture({
    id: VIDEO,
    name: 'QA Video C',
    lat: 30.2711,
    lon: -97.7362,
    headingDeg: 120,
    feedType: 'hls',
  }),
];
// The big list: the named three plus fillers spread over the world, far from
// Austin, so that the catalog counts 13,348.
const fillers = [];
for (let i = 0; fillers.length < BIG_LIST_COUNT - named.length; i++) {
  const lat = -55 + ((i * 7919) % 11000) / 100;
  const lon = -180 + ((i * 104729) % 36000) / 100;
  if (Math.abs(lat - 30.27) < 3 && Math.abs(lon + 97.74) < 3) continue;
  fillers.push(
    fixture({
      id: `qa-fill-${i}`,
      name: `QA Fill ${i}`,
      city: 'QA Fill',
      cityId: 'qa-fill',
      lat,
      lon,
      headingDeg: (i * 37) % 360,
    }),
  );
}
let bigList = false;
const sourcesOf = () => (bigList ? [...named, ...fillers] : named.slice());

// Five packs whose key is not set: variable names only, never a value.
const MISSING = [
  ['ottawa', 'Ottawa', 'OTTAWA_CAMERA_CERTIFICATE'],
  ['tfl', 'London TfL', 'TFL_APP_KEY'],
  ['wsdot', 'Washington State', 'WSDOT_API_KEY'],
  ['nc511', 'North Carolina 511', 'NC511_API_KEY'],
  ['idaho511', 'Idaho 511', 'IDAHO511_API_KEY'],
];
const packs = [
  ...MISSING.map(([pack, title, keyEnv]) => ({
    pack,
    title,
    state: 'key-missing',
    enabled: false,
    keyEnv,
    keyRequired: true,
    keySet: false,
    keyRejected: false,
    count: 0,
    available: 0,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: null,
    source: null,
    message: `Key not set: add ${keyEnv} to .env`,
  })),
  {
    pack: 'austin',
    title: 'Austin',
    state: 'ok',
    enabled: true,
    keyEnv: null,
    keyRequired: false,
    keySet: null,
    keyRejected: false,
    count: 3,
    available: 3,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: null,
    source: 'live',
    message: '',
  },
];
const catalogOf = () => ({
  version: bigList ? 'qa00000000000002' : 'qa00000000000001',
  count: sourcesOf().length,
  cap: BIG_LIST_COUNT,
  liveSources: true,
  generatedAt: Date.now(),
  ttlMs: 900000,
  refreshing: false,
});

const LIVE_ROW = Object.freeze({
  status: 'ok',
  sourceKind: 'snapshot',
  label: 'QA camera fixture',
  message: 'Upstream snapshot active',
  state: 'live',
  frameAgeMs: 2000,
  failures: 0,
});
const OFFLINE_ROW = Object.freeze({
  status: 'degraded',
  sourceKind: 'synthetic',
  label: 'QA camera fixture',
  message: 'Upstream unavailable',
  state: 'offline',
  failures: 3,
});
const VIDEO_ROW = Object.freeze({
  status: 'ok',
  sourceKind: 'live',
  label: 'QA camera fixture',
  message: 'Live HLS connected',
  state: 'live',
  failures: 0,
});
const rowOf = (id) =>
  id === OFFLINE ? OFFLINE_ROW : id === VIDEO ? VIDEO_ROW : LIVE_ROW;

// A new picture each time (the time is drawn into it), so a refresh changes
// the pixels.
const svg = (id) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${id === STILL ? '#16364d' : '#3d1f1f'}"/><path d="M0 260L640 130M240 0L420 360" stroke="#97acb7" stroke-width="26"/><text x="30" y="55" fill="white" font-size="30">${id.toUpperCase()} ${Date.now()}</text></svg>`;

/** The panel asks with the 10 s bucket; the plane adds projTs, cards use minutes. */
function isPanelRequest(url) {
  if (url.searchParams.has('projTs')) return false;
  const ts = Number(url.searchParams.get('ts'));
  return Math.abs(ts - Math.floor(Date.now() / PANEL_TICK_MS)) <= 1;
}

let failures = 0;
const check = (name, ok, detail) => {
  console.log(
    `[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
  );
  if (!ok) failures++;
};
const skip = (name, why) => console.log(`[SKIP] ${name} — ${why}`);
const info = (name, detail) =>
  console.log(`[INFO] ${name} ${JSON.stringify(detail)}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
page.on('pageerror', (error) => errors.push(redact(error.message)));
// Each entry names where it came from (for a failed resource: its address).
// Keys and tokens in either are masked before anything is kept or printed.
const consoleEntry = (message) => {
  const where = message.location()?.url;
  return redact(where ? `${message.text()} @ ${where}` : message.text());
};
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(consoleEntry(message));
  else if (message.type() === 'warn' || message.type() === 'warning')
    warnings.push(consoleEntry(message));
});
let documentLoads = 0;
let expectedLoads = 0;
const cdp = await page.createCDPSession();
await cdp.send('Page.enable');
cdp.on('Page.frameNavigated', ({ frame }) => {
  if (!frame.parentId) documentLoads++;
});
let reloaded = false;

// Every /api/cctv/ request the page makes, in order.
const requests = [];
const held = new Set();
// Media requests this script answered with its own 503 (the live video
// fixture's stream "unavailable"): Chrome logs a network line for each.
let mediaRefusals = 0;

const until = (fn, timeout, arg) =>
  page.waitForFunction(fn, { timeout, polling: 100 }, arg).then(
    () => true,
    () => false,
  );
const shot = (name) =>
  page
    .screenshot({ path: `${shots}/${name}.png` })
    .catch((error) =>
      console.log(`(screenshot ${name}: ${redact(error.message)})`),
    );
const layerCall = (method, ...args) =>
  page.evaluate(
    (name, values) => {
      const module = window.__godsEyeView.dataManager.layers.get('cctv').module;
      return module[name]?.(...values) ?? null;
    },
    method,
    args,
  );
// The panel holds exactly one picture element, whatever the tools do.
const imageCounts = [];
const sampleImages = async (step) => {
  const count = await page.evaluate(
    () => document.querySelectorAll('#cctv-panel img').length,
  );
  imageCounts.push({ step, count });
};
/** Whether an element is laid out and not hidden by any rule. */
const visibleIn = (selector) =>
  page.evaluate((query) => {
    const element = document.querySelector(query);
    if (!element) return false;
    if (element.getClientRects().length === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }, selector);
/**
 * The open bigger view (the camera theater) as laid out: its sheet's box,
 * whether the sheet fits the window and stands in its middle, and whether a
 * click at the CLOSE button's centre reaches it (nothing of the app, such as
 * the Stories note, lies over it).
 */
const bigViewLayout = () =>
  page.evaluate(() => {
    const card = document.getElementById('cctv-theater');
    const close = document.getElementById('cctv-theater-close');
    const rect = card?.getBoundingClientRect();
    const at = close?.getBoundingClientRect();
    const hit =
      at && at.width > 0
        ? document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)
        : null;
    return {
      card: rect
        ? {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
          }
        : null,
      fits: Boolean(
        rect &&
        rect.left >= -1 &&
        rect.top >= -1 &&
        rect.right <= innerWidth + 1 &&
        rect.bottom <= innerHeight + 1,
      ),
      // As far from the left edge as from the right one.
      centred: Boolean(
        rect && Math.abs(rect.left - (innerWidth - rect.right)) <= 2,
      ),
      closeOnTop: Boolean(hit && close.contains(hit)),
      closeCoveredBy:
        hit && !close?.contains(hit)
          ? hit.closest('[id]')?.id || hit.className || hit.tagName
          : null,
      storiesNote: document.getElementById('hPop') !== null,
      window: { width: innerWidth, height: innerHeight },
    };
  });

/** Load the app (fresh), open the camera panel and switch Cameras on. */
async function boot(query = '') {
  expectedLoads++;
  await page.goto(`${origin}/?welcome=0${query}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.styleManager?._cctvControls &&
      window.__godsEyeView?.dataManager?.layers?.has('cctv') &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 120000 },
  );
  await page.evaluate(() => {
    window.__qaCctvFinishMark = true;
  });
  const collapsed = await page.evaluate(() =>
    document.getElementById('cctv-panel')?.classList.contains('collapsed'),
  );
  if (collapsed)
    await page.$eval('[data-collapse-target="cctv-panel"]', (button) =>
      button.click(),
    );
  const enabled = await page.evaluate(() =>
    Boolean(window.__godsEyeView.dataManager.isEnabled?.('cctv')),
  );
  if (!enabled) await page.click('#cctv-enable-btn');
  const expected = sourcesOf().length;
  const listed = await until(
    (count) =>
      window.__godsEyeView.dataManager.layers.get('cctv').module.getUIState()
        ?.count === count,
    120000,
    expected,
  );
  if (!listed)
    throw new Error(`Cameras did not load the ${expected}-camera fixture list`);
}

try {
  fs.mkdirSync(shots, { recursive: true });
  // Files already in the download folder are left alone; the save is the
  // PNG that appears after the click.
  if (canSave) fs.mkdirSync(downloadDir, { recursive: true });
  if (!connectAddress) {
    const browserCdp = await browser.target().createCDPSession();
    await browserCdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: downloadDir,
      eventsEnabled: true,
    });
  }

  await page.setRequestInterception(true);
  page.on('request', (request) => {
    let url;
    try {
      url = new URL(request.url());
    } catch {
      return void request.continue().catch(() => {});
    }
    if (url.origin !== origin) return void request.continue().catch(() => {});
    const json = (body, status = 200, headers = {}) =>
      request
        .respond({
          status,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store', ...headers },
          body: JSON.stringify(body),
        })
        .catch(() => {});
    // As scripts/qa-cctv-states.mjs: no terrain or summary provider either.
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
      return void json({ summary: 'QA camera panel finish' });
    if (!url.pathname.startsWith('/api/cctv/'))
      return void request.continue().catch(() => {});
    requests.push({
      at: Date.now(),
      path: url.pathname,
      search: redact(url.search),
      panel: url.pathname.startsWith('/api/cctv/frame/')
        ? isPanelRequest(url)
        : false,
      plane: url.searchParams.has('projTs'),
      ts: url.searchParams.get('ts'),
    });
    if (url.pathname === '/api/cctv/sources')
      return void json({
        trimmedPacks: [],
        sources: sourcesOf(),
        packs,
        catalog: catalogOf(),
      });
    if (url.pathname === '/api/cctv/health') {
      const now = Date.now();
      return void json({
        now,
        cameras: named.map((camera) => ({
          id: camera.id,
          ...rowOf(camera.id),
          ...(camera.id === OFFLINE ? { nextRetryAt: now + 40000 } : {}),
        })),
      });
    }
    if (url.pathname === '/api/cctv/status')
      return void json({ packs, budgets: [], now: Date.now() });
    if (url.pathname.startsWith('/api/cctv/frame/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      return void request
        .respond({
          status: 200,
          contentType: 'image/svg+xml',
          headers: {
            'Cache-Control': 'no-store',
            'X-CCTV-Frame-State': id === OFFLINE ? 'offline' : 'live',
            'X-CCTV-Frame-Age-Ms': '2000',
          },
          body: svg(id),
        })
        .catch(() => {});
    }
    if (url.pathname.startsWith('/api/cctv/media/')) {
      // Held: the live video camera stays CONNECTING while it is checked.
      held.add(() => {
        mediaRefusals++;
        return json({ error: 'Live stream unavailable' }, 503, {
          'Retry-After': '2',
        });
      });
      return;
    }
    // Any other camera route (calibrations and the like) is the server's.
    return void request.continue().catch(() => {});
  });

  await boot();

  // 1. Five missing keys: one summary row, five notes in the DOM, hidden.
  await until(
    () => document.getElementById('cctv-pack-notes-fold') !== null,
    15000,
  );
  const folded = await page.evaluate(() => {
    const list = document.getElementById('cctv-pack-notes');
    const items = list ? [...list.querySelectorAll('li')] : [];
    const meta = document.getElementById('cctv-meta');
    const enable = document.getElementById('cctv-enable-btn');
    return {
      rows: document.querySelectorAll('#cctv-pack-notes-fold').length,
      label:
        document
          .querySelector('#cctv-pack-notes-toggle .cctv-pack-notes-fold__label')
          ?.textContent.trim() ?? null,
      expanded:
        document
          .getElementById('cctv-pack-notes-toggle')
          ?.getAttribute('aria-expanded') ?? null,
      items: items.length,
      visibleItems: items.filter((li) => li.getClientRects().length > 0).length,
      text: list?.textContent.replace(/\s+/g, ' ').trim() ?? '',
      gapPx:
        meta && enable
          ? Math.round(
              enable.getBoundingClientRect().top -
                meta.getBoundingClientRect().bottom,
            )
          : null,
    };
  });
  await shot('1-folded');
  check(
    '1. five KEY NOT SET notes fold into one summary row, every variable name kept',
    folded.rows === 1 &&
      folded.label === 'KEY NOT SET · 5 SOURCES' &&
      folded.expanded === 'false' &&
      folded.items === 5 &&
      folded.visibleItems === 0 &&
      MISSING.every(([, , keyEnv]) => folded.text.includes(keyEnv)) &&
      folded.gapPx !== null &&
      folded.gapPx < 60,
    folded,
  );
  await page.click('#cctv-pack-notes-toggle');
  const opened = await until(
    () =>
      [...document.querySelectorAll('#cctv-pack-notes li')].filter(
        (li) => li.getClientRects().length > 0,
      ).length === 5,
    5000,
  );
  // Let the chevron finish its turn before the picture is taken.
  await sleep(400);
  await shot('1-opened');
  check('1. a click shows the five notes', opened, {
    expanded: await page.evaluate(() =>
      document
        .getElementById('cctv-pack-notes-toggle')
        ?.getAttribute('aria-expanded'),
    ),
  });
  await sampleImages('1');

  // 2. CAMERA SOURCES opens Provider Settings at its camera section.
  const hasShortcut = await until(
    () => document.getElementById('cctv-pack-notes-sources') !== null,
    15000,
  );
  if (!hasShortcut)
    skip(
      '2. CAMERA SOURCES opens the camera section',
      'no Provider Settings on this server (it is dev-only)',
    );
  else {
    const before = requests.filter((r) => r.path === '/api/cctv/status').length;
    await page.click('#cctv-pack-notes-sources');
    const shown = await until(() => {
      const setup = document.getElementById('key-setup');
      const section = document.querySelector('[data-key-setup-cameras]');
      return (
        setup &&
        !setup.hidden &&
        setup.classList.contains('visible') &&
        section?.dataset.open === 'true'
      );
    }, 10000);
    await sleep(1500);
    const statusRequests =
      requests.filter((r) => r.path === '/api/cctv/status').length - before;
    // The section is where the reader looks: its top inside the window and
    // inside the dialog's visible part, its toggle holding the focus.
    const inView = await page.evaluate(() => {
      const setup = document.getElementById('key-setup');
      const section = document.querySelector('[data-key-setup-cameras]');
      const toggle = section?.querySelector('[data-key-setup-cameras-toggle]');
      const rect = toggle?.getBoundingClientRect();
      const box = setup?.getBoundingClientRect();
      const hit = rect
        ? document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          )
        : null;
      return {
        toggleTop: rect ? Math.round(rect.top) : null,
        dialog: box
          ? { top: Math.round(box.top), bottom: Math.round(box.bottom) }
          : null,
        onScreen: Boolean(
          rect &&
          box &&
          rect.top >= Math.max(0, box.top) &&
          rect.bottom <= Math.min(innerHeight, box.bottom),
        ),
        reachable: Boolean(hit && toggle.contains(hit)),
        focused: document.activeElement === toggle,
      };
    });
    await shot('2-camera-sources');
    check(
      '2. CAMERA SOURCES opens Provider Settings with its camera section open and one status request',
      shown && statusRequests === 1,
      { shown, statusRequests },
    );
    check(
      '2. the camera section is in view, its toggle focused',
      inView.onScreen && inView.reachable && inView.focused,
      inView,
    );
    // Close it again (its own Escape).
    await page.keyboard.press('Escape');
    await until(
      () =>
        !document.getElementById('key-setup')?.classList.contains('visible'),
      5000,
    );
  }

  // 4. The bigger view of a shown still.
  await layerCall('selectCamera', STILL);
  const still = await until(
    (id) =>
      document.getElementById('cctv-frame')?.dataset.cameraId === id &&
      document
        .getElementById('cctv-frame-wrap')
        ?.classList.contains('has-frame') &&
      document.getElementById('cctv-frame-big-btn') !== null,
    30000,
    STILL,
  );
  check('4. a shown still has the two picture tools', still, {
    big: await visibleIn('#cctv-frame-big-btn'),
    save: await visibleIn('#cctv-frame-save-btn'),
  });
  await sampleImages('4-still');
  await shot('4-picture-tools');
  const framesOf = (from, to) =>
    requests.filter(
      (r) => r.path.startsWith('/api/cctv/frame/') && r.at >= from && r.at < to,
    );
  // The panel's own refresh, measured with the view closed.
  const baseFrom = Date.now();
  await sleep(12000);
  const baseline = framesOf(baseFrom, Date.now());
  await page.click('#cctv-frame-big-btn');
  const openFrom = Date.now();
  const popupShown = await until(
    () => document.getElementById('cctv-theater')?.open === true,
    5000,
  );
  await sleep(500);
  // The theater shows the panel's own still (the same #cctv-frame, moved into
  // its stage): its picture, drawn small, is what was shown.
  const hashCanvas = () =>
    page.evaluate(() => {
      const image = document.querySelector('#cctv-theater #cctv-frame');
      if (!image?.complete || !image.naturalWidth) return null;
      // Read through a fresh small canvas made for reading.
      const probe = document.createElement('canvas');
      probe.width = 160;
      probe.height = 90;
      const context = probe.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, probe.width, probe.height);
      const data = context.getImageData(0, 0, probe.width, probe.height).data;
      let hash = 0;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) {
        hash = (hash * 31 + data[i] + data[i + 1] * 7 + data[i + 2] * 13) | 0;
        if (data[i] || data[i + 1] || data[i + 2]) lit++;
      }
      probe.width = 0;
      return {
        hash,
        lit,
        width: image.naturalWidth,
        height: image.naturalHeight,
      };
    });
  const big = await page.evaluate(() => {
    const box = document.getElementById('cctv-theater');
    const id = (name) => document.getElementById(name);
    return {
      width: box ? Math.round(box.getBoundingClientRect().width) : 0,
      name: id('cctv-theater-title')?.textContent.trim() ?? '',
      badge: id('cctv-theater-badge')?.textContent.trim() ?? '',
      // One picture: the panel's own <img>, moved in, never a copy.
      images: box ? box.querySelectorAll('img').length : -1,
      ownStill: box?.querySelector('img') === id('cctv-frame'),
      stills: document.querySelectorAll('#cctv-frame').length,
      focus: document.activeElement?.closest?.('#cctv-theater') !== null,
    };
  });
  const painted = await hashCanvas();
  const bigLayout = await bigViewLayout();
  await shot('4-bigger-view');
  check(
    "4. the bigger view is the theater with the panel's own still, at least 900 px wide, with the camera name and badge",
    popupShown &&
      big.width >= 900 &&
      big.name === 'QA Still A' &&
      big.badge.length > 0 &&
      big.images === 1 &&
      big.ownStill &&
      big.stills === 1 &&
      Boolean(painted?.lit),
    { big, painted },
  );
  check(
    '4. the bigger view fits the window, centred, and nothing lies over its close button',
    bigLayout.fits && bigLayout.centred && bigLayout.closeOnTop,
    bigLayout,
  );
  info('4. Stories first-run note on screen while the view was open', {
    storiesNote: bigLayout.storiesNote,
  });
  await sampleImages('4-open');
  // The view's 12 s: no request beyond the panel's own refresh.
  const srcBefore = await page.evaluate(() =>
    document.getElementById('cctv-frame')?.getAttribute('src'),
  );
  await sleep(12000);
  const during = framesOf(openFrom, Date.now());
  const panelTs = during.filter((r) => r.panel).map((r) => r.ts);
  check(
    '4. the open view asks for no picture beyond the panel refresh in 12 s',
    during.length <= baseline.length + 1 &&
      new Set(panelTs).size === panelTs.length,
    {
      baseline: baseline.length,
      during: during.length,
      panelTs,
      planeDuring: during.filter((r) => r.plane).length,
    },
  );
  const refreshed = await until(
    (src) => document.getElementById('cctv-frame')?.getAttribute('src') !== src,
    20000,
    srcBefore,
  );
  await sleep(1000);
  const repainted = await hashCanvas();
  await shot('4-bigger-view-refreshed');
  check(
    "4. after the panel's next picture the theater shows it",
    refreshed && repainted !== null && repainted.hash !== painted?.hash,
    { refreshed, painted, repainted },
  );
  await page.keyboard.press('Escape');
  const escaped = await until(
    () =>
      document.getElementById('cctv-theater') === null &&
      !document.getElementById('cctv-panel')?.classList.contains('collapsed'),
    3000,
  );
  check('4. Escape closes the view and the panel stays open', escaped, {
    focusWasInView: big.focus,
  });
  // Escape with the focus dropped on the page, outside the dialog (the
  // panel's own button is in the theater's stage then, and hidden).
  await page.click('#cctv-frame-big-btn');
  await until(
    () => document.getElementById('cctv-theater')?.open === true,
    5000,
  );
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Escape');
  const escapedInside = await until(
    () =>
      document.getElementById('cctv-theater') === null &&
      !document.getElementById('cctv-panel')?.classList.contains('collapsed'),
    3000,
  );
  await shot('4-after-escape');
  check(
    '4. Escape with the focus outside the dialog closes the view, not the panel',
    escapedInside,
  );
  // Keyboard only: Tab and Shift+Tab go round the theater's own controls,
  // never out (break-it 2026-11-23: one Tab reached the covered page
  // controls). The focus starts on CLOSE.
  await page.focus('#cctv-frame-big-btn');
  await page.keyboard.press('Enter');
  const keyOpened = await until(
    () =>
      document.activeElement === document.getElementById('cctv-theater-close'),
    5000,
  );
  const focusOnClose = () =>
    page.evaluate(() => {
      const theater = document.getElementById('cctv-theater');
      const el = document.activeElement;
      return theater !== null && el !== theater && theater.contains(el)
        ? 'inside'
        : `${el?.tagName ?? 'none'}#${el?.id ?? ''}`;
    });
  const tabStops = [];
  for (let i = 0; i < 11; i++) {
    const shift = i >= 8;
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    if (shift) await page.keyboard.up('Shift');
    tabStops.push(`${shift ? 'Shift+Tab' : 'Tab'} ${await focusOnClose()}`);
  }
  const modal = await page.evaluate(
    () => document.getElementById('cctv-theater')?.matches(':modal') === true,
  );
  check(
    '4. keyboard: eight Tabs and three Shift+Tabs stay inside the modal theater',
    keyOpened && modal && tabStops.every((stop) => stop.endsWith(' inside')),
    { keyOpened, modal, tabStops },
  );
  await page.keyboard.press('Escape');
  await until(() => document.getElementById('cctv-theater') === null, 3000);
  await sampleImages('4-closed');

  // 5. Save as PNG.
  if (!canSave)
    skip(
      '5. save writes one PNG of the shown picture',
      'attached to the app without --download-dir',
    );
  else {
    const picture = await page.evaluate(() => {
      const image = document.getElementById('cctv-frame');
      return {
        width: image?.naturalWidth ?? 0,
        height: image?.naturalHeight ?? 0,
        loadedAt:
          window.__godsEyeView.styleManager._cctvControls?._frame?.loadedAt ??
          0,
      };
    });
    const pad = (n) => String(n).padStart(2, '0');
    const at = new Date(picture.loadedAt || Date.now());
    const expectedName = `Austin - QA Still A - ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}.png`;
    const pngsNow = () =>
      fs.readdirSync(downloadDir).filter((name) => name.endsWith('.png'));
    const existing = new Set(pngsNow());
    const clickAt = Date.now();
    await page.click('#cctv-frame-save-btn');
    let file = null;
    const deadline = Date.now() + 15000;
    while (!file && Date.now() < deadline) {
      const pngs = pngsNow().filter((name) => !existing.has(name));
      if (pngs.length) file = pngs;
      else await sleep(100);
    }
    // A second file in the next second would be a second save.
    if (file) {
      await sleep(1000);
      file = pngsNow().filter((name) => !existing.has(name));
    }
    const fileAt = Date.now();
    const between = requests.filter((r) => r.at >= clickAt && r.at <= fileAt);
    // A regular poll can fall in the window by chance; the save itself asks
    // for nothing, so only a request for the saved picture or for anything
    // other than the panel's polls counts against it.
    const caused = between.filter(
      (r) =>
        !(
          r.path === '/api/cctv/health' ||
          (r.path.startsWith('/api/cctv/frame/') && (r.plane || r.panel))
        ),
    );
    let png = null;
    if (file?.length === 1) {
      const bytes = fs.readFileSync(path.join(downloadDir, file[0]));
      png = {
        name: file[0],
        signature: bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
        width: bytes.readUInt32BE(16),
        height: bytes.readUInt32BE(20),
      };
    }
    info('5. requests between the click and the file', between);
    check(
      '5. save writes one PNG of the shown picture at its own size, asking for nothing',
      file?.length === 1 &&
        png.signature &&
        png.width === picture.width &&
        png.height === picture.height &&
        /^Austin - QA Still A - \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/.test(
          png.name,
        ) &&
        caused.length === 0,
      { files: file, png, picture, expectedName, caused },
    );
    if (png && png.name !== expectedName)
      info('5. name differs from the picture loaded before the click', {
        expectedName,
        got: png.name,
      });
    // Keyboard only: the save keeps focus on its button, and a second Enter
    // saves again (break-it 2026-11-23: focus fell to the page body). Each
    // Enter waits for the panel's next picture: a save of the same picture
    // has the same file name, and Chrome's download folder then keeps one.
    const nextPicture = async () => {
      const src = await page.evaluate(() =>
        document.getElementById('cctv-frame')?.getAttribute('src'),
      );
      return until(
        (from) =>
          document.getElementById('cctv-frame')?.getAttribute('src') !== from &&
          document.getElementById('cctv-frame')?.complete,
        20000,
        src,
      );
    };
    const before = new Set(pngsNow());
    const newPngs = async (count) => {
      let found = [];
      const deadline = Date.now() + 15000;
      while (found.length < count && Date.now() < deadline) {
        found = pngsNow().filter((name) => !before.has(name));
        if (found.length < count) await sleep(100);
      }
      return found;
    };
    const onSave = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el?.id === 'cctv-frame-save-btn'
          ? 'save'
          : `${el?.tagName ?? 'none'}#${el?.id ?? ''}`;
      });
    const fresh = [await nextPicture()];
    await page.focus('#cctv-frame-save-btn');
    await page.keyboard.press('Enter');
    const pressedAt = Date.now();
    const focusAt = [];
    for (const ms of [0, 30, 500, 1500]) {
      const wait = pressedAt + ms - Date.now();
      if (wait > 0) await sleep(wait);
      focusAt.push(`${ms} ms ${await onSave()}`);
    }
    const firstFiles = await newPngs(1);
    fresh.push(await nextPicture());
    const focusBefore = await onSave();
    await page.keyboard.press('Enter');
    const keyFiles = await newPngs(2);
    const focusAfter = await onSave();
    check(
      '5. keyboard: focus stays on the save button through a save, and a second Enter writes a second PNG',
      focusAt.every((stop) => stop.endsWith(' save')) &&
        focusBefore === 'save' &&
        focusAfter === 'save' &&
        firstFiles.length === 1 &&
        keyFiles.length === 2,
      { fresh, focusAt, focusBefore, focusAfter, files: keyFiles },
    );
  }
  await sampleImages('5');

  // 6. An offline camera and live video get no tools.
  await layerCall('selectCamera', OFFLINE);
  const offline = await until(
    (id) =>
      document.getElementById('cctv-frame')?.dataset.cameraId === id &&
      document.getElementById('cctv-frame-wrap')?.dataset.feedState ===
        'offline',
    30000,
    OFFLINE,
  );
  const offlineTools = await page.evaluate(() => ({
    big: document.getElementById('cctv-frame-big-btn') !== null,
    save: document.getElementById('cctv-frame-save-btn') !== null,
  }));
  await shot('6-offline');
  check(
    '6. an offline camera has no picture tools',
    offline && !offlineTools.big && !offlineTools.save,
    { offline, offlineTools },
  );
  await sampleImages('6-offline');
  await layerCall('selectCamera', VIDEO);
  const connecting = await until(
    () =>
      document.getElementById('cctv-source-badge')?.textContent.trim() ===
        'LIVE · CONNECTING' && !document.getElementById('cctv-video')?.hidden,
    10000,
  );
  const videoTools = await page.evaluate(() => ({
    big: document.getElementById('cctv-frame-big-btn') !== null,
    save: document.getElementById('cctv-frame-save-btn') !== null,
  }));
  await shot('6-live-video');
  check(
    '6. live video has no picture tools',
    connecting && !videoTools.big && !videoTools.save,
    { connecting, videoTools },
  );
  await sampleImages('6-video');
  await Promise.all([...held].map((respond) => respond()));
  held.clear();

  // 7. A folded panel shows none of it.
  await layerCall('selectCamera', STILL);
  await until(
    () => document.getElementById('cctv-frame-big-btn') !== null,
    30000,
  );
  await page.$eval('[data-collapse-target="cctv-panel"]', (button) =>
    button.click(),
  );
  await until(
    () =>
      document.getElementById('cctv-panel')?.classList.contains('collapsed'),
    5000,
  );
  await sleep(500);
  const hidden = {
    fold: await visibleIn('#cctv-pack-notes-fold'),
    big: await visibleIn('#cctv-frame-big-btn'),
    save: await visibleIn('#cctv-frame-save-btn'),
    view: await visibleIn('#cctv-theater'),
  };
  await shot('7-panel-folded');
  check(
    '7. a folded panel shows no summary row and no picture tools',
    !hidden.fold && !hidden.big && !hidden.save && !hidden.view,
    hidden,
  );
  await page.$eval('[data-collapse-target="cctv-panel"]', (button) =>
    button.click(),
  );
  await sampleImages('7');

  const marked = await page
    .evaluate(() => window.__qaCctvFinishMark === true)
    .catch(() => false);
  if (documentLoads !== expectedLoads || !marked) reloaded = true;

  // 3. A catalog of 13,348 cameras reads with grouped digits.
  bigList = true;
  await boot();
  await layerCall('focusCamera', STILL, 0);
  await sleep(1500);
  await layerCall('deactivateActiveCamera');
  const grouped = await until(
    () =>
      /^\d{1,3}(,\d{3})+ cameras loaded/.test(
        document.getElementById('cctv-meta')?.textContent.trim() || '',
      ),
    20000,
  );
  const counts = await page.evaluate(() => {
    const select = document.getElementById('cctv-camera-select');
    const options = select ? [...select.options] : [];
    const note = options.find(
      (option) => option.dataset.cctvOutside !== undefined,
    );
    return {
      meta: document.getElementById('cctv-meta')?.textContent.trim() ?? '',
      note: note?.textContent.trim() ?? '',
    };
  });
  await shot('3-grouped-counts');
  check(
    '3. the meta line reads 13,348 cameras with grouped digits',
    grouped && counts.meta.startsWith('13,348 cameras loaded'),
    counts,
  );
  if (!counts.note)
    skip(
      "3. the picker's closing line groups its digits",
      'no camera is left outside this view',
    );
  else
    check(
      "3. the picker's closing line groups its digits",
      /^\d{1,3}(,\d{3})+ more cameras? outside this view/.test(counts.note) ||
        /^\d{1,3} more cameras? outside this view/.test(counts.note),
      counts,
    );
  await sampleImages('3');
  const markedBig = await page
    .evaluate(() => window.__qaCctvFinishMark === true)
    .catch(() => false);
  if (documentLoads !== expectedLoads || !markedBig) reloaded = true;

  // The panel kept one picture element throughout.
  check(
    '6. the camera panel holds exactly one <img> throughout',
    imageCounts.every((sample) => sample.count === 1),
    imageCounts,
  );

  // 7. Arabic: one screenshot of the folded notes and a still (small list).
  bigList = false;
  await boot('&lang=ar');
  await layerCall('selectCamera', STILL);
  await until(
    () => document.getElementById('cctv-frame-big-btn') !== null,
    30000,
  );
  await shot('7-lang-ar');
  const arabic = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    fold: document.getElementById('cctv-pack-notes-fold') !== null,
    tools: document.getElementById('cctv-frame-big-btn') !== null,
  }));
  check(
    '7. ?lang=ar shows the summary row and the tools right to left',
    arabic.dir === 'rtl' && arabic.fold && arabic.tools,
    arabic,
  );
  // Arabic: the notes opened, then the bigger view.
  await page.click('#cctv-pack-notes-toggle');
  const arabicOpened = await until(
    () =>
      [...document.querySelectorAll('#cctv-pack-notes li')].filter(
        (li) => li.getClientRects().length > 0,
      ).length === 5,
    5000,
  );
  await sleep(400);
  await shot('7-lang-ar-opened');
  check('7. ?lang=ar: a click shows the five notes', arabicOpened);
  await page.click('#cctv-pack-notes-toggle');
  await page.click('#cctv-frame-big-btn');
  const arabicBig = await until(
    () => document.getElementById('cctv-theater')?.open === true,
    5000,
  );
  await sleep(500);
  const arabicLayout = await bigViewLayout();
  await shot('7-lang-ar-bigger-view');
  check(
    '7. ?lang=ar: the bigger view opens, fits the window, centred, its close button free',
    arabicBig &&
      arabicLayout.fits &&
      arabicLayout.centred &&
      arabicLayout.closeOnTop,
    arabicLayout,
  );
  await page.keyboard.press('Escape');
  check(
    '7. ?lang=ar: Escape closes the view and the panel stays open',
    await until(
      () =>
        document.getElementById('cctv-theater') === null &&
        !document.getElementById('cctv-panel')?.classList.contains('collapsed'),
      3000,
    ),
  );

  // 8. Phone size (390 x 844), in English: the Cameras sheet with the summary
  // row and the tools, then the bigger view. Not attached to the app:
  // emulating a phone there would change the owner's window.
  if (connectAddress)
    skip('8. phone size 390x844', 'attached to the app (window left as is)');
  else {
    const markedArabic = await page
      .evaluate(() => window.__qaCctvFinishMark === true)
      .catch(() => false);
    if (documentLoads !== expectedLoads || !markedArabic) reloaded = true;
    await boot();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await sleep(800);
    // A fresh profile shows the Stories first-run note over the sheet; a
    // person answers it before using the panel, so the run does too.
    const storiesNote = await page.evaluate(() => {
      const button = document.querySelector('#hPop .tbtn:not(.solid)');
      button?.click();
      return Boolean(button);
    });
    info('8. Stories first-run note answered with "Not now"', { storiesNote });
    await page.click('#mobile-tab-bar [data-mobile-sheet="cameras"]');
    await layerCall('selectCamera', STILL);
    await until(
      () =>
        document.getElementById('cctv-frame-big-btn')?.getClientRects().length >
        0,
      10000,
    );
    await page.evaluate(() =>
      document
        .getElementById('cctv-frame-wrap')
        ?.scrollIntoView({ block: 'start' }),
    );
    await sleep(500);
    const phone = await page.evaluate(() => {
      const box = (id) => {
        const element = document.getElementById(id);
        const rect = element?.getBoundingClientRect();
        return rect && element.getClientRects().length > 0
          ? {
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
            }
          : null;
      };
      const inside = (inner, outer) =>
        Boolean(
          inner &&
          outer &&
          inner.left >= outer.left &&
          inner.right <= outer.right &&
          inner.top >= outer.top &&
          inner.bottom <= outer.bottom,
        );
      const view = {
        left: 0,
        right: innerWidth,
        top: 0,
        bottom: innerHeight,
      };
      const wrap = box('cctv-frame-wrap');
      const rows = {
        fold: box('cctv-pack-notes-fold'),
        toggle: box('cctv-pack-notes-toggle'),
        sources: box('cctv-pack-notes-sources'),
        big: box('cctv-frame-big-btn'),
        save: box('cctv-frame-save-btn'),
      };
      return {
        sheet: document.body.classList.contains('mobile-shell'),
        rows,
        toolsInFrame: inside(rows.big, wrap) && inside(rows.save, wrap),
        foldInWindow:
          Boolean(rows.fold) &&
          rows.fold.left >= 0 &&
          rows.fold.right <= innerWidth &&
          inside(rows.toggle, rows.fold) &&
          inside(rows.sources, rows.fold),
        toolsInWindow: inside(rows.big, view) && inside(rows.save, view),
        scrollWidth: document.documentElement.scrollWidth,
        width: innerWidth,
      };
    });
    await shot('8-phone-panel');
    check(
      '8. phone: summary row and the two tools fit the sheet, no sideways scroll',
      phone.sheet &&
        phone.toolsInFrame &&
        phone.toolsInWindow &&
        phone.foldInWindow &&
        phone.scrollWidth <= phone.width,
      phone,
    );
    await page.click('#cctv-frame-big-btn');
    const phoneBig = await until(
      () => document.getElementById('cctv-theater')?.open === true,
      5000,
    );
    await sleep(500);
    const phoneLayout = await bigViewLayout();
    await shot('8-phone-bigger-view');
    check(
      '8. phone: the bigger view fits the window, centred, its close button free',
      phoneBig &&
        phoneLayout.fits &&
        phoneLayout.centred &&
        phoneLayout.closeOnTop,
      phoneLayout,
    );
    await page.keyboard.press('Escape');
    check(
      '8. phone: Escape closes the view and the Cameras sheet stays open',
      await until(
        () =>
          document.getElementById('cctv-theater') === null &&
          document.getElementById('cctv-frame-big-btn')?.getClientRects()
            .length > 0,
        3000,
      ),
    );
    await page.setViewport({ width: 1440, height: 900 });
  }

  // 7. A clean console.
  const markedAr = await page
    .evaluate(() => window.__qaCctvFinishMark === true)
    .catch(() => false);
  if (documentLoads !== expectedLoads || !markedAr) reloaded = true;
  // Chrome writes "Failed to load resource" to the console for every error
  // status, including the 503 this script itself sends for the live video
  // fixture's stream. Those lines (exact text, that one address, no more of
  // them than the script sent) are the fixture's, not the app's; every other
  // console error fails the run.
  const fixtureRefusal = (entry) => {
    const [text, where] = entry.split(' @ ');
    if (
      text !==
        'Failed to load resource: the server responded with a status of 503 (Service Unavailable)' ||
      !where
    )
      return false;
    try {
      const url = new URL(where);
      return (
        url.origin === origin && url.pathname === `/api/cctv/media/${VIDEO}`
      );
    } catch {
      return false;
    }
  };
  const refusalLines = errors.filter(fixtureRefusal);
  const appErrors = errors.filter((entry) => !fixtureRefusal(entry));
  info("7. Chrome's network lines for the fixture's own media 503", {
    lines: refusalLines.length,
    sent: mediaRefusals,
  });
  check(
    "7. no console error during the run (the fixture's own media 503 lines aside)",
    appErrors.length === 0 && refusalLines.length <= mediaRefusals,
    { appErrors, refusalLines, sent: mediaRefusals },
  );
  check(
    '7. no console warning during the run',
    warnings.length === 0,
    warnings,
  );
  if (reloaded)
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  else console.log('[PASS] the page loaded only when the run asked for it');
} catch (error) {
  failures++;
  console.log(`[FAIL] the run stopped: ${redact(error?.message || error)}`);
  if (documentLoads > expectedLoads) {
    reloaded = true;
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  }
} finally {
  await Promise.all([...held].map((respond) => respond()));
  held.clear();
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
