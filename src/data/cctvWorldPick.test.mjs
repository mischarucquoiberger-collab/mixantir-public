// src/data/cctvWorldPick.test.mjs
// The LIVE wall's world pick (plan A1, contract C1): twelve still cameras of
// twelve operators, far apart, places in daylight first, east to west, and
// the same pick for the whole of one UTC hour.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sunElevationDeg,
  pickWorldCameras,
  inWorldPickDaylight,
  sunIsUp,
  WORLD_PICK_DAYLIGHT_DEG,
  WORLD_PICK_SUN_UP_DEG,
} from './cctvWorldPick.js';
import { observerSolarElevation } from './satellitePass.js';

const HOUR_MS = 3_600_000;
const NOW = Date.UTC(2026, 10, 22, 14, 20, 0);

/** Great-circle distance in km (test's own copy, not the module's). */
function km(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Places spread over the world, each with its own operator. */
const PLACES = [
  ['London', 51.5, -0.12, 'Transport for London'],
  ['Toronto', 43.65, -79.38, 'Ontario 511'],
  ['Ottawa', 45.42, -75.69, 'City of Ottawa'],
  ['Raleigh', 35.78, -78.64, 'NCDOT'],
  ['Boise', 43.61, -116.2, 'Idaho 511'],
  ['Seattle', 47.6, -122.33, 'WSDOT'],
  ['Los Angeles', 34.05, -118.24, 'Caltrans'],
  ['Austin', 30.27, -97.74, 'Austin Transportation & Public Works'],
  ['Helsinki', 60.17, 24.94, 'Fintraffic'],
  ['Oslo', 59.91, 10.75, 'Statens vegvesen'],
  ['Barcelona', 41.39, 2.17, 'Servei Català de Trànsit'],
  ['Bolzano', 46.5, 11.35, 'Autostrada del Brennero'],
  ['Sydney', -33.87, 151.21, 'Transport for NSW'],
  ['Tokyo', 35.68, 139.69, 'MLIT'],
  ['Taipei', 25.03, 121.56, 'Taiwan Highway MOTC'],
  ['Vancouver', 49.28, -123.12, 'DriveBC'],
  ['Columbus', 39.96, -83.0, 'OHGO'],
  ['Portland', 45.52, -122.68, 'ODOT TripCheck'],
  ['Hong Kong', 22.32, 114.17, 'HK Transport Department'],
  ['Wellington', -41.29, 174.78, 'NZTA'],
];

/** A few cameras per place, scattered within ~20 km. */
function worldCameras({ perPlace = 4 } = {}) {
  const cameras = [];
  for (const [city, lat, lon, provider] of PLACES)
    for (let i = 0; i < perPlace; i += 1)
      cameras.push({
        id: `${provider.toLowerCase().replace(/\W+/g, '-')}-${i}`,
        name: `${city} camera ${i}`,
        city,
        provider,
        lat: lat + (i % 2 ? 0.1 : -0.1) * (i / perPlace),
        lon: lon + (i % 3 ? 0.1 : -0.1) * (i / perPlace),
        still: true,
      });
  return cameras;
}

test('the sun height is within one degree of the satellite module at six places and times', () => {
  const cases = [
    [51.5, -0.12, Date.UTC(2026, 5, 21, 12, 0)],
    [-33.87, 151.21, Date.UTC(2026, 11, 21, 2, 0)],
    [35.68, 139.69, Date.UTC(2026, 2, 20, 23, 30)],
    [64.15, -21.94, Date.UTC(2026, 0, 5, 13, 0)],
    [0, 0, Date.UTC(2026, 8, 23, 6, 15)],
    [30.27, -97.74, Date.UTC(2026, 10, 22, 22, 45)],
  ];
  for (const [lat, lon, ms] of cases) {
    const ours = sunElevationDeg(lat, lon, ms);
    const reference = observerSolarElevation(lat, lon, ms);
    assert.ok(
      Math.abs(ours - reference) < 1,
      `${lat},${lon} at ${new Date(ms).toISOString()}: ${ours} vs ${reference}`,
    );
  }
});

test('the sun height is a finite number in degrees, never NaN', () => {
  assert.ok(Number.isFinite(sunElevationDeg(90, 0, NOW)));
  assert.ok(Number.isFinite(sunElevationDeg(-90, 180, NOW)));
  const value = sunElevationDeg(10, 20, NOW);
  assert.ok(value >= -90 && value <= 90);
});

test('the pick holds one camera per operator, operators compared in lower case', () => {
  const cameras = worldCameras();
  // The same operator spelled in another case counts as the same operator.
  cameras.push({
    id: 'tfl-upper',
    name: 'Upper case',
    city: 'Far away',
    provider: 'TRANSPORT FOR LONDON',
    // Far from every other place, so only the operator rule can drop it.
    lat: -20,
    lon: -60,
    still: true,
  });
  const { tiles, bench } = pickWorldCameras(cameras, { nowMs: NOW });
  const operators = [...tiles, ...bench].map((pick) =>
    pick.operator.toLowerCase(),
  );
  assert.equal(new Set(operators).size, operators.length);
  assert.equal(tiles.length, 12);
});

test('every two picks are at least 300 km apart', () => {
  const { tiles, bench } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  const all = [...tiles, ...bench];
  for (let i = 0; i < all.length; i += 1)
    for (let j = i + 1; j < all.length; j += 1)
      assert.ok(
        km(all[i], all[j]) >= 300,
        `${all[i].city} and ${all[j].city} are ${km(all[i], all[j])} km apart`,
      );
});

test('two operators in one city give only one tile when they sit under 300 km apart', () => {
  const cameras = [
    {
      id: 'a',
      name: 'A',
      city: 'X',
      provider: 'One',
      lat: 10,
      lon: 10,
      still: true,
    },
    {
      id: 'b',
      name: 'B',
      city: 'X',
      provider: 'Two',
      lat: 10.5,
      lon: 10.5,
      still: true,
    },
    {
      id: 'c',
      name: 'C',
      city: 'Y',
      provider: 'Three',
      lat: 10,
      lon: 20,
      still: true,
    },
  ];
  const { tiles, bench } = pickWorldCameras(cameras, { nowMs: NOW });
  assert.equal(tiles.length + bench.length, 2);
  const ids = [...tiles, ...bench].map((pick) => pick.id);
  assert.ok(ids.includes('c'));
  assert.ok(ids.includes('a') !== ids.includes('b'));
});

test('a smaller separation lets close cameras of other operators in', () => {
  const cameras = [
    {
      id: 'a',
      name: 'A',
      city: 'X',
      provider: 'One',
      lat: 10,
      lon: 10,
      still: true,
    },
    {
      id: 'b',
      name: 'B',
      city: 'X',
      provider: 'Two',
      lat: 10.5,
      lon: 10.5,
      still: true,
    },
  ];
  const { tiles } = pickWorldCameras(cameras, {
    nowMs: NOW,
    minSeparationKm: 10,
  });
  assert.equal(tiles.length, 2);
});

test('daylight tiles come before night tiles, each group east to west', () => {
  const { tiles } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  assert.ok(tiles.some((tile) => tile.daylight));
  assert.ok(tiles.some((tile) => !tile.daylight));
  const firstNight = tiles.findIndex((tile) => !tile.daylight);
  assert.ok(tiles.slice(firstNight).every((tile) => !tile.daylight));
  const day = tiles.slice(0, firstNight);
  const night = tiles.slice(firstNight);
  for (const group of [day, night])
    for (let i = 1; i < group.length; i += 1)
      assert.ok(group[i - 1].lon >= group[i].lon, 'east to west');
});

test('daylight means the sun at least 8 degrees up, and every pick says how high it is', () => {
  assert.equal(WORLD_PICK_DAYLIGHT_DEG, 8);
  const { tiles, bench } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  for (const pick of [...tiles, ...bench]) {
    assert.equal(typeof pick.sunDeg, 'number');
    assert.equal(pick.daylight, pick.sunDeg >= 8);
  }
});

// Second polish pass (N1): a tile's Day or Night tag must match the picture.
// The tag says whether the sun is above the horizon at the camera (sunUp);
// the wall's order and the tour's stops keep the 8-degree rule (daylight).
// In late November the cameras in Iceland have low sun all day, and those in
// Norway, Finland and Estonia for most of their short day: their pictures
// are sunlit, and they read NIGHT before.
test('the Day tag means the sun above the horizon; daylight (order and tour) still means 8 degrees', () => {
  assert.equal(WORLD_PICK_SUN_UP_DEG, 0);
  assert.equal(WORLD_PICK_DAYLIGHT_DEG, 8);
  for (const [deg, up, daylight] of [
    [-1, false, false],
    [0, true, false],
    [5, true, false],
    [8, true, true],
    [20, true, true],
  ]) {
    assert.equal(sunIsUp(deg), up, `sunIsUp(${deg})`);
    assert.equal(
      inWorldPickDaylight(deg),
      daylight,
      `inWorldPickDaylight(${deg})`,
    );
  }
  // No height known: neither.
  for (const deg of [undefined, null, Number.NaN, '']) {
    assert.equal(sunIsUp(deg), false, `sunIsUp(${deg})`);
    assert.equal(
      inWorldPickDaylight(deg),
      false,
      `inWorldPickDaylight(${deg})`,
    );
  }
});

test('every pick says both: sunUp for its tag, daylight for the order', () => {
  const { tiles, bench } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  for (const pick of [...tiles, ...bench]) {
    assert.equal(pick.sunUp, pick.sunDeg >= 0);
    assert.equal(pick.daylight, pick.sunDeg >= 8);
  }
});

test('a camera in low sun is tagged Day and keeps its place among the tiles under 8 degrees', () => {
  // 22 November, judged at 13:30 UTC (the middle of the hour): Reykjavik's
  // sun stands about 5.6 degrees high, Nairobi's about 26; Tokyo and
  // Honolulu are at night.
  const at = Date.UTC(2026, 10, 22, 13, 10);
  const place = (id, lat, lon) => ({
    id,
    name: id,
    city: id,
    provider: `${id} roads`,
    lat,
    lon,
    still: true,
  });
  const { tiles } = pickWorldCameras(
    [
      place('honolulu', 21.31, -157.86),
      place('reykjavik', 64.15, -21.94),
      place('tokyo', 35.68, 139.69),
      place('nairobi', -1.29, 36.82),
    ],
    { nowMs: at },
  );
  const reykjavik = tiles.find((tile) => tile.id === 'reykjavik');
  assert.ok(reykjavik.sunDeg > 0 && reykjavik.sunDeg < 8, reykjavik.sunDeg);
  assert.equal(reykjavik.sunUp, true);
  assert.equal(reykjavik.daylight, false);
  // The order is the 8-degree rule's, as before: daylight first, then the
  // rest east to west, whatever their tag.
  assert.deepEqual(
    tiles.map((tile) => [tile.id, tile.daylight, tile.sunUp]),
    [
      ['nairobi', true, true],
      ['tokyo', false, false],
      ['reykjavik', false, true],
      ['honolulu', false, false],
    ],
  );
});

test('places in daylight are taken before places at night when there are more operators than tiles', () => {
  const { tiles } = pickWorldCameras(worldCameras(), {
    nowMs: NOW,
    count: 4,
    bench: 0,
  });
  // At 14:20 UTC there are more than four daylight operators in the list.
  assert.ok(tiles.every((tile) => tile.daylight));
});

test('a pick carries exactly the fields of the contract', () => {
  const { tiles } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  assert.deepEqual(Object.keys(tiles[0]).sort(), [
    'city',
    'daylight',
    'id',
    'lat',
    'lon',
    'name',
    'operator',
    'sunDeg',
    'sunUp',
  ]);
  const source = worldCameras().find((camera) => camera.id === tiles[0].id);
  assert.equal(tiles[0].operator, source.provider);
  assert.equal(tiles[0].name, source.name);
  assert.equal(tiles[0].city, source.city);
});

test('video and other non-still cameras are never picked', () => {
  const cameras = worldCameras().map((camera, index) =>
    index % 2 ? { ...camera, still: false } : camera,
  );
  const stillIds = new Set(
    cameras.filter((camera) => camera.still).map((camera) => camera.id),
  );
  const { tiles, bench } = pickWorldCameras(cameras, { nowMs: NOW });
  for (const pick of [...tiles, ...bench]) assert.ok(stillIds.has(pick.id));
  const none = pickWorldCameras(
    cameras.map((camera) => ({ ...camera, still: false })),
    { nowMs: NOW },
  );
  assert.deepEqual(none, { tiles: [], bench: [] });
});

test('the bench shares no operator with the tiles', () => {
  const { tiles, bench } = pickWorldCameras(worldCameras(), { nowMs: NOW });
  assert.ok(bench.length > 0);
  assert.ok(bench.length <= 6);
  const shown = new Set(tiles.map((tile) => tile.operator.toLowerCase()));
  for (const pick of bench) assert.ok(!shown.has(pick.operator.toLowerCase()));
});

test('the same UTC hour gives the same pick, another hour may give another', () => {
  const cameras = worldCameras();
  const hourStart = Math.floor(NOW / HOUR_MS) * HOUR_MS;
  const first = pickWorldCameras(cameras, { nowMs: hourStart });
  const late = pickWorldCameras(cameras, { nowMs: hourStart + HOUR_MS - 1 });
  const shuffled = pickWorldCameras([...cameras].reverse(), {
    nowMs: hourStart + 1_234_567,
  });
  assert.deepEqual(late, first);
  assert.deepEqual(shuffled, first);
  // Over a day the choice moves with the sun.
  const picks = new Set();
  for (let h = 0; h < 24; h += 1)
    picks.add(
      pickWorldCameras(cameras, { nowMs: hourStart + h * HOUR_MS })
        .tiles.map((tile) => tile.id)
        .join(','),
    );
  assert.ok(picks.size > 1);
});

test('empty, tiny and malformed lists give short or empty lists, never an error', () => {
  assert.deepEqual(pickWorldCameras([], { nowMs: NOW }), {
    tiles: [],
    bench: [],
  });
  assert.deepEqual(pickWorldCameras(null, { nowMs: NOW }), {
    tiles: [],
    bench: [],
  });
  assert.deepEqual(pickWorldCameras(undefined), { tiles: [], bench: [] });
  const one = pickWorldCameras(
    [
      {
        id: 'x',
        name: 'X',
        city: 'C',
        provider: 'P',
        lat: 1,
        lon: 2,
        still: true,
      },
      {
        id: '',
        name: 'no id',
        city: 'C',
        provider: 'Q',
        lat: 50,
        lon: 50,
        still: true,
      },
      {
        id: 'nan',
        name: 'N',
        city: 'C',
        provider: 'R',
        lat: NaN,
        lon: 3,
        still: true,
      },
      {
        id: 'far',
        name: 'F',
        city: 'C',
        provider: 'S',
        lat: 95,
        lon: 3,
        still: true,
      },
      null,
    ],
    { nowMs: NOW },
  );
  assert.equal(one.tiles.length, 1);
  assert.equal(one.tiles[0].id, 'x');
  assert.deepEqual(one.bench, []);
  assert.deepEqual(
    pickWorldCameras(worldCameras(), { nowMs: NOW, count: 0, bench: 0 }),
    {
      tiles: [],
      bench: [],
    },
  );
});

test('13,348 cameras are picked in one pass well under a second', () => {
  const cameras = [];
  for (let i = 0; i < 13_348; i += 1)
    cameras.push({
      id: `cam-${i}`,
      name: `Camera ${i}`,
      city: `City ${i % 400}`,
      provider: `Operator ${i % 60}`,
      lat: ((i * 37) % 140) - 60 + (i % 7) * 0.01,
      lon: ((i * 61) % 360) - 180 + (i % 5) * 0.01,
      still: i % 11 !== 0,
    });
  const started = performance.now();
  const { tiles, bench } = pickWorldCameras(cameras, { nowMs: NOW });
  const elapsed = performance.now() - started;
  assert.equal(tiles.length, 12);
  assert.equal(bench.length, 6);
  assert.ok(elapsed < 1000, `${elapsed} ms`);
});
