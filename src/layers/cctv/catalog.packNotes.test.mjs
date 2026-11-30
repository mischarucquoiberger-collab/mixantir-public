import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalog, packNotesFrom } from './catalog.js';
import { createPresentation } from './presentation.js';

// Variable names only: no key value appears anywhere in these fixtures.
const ottawa = Object.freeze({
  pack: 'ottawa',
  title: 'Ottawa',
  state: 'key-missing',
  keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
  keyRequired: true,
  keySet: false,
  keyRejected: false,
});

test('a pack without its key and packs whose key was refused are noted', () => {
  const rows = [
    ottawa,
    {
      pack: 'ohio',
      title: 'Ohio (OHGO)',
      state: 'error',
      keyEnv: 'OHGO_API_KEY',
      keySet: true,
      keyRejected: true,
      lastError: 'http-401',
    },
    {
      pack: 'wsdot',
      title: 'Washington State',
      state: 'ok',
      keyEnv: 'WSDOT_API_KEY',
      keySet: true,
      keyRejected: true,
      lastError: 'http-400',
    },
    {
      pack: 'ontario',
      title: 'Ontario 511',
      state: 'stale',
      keyEnv: 'ONTARIO_511_API_KEY',
      keySet: true,
      keyRejected: true,
      lastError: 'http-400',
    },
    {
      pack: 'tfl',
      title: 'London (TfL)',
      state: 'ok',
      keyEnv: 'TFL_APP_KEY',
      keySet: false,
      keyRejected: false,
    },
    {
      pack: 'nyc',
      state: 'opt-in',
      keyEnv: null,
      keySet: null,
      keyRejected: false,
    },
    {
      pack: 'tarktee',
      state: 'loading',
      keyEnv: null,
      keyRejected: false,
      lastError: 'timeout',
    },
  ];
  assert.deepEqual(packNotesFrom(rows), [
    {
      pack: 'ottawa',
      title: 'Ottawa',
      kind: 'key-missing',
      keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
    },
    {
      pack: 'ohio',
      title: 'Ohio (OHGO)',
      kind: 'key-rejected',
      keyEnv: 'OHGO_API_KEY',
    },
    {
      pack: 'wsdot',
      title: 'Washington State',
      kind: 'key-rejected',
      keyEnv: 'WSDOT_API_KEY',
    },
    {
      pack: 'ontario',
      title: 'Ontario 511',
      kind: 'key-rejected',
      keyEnv: 'ONTARIO_511_API_KEY',
    },
  ]);
});

test('a keyed pack that failed for another reason is not blamed on its key', () => {
  const row = {
    pack: 'ohio',
    state: 'error',
    keyEnv: 'OHGO_API_KEY',
    keySet: true,
    keyRejected: false,
    lastError: 'http-503',
  };
  assert.deepEqual(packNotesFrom([row]), []);
  assert.deepEqual(packNotesFrom([{ ...row, lastError: 'http-401' }]), []);
});

test('a server that sends no keyRejected is read by its error', () => {
  const row = {
    pack: 'ohio',
    title: 'Ohio (OHGO)',
    state: 'error',
    keyEnv: 'OHGO_API_KEY',
    keySet: true,
    lastError: 'http-401',
  };
  const notes = packNotesFrom([row]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'key-rejected');
  assert.deepEqual(packNotesFrom([{ ...row, lastError: 'http-503' }]), []);
  assert.deepEqual(
    packNotesFrom([{ ...row, state: 'ok', lastError: 'http-401' }]),
    [],
  );
});

test('odd rows are ignored', () => {
  assert.deepEqual(packNotesFrom(undefined), []);
  assert.deepEqual(packNotesFrom('x'), []);
  assert.deepEqual(packNotesFrom([null, 5, {}]), []);
  assert.deepEqual(packNotesFrom([{ ...ottawa, keyEnv: 'has space' }]), []);
  assert.deepEqual(packNotesFrom([{ ...ottawa, keyEnv: 'lower_case' }]), []);
  assert.deepEqual(packNotesFrom([{ ...ottawa, pack: 'Bad Pack' }]), []);
  const long = 'T'.repeat(60);
  assert.equal(packNotesFrom([{ ...ottawa, title: long }])[0].title.length, 40);
  const untitled = { ...ottawa };
  delete untitled.title;
  assert.equal(packNotesFrom([untitled])[0].title, 'ottawa');
  const many = Array.from({ length: 20 }, (_, i) => ({
    ...ottawa,
    pack: `pack-${i}`,
  }));
  assert.equal(packNotesFrom(many).length, 16);
});

test('the result is frozen', () => {
  const result = packNotesFrom([ottawa]);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result[0]));
  assert.ok(Object.isFrozen(packNotesFrom(undefined)));
});

test('the layer keeps the notes of a good list', async () => {
  const state = {
    _sourceAbort: new AbortController(),
    _packNotes: Object.freeze([]),
  };
  let answer = { sources: [{ id: 'x' }], packs: [ottawa] };
  const catalog = createCatalog({
    state,
    services: { locations: { CITY_POIS: {} } },
    parts: {},
    source: { getCatalog: async () => answer },
  });
  assert.deepEqual(await catalog.loadCameraSources(), [{ id: 'x' }]);
  assert.equal(state._packNotes.length, 1);
  assert.equal(state._packNotes[0].kind, 'key-missing');
  answer = { sources: [{ id: 'x' }] };
  await catalog.loadCameraSources();
  assert.deepEqual(state._packNotes, []);
});

test('the UI state carries the pack notes', () => {
  const notes = packNotesFrom([ottawa]);
  const state = {
    _enabled: false,
    _records: [],
    _pickerRecords: [],
    _cardIds: new Set(),
    _coverageMode: 'on',
    _healthById: new Map(),
    _packNotes: notes,
  };
  const presentation = createPresentation({
    state,
    services: {},
    parts: { selection: { getActiveRecord: () => null } },
    source: {},
  });
  assert.equal(presentation.uiState().packNotes, notes);
  delete state._packNotes;
  assert.deepEqual(presentation.uiState().packNotes, []);
});
