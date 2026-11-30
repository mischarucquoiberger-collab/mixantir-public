// The live list fields added on 2026-11-29/30 have a declared default in
// state.js and are reset by destroy() with their neighbours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState } from './state.js';

const LIVE_LIST_DEFAULTS = {
  _liveLastReady: true,
  _prefetchInFlight: null,
  _listAnsweredAt: 0,
  _liveListReadFailed: false,
  _liveListStale: false,
  _liveRecheckCount: 0,
};

const overlays = {
  clearOverlaySource() {},
  hitTestWorldOverlay() {},
  setOverlayEntries() {},
  setOverlaySourceVisible() {},
};

test('every live list field is declared with its default', () => {
  const state = createState({ services: { overlays } });
  for (const [name, value] of Object.entries(LIVE_LIST_DEFAULTS)) {
    assert.ok(Object.hasOwn(state, name), `${name} is declared`);
    assert.equal(state[name], value, name);
  }
});
