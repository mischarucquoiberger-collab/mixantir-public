// The web host came too late (hosts/page.js in happy-dom, one load per test
// file): flags.js's failsafe removed the root while the run's module was
// still on its way. The app still gets what every other way out of the
// opening gives it (SPEC 13.1 point 11a, 15.1 point 4): the first-run card
// fades in and its main button has the keyboard.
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

test("flags.js's failsafe removed the root: the card fades in with the keyboard, once", async () => {
  // As flags.js leaves a short loading page: the root, styled.
  html.setAttribute('data-mx-intro', 'loading');
  const style = document.createElement('style');
  style.textContent = '#mx-intro { --mx-css: 1; }';
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'mx-intro';
  html.appendChild(root);
  // The app: its card, already up under the cover (its own focus call lost).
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
  const faded = [];
  card.animate = (keyframes, options) => {
    faded.push([keyframes, options.duration, root.isConnected]);
    return { finished: Promise.resolve() };
  };

  await import('./hosts/page.js');
  assert.equal(document.body.inert, true, 'the app is inert under the root');
  primary.focus();
  assert.notEqual(document.activeElement, primary, 'no focus under the root');

  // The failsafe, as flags.js does it, before the run has started.
  assert.equal(html.hasAttribute('data-mx-alive'), false, 'not alive yet');
  root.remove();
  document.body.inert = false;
  html.setAttribute('data-mx-intro', 'off');

  assert.ok(
    await until(() => document.activeElement === primary, 3000),
    "the card's main button has the keyboard",
  );
  // The run's module arrives late and does nothing more.
  await wait(500);
  assert.equal(html.hasAttribute('data-mx-alive'), false);
  assert.deepEqual(
    faded.map(([keyframes, ms, connected]) => [keyframes, ms, connected]),
    [[[{ opacity: 0 }, { opacity: 1 }], 400, false]],
    'the card fades in once, after the root has gone',
  );
  assert.equal(document.activeElement, primary);
});
