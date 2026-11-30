// src/layers/cctv/cards.watchdog.test.mjs
// C5: a card picture that never settles frees its place after 20 s, so the
// pacer keeps fetching.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCards } from './cards.js';
import { createFrameSlot } from '../../data/cctvCards.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hadImage = Object.prototype.hasOwnProperty.call(globalThis, 'Image');
  const beforeImage = globalThis.Image;
  const hadDocument = Object.prototype.hasOwnProperty.call(
    globalThis,
    'document',
  );
  const beforeDocument = globalThis.document;
  const images = [];
  globalThis.Image = class {
    constructor() {
      images.push(this);
    }
    removeAttribute(name) {
      this.removed = name;
    }
  };
  t.after(() => {
    if (hadImage) globalThis.Image = beforeImage;
    else delete globalThis.Image;
    if (hadDocument) globalThis.document = beforeDocument;
    else delete globalThis.document;
  });
  const state = {
    _viewer: {},
    _cardFetchInFlightCount: 0,
    _cardFetchPendingIds: new Set(),
    _cardFetchImages: new Set(),
    _cardLastFetchAt: 0,
    _cardMinFetchSpacingMs: null,
    _cardFetchCount: 0,
    _cardFetchTimer: 0,
    _cardFetchMode: 'steady',
  };
  const cards = createCards({
    state,
    services: {},
    parts: { frames: { frameUrlFor: () => '/api/cctv/frame/c?ts=1' } },
    source: {},
  });
  const slot = createFrameSlot();
  const record = { camera: { id: 'c' } };
  return { state, cards, slot, record, images };
}

test('a card picture that never settles frees its place after 20 s', (t) => {
  const { state, cards, slot, record, images } = setup(t);
  cards.fetchCardFrame(record, slot, 300000);
  assert.equal(state._cardFetchInFlightCount, 1);
  assert.ok(state._cardFetchPendingIds.has('c'));
  t.mock.timers.tick(19_999);
  assert.equal(state._cardFetchInFlightCount, 1);
  assert.ok(state._cardFetchPendingIds.has('c'));
  t.mock.timers.tick(1);
  assert.equal(state._cardFetchInFlightCount, 0);
  assert.equal(state._cardFetchPendingIds.size, 0);
  assert.equal(slot.failCount, 1);
  assert.equal(slot.stamp, 0);
  assert.equal(images[0].onload, null);
  assert.equal(images[0].removed, 'src');
});

test('a load that arrives after the deadline changes nothing', (t) => {
  const { state, cards, slot, record, images } = setup(t);
  cards.fetchCardFrame(record, slot, 300000);
  const lateLoad = images[0].onload;
  t.mock.timers.tick(20_000);
  lateLoad();
  assert.equal(slot.stamp, 0);
  assert.equal(slot.failCount, 1);
  assert.equal(state._cardFetchInFlightCount, 0);
});

test('a picture that settles in time has no deadline left', (t) => {
  const { state, cards, slot, record, images } = setup(t);
  cards.fetchCardFrame(record, slot, 300000);
  t.mock.timers.tick(1000);
  images[0].onerror();
  assert.equal(state._cardFetchInFlightCount, 0);
  assert.equal(slot.failCount, 1);
  t.mock.timers.tick(60_000);
  assert.equal(slot.failCount, 1);
});

test('stopping the pacer or hiding the page leaves no late failure', (t) => {
  const { state, cards, slot, record } = setup(t);
  cards.fetchCardFrame(record, slot, 300000);
  cards.stopCardFrameLoop();
  t.mock.timers.tick(20_000);
  assert.equal(slot.failCount, 0);

  const second = createFrameSlot();
  cards.fetchCardFrame(record, second, 300000);
  globalThis.document = { hidden: true };
  cards.handleVisibilityChange();
  assert.equal(state._cardFetchInFlightCount, 0);
  t.mock.timers.tick(20_000);
  assert.equal(second.failCount, 0);
});

test('stopping the pacer or hiding the page clears the fetch deadlines', (t) => {
  const { cards, slot, record } = setup(t);
  const cleared = [];
  const realClear = globalThis.clearTimeout;
  globalThis.clearTimeout = (id) => {
    cleared.push(id);
    return realClear(id);
  };
  t.after(() => {
    globalThis.clearTimeout = realClear;
  });
  cards.fetchCardFrame(record, slot, 300000);
  cards.stopCardFrameLoop();
  assert.equal(cleared.length >= 1, true);

  const before = cleared.length;
  cards.fetchCardFrame(record, createFrameSlot(), 300000);
  globalThis.document = { hidden: true };
  cards.handleVisibilityChange();
  assert.equal(cleared.length > before, true);
});
