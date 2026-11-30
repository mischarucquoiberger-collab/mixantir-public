// scripts/intro-bundle.mjs on a throw-away project in the temp folder: what
// lands in generated/intro, what does not, and the messages for missing
// files. The project's own esbuild is linked into the fake project, as the
// real build resolves it from the project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  INTRO_TARGET,
  MEDIA,
  REQUIRED_SOURCES,
  buildIntroBundle,
} from '../scripts/intro-bundle.mjs';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ESBUILD = path.resolve(DESK, '..', 'node_modules', 'esbuild');
const HAVE_ESBUILD = fs.existsSync(path.join(PROJECT_ESBUILD, 'package.json'));
const skip = HAVE_ESBUILD ? false : `no esbuild at ${PROJECT_ESBUILD}`;

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function fakeProject(t, { esbuild = true, omit = [] } = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'mx-intro-bundle-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', '{"name":"gods-eye-view","version":"0.0.0"}\n');
  if (esbuild) {
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.symlinkSync(PROJECT_ESBUILD, path.join(root, 'node_modules', 'esbuild'));
  }
  const files = {
    'src/intro/hosts/shell.js':
      "import { MESSAGE } from '../part.js';\nimport look from '../data/look.json' with { type: 'json' };\nwindow.__mxBundleTest = `${MESSAGE} ${look.takeoverAt}`;\n",
    'src/intro/part.js': "export const MESSAGE = 'bundled';\n",
    'src/intro/data/look.json': '{"takeoverAt": 23.8}\n',
    'src/intro/intro.css': '#mx-intro { background: #000; }\n',
    'public/intro/plate.png': 'png',
    'public/intro/poster.webp': 'webp',
    'public/intro/ember.webp': 'webp',
    'public/intro/grain.png': 'png',
    'public/intro/flags.js': 'void 0;\n',
    'public/intro/look.json': '{}\n',
    'public/intro/media/intro.mp4': 'mp4',
    'public/intro/media/loading.mp3': 'mp3',
    'public/intro/media/README.md': '# media\n',
    'public/brand/wordmark.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
    'public/brand/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    if (!omit.includes(rel)) write(root, rel, content);
  }
  const outDir = path.join(root, 'desktop', 'generated', 'intro');
  return { root, outDir };
}

test('the required files and the media are the ones SPEC 6 names', () => {
  assert.deepEqual(
    { ...REQUIRED_SOURCES },
    {
      script: 'src/intro/hosts/shell.js',
      style: 'src/intro/intro.css',
      plate: 'public/intro/plate.png',
      poster: 'public/intro/poster.webp',
      lettering: 'public/brand/wordmark.svg',
    },
  );
  assert.deepEqual(
    MEDIA.map((m) => m.to),
    ['media/intro.mp4', 'media/loading.mp3'],
  );
  assert.equal(INTRO_TARGET, 'chrome140');
});

test('builds the overlay files and nothing else', { skip }, async (t) => {
  const { root, outDir } = fakeProject(t);
  const lines = [];
  const result = await buildIntroBundle({
    projectRoot: root,
    outDir,
    log: (text) => lines.push(text),
  });
  assert.deepEqual(result.files, [
    'ember.webp',
    'grain.png',
    'intro.css',
    'media/intro.mp4',
    'media/loading.mp3',
    'overlay.js',
    'plate.png',
    'poster.webp',
    'wordmark.svg',
  ]);
  assert.deepEqual(result.warnings, []);
  assert.match(result.esbuildVersion, /^0\.25\./);
  const onDisk = [];
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory())
        walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      else onDisk.push(`${prefix}${entry.name}`);
    }
  };
  walk(outDir);
  assert.deepEqual(onDisk.sort(), result.files);
  assert.equal(
    fs.readFileSync(path.join(outDir, 'intro.css'), 'utf8'),
    '#mx-intro { background: #000; }\n',
  );
  assert.equal(
    fs.readFileSync(path.join(outDir, 'wordmark.svg'), 'utf8'),
    '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  );
  assert.equal(
    fs.readFileSync(path.join(outDir, 'media/intro.mp4'), 'utf8'),
    'mp4',
  );
  assert.ok(lines.at(-1).startsWith('intro 9 files, esbuild 0.25.'));
});

test(
  'overlay.js is one classic script that runs without modules',
  { skip },
  async (t) => {
    const { root, outDir } = fakeProject(t);
    await buildIntroBundle({ projectRoot: root, outDir });
    const code = fs.readFileSync(path.join(outDir, 'overlay.js'), 'utf8');
    assert.doesNotMatch(code, /^\s*(import|export)\b/m);
    assert.doesNotMatch(code, /import\.meta/);
    const window = {};
    vm.runInNewContext(code, { window });
    assert.equal(window.__mxBundleTest, 'bundled 23.8');
    // No global of its own: an IIFE.
    const context = vm.createContext({ window: {} });
    vm.runInContext(code, context);
    assert.deepEqual(
      Object.keys(context).filter((k) => k !== 'window'),
      [],
    );
  },
);

for (const [kind, rel] of Object.entries(REQUIRED_SOURCES)) {
  test(
    `a missing ${kind} stops the build and names the file`,
    { skip },
    async (t) => {
      const { root, outDir } = fakeProject(t, { omit: [rel] });
      await assert.rejects(
        buildIntroBundle({ projectRoot: root, outDir }),
        (error) => {
          assert.ok(
            error.message.includes(path.join(root, rel)),
            error.message,
          );
          assert.ok(error.message.startsWith('intro bundle: missing '));
          return true;
        },
      );
    },
  );
}

test('missing media only warn', { skip }, async (t) => {
  const { root, outDir } = fakeProject(t, {
    omit: ['public/intro/media/intro.mp4', 'public/intro/media/loading.mp3'],
  });
  const lines = [];
  const result = await buildIntroBundle({
    projectRoot: root,
    outDir,
    log: (text) => lines.push(text),
  });
  assert.equal(result.warnings.length, 2);
  assert.ok(
    result.warnings[0].startsWith('public/intro/media/intro.mp4 is missing'),
  );
  assert.ok(
    lines.some((line) =>
      line.startsWith('warning: public/intro/media/loading.mp3'),
    ),
  );
  assert.equal(
    result.files.some((f) => f.startsWith('media/')),
    false,
  );
  assert.equal(fs.existsSync(path.join(outDir, 'media')), false);
});

test('a stale file in generated/intro is removed', { skip }, async (t) => {
  const { root, outDir } = fakeProject(t);
  write(outDir, 'old-picture.png', 'old');
  await buildIntroBundle({ projectRoot: root, outDir });
  assert.equal(fs.existsSync(path.join(outDir, 'old-picture.png')), false);
});

test(
  'another output folder is written into but never emptied',
  { skip },
  async (t) => {
    const { root } = fakeProject(t);
    const elsewhere = path.join(root, 'somewhere');
    write(elsewhere, 'keep.txt', 'keep');
    await buildIntroBundle({ projectRoot: root, outDir: elsewhere });
    assert.equal(
      fs.readFileSync(path.join(elsewhere, 'keep.txt'), 'utf8'),
      'keep',
    );
    assert.ok(fs.existsSync(path.join(elsewhere, 'overlay.js')));
  },
);

test('a project without esbuild gets a clear message', async (t) => {
  const { root, outDir } = fakeProject(t, { esbuild: false });
  await assert.rejects(
    buildIntroBundle({ projectRoot: root, outDir }),
    (error) => {
      assert.match(
        error.message,
        /^intro bundle: the project's esbuild could not be loaded from /,
      );
      return true;
    },
  );
});

test('a script that does not build names the file', { skip }, async (t) => {
  const { root, outDir } = fakeProject(t);
  write(root, 'src/intro/hosts/shell.js', 'const = ;\n');
  await assert.rejects(
    buildIntroBundle({ projectRoot: root, outDir }),
    (error) => {
      assert.match(
        error.message,
        /^intro bundle: src\/intro\/hosts\/shell\.js did not build: /,
      );
      return true;
    },
  );
});

test(
  'a module that needs Node does not build for the browser',
  { skip },
  async (t) => {
    const { root, outDir } = fakeProject(t);
    write(
      root,
      'src/intro/hosts/shell.js',
      "import fs from 'node:fs';\nwindow.x = fs;\n",
    );
    await assert.rejects(
      buildIntroBundle({ projectRoot: root, outDir }),
      /did not build/,
    );
  },
);

// The security review planted plate.png as a link: the build said
// "intro 4 files" and the first picture was missing from the app.
test(
  'a picture that is a link to a file is copied as the file',
  { skip },
  async (t) => {
    const { root, outDir } = fakeProject(t, {
      omit: ['public/intro/plate.png', 'public/intro/grain.png'],
    });
    write(root, 'art/plate-real.png', 'real plate');
    write(root, 'art/grain-real.png', 'real grain');
    fs.symlinkSync(
      path.join(root, 'art/plate-real.png'),
      path.join(root, 'public/intro/plate.png'),
    );
    fs.symlinkSync(
      '../../art/grain-real.png',
      path.join(root, 'public/intro/grain.png'),
    );
    // A link to nothing is not a picture.
    fs.symlinkSync(
      path.join(root, 'art/none.webp'),
      path.join(root, 'public/intro/broken.webp'),
    );
    const result = await buildIntroBundle({ projectRoot: root, outDir });
    assert.ok(result.files.includes('plate.png'));
    assert.ok(result.files.includes('grain.png'));
    assert.equal(result.files.includes('broken.webp'), false);
    for (const [name, content] of [
      ['plate.png', 'real plate'],
      ['grain.png', 'real grain'],
    ]) {
      const file = path.join(outDir, name);
      assert.equal(fs.lstatSync(file).isSymbolicLink(), false, name);
      assert.equal(fs.readFileSync(file, 'utf8'), content, name);
    }
  },
);

// The overlay page's own policy (desktop/src/ui/intro.html): nothing but the
// app's own files, no inline script or style, no remote origin, no data:.
test('the overlay page allows only its own files', () => {
  const html = fs.readFileSync(path.join(DESK, 'src/ui/intro.html'), 'utf8');
  const match = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(
    html,
  );
  assert.ok(match, 'no policy');
  const policy = Object.fromEntries(
    match[1]
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0])
      .map(([name, ...values]) => [name, values]),
  );
  assert.deepEqual(policy, {
    'default-src': ["'none'"],
    'script-src': ["'self'"],
    'style-src': ["'self'"],
    'img-src': ["'self'"],
    'media-src': ["'self'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  });
  assert.doesNotMatch(match[1], /unsafe|https?:|data:|\*/);
  // No inline script and no inline style in the page itself.
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const script of body.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/g,
  )) {
    assert.match(
      script[1],
      /\bsrc="\.\.\/\.\.\/generated\/intro\/overlay\.js"/,
    );
    assert.equal(script[2].trim(), '', 'inline script');
  }
  assert.doesNotMatch(body, /\sstyle="/);
  assert.doesNotMatch(body, /<style\b/);
});

// SPEC 13.3 point 20 (the Mac judge: a build that lost the light textures
// still passed and showed a loading page without light): every picture the
// look table names is required, by name, from the look table itself.
test('the pictures the look table names are found from the table', async () => {
  const { lookPictures } = await import('../scripts/intro-bundle.mjs');
  assert.deepEqual(
    lookPictures({
      video: { src: 'media/intro.mp4', poster: 'poster.webp' },
      audio: { src: 'media/loading.mp3' },
      wordmark: { src: '../brand/wordmark.svg' },
      layers: [
        { id: 'plate', src: 'plate.png' },
        { id: 'heat', src: 'heat.webp' },
        { id: 'heat-again', src: 'heat.webp' },
        { id: 'veil' },
        { id: 'odd', src: 42 },
        { id: 'far', src: 'deep/streak-l.webp' },
      ],
    }),
    ['heat.webp', 'plate.png', 'poster.webp', 'streak-l.webp', 'wordmark.svg'],
  );
  for (const junk of [null, undefined, 42, 'x', [], { layers: 'no' }])
    assert.deepEqual(lookPictures(junk), [], String(junk));
  // The project's own table: the nine light textures, the plate, the
  // poster and the lettering.
  const look = JSON.parse(
    fs.readFileSync(path.join(DESK, '..', 'src/intro/data/look.json'), 'utf8'),
  );
  const names = lookPictures(look);
  for (const name of [
    'plate.png',
    'poster.webp',
    'wordmark.svg',
    'ember.webp',
    'gas-a.webp',
    'gas-b.webp',
    'heat.webp',
    'flare.webp',
    'bloom.webp',
    'grain.png',
    'streak-core.webp',
    'streak-l.webp',
    'streak-r.webp',
  ])
    assert.ok(names.includes(name), name);
});

test(
  'a picture the look table names but public/intro lacks stops the build',
  { skip },
  async (t) => {
    const { root, outDir } = fakeProject(t);
    write(
      root,
      'src/intro/data/look.json',
      JSON.stringify({
        takeoverAt: 23.8,
        video: { poster: 'poster.webp' },
        layers: [
          { id: 'ember', src: 'ember.webp' },
          { id: 'heat', src: 'heat.webp' },
          { id: 'streak-r', src: 'streak-r.webp' },
        ],
      }),
    );
    await assert.rejects(
      buildIntroBundle({ projectRoot: root, outDir }),
      (error) => {
        assert.match(
          error.message,
          /^intro bundle: the look table names heat\.webp, streak-r\.webp, missing from /,
        );
        assert.ok(error.message.includes(path.join(root, 'public/intro')));
        return true;
      },
    );
    // With them there it builds, and they are in the bundle.
    write(root, 'public/intro/heat.webp', 'webp');
    write(root, 'public/intro/streak-r.webp', 'webp');
    const result = await buildIntroBundle({ projectRoot: root, outDir });
    for (const name of ['ember.webp', 'heat.webp', 'streak-r.webp'])
      assert.ok(result.files.includes(name), name);
  },
);
