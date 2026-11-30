import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootGate } from './gate.js';

const html = document.documentElement;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('without a gate the start runs at once and synchronously', () => {
  html.removeAttribute('data-mx-gate');
  const order = [];
  const ran = bootGate(document, () => order.push('start'));
  order.push('after');
  assert.equal(ran, true);
  assert.deepEqual(order, ['start', 'after']);
});

test('an open gate (or any value but closed) also starts at once', () => {
  for (const value of ['open', '', 'nonsense']) {
    html.setAttribute('data-mx-gate', value);
    let ran = 0;
    bootGate(document, () => (ran += 1));
    assert.equal(ran, 1, value);
  }
  html.removeAttribute('data-mx-gate');
});

test('a closed gate holds the start until it opens, then starts once', async () => {
  html.setAttribute('data-mx-gate', 'closed');
  let ran = 0;
  assert.equal(
    bootGate(document, () => (ran += 1)),
    false,
  );
  await tick();
  assert.equal(ran, 0);
  html.setAttribute('data-mx-gate', 'closed');
  await tick();
  assert.equal(ran, 0, 'closed again is still closed');
  html.setAttribute('data-mx-gate', 'open');
  await tick();
  assert.equal(ran, 1);
  html.setAttribute('data-mx-gate', 'closed');
  html.setAttribute('data-mx-gate', 'open');
  await tick();
  assert.equal(ran, 1, 'never twice');
  html.removeAttribute('data-mx-gate');
});

test('a gate that is removed counts as open', async () => {
  html.setAttribute('data-mx-gate', 'closed');
  let ran = 0;
  bootGate(document, () => (ran += 1));
  html.removeAttribute('data-mx-gate');
  await tick();
  assert.equal(ran, 1);
});

test('the gate opens by itself after its limit', async () => {
  html.setAttribute('data-mx-gate', 'closed');
  let ran = 0;
  bootGate(document, () => (ran += 1), { limitMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ran, 1);
  assert.equal(html.getAttribute('data-mx-gate'), 'open');
  html.removeAttribute('data-mx-gate');
});

test('src/main.js wraps the whole start in the gate and keeps its export', () => {
  const source = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const gate = source.indexOf('bootGate(document, () => {');
  assert.ok(gate > 0);
  const inside = source.slice(gate);
  for (const call of [
    'createStandaloneApplication(',
    'reportBoot(application, document)',
    'application.start()',
  ])
    assert.ok(inside.includes(call), call);
  assert.ok(
    inside.indexOf('createStandaloneApplication(') <
      inside.indexOf('application.start()'),
  );
  assert.match(
    source,
    /console\.error\('Mixantir initialization failed:', error\)/,
  );
  assert.match(source, /\nexport \{ application \};\n$/);
  assert.match(source, /^let application;$/m, 'a live binding for importers');
  // A construction that throws is reported at once; the report itself can
  // never keep the start from running (SPEC 11.9 point 54).
  assert.match(
    inside,
    /catch \(error\) \{\s+\/\/[^\n]*\n\s+reportFailure\(document\);\s+throw error;/,
  );
  assert.match(
    inside,
    /try \{\s+reportBoot\(application, document\);\s+\} catch \{/,
  );
});
