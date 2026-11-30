import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isExplicitCatalogCap,
  resolveCatalogCap,
  thinKeyedPacks,
} from '../../server/providers/cctv/cap.js';
import {
  CCTV_KEYED_SLOTS_CEILING,
  CCTV_MAX_SOURCES_CEILING,
} from '../../server/providers/cctv/constants.js';

/** The thirteen camera key variables, removed so no real key can reach a test. */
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
const savedKeys = new Map();
test.before(() => {
  for (const name of KEY_NAMES) {
    savedKeys.set(name, process.env[name]);
    delete process.env[name];
  }
});
test.after(() => {
  for (const [name, value] of savedKeys) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** A pack of `count` rows with ids `<name>-<index>` (as in cctvKeyedCap.test.mjs). */
const pack = (name, count, extra = {}) => ({
  name,
  sources: Array.from({ length: count }, (_, index) => ({
    id: `${name}-${index}`,
  })),
  ...extra,
});
const BIG = Number.MAX_SAFE_INTEGER;
const G = (name, count, reservedCount = BIG) =>
  pack(name, count, { growsCap: true, reservedCount });
const C = CCTV_KEYED_SLOTS_CEILING;
const M = CCTV_MAX_SOURCES_CEILING;

const lengths = (result) => result.packs.map((p) => p.sources.length);
const ids = (p) => p.sources.map((s) => s.id);
const range = (name, from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${name}-${from + i}`);

test('freed places shrink the default cap, never an explicit one', () => {
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 1134, freedSlots: 1100 }),
    7384,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 3, freedSlots: 2 }),
    7351,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 7568, freedSlots: 1100 }),
    13818,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: C + 1134, freedSlots: 1100 }),
    7350 + C,
  );
  assert.equal(
    resolveCatalogCap('999999', { extraSlots: C + 1134, freedSlots: 1100 }),
    M + C,
  );
  assert.equal(
    resolveCatalogCap('7350', { extraSlots: 4252, freedSlots: 1100 }),
    7350,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 500, freedSlots: 99999 }),
    4500,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 10, freedSlots: -3 }),
    7360,
  );
  assert.equal(
    resolveCatalogCap(undefined, { extraSlots: 10, freedSlots: NaN }),
    7360,
  );
  assert.equal(resolveCatalogCap('nonsense', { extraSlots: 10 }), 7360);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: 4252 }), 11602);
  assert.equal(resolveCatalogCap('999999', { extraSlots: 4252 }), M + 4252);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: 99999 }), 7350 + C);
  assert.equal(resolveCatalogCap(undefined, { extraSlots: -5 }), 7350);
  assert.equal(resolveCatalogCap('999999'), M);
});

test('an explicit total is a number, anything else counts as unset', () => {
  for (const raw of [undefined, '', 'nonsense'])
    assert.equal(isExplicitCatalogCap(raw), false, String(raw));
  for (const raw of ['100', '0', 100, ' '])
    assert.equal(isExplicitCatalogCap(raw), true, String(raw));
  assert.equal(resolveCatalogCap(' '), 8);
});

test('under the limit nothing is cut', () => {
  const packs = [G('a', 100), G('b', 50), G('c', 70, 40)];
  const result = thinKeyedPacks(packs, { ceiling: 190 });
  assert.equal(result.packs, packs);
  assert.deepEqual(result.thinned, []);
  assert.equal(result.wanted, 190);
  assert.equal(result.served, 190);
});

test('over the limit earlier packs keep their cameras', () => {
  const packs = [G('a', 100), G('b', 50), G('c', 70, 40)];
  const result = thinKeyedPacks(packs, { ceiling: 120 });
  assert.deepEqual(lengths(result), [100, 20, 30]);
  assert.deepEqual(result.thinned, [
    { pack: 'b', wanted: 50, kept: 20 },
    { pack: 'c', wanted: 40, kept: 0 },
  ]);
  assert.equal(result.wanted, 190);
  assert.equal(result.served, 120);
  assert.deepEqual(ids(result.packs[1]), range('b', 0, 19));
  assert.deepEqual(ids(result.packs[2]), range('c', 0, 29));
  assert.equal(result.packs[2].reservedCount, 0);
  assert.equal(result.packs[0], packs[0]);
  assert.notEqual(result.packs, packs);
  // The input packs are not changed.
  assert.deepEqual(
    packs.map((p) => p.sources.length),
    [100, 50, 70],
  );
  assert.equal(packs[2].reservedCount, 40);

  assert.deepEqual(
    lengths(thinKeyedPacks(packs, { ceiling: 125 })),
    [100, 25, 30],
  );
  const none = thinKeyedPacks(packs, { ceiling: 0 });
  assert.deepEqual(lengths(none), [0, 0, 30]);
  assert.equal(none.thinned.length, 3);
  assert.equal(none.served, 0);
});

test('the priority list beats table order', () => {
  const packs = [
    G('zeta', 100),
    G('georgia', 40),
    G('idaho', 30),
    G('tfl', 70, 40),
  ];
  const hundred = thinKeyedPacks(packs, { ceiling: 100 });
  assert.deepEqual(lengths(hundred), [0, 30, 30, 70]);
  assert.deepEqual(hundred.thinned, [
    { pack: 'georgia', wanted: 40, kept: 30 },
    { pack: 'zeta', wanted: 100, kept: 0 },
  ]);
  assert.equal(hundred.wanted, 210);
  assert.equal(hundred.served, 100);

  const sixty = thinKeyedPacks(packs, { ceiling: 60 });
  assert.deepEqual(lengths(sixty), [0, 0, 20, 70]);
  assert.deepEqual(sixty.thinned, [
    { pack: 'idaho', wanted: 30, kept: 20 },
    { pack: 'georgia', wanted: 40, kept: 0 },
    { pack: 'zeta', wanted: 100, kept: 0 },
  ]);

  const thirty = thinKeyedPacks(packs, { ceiling: 30 });
  assert.deepEqual(lengths(thirty), [0, 0, 0, 60]);
  assert.equal(thirty.packs[3].reservedCount, 30);
  assert.equal(thirty.packs[3].sources.at(-1).id, 'tfl-59');
  assert.deepEqual(thirty.thinned[0], { pack: 'tfl', wanted: 40, kept: 30 });

  assert.deepEqual(
    lengths(thinKeyedPacks(packs, { ceiling: 100, priority: ['zeta'] })),
    [100, 0, 0, 30],
  );
});

test('exempt ids are never counted and never cut', () => {
  const georgia = G('georgia', 100);
  const oregon = {
    name: 'oregon',
    growsCap: true,
    reservedCount: BIG,
    sources: Array.from({ length: 30 }, (_, i) => ({
      id: i % 6 === 5 ? `new-${i}` : `tw-${i}`,
    })),
  };
  const twins = oregon.sources
    .map((s) => s.id)
    .filter((id) => id.startsWith('tw-'));
  assert.equal(twins.length, 25);
  const exempt = new Map([['oregon', new Set(twins)]]);

  const three = thinKeyedPacks([georgia, oregon], { ceiling: 3, exempt });
  assert.equal(three.wanted, 105);
  assert.equal(three.served, 3);
  assert.deepEqual(three.thinned, [
    { pack: 'oregon', wanted: 30, kept: 28 },
    { pack: 'georgia', wanted: 100, kept: 0 },
  ]);
  const kept = ids(three.packs[1]);
  assert.deepEqual(
    kept,
    oregon.sources
      .map((s) => s.id)
      .filter(
        (id) =>
          id.startsWith('tw-') || ['new-5', 'new-11', 'new-17'].includes(id),
      ),
  );

  const fifty = thinKeyedPacks([georgia, oregon], { ceiling: 50, exempt });
  assert.deepEqual(lengths(fifty), [45, 30]);
  assert.deepEqual(fifty.thinned, [{ pack: 'georgia', wanted: 100, kept: 45 }]);
});

test('packs that are not keyed, lost ids and odd input', () => {
  const keyless = pack('austin', 250);
  const quebec = pack('quebec', 1120, { reservedCount: 1120 });
  const keyed = G('ohio', 500);
  for (const ceiling of [0, 10, 1000]) {
    const result = thinKeyedPacks([keyless, quebec, keyed], { ceiling });
    assert.equal(result.packs[0], keyless);
    assert.equal(result.packs[1], quebec);
  }

  const a = G('a', 10);
  const file = { name: 'file', sources: [{ id: 'a-0' }, { id: 'a-1' }] };
  const eight = thinKeyedPacks([a, file], { ceiling: 8 });
  assert.equal(eight.wanted, 8);
  assert.deepEqual(eight.thinned, []);
  const five = thinKeyedPacks([a, file], { ceiling: 5 });
  assert.deepEqual(five.thinned, [{ pack: 'a', wanted: 8, kept: 5 }]);
  assert.deepEqual(ids(five.packs[0]), range('a', 0, 6));
  assert.equal(five.packs[1], file);

  const packs = [G('x', 100), G('y', 100)];
  const unlimited = thinKeyedPacks(packs, { ceiling: Infinity });
  assert.equal(unlimited.packs, packs);
  assert.deepEqual(unlimited.thinned, []);
  assert.equal(unlimited.served, 200);

  const noEntry = thinKeyedPacks(packs, {
    ceiling: 150,
    exempt: new Map([['other', new Set(['x-0'])]]),
  });
  assert.deepEqual(lengths(noEntry), [100, 50]);
  assert.deepEqual(noEntry.thinned, [{ pack: 'y', wanted: 100, kept: 50 }]);
});

test('the default limit is the one constant', () => {
  const result = thinKeyedPacks([G('a', C + 5)]);
  assert.equal(result.packs.length, 1);
  assert.equal(result.packs[0].sources.length, C);
  assert.deepEqual(result.thinned, [{ pack: 'a', wanted: C + 5, kept: C }]);
  assert.equal(result.served, C);
});
