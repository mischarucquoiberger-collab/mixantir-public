import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOT_STAGES, reportBoot, reportFailure } from './bootReport.js';
import { STAGE_PATTERN, STAGES } from './progress.js';

const html = document.documentElement;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function page(mode = 'full') {
  html.setAttribute('data-mx-intro', mode);
  html.removeAttribute('data-mx-boot');
  document.body.innerHTML = `<div id="loading-screen"><p class="loader-status" data-i18n>Initializing photorealistic world...</p></div>`;
  const listeners = new Set();
  let settle = null;
  const application = {
    subscribe(listener) {
      listeners.add(listener);
      listener({ status: 'created', phase: null });
      return () => listeners.delete(listener);
    },
    getComponents: () => ({
      scene: {
        renderer: {
          whenSettled: ({ timeoutMs }) => {
            application.timeoutMs = timeoutMs;
            return new Promise((resolve) => (settle = resolve));
          },
        },
      },
    }),
    publish(status, phase = null) {
      for (const listener of [...listeners]) listener({ status, phase });
    },
    listeners,
    settle: () => settle?.({ state: 'settled', blockers: [] }),
  };
  const seen = [];
  // Reads the attribute in the callback, as a simple observer would (the
  // Mac app's preload): every stage must still be seen.
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.attributeName === 'data-mx-boot'))
      seen.push(html.getAttribute('data-mx-boot'));
  });
  observer.observe(html, { attributes: true, attributeOldValue: true });
  return {
    application,
    status: document.querySelector('.loader-status'),
    loading: document.getElementById('loading-screen'),
    current: () => html.getAttribute('data-mx-boot'),
    seen,
    stopObserving: () => observer.disconnect(),
  };
}

test('every stage this reports is a stage of the progress plan and matches the contract', () => {
  for (const stage of [...BOOT_STAGES, 'failed'])
    assert.match(stage, STAGE_PATTERN);
  for (const stage of BOOT_STAGES) assert.ok(STAGES.includes(stage), stage);
});

test('with the opening off it does nothing at all', () => {
  for (const mode of ['off', null]) {
    const p = page('off');
    if (mode === null) html.removeAttribute('data-mx-intro');
    reportBoot(p.application, document);
    assert.equal(p.current(), null);
    assert.equal(p.application.listeners.size, 0);
  }
});

test('the stages of a start, in order; the status text is counted only in the scene phase', async () => {
  const p = page('full');
  reportBoot(p.application, document, { fontsMs: 10 });
  assert.equal(p.current(), 'boot');
  p.status.textContent = 'Ein anderer Text'; // a translation before the scene
  await tick();
  assert.equal(p.current(), 'boot', 'not counted before the scene');
  p.application.publish('starting', 'scene');
  await tick();
  for (const text of [
    'Configuring viewer...',
    'Loading the keyless globe...',
    'Initializing systems...',
  ]) {
    p.status.textContent = text;
    await tick();
  }
  assert.equal(p.current(), 'systems');
  p.application.publish('starting', 'controls');
  await tick();
  p.status.textContent = 'Loading';
  await tick();
  assert.equal(p.current(), 'controls', 'not counted after the scene');
  p.application.publish('starting', 'data');
  p.application.publish('starting', 'tools');
  p.application.publish('ready');
  await tick();
  assert.equal(p.current(), 'ready');
  p.loading.classList.add('hidden');
  await tick();
  assert.equal(p.current(), 'uncovered');
  // At most 2.5 s for the renderer after uncovered (SPEC 13.1 point 3: a
  // narrow window's renderer may never settle; the page must not wait 6 s).
  assert.equal(p.application.timeoutMs, 2500);
  p.application.settle();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(p.current(), 'settled');
  assert.deepEqual(p.seen, [
    'boot',
    'scene',
    'viewer',
    'tiles',
    'systems',
    'controls',
    'data',
    'tools',
    'ready',
    'uncovered',
    'settled',
  ]);
  assert.equal(p.application.listeners.size, 0, 'it lets go when settled');
  p.stopObserving();
});

test('settled waits for both ready and uncovered, whichever comes last', async () => {
  const p = page('loading');
  reportBoot(p.application, document, { fontsMs: 10 });
  p.loading.classList.add('hidden');
  await tick();
  assert.equal(p.current(), 'uncovered');
  p.application.publish('ready');
  await tick();
  assert.equal(
    p.current(),
    'uncovered',
    'ready after uncovered changes nothing visible',
  );
  p.application.settle();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(p.current(), 'settled');
  p.stopObserving();
});

test('a missing renderer or one that never settles still ends in settled', async () => {
  const p = page('full');
  p.application.getComponents = () => ({});
  reportBoot(p.application, document, { fontsMs: 10 });
  p.application.publish('ready');
  p.loading.classList.add('hidden');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(p.current(), 'settled');
  const q = page('full');
  reportBoot(q.application, document, { settleMs: 10, fontsMs: 10 });
  q.application.publish('ready');
  q.loading.classList.add('hidden');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(
    q.current(),
    'settled',
    'never-settling renderer: the limit decides',
  );
  p.stopObserving();
  q.stopObserving();
});

test('failed comes from the application or from the render-failure notice, and ends the report', async () => {
  const p = page('full');
  reportBoot(p.application, document);
  p.application.publish('starting', 'scene');
  p.application.publish('failed');
  await tick();
  assert.equal(p.current(), 'failed');
  p.application.publish('ready');
  await tick();
  assert.equal(p.current(), 'failed');
  const q = page('shell');
  reportBoot(q.application, document);
  q.application.publish('starting', 'scene');
  const notice = document.createElement('div');
  notice.id = 'render-failure';
  document.body
    .appendChild(document.createElement('section'))
    .appendChild(notice);
  await tick();
  assert.equal(q.current(), 'failed');
  p.stopObserving();
  q.stopObserving();
});

test('stages never go back', async () => {
  const p = page('full');
  reportBoot(p.application, document);
  p.application.publish('starting', 'tools');
  p.application.publish('starting', 'scene');
  await tick();
  assert.equal(p.current(), 'tools');
  p.stopObserving();
});

test("nothing of the report waits after settled (the races' limits are cleared)", async () => {
  const p = page('full');
  const view = document.defaultView;
  const pending = new Set();
  const { setTimeout: set, clearTimeout: clear } = view;
  view.setTimeout = (fn, ms) => {
    const id = set.call(
      view,
      () => {
        pending.delete(id);
        fn();
      },
      ms,
    );
    pending.add(id);
    return id;
  };
  view.clearTimeout = (id) => {
    pending.delete(id);
    clear.call(view, id);
  };
  try {
    reportBoot(p.application, document, { settleMs: 6000, fontsMs: 2500 });
    p.application.publish('ready');
    p.loading.classList.add('hidden');
    await tick();
    p.application.settle();
    await new Promise((resolve) => set.call(view, resolve, 20));
    assert.equal(p.current(), 'settled');
    assert.equal(pending.size, 0, 'no 6.5 s or 2.5 s limit left behind');
  } finally {
    view.setTimeout = set;
    view.clearTimeout = clear;
    p.stopObserving();
  }
});

test('a construction that throws is reported as failed at once (only with the opening on)', () => {
  html.setAttribute('data-mx-intro', 'full');
  html.removeAttribute('data-mx-boot');
  reportFailure(document);
  assert.equal(html.getAttribute('data-mx-boot'), 'failed');
  html.setAttribute('data-mx-intro', 'off');
  html.removeAttribute('data-mx-boot');
  reportFailure(document);
  assert.equal(html.getAttribute('data-mx-boot'), null);
});
