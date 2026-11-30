import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window ||= globalThis;
globalThis.CustomEvent ||= class CustomEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
};
globalThis.dispatchEvent ||= () => true;

const { registerEntityContext } = await import('./contextStore.js');
const { registerPickOwner, unregisterPickOwner, findPickOwner } = await import('./pickRegistry.js');
const { resolvePickedContext, pickedKindForLayer } = await import('./pickedContext.js');

function manager({ enabled = new Set(['flights', 'local-datacenters']), modules = {} } = {}) {
  return {
    isEnabled: (id) => enabled.has(id),
    layers: new Map(Object.entries(modules).map(([id, module]) => [id, { name: id, module }])),
  };
}

test('an aircraft billboard resolves through its pick owner to a live label', () => {
  registerPickOwner('flights', (id) => id === 'a1b2c3');
  const dataManager = manager({
    modules: {
      flights: {
        findByQuery: (q) => (q === 'a1b2c3' ? { icao24: 'a1b2c3', callsign: 'UPS793', latitude: 30.2, longitude: -97.7, altitudeM: 9000 } : null),
      },
    },
  });
  const picked = { set: 'flights:1', id: 'a1b2c3', surface: false };
  assert.equal(findPickOwner('a1b2c3'), 'flights');
  assert.deepEqual(resolvePickedContext(picked, { dataManager }), {
    layerId: 'flights',
    id: 'a1b2c3',
    label: 'UPS793',
    kind: 'aircraft',
    lat: 30.2,
    lon: -97.7,
    altitudeM: 9000,
  });
  unregisterPickOwner('flights');
});

test('a draw-set item resolves through the context record its meta carries', () => {
  const carrier = { show: true };
  registerEntityContext(carrier, {
    id: 'local-datacenters:8',
    layerId: 'local-datacenters',
    label: 'Data Center 8',
    latitude: 30.3,
    longitude: -97.5,
  });
  // A draw-set item's hit carries the item's meta as it was given.
  const picked = { set: 'local-datacenters#1:fills', id: '8', meta: carrier, surface: false };
  assert.deepEqual(resolvePickedContext(picked, { dataManager: manager() }), {
    layerId: 'local-datacenters',
    id: 'local-datacenters:8',
    label: 'Data Center 8',
    kind: 'feature',
    lat: 30.3,
    lon: -97.5,
  });
  // Hidden, it is not what the user points at.
  carrier.show = false;
  assert.equal(resolvePickedContext(picked, { dataManager: manager() }), null);
});

test('something drawn outside the draw port resolves through its pick owner', () => {
  registerPickOwner('flights', (id) => id === 'z9');
  const out = resolvePickedContext({ set: '', id: 'z9', surface: false }, { dataManager: manager() });
  assert.equal(out?.layerId, 'flights');
  assert.equal(out?.id, 'z9');
  unregisterPickOwner('flights');
});

test('a part of an item drawn in parts resolves as the id its parts pick as', () => {
  registerPickOwner('flights', (id) => String(id).startsWith('seq:'));
  const out = resolvePickedContext(
    { set: 'lines:1', id: 'seq:42#2', meta: { pick: 'seq:42' }, surface: false },
    { dataManager: manager() },
  );
  assert.equal(out?.id, 'seq:42', 'never the part’s own #n id');
  unregisterPickOwner('flights');
});

test('disabled layers, trails and empty picks never resolve', () => {
  registerPickOwner('military', (id) => id === 'm1');
  const hit = (id) => ({ set: 'x:1', id, surface: false });
  assert.equal(resolvePickedContext(hit('m1'), { dataManager: manager() }), null, 'military is disabled');
  unregisterPickOwner('military');
  assert.equal(resolvePickedContext(hit('gev-trail:1'), { dataManager: manager() }), null);
  assert.equal(resolvePickedContext(null), null);
  assert.equal(resolvePickedContext({ set: '', id: '', surface: true }), null);
  assert.equal(resolvePickedContext(hit('unknown'), { dataManager: manager() }), null);
  assert.equal(pickedKindForLayer('ais-live-vessels'), 'vessel');
});

// A camera drawn in parts (its icon, four frustum lines, the cap and the
// picture plane): the layer's pick owner claims every part, and the layer
// names the camera a part belongs to (`pickedItemId`). Lane c, 2026-11-23.
function cameraLayer({ asked = [], pickedItemId } = {}) {
  const parts = new Map([
    ['cctv-tfl-1-ray-br', 'tfl-1'],
    ['cctv-tfl-1-cap', 'tfl-1'],
    ['cctv-tfl-1-plane', 'tfl-1'],
  ]);
  registerPickOwner(
    'cctv',
    (id) => id === 'tfl-1' || parts.has(id) || id === 'cctv-gizmo-ring',
  );
  return manager({
    enabled: new Set(['flights', 'cctv']),
    modules: {
      cctv: {
        pickedItemId:
          pickedItemId ||
          ((id) => {
            asked.push(id);
            return parts.get(id) ?? null;
          }),
      },
      flights: {
        findByQuery: (q) =>
          q === 'a1b2c3' ? { icao24: 'a1b2c3', callsign: 'UPS793' } : null,
      },
    },
  });
}

test('a part of a camera’s drawing resolves as the camera, as a click on its icon does', () => {
  const dataManager = cameraLayer();
  try {
    const icon = resolvePickedContext(
      { set: 'cctv:1:icons', id: 'tfl-1', surface: false },
      { dataManager },
    );
    assert.equal(icon?.id, 'tfl-1');
    for (const [set, id] of [
      ['cctv:1:coverage', 'cctv-tfl-1-ray-br'],
      ['cctv:1:coverage', 'cctv-tfl-1-cap'],
      ['cctv:1:plane', 'cctv-tfl-1-plane'],
    ]) {
      const part = resolvePickedContext(
        { set, id, meta: { cameraId: 'tfl-1' }, surface: false },
        { dataManager },
      );
      assert.deepEqual(part, icon, `${id} names the camera`);
    }
  } finally {
    unregisterPickOwner('cctv');
  }
});

test('ids of other families pass through untouched; the layer is asked only for its own parts', () => {
  const asked = [];
  const dataManager = cameraLayer({ asked });
  try {
    // The camera's own icon, and a part the layer names no camera for.
    assert.deepEqual(
      resolvePickedContext(
        { set: 'cctv:1:icons', id: 'tfl-1', surface: false },
        { dataManager },
      ),
      {
        layerId: 'cctv',
        id: 'tfl-1',
        label: 'cctv',
        kind: 'feature',
        lat: null,
        lon: null,
        altitudeM: null,
      },
    );
    assert.equal(
      resolvePickedContext(
        { set: 'gizmo:1', id: 'cctv-gizmo-ring', surface: false },
        { dataManager },
      )?.id,
      'cctv-gizmo-ring',
    );
    assert.deepEqual(asked, ['tfl-1', 'cctv-gizmo-ring']);
    asked.length = 0;
    // Another layer's item, empty globe, nothing, an unowned id.
    registerPickOwner('flights', (id) => id === 'a1b2c3');
    assert.deepEqual(
      resolvePickedContext(
        { set: 'flights:1', id: 'a1b2c3', surface: false },
        { dataManager },
      ),
      {
        layerId: 'flights',
        id: 'a1b2c3',
        label: 'UPS793',
        kind: 'aircraft',
        lat: null,
        lon: null,
        altitudeM: null,
      },
    );
    unregisterPickOwner('flights');
    assert.equal(
      resolvePickedContext(
        { set: '', id: null, surface: true },
        { dataManager },
      ),
      null,
    );
    assert.equal(resolvePickedContext(null, { dataManager }), null);
    assert.equal(
      resolvePickedContext(
        { set: 'x:1', id: 'unknown', surface: false },
        { dataManager },
      ),
      null,
    );
    // A part that already names the id it picks as (Street Level).
    assert.equal(
      resolvePickedContext(
        {
          set: 'cctv:1:coverage',
          id: 'cctv-tfl-1-cap',
          meta: { pick: 'tfl-1' },
          surface: false,
        },
        { dataManager },
      )?.id,
      'tfl-1',
    );
    assert.deepEqual(asked, [], 'only an owned part of the layer is asked');
  } finally {
    unregisterPickOwner('cctv');
    unregisterPickOwner('flights');
  }
});

test('a part keeps its own id when its layer names nothing usable, or is off', () => {
  const part = { set: 'cctv:1:coverage', id: 'cctv-tfl-1-cap', surface: false };
  try {
    for (const pickedItemId of [
      () => {
        throw new Error('layer going away');
      },
      () => 'cctv-tfl-1-cap',
      () => '',
      () => 42,
      // An id another layer owns: the click stays in the camera layer.
      () => 'a1b2c3',
    ]) {
      const dataManager = cameraLayer({ pickedItemId });
      registerPickOwner('flights', (id) => id === 'a1b2c3');
      assert.equal(
        resolvePickedContext(part, { dataManager })?.id,
        'cctv-tfl-1-cap',
      );
      unregisterPickOwner('flights');
      unregisterPickOwner('cctv');
    }
    // A layer that is off is not asked and resolves nothing.
    const asked = [];
    const dataManager = cameraLayer({ asked });
    dataManager.isEnabled = (id) => id === 'flights';
    assert.equal(resolvePickedContext(part, { dataManager }), null);
    assert.deepEqual(asked, []);
  } finally {
    unregisterPickOwner('cctv');
    unregisterPickOwner('flights');
  }
});
