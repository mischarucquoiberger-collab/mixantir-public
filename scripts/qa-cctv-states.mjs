#!/usr/bin/env node
/**
 * Camera-panel states with controlled answers: every camera route is answered
 * in the page, so no camera provider is reached and no key is needed. Checks
 * that a still says SNAPSHOT with its picture's age (never LIVE), STALE and
 * OFFLINE from the health row, SLOW for a slow first picture, that a hung
 * picture cannot block later ones, that a failed picture never leaves a
 * broken image, that the key notes show,
 * that the ticking note does not move the panel, and that a live video camera
 * says CONNECTING and falls back to stills with LIVE VIDEO UNAVAILABLE.
 *
 * Never starts a server. Run against a stub dev server:
 *   env -u HOST PORT=4192 CCTV_PREFER_AUSTIN=0 CCTV_ONTARIO_ENABLED=0 npm run dev -- --strictPort
 *   QA_BASE_URL=http://localhost:4192 node scripts/qa-cctv-states.mjs
 * Exit code: 0 all passed (a [SKIP] is not a failure), 2 the page reloaded
 * during the run, 1 otherwise. QA_STAGE2=1 adds the live video retry checks.
 */
import fs from 'node:fs';
import puppeteer from 'puppeteer';

const origin = process.env.QA_BASE_URL || 'http://localhost:4173';
const stage2 = process.env.QA_STAGE2 === '1';
const shots = 'qa-shots/cctv-states';
const PANEL_TICK_MS = 10000;

const sources = [
  {
    id: 'qa-still-a',
    name: 'QA Still A',
    lat: 30.2747,
    lon: -97.7403,
    headingDeg: 30,
    feedType: 'snapshot',
  },
  {
    id: 'qa-still-b',
    name: 'QA Still B',
    lat: 30.2672,
    lon: -97.7431,
    headingDeg: 200,
    feedType: 'snapshot',
  },
  {
    id: 'qa-video-c',
    name: 'QA Video C',
    lat: 30.2711,
    lon: -97.7362,
    headingDeg: 120,
    feedType: 'hls',
  },
].map((camera) => ({
  ...camera,
  city: 'Austin',
  cityId: 'austin',
  provider: 'QA camera fixture',
  feedConfigured: true,
  pitchDeg: -18,
  fovDeg: 60,
  rangeM: 300,
  mountHeightM: 8,
}));

// Variable names only: no key value appears anywhere in these fixtures.
const packs = [
  {
    pack: 'ottawa',
    title: 'Ottawa',
    state: 'key-missing',
    enabled: false,
    keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
    keyRequired: true,
    keySet: false,
    keyRejected: false,
    count: 0,
    available: 0,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: null,
    source: null,
    message: 'Key not set: add OTTAWA_CAMERA_CERTIFICATE to .env',
  },
  {
    pack: 'wsdot',
    title: 'Washington State',
    state: 'ok',
    enabled: true,
    keyEnv: 'WSDOT_API_KEY',
    keyRequired: false,
    keySet: true,
    keyRejected: true,
    count: 0,
    available: 0,
    lastRefreshAt: null,
    lastAttemptAt: null,
    lastError: 'http-400',
    source: 'live',
    message:
      'The provider rejected the key: check WSDOT_API_KEY (showing the public list)',
  },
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
const catalog = {
  version: 'qa00000000000001',
  count: 3,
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
  // Contract C3: the picture's own age and the camera's rhythm.
  pictureAgeMs: 2000,
  pictureAgeSource: 'last-modified',
  periodMs: 60000,
  failures: 0,
});
const VIDEO_DOWN_ROW = Object.freeze({
  status: 'degraded',
  sourceKind: 'fallback',
  label: 'QA camera fixture',
  message: 'Live HLS unavailable',
});

// Health: one function per camera, asked at answer time. A frame answer can
// change a row (afterNextFrame), as the real server's frame route does.
const rowOf = new Map(sources.map((camera) => [camera.id, () => LIVE_ROW]));
rowOf.set('qa-video-c', () => VIDEO_DOWN_ROW);
const setRow = (id, row) =>
  rowOf.set(id, typeof row === 'function' ? row : () => row);
const frameMode = new Map(sources.map((camera) => [camera.id, 'ok']));
const armed = new Map();
const answeredAt = new Map();
const held = new Set();
// The panel request held by mode 'hang-once': when it came, and its ts.
let hung = null;
const leases = new Set();
let mediaRequests = 0;

/** Arms a row change for the panel's next answered picture of a camera. */
function afterNextFrame(id, makeRow) {
  answeredAt.delete(id);
  armed.set(id, makeRow);
}

/** The panel asks with the 10 s bucket; the plane adds projTs, cards use minutes. */
function isPanelRequest(url) {
  if (url.searchParams.has('projTs')) return false;
  const ts = Number(url.searchParams.get('ts'));
  return Math.abs(ts - Math.floor(Date.now() / PANEL_TICK_MS)) <= 1;
}

const svg = (id) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${id.endsWith('a') ? '#16364d' : '#254b32'}"/><path d="M0 260L640 130M240 0L420 360" stroke="#97acb7" stroke-width="26"/><text x="30" y="55" fill="white" font-size="30">${id.toUpperCase()} ${Date.now()}</text></svg>`;

let failures = 0;
const check = (name, ok, detail) => {
  console.log(
    `[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
  );
  if (!ok) failures++;
};
const skip = (name, why) => console.log(`[SKIP] ${name} — ${why}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  headless: true,
  protocolTimeout: 300_000,
  args: [
    '--no-sandbox',
    '--mute-audio',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--use-gl=angle', '--use-angle=swiftshader']),
  ],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
// Count real document loads of the main frame only: the app writes its share
// state into location.hash, which puppeteer's framenavigated also reports.
let documentLoads = 0;
const cdp = await page.createCDPSession();
await cdp.send('Page.enable');
cdp.on('Page.frameNavigated', ({ frame }) => {
  if (!frame.parentId) documentLoads++;
});
let reloaded = false;

try {
  fs.mkdirSync(shots, { recursive: true });
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(origin).origin) return void request.continue();
    const json = (body, status = 200, headers = {}) =>
      request
        .respond({
          status,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store', ...headers },
          body: JSON.stringify(body),
        })
        .catch(() => {});
    if (url.pathname === '/api/cctv/sources')
      return void json({ trimmedPacks: [], sources, packs, catalog });
    if (url.pathname === '/api/cctv/health') {
      const now = Date.now();
      return void json({
        now,
        cameras: sources.map((camera) => ({
          id: camera.id,
          ...rowOf.get(camera.id)(now),
        })),
      });
    }
    if (url.pathname.startsWith('/api/cctv/frame/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      const mode = frameMode.get(id) || 'ok';
      const panel = isPanelRequest(url);
      const settle = () => {
        if (panel && armed.has(id)) {
          const at = Date.now();
          const makeRow = armed.get(id);
          armed.delete(id);
          const row = makeRow(at);
          setRow(id, row);
          answeredAt.set(id, at);
        }
      };
      const respond = () =>
        request
          .respond({
            status: 200,
            contentType: 'image/svg+xml',
            headers: {
              'Cache-Control': 'no-store',
              'X-CCTV-Frame-State': 'live',
            },
            body: svg(id),
          })
          .then(settle, () => {});
      if (mode === 'error') {
        // The app's own server failed: not an image, so the <img> errors.
        void request
          .respond({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Internal error' }),
          })
          .catch(() => {});
        return;
      }
      // 'hang-once' holds the panel's next request of this camera and no
      // other, so a refresh that follows the give-up at once can load.
      if (mode === 'hang-once' && panel) {
        frameMode.set(id, 'ok');
        hung = { at: Date.now(), ts: Number(url.searchParams.get('ts')) };
        held.add(respond);
        return;
      }
      if (mode === 'slow') return void setTimeout(respond, 4500);
      return void respond();
    }
    if (url.pathname.startsWith('/api/cctv/media/')) {
      mediaRequests++;
      const lease = url.searchParams.get('lease');
      if (lease) leases.add(lease);
      return void json({ error: 'Live stream unavailable' }, 503, {
        'Retry-After': '2',
      });
    }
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
      return void json({ summary: 'QA camera states' });
    void request.continue();
  });

  await page.goto(`${origin}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.styleManager?._cctvControls &&
      window.__godsEyeView?.dataManager?.layers?.has('cctv') &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 90000 },
  );
  await page.evaluate(() => {
    window.__qaCctvStatesMark = true;
  });

  const until = (fn, timeout, arg) =>
    page.waitForFunction(fn, { timeout, polling: 100 }, arg).then(
      () => true,
      () => false,
    );
  const select = (id) =>
    page.evaluate((cameraId) => {
      window.__godsEyeView.dataManager.layers
        .get('cctv')
        .module.selectCamera(cameraId);
      return performance.now();
    }, id);
  const view = () =>
    page.evaluate(() => {
      const byId = (id) => document.getElementById(id);
      const badge = byId('cctv-source-badge');
      const note = byId('cctv-feed-note');
      const wrap = byId('cctv-frame-wrap');
      const image = byId('cctv-frame');
      return {
        badge: badge?.textContent.trim() ?? null,
        tone: badge?.dataset.feedTone ?? '',
        frameState: badge?.dataset.frameState ?? '',
        note: note?.textContent.trim() ?? null,
        noteHidden: note?.hidden ?? null,
        wrapState: wrap?.dataset.feedState ?? '',
        hasFrame: wrap?.classList.contains('has-frame') ?? false,
        caption:
          wrap?.querySelector('.cctv-frame-caption')?.textContent.trim() ?? '',
        cameraId: image?.dataset.cameraId ?? '',
        currentSrc: image?.dataset.currentSrc ?? '',
        error: image?.dataset.error ?? '',
        srcAttr: image?.getAttribute('src') ?? null,
      };
    });
  // A broken image: shown (class active, a src attribute), finished, and
  // without pixels. A picture that is still on its way is not broken.
  const brokenSamples = [];
  const sampleBroken = async (step) => {
    const sample = await page.evaluate(() => {
      const image = document.getElementById('cctv-frame');
      if (!image) return null;
      return {
        active: image.classList.contains('active'),
        src: image.getAttribute('src'),
        complete: image.complete,
        naturalWidth: image.naturalWidth,
      };
    });
    if (
      sample?.active &&
      sample.src &&
      sample.complete &&
      sample.naturalWidth === 0
    )
      brokenSamples.push({ step, ...sample });
  };
  const shot = (name) =>
    page
      .screenshot({ path: `${shots}/${name}.png` })
      .catch((error) => console.log(`(screenshot ${name}: ${error.message})`));
  const waitAnswered = async (id, timeout) => {
    const start = Date.now();
    while (!answeredAt.has(id) && Date.now() - start < timeout)
      await sleep(100);
    return answeredAt.get(id) ?? 0;
  };

  // 1. Enable CCTV and select a live still.
  await page.$eval('[data-collapse-target="cctv-panel"]', (button) =>
    button.click(),
  );
  await page.click('#cctv-enable-btn');
  const listed = await until(
    () =>
      window.__godsEyeView.dataManager.layers.get('cctv').module.getUIState()
        .cameras.length === 3,
    30000,
  );
  if (!listed)
    throw new Error(
      'CCTV enable did not load the three-camera fixture catalog',
    );
  setRow('qa-still-a', LIVE_ROW);
  await select('qa-still-a');
  const live = await until(() => {
    const badge = document.getElementById('cctv-source-badge');
    const note = document.getElementById('cctv-feed-note');
    return (
      /^SNAPSHOT · \d+ s ago$/.test(badge?.textContent.trim() || '') &&
      !badge.hasAttribute('data-feed-tone') &&
      note?.textContent.trim() === 'NEW PICTURE EVERY 60 S'
    );
  }, 15000);
  check(
    "1. a healthy still reads SNAPSHOT with its picture's age, never LIVE or green",
    live,
    await view(),
  );
  await sampleBroken('1');
  await shot('1-live');

  // 2. The age moves between layer notifications. The age is the picture's
  // own and sits in the badge (the note names the rhythm, which does not
  // tick); as on the real server, one picture keeps its time, so the row's
  // picture age grows with the clock.
  const takenAt = Date.now() - 2000;
  setRow('qa-still-a', (now) => ({ ...LIVE_ROW, pictureAgeMs: now - takenAt }));
  const badges = [];
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(1500);
    badges.push((await view()).badge);
  }
  check(
    '2. the age moves between layer notifications',
    new Set(badges).size >= 2 &&
      badges.every((text) => /^SNAPSHOT · \d+ s ago$/.test(text || '')),
    badges,
  );
  await sampleBroken('2');

  // 3. The key notes.
  const packNotes = await page.evaluate(() => {
    const list = document.getElementById('cctv-pack-notes');
    return {
      items: list ? list.querySelectorAll('li').length : 0,
      text: list?.textContent || '',
    };
  });
  check(
    '3. the panel names the missing and the rejected key',
    packNotes.items === 2 &&
      packNotes.text.includes('KEY NOT SET') &&
      packNotes.text.includes('OTTAWA_CAMERA_CERTIFICATE') &&
      packNotes.text.includes('KEY REJECTED') &&
      packNotes.text.includes('WSDOT_API_KEY'),
    packNotes,
  );

  // 4. An older frame after a failure: the follow-up read and the ticker
  // show it within 4 s of the frame answer that wrote the row.
  afterNextFrame('qa-still-a', (at) => ({
    status: 'degraded',
    sourceKind: 'snapshot',
    label: 'QA camera fixture',
    message: 'Serving last snapshot; refresh failed',
    state: 'stale',
    staleReason: 'failed',
    frameAgeMs: 43000,
    failures: 2,
    nextRetryAt: at + 20000,
  }));
  const staleAnswer = await waitAnswered('qa-still-a', 25000);
  const staleSeen =
    staleAnswer &&
    (await until(() => {
      const badge = document.getElementById('cctv-source-badge');
      const note = document.getElementById('cctv-feed-note');
      return (
        badge?.textContent.trim() === 'SNAPSHOT · STALE' &&
        badge.dataset.feedTone === 'warn' &&
        /LAST FRAME · \d+ s ago · RETRYING IN \d+S/i.test(
          note?.textContent.trim() || '',
        )
      );
    }, 15000));
  const staleAfter = staleAnswer ? Date.now() - staleAnswer : null;
  check(
    '4. a stale still reads SNAPSHOT · STALE with its age and next try within 4 s',
    Boolean(staleSeen) && staleAfter <= 4000,
    { answered: Boolean(staleAnswer), afterMs: staleAfter, ...(await view()) },
  );
  await sampleBroken('4');
  await shot('4-stale');

  // 5. Offline.
  afterNextFrame('qa-still-a', (at) => ({
    status: 'degraded',
    sourceKind: 'synthetic',
    label: 'QA camera fixture',
    message: 'Upstream unavailable',
    state: 'offline',
    failures: 3,
    nextRetryAt: at + 40000,
  }));
  const offlineAnswer = await waitAnswered('qa-still-a', 25000);
  const offlineSeen =
    offlineAnswer &&
    (await until(() => {
      const badge = document.getElementById('cctv-source-badge');
      const note = document.getElementById('cctv-feed-note');
      return (
        badge?.textContent.trim() === 'CAMERA · OFFLINE' &&
        badge.dataset.feedTone === 'bad' &&
        /RETRYING IN \d+S/i.test(note?.textContent.trim() || '')
      );
    }, 15000));
  const offlineAfter = offlineAnswer ? Date.now() - offlineAnswer : null;
  check(
    '5. an offline camera reads CAMERA · OFFLINE in red with a retry hint within 4 s',
    Boolean(offlineSeen) && offlineAfter <= 4000,
    {
      answered: Boolean(offlineAnswer),
      afterMs: offlineAfter,
      ...(await view()),
    },
  );
  await sampleBroken('5');
  await shot('5-offline');

  // 6. A slow first picture.
  frameMode.set('qa-still-b', 'slow');
  const slowSamples = await page.evaluate(async () => {
    window.__godsEyeView.dataManager.layers
      .get('cctv')
      .module.selectCamera('qa-still-b');
    const start = performance.now();
    const samples = [];
    while (performance.now() - start < 4400) {
      const wrap = document.getElementById('cctv-frame-wrap');
      samples.push({
        t: Math.round(performance.now() - start),
        state: wrap?.dataset.feedState ?? '',
        caption:
          wrap?.querySelector('.cctv-frame-caption')?.textContent.trim() ?? '',
        hasFrame: wrap?.classList.contains('has-frame') ?? false,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return samples;
  });
  const window6 = slowSamples.filter(
    (sample) => sample.t >= 3200 && sample.t <= 4300,
  );
  const slowOk =
    window6.length > 0 &&
    window6.every(
      (sample) =>
        sample.state === 'slow' &&
        /ACQUIRING FRAME · SLOW/i.test(sample.caption) &&
        !sample.hasFrame,
    );
  await sampleBroken('6-slow');
  await shot('6-slow');
  const slowArrived = await until(
    () =>
      document.getElementById('cctv-frame')?.dataset.cameraId ===
        'qa-still-b' &&
      document
        .getElementById('cctv-frame-wrap')
        ?.classList.contains('has-frame'),
    10000,
  );
  check(
    '6. a slow first picture reads ACQUIRING FRAME · SLOW from 3.2 s to 4.3 s, then shows',
    slowOk && slowArrived,
    { slowArrived, samples: window6.length ? window6 : slowSamples.slice(-5) },
  );
  frameMode.set('qa-still-b', 'ok');
  await sampleBroken('6');

  // 7. A hung picture is given up and cannot block later ones. The panel
  // starts each refresh from a layer notification, and the notification 20 s
  // after a request can come a few milliseconds after the request's deadline:
  // the given-up state is then on screen for milliseconds only, too short to
  // poll for (failed once in C15). An in-page recorder notes every give-up
  // instead, with what the panel showed at that moment.
  await page.evaluate(() => {
    const image = document.getElementById('cctv-frame');
    const wrap = document.getElementById('cctv-frame-wrap');
    const giveUps = (window.__qaGiveUps = []);
    window.__qaGiveUpObserver?.disconnect();
    if (!image) return;
    window.__qaGiveUpObserver = new MutationObserver((records) => {
      const now = image.getAttribute('data-error') === 'true';
      if (!now && !records.some((record) => record.oldValue === 'true')) return;
      giveUps.push({
        at: Date.now(),
        hasFrame: wrap?.classList.contains('has-frame') ?? false,
        shown: image.getAttribute('src'),
        naturalWidth: image.naturalWidth,
      });
    });
    window.__qaGiveUpObserver.observe(image, {
      attributes: true,
      attributeFilter: ['data-error'],
      attributeOldValue: true,
    });
  });
  hung = null;
  frameMode.set('qa-still-b', 'hang-once');
  const heldStart = Date.now();
  while (!hung && Date.now() - heldStart < 25000) await sleep(100);
  const gaveUp =
    Boolean(hung) &&
    (await until(() => (window.__qaGiveUps?.length ?? 0) > 0, 25000));
  const giveUp = gaveUp
    ? await page.evaluate(() => window.__qaGiveUps[0])
    : null;
  const deadlineMs = giveUp && hung ? giveUp.at - hung.at : null;
  // Given up at the 20 s deadline, an older picture than the hung one shown.
  const tsOf = (src) =>
    Number(new URL(src || '/', origin).searchParams.get('ts') || NaN);
  const keptPixels =
    Boolean(giveUp) &&
    giveUp.hasFrame &&
    tsOf(giveUp.shown) < hung.ts &&
    giveUp.naturalWidth > 0 &&
    deadlineMs >= 19000 &&
    deadlineMs <= 25000;
  await sampleBroken('7-hang');
  frameMode.set('qa-still-b', 'ok');
  // The next one loads: a newer picture than the hung one is shown.
  const recovered =
    gaveUp &&
    (await until(
      (hungTs) => {
        const image = document.getElementById('cctv-frame');
        const ts = Number(
          new URL(
            image?.getAttribute('src') || '/',
            location.href,
          ).searchParams.get('ts'),
        );
        return (
          ts > hungTs &&
          image?.dataset.error === '' &&
          document
            .getElementById('cctv-frame-wrap')
            ?.classList.contains('has-frame')
        );
      },
      35000,
      hung?.ts ?? 0,
    ));
  await page.evaluate(() => window.__qaGiveUpObserver?.disconnect());
  check(
    '7. a hung picture is given up with its pixels kept, and the next one loads',
    Boolean(gaveUp && keptPixels && recovered),
    {
      held: Boolean(hung),
      gaveUp,
      keptPixels,
      deadlineMs,
      giveUp,
      hungTs: hung?.ts ?? null,
      recovered,
      ...(await view()),
    },
  );
  await sampleBroken('7');

  // 8. The app's own server fails: text in the box, never a broken image.
  frameMode.set('qa-still-a', 'error');
  await select('qa-still-a');
  const unavailable = await until(() => {
    const wrap = document.getElementById('cctv-frame-wrap');
    return (
      document.getElementById('cctv-frame')?.dataset.cameraId ===
        'qa-still-a' &&
      wrap?.dataset.feedState === 'unavailable' &&
      /FRAME · UNAVAILABLE · RETRY PENDING/i.test(
        wrap?.querySelector('.cctv-frame-caption')?.textContent || '',
      ) &&
      document.getElementById('cctv-source-badge')?.dataset.frameState ===
        'error'
    );
  }, 10000);
  await sampleBroken('8-error');
  await shot('8-unavailable');
  const unavailableView = await view();
  frameMode.set('qa-still-a', 'ok');
  const back = await until(
    () =>
      document.getElementById('cctv-frame')?.dataset.cameraId ===
        'qa-still-a' &&
      document
        .getElementById('cctv-frame-wrap')
        ?.classList.contains('has-frame'),
    25000,
  );
  check(
    '8. no answer from the app reads FRAME · UNAVAILABLE · RETRY PENDING, then the picture returns',
    unavailable && back,
    { unavailable, back, unavailableView },
  );
  await sampleBroken('8');

  // 10. The panel does not move while the note ticks.
  setRow('qa-still-a', LIVE_ROW);
  const liveAgain = await until(
    () =>
      /^SNAPSHOT · \d+ s ago$/.test(
        document.getElementById('cctv-source-badge')?.textContent.trim() || '',
      ),
    25000,
  );
  const measure = () =>
    page.evaluate(() => {
      const panel = document.getElementById('cctv-panel');
      const scroller = [
        ...document.querySelectorAll('#cctv-panel [data-rail-scroller]'),
      ].find((element) => element.scrollHeight > element.clientHeight + 1);
      return {
        top: panel.getBoundingClientRect().top,
        scrollTop: scroller ? scroller.scrollTop : null,
      };
    });
  await page.evaluate(() => {
    const scroller = [
      ...document.querySelectorAll('#cctv-panel [data-rail-scroller]'),
    ].find((element) => element.scrollHeight > element.clientHeight + 1);
    if (scroller) scroller.scrollTop = 30;
  });
  const before = await measure();
  await sleep(10000);
  const after = await measure();
  check(
    '10. the panel neither moves nor loses its scroll position while the note ticks',
    liveAgain &&
      Math.abs(after.top - before.top) <= 1 &&
      (before.scrollTop === null ||
        Math.abs(after.scrollTop - before.scrollTop) <= 1),
    { liveAgain, before, after },
  );
  await sampleBroken('10');

  // 11. Live video: CONNECTING, then stills with LIVE VIDEO UNAVAILABLE.
  const mseH264 = await page.evaluate(
    () =>
      typeof MediaSource !== 'undefined' &&
      MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"'),
  );
  afterNextFrame('qa-video-c', () => LIVE_ROW);
  await select('qa-video-c');
  const connecting = await until(() => {
    const wrap = document.getElementById('cctv-frame-wrap');
    return (
      document.getElementById('cctv-source-badge')?.textContent.trim() ===
        'LIVE · CONNECTING' &&
      wrap?.querySelector('.cctv-frame-caption')?.textContent.trim() ===
        'CONNECTING'
    );
  }, 5000);
  await shot('11-connecting');
  const connectingView = await view();
  const fellBack = await until(
    () =>
      document.getElementById('cctv-frame')?.dataset.cameraId ===
        'qa-video-c' &&
      document
        .getElementById('cctv-frame-wrap')
        ?.classList.contains('has-frame') &&
      /LIVE VIDEO UNAVAILABLE/i.test(
        document.getElementById('cctv-feed-note')?.textContent || '',
      ),
    60000,
  );
  await sampleBroken('11');
  await shot('11-stills');
  check(
    '11. a live video camera says LIVE · CONNECTING, then shows stills with LIVE VIDEO UNAVAILABLE',
    connecting && fellBack,
    { connecting, connectingView, fellBack, after: await view() },
  );
  if (stage2) {
    if (!mseH264)
      skip(
        '11. (stage 2) a failed stream is retried with a new session',
        'this browser cannot play H.264 through MSE',
      );
    else {
      const retrying = await page.evaluate(
        () =>
          window.__godsEyeView.dataManager.layers
            .get('cctv')
            .module.getUIState().activeCamera?.liveState,
      );
      const start = Date.now();
      while (leases.size < 2 && Date.now() - start < 120000) await sleep(500);
      check(
        '11. (stage 2) a failed stream is retried with a new session',
        retrying === 'retrying' && leases.size >= 2,
        { retrying, leases: leases.size, mediaRequests },
      );
    }
  }

  // 9. Never a broken image, sampled after each step.
  check(
    '9. the panel never shows a broken image',
    brokenSamples.length === 0,
    brokenSamples,
  );

  // 12. No page error, no reload.
  const marked = await page
    .evaluate(() => window.__qaCctvStatesMark === true)
    .catch(() => false);
  if (documentLoads !== 1 || !marked) reloaded = true;
  check(
    '12. no uncaught page error during the run',
    errors.length === 0,
    errors,
  );
  if (reloaded)
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  else console.log('[PASS] 12. the page loaded exactly once');
} catch (error) {
  failures++;
  console.log(`[FAIL] the run stopped: ${error?.message || error}`);
  if (documentLoads > 1) {
    reloaded = true;
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  }
} finally {
  await Promise.all([...held].map((respond) => respond()));
  held.clear();
  await browser.close();
}
process.exitCode = reloaded ? 2 : failures ? 1 : 0;
