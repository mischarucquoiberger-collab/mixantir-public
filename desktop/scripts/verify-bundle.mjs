#!/usr/bin/env node
// Checks the built app in release/mac-arm64 (T13): signature, architecture,
// Info.plist, contents, the packed archive, the recorded project path,
// quarantine, files that could trip the project, and the secret scan.
//
// Run: node scripts/verify-bundle.mjs
// Prints one line per check, then `verify: OK (<n> checks)`, or exits 1.
// It derives every path from its own location; no path is written out here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LOOK_FILE, lookPictures } from './intro-bundle.mjs';

const APP_NAME = 'Mixantir';
const APP_ID = 'local.godseyeview.desktop';
const MAX_ASAR_BYTES = 5 * 1024 * 1024;

/** The usage strings Info.plist must carry (electron-builder.yml, extendInfo). */
export const USAGE_KEYS = [
  'NSMicrophoneUsageDescription',
  'NSLocationUsageDescription',
  'NSLocationWhenInUseUsageDescription',
  'NSDesktopFolderUsageDescription',
  'NSDocumentsFolderUsageDescription',
  'NSDownloadsFolderUsageDescription',
  'NSLocalNetworkUsageDescription',
];

/**
 * The usage strings under `mac.extendInfo` in an electron-builder.yml text,
 * as { key: text }. Reads plain, 'single' and "double" quoted scalars; keys
 * outside the extendInfo block are ignored.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function readUsageStrings(text) {
  const strings = {};
  let indent = -1;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const depth = line.length - line.trimStart().length;
    if (indent < 0) {
      if (/^\s*extendInfo:\s*$/.test(line)) indent = depth;
      continue;
    }
    if (depth <= indent) break;
    const match = /^\s*([A-Za-z0-9_]+):\s+(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1).replaceAll("''", "'");
    } else if (
      value.startsWith('"') &&
      value.endsWith('"') &&
      value.length >= 2
    ) {
      value = JSON.parse(value);
    }
    strings[match[1]] = value;
  }
  return strings;
}

/**
 * The usage strings of this desk's electron-builder.yml.
 * @param {string} [desk]
 */
export function loadUsageStrings(desk = locate().desk) {
  return readUsageStrings(
    fs.readFileSync(path.join(desk, 'electron-builder.yml'), 'utf8'),
  );
}

/** Files that must sit outside the archive, for the server child (D2). */
export const UNPACKED_SERVER_FILES = [
  'serverChild.mjs',
  'viteEntry.mjs',
  'projectCheck.mjs',
  'secretNames.mjs',
  'outputMask.mjs',
];

/** Entries the archive must contain (from intro.html on: the launch overlay). */
export const ASAR_REQUIRED = [
  '/generated/build-info.json',
  '/src/main.js',
  '/src/preload/appPreload.cjs',
  '/src/ui/launcher.html',
  '/src/ui/intro.html',
  '/src/preload/introPreload.cjs',
  '/generated/intro/overlay.js',
  '/generated/intro/intro.css',
  '/generated/intro/plate.png',
  '/generated/intro/poster.webp',
  '/generated/intro/wordmark.svg',
];

/**
 * The archive entries of every picture the look table names (SPEC 13.3
 * point 20): a build that lost the light textures fails, not only one that
 * lost the plate or the poster.
 * @param {unknown} look the parsed look.json
 * @returns {string[]}
 */
export function lookEntries(look) {
  return lookPictures(look).map((name) => `/generated/intro/${name}`);
}

/**
 * The project's look table, as the build read it.
 * @param {string} project the project folder
 * @returns {{ look: object|null, error: string|null }}
 */
export function readLook(project) {
  try {
    return {
      look: JSON.parse(fs.readFileSync(path.join(project, LOOK_FILE), 'utf8')),
      error: null,
    };
  } catch (error) {
    return {
      look: null,
      error: `cannot read ${LOOK_FILE} (${error?.code ?? error?.message ?? error})`,
    };
  }
}

/** The two media files the overlay plays, as listed in the archive. */
export const INTRO_MEDIA_FILES = Object.freeze([
  '/generated/intro/media/intro.mp4',
  '/generated/intro/media/loading.mp3',
]);

/**
 * A note (the build still passes) when the video or the song is not in the
 * build: the media are git-ignored and easy to lose in a merge, and without
 * them the overlay starts at the logo or stays silent.
 * @param {string[]} entries as `listPackage` gives them
 * @returns {string | null}
 */
export function introMediaNote(entries) {
  const set = new Set(entries.map((entry) => entry.replaceAll(path.sep, '/')));
  const absent = INTRO_MEDIA_FILES.filter((file) => !set.has(file));
  if (absent.length === 0) return null;
  const video = absent.includes(INTRO_MEDIA_FILES[0]);
  const song = absent.includes(INTRO_MEDIA_FILES[1]);
  const effect =
    video && song
      ? 'the opening starts at the logo, without its song'
      : video
        ? 'the opening starts at the logo'
        : 'the opening has no song';
  return `no ${absent.map((file) => path.basename(file)).join(' and ')} in this build: ${effect} (put the media into public/intro/media/ and build again)`;
}

/** The launch overlay's media: outside the archive, beside it (asarUnpack). */
export const INTRO_MEDIA_DIR = '/generated/intro/media/';

/**
 * The media entries of an archive listing that are not unpacked, or not on
 * disk beside the archive with their size. A build without media is
 * allowed (the overlay then starts at the logo, silent).
 * @param {string[]} entries as `listPackage` gives them
 * @param {(entry: string) => { unpacked?: boolean, size?: number, files?: object }} statEntry
 * @param {(file: string) => number|null} sizeOnDisk the size of the unpacked copy, or null
 * @returns {string | null} what is wrong, or null
 */
export function checkIntroMedia(entries, statEntry, sizeOnDisk) {
  const media = entries
    .map((entry) => entry.replaceAll(path.sep, '/'))
    .filter(
      (entry) =>
        entry.startsWith(INTRO_MEDIA_DIR) &&
        entry.length > INTRO_MEDIA_DIR.length,
    );
  for (const entry of media) {
    const stat = statEntry(entry.slice(1));
    if (stat?.files) continue; // a folder
    if (!stat?.unpacked) return `${entry} is inside app.asar`;
    const size = sizeOnDisk(entry.slice(1));
    if (size === null) return `${entry} is not in app.asar.unpacked`;
    if (size !== stat.size)
      return `${entry} has ${size} bytes, not ${stat.size}`;
  }
  return null;
}

/**
 * The folders this script works with, derived from its own location.
 * @param {string} [scriptUrl]
 */
export function locate(scriptUrl = import.meta.url) {
  const desk = path.resolve(path.dirname(fileURLToPath(scriptUrl)), '..');
  const release = path.join(desk, 'release');
  return {
    desk,
    project: path.resolve(desk, '..'),
    release,
    app: path.join(release, 'mac-arm64', `${APP_NAME}.app`),
  };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    ...options,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    error: result.error,
  };
}

/** Regular files under `dir` (symbolic links are not followed). */
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

/**
 * Whether `codesign -dv` output describes an ad-hoc signature with this
 * app's identifier and without the hardened runtime.
 * @param {string} output
 * @returns {string | null} what is wrong, or null
 */
export function checkSigningDetails(output) {
  if (!output.includes('Signature=adhoc')) return 'not ad-hoc signed';
  if (!output.includes(`Identifier=${APP_ID}`))
    return `identifier is not ${APP_ID}`;
  const flags = /flags=(\S+)/.exec(output);
  if (!flags) return 'no flags= field';
  if (flags[1].includes('runtime'))
    return `hardened runtime is on (${flags[1]})`;
  return null;
}

/**
 * Whether a parsed Info.plist has the app's names, icon and usage strings,
 * each usage string exactly as electron-builder.yml has it (Electron's stock
 * text does not count).
 * @param {Record<string, unknown>} plist
 * @param {Record<string, string>} [expected] defaults to the yml's strings
 * @returns {string | null} what is wrong, or null
 */
export function checkInfoPlist(plist, expected = loadUsageStrings()) {
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
    if (plist[key] !== APP_NAME)
      return `${key} is ${JSON.stringify(plist[key])}`;
  }
  const unknown = USAGE_KEYS.filter(
    (key) => typeof expected[key] !== 'string' || expected[key].trim() === '',
  );
  if (unknown.length > 0) {
    return `electron-builder.yml has no ${unknown.join(', ')}`;
  }
  const missing = USAGE_KEYS.filter(
    (key) => typeof plist[key] !== 'string' || plist[key].trim() === '',
  );
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  const differ = USAGE_KEYS.filter((key) => plist[key] !== expected[key]);
  if (differ.length > 0) {
    return `not the electron-builder.yml text: ${differ.join(', ')}`;
  }
  if (plist.CFBundleIconFile !== 'icon.icns') {
    return `CFBundleIconFile is ${JSON.stringify(plist.CFBundleIconFile)}`;
  }
  return null;
}

/**
 * Whether the archive's listing holds what it must and nothing it must not.
 * @param {string[]} entries as `listPackage` gives them ('/src/main.js')
 * @param {{ look?: object|null }} [options] look: the look table, whose
 *   pictures are required too
 * @returns {string | null} what is wrong, or null
 */
export function checkAsarEntries(entries, { look = null } = {}) {
  const set = new Set(entries.map((entry) => entry.replaceAll(path.sep, '/')));
  const required = [...new Set([...ASAR_REQUIRED, ...lookEntries(look)])];
  const missing = required.filter((entry) => !set.has(entry));
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  for (const entry of set) {
    const parts = entry.split('/');
    if (parts.includes('node_modules')) return `contains ${entry}`;
    if (parts.includes('test')) return `contains ${entry}`;
  }
  return null;
}

/**
 * Whether the files under release/ could trip the project: a `.test.mjs`
 * (F15), a loose `.html` other than Chromium's licence (F13), a disk image;
 * with `app`, also another app bundle beside the built one (an old-name
 * build left in the folder could be taken for the new one).
 * @param {string[]} files paths under release/
 * @param {{ app?: string|null }} [options] app: the built bundle's name
 * @returns {string | null} what is wrong, or null
 */
export function checkReleaseFiles(files, { app = null } = {}) {
  for (const file of files) {
    if (app) {
      const bundle = file.split('/').find((part) => part.endsWith('.app'));
      if (bundle && bundle !== app)
        return `another app ${bundle} beside ${app}`;
    }
    const base = path.basename(file);
    if (base.endsWith('.test.mjs')) return `test file ${file}`;
    if (base.endsWith('.dmg')) return `disk image ${file}`;
    if (
      base.toLowerCase().endsWith('.html') &&
      base !== 'LICENSES.chromium.html'
    ) {
      return `loose page ${file}`;
    }
  }
  return null;
}

/**
 * The checks, in order. Each `run` returns null when the check holds, or a
 * short reason. Every check is independent of the others' results.
 * @param {ReturnType<typeof locate>} where
 * @param {{ note?: (text: string) => void }} [options] note: a line printed
 *   under a check that holds (it does not fail the build)
 */
export function buildChecks(where, { note = () => {} } = {}) {
  const { app, desk, release } = where;
  const asarPath = path.join(app, 'Contents/Resources/app.asar');
  const requireFromDesk = createRequire(path.join(desk, 'package.json'));
  const loadAsar = () => requireFromDesk('@electron/asar');
  return [
    {
      name: 'signature valid',
      run() {
        const result = run('/usr/bin/codesign', [
          '--verify',
          '--deep',
          '--strict',
          '--verbose=2',
          app,
        ]);
        if (result.status !== 0) return `codesign exited ${result.status}`;
        if (!result.output.includes('valid on disk'))
          return 'no "valid on disk"';
        if (!result.output.includes('satisfies its Designated Requirement')) {
          return 'does not satisfy its Designated Requirement';
        }
        return null;
      },
    },
    {
      name: 'ad-hoc, no hardened runtime',
      run() {
        const result = run('/usr/bin/codesign', ['-dv', '--verbose=2', app]);
        if (result.status !== 0) return `codesign exited ${result.status}`;
        return checkSigningDetails(result.output);
      },
    },
    {
      name: 'architecture',
      run() {
        const result = run('/usr/bin/lipo', [
          '-archs',
          path.join(app, 'Contents/MacOS', APP_NAME),
        ]);
        if (result.status !== 0) return `lipo exited ${result.status}`;
        const archs = result.output.trim();
        return archs === 'arm64' ? null : `architectures are ${archs}`;
      },
    },
    {
      name: 'Info.plist',
      run() {
        const result = spawnSync(
          '/usr/bin/plutil',
          [
            '-convert',
            'json',
            '-o',
            '-',
            path.join(app, 'Contents/Info.plist'),
          ],
          { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
        );
        if (result.status !== 0) return `plutil exited ${result.status}`;
        let plist;
        try {
          plist = JSON.parse(result.stdout);
        } catch {
          return 'plutil output is not JSON';
        }
        return checkInfoPlist(plist, loadUsageStrings(desk));
      },
    },
    {
      name: 'contents',
      run() {
        const required = [
          'Contents/Resources/app.asar',
          'Contents/Resources/icon.icns',
          ...UNPACKED_SERVER_FILES.map(
            (file) => `Contents/Resources/app.asar.unpacked/src/server/${file}`,
          ),
        ];
        const missing = required.filter((file) => {
          try {
            return !fs.statSync(path.join(app, file)).isFile();
          } catch {
            return true;
          }
        });
        return missing.length > 0 ? `missing ${missing.join(', ')}` : null;
      },
    },
    {
      name: 'asar listing',
      run() {
        const asar = loadAsar();
        const entries = asar.listPackage(asarPath, { isPack: false });
        const { look, error } = readLook(where.project);
        if (error) return error;
        const problem = checkAsarEntries(entries, { look });
        if (problem) return problem;
        const size = fs.statSync(asarPath).size;
        if (size >= MAX_ASAR_BYTES) return `app.asar is ${size} bytes`;
        const media = introMediaNote(entries);
        if (media) note(media);
        // The overlay's video and song are read from beside the archive.
        const unpackedDir = `${asarPath}.unpacked`;
        return checkIntroMedia(
          entries,
          (entry) => asar.statFile(asarPath, entry),
          (entry) => {
            try {
              return fs.statSync(path.join(unpackedDir, entry)).size;
            } catch {
              return null;
            }
          },
        );
      },
    },
    {
      name: 'recorded path',
      run() {
        const info = JSON.parse(
          loadAsar()
            .extractFile(asarPath, 'generated/build-info.json')
            .toString('utf8'),
        );
        const project = fs.realpathSync(where.project);
        if (info.projectRoot !== project)
          return 'projectRoot is not this project folder';
        if (info.node !== undefined && info.node !== null) {
          if (
            typeof info.node.path !== 'string' ||
            !path.isAbsolute(info.node.path)
          ) {
            return 'node.path is not absolute';
          }
        }
        return null;
      },
    },
    {
      name: 'no quarantine',
      run() {
        const result = run('/usr/bin/xattr', ['-lr', app]);
        if (result.status !== 0) return `xattr exited ${result.status}`;
        return result.output.includes('com.apple.quarantine')
          ? 'com.apple.quarantine is set'
          : null;
      },
    },
    {
      name: 'nothing that trips the project',
      run() {
        return checkReleaseFiles([...walk(release)], {
          app: path.basename(app),
        });
      },
    },
    {
      name: 'no key value',
      run() {
        const result = run(
          process.execPath,
          [path.join(desk, 'scripts/scan-secrets.mjs')],
          {
            cwd: desk,
          },
        );
        const summary = result.output.split('\n')[0] ?? '';
        if (result.status !== 0)
          return `scan exited ${result.status}: ${summary}`;
        return null;
      },
    },
  ];
}

/**
 * Runs every check, prints one line each and the summary.
 * @param {{ where?: ReturnType<typeof locate>, write?: (text: string) => void }} [options]
 * @returns {number} the exit code
 */
export function main({
  where = locate(),
  write = (text) => process.stdout.write(text),
} = {}) {
  if (!fs.existsSync(where.app)) {
    write(`verify: no app at ${where.app} (run npm run build first)\n`);
    return 1;
  }
  const notes = [];
  const checks = buildChecks(where, { note: (text) => notes.push(text) });
  let failed = 0;
  for (const check of checks) {
    let problem;
    notes.length = 0;
    try {
      problem = check.run();
    } catch (error) {
      problem = `error: ${error?.message ?? error}`;
    }
    if (problem) {
      failed += 1;
      write(`FAIL ${check.name}: ${problem}\n`);
    } else {
      write(`ok   ${check.name}\n`);
    }
    for (const text of notes) write(`note ${check.name}: ${text}\n`);
  }
  if (failed > 0) {
    write(`verify: ${failed} of ${checks.length} checks failed\n`);
    return 1;
  }
  write(`verify: OK (${checks.length} checks)\n`);
  return 0;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return (
      pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = main();
}
