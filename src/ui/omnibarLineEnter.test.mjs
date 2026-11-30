// src/ui/omnibarLineEnter.test.mjs — Enter under a line that is not the
// Omnibar's own (omnibarEnter.js lineEnterDefault; the reader's
// outsideRows): a row runs only when the line asks for it outright (a plan,
// a layer or a command as the bar runs it; a place only when the line is
// the place), and anything else is the line's, which asks Jarvis. The bar's
// own field keeps its rule: its default is the same as before for every
// line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { foldName } from '../data/wikidataCities.js';
import {
  LINE_LOOKUP_WORDS,
  lineEnterDefault,
  lineMayLookUp,
  lineMayRunOnEnter,
  mayRunOnEnter,
} from './omnibarEnter.js';
import { createOmnibar, outsideLineRows } from './omnibarRows.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: false },
  { id: 'military', name: 'Military Flights', enabled: false },
  { id: 'radio', name: 'Radio', enabled: false },
  { id: 'cctv', name: 'CCTV', enabled: false },
  { id: 'earthquakes', name: 'Earthquakes', enabled: false },
  { id: 'traffic', name: 'Traffic', enabled: false },
];

// Names the app knows without asking a network (Omnibar.vue knownPlace:
// the bundled packs, the preset cities and their landmarks, recent places).
const KNOWN = new Set(
  [
    'Paris',
    'Lyon',
    'Tokyo',
    'Austin',
    'São Paulo',
    'Thermal',
    'Shibuya Crossing',
  ].map(foldName),
);
const knownPlace = (name) => KNOWN.has(foldName(name));

/** A Photon answer for `name`, as the suggester gives it. */
const suggestion = (name) => ({
  name,
  detail: 'Somewhere',
  latitude: 10,
  longitude: 20,
  type: 'city',
});

const omnibar = createOmnibar({ layers: LAYERS, jarvis: true });

/** What Enter does under the line: the row it runs, or "the line asks". */
function underLine(text, { places = [], known = knownPlace, entities } = {}) {
  const built = omnibar.rows(text, { places, entities });
  const outside = omnibar.outsideRows(text, built, { knownPlace: known });
  const row = outside.rows[outside.defaultIndex];
  if (!row) return 'the line asks';
  if (row.kind === 'place') return `place(${row.place})`;
  if (row.kind === 'layer')
    return `layer(${row.id},${row.enabled ? 'on' : 'off'})`;
  if (row.kind === 'plan') return `plan(${row.command || row.label})`;
  if (row.kind === 'entity') return `entity(${row.label})`;
  return row.kind;
}

// Lines that ask for a row outright: it runs.
const RUNS = [
  ['paris', 'place(paris)'],
  ['Paris', 'place(Paris)'],
  ['PARIS.', 'place(PARIS.)'],
  ['Lyon', 'place(Lyon)'],
  ['sao paulo', 'place(sao paulo)'],
  ['go to paris', 'place(paris)'],
  ['fly to Tokyo', 'place(Tokyo)'],
  ['take me to Lyon', 'place(Lyon)'],
  ['Paris, Texas', 'place(Paris, Texas)'],
  ['thermal', 'place(thermal)'],
  ['30.27, -97.74', 'place(30.27, -97.74)'],
  ['go to 30.27, -97.74', 'place(30.27, -97.74)'],
  ['show flights', 'layer(flights,on)'],
  ['Show flights.', 'layer(flights,on)'],
  ['please show flights', 'layer(flights,on)'],
  ['turn on earthquakes', 'layer(earthquakes,on)'],
  ['> North up', 'plan(north)'],
  ['North up', 'plan(North up)'],
  ['> Clear all layers', 'plan(clear)'],
  ['flights near Tokyo', 'plan(Tokyo · Live Flights on)'],
  ['go to Austin and show flights', 'plan(Austin · Live Flights on)'],
  ['noir', 'plan(Style: Noir)'],
  // The live conversation's row (shown "Live conversation" while Jarvis is
  // on) runs by either exact name: the old one is still his to type or say.
  ['Talk to Jarvis', 'mic'],
  ['Live conversation', 'mic'],
  ['draw a line', 'open-draw'],
];

// Lines that do not: Enter is the line's, and the line asks Jarvis.
const ASKS = [
  'tell me about the river',
  'describe the islands',
  'what else is near',
  'tell me about tokyo',
  'explain the tides here',
  'tell me a joke',
  'give me a summary of this view',
  '12 rue de rivoli',
  'go to 12 rue de rivoli',
  'Fire and Rain',
  'radio near Clear Lake',
  'tokyo traffic',
  'Where Is My Mind',
  'where is my mind',
  'is it raining in tokyo?',
  'how far is paris',
  'how do I share',
  'radio',
  'microphone',
  '>talk',
  '>',
  '',
  'I went to the store yesterday and it was really great',
  'Tverskaya 13 125009 Moscow',
];

test('the line’s Enter: thirty lines and more, of both kinds', () => {
  assert.ok(RUNS.length + ASKS.length >= 30);
  for (const [text, expected] of RUNS)
    assert.equal(
      underLine(text),
      expected,
      `Enter for ${JSON.stringify(text)}`,
    );
  for (const text of ASKS)
    assert.equal(
      underLine(text),
      'the line asks',
      `Enter for ${JSON.stringify(text)}`,
    );
});

test('a place runs only when the line is the place', () => {
  // Not known yet (the packs still loading), and no suggestion: asked.
  assert.equal(underLine('paris', { known: () => false }), 'the line asks');
  // The suggester's top answer has the line's name: it runs.
  assert.equal(
    underLine('shibuya crossing', {
      known: () => false,
      places: [suggestion('Shibuya Crossing'), suggestion('Shibuya')],
    }),
    'place(Shibuya Crossing)',
  );
  // A top answer of another name ("pari" → Paris) is offered, not run.
  assert.equal(
    underLine('pari', { known: () => false, places: [suggestion('Paris')] }),
    'the line asks',
  );
  // A sentence whose top answer is a real place is still a sentence.
  assert.equal(
    underLine('tell me about the river', {
      places: [suggestion('River Thames')],
    }),
    'the line asks',
  );
  // Known, with the suggester's answer: the looked-up place runs.
  assert.equal(
    underLine('paris', { places: [suggestion('Paris')] }),
    'place(Paris)',
  );
  // The place row stays, to be chosen: only Enter's default changes.
  const text = 'tell me about the river';
  const built = omnibar.rows(text);
  const outside = omnibar.outsideRows(text, built, { knownPlace });
  assert.ok(outside.rows.some((row) => row.kind === 'place'));
  assert.equal(outside.defaultIndex, -1);
});

test('a thing on the map runs when the line is its whole name', () => {
  const loaded = [
    { key: 'iss', title: 'ISS', layerName: 'Satellites' },
    { key: 'ual12', title: 'UAL12', layerName: 'Live Flights' },
  ].map((found) => ({ ...found, icon: 'flight', identity: { id: found.key } }));
  const entities = (needle) =>
    loaded.filter((found) =>
      found.title.toLowerCase().includes(needle.toLowerCase()),
    );
  const reader = createOmnibar({
    layers: LAYERS,
    jarvis: true,
    isEntity: (text) =>
      loaded.some((found) => found.title.toLowerCase() === text.toLowerCase()),
  });
  const ran = (text) => {
    const built = reader.rows(text, { entities });
    const outside = reader.outsideRows(text, built, { knownPlace });
    const row = outside.rows[outside.defaultIndex];
    return row ? `${row.kind}(${row.label})` : 'the line asks';
  };
  assert.equal(ran('UAL12'), 'entity(UAL12)');
  assert.equal(ran('ual 12'), 'entity(UAL12)');
  // A callsign it merely begins, and a name the bar would search as a
  // place first ("ISS"), are the line's.
  assert.equal(ran('UAL1'), 'the line asks');
  assert.equal(ran('ISS'), 'the line asks');
});

test('the line’s rule never runs what the bar’s would not', () => {
  for (const text of [...RUNS.map(([line]) => line), ...ASKS]) {
    const built = omnibar.rows(text, {});
    const outside = omnibar.outsideRows(text, built, { knownPlace });
    const row = outside.rows[outside.defaultIndex];
    if (row) assert.equal(row, built.rows[built.defaultIndex], text);
  }
  // Rows the bar would not run, or that only ask, never run under the line.
  const parsed = { steps: [] };
  for (const item of [
    { kind: 'guide', label: 'Show me how: Sharing this view' },
    { kind: 'ask', query: 'x' },
    { kind: 'view-ask' },
    { kind: 'sel-ask' },
    { kind: 'none' },
    { kind: 'place', place: 'paris', explicit: true },
  ])
    assert.equal(
      lineMayRunOnEnter(item, {
        items: [item],
        text: 'paris',
        parsed,
        knownPlace,
      }),
      false,
      item.kind,
    );
  assert.equal(lineEnterDefault([], 0, 'paris', parsed, { knownPlace }), -1);
  assert.equal(lineEnterDefault([{ kind: 'layer' }], -1, 'x', parsed), -1);
});

test('the bar’s own rule is unchanged: its default for these lines', () => {
  // The bar still runs the place row for a request in words, as it did.
  for (const text of ['tell me about the river', 'Fire and Rain']) {
    const built = omnibar.rows(text);
    assert.equal(built.defaultIndex, 0, text);
    assert.equal(built.rows[0].kind, 'place', text);
    assert.equal(
      mayRunOnEnter(built.rows[0], text, omnibar.read(text).parsed, {
        named: false,
      }),
      true,
    );
  }
  // outsideLineRows alone keeps the bar's default (minus the chat rows).
  const built = omnibar.rows('Fire and Rain');
  assert.equal(outsideLineRows(built).defaultIndex, 0);
});

test('subject: what a row acts on, without its verb', () => {
  const subject = (text, context = {}, at = 0) =>
    omnibar.subject(omnibar.rows(text, context).rows[at]);
  assert.equal(subject('paris'), 'Paris');
  assert.equal(subject('go to paris'), 'Paris');
  assert.equal(subject('PARIS.'), 'PARIS');
  assert.equal(subject('paris', { places: [suggestion('Paris')] }), 'Paris');
  assert.equal(subject('show flights'), 'Live Flights');
  assert.equal(subject('> North up'), 'North up');
  // Typed by its old name, the row acts on what it is now called.
  assert.equal(subject('Talk to Jarvis'), 'Live conversation');
  assert.equal(subject('noir'), 'Noir');
  assert.equal(subject('30.27, -97.74'), '30.27, -97.74');
  assert.equal(subject('how do I share'), 'Sharing this view');
  assert.equal(subject('draw a line'), 'Draw');
  for (const text of ['paris', 'show flights', '> North up'])
    assert.ok(!/^Go to\b/.test(subject(text)), text);
});

test('subject: a look or a map source is its own name; a camera move or the HUD its label', () => {
  const subject = (text) => omnibar.subject(omnibar.rows(text).rows[0]);
  assert.equal(subject('noir'), 'Noir');
  assert.equal(subject('> Style: Thermal'), 'Thermal');
  assert.equal(subject('night vision'), 'Night vision');
  assert.equal(subject('openstreetmap'), 'OpenStreetMap');
  assert.equal(subject('> Map: Bing aerial'), 'Bing aerial');
  assert.equal(subject('zoom in'), 'Zoom in');
  assert.equal(subject('orbit'), 'Orbit');
  assert.equal(subject('hud on'), 'HUD on');
  assert.equal(subject('> HUD off'), 'HUD off');
  // The catalogs' prefixes end in a colon or a full-width colon.
  const plan = (label, kind) => ({ kind: 'plan', label, steps: [{ kind }] });
  assert.equal(omnibar.subject(plan('Style : Noir', 'style')), 'Noir');
  assert.equal(
    omnibar.subject(plan('スタイル：ノワール', 'style')),
    'ノワール',
  );
  assert.equal(
    omnibar.subject(plan('Karte: OpenStreetMap', 'stack')),
    'OpenStreetMap',
  );
  // A plan of several steps keeps its label.
  assert.equal(
    omnibar.subject({
      kind: 'plan',
      label: 'Style: Noir + Live Flights',
      steps: [{ kind: 'style' }, { kind: 'layer' }],
    }),
    'Style: Noir + Live Flights',
  );
});

test('lineMayLookUp: a short line that is no question and no command', () => {
  for (const text of [
    'paris',
    'shibuya crossing',
    'tell me about the',
    'rue de la paix',
  ])
    assert.equal(lineMayLookUp(text), true, text);
  for (const text of [
    '',
    '  ',
    'tell me about the river',
    'tell me about the river that runs through this old town',
    'what is the tallest building here',
    'what is the tallest building here?',
    'where is that?',
    '>north up',
    '> paris',
  ])
    assert.equal(lineMayLookUp(text), false, text);
  assert.equal(LINE_LOOKUP_WORDS, 4);
});
