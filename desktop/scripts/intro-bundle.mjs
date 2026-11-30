#!/usr/bin/env node
// Builds generated/intro/, everything the launch overlay page
// (src/ui/intro.html) loads (SPEC 6 and 10):
//   overlay.js       one classic script: the project's src/intro/hosts/shell.js
//                    bundled with the project's own esbuild
//   intro.css        a copy of the project's src/intro/intro.css
//   <pictures>       every picture in the project's public/intro/
//   wordmark.svg     the project's public/brand/wordmark.svg
//   media/intro.mp4, media/loading.mp3   the opening video and the song
// A missing source file stops the build with a message that names it, and
// so does a picture the look table (src/intro/data/look.json) names that is
// not in public/intro/; missing media only warn (the overlay then starts at
// the logo, silent).
//
// Run: node scripts/intro-bundle.mjs (builds desktop/generated/intro from
// the project above desktop/). prepare-build.mjs calls buildIntroBundle.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What Electron 45 runs (Chromium 140). */
export const INTRO_TARGET = 'chrome140';

/**
 * The esbuild series the overlay is built with: the project gets it as
 * Vite's dependency, pinned by its lock file. Node also finds one in a
 * folder above the project when the project has none; another series only
 * warns.
 */
export const ESBUILD_SERIES = '0.25.';

const PICTURE = /\.(?:png|webp|jpe?g|avif|gif|svg)$/i;

/** Files the overlay cannot do without, relative to the project. */
export const REQUIRED_SOURCES = Object.freeze({
  script: 'src/intro/hosts/shell.js',
  style: 'src/intro/intro.css',
  plate: 'public/intro/plate.png',
  poster: 'public/intro/poster.webp',
  lettering: 'public/brand/wordmark.svg',
});

/** The look table, relative to the project: it names the pictures. */
export const LOOK_FILE = 'src/intro/data/look.json';

/**
 * The file names of every picture the look table names (each layer's
 * `src`, the video's poster, the lettering), sorted and each once. The
 * overlay finds them all in generated/intro/ (the lettering too: it is
 * copied there from public/brand/). Anything that is not a picture name is
 * left out; a table that is not one gives none (SPEC 13.3 point 20).
 * @param {unknown} look the parsed look.json
 * @returns {string[]}
 */
export function lookPictures(look) {
  if (!look || typeof look !== 'object' || Array.isArray(look)) return [];
  const sources = [look.video?.poster, look.wordmark?.src];
  if (Array.isArray(look.layers))
    for (const layer of look.layers) sources.push(layer?.src);
  const names = new Set();
  for (const src of sources) {
    if (typeof src !== 'string') continue;
    const name = path.posix.basename(src);
    if (PICTURE.test(name)) names.add(name);
  }
  return [...names].sort();
}

/** The media, relative to the project, and where they go. */
export const MEDIA = Object.freeze([
  { from: 'public/intro/media/intro.mp4', to: 'media/intro.mp4' },
  { from: 'public/intro/media/loading.mp3', to: 'media/loading.mp3' },
]);

function loadEsbuild(projectRoot) {
  const require = createRequire(path.join(projectRoot, 'package.json'));
  let esbuild;
  try {
    esbuild = require('esbuild');
  } catch (error) {
    throw new Error(
      `intro bundle: the project's esbuild could not be loaded from ${path.join(projectRoot, 'node_modules')} (${error.code ?? error.message}); run npm install in the project`,
    );
  }
  return esbuild;
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // A clone where the file system can (APFS): no second copy of the media.
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
}

/**
 * Builds the overlay's files into `outDir`. An existing `outDir` named
 * `intro` inside a folder named `generated` is emptied first, so that no
 * stale file stays.
 * @param {{ projectRoot: string, outDir: string, log?: (text: string) => void }} options
 * @returns {Promise<{ files: string[], warnings: string[], esbuildVersion: string }>}
 *   files: the paths written, relative to outDir, sorted
 * @throws when a required source file is missing or the script does not build
 */
export async function buildIntroBundle({
  projectRoot,
  outDir,
  log = () => {},
}) {
  const root = path.resolve(projectRoot);
  const out = path.resolve(outDir);
  const source = (rel) => path.join(root, rel);
  const warnings = [];
  const warn = (text) => {
    warnings.push(text);
    log(`warning: ${text}`);
  };

  const missing = Object.values(REQUIRED_SOURCES).filter(
    (rel) => !fs.existsSync(source(rel)),
  );
  if (missing.length > 0) {
    throw new Error(
      `intro bundle: missing ${missing.map((rel) => source(rel)).join(', ')}`,
    );
  }

  // Every picture the look table names must be there: a build without the
  // light textures would show a loading page without light (SPEC 13.3
  // point 20). The lettering comes from public/brand/ (required above).
  let look = null;
  try {
    look = JSON.parse(fs.readFileSync(source(LOOK_FILE), 'utf8'));
  } catch {
    look = null; // the script's own build reads it and says what is wrong
  }
  const lettering = path.basename(REQUIRED_SOURCES.lettering);
  const absentPictures = lookPictures(look).filter(
    (name) =>
      name !== lettering &&
      !fs.existsSync(path.join(source('public/intro'), name)),
  );
  if (absentPictures.length > 0) {
    throw new Error(
      `intro bundle: the look table names ${absentPictures.join(', ')}, missing from ${source('public/intro')}`,
    );
  }

  const esbuild = loadEsbuild(root);
  const esbuildVersion = String(esbuild.version ?? '');
  if (!esbuildVersion.startsWith(ESBUILD_SERIES))
    warn(`the project's esbuild is ${esbuildVersion}, not ${ESBUILD_SERIES}x`);

  if (
    path.basename(out) === 'intro' &&
    path.basename(path.dirname(out)) === 'generated'
  )
    fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const files = [];
  try {
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: [source(REQUIRED_SOURCES.script)],
      outfile: path.join(out, 'overlay.js'),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: [INTRO_TARGET],
      charset: 'utf8',
      legalComments: 'none',
      sourcemap: false,
      minify: false,
      write: true,
      logLevel: 'silent',
    });
  } catch (error) {
    const first = error?.errors?.[0];
    const where = first?.location
      ? ` (${first.location.file}:${first.location.line})`
      : '';
    throw new Error(
      `intro bundle: ${REQUIRED_SOURCES.script} did not build: ${first?.text ?? error.message}${where}`,
    );
  }
  files.push('overlay.js');

  copy(source(REQUIRED_SOURCES.style), path.join(out, 'intro.css'));
  files.push('intro.css');

  // Every picture of public/intro, also one that is a link to a file (a
  // link was left out without a word before); the required ones by name.
  const isFileOrLinkToOne = (name) => {
    try {
      return fs.statSync(path.join(source('public/intro'), name)).isFile();
    } catch {
      return false;
    }
  };
  const pictures = [
    ...new Set([
      ...fs
        .readdirSync(source('public/intro'))
        .filter((name) => PICTURE.test(name) && isFileOrLinkToOne(name)),
      path.basename(REQUIRED_SOURCES.plate),
      path.basename(REQUIRED_SOURCES.poster),
    ]),
  ].sort();
  for (const name of pictures) {
    copy(path.join(source('public/intro'), name), path.join(out, name));
    files.push(name);
  }

  copy(source(REQUIRED_SOURCES.lettering), path.join(out, 'wordmark.svg'));
  files.push('wordmark.svg');

  for (const { from, to } of MEDIA) {
    if (!fs.existsSync(source(from))) {
      warn(`${from} is missing; the overlay starts without it`);
      continue;
    }
    copy(source(from), path.join(out, to));
    files.push(to);
  }

  files.sort();
  log(`intro ${files.length} files, esbuild ${esbuildVersion}`);
  return { files, warnings, esbuildVersion };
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
  buildIntroBundle({
    projectRoot: path.resolve(desktopDir, '..'),
    outDir: path.join(desktopDir, 'generated', 'intro'),
    log: (text) => console.log(text),
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
