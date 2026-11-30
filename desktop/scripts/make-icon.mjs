#!/usr/bin/env node
// Renders build/icon.icns from the project's own artwork (F18): the mark,
// public/brand/mark.svg (public/logo.svg when it is missing), on a true
// black tile, in the ten sizes iconutil expects. The mark's bright part (the
// ring and the core, not its faint glow) takes MARK_SHARE of the tile's
// width (SPEC 11 point 21; the design critic: about 80 %); the glow is kept
// inside the tile.
//
// Run: node scripts/make-icon.mjs (prepare-build.mjs runs it when the icon
// is missing or its sources changed: build/icon.source.json records the
// sha256 of each source the icon was made from). `sharp` is loaded from the
// project; without it the script falls back to /usr/bin/sips on
// public/icons/icon-512.png.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The ten files `iconutil -c icns` expects in an .iconset folder. */
export const ICONSET = [
  { file: 'icon_16x16.png', size: 16 },
  { file: 'icon_16x16@2x.png', size: 32 },
  { file: 'icon_32x32.png', size: 32 },
  { file: 'icon_32x32@2x.png', size: 64 },
  { file: 'icon_128x128.png', size: 128 },
  { file: 'icon_128x128@2x.png', size: 256 },
  { file: 'icon_256x256.png', size: 256 },
  { file: 'icon_256x256@2x.png', size: 512 },
  { file: 'icon_512x512.png', size: 512 },
  { file: 'icon_512x512@2x.png', size: 1024 },
];

/** What the icon is made from, relative to the project folder. */
export const ICON_SOURCES = Object.freeze([
  'public/brand/mark.svg',
  'public/logo.svg',
  'public/icons/icon-512.png',
  'desktop/scripts/make-icon.mjs',
]);

/** The record beside the icon: what it was made from. */
export const ICON_STAMP_FILE = 'icon.source.json';

const MASTER = 1024;
/** The tile: macOS's icon grid (824 of 1024), true black (the critic). */
export const TILE = Object.freeze({
  offset: 100,
  size: 824,
  radius: 185,
  fill: '#000000',
});
/** The share of the tile's width the mark's bright part takes. */
export const MARK_SHARE = 0.8;
// A pixel counts as the mark's bright part from this alpha on (the ring and
// the core; the soft glow around them stays below it).
const BRIGHT_ALPHA = 128;
// The density the bright part is measured at (4 times the SVG's own size).
const PROBE_DENSITY = 288;
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

/** The mark's file: public/brand/mark.svg, or public/logo.svg without it. */
export function markSource(projectRoot) {
  const mark = path.join(projectRoot, 'public', 'brand', 'mark.svg');
  return fs.existsSync(mark)
    ? mark
    : path.join(projectRoot, 'public', 'logo.svg');
}

/**
 * Where the mark goes in the master picture: scaled so that its bright box
 * is `share` of the tile's width, with that box's centre on the master's.
 * @param {{ size: { width: number, height: number },
 *   bright: { left: number, top: number, width: number, height: number },
 *   master: number, tile: { size: number }, share: number }} options
 *   size and bright: in the SVG's own pixels (density 72)
 * @returns {{ scale: number, width: number, height: number, left: number, top: number }}
 */
export function markPlacement({ size, bright, master, tile, share }) {
  const scale = (tile.size * share) / bright.width;
  const centreX = bright.left + bright.width / 2;
  const centreY = bright.top + bright.height / 2;
  return {
    scale,
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
    left: Math.round(master / 2 - centreX * scale),
    top: Math.round(master / 2 - centreY * scale),
  };
}

/** The box of the pixels at or above `alpha` in a raw RGBA picture. */
function brightBox(data, width, height, alpha) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      if (data[(y * width + x) * 4 + 3] >= alpha) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  return { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function loadSharp(projectRoot) {
  try {
    return createRequire(path.join(projectRoot, 'package.json'))('sharp');
  } catch {
    return null;
  }
}

async function renderMaster(sharp, markSvg, share = MARK_SHARE) {
  const tile = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${MASTER}" height="${MASTER}">` +
      `<rect x="${TILE.offset}" y="${TILE.offset}" width="${TILE.size}" height="${TILE.size}" ` +
      `rx="${TILE.radius}" ry="${TILE.radius}" fill="${TILE.fill}"/></svg>`,
  );
  const tilePng = await sharp(tile).png().toBuffer();
  // The mark's own size and its bright box, measured at 4 times that size.
  const own = await sharp(markSvg, { density: 72 }).metadata();
  const probe = await sharp(markSvg, { density: PROBE_DENSITY })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const k = PROBE_DENSITY / 72;
  const box = brightBox(
    probe.data,
    probe.info.width,
    probe.info.height,
    BRIGHT_ALPHA,
  ) ?? { left: 0, top: 0, width: probe.info.width, height: probe.info.height };
  const place = markPlacement({
    size: { width: own.width, height: own.height },
    bright: {
      left: box.left / k,
      top: box.top / k,
      width: box.width / k,
      height: box.height / k,
    },
    master: MASTER,
    tile: TILE,
    share,
  });
  const markPng = await sharp(markSvg, { density: 72 * place.scale })
    .resize(place.width, place.height, { fit: 'fill' })
    .png()
    .toBuffer();
  // The mark on a transparent master (cut to it where it reaches over),
  // then kept inside the tile's shape, then laid on the tile.
  const left = Math.max(0, place.left);
  const top = Math.max(0, place.top);
  const cut = {
    left: left - place.left,
    top: top - place.top,
    width: Math.min(place.width - (left - place.left), MASTER - left),
    height: Math.min(place.height - (top - place.top), MASTER - top),
  };
  const markOnly = await sharp(markPng).extract(cut).png().toBuffer();
  const layer = await sharp({
    create: {
      width: MASTER,
      height: MASTER,
      channels: 4,
      background: TRANSPARENT,
    },
  })
    .composite([{ input: markOnly, left, top }])
    .png()
    .toBuffer();
  const inTile = await sharp(layer)
    .composite([{ input: tilePng, blend: 'dest-in' }])
    .png()
    .toBuffer();
  return sharp(tilePng)
    .composite([{ input: inTile, left: 0, top: 0 }])
    .png()
    .toBuffer();
}

/**
 * The 1024 px master of the icon from `markSvg` (for a look at it beside
 * the old one; makeIcon uses the same).
 */
export async function renderIconMaster({ projectRoot, markSvg, share }) {
  const sharp = loadSharp(projectRoot);
  if (!sharp) throw new Error('sharp could not be loaded');
  return renderMaster(sharp, markSvg, share);
}

/**
 * The sha256 of every icon source (null for one that is missing).
 * @param {{ projectRoot: string, readFile?: (file: string) => Buffer }} options
 * @returns {{ version: 1, sources: Record<string, string|null> }}
 */
export function iconStamp({ projectRoot, readFile = fs.readFileSync }) {
  const sources = {};
  for (const name of ICON_SOURCES) {
    try {
      sources[name] = crypto
        .createHash('sha256')
        .update(readFile(path.join(projectRoot, name)))
        .digest('hex');
    } catch {
      sources[name] = null;
    }
  }
  return { version: 1, sources };
}

/**
 * Whether the icon must be made (again): it is missing, it has no readable
 * record of its sources, or a source changed since. The icon is git-ignored
 * build output, so a new logo arriving by a merge would otherwise leave the
 * old icon in place for good.
 * @param {{ iconExists: boolean, recorded: string|null, current: { version: 1, sources: Record<string, string|null> } }} options
 *   recorded: the text of build/icon.source.json, or null when there is none
 * @returns {{ build: boolean, why: 'missing'|'no-record'|'changed'|'same', changed?: string[] }}
 */
export function iconNeedsBuild({ iconExists, recorded, current }) {
  if (!iconExists) return { build: true, why: 'missing' };
  let old = null;
  try {
    old = recorded === null ? null : JSON.parse(recorded);
  } catch {
    old = null;
  }
  if (
    !old ||
    old.version !== 1 ||
    !old.sources ||
    typeof old.sources !== 'object'
  )
    return { build: true, why: 'no-record' };
  const changed = Object.keys(current.sources).filter(
    (name) => old.sources[name] !== current.sources[name],
  );
  if (changed.length > 0) return { build: true, why: 'changed', changed };
  return { build: false, why: 'same' };
}

/**
 * Builds `<desktopDir>/build/icon.icns` (and the `.iconset` folder beside it).
 * @param {{ projectRoot: string, desktopDir: string, warn?: (text: string) => void }} options
 * @returns {Promise<{ icnsPath: string, method: 'sharp'|'sips' }>}
 */
export async function makeIcon({
  projectRoot,
  desktopDir,
  warn = console.warn,
}) {
  const buildDir = path.join(desktopDir, 'build');
  const iconsetDir = path.join(buildDir, 'icon.iconset');
  const icnsPath = path.join(buildDir, 'icon.icns');
  fs.mkdirSync(iconsetDir, { recursive: true });

  const sharp = loadSharp(projectRoot);
  let method;
  if (sharp) {
    const master = await renderMaster(
      sharp,
      fs.readFileSync(markSource(projectRoot)),
    );
    for (const { file, size } of ICONSET) {
      await sharp(master)
        .resize(size, size)
        .png()
        .toFile(path.join(iconsetDir, file));
    }
    method = 'sharp';
  } else {
    const source = path.join(projectRoot, 'public', 'icons', 'icon-512.png');
    warn(`make-icon: sharp could not be loaded; using sips on ${source}`);
    for (const { file, size } of ICONSET) {
      execFileSync(
        '/usr/bin/sips',
        [
          '-z',
          String(size),
          String(size),
          source,
          '--out',
          path.join(iconsetDir, file),
        ],
        { stdio: 'ignore' },
      );
    }
    method = 'sips';
  }
  execFileSync(
    '/usr/bin/iconutil',
    ['-c', 'icns', iconsetDir, '-o', icnsPath],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  // Written last: an icon that failed half-way has no record and is made
  // again next time.
  fs.writeFileSync(
    path.join(buildDir, ICON_STAMP_FILE),
    `${JSON.stringify(iconStamp({ projectRoot }), null, 2)}\n`,
  );
  return { icnsPath, method };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const desktopDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const projectRoot = fs.realpathSync(path.resolve(desktopDir, '..'));
  makeIcon({ projectRoot, desktopDir })
    .then(({ method }) =>
      console.log(`make-icon: wrote build/icon.icns (${method})`),
    )
    .catch((error) => {
      console.error(`make-icon: ${error.message}`);
      process.exitCode = 1;
    });
}
