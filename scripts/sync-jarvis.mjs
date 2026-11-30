#!/usr/bin/env node
/**
 * Copies the owner's Jarvis orb (his JARVIS/public folder) into public/jarvis/
 * as an unchanged snapshot that the app runs inside its own frame (SPEC 24.3,
 * decision 1). The page's content security policy forbids an inline import
 * map, so exactly two kinds of text change are made, and nothing else:
 *   1. the bare import specifiers "three" and "three/addons/..." (in his
 *      modules and in the vendored three.js addons) become absolute paths
 *      under /jarvis/vendor/three/;
 *   2. the absolute paths /assets/, /vendor/, /js/ and /css/ in his modules
 *      and his style sheet become /jarvis/assets/, /jarvis/vendor/, ...
 * Every other byte is copied as it is. The page also gets his fonts (every
 * file of vendor/fonts/, the licences with them) and css/talk.css.
 *
 * A second root, src/jarvis/snapshot/, holds his talk modules that run in the
 * app's own document and are bundled with it (SPEC 27.2): "shell/" is the
 * import closure of SHELL_ENTRIES byte for byte, "js/" the files of his js/
 * folder they import (with the rules above). An import of his mirror of the
 * app (JARVIS/public/mixantir/src/...) is not copied: at the same relative
 * place the script writes a generated file that re-exports the app's own
 * module, so the app runs one copy of each of its modules.
 *
 * SNAPSHOT.json (in public/jarvis/) records the source, the time, each file
 * of both roots with its root, kind, the sha256 of the source and of the
 * written file, its size and the count of each kind of rewrite.
 *
 *   node scripts/sync-jarvis.mjs [source]          write the snapshot
 *   node scripts/sync-jarvis.mjs [source] --check  only report what differs
 *
 * --check tells two cases apart, because his folder is allowed to be ahead of
 * the app (he keeps changing JARVIS; the app runs a proven release):
 *   exit 0  everything matches;
 *   exit 3  only HIS files changed, were added or went since the snapshot was
 *           taken ("source changed", "new", "removed" lines, then a last line
 *           "behind his folder: N files"); the app's written copy is intact;
 *   exit 1  the app's copy was touched: a file the snapshot wrote differs
 *           from its record, or a file in the snapshot folders was not
 *           written by the snapshot (with or without his changes beside).
 * The recorded "source" (always relative to the repository root, with ".."
 * parts when the folder lies outside it; recordedSourceFolder reads it back)
 * is never compared.
 *
 * The source defaults to JARVIS/public next to this repository. The script
 * writes only inside public/jarvis/ and src/jarvis/snapshot/, deletes only
 * files its own previous snapshot wrote there, and never touches the host
 * page (public/jarvis/host/). A call that names `out` must name `shellOut`
 * too: a test sync into a scratch folder would otherwise write his talk
 * modules into the app.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/** Where the snapshot is served from. */
export const MOUNT = '/jarvis/';
/** What the bare "three" specifier becomes. */
export const THREE_MODULE = '/jarvis/vendor/three/build/three.module.js';
/** What the "three/addons/" prefix becomes. */
export const THREE_ADDONS = '/jarvis/vendor/three/examples/jsm/';
/** The absolute path roots of his page that move under the mount. */
export const PATH_ROOTS = Object.freeze(['assets', 'vendor', 'js', 'css']);
/** The default source and the only place the snapshot may be written. */
export const DEFAULT_SOURCE = path.join(REPO_ROOT, 'JARVIS', 'public');
export const DEFAULT_OUT = path.join(REPO_ROOT, 'public', 'jarvis');
/** The second root: his talk modules, bundled with the app. */
export const DEFAULT_SHELL_OUT = path.join(
  REPO_ROOT,
  'src',
  'jarvis',
  'snapshot',
);
/** The app's own source folder, which his mirror path stands for. */
export const DEFAULT_APP_SRC = path.join(REPO_ROOT, 'src');
export const SNAPSHOT_FILE = 'SNAPSHOT.json';
/** The two roots as SNAPSHOT.json names them. */
export const PAGE_ROOT = 'public/jarvis';
export const SHELL_ROOT = 'src/jarvis/snapshot';
/** His talk modules the app's host imports (SPEC 27.2.2). */
export const SHELL_ENTRIES = Object.freeze([
  'shell/conversation.js',
  'shell/gestures.js',
  'shell/caption.js',
  'shell/presenter.js',
  'shell/listen.js',
]);
/** His mirror of the app's source: an import into it is the app's own module. */
export const MIRROR = 'mixantir/src/';

/** Assets the orb needs besides those its two manifests name. */
const EXTRA_ASSETS = Object.freeze(['flare.png']);
/** Assets deliberately left out, with the reason recorded in SNAPSHOT.json. */
export const SKIPPED_ASSETS = Object.freeze({
  'poster.png':
    'fallback picture shown only without WebGL2 or after a lost context; the app hides the frame in that case (host info().ok is false), so 1.97 MB stay out',
  'favicon.png':
    'not linked by his page (its icon is data:,) and a frame has no tab icon',
});
/** The vendored three.js files besides the addons his modules import. */
const THREE_BASE_FILES = Object.freeze([
  'vendor/three/LICENSE',
  'vendor/three/build/three.module.js',
  'vendor/three/build/three.core.js',
]);

const SPECIFIER = String.raw`three(?:\/addons\/[^'"\s]+)?`;
/**
 * A static import or re-export at the start of a line: `import x from "three"`,
 * `import * as T from "three"`, `import {\n a,\n} from 'three'` (the specifier
 * list may span lines), `export { a } from "three"`, `export * from "three"`,
 * `import "three"`. Anchored to the line start, so a JSDoc line such as
 * ` * @three_import import { Pass } from 'three/addons/...'` is left alone.
 */
const STATIC_IMPORT = new RegExp(
  String.raw`^([ \t]*(?:import|export)[ \t]*(?:[\w$*,\s]*(?:\{[^}]*\})?[\w$,\s]*from[ \t]*)?)(['"])(` +
    SPECIFIER +
    String.raw`)\2`,
  'gm',
);
/** A dynamic `import("three")` with a plain string literal. */
const DYNAMIC_IMPORT = new RegExp(
  String.raw`(\bimport\(\s*)(['"])(` + SPECIFIER + String.raw`)\2(\s*\))`,
  'g',
);
const ROOTS = PATH_ROOTS.join('|');
/** A string literal (any quote) that starts with one of the path roots. */
const JS_PATH = new RegExp(String.raw`(['"\x60])\/(${ROOTS})\/`, 'g');
/** A CSS url( ) or a CSS string that starts with one of the path roots. */
const CSS_PATH = new RegExp(String.raw`(url\(\s*|['"])\/(${ROOTS})\/`, 'g');

/** Maps one bare three.js specifier to its absolute path. */
export function mapThreeSpecifier(specifier) {
  if (specifier === 'three') return THREE_MODULE;
  if (specifier.startsWith('three/addons/'))
    return THREE_ADDONS + specifier.slice('three/addons/'.length);
  return specifier;
}

/**
 * Rewrites the bare three.js import specifiers of one module.
 * @param {string} source module text
 * @returns {{ text: string, three: number, addons: number }}
 */
export function rewriteSpecifiers(source) {
  let three = 0;
  let addons = 0;
  const count = (specifier) => {
    if (specifier === 'three') three += 1;
    else addons += 1;
    return mapThreeSpecifier(specifier);
  };
  const text = String(source)
    .replace(
      STATIC_IMPORT,
      (_, head, quote, specifier) =>
        `${head}${quote}${count(specifier)}${quote}`,
    )
    .replace(
      DYNAMIC_IMPORT,
      (_, head, quote, specifier, tail) =>
        `${head}${quote}${count(specifier)}${quote}${tail}`,
    );
  return { text, three, addons };
}

/**
 * Moves the absolute paths of his page under the mount in a module: only a
 * string literal that starts with /assets/, /vendor/, /js/ or /css/.
 * @param {string} source
 * @returns {{ text: string, paths: number }}
 */
export function rewriteJsPaths(source) {
  let paths = 0;
  const text = String(source).replace(JS_PATH, (_, quote, root) => {
    paths += 1;
    return `${quote}${MOUNT}${root}/`;
  });
  return { text, paths };
}

/**
 * Moves the absolute paths of his page under the mount in a style sheet:
 * url(/vendor/...), url("/vendor/...") and quoted strings such as @import.
 * @param {string} source
 * @returns {{ text: string, paths: number }}
 */
export function rewriteCssPaths(source) {
  let paths = 0;
  const text = String(source).replace(CSS_PATH, (_, head, root) => {
    paths += 1;
    return `${head}${MOUNT}${root}/`;
  });
  return { text, paths };
}

/**
 * The full rewrite of one file by its kind: 'js' (his modules: specifiers and
 * paths), 'vendor-js' (three.js files: specifiers only), 'css' (paths),
 * 'binary' or 'copy' (unchanged: a file, or one of his talk modules).
 * @returns {{ bytes: Buffer, rewrites: { three: number, addons: number, paths: number } }}
 */
export function transformFile(kind, buffer) {
  const rewrites = { three: 0, addons: 0, paths: 0 };
  if (kind === 'binary' || kind === 'copy') return { bytes: buffer, rewrites };
  let text = buffer.toString('utf8');
  if (kind === 'js' || kind === 'vendor-js') {
    const spec = rewriteSpecifiers(text);
    text = spec.text;
    rewrites.three = spec.three;
    rewrites.addons = spec.addons;
  }
  if (kind === 'js') {
    const moved = rewriteJsPaths(text);
    text = moved.text;
    rewrites.paths = moved.paths;
  }
  if (kind === 'css') {
    const moved = rewriteCssPaths(text);
    text = moved.text;
    rewrites.paths = moved.paths;
  }
  return { bytes: Buffer.from(text, 'utf8'), rewrites };
}

/**
 * The relative import specifiers of a module (to follow its graph): static
 * imports and re-exports at the start of a line, and dynamic imports of a
 * plain string outside comment lines.
 */
export function relativeImports(source) {
  const found = new Set();
  const pattern =
    /^[ \t]*(?:import|export)[ \t]*(?:[\w$*,\s]*(?:\{[^}]*\})?[\w$,\s]*from[ \t]*)?(['"])(\.{1,2}\/[^'"\s]+)\1/gm;
  for (const match of String(source).matchAll(pattern)) found.add(match[2]);
  // A dynamic import on a line of code; a JSDoc type such as
  // `import("./orb.js").createOrb` on a comment line is not one.
  for (const line of String(source).split('\n')) {
    if (/^\s*(?:\*|\/\/|\/\*)/.test(line)) continue;
    for (const match of line.matchAll(
      /\bimport\(\s*(['"])(\.{1,2}\/[^'"\s]+)\1\s*\)/g,
    ))
      found.add(match[2]);
  }
  return [...found];
}

/**
 * The import specifiers of one of his talk modules, read from its syntax
 * tree: static imports, re-exports and import() anywhere in the code (a
 * JSDoc type in a comment is not code). Only a relative path in a plain
 * string can be followed in his folder; anything else is refused with a
 * plain sentence, because the bundle would take it from somewhere else.
 * @param {string} source module text
 * @param {string} rel the module's path in his folder, for the sentence
 */
export function talkModuleImports(source, rel) {
  let tree;
  try {
    tree = parseAst(String(source));
  } catch (error) {
    throw new Error(`his ${rel} cannot be read as a module: ${error.message}`);
  }
  const found = new Set();
  const take = (specifier) => {
    if (!/^\.{1,2}\//.test(specifier))
      throw new Error(
        `his ${rel} imports "${specifier}", which is not a relative path: the app's bundle would take it from outside his folder`,
      );
    found.add(specifier);
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
      node.source
    )
      take(String(node.source.value));
    if (node.type === 'ImportExpression') {
      if (
        node.source?.type !== 'Literal' ||
        typeof node.source.value !== 'string'
      )
        throw new Error(
          `his ${rel} has an import() of something other than a plain string, which the sync cannot follow`,
        );
      take(node.source.value);
    }
    for (const [key, value] of Object.entries(node))
      if (key !== 'source' && value && typeof value === 'object') walk(value);
  };
  walk(tree);
  return [...found];
}

/** The three.js addon specifiers ("three/addons/...") a module imports. */
export function addonImports(source) {
  const found = new Set();
  for (const match of String(source).matchAll(STATIC_IMPORT))
    if (match[3] !== 'three') found.add(match[3]);
  for (const match of String(source).matchAll(DYNAMIC_IMPORT))
    if (match[3] !== 'three') found.add(match[3]);
  return [...found];
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const posix = (p) => p.split(path.sep).join('/');

/**
 * Works out which files of the source belong to the snapshot, each with its
 * kind. Throws when the source is not his page.
 * @param {string} source absolute path of his public folder
 */
export function planSnapshot(source) {
  const at = (rel) => path.join(source, ...rel.split('/'));
  if (!existsSync(at('js/main.js')))
    throw new Error(`not the Jarvis page (no js/main.js): ${source}`);
  const files = new Map();
  const add = (rel, kind) => files.set(rel, kind);

  const modules = readdirSync(at('js'))
    .filter((name) => name.endsWith('.js'))
    .sort();
  for (const name of modules) add(`js/${name}`, 'js');

  for (const manifest of ['orb.json', 'flight.json']) {
    if (!existsSync(at(`assets/${manifest}`))) continue;
    add(`assets/${manifest}`, 'binary');
    const listed = JSON.parse(readFileSync(at(`assets/${manifest}`), 'utf8'));
    for (const name of Object.values(listed.files ?? {}))
      if (/^[\w.-]+$/.test(String(name))) add(`assets/${name}`, 'binary');
  }
  for (const name of EXTRA_ASSETS)
    if (existsSync(at(`assets/${name}`))) add(`assets/${name}`, 'binary');

  for (const rel of THREE_BASE_FILES)
    add(rel, rel.endsWith('.js') ? 'vendor-js' : 'binary');
  // The addons his modules import, and everything they import in turn.
  const queue = [];
  for (const name of modules)
    for (const spec of addonImports(readFileSync(at(`js/${name}`), 'utf8')))
      queue.push(
        `vendor/three/examples/jsm/${spec.slice('three/addons/'.length)}`,
      );
  while (queue.length) {
    const rel = queue.shift();
    if (files.has(rel)) continue;
    if (!existsSync(at(rel))) throw new Error(`missing three.js addon: ${rel}`);
    add(rel, 'vendor-js');
    for (const spec of relativeImports(readFileSync(at(rel), 'utf8')))
      queue.push(posix(path.posix.join(path.posix.dirname(rel), spec)));
  }

  if (existsSync(at('css/main.css'))) add('css/main.css', 'css');
  if (existsSync(at('css/talk.css'))) add('css/talk.css', 'css');
  // His fonts, with their licence files: every file of the folder.
  if (existsSync(at('vendor/fonts')))
    for (const entry of readdirSync(at('vendor/fonts'), {
      withFileTypes: true,
    }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)))
      if (entry.isFile()) add(`vendor/fonts/${entry.name}`, 'binary');

  for (const rel of files.keys())
    if (!existsSync(at(rel))) throw new Error(`missing in the source: ${rel}`);
  const skipped = Object.entries(SKIPPED_ASSETS)
    .filter(([name]) => existsSync(at(`assets/${name}`)))
    .map(([name, why]) => ({ path: `assets/${name}`, why }));
  return {
    files: [...files].map(([rel, kind]) => ({ path: rel, kind })),
    skipped,
  };
}

/**
 * The files of his page that a style sheet names (url() and @import) and
 * that the snapshot must hold: a path under the mount or a relative one,
 * resolved from the sheet's folder. Data, fragment and other-origin
 * addresses, and absolute paths outside the mount, are not his folder's.
 * @param {string} text the written style sheet
 * @param {string} rel its path in the snapshot ("css/talk.css")
 * @returns {{ ref: string, path: string }[]}
 */
export function cssReferences(text, rel) {
  const refs = [];
  for (const match of String(text).matchAll(
    /url\(\s*(['"]?)([^'")\s]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/g,
  )) {
    const ref = match[2] ?? match[4];
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(ref)) continue;
    const bare = ref.replace(/[?#].*$/, '');
    let target;
    if (bare.startsWith(MOUNT)) target = bare.slice(MOUNT.length);
    else if (bare.startsWith('/')) continue;
    else
      target = path.posix.normalize(
        path.posix.join(path.posix.dirname(rel), bare),
      );
    refs.push({ ref, path: target });
  }
  return refs;
}

/** Whether an app module has a default export (then it is re-exported too). */
export function hasDefaultExport(source) {
  return (
    /^[ \t]*export[ \t]+default\b/m.test(String(source)) ||
    /^[ \t]*export[ \t]*\{[^}]*\bas[ \t]+default\b[^}]*\}/m.test(String(source))
  );
}

/**
 * The generated stand-in for one of his mirror imports: a header and one
 * line that re-exports everything of the app's own module (and its default
 * export only when it has one).
 * @param {string} rel the mirror path in the snapshot ("mixantir/src/...")
 * @param {string} specifier the relative path from it to the app's module
 * @param {boolean} withDefault
 */
export function reexportText(rel, specifier, withDefault = false) {
  const lines = [
    '// GENERATED by scripts/sync-jarvis.mjs: do not edit (SPEC 27.2.2).',
    `// His files import JARVIS/public/${rel}, his mirror of the app; in the`,
    "// app that path is the app's own module, so the app runs one copy of it.",
    `export * from '${specifier}';`,
  ];
  if (withDefault) lines.push(`export { default } from '${specifier}';`);
  return `${lines.join('\n')}\n`;
}

/**
 * Works out the second root: the import closure of SHELL_ENTRIES in his
 * folder. Files under shell/ are copied byte for byte ('copy'), files of his
 * js/ folder with his modules' rules ('js'), and an import of his mirror
 * (mixantir/src/...) becomes a generated re-export of the app's module
 * ('reexport'). Throws a plain sentence when an import cannot be taken.
 * @param {string} source absolute path of his public folder
 * @param {string} appSrc absolute path of the app's src/ folder
 */
export function planShell(source, appSrc = DEFAULT_APP_SRC) {
  const at = (rel) => path.join(source, ...rel.split('/'));
  const files = new Map();
  const queue = SHELL_ENTRIES.map((rel) => ({ rel, from: null }));
  while (queue.length) {
    const { rel, from } = queue.shift();
    if (files.has(rel)) continue;
    const by = from ? ` (imported by ${from})` : '';
    if (rel.startsWith(MIRROR)) {
      const sub = rel.slice(MIRROR.length);
      const app = path.join(appSrc, ...sub.split('/'));
      if (!existsSync(app) || !statSync(app).isFile())
        throw new Error(
          `his ${from ?? rel} imports ${rel}, but the app has no module src/${sub} for it to stand for`,
        );
      files.set(rel, { kind: 'reexport', target: `src/${sub}`, app });
      continue;
    }
    if (!rel.startsWith('shell/') && !rel.startsWith('js/'))
      throw new Error(
        `his talk modules import ${rel}${by}, which is neither in shell/, nor in js/, nor in his mirror of the app`,
      );
    if (!existsSync(at(rel)))
      throw new Error(`missing in the source: ${rel}${by}`);
    const text = readFileSync(at(rel), 'utf8');
    const kind = rel.startsWith('shell/') ? 'copy' : 'js';
    if (
      addonImports(text).length ||
      /^[ \t]*import[^;]*['"]three['"]/m.test(text)
    )
      throw new Error(
        `his ${rel} imports three.js, which the app's bundle cannot take from public/jarvis/`,
      );
    files.set(rel, { kind });
    for (const spec of talkModuleImports(text, rel))
      queue.push({
        rel: posix(
          path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)),
        ),
        from: rel,
      });
  }
  return [...files]
    .map(([rel, entry]) => ({ path: rel, ...entry }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The resolved target of a snapshot path, refused when it leaves out. */
export function targetPath(out, rel) {
  const root = path.resolve(out);
  const target = path.resolve(root, ...String(rel).split('/'));
  if (!target.startsWith(root + path.sep))
    throw new Error(`refusing to write outside ${root}: ${rel}`);
  if (
    path.basename(root) === 'jarvis' &&
    posix(path.relative(root, target)).startsWith('host/')
  )
    throw new Error(`refusing to touch the host page: ${rel}`);
  return target;
}

function assertOut(out) {
  const parts = path.resolve(out).split(path.sep);
  if (parts.at(-1) !== 'jarvis' || parts.at(-2) !== 'public')
    throw new Error(`refusing: the snapshot lives only in public/jarvis/`);
}

function assertShellOut(out) {
  const parts = path.resolve(out).split(path.sep);
  if (
    parts.at(-1) !== 'snapshot' ||
    parts.at(-2) !== 'jarvis' ||
    parts.at(-3) !== 'src'
  )
    throw new Error(
      `refusing: his talk modules live only in src/jarvis/snapshot/`,
    );
}

function readSnapshot(out) {
  try {
    return JSON.parse(readFileSync(path.join(out, SNAPSHOT_FILE), 'utf8'));
  } catch {
    return null;
  }
}

const keyOf = (root, rel) => `${root}:${rel}`;

/** Every file under dir as a posix path from it (prefixed), none when absent. */
function filesUnder(dir, prefix = '', found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) filesUnder(path.join(dir, entry.name), rel, found);
    else found.push(rel);
  }
  return found;
}

/** What his folder changed: allowed, the app is then behind (exit 3). */
export const HIS_CHANGES = Object.freeze(['new', 'source changed', 'removed']);

/**
 * The exit code of --check for its differences: 0 none, 3 only his folder
 * moved on, 1 the app's copy was touched.
 * @param {{ change: string }[]} differences
 */
export function checkExitCode(differences) {
  if (!differences.length) return 0;
  return differences.every((d) => HIS_CHANGES.includes(d.change)) ? 3 : 1;
}

/**
 * The source as SNAPSHOT.json records it: always relative to the repository
 * root (with ".." parts when the folder lies outside it), in forward slashes,
 * so that no machine's folder names reach the file, which is published.
 * A source on another drive (Windows), which no relative path reaches, is
 * recorded as its last two parts only.
 */
export function recordedSource(src, repoRoot = REPO_ROOT) {
  const rel = path.relative(repoRoot, path.resolve(src));
  if (path.isAbsolute(rel))
    return posix(
      path.join(path.basename(path.dirname(rel)), path.basename(rel)),
    );
  return rel ? posix(rel) : '.';
}

/**
 * The folder a recorded source names: a relative value is resolved against
 * the repository root; an absolute one (written by an older script) is
 * taken as it is.
 */
export function recordedSourceFolder(recorded, repoRoot = REPO_ROOT) {
  const value = String(recorded);
  return path.isAbsolute(value)
    ? value
    : path.resolve(repoRoot, ...value.split('/'));
}

/**
 * Builds the snapshot (or, with check, only compares it with the source).
 * @param {{ source?: string, out?: string, shellOut?: string, appSrc?: string,
 *   check?: boolean, now?: () => Date }} options
 */
export function syncJarvis(options = {}) {
  if (options.out !== undefined && options.shellOut === undefined) {
    const error = new Error(
      'refusing: a sync into another out folder must name its shellOut as well, or his talk modules would be written into the app',
    );
    error.exitCode = 2;
    throw error;
  }
  const {
    source = DEFAULT_SOURCE,
    out = DEFAULT_OUT,
    shellOut = DEFAULT_SHELL_OUT,
    appSrc = DEFAULT_APP_SRC,
    check = false,
    now = () => new Date(),
  } = options;
  assertOut(out);
  assertShellOut(shellOut);
  const src = path.resolve(source);
  const plan = planSnapshot(src);
  const shell = planShell(src, path.resolve(appSrc));
  const previous = readSnapshot(out);
  const outOf = (root) => (root === SHELL_ROOT ? shellOut : out);
  const entries = plan.files.map(({ path: rel, kind }) => {
    const input = readFileSync(path.join(src, ...rel.split('/')));
    const { bytes, rewrites } = transformFile(kind, input);
    return {
      root: PAGE_ROOT,
      path: rel,
      kind,
      source: sha256(input),
      written: sha256(bytes),
      size: bytes.length,
      rewrites,
      bytes,
    };
  });
  for (const { path: rel, kind, target, app } of shell) {
    if (kind === 'reexport') {
      const appText = readFileSync(app);
      const from = path.dirname(targetPath(shellOut, rel));
      let specifier = posix(path.relative(from, app));
      if (!specifier.startsWith('.')) specifier = `./${specifier}`;
      const bytes = Buffer.from(
        reexportText(rel, specifier, hasDefaultExport(appText)),
        'utf8',
      );
      entries.push({
        root: SHELL_ROOT,
        path: rel,
        kind,
        target,
        // The app's module is the source: a changed export list shows.
        source: sha256(appText),
        written: sha256(bytes),
        size: bytes.length,
        rewrites: { three: 0, addons: 0, paths: 0 },
        bytes,
      });
      continue;
    }
    const input = readFileSync(path.join(src, ...rel.split('/')));
    const { bytes, rewrites } = transformFile(kind, input);
    entries.push({
      root: SHELL_ROOT,
      path: rel,
      kind,
      source: sha256(input),
      written: sha256(bytes),
      size: bytes.length,
      rewrites,
      bytes,
    });
  }
  // Every font and sheet his style sheets name is in the snapshot.
  const pagePaths = new Set(plan.files.map((f) => f.path));
  for (const entry of entries)
    if (entry.root === PAGE_ROOT && entry.kind === 'css')
      for (const { ref, path: named } of cssReferences(
        entry.bytes.toString('utf8'),
        entry.path,
      ))
        if (!pagePaths.has(named))
          throw new Error(
            `his ${entry.path} names ${ref}, but ${named}, which is not in the snapshot (no such file in his folder)`,
          );
  const totals = { three: 0, addons: 0, paths: 0 };
  for (const entry of entries)
    for (const key of Object.keys(totals)) totals[key] += entry.rewrites[key];

  // A snapshot written before the second root knew only the page's root.
  const known = new Map(
    (previous?.files ?? []).map((f) => [
      keyOf(f.root ?? PAGE_ROOT, f.path),
      { ...f, root: f.root ?? PAGE_ROOT },
    ]),
  );
  const differences = [];
  const shown = (entry) =>
    entry.root === PAGE_ROOT ? entry.path : `${entry.root}/${entry.path}`;
  // The app's written copy is compared with its record, apart from whether
  // his source moved on, so a touched file is never hidden behind a change
  // of his. A file whose source is unchanged but would now be written
  // differently (the rules changed) is the app's difference too.
  const touched = (f, target) =>
    !existsSync(target) || sha256(readFileSync(target)) !== f.written;
  for (const entry of entries) {
    const before = known.get(keyOf(entry.root, entry.path));
    const target = targetPath(outOf(entry.root), entry.path);
    if (!before) {
      differences.push({ path: shown(entry), change: 'new' });
      continue;
    }
    const moved = before.source !== entry.source;
    if (moved)
      differences.push({ path: shown(entry), change: 'source changed' });
    if (touched(before, target) || (!moved && before.written !== entry.written))
      differences.push({ path: shown(entry), change: 'snapshot file differs' });
  }
  const wanted = new Set(entries.map((entry) => keyOf(entry.root, entry.path)));
  for (const [key, f] of known)
    if (!wanted.has(key)) {
      // A forged entry is refused here, before anything is written.
      const ours = f.root === PAGE_ROOT || f.root === SHELL_ROOT;
      const target = ours ? targetPath(outOf(f.root), f.path) : null;
      differences.push({ path: shown(f), change: 'removed' });
      if (ours && touched(f, target))
        differences.push({ path: shown(f), change: 'snapshot file differs' });
    }
  // A file in either root that no snapshot wrote (host/ and SNAPSHOT.json
  // are not the snapshot's): reported, never deleted.
  const present = [
    ...PATH_ROOTS.flatMap((dir) =>
      filesUnder(path.join(out, dir), dir).map((rel) => [PAGE_ROOT, rel]),
    ),
    ...filesUnder(shellOut).map((rel) => [SHELL_ROOT, rel]),
  ];
  for (const [root, rel] of present)
    if (!wanted.has(keyOf(root, rel)) && !known.has(keyOf(root, rel)))
      differences.push({
        path: shown({ root, path: rel }),
        change: 'not written by the snapshot',
      });

  if (check) return { check: true, source: src, differences, totals };

  for (const entry of entries) {
    const target = targetPath(outOf(entry.root), entry.path);
    mkdirSync(path.dirname(target), { recursive: true });
    if (!existsSync(target) || sha256(readFileSync(target)) !== entry.written)
      writeFileSync(target, entry.bytes);
  }
  // Only files the previous snapshot wrote, and only inside their root.
  for (const [key, f] of known) {
    if (wanted.has(key)) continue;
    if (f.root !== PAGE_ROOT && f.root !== SHELL_ROOT) continue;
    const target = targetPath(outOf(f.root), f.path);
    if (existsSync(target) && statSync(target).isFile()) unlinkSync(target);
  }
  const snapshot = {
    source: recordedSource(src),
    time: now().toISOString(),
    mount: MOUNT,
    roots: {
      [PAGE_ROOT]: 'his orb page, served by the app (the frame loads it)',
      [SHELL_ROOT]: `his talk modules, bundled with the app: the import closure of ${SHELL_ENTRIES.join(', ')}`,
    },
    rules: {
      three: `bare "three" -> ${THREE_MODULE}`,
      addons: `"three/addons/" -> ${THREE_ADDONS}`,
      paths: `/${PATH_ROOTS.join('/, /')}/ -> ${MOUNT}<root>/ (his js and css)`,
      copy: `${SHELL_ROOT}/shell/: byte for byte`,
      reexport: `${SHELL_ROOT}/${MIRROR}...: generated, re-exports the app's own src/... module`,
    },
    rewrites: totals,
    files: entries.map(({ bytes: _bytes, ...entry }) => entry),
    skipped: plan.skipped,
  };
  writeFileSync(
    targetPath(out, SNAPSHOT_FILE),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  return { check: false, source: src, differences, totals, snapshot };
}

/**
 * What --check prints and its exit code: one line per difference, then the
 * last line (a match, the app's copy touched, or how far behind his folder).
 * @param {{ source: string, differences: { path: string, change: string }[] }} result
 */
export function checkReport(result) {
  const code = checkExitCode(result.differences);
  const lines = result.differences.map((d) => `${d.change}: ${d.path}`);
  if (code === 0)
    lines.push(
      `public/jarvis/ and src/jarvis/snapshot/ match ${result.source}`,
    );
  else if (code === 1)
    lines.push(
      `${result.differences.length} difference(s) from ${result.source}; the app's copy was touched`,
    );
  else lines.push(`behind his folder: ${result.differences.length} files`);
  return { code, lines };
}

function main(argv) {
  const check = argv.includes('--check');
  const rest = argv.filter((arg) => arg !== '--check');
  if (rest.length > 1 || rest.some((arg) => arg.startsWith('-'))) {
    console.error('usage: node scripts/sync-jarvis.mjs [source] [--check]');
    return 2;
  }
  const result = syncJarvis({ source: rest[0] ?? DEFAULT_SOURCE, check });
  if (check) {
    const { code, lines } = checkReport(result);
    for (const line of lines) console.log(line);
    return code;
  }
  for (const d of result.differences) console.log(`${d.change}: ${d.path}`);
  const t = result.totals;
  console.log(
    `wrote ${result.snapshot.files.length} files to public/jarvis/ and src/jarvis/snapshot/ from ${result.source} ` +
      `(rewrites: three ${t.three}, addons ${t.addons}, paths ${t.paths})`,
  );
  const strays = result.differences.filter(
    (d) => d.change === 'not written by the snapshot',
  ).length;
  if (strays)
    console.error(
      `${strays} file(s) in public/jarvis/ or src/jarvis/snapshot/ were not written by the snapshot and were left in place: remove them by hand`,
    );
  return strays ? 1 : 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`sync-jarvis: ${error.message}`);
    process.exitCode = error.exitCode ?? 1;
  }
}
