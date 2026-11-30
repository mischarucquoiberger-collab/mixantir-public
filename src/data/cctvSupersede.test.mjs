// The deduplication step (supersede.js): a pack that serves the rows of
// another pack under the same ids takes exactly those rows out of it, and
// only those, so no camera is shown twice and none is lost.
//
// Run with: npm test   (node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySupersedes,
  supersedeTwins,
} from '../../server/providers/cctv/supersede.js';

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

const TABLE = [
  { name: 'world-cameras' },
  {
    name: 'oregon',
    supersedes: { pack: 'world-cameras', sourceKind: 'tripcheck-odot' },
  },
];
const jp = (id) => ({ id, sourceKind: 'mlit-river' });
const or = (id) => ({ id, sourceKind: 'tripcheck-odot' });
const BIG = Number.MAX_SAFE_INTEGER;

const makeWorld = (over = {}) => ({
  name: 'world-cameras',
  available: 5,
  reservedCount: 5,
  growsCap: false,
  sources: [
    jp('world-jp-1'),
    jp('world-jp-2'),
    or('world-or-1'),
    or('world-or-2'),
    or('world-or-3'),
  ],
  ...over,
});
const makeOregon = (over = {}) => ({
  name: 'oregon',
  growsCap: true,
  reservedCount: BIG,
  sources: [or('world-or-1'), or('world-or-3'), or('world-or-9')],
  ...over,
});
const ids = (pack) => pack.sources.map((source) => source.id);

test('without a pack that supersedes nothing changes', () => {
  const table = [{ name: 'world-cameras' }, { name: 'oregon' }];
  const packs = [makeWorld(), makeOregon()];
  const result = applySupersedes(table, packs);
  assert.equal(result.packs, packs);
  assert.equal(result.freed, 0);
  assert.deepEqual(result.replaced, []);
  const twins = supersedeTwins(table, packs);
  assert.ok(twins instanceof Map);
  assert.equal(twins.size, 0);
});

test('the twins are the shared ids of the right kind', () => {
  const twins = supersedeTwins(TABLE, [makeWorld(), makeOregon()]);
  assert.deepEqual([...twins.keys()], ['oregon']);
  assert.deepEqual([...twins.get('oregon')].sort(), [
    'world-or-1',
    'world-or-3',
  ]);
});

test('only the rows the other pack serves are taken out', () => {
  const world = makeWorld();
  const oregon = makeOregon();
  const packs = [world, oregon];
  const result = applySupersedes(TABLE, packs);
  assert.notEqual(result.packs, packs);
  assert.deepEqual(ids(result.packs[0]), [
    'world-jp-1',
    'world-jp-2',
    'world-or-2',
  ]);
  assert.equal(result.packs[0].available, 3);
  assert.equal(result.freed, 2);
  assert.deepEqual(result.replaced, [
    { pack: 'world-cameras', by: 'oregon', removed: 2 },
  ]);
  assert.equal(result.packs[1], oregon);
  // No input object or array is changed.
  assert.equal(world.sources.length, 5);
  assert.equal(world.available, 5);
  assert.equal(packs[0], world);
});

test('an empty, failed or absent pack takes nothing out', () => {
  const empty = [makeWorld(), makeOregon({ sources: [] })];
  const r1 = applySupersedes(TABLE, empty);
  assert.equal(r1.packs, empty);
  assert.equal(r1.freed, 0);
  assert.deepEqual(r1.replaced, []);

  const absent = [makeWorld()];
  const r2 = applySupersedes(TABLE, absent);
  assert.equal(r2.packs, absent);
  assert.equal(r2.freed, 0);

  const noTarget = [makeOregon()];
  const r3 = applySupersedes(TABLE, noTarget);
  assert.equal(r3.packs, noTarget);
  assert.equal(r3.freed, 0);
  assert.equal(supersedeTwins(TABLE, noTarget).size, 0);
});

test('the same id on a row of another kind stays', () => {
  const packs = [
    makeWorld(),
    makeOregon({ sources: [or('world-jp-1'), or('world-or-2')] }),
  ];
  const result = applySupersedes(TABLE, packs);
  assert.deepEqual(ids(result.packs[0]), [
    'world-jp-1',
    'world-jp-2',
    'world-or-1',
    'world-or-3',
  ]);
  assert.deepEqual(
    [...supersedeTwins(TABLE, packs).get('oregon')],
    ['world-or-2'],
  );
});

test('the reservation bounds what is freed', () => {
  const eight = (over = {}) =>
    makeWorld({
      available: 8,
      reservedCount: 4,
      sources: [
        jp('world-jp-1'),
        jp('world-jp-2'),
        jp('world-jp-3'),
        or('world-or-1'),
        or('world-or-2'),
        or('world-or-3'),
        or('world-or-4'),
        or('world-or-5'),
      ],
      ...over,
    });
  const serves = (n) =>
    makeOregon({
      sources: Array.from({ length: n }, (_, i) => or(`world-or-${i + 1}`)),
    });

  const four = applySupersedes(TABLE, [eight(), serves(4)]);
  assert.equal(four.packs[0].sources.length, 4);
  assert.equal(four.freed, 0);

  const five = applySupersedes(TABLE, [eight(), serves(5)]);
  assert.equal(five.packs[0].sources.length, 3);
  assert.equal(five.freed, 1);

  const keyed = applySupersedes(TABLE, [eight({ growsCap: true }), serves(5)]);
  assert.equal(keyed.packs[0].sources.length, 3);
  assert.equal(keyed.freed, 0);

  const unknown = applySupersedes(TABLE, [
    eight({ reservedCount: undefined }),
    serves(5),
  ]);
  assert.equal(unknown.packs[0].sources.length, 3);
  assert.equal(unknown.freed, 0);
  assert.deepEqual(unknown.replaced, [
    { pack: 'world-cameras', by: 'oregon', removed: 5 },
  ]);
});

test('available never drops below the rows left', () => {
  const odd = applySupersedes(TABLE, [
    makeWorld({ available: 2 }),
    makeOregon({ sources: [or('world-or-1'), or('world-or-2')] }),
  ]);
  assert.equal(odd.packs[0].sources.length, 3);
  assert.equal(odd.packs[0].available, 3);

  const big = {
    name: 'world-cameras',
    available: 2230,
    reservedCount: 2230,
    growsCap: false,
    sources: [
      ...Array.from({ length: 1054 }, (_, i) => jp(`world-jp-${i}`)),
      ...Array.from({ length: 1176 }, (_, i) => or(`world-or-${i}`)),
    ],
  };
  const takeover = makeOregon({
    sources: Array.from({ length: 1100 }, (_, i) => or(`world-or-${i}`)),
  });
  const result = applySupersedes(TABLE, [big, takeover]);
  assert.equal(result.packs[0].sources.length, 1130);
  assert.equal(result.packs[0].available, 1130);
  assert.equal(result.freed, 1100);
});
