// The Jarvis snapshot script (scripts/sync-jarvis.mjs): its two rewrites
// are pure and change nothing else; it writes only inside public/jarvis/ and
// src/jarvis/snapshot/, keeps the host page, records every file of both
// roots; his talk modules are their import closure, his mirror imports are
// generated re-exports of the app's own modules; and the snapshot in the copy
// holds no bare "three" specifier and no absolute path outside /jarvis/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';
import {
  SHELL_ENTRIES,
  THREE_ADDONS,
  THREE_MODULE,
  hasDefaultExport,
  mapThreeSpecifier,
  planShell,
  reexportText,
  relativeImports,
  rewriteCssPaths,
  rewriteJsPaths,
  rewriteSpecifiers,
  syncJarvis,
  targetPath,
  transformFile,
  checkExitCode,
  checkReport,
  recordedSource,
  recordedSourceFolder,
} from '../../scripts/sync-jarvis.mjs';

const SNAPSHOT = fileURLToPath(
  new URL('../../public/jarvis/', import.meta.url),
);
const SHELL = fileURLToPath(
  new URL('../../src/jarvis/snapshot/', import.meta.url),
);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('bare three.js specifiers become absolute paths; comments and relative imports stay', () => {
  const source = [
    'import * as THREE from "three";',
    "import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';",
    'import {',
    '\tVector2,',
    '\tHalfFloatType',
    "} from 'three';",
    "export { Pass } from 'three/addons/postprocessing/Pass.js';",
    "import { Pass } from './Pass.js';",
    '/**',
    " * @three_import import { Pass } from 'three/addons/postprocessing/Pass.js';",
    ' */',
    "// import { nothing } from 'three';",
    'const lazy = () => import("three");',
    'const name = "three";',
  ].join('\n');
  const out = rewriteSpecifiers(source);
  assert.equal(out.three, 3);
  assert.equal(out.addons, 2);
  const lines = out.text.split('\n');
  assert.equal(lines[0], `import * as THREE from "${THREE_MODULE}";`);
  assert.equal(
    lines[1],
    `import { EffectComposer } from '${THREE_ADDONS}postprocessing/EffectComposer.js';`,
  );
  assert.equal(lines[5], `} from '${THREE_MODULE}';`);
  assert.equal(
    lines[6],
    `export { Pass } from '${THREE_ADDONS}postprocessing/Pass.js';`,
  );
  // Untouched: the relative import, the JSDoc and line comments, a plain string.
  for (const i of [7, 9, 11, 13]) assert.equal(lines[i], source.split('\n')[i]);
  assert.equal(lines[12], `const lazy = () => import("${THREE_MODULE}");`);
  // Running it again changes nothing.
  assert.deepEqual(rewriteSpecifiers(out.text), {
    text: out.text,
    three: 0,
    addons: 0,
  });
  assert.equal(
    mapThreeSpecifier('three/examples/jsm/x.js'),
    'three/examples/jsm/x.js',
  );
});

test('absolute paths of his page move under /jarvis/; nothing else does', () => {
  const js = [
    '// Loads the Blender bake: /assets/orb.json plus four raw binaries.',
    'export async function loadBake(base = "/assets/") {}',
    "new Loader().load('/assets/flare.png');",
    'img.src = `/vendor/x.png`;',
    'fetch("/api/chat");',
    'const done = "/jarvis/assets/a";',
    'const rel = "./js/a.js";',
  ].join('\n');
  const out = rewriteJsPaths(js);
  assert.equal(out.paths, 3);
  assert.deepEqual(out.text.split('\n'), [
    '// Loads the Blender bake: /assets/orb.json plus four raw binaries.',
    'export async function loadBake(base = "/jarvis/assets/") {}',
    "new Loader().load('/jarvis/assets/flare.png');",
    'img.src = `/jarvis/vendor/x.png`;',
    'fetch("/api/chat");',
    'const done = "/jarvis/assets/a";',
    'const rel = "./js/a.js";',
  ]);
  const css = [
    '@font-face { src: url("/vendor/fonts/a.woff2") format("woff2"); }',
    '.a { background: url(/assets/b.png); }',
    "@import '/css/c.css';",
    '.d { background: url(https://example.org/assets/e.png); }',
  ].join('\n');
  const moved = rewriteCssPaths(css);
  assert.equal(moved.paths, 3);
  assert.match(moved.text, /url\("\/jarvis\/vendor\/fonts\/a\.woff2"\)/);
  assert.match(moved.text, /url\(\/jarvis\/assets\/b\.png\)/);
  assert.match(moved.text, /@import '\/jarvis\/css\/c\.css';/);
  assert.match(moved.text, /url\(https:\/\/example\.org\/assets\/e\.png\)/);
  // Binary files are copied byte for byte; vendored modules get no path rewrite.
  const bytes = Buffer.from([0, 34, 47, 97, 115, 115, 101, 116, 115, 47]);
  assert.equal(transformFile('binary', bytes).bytes, bytes);
  const vendor = transformFile(
    'vendor-js',
    Buffer.from("import { A } from 'three';\nconst p = '/js/x';\n"),
  );
  assert.equal(
    vendor.bytes.toString(),
    `import { A } from '${THREE_MODULE}';\nconst p = '/js/x';\n`,
  );
  assert.deepEqual(vendor.rewrites, { three: 1, addons: 0, paths: 0 });
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'sync-jarvis-'));
  const src = path.join(root, 'JARVIS', 'public');
  const write = (rel, text) => {
    const file = path.join(src, ...rel.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write(
    'js/main.js',
    'import * as THREE from "three";\nimport { load } from "./bake.js";\nconst flare = "/assets/flare.png";\n',
  );
  write('js/bake.js', 'export const load = (base = "/assets/") => base;\n');
  write(
    'js/scene.js',
    'import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";\n',
  );
  write('assets/orb.json', JSON.stringify({ files: { posA: 'orb_posA.f32' } }));
  write('assets/orb_posA.f32', 'binary\u0000"/assets/"');
  write('assets/flare.png', 'png');
  write('assets/poster.png', 'big');
  write('assets/favicon.png', 'icon');
  write('vendor/three/LICENSE', 'MIT');
  write(
    'vendor/three/build/three.module.js',
    "export * from './three.core.js';\n",
  );
  write('vendor/three/build/three.core.js', 'export const REVISION = "187";\n');
  write(
    'vendor/three/examples/jsm/postprocessing/EffectComposer.js',
    "import { Clock } from 'three';\nimport { CopyShader } from '../shaders/CopyShader.js';\n",
  );
  write(
    'vendor/three/examples/jsm/shaders/CopyShader.js',
    "import { Vector2 } from 'three';\nexport const CopyShader = {};\n",
  );
  write('vendor/three/examples/jsm/postprocessing/Unused.js', 'never copied');
  write('vendor/fonts/a.woff2', 'font');
  write('vendor/fonts/LICENSE-a.txt', 'OFL');
  write('css/main.css', '@font-face { src: url("/vendor/fonts/a.woff2"); }\n');
  write(
    'css/talk.css',
    '.jarvis-talk { font-family: A; }\n@font-face { src: url(/vendor/fonts/a.woff2); }\n',
  );
  // His talk modules: the five entries and what they import.
  write(
    'shell/conversation.js',
    [
      'import { layout } from "../js/typeset.js";',
      'import { WORDS } from "./words.js";',
      '/** @param {ReturnType<import("./orb.js").createOrb>} orb */',
      'export function mountConversation() { return layout(WORDS); }',
      '',
    ].join('\n'),
  );
  write(
    'shell/gestures.js',
    'import { WORDS } from "./conversation.js";\nexport const attachGestures = () => WORDS;\n',
  );
  write('shell/words.js', 'export const WORDS = { hint: "x" };\n');
  write(
    'shell/caption.js',
    'import { layout } from "../js/typeset.js";\nexport const mountCaption = () => layout;\n',
  );
  write(
    'shell/presenter.js',
    [
      'import { createVoicePlayer } from "../mixantir/src/jarvis/voicePlayer.js";',
      'import {',
      '  readSoundSettings,',
      '} from "../mixantir/src/audio/soundSettings.js";',
      'export const createPresenter = () => [createVoicePlayer, readSoundSettings];',
      '',
    ].join('\n'),
  );
  write(
    'shell/listen.js',
    'import { rmsOf } from "../mixantir/src/jarvis/voicePlayer.js";\nexport const createListener = () => rmsOf;\n',
  );
  write('shell/orb.js', 'never copied: only a JSDoc type names it');
  write('shell/app.js', 'never copied');
  write(
    'js/typeset.js',
    'export const layout = (x) => x;\nexport const FONT = "/vendor/fonts/a.woff2";\n',
  );
  write('mixantir/src/jarvis/voicePlayer.js', 'his mirror: never copied');
  write('mixantir/src/audio/soundSettings.js', 'his mirror: never copied');
  // The app's own modules his mirror paths stand for.
  const app = path.join(root, 'src');
  mkdirSync(path.join(app, 'jarvis'), { recursive: true });
  mkdirSync(path.join(app, 'audio'), { recursive: true });
  writeFileSync(
    path.join(app, 'jarvis', 'voicePlayer.js'),
    'export function createVoicePlayer() {}\nexport const rmsOf = () => 0;\n',
  );
  writeFileSync(
    path.join(app, 'audio', 'soundSettings.js'),
    'export const readSoundSettings = () => ({});\nexport default readSoundSettings;\n',
  );
  const out = path.join(root, 'public', 'jarvis');
  const shellOut = path.join(app, 'jarvis', 'snapshot');
  mkdirSync(path.join(out, 'host'), { recursive: true });
  writeFileSync(path.join(out, 'host', 'host.js'), 'mine');
  return { root, src, out, shellOut, app, write };
}

test('the snapshot: what is copied, what is recorded, --check, and where it may write', () => {
  const { root, src, out, shellOut, app, write } = fixture();
  const sync = (options = {}) =>
    syncJarvis({ source: src, out, shellOut, appSrc: app, ...options });
  try {
    const now = () => new Date('2026-11-30T08:00:00Z');
    const first = sync({ now });
    const files = first.snapshot.files
      .filter((f) => f.root === 'public/jarvis')
      .map((f) => f.path)
      .sort();
    assert.deepEqual(files, [
      'assets/flare.png',
      'assets/orb.json',
      'assets/orb_posA.f32',
      'css/main.css',
      'css/talk.css',
      'js/bake.js',
      'js/main.js',
      'js/scene.js',
      'js/typeset.js',
      'vendor/fonts/LICENSE-a.txt',
      'vendor/fonts/a.woff2',
      'vendor/three/LICENSE',
      'vendor/three/build/three.core.js',
      'vendor/three/build/three.module.js',
      'vendor/three/examples/jsm/postprocessing/EffectComposer.js',
      'vendor/three/examples/jsm/shaders/CopyShader.js',
    ]);
    assert.deepEqual(
      first.snapshot.skipped.map((s) => s.path),
      ['assets/poster.png', 'assets/favicon.png'],
    );
    // The second root: the closure of the five entries, nothing else of his.
    const shell = first.snapshot.files.filter(
      (f) => f.root === 'src/jarvis/snapshot',
    );
    assert.deepEqual(
      shell.map((f) => [f.path, f.kind]),
      [
        ['js/typeset.js', 'js'],
        ['mixantir/src/audio/soundSettings.js', 'reexport'],
        ['mixantir/src/jarvis/voicePlayer.js', 'reexport'],
        ['shell/caption.js', 'copy'],
        ['shell/conversation.js', 'copy'],
        ['shell/gestures.js', 'copy'],
        ['shell/listen.js', 'copy'],
        ['shell/presenter.js', 'copy'],
        ['shell/words.js', 'copy'],
      ],
    );
    // His talk modules byte for byte; his js/ with his modules' rules.
    for (const rel of SHELL_ENTRIES)
      assert.equal(
        readFileSync(path.join(shellOut, rel), 'utf8'),
        readFileSync(path.join(src, rel), 'utf8'),
      );
    assert.match(
      readFileSync(path.join(shellOut, 'js/typeset.js'), 'utf8'),
      /"\/jarvis\/vendor\/fonts\/a\.woff2"/,
    );
    // The mirror imports: one generated line each, to the app's own module,
    // the default export only where the app's module has one.
    assert.equal(
      readFileSync(
        path.join(shellOut, 'mixantir/src/jarvis/voicePlayer.js'),
        'utf8',
      )
        .split('\n')
        .filter((line) => line && !line.startsWith('//'))
        .join('\n'),
      "export * from '../../../../voicePlayer.js';",
    );
    assert.match(
      readFileSync(
        path.join(shellOut, 'mixantir/src/audio/soundSettings.js'),
        'utf8',
      ),
      /^\/\/ GENERATED[\s\S]*export \* from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/audio\/soundSettings\.js';\nexport \{ default \} from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/audio\/soundSettings\.js';\n$/,
    );
    assert.equal(
      shell.find((f) => f.kind === 'reexport').target,
      'src/audio/soundSettings.js',
    );
    // Fonts are copied as they are; talk.css's font address moves under /jarvis/.
    assert.equal(
      readFileSync(path.join(out, 'vendor/fonts/LICENSE-a.txt'), 'utf8'),
      'OFL',
    );
    assert.match(
      readFileSync(path.join(out, 'css/talk.css'), 'utf8'),
      /url\(\/jarvis\/vendor\/fonts\/a\.woff2\)/,
    );
    assert.deepEqual(first.totals, { three: 3, addons: 1, paths: 6 });
    const recorded = JSON.parse(
      readFileSync(path.join(out, 'SNAPSHOT.json'), 'utf8'),
    );
    // Recorded relative to the repository root, and read back to the folder.
    assert.equal(path.isAbsolute(recorded.source), false, recorded.source);
    assert.equal(recordedSourceFolder(recorded.source), src);
    assert.equal(recorded.time, '2026-11-30T08:00:00.000Z');
    for (const f of recorded.files) {
      const base = f.root === 'src/jarvis/snapshot' ? shellOut : out;
      const from =
        f.kind === 'reexport'
          ? path.join(root, ...f.target.split('/'))
          : path.join(src, f.path);
      assert.equal(f.source, sha256(readFileSync(from)), f.path);
      assert.equal(f.written, sha256(readFileSync(path.join(base, f.path))));
      assert.equal(f.size, readFileSync(path.join(base, f.path)).length);
    }
    // A binary is byte for byte, even when it holds a path-like string.
    assert.equal(
      readFileSync(path.join(out, 'assets/orb_posA.f32'), 'utf8'),
      'binary\u0000"/assets/"',
    );
    assert.equal(
      readFileSync(path.join(out, 'host', 'host.js'), 'utf8'),
      'mine',
    );

    // --check: nothing differs now; then a source change and a removal are
    // reported, and nothing is written.
    assert.deepEqual(sync({ check: true }).differences, []);
    write('js/bake.js', 'export const load = () => 1;\n');
    rmSync(path.join(src, 'assets', 'flare.png'));
    // Both roots are compared: his module, a written file, the app's module.
    write('shell/words.js', 'export const WORDS = { hint: "y" };\n');
    writeFileSync(path.join(shellOut, 'shell', 'caption.js'), 'edited');
    writeFileSync(
      path.join(app, 'jarvis', 'voicePlayer.js'),
      'export function createVoicePlayer() {}\nexport const rmsOf = () => 1;\n',
    );
    rmSync(path.join(src, 'shell', 'listen.js'));
    write(
      'shell/listen.js',
      'export const createListener = () => 0;\n// no mirror import any more\n',
    );
    const before = readFileSync(path.join(out, 'js/bake.js'), 'utf8');
    const check = sync({ check: true });
    assert.deepEqual(check.differences, [
      { path: 'js/bake.js', change: 'source changed' },
      {
        path: 'src/jarvis/snapshot/mixantir/src/jarvis/voicePlayer.js',
        change: 'source changed',
      },
      {
        path: 'src/jarvis/snapshot/shell/caption.js',
        change: 'snapshot file differs',
      },
      {
        path: 'src/jarvis/snapshot/shell/listen.js',
        change: 'source changed',
      },
      { path: 'src/jarvis/snapshot/shell/words.js', change: 'source changed' },
      { path: 'assets/flare.png', change: 'removed' },
    ]);
    assert.equal(readFileSync(path.join(out, 'js/bake.js'), 'utf8'), before);
    // A sync removes only what its own last snapshot wrote, in both roots.
    writeFileSync(path.join(out, 'assets', 'mine.txt'), 'kept');
    writeFileSync(path.join(shellOut, 'shell', 'mine.js'), 'kept');
    sync({ now });
    assert.equal(existsSync(path.join(out, 'assets', 'flare.png')), false);
    assert.equal(
      readFileSync(path.join(out, 'assets', 'mine.txt'), 'utf8'),
      'kept',
    );
    assert.equal(
      readFileSync(path.join(shellOut, 'shell', 'mine.js'), 'utf8'),
      'kept',
    );
    assert.equal(
      readFileSync(path.join(shellOut, 'shell', 'caption.js'), 'utf8'),
      readFileSync(path.join(src, 'shell', 'caption.js'), 'utf8'),
    );
    // voicePlayer.js is still imported by presenter.js: still generated.
    assert.ok(
      existsSync(path.join(shellOut, 'mixantir/src/jarvis/voicePlayer.js')),
    );
    // Kept, but --check names them: no snapshot wrote them.
    assert.deepEqual(sync({ check: true }).differences, [
      { path: 'assets/mine.txt', change: 'not written by the snapshot' },
      {
        path: 'src/jarvis/snapshot/shell/mine.js',
        change: 'not written by the snapshot',
      },
    ]);
    rmSync(path.join(out, 'assets', 'mine.txt'));
    rmSync(path.join(shellOut, 'shell', 'mine.js'));
    assert.deepEqual(sync({ check: true }).differences, []);
    assert.equal(
      readFileSync(path.join(out, 'host', 'host.js'), 'utf8'),
      'mine',
    );

    // Refusals: another output folder, a path out of it, the host page, not his page.
    assert.throws(
      () => sync({ out: path.join(root, 'public', 'other') }),
      /only in public\/jarvis/,
    );
    assert.throws(
      () => sync({ shellOut: path.join(root, 'src', 'jarvis', 'other') }),
      /only in src\/jarvis\/snapshot/,
    );
    assert.throws(() => targetPath(out, '../escape.js'), /outside/);
    assert.throws(() => targetPath(shellOut, '../start.js'), /outside/);
    assert.throws(() => targetPath(out, 'host/host.js'), /host page/);
    assert.throws(() => sync({ source: root }), /not the Jarvis page/);
    assert.deepEqual(readdirSync(path.join(root, 'public')), ['jarvis']);
    assert.deepEqual(readdirSync(path.join(root, 'src')).sort(), [
      'audio',
      'jarvis',
    ]);
    assert.deepEqual(readdirSync(path.join(root, 'src', 'jarvis')).sort(), [
      'snapshot',
      'voicePlayer.js',
    ]);

    // A mirror import the app has no module for: a plain sentence, nothing written.
    write(
      'shell/caption.js',
      'import { x } from "../mixantir/src/jarvis/gone.js";\nexport const mountCaption = () => x;\n',
    );
    const kept = readFileSync(path.join(out, 'SNAPSHOT.json'), 'utf8');
    assert.throws(
      () => sync({ now }),
      /^Error: his shell\/caption\.js imports mixantir\/src\/jarvis\/gone\.js, but the app has no module src\/jarvis\/gone\.js for it to stand for$/,
    );
    assert.equal(readFileSync(path.join(out, 'SNAPSHOT.json'), 'utf8'), kept);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--check and a sync see a file in either root that the snapshot did not write; host/ and SNAPSHOT.json are not counted', () => {
  const { root, out, shellOut, src, app } = fixture();
  const sync = (options = {}) =>
    syncJarvis({ source: src, out, shellOut, appSrc: app, ...options });
  try {
    sync();
    assert.deepEqual(sync({ check: true }).differences, []);
    const strays = [
      [shellOut, 'shell/extra-not-written.js'],
      [shellOut, 'mixantir/src/jarvis/speaker.js'],
      [out, 'js/extra.js'],
      [out, 'vendor/fonts/extra.woff2'],
    ];
    for (const [dir, rel] of strays) {
      const file = path.join(dir, ...rel.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'hand-written');
    }
    writeFileSync(path.join(out, 'host', 'extra.js'), 'the host page is mine');
    const expected = [
      'js/extra.js',
      'src/jarvis/snapshot/mixantir/src/jarvis/speaker.js',
      'src/jarvis/snapshot/shell/extra-not-written.js',
      'vendor/fonts/extra.woff2',
    ];
    const found = (result) =>
      result.differences
        .filter((d) => d.change === 'not written by the snapshot')
        .map((d) => d.path)
        .sort();
    const checked = sync({ check: true });
    assert.deepEqual(found(checked), expected);
    assert.equal(checked.differences.length, expected.length);
    // A sync reports them too and leaves them where they are.
    assert.deepEqual(found(sync()), expected);
    for (const [dir, rel] of strays)
      assert.ok(existsSync(path.join(dir, ...rel.split('/'))), rel);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('his talk modules may import only relative paths with a plain string; anything else is refused before a file is written', () => {
  const cases = [
    [
      'import { chat } from "/js/chat.js";',
      /"\/js\/chat\.js", which is not a relative path/,
    ],
    ['import { ref } from "vue";', /"vue", which is not a relative path/],
    [
      'import x from "https://example.invalid/x.js";',
      /"https:\/\/example\.invalid\/x\.js", which is not a relative path/,
    ],
    [
      'export { a } from "/js/a.js";',
      /"\/js\/a\.js", which is not a relative path/,
    ],
    ['export * from "lodash";', /"lodash", which is not a relative path/],
    [
      'const lazy = () => import(`./lazy.js`);',
      /import\(\) of something other than a plain string/,
    ],
    [
      'const name = "./lazy.js";\nconst lazy = () => import(name);',
      /import\(\) of something other than a plain string/,
    ],
    [
      'function later() {\n  return import("vue");\n}',
      /"vue", which is not a relative path/,
    ],
  ];
  for (const [line, refusal] of cases) {
    const { root, out, shellOut, src, app, write } = fixture();
    try {
      write(
        'shell/conversation.js',
        `${line}\nimport { WORDS } from "./words.js";\nexport function mountConversation() { return WORDS; }\n`,
      );
      assert.throws(
        () => syncJarvis({ source: src, out, shellOut, appSrc: app }),
        (error) =>
          refusal.test(error.message) &&
          /^his shell\/conversation\.js /.test(error.message),
        line,
      );
      assert.equal(existsSync(path.join(out, 'SNAPSHOT.json')), false, line);
      assert.equal(existsSync(shellOut), false, line);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // A plain relative dynamic import is followed; one in a comment is not.
  const { root, src, app, write } = fixture();
  try {
    write(
      'shell/conversation.js',
      [
        '/** @param {ReturnType<import("./orb.js").createOrb>} orb */',
        '// import("./commented.js")',
        'export const mountConversation = () => import("./lazy.js");',
        '',
      ].join('\n'),
    );
    write('shell/lazy.js', 'export const lazy = 1;\n');
    const plan = planShell(src, app).map((f) => f.path);
    assert.ok(plan.includes('shell/lazy.js'));
    assert.ok(!plan.includes('shell/orb.js'));
    assert.ok(!plan.includes('shell/commented.js'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a font or sheet that his style sheets name must be in the snapshot', () => {
  const cases = [
    [
      'css/talk.css',
      '@font-face { src: url("../vendor/fonts/missing.woff2"); }\n',
      'vendor/fonts/missing.woff2',
    ],
    [
      'css/talk.css',
      '@font-face { src: url(/vendor/fonts/also-missing.woff2); }\n',
      'vendor/fonts/also-missing.woff2',
    ],
    ['css/main.css', "@import '/css/gone.css';\n", 'css/gone.css'],
  ];
  for (const [rel, text, missing] of cases) {
    const { root, out, shellOut, src, app, write } = fixture();
    try {
      write(rel, text);
      assert.throws(
        () => syncJarvis({ source: src, out, shellOut, appSrc: app }),
        (error) =>
          error.message.startsWith(`his ${rel} names `) &&
          error.message.includes(`${missing}, which is not in the snapshot`),
        rel,
      );
      assert.equal(existsSync(path.join(out, 'SNAPSHOT.json')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // What resolves, and what is not his folder's, passes.
  const { root, out, shellOut, src, app, write } = fixture();
  try {
    write(
      'css/talk.css',
      [
        '@font-face { src: url("../vendor/fonts/a.woff2?v=2#x") format("woff2"); }',
        '.a { background: url(data:image/png;base64,AAAA); }',
        '.b { background: url("https://example.org/b.png"); }',
        '.c { mask: url(#mask); }',
        '',
      ].join('\n'),
    );
    syncJarvis({ source: src, out, shellOut, appSrc: app });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('his talk modules: the closure follows relative imports, not JSDoc types; the re-export keeps a default only when there is one', () => {
  assert.deepEqual(
    relativeImports(
      [
        'import { a } from "./a.js";',
        'import {',
        '  b,',
        '} from "../js/b.js";',
        'export * from "./c.js";',
        ' * @param {ReturnType<import("./orb.js").createOrb>} orb',
        '// const lazy = import("./commented.js");',
        'const lazy = () => import("./lazy.js");',
        'import x from "three";',
      ].join('\n'),
    ),
    ['./a.js', '../js/b.js', './c.js', './lazy.js'],
  );
  assert.equal(hasDefaultExport('export default function x() {}'), true);
  assert.equal(hasDefaultExport('export { a as default };'), true);
  assert.equal(
    hasDefaultExport('export const a = 1;\n// export default a'),
    false,
  );
  assert.equal(
    reexportText('mixantir/src/a.js', '../../a.js'),
    [
      '// GENERATED by scripts/sync-jarvis.mjs: do not edit (SPEC 27.2.2).',
      '// His files import JARVIS/public/mixantir/src/a.js, his mirror of the app; in the',
      "// app that path is the app's own module, so the app runs one copy of it.",
      "export * from '../../a.js';",
      '',
    ].join('\n'),
  );
  assert.match(
    reexportText('mixantir/src/a.js', '../../a.js', true),
    /export \{ default \} from '\.\.\/\.\.\/a\.js';\n$/,
  );
  // His real folder: the closure of the five entries in this copy.
  const real = fileURLToPath(new URL('../../JARVIS/public/', import.meta.url));
  if (existsSync(path.join(real, 'shell', 'conversation.js'))) {
    const plan = planShell(real);
    for (const entry of SHELL_ENTRIES)
      assert.ok(
        plan.some((f) => f.path === entry),
        entry,
      );
    for (const name of [
      'app.js',
      'boot.js',
      'store.js',
      'orb.js',
      'brain.js',
      'settings.js',
    ])
      assert.ok(!plan.some((f) => f.path === `shell/${name}`), name);
    for (const f of plan.filter((f) => f.kind === 'reexport'))
      assert.equal(f.target, f.path.replace(/^mixantir\//, ''));
  }
});

function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file, found);
    else found.push(file);
  }
  return found;
}

function importsOf(code) {
  const sources = [];
  const strings = [];
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (
      [
        'ImportDeclaration',
        'ExportNamedDeclaration',
        'ExportAllDeclaration',
        'ImportExpression',
      ].includes(node.type) &&
      node.source?.type === 'Literal'
    )
      sources.push(node.source.value);
    if (node.type === 'Literal' && typeof node.value === 'string')
      strings.push(node.value);
    if (node.type === 'TemplateElement') strings.push(node.value.cooked ?? '');
    for (const value of Object.values(node))
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
  };
  visit(parseAst(code));
  return { sources, strings };
}

test('the snapshot in this copy loads as written: no bare specifier, every import resolves, every path under /jarvis/', (t) => {
  if (!existsSync(path.join(SNAPSHOT, 'SNAPSHOT.json')))
    return t.skip('no snapshot yet');
  const recorded = JSON.parse(
    readFileSync(path.join(SNAPSHOT, 'SNAPSHOT.json'), 'utf8'),
  );
  const files = walk(SNAPSHOT).filter(
    (f) => !f.includes(`${path.sep}host${path.sep}`),
  );
  const page = recorded.files.filter(
    (f) => (f.root ?? 'public/jarvis') === 'public/jarvis',
  );
  const written = new Set(page.map((f) => f.path));
  for (const f of recorded.files)
    assert.equal(
      sha256(
        readFileSync(
          path.join(
            f.root === 'src/jarvis/snapshot' ? SHELL : SNAPSHOT,
            f.path,
          ),
        ),
      ),
      f.written,
      `${f.root}/${f.path}`,
    );
  // The second root holds exactly what the snapshot recorded for it.
  const shellFiles = recorded.files.filter(
    (f) => f.root === 'src/jarvis/snapshot',
  );
  if (existsSync(SHELL))
    assert.deepEqual(
      walk(SHELL)
        .map((f) => path.relative(SHELL, f).split(path.sep).join('/'))
        .sort(),
      shellFiles.map((f) => f.path).sort(),
    );
  const outside = /^\/(assets|vendor|js|css)\//;
  let modules = 0;
  for (const file of files.filter((f) => f.endsWith('.js'))) {
    modules += 1;
    const rel = path.relative(SNAPSHOT, file).split(path.sep).join('/');
    const { sources, strings } = importsOf(readFileSync(file, 'utf8'));
    for (const spec of sources) {
      assert.ok(
        spec.startsWith('/jarvis/') ||
          spec.startsWith('./') ||
          spec.startsWith('../'),
        `${rel} imports "${spec}"`,
      );
      const target = spec.startsWith('/jarvis/')
        ? spec.slice('/jarvis/'.length)
        : path.posix.join(path.posix.dirname(rel), spec);
      assert.ok(
        written.has(target),
        `${rel} imports ${spec}, which is not in the snapshot`,
      );
    }
    for (const s of strings)
      assert.doesNotMatch(s, outside, `${rel} keeps "${s}"`);
  }
  assert.ok(modules >= 20, `only ${modules} modules`);
  for (const file of files.filter((f) => f.endsWith('.css')))
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      /(url\(\s*|['"])\/(assets|vendor|js|css)\//,
    );
  // The host imports his modules the same way.
  const host = readFileSync(path.join(SNAPSHOT, 'host', 'host.js'), 'utf8');
  for (const spec of importsOf(host).sources)
    assert.ok(
      written.has(path.posix.join('host', spec)),
      `host imports ${spec}`,
    );
});

test('a sync that names out without shellOut is refused with a plain sentence (exit 2) and writes nothing', () => {
  const { root, src, out, shellOut, app } = fixture();
  try {
    const before = readdirSync(out);
    assert.throws(
      () => syncJarvis({ source: src, out, appSrc: app }),
      (error) => {
        assert.match(error.message, /must name its shellOut as well/);
        assert.equal(error.exitCode, 2);
        return true;
      },
    );
    assert.throws(
      () => syncJarvis({ source: src, out, appSrc: app, check: true }),
      /shellOut/,
    );
    assert.deepEqual(readdirSync(out), before);
    assert.equal(existsSync(shellOut), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the recorded source is relative to the repository root, inside it or outside it (with ".."), never absolute; --check never compares it', () => {
  const repo = path.resolve(SNAPSHOT, '..', '..');
  // An absolute source inside the root is written relative.
  assert.equal(
    recordedSource(path.join(repo, 'JARVIS', 'public'), repo),
    'JARVIS/public',
  );
  // One outside is written relative with "..": no folder name above the root.
  const outside = path.join(
    path.dirname(repo),
    'elsewhere',
    'JARVIS',
    'public',
  );
  assert.equal(recordedSource(outside, repo), '../elsewhere/JARVIS/public');
  assert.equal(recordedSource(path.join(repo, '..', 'x'), repo), '../x');
  const far = path.join(tmpdir(), 'elsewhere', 'JARVIS', 'public');
  const written = recordedSource(far, repo);
  assert.equal(path.isAbsolute(written), false, written);
  assert.equal(written.includes('\\'), false, written);
  // Each value read back names the same folder.
  assert.equal(recordedSourceFolder(written, repo), far);
  assert.equal(
    recordedSourceFolder('JARVIS/public', repo),
    path.join(repo, 'JARVIS', 'public'),
  );
  assert.equal(
    recordedSourceFolder('../elsewhere/JARVIS/public', repo),
    outside,
  );
  // An absolute value in an older SNAPSHOT.json still works.
  assert.equal(recordedSourceFolder(far, repo), far);
  const { root, src, out, shellOut, app } = fixture();
  try {
    syncJarvis({ source: src, out, shellOut, appSrc: app });
    const file = path.join(out, 'SNAPSHOT.json');
    const record = JSON.parse(readFileSync(file, 'utf8'));
    // The writer records the fixture's folder (in the temporary folder,
    // outside the repository) relative, and it reads back to that folder.
    assert.equal(path.isAbsolute(record.source), false, record.source);
    assert.equal(recordedSourceFolder(record.source), path.resolve(src));
    const check = () =>
      syncJarvis({
        source: recordedSourceFolder(record.source),
        out,
        shellOut,
        appSrc: app,
        check: true,
      });
    // --check finds the folder from the relative value.
    let result = check();
    assert.deepEqual(result.differences, []);
    assert.equal(checkReport(result).code, 0);
    // An old absolute value in the file changes nothing.
    writeFileSync(
      file,
      JSON.stringify({ ...record, source: path.resolve(src) }),
    );
    result = check();
    assert.deepEqual(result.differences, []);
    assert.equal(checkReport(result).code, 0);
    writeFileSync(
      file,
      JSON.stringify({ ...record, source: '/a/scratch/folder/that/went' }),
    );
    result = syncJarvis({
      source: src,
      out,
      shellOut,
      appSrc: app,
      check: true,
    });
    assert.deepEqual(result.differences, []);
    assert.equal(checkReport(result).code, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--check: 0 when all matches, 3 when only his folder moved on, 1 when the app copy was touched', () => {
  const { root, src, out, shellOut, app, write } = fixture();
  const check = () =>
    syncJarvis({ source: src, out, shellOut, appSrc: app, check: true });
  try {
    syncJarvis({ source: src, out, shellOut, appSrc: app });
    // 0: everything matches.
    let report = checkReport(check());
    assert.equal(report.code, 0);
    assert.match(report.lines.at(-1), /match/);
    // 3: his file changed, one added, one gone; the app's copy is intact.
    write('js/bake.js', 'export const load = () => 2;\n');
    write('assets/new.bin', 'new');
    write(
      'assets/orb.json',
      JSON.stringify({ files: { posA: 'orb_posA.f32', b: 'new.bin' } }),
    );
    rmSync(path.join(src, 'assets', 'flare.png'));
    let result = check();
    report = checkReport(result);
    assert.equal(report.code, 3, report.lines.join('\n'));
    assert.ok(
      report.lines.includes('source changed: js/bake.js'),
      report.lines.join('\n'),
    );
    assert.equal(
      report.lines.at(-1),
      `behind his folder: ${result.differences.length} files`,
    );
    assert.ok(result.differences.some((d) => d.change === 'new'));
    assert.ok(result.differences.some((d) => d.change === 'removed'));
    // 1: a file the snapshot wrote is edited in the app, even beside his changes.
    writeFileSync(path.join(shellOut, 'shell', 'caption.js'), 'edited');
    result = check();
    report = checkReport(result);
    assert.equal(report.code, 1);
    assert.ok(report.lines.includes('source changed: js/bake.js'));
    assert.ok(
      report.lines.includes(
        'snapshot file differs: src/jarvis/snapshot/shell/caption.js',
      ),
    );
    assert.match(report.lines.at(-1), /the app's copy was touched/);
    // 1: a written file whose source also changed is still seen as touched.
    writeFileSync(
      path.join(shellOut, 'shell', 'caption.js'),
      readFileSync(path.join(src, 'shell', 'caption.js')),
    );
    assert.equal(checkReport(check()).code, 3);
    writeFileSync(path.join(out, 'js', 'bake.js'), 'edited too');
    assert.ok(
      check().differences.some(
        (d) => d.path === 'js/bake.js' && d.change === 'snapshot file differs',
      ),
    );
    assert.equal(checkReport(check()).code, 1);
    // A new sync takes his changes in: all matches again.
    syncJarvis({ source: src, out, shellOut, appSrc: app });
    assert.equal(checkReport(check()).code, 0);
    // 1: a file in the snapshot folders that the snapshot did not write.
    writeFileSync(path.join(out, 'js', 'stray.js'), 'hand-written');
    assert.equal(checkReport(check()).code, 1);
    assert.equal(
      checkExitCode([
        { change: 'removed' },
        { change: 'not written by the snapshot' },
      ]),
      1,
    );
    assert.equal(checkExitCode([]), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
