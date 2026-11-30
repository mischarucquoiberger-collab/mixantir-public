// After the opening's root goes (SPEC 11.9 point 51, 13.1 points 1 and
// 11a): the first-run card fades in, and the keyboard focus comes back to
// its main button when the opening's cover had taken it (the app's own
// focus call is lost while the app's part of the page is inert).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WELCOME_IN_MS,
  focusApp,
  revealApp,
  welcomeIn,
} from './hosts/appReveal.js';

/** The app's first-run card as the app shows it (WelcomeView.vue). */
function card({ visible = true, hidden = false, ariaHidden = false } = {}) {
  document.body.replaceChildren();
  document.body.inert = false;
  const host = document.createElement('div');
  host.setAttribute('data-gev-view', 'welcome');
  const aside = document.createElement('aside');
  aside.id = 'first-run-launcher';
  if (visible) aside.classList.add('visible');
  if (hidden) aside.hidden = true;
  if (ariaHidden) aside.setAttribute('aria-hidden', 'true');
  const title = document.createElement('h2');
  title.textContent = 'Welcome to Mixantir';
  const primary = document.createElement('button');
  primary.setAttribute('data-first-run-primary', '');
  primary.textContent = 'NEXT';
  aside.append(title, primary);
  host.appendChild(aside);
  const search = document.createElement('input');
  search.id = 'search';
  document.body.append(host, search);
  return { host, aside, primary, search };
}

test('the card shown and nothing focused: its main button gets the focus', () => {
  const { primary } = card();
  document.activeElement?.blur?.();
  assert.equal(document.activeElement, document.body);
  assert.equal(focusApp(document), true);
  assert.equal(document.activeElement, primary);
});

test('another surface holds the focus: it keeps it', () => {
  const { search } = card();
  search.focus();
  assert.equal(document.activeElement, search);
  assert.equal(focusApp(document), false);
  assert.equal(document.activeElement, search);
});

test('no card, a card not yet shown, hidden, or closing: nothing is focused', () => {
  document.body.replaceChildren();
  assert.equal(focusApp(document), false);
  for (const options of [
    { visible: false },
    { hidden: true },
    { ariaHidden: true },
  ]) {
    card(options);
    document.activeElement?.blur?.();
    assert.equal(focusApp(document), false, JSON.stringify(options));
    assert.equal(document.activeElement, document.body);
  }
});

test('the card fades in over 0.4 s: one animation per child of the welcome view, opacity 0 to 1', () => {
  const { aside } = card();
  const made = [];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    made.push([this, keyframes, options]);
    return { finished: Promise.resolve() };
  };
  try {
    welcomeIn(document);
  } finally {
    Element.prototype.animate = real;
  }
  assert.equal(WELCOME_IN_MS, 400);
  assert.equal(made.length, 1);
  assert.equal(made[0][0], aside);
  assert.deepEqual(made[0][1], [{ opacity: 0 }, { opacity: 1 }]);
  assert.equal(made[0][2].duration, 400);
});

test('revealApp does both and never throws, also without a card or animations', () => {
  const { primary } = card();
  document.activeElement?.blur?.();
  const real = Element.prototype.animate;
  Element.prototype.animate = undefined;
  try {
    revealApp(document);
  } finally {
    Element.prototype.animate = real;
  }
  assert.equal(document.activeElement, primary);
  document.body.replaceChildren();
  revealApp(document);
  revealApp(null);
});
