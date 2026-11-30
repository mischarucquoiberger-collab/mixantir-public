// The web page's run of the opening in happy-dom: when its root goes, the
// first-run card (made under the cover, its own focus call lost while the
// app's part of the page was inert) fades in and gets the keyboard focus
// (SPEC 13.1 points 1 and 11a).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runPage } from './hosts/pageRun.js';
import { setStoriesEnabledForTests } from '../stories/enabled.js';

const html = document.documentElement;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The page as the app leaves it under the short loading page. */
function page() {
  for (const name of [...html.attributes].map((a) => a.name))
    if (name.startsWith('data-mx-')) html.removeAttribute(name);
  html.querySelector('#mx-intro')?.remove();
  document.body.replaceChildren();
  html.setAttribute('data-mx-intro', 'loading');
  const root = document.createElement('div');
  root.id = 'mx-intro';
  html.appendChild(root);
  const host = document.createElement('div');
  host.setAttribute('data-gev-view', 'welcome');
  const card = document.createElement('aside');
  card.id = 'first-run-launcher';
  card.className = 'visible';
  const primary = document.createElement('button');
  primary.setAttribute('data-first-run-primary', '');
  card.appendChild(primary);
  host.appendChild(card);
  document.body.appendChild(host);
  // The key guard of hosts/page.js: the app's part is inert under the cover.
  document.body.inert = true;
  let released = 0;
  const keys = {
    onKey() {},
    release() {
      released += 1;
      document.body.inert = false;
    },
  };
  return { root, card, primary, keys, released: () => released };
}

test('the short loading page: when the root goes, the card fades in and its main button has the focus', async () => {
  const { root, card, primary, keys, released } = page();
  // The card's own focus call under the cover: lost (inert).
  document.activeElement?.blur?.();
  const made = [];
  card.animate = (keyframes, options) => {
    made.push([keyframes, options]);
    return { finished: Promise.resolve() };
  };
  const run = runPage({ window, mode: 'loading', keys });
  for (const stage of ['boot', 'ready', 'uncovered', 'settled']) {
    html.setAttribute('data-mx-boot', stage);
    await wait(5);
  }
  for (let i = 0; i < 60 && root.isConnected; i += 1) await wait(50);
  run.director.dispose();
  assert.equal(root.isConnected, false, 'the root went');
  assert.ok(released() >= 1, 'the keys were let go first');
  assert.equal(document.body.inert, false);
  assert.equal(document.activeElement, primary, 'Enter answers again');
  assert.deepEqual(
    made.map(([keyframes, options]) => [keyframes, options.duration]),
    [[[{ opacity: 0 }, { opacity: 1 }], 400]],
    'the card fades in once',
  );
});

test('the short loading page: a surface that holds the focus keeps it', async () => {
  const { root, keys } = page();
  const search = document.createElement('input');
  document.body.appendChild(search);
  document.body.inert = false;
  search.focus();
  document.body.inert = true;
  const run = runPage({ window, mode: 'loading', keys });
  for (const stage of ['boot', 'ready', 'uncovered', 'settled']) {
    html.setAttribute('data-mx-boot', stage);
    await wait(5);
  }
  for (let i = 0; i < 60 && root.isConnected; i += 1) await wait(50);
  run.director.dispose();
  assert.equal(root.isConnected, false);
  assert.notEqual(
    document.activeElement?.hasAttribute?.('data-first-run-primary'),
    true,
    'the card does not take it',
  );
});

test('a story link (?story=): the short page ends when the app uncovers, as the story begins (SPEC 13.1 point 11e)', async () => {
  // With Stories on (src/stories/enabled.js; off since 2026-11-30).
  setStoriesEnabledForTests(true);
  const { root, keys } = page();
  history.replaceState(null, '', '/?story=orbital-watch');
  try {
    const run = runPage({ window, mode: 'loading', keys });
    for (const stage of ['boot', 'ready', 'uncovered']) {
      html.setAttribute('data-mx-boot', stage);
      await wait(5);
    }
    for (let i = 0; i < 60 && root.isConnected; i += 1) await wait(50);
    const gone = !root.isConnected;
    run.director.dispose();
    assert.equal(gone, true, 'no wait for settled: the story plays from here');
  } finally {
    history.replaceState(null, '', '/');
    setStoriesEnabledForTests(null);
  }
  // Without a story the short page waits for settled.
  const plain = page();
  const run = runPage({ window, mode: 'loading', keys: plain.keys });
  for (const stage of ['boot', 'ready', 'uncovered']) {
    html.setAttribute('data-mx-boot', stage);
    await wait(5);
  }
  await wait(1500);
  const waiting = plain.root.isConnected;
  run.director.dispose();
  assert.equal(waiting, true, 'it waits for the app to settle');
});

test('Stories off (2026-11-30): a story address does not shorten the opening; the short page waits for settled', async () => {
  setStoriesEnabledForTests(false);
  const { root, keys } = page();
  history.replaceState(null, '', '/?story=orbital-watch');
  try {
    const run = runPage({ window, mode: 'loading', keys });
    for (const stage of ['boot', 'ready', 'uncovered']) {
      html.setAttribute('data-mx-boot', stage);
      await wait(5);
    }
    await wait(1500);
    const waiting = root.isConnected;
    run.director.dispose();
    assert.equal(waiting, true, 'no story starts, so it waits for settled');
  } finally {
    history.replaceState(null, '', '/');
    setStoriesEnabledForTests(null);
  }
});
