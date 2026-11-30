// The web host's static parts: index.html's order (SPEC 5.1), the dev
// preload list of hosts/page.js, and how attribute values are read back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { attributeValues } from './hosts/pageRun.js';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const page = readFileSync(new URL('./hosts/page.js', import.meta.url), 'utf8');

test("index.html: flags.js before every stylesheet, intro.css after the app's, page.js before main.js", () => {
  const flags = html.indexOf('<script src="/intro/flags.js"></script>');
  const firstSheet = html.search(
    /<link[^>]+rel="stylesheet"|<link href="https:\/\/fonts/,
  );
  const introCss = html.indexOf(
    '<link rel="stylesheet" href="/src/intro/intro.css" />',
  );
  const lastAppSheet = html.lastIndexOf('fonts.googleapis.com/css2');
  const host = html.indexOf(
    '<script type="module" src="/src/intro/hosts/page.js"></script>',
  );
  const main = html.indexOf(
    '<script type="module" src="/src/main.js"></script>',
  );
  assert.ok(
    flags > 0 && flags < firstSheet,
    'flags.js runs before the first stylesheet',
  );
  assert.ok(introCss > lastAppSheet, 'intro.css after the app stylesheets');
  assert.ok(host > html.indexOf('id="loading-screen"') && host < main);
  assert.match(html, /<title>Mixantir<\/title>/);
  assert.match(
    html,
    /<meta name="apple-mobile-web-app-title" content="Mixantir" \/>/,
  );
  assert.match(html, /<h2 translate="no">MIXANTIR<\/h2>/);
});

test("index.html: no intro element and no media in the static markup (the intro off is today's page)", () => {
  assert.doesNotMatch(
    html,
    /mx-intro|<video|<audio|rel="preload"|rel="modulepreload"/,
  );
  assert.doesNotMatch(html, /\.mp4|\.mp3|poster\.webp|plate\.png/);
  assert.doesNotMatch(
    html,
    /<script>(?!<\/script>)/,
    'no inline script (the policy forbids it)',
  );
});

test('hosts/page.js imports nothing statically and preloads only modules that exist', () => {
  assert.doesNotMatch(
    page,
    /^import\s/m,
    'no static import: with the intro off it is one request',
  );
  const list = page.match(/const RUN_MODULES = \[([\s\S]*?)\];/)[1];
  const names = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(names.includes('./pageRun.js'));
  for (const name of names) {
    const file = fileURLToPath(
      new URL(`./hosts/${name.split('?')[0]}`, import.meta.url),
    );
    assert.ok(existsSync(file), name);
  }
  // Every module the run imports is in the list (one round of requests).
  const run = readFileSync(
    new URL('./hosts/pageRun.js', import.meta.url),
    'utf8',
  );
  for (const [, spec] of run.matchAll(/^import [^'"]*'([^']+)'/gm))
    assert.ok(
      names.some((name) => name.split('?')[0] === spec),
      `pageRun imports ${spec}`,
    );
});

test('attribute values come back in order, also when several changed in one task', () => {
  const records = [
    { attributeName: 'data-mx-boot', oldValue: null },
    { attributeName: 'data-mx-shell', oldValue: 'overlay' },
    { attributeName: 'data-mx-boot', oldValue: 'boot' },
    { attributeName: 'data-mx-boot', oldValue: 'scene' },
  ];
  assert.deepEqual(attributeValues(records, 'data-mx-boot', 'viewer'), [
    'boot',
    'scene',
    'viewer',
  ]);
  assert.deepEqual(attributeValues([], 'data-mx-boot', 'x'), []);
});
