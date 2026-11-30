#!/usr/bin/env node
/**
 * Live-video check on a real stream (spec cctv-client C12, recovery phase
 * C15). Plays one public HLS camera through this app's own relay in a real
 * browser and measures how the player behaves: time to the first moving
 * picture, every standstill of the playback clock, every `waiting` period,
 * hls.js errors, fallbacks to stills and the console's warnings and errors.
 *
 * Environment:
 *   QA_BASE_URL       the dev server of this checkout (default localhost:4194)
 *   QA_VIDEO_CAMERAS  comma-separated camera ids to try in this order;
 *                     default: DelDOT HLS cameras, "Main Toll Plaza" first, 3
 *   QA_VIDEO_SECONDS  seconds of playback measured after the first moving
 *                     picture (default 300)
 *   QA_VIDEO_REPORT   write the result as JSON to this file
 *   QA_VIDEO_RECOVERY 1: afterwards block the stream for 90 s, then let it
 *                     through and wait up to 150 s for video to come back
 *
 * Only same-origin page assets and /api/cctv/* reach the server; the camera
 * list, terrain heights and the HUD summary are answered here, every other
 * request is aborted, so the run calls no keyed provider.
 * Exit code: 0 all passed, 1 a check failed, 2 the page reloaded, 3 skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';

const origin = process.env.QA_BASE_URL || 'http://localhost:4194';
const playSeconds = Math.max(10, Number(process.env.QA_VIDEO_SECONDS) || 300);
const reportPath = process.env.QA_VIDEO_REPORT || '';
const recovery = process.env.QA_VIDEO_RECOVERY === '1';
const wanted = String(process.env.QA_VIDEO_CAMERAS || '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);
const shots = path.resolve('qa-shots/cctv-live-video');
const FIRST_VIDEO_LIMIT_S = 45;
const STALL_FAIL_S = 30;
const BLOCK_S = 90;
const COME_BACK_S = 150;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
const check = (name, ok, detail) => {
  console.log(
    `[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
  );
  if (!ok) failures++;
};

// 1. The camera list, from the real server (it waits for its first load).
let catalog;
try {
  const response = await fetch(`${origin}/api/cctv/sources`, {
    signal: AbortSignal.timeout(180_000),
  });
  catalog = await response.json();
} catch (error) {
  console.log(`[SKIP] the camera list could not be read — ${error.message}`);
  process.exit(3);
}
const all = Array.isArray(catalog?.sources) ? catalog.sources : [];
let cameras;
if (wanted.length) {
  cameras = wanted
    .map((id) => all.find((camera) => camera.id === id))
    .filter((camera) => camera && camera.feedType === 'hls');
} else {
  const deldot = all.filter(
    (camera) => camera.pack === 'deldot' && camera.feedType === 'hls',
  );
  cameras = [
    ...deldot.filter((camera) => /Main Toll Plaza/i.test(camera.name)),
    ...deldot.filter((camera) => !/Main Toll Plaza/i.test(camera.name)),
  ].slice(0, 3);
}
if (!cameras.length) {
  console.log(
    wanted.length
      ? `[SKIP] none of ${wanted.join(', ')} is a live-video camera in the catalog`
      : '[SKIP] no DelDOT camera in the catalog',
  );
  process.exit(3);
}

const browser = await puppeteer.launch({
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
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
const startedAt = Date.now();
const since = () => Math.round((Date.now() - startedAt) / 100) / 10;
// Console lines: those about requests this script aborted on purpose are
// counted, every other warning and error is kept in full.
const blockedUrls = new Set();
const consoleLines = [];
let blockedConsoleLines = 0;
page.on('console', (message) => {
  const type = message.type();
  if (type !== 'warn' && type !== 'warning' && type !== 'error') return;
  const where = message.location()?.url || '';
  if (where && blockedUrls.has(where)) {
    blockedConsoleLines++;
    return;
  }
  consoleLines.push({
    atS: since(),
    type: type === 'warning' ? 'warn' : type,
    text: message.text().slice(0, 400),
    url: where ? where.replace(origin, '') : '',
  });
});
// Count real document loads of the main frame only (the app writes its share
// state into location.hash, which puppeteer's framenavigated also reports).
let documentLoads = 0;
const cdp = await page.createCDPSession();
await cdp.send('Page.enable');
cdp.on('Page.frameNavigated', ({ frame }) => {
  if (!frame.parentId) documentLoads++;
});
let reloaded = false;
let releasedByCheck = 0;

// Every stream request and its answer, and the leases the page released.
const media = [];
const leases = new Map();
const released = new Set();
let blockMedia = false;
let blockedMedia = 0;
page.on('response', (response) => {
  const url = new URL(response.url());
  if (!url.pathname.startsWith('/api/cctv/media/')) return;
  const request = response.request();
  media.push({
    atS: since(),
    method: request.method(),
    status: response.status(),
    path: url.pathname.replace('/api/cctv/media/', ''),
    lease: (url.searchParams.get('lease') || '').slice(0, 8),
  });
});
page.on('requestfailed', (request) => {
  const url = new URL(request.url());
  if (!url.pathname.startsWith('/api/cctv/media/') || blockMedia) return;
  media.push({
    atS: since(),
    method: request.method(),
    status: 0,
    failure: request.failure()?.errorText || '',
    path: url.pathname.replace('/api/cctv/media/', ''),
    lease: (url.searchParams.get('lease') || '').slice(0, 8),
  });
});

// The page's own instrument: every <video> the app creates gets listeners
// for its playback events (the app's <video> elements are never in the DOM,
// so a document listener would not hear them).
await page.evaluateOnNewDocument(() => {
  window.__qaVideo = { events: [], samples: [], hls: [], t0: 0, elements: [] };
  const record = (entry) => {
    const list = window.__qaVideo.events;
    if (list.length < 5000) list.push(entry);
  };
  const types = [
    'loadedmetadata',
    'canplay',
    'playing',
    'waiting',
    'stalled',
    'pause',
    'seeking',
    'seeked',
    'error',
    'emptied',
    'ended',
  ];
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, options) {
    const element = create.call(this, tag, options);
    if (String(tag).toLowerCase() === 'video') {
      const index = window.__qaVideo.elements.push(element) - 1;
      element.__qaIndex = index;
      for (const type of types)
        element.addEventListener(type, () =>
          record({
            at: performance.now(),
            video: index,
            type,
            time: element.currentTime,
          }),
        );
    }
    return element;
  };
});

// The cameras are given to the page; terrain and the HUD summary are answered
// here; same-origin assets and /api/cctv/* go to the server; the rest is
// aborted so that no keyed provider is called.
await page.setRequestInterception(true);
page.on('request', (request) => {
  const url = new URL(request.url());
  const json = (body) =>
    request
      .respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(body),
      })
      .catch(() => {});
  const abort = (reason = 'blockedbyclient') => {
    blockedUrls.add(request.url());
    return request.abort(reason).catch(() => {});
  };
  if (url.origin !== new URL(origin).origin) return void abort();
  if (url.pathname === '/api/cctv/sources')
    return void json({ trimmedPacks: [], sources: cameras, packs: [] });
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
    return void json({ summary: 'QA live video' });
  if (url.pathname.startsWith('/api/cctv/media/')) {
    const lease = url.searchParams.get('lease');
    if (lease) {
      const leaseUrl = `${url.origin}${url.pathname}?${url.searchParams}`;
      if (request.method() === 'DELETE') released.add(lease);
      else leases.set(lease, leaseUrl);
    }
    if (blockMedia) {
      blockedMedia++;
      return void request.abort('failed').catch(() => {});
    }
    return void request.continue().catch(() => {});
  }
  if (
    url.pathname.startsWith('/api/') &&
    !url.pathname.startsWith('/api/cctv/')
  )
    return void abort();
  void request.continue().catch(() => {});
});

const shot = async (name) => {
  fs.mkdirSync(shots, { recursive: true });
  await page
    .screenshot({ path: path.join(shots, `${name}.png`) })
    .catch((error) => console.log(`(screenshot ${name}: ${error.message})`));
};

/** Starts the in-page sampler for one camera: once a second, as C12 says. */
const startSampler = (id) =>
  page.evaluate((cameraId) => {
    const qa = window.__qaVideo;
    clearInterval(qa.timer);
    qa.samples = [];
    qa.cameraId = cameraId;
    const module = window.__godsEyeView.dataManager.layers.get('cctv').module;
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 18;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const signature = (video) => {
      try {
        if (!video || !(video.videoWidth > 0)) return '';
        ctx.drawImage(video, 0, 0, 32, 18);
        const data = ctx.getImageData(0, 0, 32, 18).data;
        let hash = 2166136261;
        for (let i = 0; i < data.length; i += 4) {
          hash ^= (data[i] + data[i + 1] + data[i + 2]) >> 2;
          hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(16);
      } catch {
        return 'unreadable';
      }
    };
    qa.t0 = performance.now();
    module.setParams({ selectedCameraId: cameraId });
    qa.timer = setInterval(() => {
      const active = module.getUIState().activeCamera;
      const video = module.getActiveVideoElement();
      const quality = video?.getVideoPlaybackQuality?.();
      let ahead = null;
      if (video?.buffered?.length)
        ahead =
          Math.round(
            (video.buffered.end(video.buffered.length - 1) -
              video.currentTime) *
              10,
          ) / 10;
      qa.samples.push({
        at: performance.now(),
        id: active?.id || null,
        isVideo: active?.isVideo === true,
        liveState: active?.liveState || '',
        time: video ? video.currentTime : null,
        ready: video ? video.readyState : null,
        paused: video ? video.paused : null,
        rate: video ? video.playbackRate : null,
        ahead,
        frames: quality ? quality.totalVideoFrames : null,
        dropped: quality ? quality.droppedVideoFrames : null,
        picture: signature(video),
        element: video ? video.__qaIndex : null,
        hidden: document.hidden,
        note:
          document.getElementById('cctv-feed-note')?.textContent?.trim() || '',
        badge:
          document.getElementById('cctv-source-badge')?.textContent?.trim() ||
          '',
      });
    }, 1000);
  }, id);

const readSamples = () =>
  page.evaluate(() => ({
    t0: window.__qaVideo.t0,
    samples: window.__qaVideo.samples,
    events: window.__qaVideo.events,
    hls: window.__qaVideo.hls,
  }));

/** Seconds from the selection to the first sample whose clock moved. */
function firstMovement(samples, t0) {
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].time;
    const b = samples[i].time;
    if (Number.isFinite(a) && Number.isFinite(b) && b > a)
      return { index: i, seconds: (samples[i].at - t0) / 1000 };
  }
  return null;
}

/** Everything the baseline needs from the samples after the first movement. */
function analyse(samples, events, hls, t0, from) {
  const round = (ms) => Math.round(ms / 100) / 10;
  const after = samples.slice(from);
  const stalls = [];
  let lastProgress = after[0];
  let inStall = null;
  let fallbacks = 0;
  let fallbackEvents = 0;
  let wasVideo = true;
  let longestGapMs = 0;
  for (let i = 1; i < after.length; i++) {
    const sample = after[i];
    const before = after[i - 1];
    longestGapMs = Math.max(longestGapMs, sample.at - before.at);
    if (!sample.isVideo) fallbacks++;
    if (wasVideo && !sample.isVideo) fallbackEvents++;
    wasVideo = sample.isVideo;
    const moved =
      Number.isFinite(sample.time) &&
      Number.isFinite(before.time) &&
      sample.time > before.time;
    if (moved) {
      if (inStall) {
        inStall.endS = round(sample.at - t0);
        stalls.push(inStall);
        inStall = null;
      }
      lastProgress = sample;
    } else {
      // What a watchdog that samples once a second would call "idle".
      const idleMs = sample.at - lastProgress.at;
      if (!inStall)
        inStall = {
          startS: round(lastProgress.at - t0),
          lengthS: 0,
          maxAheadS: null,
          paused: false,
          liveStates: [],
        };
      inStall.lengthS = round(idleMs);
      if (sample.ahead !== null)
        inStall.maxAheadS = Math.max(inStall.maxAheadS ?? 0, sample.ahead);
      inStall.paused ||= sample.paused === true;
      if (!inStall.liveStates.includes(sample.liveState))
        inStall.liveStates.push(sample.liveState);
    }
  }
  if (inStall) {
    inStall.endS = null;
    inStall.ongoing = true;
    stalls.push(inStall);
  }
  // `waiting` periods of the element that was active at the first movement.
  const element = after[0]?.element;
  const own = events.filter(
    (event) => event.video === element && event.at >= after[0].at,
  );
  const waiting = [];
  let open = null;
  for (const event of own) {
    if (event.type === 'waiting' && !open)
      open = { startS: round(event.at - t0), time: event.time };
    else if ((event.type === 'playing' || event.type === 'seeked') && open) {
      waiting.push({
        ...open,
        lengthS: round(event.at - t0 - open.startS * 1000),
      });
      open = null;
    }
  }
  const endAt = after.at(-1)?.at ?? t0;
  if (open)
    waiting.push({
      ...open,
      lengthS: round(endAt - t0 - open.startS * 1000),
      ongoing: true,
    });
  // Stretches in which the picture itself did not change while the clock
  // moved: a gap in the agency's feed, not a player standstill.
  const frozen = [];
  let run = null;
  for (let i = 1; i < after.length; i++) {
    const same =
      after[i].picture &&
      after[i].picture === after[i - 1].picture &&
      after[i].time > after[i - 1].time;
    if (same) {
      run ||= { startS: round(after[i - 1].at - t0), lengthS: 0 };
      run.lengthS = round(after[i].at - after[i - 1].at + run.lengthS * 1000);
    } else if (run) {
      frozen.push(run);
      run = null;
    }
  }
  if (run) frozen.push(run);
  const errors = hls.filter((entry) => entry.type === 'error');
  const byDetail = {};
  for (const entry of errors) {
    const key = `${entry.fatal ? 'fatal' : 'non-fatal'} ${entry.errType}/${entry.details}`;
    byDetail[key] = (byDetail[key] || 0) + 1;
  }
  const last = after.at(-1);
  const tail = after.slice(-10);
  const longestStallS = stalls.reduce(
    (max, stall) => Math.max(max, stall.lengthS),
    0,
  );
  const frags = hls.filter((entry) => entry.type === 'frag');
  const levels = hls.filter((entry) => entry.type === 'level');
  return {
    measuredS: round(endAt - after[0].at),
    samples: after.length,
    longestSampleGapS: round(longestGapMs),
    longestStallS,
    stallsOver4s: stalls.filter((stall) => stall.lengthS >= 4).length,
    stalls,
    stallHistogram: histogram(stalls.map((stall) => stall.lengthS)),
    waitingCount: waiting.length,
    longestWaitingS: waiting.reduce((max, w) => Math.max(max, w.lengthS), 0),
    waiting,
    fallbacks,
    fallbackEvents,
    liveAtEnd:
      last?.isVideo === true &&
      tail.some((sample, i) => i > 0 && sample.time > tail[i - 1].time),
    liveStateAtEnd: last?.liveState || '',
    badgeAtEnd: last?.badge || '',
    noteAtEnd: last?.note || '',
    hlsFatalErrors: errors.filter((entry) => entry.fatal).length,
    hlsNonFatalErrors: errors.filter((entry) => !entry.fatal).length,
    hlsErrorsByDetail: byDetail,
    hlsErrors: errors.slice(0, 50),
    segmentsLoaded: frags.length,
    segmentSeconds: {
      min: frags.length ? Math.min(...frags.map((f) => f.duration)) : null,
      max: frags.length ? Math.max(...frags.map((f) => f.duration)) : null,
    },
    playlistReads: levels.length,
    firstPlaylists: levels.slice(0, 4).map((level) => ({
      atS: round(level.at - t0),
      segments: level.segments,
      target: level.target,
    })),
    pictureFrozenOver4s: frozen.filter((f) => f.lengthS >= 4).length,
    longestPictureFrozenS: frozen.reduce(
      (max, f) => Math.max(max, f.lengthS),
      0,
    ),
    pictureFrozen: frozen.filter((f) => f.lengthS >= 4),
    droppedFrames: last?.dropped ?? null,
    decodedFrames: last?.frames ?? null,
    hiddenSamples: after.filter((sample) => sample.hidden).length,
  };
}

function histogram(lengths) {
  const bins = {
    '1-2s': 0,
    '2-4s': 0,
    '4-8s': 0,
    '8-12s': 0,
    '12-20s': 0,
    '20-30s': 0,
    '30s+': 0,
  };
  for (const s of lengths) {
    if (s < 2) bins['1-2s']++;
    else if (s < 4) bins['2-4s']++;
    else if (s < 8) bins['4-8s']++;
    else if (s < 12) bins['8-12s']++;
    else if (s < 20) bins['12-20s']++;
    else if (s < 30) bins['20-30s']++;
    else bins['30s+']++;
  }
  return bins;
}

const result = {
  cameraId: null,
  timeToVideoS: null,
  longestStallS: null,
  stallsOver4s: null,
  fallbacks: null,
  startedAt: new Date(startedAt).toISOString(),
  baseUrl: origin,
  playSeconds,
  tried: [],
};

try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(`${origin}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    window.__qaLiveVideoMark = true;
  });
  // 3. H.264 through MSE, or nothing to measure.
  const mse = await page.evaluate(
    () =>
      typeof MediaSource !== 'undefined' &&
      MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"'),
  );
  if (!mse) {
    console.log('[SKIP] this browser cannot play H.264 through MSE');
    await browser.close();
    process.exit(3);
  }
  result.mse = true;
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.styleManager?._cctvControls &&
      window.__godsEyeView?.dataManager?.layers?.has('cctv') &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 90_000 },
  );
  // hls.js errors, segments and playlists, read where hls.js reports them:
  // the same module instance the app imports, wrapped before the first play.
  result.hlsInstrumented = await page.evaluate(async () => {
    try {
      const source = await (
        await fetch('/src/layers/cctv/videoPlayback.js')
      ).text();
      const match = source.match(/import\(\s*["']([^"']*hls[^"']*)["']\s*\)/);
      if (!match) return false;
      const { default: Hls } = await import(match[1]);
      const original = Hls.prototype.trigger;
      const log = window.__qaVideo.hls;
      Hls.prototype.trigger = function (event, data) {
        try {
          const at = performance.now();
          if (event === 'hlsError' && log.length < 2000)
            log.push({
              type: 'error',
              at,
              fatal: data?.fatal === true,
              errType: data?.type || '',
              details: data?.details || '',
              status: data?.response?.code ?? null,
              url: String(data?.frag?.url || data?.url || '').replace(
                location.origin,
                '',
              ),
            });
          else if (event === 'hlsFragLoaded' && log.length < 2000)
            log.push({
              type: 'frag',
              at,
              sn: data?.frag?.sn,
              duration: Math.round((data?.frag?.duration || 0) * 100) / 100,
            });
          else if (event === 'hlsLevelLoaded' && log.length < 2000)
            log.push({
              type: 'level',
              at,
              segments: data?.details?.fragments?.length ?? null,
              target: data?.details?.targetduration ?? null,
            });
        } catch {
          // The instrument never changes what hls.js does.
        }
        return original.call(this, event, data);
      };
      return true;
    } catch {
      return false;
    }
  });
  // 4. Panel open, CCTV on, the cameras built.
  await page.$eval('[data-collapse-target="cctv-panel"]', (button) =>
    button.click(),
  );
  await page.click('#cctv-enable-btn');
  await page.waitForFunction(
    (count) =>
      window.__godsEyeView.dataManager.layers.get('cctv').module.getUIState()
        .cameras.length === count,
    { timeout: 60_000 },
    cameras.length,
  );

  // 5. One camera after the other until one plays within 45 s.
  let chosen = null;
  for (const camera of cameras) {
    await startSampler(camera.id);
    console.log(`(${since()} s) selected ${camera.id} — ${camera.name}`);
    const selectedAt = Date.now();
    let moved = null;
    while (!moved) {
      await sleep(1000);
      const { t0, samples } = await readSamples();
      moved = firstMovement(samples, t0);
      if (!moved && Date.now() - selectedAt > FIRST_VIDEO_LIMIT_S * 1000) break;
    }
    result.tried.push({ id: camera.id, movedAfterS: moved?.seconds ?? null });
    if (moved) {
      chosen = { camera, moved };
      break;
    }
    console.log(`(${since()} s) ${camera.id}: no moving picture in 45 s`);
  }
  check(`video within ${FIRST_VIDEO_LIMIT_S} s`, Boolean(chosen), result.tried);
  if (chosen) {
    const { camera, moved } = chosen;
    result.cameraId = camera.id;
    result.cameraName = camera.name;
    result.timeToVideoS = Math.round(moved.seconds * 10) / 10;
    await shot(`${camera.id}-start`);
    console.log(
      `(${since()} s) ${camera.id}: moving after ${result.timeToVideoS} s; measuring ${playSeconds} s`,
    );
    const firstIndex = moved.index;
    let progressAt = Date.now();
    let middle = false;
    for (;;) {
      await sleep(5000);
      const { samples } = await readSamples();
      const measured = samples.length - firstIndex;
      if (Date.now() - progressAt >= 60_000) {
        progressAt = Date.now();
        const last = samples.at(-1);
        console.log(
          `(${since()} s) ${measured} s measured; time ${last?.time?.toFixed?.(1)}; ${last?.liveState}; ${last?.badge}`,
        );
      }
      if (measured >= playSeconds) break;
      if (!middle && measured >= playSeconds / 2) {
        middle = true;
        await shot(`${camera.id}-middle`);
      }
    }
    const { t0, samples, events, hls } = await readSamples();
    const first = analyse(samples, events, hls, t0, firstIndex - 1);
    await shot(`${camera.id}-end`);
    Object.assign(result, {
      longestStallS: first.longestStallS,
      stallsOver4s: first.stallsOver4s,
      fallbacks: first.fallbacks,
      firstPlayingEventS: (() => {
        const element = samples[firstIndex]?.element;
        const playing = events.find(
          (event) => event.video === element && event.type === 'playing',
        );
        return playing ? Math.round((playing.at - t0) / 100) / 10 : null;
      })(),
      detail: first,
      lastSamples: samples.slice(-30),
    });
    check(`no fallback to stills in ${playSeconds} s`, first.fallbacks === 0, {
      fallbacks: first.fallbacks,
    });
    check(
      `longest stall under ${STALL_FAIL_S} s`,
      first.longestStallS < STALL_FAIL_S,
      { longestStallS: first.longestStallS },
    );

    // 7. Only for C15: a blocked stream falls back, a freed one comes back.
    if (recovery) {
      blockMedia = true;
      const blockStart = Date.now();
      let fellBack = null;
      while (Date.now() - blockStart < BLOCK_S * 1000) {
        await sleep(1000);
        const state = await page.evaluate(() => {
          const active = window.__godsEyeView.dataManager.layers
            .get('cctv')
            .module.getUIState().activeCamera;
          return {
            isVideo: active?.isVideo === true,
            note: document.getElementById('cctv-feed-note')?.textContent || '',
          };
        });
        if (
          fellBack === null &&
          !state.isVideo &&
          /LIVE VIDEO UNAVAILABLE/i.test(state.note)
        )
          fellBack = (Date.now() - blockStart) / 1000;
      }
      blockMedia = false;
      await shot(`${camera.id}-blocked`);
      check(
        'a blocked stream falls back to stills and says so',
        fellBack !== null,
        {
          blockedRequests: blockedMedia,
        },
      );
      const freeStart = Date.now();
      let cameBack = null;
      let lastTime = null;
      while (Date.now() - freeStart < COME_BACK_S * 1000) {
        await sleep(1000);
        const state = await page.evaluate(() => {
          const module =
            window.__godsEyeView.dataManager.layers.get('cctv').module;
          const video = module.getActiveVideoElement();
          return {
            isVideo: module.getUIState().activeCamera?.isVideo === true,
            time: video ? video.currentTime : null,
          };
        });
        if (
          state.isVideo &&
          Number.isFinite(state.time) &&
          Number.isFinite(lastTime) &&
          state.time > lastTime
        ) {
          cameBack = (Date.now() - freeStart) / 1000;
          break;
        }
        lastTime = state.isVideo ? state.time : null;
      }
      await shot(`${camera.id}-recovered`);
      check('the stream comes back by itself', cameBack !== null);
      result.recovery = {
        fellBackAfterS: fellBack,
        cameBackAfterS: cameBack,
        blockedRequests: blockedMedia,
      };
    }
  }

  // Release the stream the way the app does: switch the layer off.
  await page.evaluate(() => clearInterval(window.__qaVideo.timer));
  await page.click('#cctv-enable-btn').catch(() => {});
  await sleep(1500);

  // 6. No page error, no reload.
  const marked = await page
    .evaluate(() => window.__qaLiveVideoMark === true)
    .catch(() => false);
  if (documentLoads !== 1 || !marked) reloaded = true;
  check(
    'no uncaught page error during the run',
    pageErrors.length === 0,
    pageErrors,
  );
  if (reloaded)
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  else console.log('[PASS] the page loaded exactly once');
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
  await browser.close().catch(() => {});
  // A lease the page did not release (a crash, a closed browser) is released
  // here, exactly as the app releases it.
  for (const [lease, leaseUrl] of leases) {
    if (released.has(lease)) continue;
    await fetch(leaseUrl, { method: 'DELETE' }).catch(() => {});
    released.add(lease);
    releasedByCheck++;
  }
}

result.pageErrors = pageErrors;
result.console = consoleLines;
result.blockedConsoleLines = blockedConsoleLines;
result.mediaRequests = {
  total: media.length,
  byStatus: media.reduce((counts, entry) => {
    const key = `${entry.method} ${entry.status}`;
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {}),
  notOk: media.filter((entry) => entry.status >= 400 || entry.status === 0),
  log: media.slice(0, 400),
};
result.leases = { total: leases.size, releasedByCheck };
result.reloaded = reloaded;
result.exitCode = reloaded ? 2 : failures ? 1 : 0;

if (result.timeToVideoS !== null) {
  console.log(`time to video: ${result.timeToVideoS} s`);
  console.log(`longest stall: ${result.longestStallS} s`);
  console.log(`stalls of 4 s or more: ${result.stallsOver4s}`);
  console.log(`fallbacks: ${result.fallbacks}`);
  const d = result.detail;
  console.log(
    `waiting periods: ${d.waitingCount} (longest ${d.longestWaitingS} s); hls.js errors: ${d.hlsFatalErrors} fatal, ${d.hlsNonFatalErrors} non-fatal; picture frozen ≥4 s: ${d.pictureFrozenOver4s} (longest ${d.longestPictureFrozenS} s); live at the end: ${d.liveAtEnd}`,
  );
}
console.log(
  `console: ${consoleLines.filter((l) => l.type === 'error').length} errors, ${consoleLines.filter((l) => l.type === 'warn').length} warnings (plus ${blockedConsoleLines} about requests this check blocked)`,
);
if (reportPath) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`);
}
process.exitCode = result.exitCode;
