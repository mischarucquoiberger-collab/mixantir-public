// Thinning (cap.js thinKeyedPacks), deduplication (supersede.js) and the
// real cap together, on the default catalog's pack sizes: keyed packs never
// change which cameras a keyless pack shows, later keyed packs give way when
// the keyed slots run out, and every saved Oregon camera is served exactly
// once, by the World pack or by the Oregon pack.
//
// Most tests pass the former ceiling of 8,000 in, so their figures pin the
// thinning rule and do not move when CCTV_KEYED_SLOTS_CEILING changes; one
// test uses the real limit (16,000 since 2026-11-21), at which every key fits.
//
// Run with: npm test   (node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateSourceCap,
  countGrowingReservedSlots,
  resolveCatalogCap,
  thinKeyedPacks,
} from '../../server/providers/cctv/cap.js';
import {
  applySupersedes,
  supersedeTwins,
} from '../../server/providers/cctv/supersede.js';
import { CCTV_KEYED_SLOTS_CEILING } from '../../server/providers/cctv/constants.js';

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

const BIG = Number.MAX_SAFE_INTEGER;
const KEYED = new Set([
  'tfl',
  'ontario',
  'ottawa',
  'wsdot',
  'ohio',
  'north-carolina',
  'idaho',
  'oregon',
  'georgia',
  'utah',
  'arizona',
  'nevada',
  'louisiana',
]);
const TABLE = [
  { name: 'world-cameras' },
  {
    name: 'oregon',
    supersedes: { pack: 'world-cameras', sourceKind: 'tripcheck-odot' },
  },
];
/** Index of the first saved Oregon row in the World pack (1,054 Japan rows first). */
const WORLD_OREGON_FROM = 1054;

/** A pack of `count` rows with ids `<name>-<index>` (as in cctvKeyedCap.test.mjs). */
const pack = (name, count, extra = {}) => ({
  name,
  sources: Array.from({ length: count }, (_, index) => ({
    id: `${name}-${index}`,
  })),
  ...extra,
});

/** The pack of an id `<pack>-<index>` (as in cctvKeyedCap.test.mjs). */
const packOf = (id) => id.slice(0, id.lastIndexOf('-'));

/**
 * The default catalog's packs in table order; `keyed` adds today's keyed
 * sizes (as in cctvKeyedCap.test.mjs). The World pack's rows carry their
 * kind: Japan below index 1054, saved Oregon cameras from 1054 on.
 */
function defaultFixture({ keyed = false, ottawa = 250 } = {}) {
  const grow = (count, reservedCount) =>
    keyed ? [count, { growsCap: true, reservedCount }] : [0, {}];
  const [tflCount, tflExtra] = keyed
    ? [810, { growsCap: true, reservedCount: 560 }]
    : [250, {}];
  const [wsdotCount, wsdotExtra] = keyed
    ? [1635, { growsCap: true, reservedCount: 1385 }]
    : [250, {}];
  const world = pack('world-cameras', 2230, { reservedCount: 2230 });
  world.sources.forEach((source, index) => {
    source.sourceKind =
      index < WORLD_OREGON_FROM ? 'mlit-river' : 'tripcheck-odot';
  });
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
    world,
    pack('a22', 13),
    pack('ohio', ...grow(1121, BIG)),
  ];
}

/** A keyed pack of `count` rows, all served from slots of its own. */
const keyedPack = (name, count) =>
  pack(name, count, { growsCap: true, reservedCount: BIG });

/**
 * The Oregon pack: `n` rows, `twins` of them carrying a saved World id
 * (`world-cameras-<1054 + j>`), the others new cameras `oregon-<k>`. Row i is
 * new when i % 33 === 32 or when the twins have run out, as long as fewer
 * than n - twins new cameras were placed.
 */
function oregonFixture(n, twins) {
  const sources = [];
  let j = 0;
  let k = 0;
  for (let i = 0; i < n; i += 1) {
    const wantsNew = i % 33 === 32 || j >= twins;
    if (wantsNew && k < n - twins) {
      sources.push({ id: `oregon-${k}`, sourceKind: 'tripcheck-odot' });
      k += 1;
    } else {
      sources.push({
        id: `world-cameras-${WORLD_OREGON_FROM + j}`,
        sourceKind: 'tripcheck-odot',
      });
      j += 1;
    }
  }
  return {
    name: 'oregon',
    sources,
    growsCap: true,
    reservedCount: BIG,
  };
}

/** Today's eight keys: the five keyed packs of last night, North Carolina, Idaho, Oregon. */
const todaysPacks = () => [
  ...defaultFixture({ keyed: true }),
  keyedPack('north-carolina', 1245),
  keyedPack('idaho', 937),
  oregonFixture(1134, 1100),
];
/** Every key: the five waiting states too. */
const everyKeyPacks = () => [
  ...defaultFixture({ keyed: true }),
  keyedPack('north-carolina', 1245),
  keyedPack('idaho', 937),
  keyedPack('georgia', 4000),
  keyedPack('utah', 2090),
  keyedPack('arizona', 678),
  keyedPack('nevada', 650),
  keyedPack('louisiana', 490),
  oregonFixture(1134, 1100),
];

/** The catalog's steps: thinning, deduplication, the cap, the allocation. */
function settle(packs, ceiling = 8000) {
  const slots = thinKeyedPacks(packs, {
    ceiling,
    exempt: supersedeTwins(TABLE, packs),
  });
  const deduped = applySupersedes(TABLE, slots.packs);
  const cap = resolveCatalogCap(undefined, {
    extraSlots: countGrowingReservedSlots(deduped.packs),
    freedSlots: deduped.freed,
  });
  return {
    slots,
    deduped,
    cap,
    allocation: allocateSourceCap(deduped.packs, cap),
  };
}

/** pack name -> rows kept by an allocation. */
const keptOf = (allocation) =>
  Object.fromEntries(allocation.packs.map((p) => [p.name, p.kept]));

/** The keyless catalog. */
const base = () => allocateSourceCap(defaultFixture(), 7350);

/**
 * "Parity holds": (i) the served ids of every pack that is neither keyed nor
 * World equal the keyless catalog's, in order; (ii) the 2,230 World ids are
 * each served exactly once, by the World pack or by the Oregon pack, and
 * those the World pack serves keep their order; (iii) every London and
 * Washington id of the keyless catalog is served.
 */
function assertParity(packs, allocation) {
  const owner = new Map();
  for (const p of packs)
    for (const source of p.sources) owner.set(source, p.name);
  const keyless = base().sources.map((source) => source.id);
  const plain = (id) =>
    !KEYED.has(packOf(id)) && packOf(id) !== 'world-cameras';
  const served = allocation.sources.map((source) => source.id);
  const baseline = keyless.filter(plain);
  assert.equal(baseline.length, 4654);
  assert.deepEqual(served.filter(plain), baseline, 'keyless packs changed');

  const worldIds = served.filter((id) => packOf(id) === 'world-cameras');
  assert.equal(worldIds.length, 2230, 'a World id is missing or doubled');
  assert.equal(new Set(worldIds).size, 2230, 'a World id is served twice');
  const byWorld = allocation.sources
    .filter((source) => owner.get(source) === 'world-cameras')
    .map((source) => source.id);
  const byOregon = allocation.sources
    .filter(
      (source) =>
        owner.get(source) === 'oregon' && packOf(source.id) === 'world-cameras',
    )
    .map((source) => source.id);
  assert.equal(byWorld.length + byOregon.length, 2230);
  const keptByWorld = new Set(byWorld);
  assert.deepEqual(
    byWorld,
    keyless.filter(
      (id) => packOf(id) === 'world-cameras' && keptByWorld.has(id),
    ),
    'the World pack changed its order',
  );
  const all = new Set(served);
  for (const id of keyless) {
    const name = packOf(id);
    if (name === 'tfl' || name === 'wsdot')
      assert.ok(all.has(id), `${id} is not served`);
  }
}

test("with today's eight keys nothing is cut", () => {
  const packs = todaysPacks();
  const { slots, deduped, cap, allocation } = settle(packs);
  assert.deepEqual(slots.thinned, []);
  assert.equal(slots.wanted, 6468);
  assert.equal(deduped.freed, 1100);
  assert.deepEqual(deduped.replaced, [
    { pack: 'world-cameras', by: 'oregon', removed: 1100 },
  ]);
  assert.equal(countGrowingReservedSlots(deduped.packs), 7568);
  assert.equal(cap, 13818);
  assert.equal(allocation.sources.length, 13818);
  const kept = keptOf(allocation);
  assert.deepEqual(
    {
      oregon: kept.oregon,
      'world-cameras': kept['world-cameras'],
      quebec: kept.quebec,
      hk: kept.hk,
      austin: kept.austin,
      wsdot: kept.wsdot,
      tfl: kept.tfl,
      ontario: kept.ontario,
      ottawa: kept.ottawa,
      ohio: kept.ohio,
      'north-carolina': kept['north-carolina'],
      idaho: kept.idaho,
    },
    {
      oregon: 1134,
      'world-cameras': 1130,
      quebec: 1120,
      hk: 233,
      austin: 233,
      wsdot: 1618,
      tfl: 793,
      ontario: 936,
      ottawa: 250,
      ohio: 1121,
      'north-carolina': 1245,
      idaho: 937,
    },
  );
  assertParity(packs, allocation);
});

test('with every key the later packs give way and nothing else changes', () => {
  const packs = everyKeyPacks();
  const { slots, cap, allocation } = settle(packs);
  assert.equal(slots.wanted, 14376);
  assert.equal(slots.served, 8000);
  assert.deepEqual(slots.thinned, [
    { pack: 'georgia', wanted: 4000, kept: 1532 },
    { pack: 'utah', wanted: 2090, kept: 0 },
    { pack: 'arizona', wanted: 678, kept: 0 },
    { pack: 'nevada', wanted: 650, kept: 0 },
    { pack: 'louisiana', wanted: 490, kept: 0 },
  ]);
  assert.equal(cap, 15350);
  assert.equal(allocation.sources.length, 15350);
  const kept = keptOf(allocation);
  const expected = {
    tfl: 793,
    ontario: 936,
    ottawa: 250,
    wsdot: 1618,
    ohio: 1121,
    'north-carolina': 1245,
    idaho: 937,
    oregon: 1134,
    georgia: 1532,
    utah: 0,
    arizona: 0,
    nevada: 0,
    louisiana: 0,
    'world-cameras': 1130,
    quebec: 1120,
    hk: 233,
    austin: 233,
  };
  assert.deepEqual(
    Object.fromEntries(Object.keys(expected).map((name) => [name, kept[name]])),
    expected,
  );
  assertParity(packs, allocation);
});

test('without thinning the same catalog would take cameras from keyless packs', () => {
  const kept = keptOf(allocateSourceCap(everyKeyPacks(), 15350));
  assert.equal(kept.quebec, 1029);
  assert.equal(kept.hk, 157);
  assert.equal(kept.austin, 157);
});

test('at the real keyed slot limit every key fits and nothing gives way', () => {
  const packs = everyKeyPacks();
  const { slots, cap, allocation } = settle(packs, CCTV_KEYED_SLOTS_CEILING);
  assert.equal(slots.wanted, 14376);
  assert.equal(slots.served, 14376);
  assert.deepEqual(slots.thinned, []);
  const kept = keptOf(allocation);
  for (const [name, wanted] of Object.entries({
    georgia: 4000,
    utah: 2090,
    arizona: 678,
    nevada: 650,
    louisiana: 490,
  }))
    assert.equal(kept[name], wanted, name);
  assert.equal(cap, 21726, '7,350 keyless places plus every keyed one');
  assert.equal(allocation.sources.length, 21726);
  assertParity(packs, allocation);
});

test('only the Oregon key', () => {
  const one = [...defaultFixture(), oregonFixture(1134, 1100)];
  const r1 = settle(one);
  assert.equal(r1.slots.wanted, 34);
  assert.equal(r1.cap, 7384);
  assert.equal(keptOf(r1.allocation).oregon, 1134);
  assert.equal(keptOf(r1.allocation)['world-cameras'], 1130);
  assertParity(one, r1.allocation);

  const more = [...defaultFixture(), oregonFixture(1300, 1100)];
  const r2 = settle(more);
  assert.equal(r2.slots.wanted, 200);
  assert.equal(r2.cap, 7550);
  assert.equal(keptOf(r2.allocation).oregon, 1300);
  assertParity(more, r2.allocation);

  const all = [...defaultFixture(), oregonFixture(1176, 1176)];
  const r3 = settle(all);
  assert.equal(r3.slots.wanted, 0);
  assert.equal(r3.deduped.freed, 1176);
  assert.equal(r3.cap, 7350);
  assert.equal(keptOf(r3.allocation).oregon, 1176);
  assert.equal(keptOf(r3.allocation)['world-cameras'], 1054);
  assertParity(all, r3.allocation);
});

test('a thinned Oregon pack loses only cameras the World pack does not have', () => {
  const packs = todaysPacks();
  const { slots, deduped, cap, allocation } = settle(packs, 6450);
  assert.deepEqual(slots.thinned, [
    { pack: 'oregon', wanted: 1134, kept: 1116 },
  ]);
  const oregon = slots.packs.find((p) => p.name === 'oregon');
  const twins = oregon.sources.filter(
    (source) => packOf(source.id) === 'world-cameras',
  );
  const fresh = oregon.sources
    .filter((source) => packOf(source.id) === 'oregon')
    .map((source) => source.id);
  assert.equal(twins.length, 1100);
  assert.deepEqual(
    fresh,
    Array.from({ length: 16 }, (_, k) => `oregon-${k}`),
  );
  assert.equal(deduped.freed, 1100);
  assert.equal(cap, 13800);
  assert.equal(keptOf(allocation)['world-cameras'], 1130);
  assertParity(packs, allocation);
});
