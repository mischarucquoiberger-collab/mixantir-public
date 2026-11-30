// src/ui/omnibarOutsideLine.test.mjs — the Omnibar's rows for a line that is
// not its own (SPEC 27.5, outsideLineRows): the same reader and the same
// order as the bar's own field, minus the rows that send words to the model
// through the chat panel, at most five shown. outsideLineRows keeps the
// bar's Enter default; the line's own, stricter Enter rule (the reader's
// outsideRows, omnibarEnter.js lineEnterDefault) is tested here on the rule
// header's cases and in full in omnibarLineEnter.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_ROW_KINDS,
  OUTSIDE_ROW_LIMIT,
  createOmnibar,
  outsideLineRows,
} from './omnibarRows.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: false },
  { id: 'military', name: 'Military Flights', enabled: false },
  { id: 'radio', name: 'Radio', enabled: false },
  { id: 'cctv', name: 'CCTV', enabled: false },
  { id: 'earthquakes', name: 'Earthquakes', enabled: false },
  { id: 'traffic', name: 'Traffic', enabled: false },
  { id: 'weather-radar', name: 'Weather radar', enabled: false },
];

const PARIS = {
  name: 'Paris',
  detail: 'Île-de-France, France',
  latitude: 48.8566,
  longitude: 2.3522,
  type: 'city',
  countryCode: 'FR',
};

// Lines from omnibarRows.test.mjs and omnibarEnter.js's header, places,
// layers, ">" commands, questions, typos and a right-to-left line.
const LINES = [
  'show flights',
  'Show flights.',
  'please show flights',
  'paris',
  'Paris, Texas.',
  'Washington D.C.',
  '> North up',
  'North up',
  '>',
  '> clear',
  '> Clear all layers',
  'Clear all layers!',
  'radio near Clear Lake',
  'play radio in Tokyo',
  'go to Austin and show flights',
  'flights near Tokyo',
  'Planes of Fame',
  'Fire and Rain',
  'noir and cctv near austin',
  'How To Train Your Dragon',
  'is it raining in tokyo?',
  'is it raining in tokyo',
  'how far is paris',
  'what’s here?',
  'where is my mind',
  'Where Is My Mind',
  'can you show me',
  'Talk to Jarvis',
  'microphone',
  'radio',
  'radio off',
  'noir on',
  'turn off noir',
  'hud off',
  'cctv off',
  'hide everything except flights',
  'turn on',
  'thermal',
  'hurricane',
  'shwo flights',
  'pari',
  'fligths',
  'draw',
  '30.27, -97.74',
  'ISS',
  'I went to the store yesterday and it was really great',
  'باريس',
  'מה יש כאן?',
  'quakes above M5 in Japan',
  'share this view',
  '',
];

test('the rows under an outside line are the bar’s, minus the chat rows', () => {
  assert.ok(LINES.length >= 40);
  for (const jarvis of [false, true]) {
    const omnibar = createOmnibar({ layers: LAYERS, jarvis });
    for (const text of LINES) {
      const places = /paris/i.test(text) ? [PARIS] : [];
      const built = omnibar.rows(text, { places });
      const outside = outsideLineRows(built);
      const expected = built.rows
        .filter((row) => !CHAT_ROW_KINDS.has(row.kind))
        .slice(0, OUTSIDE_ROW_LIMIT);
      assert.deepEqual(
        outside.rows.map((row) => row.key),
        expected.map((row) => row.key),
        `rows for ${JSON.stringify(text)}`,
      );
      // Enter's decision: the same row, or none where the bar would ask.
      const ranByBar = built.rows[built.defaultIndex] ?? null;
      const ranOutside = outside.rows[outside.defaultIndex] ?? null;
      const expectedRow =
        ranByBar && !CHAT_ROW_KINDS.has(ranByBar.kind) ? ranByBar : null;
      assert.equal(
        ranOutside,
        expectedRow,
        `Enter for ${JSON.stringify(text)}`,
      );
      assert.ok(
        outside.rows.every((row) => !CHAT_ROW_KINDS.has(row.kind)),
        `no chat row for ${JSON.stringify(text)}`,
      );
    }
  }
});

test('Enter under an outside line: the rule header’s cases', () => {
  const omnibar = createOmnibar({ layers: LAYERS, jarvis: true });
  // Paris is a bundled city: a place the app knows without asking.
  const knownPlace = (name) => /^paris$/i.test(name);
  const ran = (text, places = []) => {
    const outside = omnibar.outsideRows(text, omnibar.rows(text, { places }), {
      knownPlace,
    });
    const row = outside.rows[outside.defaultIndex];
    if (!row) return 'the line asks';
    if (row.kind === 'place') return `search(${row.place})`;
    if (row.kind === 'layer')
      return `layer(${row.id},${row.enabled ? 'on' : 'off'})`;
    if (row.kind === 'plan') return `plan(${row.command || row.label})`;
    return row.kind;
  };
  assert.equal(ran('show flights'), 'layer(flights,on)');
  assert.equal(ran('paris'), 'search(paris)');
  assert.equal(ran('> North up'), 'plan(north)');
  // The bar searches these as places; the line is no known place: it asks.
  assert.equal(ran('radio near Clear Lake'), 'the line asks');
  assert.equal(ran('Fire and Rain'), 'the line asks');
  assert.equal(ran('tell me about the river'), 'the line asks');
  // A real question is the line's own: no "Ask Jarvis" row, no default.
  assert.equal(ran('is it raining in tokyo?'), 'the line asks');
  assert.equal(ran('how far is paris'), 'the line asks');
  assert.equal(ran(''), 'the line asks');
  assert.equal(ran('>'), 'the line asks');
  // Sound and the microphone need their exact words: alone, the word is
  // no known place either, and the line asks.
  assert.equal(ran('radio'), 'the line asks');
  assert.equal(ran('microphone'), 'the line asks');
  assert.equal(ran('Talk to Jarvis'), 'mic');
  assert.equal(ran('Live conversation'), 'mic');
});

test('the microphone row stays; the ask rows do not', () => {
  const omnibar = createOmnibar({ layers: LAYERS, jarvis: true });
  const kinds = (text, context) =>
    outsideLineRows(omnibar.rows(text, context)).rows.map((row) => row.kind);
  assert.ok(kinds('microphone').includes('mic'));
  assert.ok(!kinds('is it raining in tokyo?').includes('ask'));
  assert.ok(!kinds('').includes('view-ask'));
  const selection = {
    title: 'UAL 12',
    layerName: 'Live Flights',
    canFollow: true,
    canCockpit: false,
  };
  assert.deepEqual(kinds('', { selection }), [
    'sel-fly',
    'sel-follow',
    'sel-close',
  ]);
});

test('at most five rows show, and a default past them is none', () => {
  const omnibar = createOmnibar({ layers: LAYERS });
  assert.equal(outsideLineRows(omnibar.rows('>')).rows.length, 5);
  const many = {
    rows: Array.from({ length: 8 }, (_, i) => ({
      key: `r${i}`,
      kind: 'place',
    })),
    defaultIndex: 6,
  };
  assert.equal(outsideLineRows(many).defaultIndex, -1);
  assert.equal(outsideLineRows({ ...many, defaultIndex: 0 }).defaultIndex, 0);
});
