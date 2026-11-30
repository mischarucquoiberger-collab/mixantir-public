// The seam between the app and the owner's Jarvis, read only: names and
// numbers the app types again from his side must still be his. Each check
// reads both sides as they are in this copy; the checks on his own folder
// (JARVIS/, beside the snapshot) skip with a diagnostic where it is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TALK_WORDS } from './talk/words.js';
import { FACE_CHANGES } from './talk/face.js';
import { WORDS } from './snapshot/shell/words.js';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const read = (rel) => readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const HIS_FOLDER = path.join(ROOT, 'JARVIS');

/** The keys of TALK_WORDS whose English the app owns on purpose, and why. */
const APP_OWNED = Object.freeze({
  lineHint:
    "the app's line also takes places, layers and > commands, so its hint names them",
  lineHintTouch: 'the same hint for touch: places, layers and > commands first',
});

/** Class names of his conversation that the app's sheets may select. */
const HIS_CLASS = /^(jarvis-talk__|turn)/;
/** His other names the app's sheets select (his conversation sets them). */
const HIS_OTHER = Object.freeze({
  'jarvis-ui': 'class his mountConversation puts on the talk root',
  'data-jarvis-rows': 'attribute his rows element carries',
});

test("every name of his that the app's Jarvis sheets select exists in his snapshot", () => {
  const sheets = ['src/ui/styles/jarvis.css', 'src/ui/styles/jarvis-rows.css']
    .map((rel) => withoutComments(read(rel)))
    .join('\n');
  const classes = new Set(
    [...sheets.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]),
  );
  const attributes = new Set(
    [...sheets.matchAll(/\[(data-[\w-]+)/g)].map((match) => match[1]),
  );
  const his = [
    ...[...classes].filter((name) => HIS_CLASS.test(name)),
    ...Object.keys(HIS_OTHER).filter(
      (name) => classes.has(name) || attributes.has(name),
    ),
  ].sort();
  assert.ok(his.length >= 4, `too few of his names found: ${his}`);
  const shellDir = path.join(ROOT, 'src', 'jarvis', 'snapshot', 'shell');
  const snapshot = [
    read('public/jarvis/css/talk.css'),
    ...readdirSync(shellDir)
      .filter((name) => name.endsWith('.js'))
      .map((name) => readFileSync(path.join(shellDir, name), 'utf8')),
  ].join('\n');
  for (const name of his)
    assert.match(
      snapshot,
      new RegExp(
        `(^|[^\\w-])${name.replace(/[-_]/g, (c) => `\\${c}`)}($|[^\\w-])`,
      ),
      `the app's sheets select ${name}, which is not in his talk.css or talk modules`,
    );
});

test('the English of TALK_WORDS is his WORDS, except the keys the app owns on purpose', () => {
  for (const key of Object.keys(APP_OWNED))
    assert.ok(
      key in WORDS,
      `${key} is no longer one of his words: ${APP_OWNED[key]}`,
    );
  for (const [key, text] of Object.entries(TALK_WORDS)) {
    assert.ok(key in WORDS, `${key} is not one of his words`);
    if (key in APP_OWNED) continue;
    assert.equal(text, WORDS[key], `TALK_WORDS.${key} differs from his`);
  }
});

/** clamp(72px, 24dvh, 104px) or 56px as { min, scale, unit, max }. */
function talkOrbValue(text) {
  const fixed = /^(\d+(?:\.\d+)?)px$/.exec(text);
  if (fixed) return { fixed: Number(fixed[1]) };
  const clamp =
    /^clamp\(\s*(\d+(?:\.\d+)?)px\s*,\s*(\d+(?:\.\d+)?)(d?vh|vmin)\s*,\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(
      text,
    );
  assert.ok(clamp, `not a size the test reads: ${text}`);
  return {
    min: Number(clamp[1]),
    scale: Number(clamp[2]),
    unit: clamp[3] === 'vmin' ? 'vmin' : 'vh',
    max: Number(clamp[4]),
  };
}

test('the three sizes of the talk orb in JarvisDock.vue are his --talk-orb values', (t) => {
  const page = path.join(HIS_FOLDER, 'public', 'css', 'page.css');
  if (!existsSync(page)) {
    t.diagnostic(`skipped: ${page} is not here`);
    t.skip('his JARVIS folder is not beside this checkout');
    return;
  }
  const css = withoutComments(readFileSync(page, 'utf8'));
  // His values: the page's own, then those under each height media query.
  const values = [...css.matchAll(/--talk-orb:\s*([^;]+);/g)].map((m) =>
    m[1].trim(),
  );
  const queries = [
    ...css.matchAll(
      /@media\s*\(max-height:\s*(\d+)px\)\s*\{[^@]*?--talk-orb:\s*([^;]+);/g,
    ),
  ].map((m) => ({ below: Number(m[1]), value: talkOrbValue(m[2].trim()) }));
  assert.equal(
    values.length,
    3,
    `his page.css has ${values.length} --talk-orb values`,
  );
  const base = talkOrbValue(values[0]);
  const byHeight = Object.fromEntries(queries.map((q) => [q.below, q.value]));
  assert.deepEqual(Object.keys(byHeight).sort(), ['300', '480']);

  // His queries are max-height, which hold at exactly 300 and 480 px, so the
  // app's comparisons are "at most" (<=), not "below".
  const vue = read('src/ui/views/panels/JarvisDock.vue');
  const size =
    /const size =\s*height <= (\d+) \? (\d+(?:\.\d+)?) : height <= (\d+) \? Math\.min\((\d+(?:\.\d+)?), Math\.max\((\d+(?:\.\d+)?), (\d+(?:\.\d+)?) \* height\)\) : Math\.min\((\d+(?:\.\d+)?), Math\.max\((\d+(?:\.\d+)?), (\d+(?:\.\d+)?) \* vmin\)\);/.exec(
      vue,
    );
  assert.ok(
    size,
    'JarvisDock.vue no longer types the talk orb as this test reads it',
  );
  const [
    ,
    low,
    lowSize,
    mid,
    midMax,
    midMin,
    midScale,
    bigMax,
    bigMin,
    bigScale,
  ] = size.map(Number);
  assert.equal(low, 300);
  assert.equal(mid, 480);
  assert.deepEqual({ fixed: lowSize }, byHeight[300]);
  assert.deepEqual(
    { min: midMin, scale: Math.round(midScale * 100), unit: 'vh', max: midMax },
    byHeight[480],
  );
  assert.deepEqual(
    { min: bigMin, scale: bigScale, unit: 'vmin', max: bigMax },
    base,
  );
});

test("every change name of his store is one the app's face knows", (t) => {
  const store = path.join(HIS_FOLDER, 'public', 'shell', 'store.js');
  if (!existsSync(store)) {
    t.diagnostic(`skipped: ${store} is not here`);
    t.skip('his JARVIS folder is not beside this checkout');
    return;
  }
  const text = readFileSync(store, 'utf8');
  const changes = [
    ...new Set(
      [...text.matchAll(/\btell\(\s*["'`]([\w-]+)["'`]\s*\)/g)].map(
        (m) => m[1],
      ),
    ),
  ];
  assert.ok(changes.length >= 6, `his store tells only: ${changes}`);
  for (const change of changes)
    assert.ok(
      Object.hasOwn(FACE_CHANGES, change),
      `his store tells "${change}", which the app's face (src/jarvis/talk/face.js FACE_CHANGES) does not know`,
    );
});
