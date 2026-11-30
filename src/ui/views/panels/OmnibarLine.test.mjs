// The Omnibar's three states (SPEC 27.5) over happy-dom: the bar as it
// was; `fieldless`, nothing at all; and a line that is not its own
// (attachLine), whose rows, strip and feedback render in the host's `rows`
// and whose Enter and arrow keys are taken on its `root` only when a row
// runs or the choice moves, by the line's own Enter rule (omnibarEnter.js
// lineEnterDefault: a row runs only where the line asks for it outright).
// resolveLine applies the same rule to heard words.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import Omnibar from './Omnibar.vue';
import { useOmnibarStore } from '../../stores/omnibar.js';
import { useLocationStore } from '../../stores/location.js';
import { useVoiceStore } from '../../stores/voice.js';
import { setJarvisEnabledForTests } from '../../../jarvis/enabled.js';
import { resetPlaceSuggestions } from '../../../search/placeSuggestions.js';
import { CHAT_ROW_KINDS } from '../../omnibarRows.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: false },
  { id: 'military', name: 'Military Flights', enabled: false },
  { id: 'radio', name: 'Radio', enabled: false },
  { id: 'cctv', name: 'CCTV', enabled: false },
  { id: 'earthquakes', name: 'Earthquakes', enabled: false },
];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The bundled cities pack (src/data/local_data/wikidata_cities), cut down to
// the names these tests type: what the app knows without asking a network.
const CITIES = {
  meta: {},
  rows: [
    ['Paris', 48.8566, 2.3522, 2100000, 'FR', 'Q90'],
    ['Lyon', 45.764, 4.8357, 520000, 'FR', 'Q456'],
    ['Tokyo', 35.6895, 139.6917, 13900000, 'JP', 'Q1490'],
  ],
};

/**
 * A Photon answer for Paris, after `delay` ms (aborted with the signal).
 * The bundled pack is read at once and is not one of the `calls`.
 */
function fakeFetch(calls, { delay = 0 } = {}) {
  return (url, { signal } = {}) => {
    if (String(url).includes('wikidata_cities/cities.json'))
      return Promise.resolve({ ok: true, status: 200, json: async () => CITIES });
    const call = { url: String(url), aborted: false };
    calls.push(call);
    return new Promise((resolve, reject) => {
      let answered = false;
      const timer = setTimeout(() => {
        answered = true;
        resolve({
            ok: true,
            status: 200,
            json: async () => ({
              features: [
                {
                  geometry: { type: 'Point', coordinates: [2.3522, 48.8566] },
                  properties: {
                    name: 'Paris',
                    country: 'France',
                    countrycode: 'FR',
                    osm_key: 'place',
                    osm_value: 'city',
                    type: 'city',
                  },
                },
              ],
            }),
        });
      }, delay);
      signal?.addEventListener('abort', () => {
        if (answered) return;
        call.aborted = true;
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  };
}

function key(target, name, init = {}) {
  const { isComposing = false, keyCode, repeat = false, ...rest } = init;
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...rest,
  });
  Object.defineProperty(event, 'isComposing', { value: isComposing });
  Object.defineProperty(event, 'repeat', { value: repeat });
  if (keyCode !== undefined)
    Object.defineProperty(event, 'keyCode', { value: keyCode });
  target.dispatchEvent(event);
  return event;
}

function fixture(t, { fetchDelay = 0, viewFirst = false } = {}) {
  resetPlaceSuggestions();
  setJarvisEnabledForTests(true);
  document.body.replaceChildren();
  document.body.className = '';
  const fetches = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch(fetches, { delay: fetchDelay });
  const host = document.body.appendChild(document.createElement('div'));
  // The talk as JARVIS/public/shell/conversation.js builds it: rows above
  // the line, both in the root; the line's own Enter asks the assistant.
  const root = document.body.appendChild(document.createElement('div'));
  const rows = root.appendChild(document.createElement('div'));
  rows.setAttribute('data-jarvis-rows', '');
  const line = root.appendChild(document.createElement('textarea'));
  const asked = [];
  const lineKeys = [];
  const resized = [];
  line.addEventListener('keydown', (event) => {
    lineKeys.push(event.key);
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      const text = line.value.trim();
      if (text) asked.push(text);
      line.value = '';
    }
  });
  line.addEventListener('input', () => resized.push(line.value));
  const pinia = createPinia();
  setActivePinia(pinia);
  const omnibar = useOmnibarStore(pinia);
  const layers = LAYERS.map((layer) => ({ ...layer }));
  const switched = [];
  omnibar.connect({
    layers: () => layers.map((layer) => ({ ...layer })),
    setLayer: (id, enabled) => {
      switched.push([id, enabled]);
      layers.find((layer) => layer.id === id).enabled = enabled;
      return true;
    },
  });
  const ran = [];
  omnibar.connectRunner(async (name, args) => {
    ran.push([name, args]);
    return { ok: true };
  });
  const searched = [];
  const location = useLocationStore(pinia);
  location.connect({
    destroyed: false,
    editSearch() {},
    async search(text) {
      searched.push(text);
      return true;
    },
  });
  const app = createApp({ render: () => h(Omnibar) }).use(pinia);
  // `viewFirst`: the location view already names the bar when it mounts,
  // as it does after a search from the bar; what the mount throws is kept.
  const errors = [];
  if (viewFirst) {
    app.config.errorHandler = (error) => errors.push(error);
    location.publish({ searchOrigin: 'omnibar', searchError: '' });
  }
  app.mount(host);
  location.publish({ searchOrigin: 'omnibar', searchError: '' });
  const events = [];
  const onRan = (event) => events.push(event.detail);
  window.addEventListener('mixantir:jarvis-row-ran', onRan);
  let mounted = true;
  const unmount = () => {
    if (mounted) app.unmount();
    mounted = false;
  };
  t.after(() => {
    unmount();
    window.removeEventListener('mixantir:jarvis-row-ran', onRan);
    globalThis.fetch = realFetch;
    setJarvisEnabledForTests(null);
  });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await nextTick();
    await wait(0);
  };
  async function attach() {
    omnibar.attachLine({ line, rows, root });
    await settle();
  }
  async function type(text) {
    line.focus();
    line.value = text;
    line.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  }
  const shown = () =>
    [...rows.querySelectorAll('.omnibar-item')].map((item) => ({
      label: item.querySelector('.omnibar-item-label').textContent,
      kind: [...item.classList]
        .find((name) => name.startsWith('omnibar-item--'))
        .slice('omnibar-item--'.length),
      selected: item.getAttribute('aria-selected') === 'true',
    }));
  return {
    host,
    root,
    rows,
    line,
    omnibar,
    asked,
    lineKeys,
    resized,
    switched,
    ran,
    searched,
    location,
    errors,
    events,
    fetches,
    settle,
    attach,
    type,
    shown,
    unmount,
  };
}

test('state 1: no line attached, the bar is as it was', async (t) => {
  const f = fixture(t);
  await f.settle();
  const input = f.host.querySelector('#gev-omnibar-input');
  assert.ok(input, 'the field');
  assert.ok(f.host.querySelector('#gev-omnibar > .omnibar-results'));
  assert.equal(f.rows.childNodes.length, 0);
  input.focus();
  input.value = 'paris';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await f.settle();
  const enter = key(input, 'Enter');
  await f.settle();
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(f.searched, ['paris']);
  assert.deepEqual(f.events, []);
});

test('state 2: fieldless renders nothing, and ⌘K and "/" are off', async (t) => {
  const f = fixture(t);
  f.omnibar.setFieldless(true);
  await f.settle();
  assert.equal(f.host.children.length, 0, 'no element at all');
  assert.equal(document.querySelector('#gev-omnibar'), null);
  for (const init of [{ metaKey: true }, { ctrlKey: true }])
    assert.equal(key(document.body, 'k', init).defaultPrevented, false);
  assert.equal(key(document.body, '/').defaultPrevented, false);
  f.omnibar.setFieldless(false);
  await f.settle();
  assert.ok(f.host.querySelector('#gev-omnibar-input'), 'back again');
});

test('state 3: no field of its own; the rows render in `rows`', async (t) => {
  const f = fixture(t);
  await f.settle();
  await f.attach();
  assert.equal(document.querySelector('#gev-omnibar'), null);
  assert.equal(document.querySelector('#gev-omnibar-input'), null);
  assert.equal(f.host.children.length, 0, 'nothing of its own in place');
  // ⌘K and "/" do not reach for a field that is not there.
  assert.equal(key(document.body, 'k', { metaKey: true }).defaultPrevented, false);
  assert.equal(key(document.body, '/').defaultPrevented, false);
  await f.type('show flights');
  const results = f.rows.querySelector('.omnibar-results.jarvis-rows');
  assert.ok(results, 'the list is in rows');
  assert.equal(results.style.display, '');
  assert.deepEqual(f.shown()[0], {
    label: 'Live Flights',
    kind: 'layer',
    selected: true,
  });
  assert.ok(!f.shown().some((row) => CHAT_ROW_KINDS.has(row.kind)));
  assert.equal(f.rows.querySelectorAll('button').length, 0, 'no button');
});

test('the Enter rule under the line: a row runs only where the line asks for it outright', async (t) => {
  const f = fixture(t);
  await f.attach();
  const cases = [
    ['show flights', { kind: 'layer', label: 'Live Flights', subject: 'Live Flights' }],
    ['paris', { kind: 'place', label: 'Go to Paris', subject: 'Paris' }],
    ['> North up', { kind: 'plan', label: 'North up', subject: 'North up' }],
    // Requests in words and names that are no known place: the line asks.
    ['tell me about the river', null],
    ['describe the islands', null],
    ['what else is near', null],
    ['12 rue de rivoli', null],
    ['radio near Clear Lake', null],
    ['Fire and Rain', null],
    ['is it raining in tokyo?', null],
    ['', null],
  ];
  for (const [text, row] of cases) {
    f.events.length = 0;
    f.asked.length = 0;
    await f.type(text);
    const before = f.resized.length;
    const enter = key(f.line, 'Enter');
    await f.settle();
    if (row) {
      assert.equal(enter.defaultPrevented, true, `taken for ${text}`);
      assert.deepEqual(f.asked, [], `not asked for ${text}`);
      assert.deepEqual(f.events, [row], `event for ${text}`);
      assert.equal(f.line.value, '', `emptied for ${text}`);
      assert.deepEqual(f.resized.slice(before), [''], `told for ${text}`);
    } else {
      assert.deepEqual(f.events, [], `no row for ${JSON.stringify(text)}`);
      assert.deepEqual(f.asked, text ? [text] : [], `asked for ${text}`);
    }
  }
  assert.deepEqual(f.switched, [['flights', true]]);
  assert.deepEqual(f.searched, ['paris'], 'no search for the rest');
});

test('composition, Shift and Cmd leave Enter to the line', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('show flights');
  for (const init of [
    { isComposing: true },
    { keyCode: 229 },
    { shiftKey: true },
    { metaKey: true },
  ]) {
    const enter = key(f.line, 'Enter', init);
    await f.settle();
    if (!init.metaKey) assert.equal(enter.defaultPrevented, false);
    assert.deepEqual(f.events, [], JSON.stringify(init));
    assert.deepEqual(f.switched, []);
  }
  assert.deepEqual(f.asked, ['show flights'], 'Cmd+Enter asked the line');
});

test('the arrows move the choice while rows show; Escape and Tab are never taken', async (t) => {
  const f = fixture(t);
  await f.attach();
  assert.equal(key(f.line, 'ArrowDown').defaultPrevented, false, 'empty line');
  await f.type('radio near Clear Lake');
  // No row is Enter's here (the line asks): the arrows choose one.
  assert.deepEqual(
    f.shown().map((row) => row.selected),
    [false, false, false],
  );
  const down = key(f.line, 'ArrowDown');
  await f.settle();
  assert.equal(down.defaultPrevented, true);
  key(f.line, 'ArrowDown');
  await f.settle();
  assert.equal(f.lineKeys.includes('ArrowDown'), true, 'before, on the empty line');
  assert.equal(f.lineKeys.filter((k) => k === 'ArrowDown').length, 1, 'stopped');
  assert.deepEqual(
    f.shown().map((row) => row.selected),
    [false, true, false],
  );
  for (const name of ['Escape', 'Tab']) {
    const event = key(f.line, name);
    assert.equal(event.defaultPrevented, false, name);
    assert.ok(f.lineKeys.includes(name), `${name} reached the line`);
  }
  // Enter runs the chosen row: the plan (Clear Lake, then the radio).
  const enter = key(f.line, 'Enter');
  await f.settle();
  assert.equal(enter.defaultPrevented, true);
  assert.equal(f.events[0].kind, 'plan');
  assert.deepEqual(f.asked, []);
});

test('a click runs a row; a press on it keeps the focus on the line', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('show flights');
  const item = f.rows.querySelector('.omnibar-item');
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  item.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  assert.equal(document.activeElement, f.line);
  item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await f.settle();
  assert.deepEqual(f.switched, [['flights', true]]);
  assert.deepEqual(f.events, [{ kind: 'layer', label: 'Live Flights', subject: 'Live Flights' }]);
  assert.equal(f.line.value, '');
  assert.equal(document.activeElement, f.line);
});

test('at most five rows; the microphone row stays', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('>');
  assert.equal(f.shown().length, 5);
  assert.ok(!f.shown().some((row) => row.selected), 'no default for ">"');
  await f.type('microphone');
  assert.ok(f.shown().some((row) => row.kind === 'mic'));
});

test('detach: listeners off, rows emptied, the bar back as it was', async (t) => {
  const f = fixture(t);
  await f.settle();
  const before = f.host.innerHTML;
  await f.attach();
  await f.type('show flights');
  assert.ok(f.rows.children.length > 0);
  f.omnibar.detachLine();
  await f.settle();
  assert.equal(f.rows.childNodes.length, 0, 'rows emptied');
  assert.equal(f.host.innerHTML, before, 'the bar as before');
  f.line.value = 'show flights';
  f.line.dispatchEvent(new Event('input', { bubbles: true }));
  await f.settle();
  const enter = key(f.line, 'Enter');
  assert.equal(f.rows.childNodes.length, 0, 'nothing written after detach');
  assert.deepEqual(f.switched, []);
  assert.deepEqual(f.asked, ['show flights'], 'the line asks by itself');
  assert.equal(enter.defaultPrevented, true, 'by the line, not the bar');
});

test('a lookup on its way at detach writes nothing into rows', async (t) => {
  const f = fixture(t, { fetchDelay: 150 });
  await f.attach();
  await f.type('paris');
  await wait(260); // the lookup has left (220 ms) and waits for its answer
  assert.equal(f.fetches.length, 1);
  f.omnibar.detachLine();
  await f.settle();
  await wait(250);
  await f.settle();
  assert.equal(f.fetches[0].aborted, true, 'aborted');
  assert.equal(f.rows.childNodes.length, 0);
});

test('unmount: rows emptied and the keys left alone', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('show flights');
  f.unmount();
  await f.settle();
  assert.equal(f.rows.childNodes.length, 0);
  key(f.line, 'Enter');
  assert.deepEqual(f.switched, []);
  assert.deepEqual(f.asked, ['show flights']);
  assert.deepEqual(await f.omnibar.resolveLine('show flights'), { ran: false });
});

test('resolveLine runs what Enter would run, and touches neither line nor list', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('fire');
  const list = f.rows.innerHTML;
  const answer = await f.omnibar.resolveLine('show flights');
  assert.equal(answer.ran, true);
  assert.equal(answer.kind, 'layer');
  assert.equal(answer.label, 'Live Flights');
  assert.equal(answer.subject, 'Live Flights');
  assert.equal(await answer.done, true);
  assert.deepEqual(f.switched, [['flights', true]]);
  await f.settle();
  assert.equal(f.line.value, 'fire');
  assert.equal(f.rows.innerHTML, list);
  assert.deepEqual(f.events, []);
  for (const text of [
    'is it raining in tokyo?',
    'how far is paris',
    'tell me about the river',
    'describe the islands',
    'what else is near',
    '12 rue de rivoli',
    '',
    '>',
  ])
    assert.equal((await f.omnibar.resolveLine(text)).ran, false, text);
  assert.deepEqual(f.switched, [['flights', true]]);
  assert.deepEqual(f.searched, [], 'no place searched');
});

test('resolveLine waits for the place lookup at most waitMs', async (t) => {
  const f = fixture(t, { fetchDelay: 5000 });
  const started = Date.now();
  const answer = await f.omnibar.resolveLine('Lyon', { waitMs: 80 });
  const took = Date.now() - started;
  assert.equal(answer.ran, true);
  assert.equal(answer.kind, 'place');
  assert.equal(answer.subject, 'Lyon');
  assert.ok(took >= 70 && took < 1500, `answered in ${took} ms`);
  assert.equal(f.fetches.length, 1);
  assert.equal(f.fetches[0].aborted, true, 'the late lookup is stopped');
  await answer.done;
  assert.deepEqual(f.searched, ['Lyon']);
});

test('resolveLine with an answer in time uses the looked-up place', async (t) => {
  const f = fixture(t, { fetchDelay: 10 });
  const answer = await f.omnibar.resolveLine('paris', { waitMs: 1500 });
  assert.equal(answer.ran, true);
  assert.equal(answer.kind, 'place');
  assert.equal(answer.label, 'Go to Paris');
  assert.equal(answer.subject, 'Paris', 'the place, without its verb');
  await answer.done;
  assert.equal(f.fetches.length, 1);
  assert.equal(f.fetches[0].aborted, false);
});

test('resolveLine aborted: rejects and runs nothing', async (t) => {
  const f = fixture(t, { fetchDelay: 5000 });
  const controller = new AbortController();
  const pending = f.omnibar.resolveLine('Lyon', {
    signal: controller.signal,
    waitMs: 3000,
  });
  await wait(20);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await wait(20);
  assert.deepEqual(f.searched, []);
  assert.equal(f.fetches[0].aborted, true);
  const before = new AbortController();
  before.abort();
  await assert.rejects(
    f.omnibar.resolveLine('show flights', { signal: before.signal }),
    { name: 'AbortError' },
  );
  assert.deepEqual(f.switched, []);
});

test('attachLine refuses parts that do not fit', async (t) => {
  const f = fixture(t);
  const other = document.createElement('div');
  assert.throws(() => f.omnibar.attachLine({ line: null, rows: f.rows, root: f.root }), TypeError);
  assert.throws(() => f.omnibar.attachLine({ line: f.line, rows: f.rows, root: other }), TypeError);
  assert.throws(() => f.omnibar.attachLine({ line: f.line, rows: f.line, root: f.root }), TypeError);
  assert.equal(f.omnibar.line, null);
});

// Parity: the rows and the Enter default the bar's own field shows for a
// line, and the rows under an attached line, minus the chat rows, at most
// five: the same component, the same engine.
const PARITY = [
  'show flights',
  'paris',
  '> North up',
  'radio near Clear Lake',
  'Fire and Rain',
  'is it raining in tokyo?',
  '>',
  'flights near Tokyo',
  'shwo flights',
  'باريس',
  'microphone',
  'hide everything except flights',
];

test('parity: the bar and the attached line show the same rows; the line runs no other row', async (t) => {
  const f = fixture(t);
  await f.settle();
  const input = f.host.querySelector('#gev-omnibar-input');
  const barRows = async (text) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await f.settle();
    return [...f.host.querySelectorAll('.omnibar-item')].map((item) => ({
      label: item.querySelector('.omnibar-item-label').textContent,
      kind: [...item.classList]
        .find((name) => name.startsWith('omnibar-item--'))
        .slice('omnibar-item--'.length),
      selected: item.getAttribute('aria-selected') === 'true',
    }));
  };
  const seen = {};
  for (const text of PARITY) seen[text] = await barRows(text);
  input.blur();
  await f.attach();
  for (const text of PARITY) {
    await f.type(text);
    const expected = seen[text]
      .filter((row) => !CHAT_ROW_KINDS.has(row.kind))
      .slice(0, 5);
    const named = ({ label, kind }) => ({ label, kind });
    assert.deepEqual(f.shown().map(named), expected.map(named), `rows for ${text}`);
    // The line's Enter is the bar's, or none (the line asks).
    const chosen = f.shown().findIndex((row) => row.selected);
    if (chosen !== -1) assert.equal(expected[chosen].selected, true, `Enter for ${text}`);
  }
});

test('mounts when the location view already names the bar', async (t) => {
  const f = fixture(t, { viewFirst: true });
  await f.settle();
  assert.deepEqual(
    f.errors.map((error) => String(error)),
    [],
  );
  assert.ok(f.host.querySelector('#gev-omnibar-input'), 'the field');
});

test('an attached line names the list and its chosen row; detach takes both away', async (t) => {
  const f = fixture(t);
  f.line.setAttribute('aria-label', 'His line');
  const ARIA = /^aria-(controls|activedescendant)=/;
  const own = () =>
    [...f.line.attributes]
      .map((attribute) => `${attribute.name}=${attribute.value}`)
      .filter((pair) => !ARIA.test(pair))
      .sort();
  const before = own();
  await f.attach();
  assert.equal(f.line.hasAttribute('aria-controls'), false, 'no list yet');
  await f.type('flights near Tokyo');
  assert.equal(f.line.getAttribute('aria-controls'), 'gev-omnibar-list');
  assert.ok(f.rows.querySelector('#gev-omnibar-list'), 'the list is there');
  assert.equal(
    f.line.getAttribute('aria-activedescendant'),
    'gev-omnibar-item-0',
  );
  key(f.line, 'ArrowDown');
  await f.settle();
  assert.equal(
    f.line.getAttribute('aria-activedescendant'),
    'gev-omnibar-item-1',
  );
  assert.equal(
    f.rows.querySelector('#gev-omnibar-item-1').getAttribute('aria-selected'),
    'true',
  );
  await f.type('>');
  assert.equal(f.line.getAttribute('aria-controls'), 'gev-omnibar-list');
  assert.equal(
    f.line.hasAttribute('aria-activedescendant'),
    false,
    'no row chosen',
  );
  await f.type('');
  assert.equal(f.line.hasAttribute('aria-controls'), false, 'no list shown');
  await f.type('show flights');
  assert.deepEqual(own(), before, 'nothing else of the line changed');
  f.omnibar.detachLine();
  await f.settle();
  assert.equal(f.line.hasAttribute('aria-controls'), false);
  assert.equal(f.line.hasAttribute('aria-activedescendant'), false);
  assert.deepEqual(own(), before);
  // Attached again, then unmounted: both go too.
  await f.attach();
  await f.type('show flights');
  assert.ok(f.line.hasAttribute('aria-activedescendant'));
  f.unmount();
  await f.settle();
  assert.equal(f.line.hasAttribute('aria-controls'), false);
  assert.equal(f.line.hasAttribute('aria-activedescendant'), false);
  assert.deepEqual(own(), before);
});

test('a second attach with the same parts keeps the rows showing', async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('show flights');
  assert.ok(f.shown().length > 0);
  await f.attach();
  await f.type('show flights near tokyo');
  const rows = f.shown();
  assert.ok(rows.length > 0, 'rows show');
  const chosen = rows.find((row) => row.selected);
  assert.ok(chosen, 'the default shows');
  const enter = key(f.line, 'Enter');
  await f.settle();
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(
    f.events.map(({ kind, label }) => ({ kind, label })),
    [{ kind: chosen.kind, label: chosen.label }],
    'Enter ran the row that showed',
  );
  assert.equal(f.line.hasAttribute('aria-controls'), false, 'emptied line');
});

test("detach and unmount leave the host's own nodes in rows", async (t) => {
  const f = fixture(t);
  await f.attach();
  await f.type('show flights');
  const his = f.rows.appendChild(document.createElement('span'));
  f.omnibar.detachLine();
  await f.settle();
  // Counted, not compared: a failing deepEqual of DOM nodes takes minutes.
  assert.equal(f.rows.contains(his), true, 'his node stays after detach');
  assert.equal(f.rows.childNodes.length, 1, 'only his node after detach');
  await f.attach();
  await f.type('show flights');
  assert.ok(f.shown().length > 0, 'the rows came back');
  f.unmount();
  await f.settle();
  assert.equal(f.rows.contains(his), true, 'his node stays after unmount');
  assert.equal(f.rows.childNodes.length, 1, 'only his node after unmount');
});

test('resolveLine shows no error, under the line or in the bar', async (t) => {
  const f = fixture(t);
  // No runner: place rows go through the location search, which fails.
  f.omnibar.connectRunner(null);
  f.location.connect({
    destroyed: false,
    editSearch() {},
    async search(text) {
      f.searched.push(text);
      f.location.publish({
        searchOrigin: 'omnibar',
        searchError: `No place called ${text}`,
      });
      return false;
    },
  });
  const feedback = (where) => {
    const node = where.querySelector('#omnibar-error');
    return node && node.style.display !== 'none' ? node.textContent : '';
  };
  await f.attach();
  for (const text of ['tok', '']) {
    await f.type(text);
    const list = f.rows.innerHTML;
    const answer = await f.omnibar.resolveLine('paris');
    assert.equal(answer.ran, true);
    assert.equal(await answer.done, false, 'the search failed');
    await f.settle();
    assert.equal(feedback(f.rows), '', `no error under ${JSON.stringify(text)}`);
    assert.equal(f.rows.innerHTML, list, `the list as it was for ${text}`);
    assert.equal(f.line.value, text);
  }
  f.omnibar.detachLine();
  await f.settle();
  f.location.publish({ searchOrigin: 'omnibar', searchError: '' });
  const input = f.host.querySelector('#gev-omnibar-input');
  input.focus();
  input.value = 'tok';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await f.settle();
  const answer = await f.omnibar.resolveLine('paris');
  assert.equal(await answer.done, false);
  await f.settle();
  assert.equal(feedback(f.host), '', 'no error in the bar');
  assert.equal(input.value, 'tok');
  assert.ok(f.searched.length >= 3, 'the searches ran');
});

test("resolveLine's done is false for a plan that was cut short", async (t) => {
  const f = fixture(t);
  let land;
  f.omnibar.connectRunner(async (name, args) => {
    f.ran.push([name, args]);
    if (name === 'fly_to_location')
      await new Promise((resolve) => (land = resolve));
    return { ok: true };
  });
  const first = await f.omnibar.resolveLine('fly to tokyo and show flights');
  assert.equal(first.ran, true);
  assert.equal(first.kind, 'plan');
  await f.settle();
  assert.equal(f.ran.at(-1)?.[0], 'fly_to_location', 'the flight is on its way');
  const second = await f.omnibar.resolveLine('noir');
  assert.equal(second.ran, true);
  assert.equal(await second.done, true);
  land();
  assert.equal(await first.done, false, 'the flights never came on');
  assert.deepEqual(f.switched, []);
  // A plan that runs to its end still answers true.
  const whole = await f.omnibar.resolveLine('fly to tokyo and show flights');
  await f.settle();
  land();
  assert.equal(await whole.done, true);
  assert.deepEqual(f.switched, [['flights', true]]);
});

test('in a line of several lines the arrows move the caret until its edge', async (t) => {
  const f = fixture(t);
  await f.attach();
  const press = async (name, caret) => {
    await f.type('paris\nshow');
    assert.ok(f.shown().length > 0, 'rows show');
    f.line.setSelectionRange(caret, caret);
    return key(f.line, name).defaultPrevented;
  };
  const end = 'paris\nshow'.length;
  assert.equal(await press('ArrowUp', end), false, 'Up from the second line');
  assert.equal(await press('ArrowDown', 0), false, 'Down from the first line');
  assert.equal(await press('ArrowDown', end), true, 'Down on the last line');
  assert.equal(await press('ArrowUp', 2), true, 'Up on the first line');
  // A line of one line: the arrows move the choice as before.
  await f.type('radio near Clear Lake');
  f.line.setSelectionRange(3, 3);
  assert.equal(key(f.line, 'ArrowDown').defaultPrevented, true);
  assert.equal(key(f.line, 'ArrowUp').defaultPrevented, true);
});

test('one Enter on the microphone row runs it once, and the line does not ask', async (t) => {
  const f = fixture(t);
  const emitted = [];
  useVoiceStore().connect({ emit: (name) => emitted.push(name) });
  await f.attach();
  // Its old exact name (its row shows "Live conversation"): the row is Enter's.
  await f.type('Talk to Jarvis');
  assert.deepEqual(
    f.shown().map((row) => [row.kind, row.selected]).slice(0, 1),
    [['mic', true]],
  );
  const enter = key(f.line, 'Enter');
  await f.settle();
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(emitted, ['button'], 'the live conversation, once');
  assert.deepEqual(f.asked, [], 'the line did not ask');
  assert.deepEqual(f.lineKeys.filter((name) => name === 'Enter'), [], 'the line never saw the key');
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].kind, 'mic');
  // Under ">talk" the row is offered, not Enter's: chosen with the arrows,
  // it runs once, and again the line does not ask.
  await f.type('>talk');
  assert.deepEqual(f.shown().map((row) => [row.kind, row.selected]), [['mic', false]]);
  key(f.line, 'ArrowDown');
  await f.settle();
  key(f.line, 'Enter');
  await f.settle();
  assert.deepEqual(emitted, ['button', 'button']);
  assert.deepEqual(f.asked, []);
  // Not chosen, ">talk" is a command line, never asked: the first Enter
  // chooses the row and nothing starts; a second Enter runs it.
  await f.type('>talk');
  const first = key(f.line, 'Enter');
  await f.settle();
  assert.equal(first.defaultPrevented, true);
  assert.deepEqual(emitted, ['button', 'button']);
  assert.deepEqual(f.asked, []);
  assert.deepEqual(f.shown().map((row) => [row.kind, row.selected]), [['mic', true]]);
  key(f.line, 'Enter');
  await f.settle();
  assert.deepEqual(emitted, ['button', 'button', 'button']);
  assert.deepEqual(f.asked, []);
  // Heard words run it once too, and say what ran.
  const heard = await f.omnibar.resolveLine('Talk to Jarvis');
  assert.equal(heard.ran, true);
  assert.equal(heard.kind, 'mic');
  assert.equal(await heard.done, true);
  assert.deepEqual(emitted, ['button', 'button', 'button', 'button']);
  // Its shown name runs it as well.
  const named = await f.omnibar.resolveLine('Live conversation');
  assert.equal(named.ran, true);
  assert.equal(named.kind, 'mic');
  assert.equal(await named.done, true);
  assert.deepEqual(emitted, ['button', 'button', 'button', 'button', 'button']);
});

test('a place the app knows runs before the suggester answers; another name waits for its answer', async (t) => {
  const f = fixture(t, { fetchDelay: 5000 });
  await f.attach();
  await f.type('Lyon');
  assert.equal(f.shown()[0].selected, true, 'Lyon is a bundled city');
  key(f.line, 'Enter');
  await f.settle();
  assert.deepEqual(f.searched, ['Lyon']);
  assert.deepEqual(f.events.map((event) => event.subject), ['Lyon']);
  await f.type('Shibuya Crossing');
  assert.ok(f.shown().length > 0);
  assert.ok(!f.shown().some((row) => row.selected), 'no known name, no answer yet');
  key(f.line, 'Enter');
  await f.settle();
  assert.deepEqual(f.asked, ['Shibuya Crossing'], 'the line asks');
  assert.deepEqual(f.searched, ['Lyon']);
});
