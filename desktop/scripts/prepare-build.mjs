#!/usr/bin/env node
// Writes generated/build-info.json (the project folder, the builder's Node
// and the project's Node range, D22 and D24), copies the project's logo for
// the launcher, builds the launch overlay's files into generated/intro
// (scripts/intro-bundle.mjs, SPEC 6), and builds the app icon when it is
// missing or its sources changed (scripts/make-icon.mjs, iconNeedsBuild).
//
// Run: node scripts/prepare-build.mjs (npm runs it before `start` and `build`).
// It prints the overlay's file count, the recorded project path and Node,
// and a warning for each missing media file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildIntroBundle } from './intro-bundle.mjs';
import {
  ICON_STAMP_FILE,
  iconNeedsBuild,
  iconStamp,
  makeIcon,
} from './make-icon.mjs';

const PROJECT_NAME = 'gods-eye-view';

function defaultIsExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function safeRealpath(realpath, file) {
  try {
    return realpath(file);
  } catch {
    return null;
  }
}

/**
 * The spelling of the running Node on the builder's PATH: the first
 * `<dir>/node` on `pathEnv` that is the same binary as `execPath`, compared
 * by real path. Homebrew replaces its Cellar folder at every upgrade while
 * the link on the PATH stays, so the link is what the app should remember.
 * @param {{ pathEnv?: string, execPath: string, realpath?: (p: string) => string, isExecutable?: (p: string) => boolean }} options
 * @returns {string} that `<dir>/node`, else `execPath`
 */
export function findNodeOnPath({
  pathEnv,
  execPath,
  realpath = fs.realpathSync,
  isExecutable = defaultIsExecutable,
}) {
  if (typeof pathEnv !== 'string' || pathEnv === '') return execPath;
  const target = safeRealpath(realpath, execPath) ?? execPath;
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir === '' || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, 'node');
    let executable = false;
    try {
      executable = isExecutable(candidate) === true;
    } catch {
      executable = false;
    }
    if (!executable) continue;
    if (safeRealpath(realpath, candidate) === target) return candidate;
  }
  return execPath;
}

function defaultNode() {
  // Run by Electron's Node: never record the Helper as "the system Node".
  if (process.versions.electron) return null;
  return {
    path: findNodeOnPath({
      pathEnv: process.env.PATH,
      execPath: process.execPath,
    }),
    version: process.versions.node,
  };
}

function readJson(readFile, file) {
  return JSON.parse(String(readFile(file, 'utf8')));
}

/**
 * What the app needs to know about the project it was built from.
 * @param {{ desktopDir: string, now?: Date, realpath?: (p: string) => string, readFile?: (p: string, enc: string) => string, node?: { path: string, version: string } | null }} options
 * @returns {{ projectRoot: string, projectVersion: string, desktopVersion: string, builtAt: string, node?: { path: string, version: string, engines: string|null } }}
 * @throws when the parent folder's package.json name is not 'gods-eye-view'
 */
export function computeBuildInfo({
  desktopDir,
  now = new Date(),
  realpath = fs.realpathSync,
  readFile = fs.readFileSync,
  node = defaultNode(),
}) {
  const projectRoot = realpath(path.resolve(desktopDir, '..'));
  const projectFile = path.join(projectRoot, 'package.json');
  let project;
  try {
    project = readJson(readFile, projectFile);
  } catch (error) {
    throw new Error(
      `${projectFile} could not be read (${error.code ?? error.message}); ` +
        `the folder above desktop/ must be the ${PROJECT_NAME} project`,
    );
  }
  if (!project || project.name !== PROJECT_NAME) {
    throw new Error(
      `${projectRoot} is not the Mixantir project: its package.json name is ` +
        `${JSON.stringify(project?.name ?? null)}, expected "${PROJECT_NAME}"`,
    );
  }
  const desktop = readJson(readFile, path.join(desktopDir, 'package.json'));
  const info = {
    projectRoot,
    projectVersion: typeof project.version === 'string' ? project.version : '',
    desktopVersion: typeof desktop?.version === 'string' ? desktop.version : '',
    builtAt: now.toISOString(),
  };
  if (
    node &&
    typeof node.path === 'string' &&
    typeof node.version === 'string'
  ) {
    const engines = project.engines?.node;
    info.node = {
      path: node.path,
      version: node.version,
      engines: typeof engines === 'string' ? engines : null,
    };
  }
  return info;
}

async function main() {
  const desktopDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const info = computeBuildInfo({ desktopDir });
  const generated = path.join(desktopDir, 'generated');
  fs.mkdirSync(generated, { recursive: true });
  fs.writeFileSync(
    path.join(generated, 'build-info.json'),
    `${JSON.stringify(info, null, 2)}\n`,
  );
  fs.copyFileSync(
    path.join(info.projectRoot, 'public', 'logo.svg'),
    path.join(generated, 'logo.svg'),
  );
  // The launch overlay's files (SPEC 6): a missing source file stops the
  // build here with its name; missing media only warn.
  await buildIntroBundle({
    projectRoot: info.projectRoot,
    outDir: path.join(generated, 'intro'),
    log: (text) => console.log(text),
  });
  const buildDir = path.join(desktopDir, 'build');
  let recorded = null;
  try {
    recorded = fs.readFileSync(path.join(buildDir, ICON_STAMP_FILE), 'utf8');
  } catch {
    recorded = null;
  }
  const icon = iconNeedsBuild({
    iconExists: fs.existsSync(path.join(buildDir, 'icon.icns')),
    recorded,
    current: iconStamp({ projectRoot: info.projectRoot }),
  });
  if (icon.build) {
    const { method } = await makeIcon({
      projectRoot: info.projectRoot,
      desktopDir,
    });
    console.log(
      `icon made (${icon.why}${icon.changed ? `: ${icon.changed.join(', ')}` : ''}; ${method})`,
    );
  }
  console.log(`project ${info.projectRoot}`);
  console.log(
    info.node
      ? `node ${info.node.path} ${info.node.version}`
      : "node not recorded (run by Electron's Node)",
  );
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
  main().catch((error) => {
    console.error(`prepare-build: ${error.message}`);
    process.exitCode = 1;
  });
}
