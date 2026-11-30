#!/usr/bin/env node
/**
 * The LIVE camera wall with controlled answers: every camera route is
 * answered in the page (30 still cameras of 15 operators around the world;
 * of the pick's cameras the 4th the wall asks for hangs, the 6th answers
 * `X-CCTV-Frame-State: offline`, the 9th answers 500, and the first spare
 * camera it asks answers offline as well), so no camera provider is reached
 * and no key is needed. Checks, as docs/PLAN step T2 lists them:
 *   1. at rest the pill is there, the wall is not, no /api/cctv/ request;
 *   2. a click shows the dialog with 12 boxes within 300 ms, at least 10
 *      painted pictures within 10 s, never more than 4 wall requests in
 *      flight, `lastGood=1` on every wall request, 12 operators; the world
 *      pick (the tiles as first named, before any answer) puts daylight
 *      tiles (`data-daylight`, the sun at least 8 degrees up) before night
 *      tiles, every daylight tile is tagged Day (the tag says whether the
 *      sun is above the horizon, so a night-group tile in low sun may read
 *      Day too), and every tile that was not replaced keeps its box and
 *      that order (a replacement takes the next spare camera in the same
 *      box, and the spares are night cameras once any tile is);
 *   3. the hanging tile reads SLOW after 3 s, the offline and the failing
 *      tile are replaced by other operators within 15 s, the box whose first
 *      spare is offline too takes a second spare with a picture (polish
 *      round A3), never an <img>;
 *   4. 30 s later no camera was asked twice, at most 18 wall requests;
 *   5. h, c, 1 (and 2) pressed in the wall change neither the HUD, nor
 *      Cameras, nor the style, with the focus on a tile and after a click
 *      on the sheet's title (an empty part of the sheet keeps the focus);
 *   6. a click on the third tile closes the wall, makes it the active camera,
 *      brings the eye within 5 km in 6 s and shows its picture in the panel;
 *   7. reopened, it shows the kept pictures at once (at least 10 painted
 *      within 400 ms); closed with Escape: no wall request in the next 15 s
 *      and the active camera unchanged;
 *   8. no console error or warning from the first click on (Chrome's own
 *      "Failed to load resource ... 500" line for the failing tile, which
 *      the script answers with 500 on purpose, is set aside, counted, never
 *      more than the 500s sent); steps 2 and 6 again at 390x844 and with
 *      ?lang=ar.
 * Screenshots: 01-rest (after the loading cover has faded), 02a-opening
 * (just after the click), 02-wall, 03-states, 06-dive, 07-reopened,
 * 08-phone-wall, 08-phone-dive, 08-ar-wall, 08-ar-dive.
 * Wall requests are told from the panel's, the cards' and the plane's by
 * their type: the wall reads pictures with fetch(), the others with images.
 *
 * Never starts a server and never starts the Mac app. Run against a stub dev
 * server on a free port (not one of 4173, 4174, 4311, 5289, 5290, 8934, 3000
 * while those are in use):
 *   env -u HOST PORT=4206 CCTV_PREFER_AUSTIN=0 CCTV_ONTARIO_ENABLED=0 npm run dev -- --strictPort
 *   node scripts/qa-camera-wall.mjs --url http://localhost:4206
 * Attached to the Mac app (started with GEV_DESKTOP_E2E=1 and a
 * --remote-debugging-port), the same checks on the app's own window:
 *   node scripts/qa-camera-wall.mjs --connect http://127.0.0.1:<debug port>
 * One run on the owner's keys, without any stubbed route (step 10): prints
 * the seconds from the click to the dialog, to the first picture and to ten
 * pictures, and the wall's camera count. Its server must serve real cameras:
 * start it WITHOUT CCTV_PREFER_AUSTIN=0 (with no camera file that flag
 * switches every live source off and the app falls back to its 18 built-in
 * cameras of one operator, so the wall shows a single tile):
 *   node scripts/qa-camera-wall.mjs --url http://localhost:<port> --live
 * Options: --url <origin> (default QA_BASE_URL or http://localhost:4173),
 * --connect <devtools address>, --live, --headful, --shots <dir> (default
 * qa-shots/camera-wall), --skip-phone, --skip-lang. Attached to the app, the
 * script puts Cameras back as it found them and returns the window to the
 * address it had. Exit code: 0 all passed (a [SKIP] or [INFO] is not a
 * failure), 1 a check failed, 2 the page reloaded during the run, 3 bad
 * arguments.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { redact } from './qa-browserEvidence.mjs';
import { pickWorldCameras } from '../src/data/cctvWorldPick.js';

// ── Arguments ──────────────────────────────────────────────────────────────

export const VALUE_FLAGS = Object.freeze(['--url', '--connect', '--shots']);
export const SWITCHES = Object.freeze([
  '--live',
  '--headful',
  '--skip-phone',
  '--skip-lang',
]);

/**
 * The run's options; an unknown flag or a flag without its value throws.
 * @param {string[]} argv
 * @param {object} [env]
 */
export function parseArgs(argv, env = process.env) {
  const options = {
    url: env.QA_BASE_URL || 'http://localhost:4173',
    urlGiven: false,
    connect: null,
    shots: 'qa-shots/camera-wall',
    live: false,
    headful: false,
    skipPhone: false,
    skipLang: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (VALUE_FLAGS.includes(flag)) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--'))
        throw new Error(`${flag} needs a value`);
      i += 1;
      if (flag === '--url') {
        options.url = value;
        options.urlGiven = true;
      } else if (flag === '--connect')
        options.connect = value.replace(/\/+$/, '');
      else options.shots = value;
    } else if (SWITCHES.includes(flag)) {
      const name = flag
        .slice(2)
        .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      options[name] = true;
    } else throw new Error(`Unknown option ${flag}`);
  }
  try {
    options.url = new URL(options.url).origin;
  } catch {
    throw new Error(`--url is not an address: ${options.url}`);
  }
  return options;
}

// ── Fixtures ───────────────────────────────────────────────────────────────

// Fifteen operators with two cities each, spread over every time zone band,
// so a dozen operators are on the wall at any hour and some are in daylight.
export const OPERATORS = Object.freeze([
  ['QA Tokyo Roads', ['Tokyo', 35.68, 139.69], ['Osaka', 34.69, 135.5]],
  [
    'QA Sydney Roads',
    ['Sydney', -33.87, 151.21],
    ['Melbourne', -37.81, 144.96],
  ],
  ['QA Delhi Roads', ['Delhi', 28.61, 77.21], ['Mumbai', 19.08, 72.88]],
  ['QA Gulf Roads', ['Dubai', 25.2, 55.27], ['Abu Dhabi', 24.45, 54.38]],
  ['QA Kenya Roads', ['Nairobi', -1.29, 36.82], ['Mombasa', -4.04, 39.67]],
  ['QA Anatolia Roads', ['Istanbul', 41.01, 28.98], ['Ankara', 39.93, 32.86]],
  ['QA Bavaria Roads', ['Berlin', 52.52, 13.4], ['Munich', 48.14, 11.58]],
  ['QA Thames Roads', ['London', 51.51, -0.13], ['Manchester', 53.48, -2.24]],
  ['QA Niger Roads', ['Lagos', 6.52, 3.38], ['Abuja', 9.08, 7.4]],
  ['QA Brasil Roads', ['Sao Paulo', -23.55, -46.63], ['Rio', -22.91, -43.17]],
  ['QA Hudson Roads', ['New York', 40.71, -74.01], ['Boston', 42.36, -71.06]],
  ['QA Lakes Roads', ['Chicago', 41.88, -87.63], ['Detroit', 42.33, -83.05]],
  [
    'QA Rockies Roads',
    ['Denver', 39.74, -104.99],
    ['Salt Lake', 40.76, -111.89],
  ],
  [
    'QA Cascade Roads',
    ['Seattle', 47.61, -122.33],
    ['Portland', 45.52, -122.68],
  ],
  ['QA Aloha Roads', ['Honolulu', 21.31, -157.86], ['Hilo', 19.71, -155.08]],
]);

/** The 30 still cameras, in the shape /api/cctv/sources serves. */
export function fixtureCameras() {
  const cameras = [];
  for (const [provider, ...cities] of OPERATORS) {
    const operator = provider.toLowerCase().replace(/[^a-z]+/g, '-');
    cities.forEach(([city, lat, lon], index) => {
      cameras.push({
        id: `qa-wall-${operator}${index + 1}`,
        name: `${city} Junction ${index + 1}`,
        city,
        cityId: city.toLowerCase().replace(/[^a-z]+/g, '-'),
        provider,
        lat,
        lon,
        headingDeg: (cameras.length * 47) % 360,
        pitchDeg: -18,
        fovDeg: 60,
        rangeM: 300,
        mountHeightM: 8,
        feedType: 'snapshot',
        feedConfigured: true,
      });
    });
  }
  return cameras;
}

/** The /api/cctv/sources answer for the fixture cameras. */
export function fixtureCatalog(cameras, now = Date.now()) {
  return {
    trimmedPacks: [],
    sources: cameras,
    packs: [
      {
        pack: 'qa-wall',
        title: 'QA camera wall',
        state: 'ok',
        enabled: true,
        keyEnv: null,
        keyRequired: false,
        keySet: null,
        keyRejected: false,
        count: cameras.length,
        available: cameras.length,
        lastRefreshAt: null,
        lastAttemptAt: null,
        lastError: null,
        source: 'live',
        message: '',
      },
    ],
    catalog: {
      version: 'qa0000000000wall',
      count: cameras.length,
      cap: 7350,
      liveSources: true,
      generatedAt: now,
      ttlMs: 900000,
      refreshing: false,
    },
  };
}

/** Every fixture camera live in the health map. */
export function healthRows(cameras, now = Date.now()) {
  return {
    now,
    cameras: cameras.map((camera) => ({
      id: camera.id,
      status: 'ok',
      sourceKind: 'snapshot',
      label: camera.provider,
      message: 'Upstream snapshot active',
      state: 'live',
      frameAgeMs: 2000,
      failures: 0,
    })),
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * A truecolour PNG (no dependency): `pixel(x, y)` gives [r, g, b].
 * @returns {Buffer}
 */
export function png(width, height, pixel) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const at = y * stride + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const pictures = new Map();
/** One street-like picture per camera: its own sky colour, a road, a stripe. */
export function picture(id) {
  if (pictures.has(id)) return pictures.get(id);
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const sky = [
    60 + (hash % 120),
    90 + ((hash >> 8) % 120),
    120 + ((hash >> 16) % 120),
  ];
  const bytes = png(320, 180, (x, y) => {
    if (y < 80) return sky;
    if (Math.abs(x - 160 - (y - 80) * 0.9) < 6 + (y - 80) * 0.15)
      return [230, 220, 120];
    return [70, 74, 78];
  });
  pictures.set(id, bytes);
  return bytes;
}

// Which of the wall's requests misbehave, by the order in which the wall
// first asks for a camera of its pick: the 4th camera hangs, the 6th is
// offline, the 9th fails. By order, not by id, so they are always cameras
// the wall shows. Spare cameras do not count in that order.
export const MISBEHAVING = Object.freeze({
  3: 'hang',
  5: 'offline',
  8: 'error',
});

/**
 * The answer mode of each camera the wall asks for.
 * @param {Object<number, string>} [misbehaving] Modes by the order of the
 *   pick's cameras.
 * @param {Object} [options]
 * @param {string[]|(() => string[])} [options.spares] The spare cameras
 *   (a function is read once, at the first ask: the pick of that hour).
 * @param {?string} [options.firstSpare] The mode of the first spare asked.
 */
export function createFrameModes(
  misbehaving = MISBEHAVING,
  { spares = [], firstSpare = null } = {},
) {
  const order = [];
  const modes = new Map();
  let spareIds = null;
  let picks = 0;
  let firstSpareId = null;
  return {
    order,
    /** The mode for a wall request of this camera; the first ask decides it. */
    assign(id) {
      if (!modes.has(id)) {
        spareIds ??= new Set(typeof spares === 'function' ? spares() : spares);
        let mode = 'ok';
        if (spareIds.has(id)) {
          if (firstSpareId === null) {
            firstSpareId = id;
            mode = firstSpare ?? 'ok';
          }
        } else {
          mode = misbehaving[picks] ?? 'ok';
          picks += 1;
        }
        modes.set(id, mode);
        order.push(id);
      }
      return modes.get(id);
    },
    /** The first spare camera the wall asked for, or null. */
    get firstSpareId() {
      return firstSpareId;
    },
    idOf(mode) {
      for (const [id, each] of modes) if (each === mode) return id;
      return null;
    },
  };
}

/**
 * Whether a request is one of the wall's pictures: the frame route read
 * with fetch(). The panel, the cards and the projection plane use images.
 */
export function isWallFrameRequest(url, resourceType) {
  return (
    url.pathname.startsWith('/api/cctv/frame/') &&
    (resourceType === 'fetch' || resourceType === 'xhr')
  );
}

/** Great-circle distance in metres. */
export function distanceMetres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** True when no daylight tile follows a night tile. */
export function dayBeforeNight(skies) {
  const firstNight = skies.indexOf('night');
  return firstNight < 0 || !skies.slice(firstNight).includes('day');
}

/**
 * Whether every tile's Day or Night tag agrees with its group in the order
 * (second polish pass, N1). The group (`sky`, from the tile's
 * `data-daylight`) is the sun at least 8 degrees up; the tag (`tag`, from
 * its `data-sky`) is the sun above the horizon. So a tile of the daylight
 * group always reads Day, and one of the other group may read either.
 * @param {{sky: string, tag: string}[]} tiles
 */
export function tagsAgree(tiles) {
  return (
    tiles.length > 0 &&
    tiles.every(
      (tile) =>
        (tile.tag === 'day' || tile.tag === 'night') &&
        (tile.sky !== 'day' || tile.tag === 'day'),
    )
  );
}

/**
 * Compares the tiles as the wall first named them (the pick) with the tiles
 * now shown: which boxes hold a replacement, whether every other box still
 * holds its own camera (nothing moved), and whether those kept tiles are
 * still daylight before night. A camera of the pick shown in another box
 * counts as moved.
 * @param {{id: string, sky: string}[]} first
 * @param {{id: string, sky: string}[]} now
 */
export function replacedSlots(first, now) {
  const firstIds = new Set(first.map((tile) => tile.id));
  const replaced = [];
  let kept = first.length > 0 && first.length === now.length;
  const keptSkies = [];
  now.forEach((tile, slot) => {
    if (tile.id === first[slot]?.id) keptSkies.push(tile.sky);
    else if (firstIds.has(tile.id)) kept = false;
    else replaced.push(slot);
  });
  return {
    kept,
    keptOrder: dayBeforeNight(keptSkies),
    replaced,
  };
}

/**
 * Splits console lines into the app's own and the ones Chrome writes for an
 * error status the script itself sent on purpose: "Failed to load resource:
 * ... status of 500" at the address of a wall request the script answered
 * with 500. Never more lines are set aside than such answers were sent; any
 * other line, or one too many, stays with the app's.
 * @param {{type: string, text: string, where?: string}[]} events
 * @param {{path: string}[]} served500 The script's own 500 answers.
 */
export function setAsideOwn500(events, served500) {
  const budget = new Map();
  for (const { path: own } of served500)
    budget.set(own, (budget.get(own) ?? 0) + 1);
  const own = [];
  const app = [];
  for (const event of events) {
    let where = '';
    try {
      where = event.where ? new URL(event.where).pathname : '';
    } catch {
      where = '';
    }
    const left = budget.get(where) ?? 0;
    if (
      event.type === 'error' &&
      /^Failed to load resource: the server responded with a status of 500\b/.test(
        event.text,
      ) &&
      left > 0
    ) {
      budget.set(where, left - 1);
      own.push(event);
    } else app.push(event);
  }
  return { own, app };
}

/**
 * A console line or page error as the script stores and prints it: its text
 * and address with keys and tokens masked by the repository's `redact` (as
 * qa-all-layers.mjs does), so a run on a server with real keys never prints
 * the browser's Google key or the Cesium ion token. The text is masked
 * before it is cut to 300 characters, so a cut never leaves the start of a
 * key unmasked.
 * @param {{at: number, type: string, text: *, where?: string}} line
 */
export function consoleRecord({ at, type, text, where }) {
  const record = { at, type, text: redact(text).slice(0, 300) };
  if (where !== undefined) record.where = redact(where);
  return record;
}

/**
 * Whether a box whose first spare was offline too took a second spare
 * (polish round A3): the offline spare and the cameras that failed are no
 * longer shown, and every box that holds a replacement shows a picture (as
 * many as the cameras that failed).
 * @param {{id: string}[]} first The tiles as the wall first named them.
 * @param {{id: string, state: string, hasFrame: boolean}[]} now
 * @param {{failedIds: string[], spareId: ?string}} options
 */
export function secondReplacement(first, now, { failedIds = [], spareId }) {
  const shown = (now || []).map((tile) => tile.id);
  const replaced = (now || []).filter(
    (tile, slot) => tile.id !== first?.[slot]?.id,
  );
  const spareShown = Boolean(spareId) && shown.includes(spareId);
  const ok =
    Boolean(spareId) &&
    !spareShown &&
    failedIds.every((id) => Boolean(id) && !shown.includes(id)) &&
    replaced.length >= failedIds.length &&
    replaced.every(
      (tile) =>
        tile.hasFrame && (tile.state === 'live' || tile.state === 'stale'),
    );
  return {
    ok,
    spareShown,
    replaced: replaced.map((tile) => `${tile.id}:${tile.state}`),
  };
}

/** Whether every id belongs to a different operator. */
export function distinctOperators(ids, operatorOf) {
  const operators = ids.map((id) => operatorOf.get(id) ?? `unknown:${id}`);
  return new Set(operators).size === operators.length;
}

/** The address's origin when it is this machine's, else null. */
export function localOrigin(address) {
  try {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol)) return null;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

// ── The run ────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(address, timeoutMs = 5000) {
  try {
    const response = await fetch(address, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** A launched browser on --url, or the Mac app's window through --connect. */
async function openPage(puppeteer, options) {
  if (!options.connect) {
    const reachable = await fetchJson(`${options.url}/api/setup/status`, 15000);
    if (!reachable.status)
      throw new Error(`No server answers at ${options.url}`);
    const browser = await puppeteer.launch({
      headless: !options.headful,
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
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    return {
      browser,
      page,
      origin: options.url,
      mode: 'launch',
      startUrl: null,
      close: () => browser.close(),
    };
  }
  // As scripts/qa-all-layers.mjs openSession attaches: wait for the
  // debugging endpoint, pick the app's page by its local origin, and confirm
  // a God's Eye View server answers there.
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    ready = (await fetchJson(`${options.connect}/json/version`)).status === 200;
    if (!ready) await sleep(1000);
  }
  if (!ready)
    throw new Error(
      `No debugging endpoint answered at ${options.connect}/json/version within 60 s`,
    );
  const browser = await puppeteer.connect({
    browserURL: options.connect,
    defaultViewport: null,
    protocolTimeout: 300_000,
  });
  const wanted = options.urlGiven ? options.url : null;
  let page = null;
  let origin = null;
  const pageDeadline = Date.now() + 180_000;
  while (!page && Date.now() < pageDeadline) {
    for (const candidate of await browser.pages()) {
      const found = localOrigin(candidate.url());
      if (found && (!wanted || found === wanted)) {
        page = candidate;
        origin = found;
        break;
      }
    }
    if (!page) await sleep(1000);
  }
  if (!page) {
    browser.disconnect();
    throw new Error(`No Mixantir window found through ${options.connect}`);
  }
  const setup = await fetchJson(`${origin}/api/setup/status`);
  if (setup.status !== 200 || !Array.isArray(setup.body?.keys)) {
    browser.disconnect();
    throw new Error(`No Mixantir server at ${origin}`);
  }
  await page.bringToFront();
  return {
    browser,
    page,
    origin,
    mode: 'connect',
    startUrl: page.url(),
    close: async () => browser.disconnect(),
  };
}

async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 3;
    return;
  }
  const { default: puppeteer } = await import('puppeteer');
  const cameras = fixtureCameras();
  const operatorOf = new Map(
    cameras.map((camera) => [camera.id, camera.provider]),
  );
  const cameraById = new Map(cameras.map((camera) => [camera.id, camera]));
  // The spares are the pick's bench in the hour of the first wall request,
  // as the page's layer picks them (every fixture camera is a still camera).
  const modes = createFrameModes(MISBEHAVING, {
    spares: () =>
      pickWorldCameras(
        cameras.map((camera) => ({ ...camera, still: true })),
        { nowMs: Date.now() },
      ).bench.map((pick) => pick.id),
    firstSpare: 'offline',
  });
  const held = new Set();

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
    );
    if (!ok) failures += 1;
    return ok;
  };
  const skip = (name, why) => console.log(`[SKIP] ${name} — ${why}`);
  const info = (name, detail) =>
    console.log(
      `[INFO] ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`,
    );

  let session;
  try {
    session = await openPage(puppeteer, options);
  } catch (error) {
    console.log(`[FAIL] ${redact(error?.message || error)}`);
    process.exitCode = 1;
    return;
  }
  const { page, origin } = session;
  fs.mkdirSync(options.shots, { recursive: true });
  const shot = (name) =>
    page
      .screenshot({ path: path.join(options.shots, `${name}.png`) })
      .catch((error) =>
        console.log(`(screenshot ${name}: ${redact(error?.message || error)})`),
      );

  // ── What the page asks for ──
  const cctvRequests = [];
  const wall = [];
  const wallOf = new WeakMap();
  let inFlight = 0;
  let maxInFlight = 0;
  const settleWall = (request, outcome) => {
    const entry = wallOf.get(request);
    if (!entry || entry.end) return;
    entry.end = Date.now();
    entry.outcome = outcome;
    inFlight = Math.max(0, inFlight - 1);
  };
  const intercepting = !options.live;
  // The script's own 500 answers (the failing tile), for the console check.
  const served500 = [];
  const respond = (request, response) =>
    request.respond(response).catch(() => {
      // Aborted by the page meanwhile.
    });
  const json = (request, body, status = 200) =>
    respond(request, {
      status,
      contentType: 'application/json',
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify(body),
    });
  page.on('request', (request) => {
    let url;
    try {
      url = new URL(request.url());
    } catch {
      if (intercepting) void request.continue().catch(() => {});
      return;
    }
    const own = url.origin === origin;
    const type = request.resourceType();
    if (own && url.pathname.startsWith('/api/cctv/'))
      cctvRequests.push({ path: url.pathname, type, at: Date.now() });
    const isWall = own && isWallFrameRequest(url, type);
    let mode = 'ok';
    if (isWall) {
      const id = decodeURIComponent(
        url.pathname.slice('/api/cctv/frame/'.length),
      );
      mode = intercepting ? modes.assign(id) : 'live';
      const entry = {
        id,
        search: redact(url.search),
        lastGood: url.searchParams.get('lastGood') === '1',
        at: Date.now(),
        end: 0,
        outcome: '',
        mode,
      };
      wall.push(entry);
      wallOf.set(request, entry);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
    }
    if (!intercepting) return;
    if (!own || !url.pathname.startsWith('/api/')) {
      void request.continue().catch(() => {});
      return;
    }
    if (url.pathname === '/api/cctv/sources')
      return void json(request, fixtureCatalog(cameras));
    if (url.pathname === '/api/cctv/health')
      return void json(request, healthRows(cameras));
    if (url.pathname === '/api/cctv/status')
      return void json(request, {
        packs: fixtureCatalog(cameras).packs,
        budgets: [],
      });
    if (url.pathname.startsWith('/api/cctv/media/'))
      return void json(request, { error: 'Live stream unavailable' }, 503);
    if (url.pathname.startsWith('/api/cctv/frame/')) {
      if (mode === 'hang') return void held.add(request);
      if (mode === 'error') {
        served500.push({ path: url.pathname, at: Date.now() });
        return void json(request, { error: 'Internal error' }, 500);
      }
      const id = decodeURIComponent(
        url.pathname.slice('/api/cctv/frame/'.length),
      );
      return void respond(request, {
        status: 200,
        contentType: 'image/png',
        headers: {
          'Cache-Control': 'no-store',
          'X-CCTV-Frame-State': mode === 'offline' ? 'offline' : 'live',
          'X-CCTV-Frame-Age-Ms': '2000',
        },
        body: picture(id),
      });
    }
    if (url.pathname.startsWith('/api/cctv/'))
      return void json(request, { error: 'Not stubbed' }, 404);
    if (url.pathname === '/api/terrain/heights') {
      const points = (url.searchParams.get('points') || '')
        .split(';')
        .filter(Boolean);
      return void json(request, {
        results: points.map((point) => {
          const [lon, lat] = point.split(',').map(Number);
          return { lon, lat, elevation: 0, geoid: 0, ellipsoid: 0 };
        }),
      });
    }
    void request.continue().catch(() => {});
  });
  page.on('requestfinished', (request) => settleWall(request, 'answered'));
  page.on('requestfailed', (request) =>
    settleWall(request, request.failure()?.errorText || 'failed'),
  );

  // ── Console, page errors and reloads ──
  const consoleEvents = [];
  page.on('console', (message) => {
    const type = message.type();
    if (type !== 'error' && type !== 'warn' && type !== 'warning') return;
    const where = message.location()?.url || '';
    if (where && !where.startsWith(origin)) return;
    consoleEvents.push(
      consoleRecord({ at: Date.now(), type, text: message.text(), where }),
    );
  });
  page.on('pageerror', (error) =>
    consoleEvents.push(
      consoleRecord({
        at: Date.now(),
        type: 'pageerror',
        text: String(error?.message || error),
      }),
    ),
  );
  let documentLoads = 0;
  let expectedLoads = 0;
  const cdp = await page.createCDPSession();
  await cdp.send('Page.enable');
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (!frame.parentId) documentLoads += 1;
  });

  const until = (fn, timeout, arg) =>
    page.waitForFunction(fn, { timeout, polling: 100 }, arg).then(
      () => true,
      () => false,
    );
  const load = async (query = '') => {
    expectedLoads += 1;
    await page.goto(`${origin}/?welcome=0${query}`, {
      waitUntil: 'domcontentloaded',
    });
    const ready = await until(
      () =>
        window.__godsEyeView?.dataManager?.layers?.has('cctv') &&
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      90000,
    );
    if (!ready) throw new Error('The app did not finish loading within 90 s');
    return until(
      () => Boolean(document.getElementById('camera-wall-open')),
      30000,
    );
  };
  const camerasOn = () =>
    page.evaluate(() =>
      Boolean(window.__godsEyeView?.dataManager?.isEnabled?.('cctv')),
    );
  const activeId = () =>
    page.evaluate(() => {
      try {
        return (
          window.__godsEyeView.dataManager.layers
            .get('cctv')
            .module.getUIState().activeCameraId ?? null
        );
      } catch {
        return null;
      }
    });
  /**
   * Clicks the pill and measures until the dialog shows 12 boxes. It also
   * records the tiles as the wall first names them (camera and sky, in
   * order): that is the world pick, before any answer can replace a tile.
   * A MutationObserver reads them in the same task as Vue's DOM update, so
   * no frame answer (a later task) can come first.
   */
  const clickPill = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const pill = document.getElementById('camera-wall-open');
          if (!pill)
            return resolve({
              clicked: false,
              ms: null,
              boxes: 0,
              firstTiles: null,
            });
          let firstTiles = null;
          const readFirst = () => {
            if (firstTiles) return;
            const named = document.querySelectorAll(
              '#camera-wall .camera-wall-tile[data-camera-id]',
            );
            if (named.length < 12) return;
            // sky: the tile's group in the daylight-first order (the sun
            // at least 8 degrees up); tag: its Day or Night tag (the sun
            // above the horizon).
            firstTiles = [...named].map((tile) => ({
              id: tile.dataset.cameraId,
              sky: tile.hasAttribute('data-daylight') ? 'day' : 'night',
              tag:
                tile.querySelector('.camera-wall-tile__sky')?.dataset.sky ?? '',
              state: tile.dataset.state ?? '',
            }));
          };
          const observer = new MutationObserver(readFirst);
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
          });
          const start = performance.now();
          pill.click();
          let shown = null;
          const tick = () => {
            readFirst();
            const dialog = document.getElementById('camera-wall');
            const boxes =
              dialog?.querySelectorAll('.camera-wall-tile').length ?? 0;
            const ms = performance.now() - start;
            if (!shown && dialog && boxes >= 12)
              shown = { ms, boxes, phase: dialog.dataset.phase };
            if ((shown && firstTiles) || ms > 15000) {
              observer.disconnect();
              return resolve({
                clicked: true,
                ms: shown?.ms ?? null,
                boxes: shown?.boxes ?? boxes,
                phase: shown?.phase ?? dialog?.dataset.phase ?? null,
                firstTiles,
              });
            }
            setTimeout(tick, 5);
          };
          tick();
        }),
    );
  /** The wall as shown: phase, boxes, count line and every tile. */
  const readWall = () =>
    page.evaluate(() => {
      const dialog = document.getElementById('camera-wall');
      if (!dialog) return null;
      const painted = (canvas) => {
        try {
          const { data } = canvas
            .getContext('2d')
            .getImageData(0, 0, canvas.width, canvas.height);
          for (let i = 0; i < data.length; i += 4 * 211)
            if (data[i + 3] > 0 && data[i] + data[i + 1] + data[i + 2] > 24)
              return true;
        } catch {
          // An unreadable canvas counts as not painted.
        }
        return false;
      };
      return {
        phase: dialog.dataset.phase ?? '',
        boxes: dialog.querySelectorAll('.camera-wall-tile').length,
        images: document.querySelectorAll('#camera-wall img').length,
        count:
          dialog.querySelector('.camera-wall__count')?.textContent.trim() ?? '',
        tiles: [
          ...dialog.querySelectorAll('.camera-wall-tile[data-camera-id]'),
        ].map((tile) => ({
          id: tile.dataset.cameraId,
          state: tile.dataset.state ?? '',
          hasFrame: tile.hasAttribute('data-has-frame'),
          sky: tile.hasAttribute('data-daylight') ? 'day' : 'night',
          tag: tile.querySelector('.camera-wall-tile__sky')?.dataset.sky ?? '',
          words: (
            tile.querySelector(
              '.camera-wall-tile__state, .camera-wall-tile__wait',
            )?.textContent ?? ''
          ).trim(),
          painted:
            tile.hasAttribute('data-has-frame') &&
            painted(tile.querySelector('canvas')),
        })),
      };
    });
  const paintedCount = (view) =>
    view?.tiles.filter((tile) => tile.painted).length ?? 0;
  const brokenImages = [];
  const sampleImages = async (step) => {
    const images = await page
      .evaluate(() => document.querySelectorAll('#camera-wall img').length)
      .catch(() => 0);
    if (images) brokenImages.push({ step, images });
  };
  const eyeTo = (id) =>
    page.evaluate(
      (target) => {
        const c = window.__godsEyeView?.viewer?.camera?.positionCartographic;
        if (!c || !target) return null;
        const rad = Math.PI / 180;
        const lat = c.latitude / rad;
        const lon = c.longitude / rad;
        const dLat = (target.lat - lat) * rad;
        const dLon = (target.lon - lon) * rad;
        const h =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(lat * rad) *
            Math.cos(target.lat * rad) *
            Math.sin(dLon / 2) ** 2;
        const ground = 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
        return {
          ground,
          height: c.height,
          metres: Math.hypot(ground, c.height || 0),
        };
      },
      cameraById.get(id) ?? null,
    );
  const shellState = () =>
    page.evaluate(() => {
      const hud = document.getElementById('intel-hud');
      const style = hud ? getComputedStyle(hud) : null;
      return {
        hud: hud
          ? {
              className: hud.className,
              hidden: hud.hidden,
              display: style.display,
              visibility: style.visibility,
            }
          : null,
        cameras: Boolean(
          window.__godsEyeView?.dataManager?.isEnabled?.('cctv'),
        ),
        style:
          document.getElementById('active-style-name')?.textContent.trim() ??
          '',
      };
    });
  const panelFrame = (id) =>
    page.evaluate((cameraId) => {
      const panel = document.getElementById('cctv-panel');
      const image = document.getElementById('cctv-frame');
      return {
        panelOpen: Boolean(panel) && !panel.classList.contains('collapsed'),
        loaded:
          Boolean(image?.complete && image.naturalWidth > 0) &&
          image.dataset.cameraId === cameraId &&
          Boolean(
            document
              .getElementById('cctv-frame-wrap')
              ?.classList.contains('has-frame'),
          ),
      };
    }, id);

  /** Step 2: open the wall and judge its first pictures. Returns what it saw. */
  const openAndJudge = async (label, shotName = null) => {
    const before = wall.length;
    const opened = await clickPill();
    const clickedAt = Date.now();
    if (shotName) await shot(shotName);
    check(
      `${label}2. the dialog shows 12 boxes within 300 ms`,
      opened.clicked &&
        opened.ms !== null &&
        opened.ms <= 300 &&
        opened.boxes >= 12,
      { ...opened, firstTiles: undefined },
    );
    const first = opened.firstTiles ?? [];
    check(
      `${label}2. the world pick puts daylight tiles before night tiles`,
      first.length === 12 &&
        first.every((tile) => tile.state === 'loading') &&
        dayBeforeNight(first.map((tile) => tile.sky)),
      first.map((tile) => `${tile.sky}:${tile.state}`),
    );
    check(
      `${label}2. every daylight tile is tagged Day`,
      first.length === 12 && tagsAgree(first),
      first.map((tile) => `${tile.sky}:${tile.tag}`),
    );
    let view = await readWall();
    while (paintedCount(view) < 10 && Date.now() - clickedAt < 10000) {
      await sleep(250);
      await sampleImages(`${label}2`);
      view = await readWall();
    }
    check(
      `${label}2. at least 10 painted pictures within 10 s`,
      paintedCount(view) >= 10,
      {
        painted: paintedCount(view),
        phase: view?.phase,
        states: view?.tiles.map((tile) => tile.state),
      },
    );
    const ids = view?.tiles.map((tile) => tile.id) ?? [];
    check(
      `${label}2. twelve tiles of twelve operators`,
      ids.length === 12 && distinctOperators(ids, operatorOf),
      ids.map((id) => operatorOf.get(id) ?? id),
    );
    // A tile whose first answer failed is replaced in its own box by the
    // next spare camera, whose sky may differ (the spares are what is left
    // after the dozen, so they are night cameras once any tile is). Every
    // other tile keeps its box and the pick's order.
    const replacement = replacedSlots(first, view?.tiles ?? []);
    check(
      `${label}2. every tile that was not replaced keeps its box and the daylight-first order`,
      replacement.kept && replacement.keptOrder,
      replacement,
    );
    info(`${label}2. skies after replacements`, {
      skies: view?.tiles.map((tile) => tile.sky),
      tags: view?.tiles.map((tile) => tile.tag),
      replacedSlots: replacement.replaced,
    });
    const asked = wall.slice(before);
    check(
      `${label}2. every wall request carries lastGood=1`,
      asked.length > 0 && asked.every((entry) => entry.lastGood),
      asked.filter((entry) => !entry.lastGood).map((entry) => entry.search),
    );
    check(
      `${label}2. never more than 4 wall requests in flight`,
      maxInFlight <= 4,
      { maxInFlight },
    );
    return { opened, clickedAt, view };
  };

  /** Step 6: dive to the third tile. */
  const diveAndJudge = async (label, { panel = true } = {}) => {
    const handles = await page.$$(
      '#camera-wall .camera-wall-tile[data-camera-id]',
    );
    const id = await handles[2]?.evaluate((tile) => tile.dataset.cameraId);
    if (!id) {
      check(`${label}6. the third tile can be clicked`, false, {
        tiles: handles.length,
      });
      return null;
    }
    await handles[2].click();
    const gone = await until(
      () => !document.getElementById('camera-wall'),
      1000,
    );
    check(`${label}6. a click on the third tile closes the wall`, gone);
    const start = Date.now();
    let eye = null;
    let active = null;
    while (Date.now() - start < 6000) {
      active = await activeId();
      eye = await eyeTo(id);
      if (active === id && eye && eye.metres < 5000) break;
      await sleep(200);
    }
    check(`${label}6. the tile's camera is active`, active === id, {
      active,
      id,
    });
    check(
      `${label}6. the eye is within 5 km of it within 6 s`,
      Boolean(eye && eye.metres < 5000),
      eye,
    );
    const frameStart = Date.now();
    let frame = await panelFrame(id);
    while (!frame.loaded && Date.now() - frameStart < 10000) {
      await sleep(250);
      frame = await panelFrame(id);
    }
    check(
      `${label}6. the panel shows the camera's picture`,
      frame.loaded,
      frame,
    );
    if (panel)
      check(`${label}6. the camera panel is open`, frame.panelOpen, frame);
    else info(`${label}6. the camera panel on a phone (its sheet)`, frame);
    return id;
  };

  const camerasAtStart = { known: false, on: false };
  let reloaded = false;
  try {
    if (intercepting) await page.setRequestInterception(true);
    const pillShown = await load();
    camerasAtStart.on = await camerasOn();
    camerasAtStart.known = true;

    if (options.live) await runLive(pillShown);
    else await runFixtures(pillShown);
  } catch (error) {
    failures += 1;
    console.log(`[FAIL] the run stopped: ${redact(error?.message || error)}`);
  } finally {
    if (documentLoads > expectedLoads) reloaded = true;
    for (const request of held)
      await request.respond({ status: 503, body: '' }).catch(() => {});
    held.clear();
    if (session.mode === 'connect') {
      // Leave the owner's app as it was: Cameras as found, the window on its
      // own address, no emulated size, no interception.
      try {
        if (camerasAtStart.known)
          await page.evaluate(
            (on) =>
              window.__godsEyeView?.dataManager?.setEnabled?.('cctv', on, {
                origin: 'programmatic',
              }),
            camerasAtStart.on,
          );
        await page.setViewport(null).catch(() => {});
        if (intercepting)
          await page.setRequestInterception(false).catch(() => {});
        expectedLoads += 1;
        if (session.startUrl)
          await page
            .goto(session.startUrl, { waitUntil: 'domcontentloaded' })
            .catch(() => {});
      } catch {
        // The window may have gone; nothing is left to restore then.
      }
    }
    await session.close().catch(() => {});
  }
  if (reloaded)
    console.log(
      '[FAIL] the page reloaded during the run (another track saved a file?)',
    );
  console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
  process.exitCode = reloaded ? 2 : failures ? 1 : 0;

  /** Steps 1 to 8 on the stubbed cameras. */
  async function runFixtures(pillShown) {
    // 1. At rest, once the loading cover has faded out (0.8 s, controls.css).
    await until(() => {
      const cover = document.getElementById('loading-screen');
      return !cover || getComputedStyle(cover).visibility === 'hidden';
    }, 5000);
    await sleep(500);
    await shot('01-rest');
    const rest = await page.evaluate(() => ({
      wall: Boolean(document.getElementById('camera-wall')),
      dialogs: document.querySelectorAll('dialog[open]').length,
    }));
    check('1. the LIVE pill is shown', pillShown);
    if (!pillShown)
      throw new Error(
        'No #camera-wall-open: the wall is not wired (CAMERA_WALL_ENABLED or I-WIRE)',
      );
    check('1. no wall in the DOM at rest', !rest.wall, rest);
    if (camerasAtStart.on)
      skip(
        '1. no /api/cctv/ request at rest',
        'Cameras were already on when the page loaded',
      );
    else
      check(
        '1. no /api/cctv/ request at rest',
        cctvRequests.length === 0,
        cctvRequests.map((entry) => entry.path),
      );
    const firstClickAt = Date.now();

    // 2. Open.
    const {
      opened,
      clickedAt,
      view: first,
    } = await openAndJudge('', '02a-opening');
    check(
      '2. the header counts the 30 cameras',
      /\b30\b/.test(first?.count ?? ''),
      first?.count,
    );
    await shot('02-wall');

    // 3. A hanging, an offline and a failing tile.
    const hungId = modes.idOf('hang');
    const offlineId = modes.idOf('offline');
    const errorId = modes.idOf('error');
    if (!hungId)
      skip(
        '3. the hanging tile reads SLOW after 3 s',
        'the wall asked for fewer than 4 cameras',
      );
    else {
      const hungAt =
        wall.find((entry) => entry.id === hungId)?.at ?? Date.now();
      await sleep(Math.max(0, hungAt + 3500 - Date.now()));
      const view = await readWall();
      const tile = view?.tiles.find((each) => each.id === hungId);
      check(
        '3. the hanging tile reads SLOW after 3 s',
        Boolean(
          tile &&
          tile.state === 'slow' &&
          !tile.hasFrame &&
          /SLOW/.test(tile.words),
        ),
        tile ?? { missing: hungId },
      );
    }
    let replaced = false;
    let second = null;
    const firstIds = (opened.firstTiles ?? []).map((tile) => ({ id: tile.id }));
    let view = await readWall();
    while (Date.now() - clickedAt < 15000) {
      await sampleImages('3');
      view = await readWall();
      const ids = view?.tiles.map((tile) => tile.id) ?? [];
      replaced =
        ids.length === 12 &&
        !ids.includes(offlineId) &&
        !ids.includes(errorId) &&
        distinctOperators(ids, operatorOf);
      second = secondReplacement(firstIds, view?.tiles ?? [], {
        failedIds: [offlineId, errorId],
        spareId: modes.firstSpareId,
      });
      if (replaced && second.ok) break;
      await sleep(250);
    }
    if (!offlineId || !errorId)
      skip(
        '3. the offline and the failing tile are replaced',
        'the wall asked for fewer than 9 cameras',
      );
    else
      check(
        '3. the offline and the failing tile are replaced by other operators within 15 s',
        replaced,
        {
          offlineId,
          errorId,
          shown: view?.tiles.map((tile) => tile.id),
        },
      );
    if (!modes.firstSpareId)
      skip(
        '3. a box whose spare is offline too takes a second spare',
        'the wall asked for no spare camera',
      );
    else
      check(
        '3. a box whose spare is offline too takes a second spare, with a picture, within 15 s (A3)',
        Boolean(second?.ok),
        { spareId: modes.firstSpareId, ...second },
      );
    check(
      '3. the wall never shows an <img>',
      brokenImages.length === 0,
      brokenImages,
    );
    await shot('03-states');

    // 4. Thirty seconds later.
    await sleep(30000);
    const asks = new Map();
    for (const entry of wall) asks.set(entry.id, (asks.get(entry.id) ?? 0) + 1);
    const twice = [...asks].filter(([id, n]) => n > 1 && id !== hungId);
    check(
      '4. no camera that answered was asked twice',
      twice.length === 0,
      twice,
    );
    if (hungId)
      info('4. requests for the hanging camera', {
        id: hungId,
        count: asks.get(hungId) ?? 0,
      });
    check('4. at most 18 wall requests in total', wall.length <= 18, {
      total: wall.length,
    });
    check('4. never more than 4 wall requests in flight', maxInFlight <= 4, {
      maxInFlight,
    });

    // 5. App shortcuts stay out of the open wall.
    const shellBefore = await shellState();
    await page.focus('#camera-wall .camera-wall-tile[data-camera-id]');
    for (const key of ['h', 'c', '1', '2']) {
      await page.keyboard.press(key);
      await sleep(150);
    }
    await sleep(500);
    const shellAfter = await shellState();
    check(
      '5. h, c, 1 and 2 change neither the HUD, nor Cameras, nor the style',
      JSON.stringify(shellBefore) === JSON.stringify(shellAfter),
      { before: shellBefore, after: shellAfter },
    );
    // A click on an empty part of the sheet (its title) must keep the focus
    // in the sheet, or the next keys reach the app behind it (C would switch
    // Cameras off and close the wall).
    const shellBeforeTitle = await shellState();
    await page.click('#camera-wall-title');
    const focusAfterTitle = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        inSheet: Boolean(
          document.getElementById('camera-wall')?.contains(active),
        ),
        tag: active?.tagName ?? null,
        id: active?.id ?? '',
      };
    });
    for (const key of ['c', 'h', '1', '2']) {
      await page.keyboard.press(key);
      await sleep(150);
    }
    await sleep(500);
    const shellAfterTitle = await shellState();
    check(
      "5. after a click on the sheet's title the focus stays in the sheet",
      focusAfterTitle.inSheet,
      focusAfterTitle,
    );
    check(
      "5. after a click on the sheet's title, c, h, 1 and 2 change neither the HUD, nor Cameras, nor the style",
      JSON.stringify(shellBeforeTitle) === JSON.stringify(shellAfterTitle),
      { before: shellBeforeTitle, after: shellAfterTitle },
    );
    check('5. the wall is still open', Boolean(await readWall()));

    // 6. Dive.
    const picked = await diveAndJudge('');
    await shot('06-dive');

    // 7. Reopen, Escape, and quiet.
    const activeBefore = await activeId();
    const reopenAt = Date.now();
    const reopened = await clickPill();
    check('7. the wall opens again', reopened.ms !== null, reopened);
    await sleep(400);
    // The wall keeps each camera's last answer across openings (fix round
    // M6). In 400 ms a fresh fill launches at most two requests (250 ms
    // apart), so ten painted boxes can only be the kept pictures.
    const again = await readWall();
    check(
      '7. the reopened wall shows the kept pictures at once (at least 10 painted within 400 ms)',
      paintedCount(again) >= 10,
      {
        painted: paintedCount(again),
        states: again?.tiles.map((tile) => tile.state) ?? null,
      },
    );
    await shot('07-reopened');
    info(
      '7. wall requests after the reopen (cameras that were due)',
      wall.filter((entry) => entry.at >= reopenAt).map((entry) => entry.id),
    );
    await page.keyboard.press('Escape');
    const closed = await until(
      () => !document.getElementById('camera-wall'),
      1000,
    );
    check('7. Escape closes the wall', closed);
    const escapedAt = Date.now();
    await sleep(15000);
    const late = wall.filter((entry) => entry.at > escapedAt + 250);
    check(
      '7. no wall request in the 15 s after Escape',
      late.length === 0,
      late.map((entry) => entry.id),
    );
    const activeAfter = await activeId();
    check(
      '7. the reopen set no active camera',
      activeAfter === activeBefore && activeBefore === picked,
      { picked, activeBefore, activeAfter },
    );

    // 8. Console, then a phone and Arabic.
    const sinceClick = consoleEvents.filter(
      (event) => event.at >= firstClickAt,
    );
    const atBoot = consoleEvents.filter((event) => event.at < firstClickAt);
    if (atBoot.length)
      info("8. console lines before the first click (not the wall's)", atBoot);
    const firstSplit = setAsideOwn500(
      sinceClick,
      served500.filter((entry) => entry.at >= firstClickAt),
    );
    if (firstSplit.own.length)
      info(
        "8. Chrome's lines for the script's own 500 answers (set aside, counted)",
        firstSplit.own,
      );
    check(
      '8. no console error or warning from the first click on',
      firstSplit.app.length === 0,
      firstSplit.app,
    );

    const passes = [];
    if (options.skipPhone) skip('8. phone pass', '--skip-phone');
    else
      passes.push({
        label: 'phone ',
        viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
        query: '',
        panel: false,
        shot: '08-phone',
      });
    if (options.skipLang) skip('8. Arabic pass', '--skip-lang');
    else
      passes.push({
        label: 'ar ',
        viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
        query: '&lang=ar',
        panel: true,
        shot: '08-ar',
      });
    for (const pass of passes) {
      const passStart = Date.now();
      maxInFlight = inFlight;
      await page.setViewport(pass.viewport);
      if (!(await load(pass.query))) {
        check(`${pass.label}1. the LIVE pill is shown`, false);
        continue;
      }
      await openAndJudge(pass.label);
      await shot(`${pass.shot}-wall`);
      await diveAndJudge(pass.label, { panel: pass.panel });
      await shot(`${pass.shot}-dive`);
      const passSplit = setAsideOwn500(
        consoleEvents.filter((event) => event.at >= passStart),
        served500.filter((entry) => entry.at >= passStart),
      );
      if (passSplit.own.length)
        info(
          `${pass.label}8. Chrome's lines for the script's own 500 answers (set aside, counted)`,
          passSplit.own,
        );
      check(
        `${pass.label}8. no console error or warning`,
        passSplit.app.length === 0,
        passSplit.app,
      );
    }
  }

  /** Step 10: the owner's keys, no stub. Timings and the count only. */
  async function runLive(pillShown) {
    check('10. the LIVE pill is shown', pillShown);
    if (!pillShown) return;
    await shot('10-live-rest');
    const started = Date.now();
    const opened = await clickPill();
    info(
      '10. seconds from the click to the dialog',
      opened.ms === null ? null : +(opened.ms / 1000).toFixed(2),
    );
    let first = null;
    let ten = null;
    let view = null;
    while (Date.now() - started < 90000 && ten === null) {
      view = await readWall();
      const painted = paintedCount(view);
      if (painted >= 1 && first === null) first = (Date.now() - started) / 1000;
      if (painted >= 10) ten = (Date.now() - started) / 1000;
      if (!view) break;
      await sleep(100);
    }
    info('10. seconds from the click to the first picture', first);
    info('10. seconds from the click to ten pictures', ten);
    info("10. the wall's camera count", view?.count ?? null);
    info('10. wall requests and most in flight', {
      total: wall.length,
      maxInFlight,
    });
    check(
      '10. every wall request carries lastGood=1',
      wall.every((entry) => entry.lastGood),
    );
    check('10. never more than 4 wall requests in flight', maxInFlight <= 4, {
      maxInFlight,
    });
    await shot('10-live-wall');
    await page.keyboard.press('Escape');
    const sinceClick = consoleEvents.filter((event) => event.at >= started);
    if (sinceClick.length)
      info('10. console lines from the click on', sinceClick);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
