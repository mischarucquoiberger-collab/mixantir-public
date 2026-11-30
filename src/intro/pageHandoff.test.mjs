// The page under the Mac app's launch overlay (hosts/page.js in happy-dom,
// one load per test file): the keys stay held back from the app under the
// white cover until "go" (SPEC 13.1 point 11c); when the cover's root goes,
// the first-run card fades in and gets the focus the cover took (SPEC 13.1
// points 1 and 11a).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const html = document.documentElement;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await wait(20);
  }
  return false;
}

test('under the overlay: keys held back until go, then the card fades in with the focus', async () => {
  // As the preload and flags.js leave the page: the stand-by's root.
  html.setAttribute('data-mx-shell', 'overlay');
  html.setAttribute('data-mx-intro', 'shell');
  const style = document.createElement('style');
  style.textContent = '#mx-intro { --mx-css: 1; }';
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'mx-intro';
  html.appendChild(root);
  // The app: its card (made under the cover) and its keys.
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
  const heard = [];
  document.addEventListener('keydown', (event) => heard.push(event.key));
  const faded = [];
  card.animate = (keyframes, options) => {
    faded.push([keyframes, options.duration, root.isConnected]);
    return { finished: Promise.resolve() };
  };
  // From the focused element (or the body) up through the document: the
  // window's capture listeners hear it first, the app's after them.
  const key = (name) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
      }),
    );

  await import('./hosts/page.js');
  assert.ok(await until(() => html.hasAttribute('data-mx-alive')), 'alive');
  assert.equal(
    document.body.inert,
    true,
    'the app is inert under the stand-by',
  );
  // The card's own focus call under the cover is lost.
  primary.focus();
  assert.notEqual(document.activeElement, primary);

  html.setAttribute('data-mx-handoff', 'cover');
  assert.ok(await until(() => html.getAttribute('data-mx-veil') === 'up'));
  key('a');
  key('Enter');
  await wait(300);
  key('b');
  assert.deepEqual(heard, [], 'no key reaches the app before go');
  assert.equal(document.body.inert, true, 'still inert under the white');

  html.setAttribute('data-mx-handoff', 'go');
  await wait(20);
  assert.equal(document.body.inert, false, 'the app is live from go on');
  assert.ok(root.isConnected, 'the white fades first');
  assert.ok(await until(() => !root.isConnected, 3000), 'the root goes');
  await wait(20);
  assert.deepEqual(
    faded.map(([keyframes, ms, connected]) => [keyframes, ms, connected]),
    [[[{ opacity: 0 }, { opacity: 1 }], 400, false]],
    'the card fades in once, as the root goes',
  );
  assert.equal(document.activeElement, primary, 'the card has the focus');
  key('c');
  assert.deepEqual(heard, ['c'], 'keys reach the app');
});
