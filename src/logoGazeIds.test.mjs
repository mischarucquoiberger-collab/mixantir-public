// src/logoGazeIds.test.mjs — every inlined copy of the logo has ids of its
// own. The mark takes its gradients and blurs through url(#…), which resolves
// to the first element with that id in the page; with shared ids, hiding or
// removing the first copy (the old loading screen's) turned the title bar's
// logo nearly black.
import './testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initLogoGaze } from './logoGaze.js';

const LOGO = readFileSync(
  new URL('../public/logo.svg', import.meta.url),
  'utf8',
);
const REFERENCE = /url\(#([^)]+)\)|^#(.+)$/;

/** Every id a copy points at (url(#…) in any attribute, href="#…"). */
function references(svg) {
  const found = [];
  for (const element of [svg, ...svg.querySelectorAll('*')])
    for (const { name, value } of element.attributes) {
      if (name === 'id') continue;
      for (const match of value.matchAll(/url\(#([^)]+)\)/g))
        found.push(match[1]);
      if (/(^|:)href$/.test(name) && value.startsWith('#'))
        found.push(value.slice(1));
    }
  return found;
}

async function twoCopies() {
  document.body.innerHTML = `
    <div id="loading-screen"><span class="loader-logo" data-logo-gaze data-logo-src="/logo.svg"><img src="/logo.svg" alt=""></span></div>
    <h1><button class="title-logo" data-logo-gaze data-logo-src="/logo.svg"><img src="/logo.svg" alt=""></button></h1>`;
  const fetched = [];
  window.fetch = async (url) => {
    fetched.push(String(url));
    return { ok: true, text: async () => LOGO };
  };
  const dispose = initLogoGaze(document);
  for (let i = 0; i < 20 && document.querySelectorAll('svg').length < 2; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const [first, second] = [
    ...document.querySelectorAll('[data-logo-gaze] svg'),
  ];
  return { first, second, dispose, fetched };
}

test('the logo file itself points at its own ids (the test reads something real)', () => {
  assert.ok(REFERENCE.test('url(#x)'));
  const ids = [...LOGO.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const refs = [...LOGO.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(refs.length >= 5, 'the mark uses gradients and filters by id');
  for (const ref of refs)
    assert.ok(ids.includes(ref), `logo.svg defines #${ref}`);
});

test('two inlined copies have no id in common, and each points only into itself', async () => {
  const { first, second, dispose, fetched } = await twoCopies();
  try {
    assert.ok(first && second, 'both copies are inlined');
    assert.equal(fetched.length, 1, 'the file is fetched once for every copy');
    const idsOf = (svg) => [...svg.querySelectorAll('[id]')].map((e) => e.id);
    const a = idsOf(first);
    const b = idsOf(second);
    assert.ok(a.length >= 10 && a.length === b.length);
    assert.deepEqual(
      a.filter((id) => b.includes(id)),
      [],
      'no id is shared between the copies',
    );
    assert.equal(
      document.querySelectorAll('[id]').length,
      new Set([...document.querySelectorAll('[id]')].map((e) => e.id)).size,
      'every id in the page is unique',
    );
    for (const svg of [first, second]) {
      const refs = references(svg);
      assert.ok(refs.length >= 5, 'each copy keeps its references');
      for (const ref of refs) {
        const target = document.getElementById(ref);
        assert.ok(target, `#${ref} exists`);
        assert.ok(svg.contains(target), `#${ref} lies inside its own copy`);
      }
    }
  } finally {
    dispose();
  }
});

test('a copy keeps its gradients when the other copy is hidden or removed', async () => {
  const { first, second, dispose } = await twoCopies();
  try {
    // The old loading screen goes out of the layout, then out of the page.
    document.getElementById('loading-screen').style.display = 'none';
    for (const ref of references(second))
      assert.ok(second.contains(document.getElementById(ref)), `#${ref}`);
    document.getElementById('loading-screen').remove();
    assert.ok(!document.contains(first));
    for (const ref of references(second))
      assert.ok(second.contains(document.getElementById(ref)), `#${ref}`);
  } finally {
    dispose();
  }
});

test('the two moving groups are found inside each copy and move it', async () => {
  const { first, second, dispose } = await twoCopies();
  try {
    for (const svg of [first, second]) {
      const moving = svg.querySelectorAll('[id^="globe"]');
      assert.equal(moving.length, 2, 'the core and the streak of this copy');
      for (const part of moving)
        assert.equal(part.getAttribute('transform'), 'translate(0.00 0.00)');
    }
  } finally {
    dispose();
  }
});
