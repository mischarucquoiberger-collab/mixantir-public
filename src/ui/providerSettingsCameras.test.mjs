// Provider Settings' CAMERA SOURCES section, over happy-dom: closed by
// default under the existing rows, one GET of /api/cctv/status when it is
// first opened (never before, never again), and camera rows that save and
// remove like every other row. The existing rows render exactly as before.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { setLocale } from '../i18n/index.js';
import { cameraKeyLiveState, initKeySetup } from '../keySetup.js';
import { useProviderSettingsStore } from './stores/providerSettings.js';
import ProviderSettingsView from './views/ProviderSettingsView.vue';

const FIRST_ROWS = Object.freeze([
  {
    id: 'google-maps',
    title: 'Google Maps',
    tier: 'metered',
    set: false,
    managed: null,
    clientExposed: true,
    getUrl: 'https://example.test/google',
    unlocks: 'Photorealistic 3D tiles',
    envVars: ['GOOGLE_MAPS_API_KEY'],
  },
  {
    id: 'openai',
    title: 'OpenAI',
    tier: 'paid',
    set: true,
    managed: 'file',
    getUrl: 'https://example.test/openai',
    unlocks: 'Cloud voice',
    envVars: ['OPENAI_API_KEY'],
  },
]);

const cameraRow = (pack, envVar, over = {}) => ({
  id: `camera-${pack}`,
  title: pack.toUpperCase(),
  unlocks: `Live traffic cameras of ${pack}`,
  getUrl: `https://example.test/${pack}`,
  envVars: [envVar],
  tier: 'free',
  clientExposed: false,
  set: false,
  managed: null,
  pack,
  ...over,
});

const CAMERA_ROWS = Object.freeze([
  cameraRow('tfl', 'TFL_APP_KEY', { set: true, managed: 'file' }),
  cameraRow('ohio', 'OHGO_API_KEY', { set: true, managed: 'file' }),
  cameraRow('georgia', 'GA511_API_KEY'),
  cameraRow('utah', 'UDOT_API_KEY', { set: true, managed: 'external' }),
  cameraRow('oregon', 'ODOT_TRIPCHECK_API_KEY', { set: true, managed: 'file' }),
  cameraRow('idaho', 'IDAHO_511_API_KEY', { set: true, managed: 'file' }),
  cameraRow('nevada', 'NEVADA_511_API_KEY', { set: true, managed: 'file' }),
]);

const STATUS = Object.freeze({
  total: 2,
  setCount: 1,
  store: 'env-file',
  keys: FIRST_ROWS,
  cameraKeys: CAMERA_ROWS,
  cameraSetCount: 6,
  cameraTotal: 7,
});

const packRow = (pack, over = {}) => ({
  pack,
  title: pack,
  state: 'ok',
  enabled: true,
  keyEnv: 'X',
  keyRequired: true,
  keySet: true,
  keyRejected: false,
  count: 0,
  available: 0,
  lastRefreshAt: null,
  lastAttemptAt: null,
  lastError: null,
  source: 'live',
  message: '',
  ...over,
});

const CCTV_STATUS = Object.freeze({
  packs: [
    packRow('tfl', { count: 1000 }),
    packRow('ohio', { keyRejected: true, state: 'error', count: 0 }),
    packRow('georgia', { state: 'key-missing', keySet: false }),
    packRow('oregon', { state: 'loading' }),
    packRow('idaho', { state: 'stale', count: 12 }),
    // nevada: not in the table, so its row shows only set or not set.
  ],
  catalog: {},
  budgets: [],
  frames: {},
});

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(
  t,
  {
    status = STATUS,
    cctv = async () => ({ ok: true, json: async () => CCTV_STATUS }),
    respond = null,
    deadlineMs,
  } = {},
) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(
    defineComponent(() => () => h(ProviderSettingsView)),
  ).use(pinia);
  app.mount(host);
  const store = useProviderSettingsStore(pinia);
  const requests = [];
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  const fetchImpl = async (url, init = {}) => {
    requests.push({
      url,
      init,
      body: init.body ? JSON.parse(init.body) : null,
    });
    if (url === '/api/setup/status')
      return { ok: true, json: async () => status };
    if (url === '/api/cctv/status') return cctv(url, init);
    return respond(url, init);
  };
  const controller = new AbortController();
  await initKeySetup({
    documentRef: document,
    fetchImpl,
    signal: controller.signal,
    store,
    ...(deadlineMs === undefined ? {} : { cameraStatusDeadlineMs: deadlineMs }),
  });
  await nextTick();
  t.after(() => {
    controller.abort();
    app.unmount();
    assert.deepEqual(errors, [], 'nothing reached console.error');
  });
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const cctvRequests = () =>
    requests.filter(({ url }) => url === '/api/cctv/status');
  const toggle = async () => {
    $('[data-key-setup-cameras-toggle]').click();
    await nextTick();
    await wait();
    await nextTick();
  };
  return { $, $$, store, requests, cctvRequests, toggle };
}

/** The existing rows' markup, as the view renders it. */
const firstRowsMarkup = () =>
  [
    ...document.querySelectorAll(
      '[data-key-setup-rows] > section.key-setup-row',
    ),
  ]
    .map((node) => node.outerHTML)
    .join('\n');

test('the existing rows render exactly as they do without camera keys', async (t) => {
  const {
    cameraKeys: _k,
    cameraSetCount: _s,
    cameraTotal: _n,
    ...bare
  } = STATUS;
  await fixture(t, { status: bare });
  const before = firstRowsMarkup();
  assert.equal(
    document.querySelector('[data-key-setup-cameras]'),
    null,
    'no section without camera rows',
  );
  await fixture(t);
  assert.equal(firstRowsMarkup(), before);
  assert.equal(
    document.querySelectorAll('[data-key-setup-rows] > section.key-setup-row')
      .length,
    2,
  );
  // The chip still counts the first registry only.
  assert.equal(
    document.querySelector('[data-key-setup-chip-label]').textContent.trim(),
    'POWER UP · 1 KEY WAITING',
  );
});

test('the section sits under the existing rows, closed, with its summary', async (t) => {
  const { $, $$, cctvRequests } = await fixture(t);
  const section = $('[data-key-setup-cameras]');
  assert.ok(section);
  const rows = $('[data-key-setup-rows]');
  assert.equal(rows.lastElementChild, section, 'after the last existing row');
  const button = $('[data-key-setup-cameras-toggle]');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(button.getAttribute('aria-controls'), 'key-setup-camera-rows');
  assert.equal(
    $('.key-setup-cameras-title').textContent.trim(),
    'CAMERA SOURCES',
  );
  assert.equal(
    $('[data-key-setup-cameras-summary]').textContent.trim(),
    'KEYS SET · 6/7',
  );
  assert.equal(
    $('#key-setup-camera-rows').hidden,
    true,
    'the container waits, hidden',
  );
  assert.equal($$('[data-camera-key-id]').length, 0);
  // The first field the dialog focuses is still the first existing row's.
  assert.equal($('input').dataset.envVar, 'GOOGLE_MAPS_API_KEY');
  assert.equal(cctvRequests().length, 0, 'no camera status before opening');
});

test('opening shows one row per camera key and asks the camera server once', async (t) => {
  const { $, $$, cctvRequests, toggle } = await fixture(t);
  await toggle();
  assert.equal(
    $('[data-key-setup-cameras-toggle]').getAttribute('aria-expanded'),
    'true',
  );
  const container = $('#key-setup-camera-rows');
  assert.equal(container.hidden, false);
  assert.equal(container.dataset.keySetupCameraRows, '');
  const rows = $$('#key-setup-camera-rows > section');
  assert.equal(rows.length, 7);
  assert.equal(cctvRequests().length, 1);
  const [{ init }] = cctvRequests();
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);

  const row = (pack) => $(`[data-camera-key-id="camera-${pack}"]`);
  const state = (pack) => row(pack).querySelector('.key-setup-camera-state');
  assert.equal(row('tfl').dataset.pack, 'tfl');
  assert.equal(row('tfl').dataset.set, 'true');
  assert.equal(row('tfl').dataset.managed, 'file');
  assert.equal(row('tfl').querySelector('strong').textContent, 'TFL');
  assert.equal(row('tfl').querySelector('.key-setup-tier').textContent, '🟡');
  assert.equal(
    row('tfl').querySelector('.key-setup-tier').title,
    'Free key — register, paste, done',
  );
  assert.equal(
    row('tfl').querySelector('.key-setup-get').textContent,
    'MANAGE ↗',
  );
  assert.equal(
    row('tfl').querySelector('.key-setup-get').getAttribute('href'),
    'https://example.test/tfl',
  );
  assert.equal(
    row('tfl').querySelector('.key-setup-get').getAttribute('rel'),
    'noopener noreferrer',
  );
  assert.equal(
    row('tfl').querySelector('.key-setup-unlocks').textContent,
    'Live traffic cameras of tfl',
  );
  assert.equal(row('tfl').querySelector('.key-setup-exposed'), null);
  assert.equal(row('tfl').querySelector('.key-setup-cloud-auth'), null);

  assert.equal(state('tfl').textContent, 'ON · 1,000 CAMERAS');
  assert.equal(state('tfl').dataset.cameraState, 'on');
  assert.equal(state('ohio').textContent, 'KEY REJECTED');
  assert.equal(state('ohio').dataset.cameraState, 'rejected');
  assert.equal(state('georgia').textContent, 'KEY NOT SET');
  assert.equal(state('oregon').textContent, 'LOADING');
  assert.equal(state('idaho').textContent, 'SHOWING SAVED LIST');
  assert.equal(
    state('nevada'),
    null,
    'an unknown pack shows only set or not set',
  );
  assert.equal(state('utah'), null);

  // Not set: a paste field; external: the badge and no field.
  const field = row('georgia').querySelector(
    'input[data-env-var="GA511_API_KEY"]',
  );
  assert.equal(field.type, 'password');
  assert.equal(field.autocomplete, 'off');
  assert.equal(field.placeholder, 'paste GA511_API_KEY');
  assert.equal(field.getAttribute('aria-label'), 'GA511_API_KEY');
  assert.equal(
    row('georgia').querySelector('.key-setup-get').textContent,
    'GET KEY ↗',
  );
  assert.equal(
    row('utah').querySelector('.key-setup-external').textContent,
    'configured externally',
  );
  assert.equal(row('utah').querySelector('.key-setup-fields'), null);
  assert.equal(
    row('ohio').querySelector('input').placeholder,
    'OHGO_API_KEY saved — paste to replace',
  );

  // Closing hides the rows; no timer asks anything meanwhile.
  await toggle();
  assert.equal($('#key-setup-camera-rows').hidden, true);
  assert.equal($$('[data-camera-key-id]').length, 0);
  assert.equal(
    $('[data-key-setup-cameras-toggle]').getAttribute('aria-expanded'),
    'false',
  );
  await wait(20);
  assert.equal(cctvRequests().length, 1, 'no polling while closed');
  // Oregon was still loading and Idaho showed its saved list, so the next
  // explicit open asks once more; the kept answer shows until it lands.
  await toggle();
  await wait(20);
  assert.equal(cctvRequests().length, 2);
  assert.equal(
    state('tfl').textContent,
    'ON · 1,000 CAMERAS',
    'the answer is kept',
  );
});

test('a failed, refused or unreadable camera status leaves plain set/not set rows', async (t) => {
  const answers = [
    async () => {
      throw new TypeError('Failed to fetch');
    },
    async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => ({ packs: 'nope' }) }),
    async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('bad json');
      },
    }),
  ];
  for (const cctv of answers) {
    const { $$, cctvRequests, toggle } = await fixture(t, { cctv });
    await toggle();
    assert.equal(cctvRequests().length, 1);
    assert.equal($$('#key-setup-camera-rows > section').length, 7);
    assert.equal($$('.key-setup-camera-state').length, 0);
  }
});

test('a slow camera status is given up at the deadline', async (t) => {
  let aborted = false;
  const { $$, cctvRequests, toggle } = await fixture(t, {
    deadlineMs: 15,
    cctv: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      }),
  });
  await toggle();
  assert.equal(
    $$('.key-setup-camera-state').length,
    0,
    'nothing while waiting',
  );
  await wait(40);
  assert.equal(aborted, true);
  assert.equal($$('.key-setup-camera-state').length, 0);
  assert.equal($$('#key-setup-camera-rows > section').length, 7);
  assert.equal(cctvRequests().length, 1);
});

test('a camera key saves and removes through /api/setup/keys like any row', async (t) => {
  const { $, requests, toggle } = await fixture(t, {
    respond: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        saved: ['GA511_API_KEY'],
        status: STATUS,
      }),
    }),
  });
  await toggle();
  const field = $('input[data-env-var="GA511_API_KEY"]');
  field.value = '  ga-fixture-value  ';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  $('[data-key-setup-apply]').click();
  await wait();
  await nextTick();
  assert.deepEqual(requests.at(-1).url, '/api/setup/keys');
  assert.deepEqual(requests.at(-1).body, { GA511_API_KEY: 'ga-fixture-value' });
  assert.equal(
    $('[data-key-setup-status]').textContent.trim(),
    'Saved to your local .env. Restarting — this page reloads itself.',
  );
  assert.equal(
    $('input[data-env-var="GA511_API_KEY"]').value,
    '',
    'the field forgets the key',
  );
  // The camera answer predates the save: the rows drop it rather than show
  // a badge that contradicts the new set/not set (the page reloads anyway).
  assert.equal(
    document.querySelectorAll('.key-setup-camera-state').length,
    0,
    'no badge from before the save',
  );

  const original = globalThis.confirm;
  globalThis.confirm = () => true;
  t.after(() => {
    globalThis.confirm = original;
  });
  const remove = $('[data-camera-key-id="camera-tfl"] .key-setup-remove');
  assert.equal(remove.textContent, 'REMOVE');
  assert.equal(remove.title, "Remove TFL from this app's saved keys");
  remove.click();
  await wait();
  assert.deepEqual(requests.at(-1).body, { TFL_APP_KEY: null });
  assert.equal(
    requests.filter(({ url }) => url === '/api/cctv/status').length,
    1,
  );
});

test('the section and its states follow a language switch', async (t) => {
  t.after(() => setLocale('en'));
  const { $, toggle } = await fixture(t);
  await toggle();
  setLocale('de');
  await nextTick();
  await wait();
  await nextTick();
  const title = $('.key-setup-cameras-title').textContent.trim();
  assert.notEqual(title, 'CAMERA SOURCES');
  assert.ok(title.length > 0);
  assert.equal(
    $('[data-camera-key-id="camera-ohio"] .key-setup-camera-state').textContent,
    'SCHLÜSSEL ABGELEHNT',
  );
  assert.notEqual(
    $('[data-camera-key-id="camera-tfl"] .key-setup-camera-state').textContent,
    'ON · 1,000 CAMERAS',
  );
});

test('cameraKeyLiveState reads a pack row into one of five states, or none', () => {
  assert.deepEqual(cameraKeyLiveState(packRow('a', { count: 1 })), {
    code: 'on',
    text: 'ON · 1 CAMERA',
  });
  assert.deepEqual(cameraKeyLiveState(packRow('a', { count: 2500 })), {
    code: 'on',
    text: 'ON · 2,500 CAMERAS',
  });
  // A rejected key wins over every state, the public-list fallback included.
  for (const state of ['ok', 'stale', 'error'])
    assert.equal(
      cameraKeyLiveState(packRow('a', { state, keyRejected: true })).code,
      'rejected',
    );
  assert.deepEqual(
    cameraKeyLiveState(packRow('a', { state: 'key-missing', keySet: false })),
    {
      code: 'missing',
      text: 'KEY NOT SET',
    },
  );
  // An optional key that is not set: the pack runs on its public list.
  assert.equal(
    cameraKeyLiveState(packRow('a', { keySet: false, count: 250 })).code,
    'missing',
  );
  assert.deepEqual(cameraKeyLiveState(packRow('a', { state: 'loading' })), {
    code: 'loading',
    text: 'LOADING',
  });
  assert.deepEqual(
    cameraKeyLiveState(packRow('a', { state: 'stale', count: 9 })),
    {
      code: 'stale',
      text: 'SHOWING SAVED LIST',
    },
  );
  for (const state of ['disabled', 'opt-in', 'empty', 'error', 'mystery'])
    assert.equal(cameraKeyLiveState(packRow('a', { state })), null, state);
  for (const odd of [
    null,
    undefined,
    'ok',
    42,
    [],
    { state: 'ok', count: 'many' },
  ])
    assert.equal(cameraKeyLiveState(odd), null);
});

const SETTLED = Object.freeze({
  packs: [
    packRow('tfl', { count: 1000 }),
    packRow('ohio', { keyRejected: true, state: 'error' }),
    packRow('georgia', { state: 'key-missing', keySet: false }),
  ],
});

test('a settled answer is kept: reopening asks nothing more', async (t) => {
  const { $, cctvRequests, toggle } = await fixture(t, {
    cctv: async () => ({ ok: true, json: async () => SETTLED }),
  });
  for (let i = 0; i < 5; i += 1) await toggle();
  await wait(20);
  assert.equal(cctvRequests().length, 1);
  assert.equal(
    $('[data-camera-key-id="camera-tfl"] .key-setup-camera-state').textContent,
    'ON · 1,000 CAMERAS',
  );
});

test('no usable answer: the next open asks once more, and only then', async (t) => {
  let calls = 0;
  const { $, $$, cctvRequests, toggle } = await fixture(t, {
    cctv: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => SETTLED };
    },
  });
  await toggle();
  assert.equal(cctvRequests().length, 1);
  assert.equal($$('.key-setup-camera-state').length, 0);
  await toggle(); // close
  await wait(20);
  assert.equal(cctvRequests().length, 1, 'closing asks nothing');
  await toggle(); // open again
  assert.equal(cctvRequests().length, 2);
  assert.equal(
    $('[data-camera-key-id="camera-ohio"] .key-setup-camera-state').textContent,
    'KEY REJECTED',
  );
  await toggle();
  await toggle();
  assert.equal(cctvRequests().length, 2, 'a usable answer is not asked again');
});

test('a request past its deadline is asked again on the next open', async (t) => {
  let calls = 0;
  const { $, cctvRequests, toggle } = await fixture(t, {
    deadlineMs: 15,
    cctv: (_url, init) => {
      calls += 1;
      if (calls > 1)
        return Promise.resolve({ ok: true, json: async () => SETTLED });
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      });
    },
  });
  await toggle();
  await wait(40);
  await toggle();
  await toggle();
  assert.equal(cctvRequests().length, 2);
  assert.equal(
    $('[data-camera-key-id="camera-tfl"] .key-setup-camera-state').textContent,
    'ON · 1,000 CAMERAS',
  );
});

test('reopening while the request is still out does not ask twice', async (t) => {
  let release;
  const { $, cctvRequests, toggle } = await fixture(t, {
    cctv: () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true, json: async () => SETTLED });
      }),
  });
  await toggle();
  await toggle();
  await toggle();
  assert.equal(cctvRequests().length, 1);
  release();
  await wait();
  await nextTick();
  assert.equal(
    $('[data-camera-key-id="camera-tfl"] .key-setup-camera-state').textContent,
    'ON · 1,000 CAMERAS',
  );
});

test('an answer that lands after a save is not shown', async (t) => {
  let release;
  const { $, $$, toggle } = await fixture(t, {
    cctv: () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true, json: async () => SETTLED });
      }),
    respond: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        saved: ['GA511_API_KEY'],
        status: STATUS,
      }),
    }),
  });
  await toggle();
  const field = $('input[data-env-var="GA511_API_KEY"]');
  field.value = 'ga-fixture-value';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  $('[data-key-setup-apply]').click();
  await wait();
  await nextTick();
  release();
  await wait();
  await nextTick();
  assert.equal($$('.key-setup-camera-state').length, 0);
});

test('the waiting deadline is a few seconds, not more', async () => {
  const { CAMERA_STATUS_DEADLINE_MS } = await import('../keySetup.js');
  assert.ok(CAMERA_STATUS_DEADLINE_MS >= 5000);
  assert.ok(CAMERA_STATUS_DEADLINE_MS <= 10000);
});

test('collapsing the section forgets what was typed into a camera row', async (t) => {
  const { $, requests, toggle } = await fixture(t, {
    respond: async () => {
      throw new Error('nothing should be posted');
    },
  });
  await toggle();
  const field = $('input[data-env-var="GA511_API_KEY"]');
  field.value = 'wrong-thing-pasted';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await toggle(); // collapse: the field leaves the page, and so does its value
  $('[data-key-setup-apply]').click();
  await wait();
  await nextTick();
  assert.equal(
    requests.filter(({ url }) => url === '/api/setup/keys').length,
    0,
    'SAVE KEYS writes nothing hidden',
  );
  assert.equal(
    $('[data-key-setup-status]').textContent.trim(),
    'Paste at least one key first.',
  );
  await toggle();
  assert.equal($('input[data-env-var="GA511_API_KEY"]').value, '');
});

test('collapsing keeps what was typed into a provider row', async (t) => {
  const { $, requests, toggle } = await fixture(t, {
    respond: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        saved: ['GOOGLE_MAPS_API_KEY'],
        status: STATUS,
      }),
    }),
  });
  const google = $('input[data-env-var="GOOGLE_MAPS_API_KEY"]');
  google.value = 'google-fixture-value';
  google.dispatchEvent(new Event('input', { bubbles: true }));
  await toggle();
  const camera = $('input[data-env-var="GA511_API_KEY"]');
  camera.value = 'ga-fixture-value';
  camera.dispatchEvent(new Event('input', { bubbles: true }));
  await toggle();
  $('[data-key-setup-apply]').click();
  await wait();
  await nextTick();
  assert.deepEqual(requests.at(-1).body, {
    GOOGLE_MAPS_API_KEY: 'google-fixture-value',
  });
});

test('the GET KEY / MANAGE link sits at the row end in both directions', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(
    new URL('./styles/provider-settings.css', import.meta.url),
    'utf8',
  );
  const rule = css.match(/\n\.key-setup-get \{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /margin-inline-start:\s*auto/);
  assert.doesNotMatch(rule, /margin-(left|right)/);
});
