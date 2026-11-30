// The camera panel has room for a key note per pack that waits for a key:
// the three keyed packs of last night plus the eight state packs (eleven on
// an install without any camera key), and today's five waiting states.
//
// Run with: npm test   (node --test)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { packNotesFrom } from './catalog.js';

// Variable names only: no key value appears anywhere in this file.
const KEY_NAMES = [
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'ONTARIO_511_API_KEY',
  'TFL_APP_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
];
const savedEnv = new Map();
before(() => {
  for (const name of KEY_NAMES) {
    if (Object.hasOwn(process.env, name)) savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
});
after(() => {
  for (const name of KEY_NAMES) {
    if (savedEnv.has(name)) process.env[name] = savedEnv.get(name);
    else delete process.env[name];
  }
});

/** The packs that need a key, in pack-table order, with their real titles. */
const WAITING = [
  ['ontario', 'Ontario 511', 'ONTARIO_511_API_KEY'],
  ['ottawa', 'Ottawa', 'OTTAWA_CAMERA_CERTIFICATE'],
  ['ohio', 'Ohio (OHGO)', 'OHGO_API_KEY'],
  ['north-carolina', 'North Carolina (DriveNC)', 'DRIVENC_API_KEY'],
  ['idaho', 'Idaho 511', 'IDAHO_511_API_KEY'],
  ['georgia', 'Georgia (511GA)', 'GA511_API_KEY'],
  ['utah', 'Utah (UDOT Traffic)', 'UDOT_API_KEY'],
  ['arizona', 'Arizona (AZ511)', 'AZ511_API_KEY'],
  ['nevada', 'Nevada 511', 'NEVADA_511_API_KEY'],
  ['louisiana', 'Louisiana (511LA)', 'LA511_API_KEY'],
  ['oregon', 'Oregon (TripCheck)', 'ODOT_TRIPCHECK_API_KEY'],
];

/** All 38 packs of the server's pack table, in table order. */
const ALL_PACKS = [
  'austin',
  'caltrans',
  'tfl',
  'ontario',
  'fintraffic',
  'drivebc',
  'ottawa',
  'txdot',
  'tallinn',
  'tarktee',
  'warendorf',
  'nsw',
  'calgary',
  'catalonia',
  'iceland',
  'hk',
  'deldot',
  'kingcounty',
  'wsdot',
  'vegvesen',
  'nyc',
  'toronto',
  'lithuania',
  'florida',
  'taiwan',
  'houston',
  'quebec',
  'world-cameras',
  'a22',
  'ohio',
  'north-carolina',
  'idaho',
  'georgia',
  'utah',
  'arizona',
  'nevada',
  'louisiana',
  'oregon',
];
const KEY_OF = {
  tfl: 'TFL_APP_KEY',
  wsdot: 'WSDOT_API_KEY',
  ...Object.fromEntries(WAITING.map(([pack, , keyEnv]) => [pack, keyEnv])),
};
const TITLE_OF = Object.fromEntries(
  WAITING.map(([pack, title]) => [pack, title]),
);

const keyMissingRow = (pack, title, keyEnv) => ({
  pack,
  title,
  state: 'key-missing',
  keyEnv,
  keyRequired: true,
  keySet: false,
  keyRejected: false,
  count: 0,
  message: `Key not set: add ${keyEnv} to .env`,
});

test('an install without any camera key gets a note for each waiting pack', () => {
  const rows = WAITING.map(([pack, title, keyEnv]) =>
    keyMissingRow(pack, title, keyEnv),
  );
  const notes = packNotesFrom(rows);
  assert.equal(notes.length, 11);
  assert.deepEqual(
    notes.map((n) => n.keyEnv),
    WAITING.map(([, , keyEnv]) => keyEnv),
  );
  for (const [i, note] of notes.entries()) {
    assert.equal(note.kind, 'key-missing', note.pack);
    assert.equal(note.pack, rows[i].pack);
    assert.equal(note.title, rows[i].title, `${note.pack}: title was cut`);
  }
  assert.equal(Math.max(...notes.map((n) => n.title.length)), 24);
});

test('the five waiting states of today', () => {
  const waiting = new Set([
    'georgia',
    'utah',
    'arizona',
    'nevada',
    'louisiana',
  ]);
  const rows = ALL_PACKS.map((pack) => {
    const keyEnv = KEY_OF[pack] ?? null;
    if (waiting.has(pack)) return keyMissingRow(pack, TITLE_OF[pack], keyEnv);
    return {
      pack,
      title: TITLE_OF[pack] ?? pack,
      state: 'ok',
      keyEnv,
      keyRequired: keyEnv !== null && pack !== 'tfl',
      keySet: keyEnv !== null,
      keyRejected: false,
      lastError: null,
      count: 3,
      message: '',
    };
  });
  assert.equal(rows.length, 38);
  const notes = packNotesFrom(rows);
  assert.equal(notes.length, 5);
  assert.deepEqual(
    notes.map((n) => n.keyEnv),
    [
      'GA511_API_KEY',
      'UDOT_API_KEY',
      'AZ511_API_KEY',
      'NEVADA_511_API_KEY',
      'LA511_API_KEY',
    ],
  );
  for (const note of notes) assert.equal(note.kind, 'key-missing', note.pack);
});
