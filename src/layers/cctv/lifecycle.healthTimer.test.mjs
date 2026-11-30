import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { createHealth } from './health.js';
import { HEALTH_FOLLOW_UP_DELAY_MS } from './policy.js';

/** A part whose members are `own`'s, and any other a function that does
 *  nothing. */
const inert = (own = {}) =>
  new Proxy(own, {
    get: (target, name) => (name in target ? target[name] : () => {}),
  });

/** The real health part wired to a lifecycle whose other parts do nothing. */
function layerWithHealth() {
  const state = {
    _enabled: true,
    _activeCameraId: 'a',
    _healthFollowUpTimer: 0,
    _lastHealthSyncAt: 0,
    _healthById: new Map(),
    _sourceAbort: null,
    _listeners: new Set(),
    _records: [],
  };
  let reads = 0;
  const health = createHealth({
    state,
    source: {
      getHealth: async () => {
        reads += 1;
        return { cameras: [] };
      },
    },
  });
  const lifecycle = createLifecycle({
    state,
    services: {
      activation: {},
      picking: inert(),
      focus: {},
      render: inert(),
    },
    parts: {
      health,
      rendering: inert(),
      geometryQueue: inert(),
      geometry: inert(),
      cards: inert(),
      projection: inert(),
      presentation: inert(),
      navigation: inert(),
      drawSets: inert(),
    },
  });
  return { state, health, lifecycle, reads: () => reads };
}

test('destroy clears the pending health follow-up read', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { state, health, lifecycle, reads } = layerWithHealth();
  health.noteFrameSettled('a');
  assert.notEqual(state._healthFollowUpTimer, 0, 'a follow-up is pending');

  lifecycle.methods.destroy();
  assert.equal(state._healthFollowUpTimer, 0, 'the timer is let go');

  // A layer built again and switched on before the old delay ran out is
  // not read for by the old layer's timer.
  state._enabled = true;
  state._activeCameraId = 'a';
  t.mock.timers.tick(HEALTH_FOLLOW_UP_DELAY_MS * 2);
  assert.equal(reads(), 0);

  // The next settled picture asks again as before.
  health.noteFrameSettled('a');
  assert.notEqual(state._healthFollowUpTimer, 0);
  t.mock.timers.tick(HEALTH_FOLLOW_UP_DELAY_MS);
  assert.equal(reads(), 1);
});

test('a destroy with no follow-up pending leaves the timer field at 0', () => {
  const { state, lifecycle } = layerWithHealth();
  lifecycle.methods.destroy();
  assert.equal(state._healthFollowUpTimer, 0);
});
