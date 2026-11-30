import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateSourceCap,
  countGrowingReservedSlots,
  resolveCatalogCap,
} from '../../server/providers/cctv/cap.js';
import {
  CCTV_KEYED_SLOTS_CEILING,
  CCTV_MAX_SOURCES_CEILING,
  DEFAULT_CCTV_MAX_SOURCES,
} from '../../server/providers/cctv/constants.js';

const BIG = Number.MAX_SAFE_INTEGER;
const GROWING = new Set(['tfl', 'ontario', 'ottawa', 'ohio', 'wsdot']);

/** A pack of `count` rows with ids `<name>-<index>`. */
const pack = (name, count, extra = {}) => ({
  name,
  sources: Array.from({ length: count }, (_, index) => ({
    id: `${name}-${index}`,
  })),
  ...extra,
});

/** The pack of an id `<pack>-<index>`. */
const packOf = (id) => id.slice(0, id.lastIndexOf('-'));

/** The default catalog's packs in table order; `keyed` adds today's keyed sizes. */
function defaultFixture({ keyed = false, ottawa = 250 } = {}) {
  const grow = (count, reservedCount) =>
    keyed ? [count, { growsCap: true, reservedCount }] : [0, {}];
  const [tflCount, tflExtra] = keyed
    ? [810, { growsCap: true, reservedCount: 560 }]
    : [250, {}];
  const [wsdotCount, wsdotExtra] = keyed
    ? [1635, { growsCap: true, reservedCount: 1385 }]
    : [250, {}];
  return [
    pack('austin', 250),
    pack('caltrans', 300),
    pack('tfl', tflCount, tflExtra),
    pack('ontario', ...grow(936, BIG)),
    pack('fintraffic', 300),
    pack('drivebc', 250),
    pack('ottawa', ...grow(ottawa, BIG)),
    pack('txdot', 500),
    pack('tallinn', 255),
    pack('tarktee', 179),
    pack('warendorf', 1),
    pack('nsw', 249),
    pack('calgary', 220),
    pack('catalonia', 36),
    pack('iceland', 250),
    pack('hk', 1013),
    pack('deldot', 300),
    pack('kingcounty', 58),
    pack('wsdot', wsdotCount, wsdotExtra),
    pack('vegvesen', 884),
    pack('nyc', 0),
    pack('toronto', 336),
    pack('lithuania', 0),
    pack('florida', 0),
    pack('taiwan', 600),
    pack('houston', 0),
    pack('quebec', 1120, { reservedCount: 1120 }),
    pack('world-cameras', 2230, { reservedCount: 2230 }),
    pack('a22', 13),
    pack('ohio', ...grow(1121, BIG)),
  ];
}

/** Allocate with the default cap grown by the packs' own extra slots. */
function allocateGrown(packs) {
  const cap = resolveCatalogCap(undefined, {
    extraSlots: countGrowingReservedSlots(packs),
  });
  return { cap, ...allocateSourceCap(packs, cap) };
}

const kept = (allocation, name) =>
  allocation.packs.find((entry) => entry.name === name).kept;
const keptIds = (allocation, name) =>
  allocation.sources
    .filter((source) => packOf(source.id) === name)
    .map((source) => source.id);

test('the cap grows by the extra slots only when CCTV_MAX_SOURCES is unset', () => {
  assert.equal(CCTV_KEYED_SLOTS_CEILING, 16000);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: 4252 }), 11602);
  assert.equal(resolveCatalogCap('999999', { extraSlots: 4252 }), 12252);
  assert.equal(resolveCatalogCap('7350', { extraSlots: 4252 }), 7350);
  assert.equal(resolveCatalogCap('9', { extraSlots: 4252 }), 9);
  assert.equal(resolveCatalogCap('nonsense', { extraSlots: 10 }), 7360);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: -5 }), 7350);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: 99999 }), 23350);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: Infinity }), 7350);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: NaN }), 7350);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: 10.9 }), 7360);
  assert.equal(resolveCatalogCap(undefined), DEFAULT_CCTV_MAX_SOURCES);
  assert.equal(resolveCatalogCap('999999'), CCTV_MAX_SOURCES_CEILING);
});

test('only growing packs count, by the rows they win', () => {
  assert.equal(
    countGrowingReservedSlots([
      pack('a', 5, { growsCap: true, reservedCount: 3 }),
    ]),
    3,
  );
  assert.equal(
    countGrowingReservedSlots([
      pack('b', 2, { growsCap: true, reservedCount: BIG }),
    ]),
    2,
  );
  assert.equal(
    countGrowingReservedSlots([pack('quebec', 1120, { reservedCount: 1120 })]),
    0,
  );
  const shadowed = {
    name: 'g',
    growsCap: true,
    reservedCount: 3,
    sources: [{ id: 'x' }, { id: 'y' }, { id: 'z' }],
  };
  const override = { name: 'env', sources: [{ id: 'x' }] };
  assert.equal(countGrowingReservedSlots([shadowed, override]), 2);
  assert.equal(
    countGrowingReservedSlots([
      pack('a', 5, { growsCap: true, reservedCount: 3 }),
      pack('b', 2, { growsCap: true, reservedCount: BIG }),
      pack('c', 4, { growsCap: true, reservedCount: -7 }),
      pack('d', 4, { growsCap: true }),
      { name: 'e', growsCap: true, reservedCount: 2, sources: [null, {}] },
    ]),
    5,
  );
  assert.equal(countGrowingReservedSlots([]), 0);
});

test('with the default cap every keyless pack keeps exactly its rows and order when keyed packs are added', () => {
  const keyless = defaultFixture();
  const keyed = defaultFixture({ keyed: true });
  assert.equal(countGrowingReservedSlots(keyless), 0);
  assert.equal(countGrowingReservedSlots(keyed), 4252);
  const base = allocateGrown(keyless);
  const grown = allocateGrown(keyed);
  assert.equal(base.cap, 7350);
  assert.equal(base.sources.length, 7350);
  assert.equal(grown.cap, 11602);
  assert.equal(grown.sources.length, 11602);

  for (const entry of keyless) {
    if (GROWING.has(entry.name)) continue;
    assert.deepEqual(
      keptIds(grown, entry.name),
      keptIds(base, entry.name),
      entry.name,
    );
  }
  const others = (allocation) =>
    allocation.sources
      .map((source) => source.id)
      .filter((id) => !GROWING.has(packOf(id)));
  assert.deepEqual(others(grown), others(base));
  assert.equal(base.sources[0].id, 'austin-0');
  assert.equal(grown.sources[0].id, 'austin-0');

  assert.equal(kept(grown, 'ontario'), 936);
  assert.equal(kept(grown, 'ottawa'), 250);
  assert.equal(kept(grown, 'ohio'), 1121);
  assert.equal(kept(base, 'wsdot'), 233);
  assert.equal(kept(grown, 'wsdot'), 1618);
  assert.equal(kept(base, 'tfl'), 233);
  assert.equal(kept(grown, 'tfl'), 793);
  for (const name of ['tfl', 'wsdot']) {
    const withKey = new Set(keptIds(grown, name));
    for (const id of keptIds(base, name))
      assert.ok(withKey.has(id), `${id} must stay with a key`);
  }
});

test('with the four keys of today the catalog holds 11,352 cameras', () => {
  const keyed = defaultFixture({ keyed: true, ottawa: 0 });
  assert.equal(countGrowingReservedSlots(keyed), 4002);
  const grown = allocateGrown(keyed);
  assert.equal(grown.cap, 11352);
  assert.equal(grown.sources.length, 11352);
});

test('not growing the cap would shrink keyless packs', () => {
  const allocation = allocateSourceCap(defaultFixture({ keyed: true }), 7350);
  assert.equal(kept(allocation, 'hk'), 186);
  assert.equal(kept(allocation, 'quebec'), 702);
  assert.equal(kept(allocateGrown(defaultFixture()), 'hk'), 233);
});

test('the figure must be what a pack is actually served', () => {
  const packs = defaultFixture().map((entry) =>
    entry.name === 'ohio'
      ? pack('ohio', 1121, { growsCap: true, reservedCount: 1500 })
      : entry,
  );
  assert.equal(countGrowingReservedSlots(packs), 1121);
  const nominal = allocateSourceCap(packs, 7350 + 1500);
  assert.equal(kept(nominal, 'hk'), 265);
  assert.notEqual(kept(nominal, 'hk'), 233);
  const effective = allocateSourceCap(
    packs,
    7350 + countGrowingReservedSlots(packs),
  );
  assert.equal(kept(effective, 'hk'), 233);
});

test('the rule holds for other shapes', () => {
  // Seeded linear congruential generator: the same fixtures on every run.
  let seed = 12345;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const between = (low, high) => low + Math.floor(random() * (high - low + 1));

  for (let fixture = 0; fixture < 200; fixture += 1) {
    const keyless = [];
    const keyed = [];
    const count = between(5, 25);
    for (let index = 0; index < count; index += 1) {
      const entry = pack(`p${index}`, between(0, 2000));
      keyless.push(entry);
      keyed.push(entry);
    }
    const quebec = pack('quebec', between(0, 1120), { reservedCount: 1120 });
    const world = pack('world-cameras', between(0, 2230), {
      reservedCount: 2230,
    });
    keyless.push(quebec, world);
    keyed.push(quebec, world);

    const growing = [];
    const growingCount = between(1, 5);
    for (let index = 0; index < growingCount; index += 1) {
      const shared = random() < 0.3 ? 0 : between(0, 400);
      const reserved = between(0, 2000);
      const position = between(0, keyless.length);
      const name = `g${index}`;
      const full = pack(name, shared + reserved, {
        growsCap: true,
        reservedCount: shared === 0 ? BIG : reserved,
      });
      keyless.splice(position, 0, {
        name,
        sources: full.sources.slice(0, shared),
      });
      keyed.splice(position, 0, full);
      growing.push({ name, reserved });
    }

    const base = allocateSourceCap(keyless, 7350);
    const grown = allocateSourceCap(
      keyed,
      7350 + countGrowingReservedSlots(keyed),
    );
    const names = new Set(growing.map((entry) => entry.name));
    const others = (allocation) =>
      allocation.sources
        .map((source) => source.id)
        .filter((id) => !names.has(packOf(id)));
    assert.deepEqual(others(grown), others(base), `fixture ${fixture}`);
    for (const { name, reserved } of growing)
      assert.equal(
        kept(grown, name),
        reserved + kept(base, name),
        `fixture ${fixture}, pack ${name}`,
      );
  }
});
