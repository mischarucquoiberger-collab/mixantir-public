// src/qaCameraPatrol.test.mjs — the pure judges of scripts/qa-camera-patrol.mjs
// that the browser bring-up repaired or added: the start toast is read from
// the toast's own text while it is shown (the page draws it upper case and
// hides it after 2 s); request pacing is judged per 10 s bucket of the
// picture address, because the panel's first refresh after a selection
// comes at the next wall-clock boundary; and a camera the patrol has left,
// or a patrol that was stopped, asks for no more pictures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  START_TOAST,
  activeBetween,
  consoleEvidence,
  offlineCut,
  offlineCutOk,
  onlyOpeningCamera,
  paceProblems,
  patrolRoles,
  patrolStops,
  polledAfterLeaving,
  polledNeverActive,
  sameBucketRepeats,
  toastSeen,
} from '../scripts/qa-camera-patrol.mjs';

test('the start toast is found by its own text, shown after the start', () => {
  const toasts = [
    { text: 'CAMERA GRID READY', at: 900 },
    { text: START_TOAST, at: 1200 },
  ];
  assert.equal(toastSeen(toasts, START_TOAST, 1000), true);
  // Shown before the start: not this patrol's toast.
  assert.equal(toastSeen(toasts, START_TOAST, 1300), false);
  // What innerText gave in the first browser run (CSS upper case) is not the
  // text: the judge compares the DOM text exactly.
  assert.equal(
    toastSeen([{ text: START_TOAST.toUpperCase(), at: 1200 }], START_TOAST),
    false,
  );
  assert.equal(toastSeen([], START_TOAST), false);
  assert.equal(toastSeen(undefined, START_TOAST), false);
});

test('two panel requests across a 10 s boundary are not a repeat', () => {
  // Seen in the browser: Delhi's panel asked with ts ...293 at 24.59 s and
  // with ts ...294 at 28.78 s, 4.2 s apart. The old judge (never closer than
  // 10 s) failed this; a hand-picked camera does the same.
  const log = [
    { id: 'delhi', kind: 'panel', ts: 179534293, at: 24_590 },
    { id: 'delhi', kind: 'plane', ts: 179534293, at: 24_590 },
    { id: 'delhi', kind: 'panel', ts: 179534294, at: 28_780 },
    { id: 'delhi', kind: 'plane', ts: 179534294, at: 34_600 },
  ];
  assert.deepEqual(sameBucketRepeats(log), []);
});

test('a second request of one camera and kind inside one bucket is a repeat', () => {
  const log = [
    { id: 'tokyo', kind: 'panel', ts: 7, at: 70_100 },
    { id: 'tokyo', kind: 'panel', ts: 7, at: 70_900 },
    { id: 'tokyo', kind: 'plane', ts: 7, at: 70_100 },
    { id: 'tokyo', kind: 'plane', ts: 7, at: 79_000 },
  ];
  assert.deepEqual(sameBucketRepeats(log), [
    { key: 'tokyo panel 7', gapMs: 800 },
    { key: 'tokyo plane 7', gapMs: 8900 },
  ]);
});

test('wall and map card requests are not judged by the bucket rule', () => {
  const log = [
    { id: 'berlin', kind: 'wall', ts: 5, at: 1 },
    { id: 'berlin', kind: 'wall', ts: 5, at: 2 },
    { id: 'berlin', kind: 'card', ts: 5, at: 3 },
    { id: 'berlin', kind: 'card', ts: 5, at: 4 },
  ];
  assert.deepEqual(sameBucketRepeats(log), []);
});

const changes = [
  { id: null, at: 0 },
  { id: 'delhi', at: 10_150 },
  { id: 'berlin', at: 30_150 },
  { id: null, at: 50_000 },
];

test('the cameras active in a time span, from the recorder changes', () => {
  assert.deepEqual([...activeBetween(changes, 5_000, 9_000)], []);
  assert.deepEqual([...activeBetween(changes, 9_000, 11_000)], ['delhi']);
  assert.deepEqual([...activeBetween(changes, 29_000, 31_000)].sort(), [
    'berlin',
    'delhi',
  ]);
  assert.deepEqual([...activeBetween(changes, 51_000, 52_000)], []);
});

test('a request on its way at a change, either side, is allowed', () => {
  const log = [
    // Sent 100 ms before the recorder (200 ms samples) saw Delhi.
    { id: 'delhi', kind: 'panel', at: 10_050 },
    // Sent just after the patrol moved on to Berlin.
    { id: 'delhi', kind: 'plane', at: 30_600 },
    { id: 'berlin', kind: 'panel', at: 30_100 },
  ];
  assert.deepEqual(polledAfterLeaving(log, changes), []);
});

test('a camera the patrol has left, or a stopped patrol, asks no more', () => {
  const late = { id: 'delhi', kind: 'panel', at: 40_000 };
  const afterStop = { id: 'berlin', kind: 'plane', at: 60_000 };
  const card = { id: 'delhi', kind: 'card', at: 40_000 };
  const log = [late, afterStop, card];
  assert.deepEqual(polledAfterLeaving(log, changes), [late, afterStop]);
  // Only the judged span counts.
  assert.deepEqual(polledAfterLeaving(log, changes, { to: 45_000 }), [late]);
  assert.deepEqual(polledAfterLeaving(log, changes, { from: 45_000 }), [
    afterStop,
  ]);
});

// Seen in the browser: the wall switched Cameras on, the layer made its
// opening camera (New York, nearest the view) active for less than one
// 200 ms sample, and its plane asked one picture just before the patrol's
// first stop replaced it.
test('the opening camera of the switch-on is judged apart, once', () => {
  const opening = { id: 'newyork', kind: 'plane', at: 10_000 };
  const log = [opening, { id: 'delhi', kind: 'plane', at: 10_060 }];
  assert.deepEqual(polledAfterLeaving(log, changes), []);
  assert.deepEqual(polledNeverActive(log, changes), [opening]);
  assert.equal(onlyOpeningCamera([opening], 10_150 + 1000), true);
  assert.equal(onlyOpeningCamera([], 0), true);
});

test('more than the opening camera, or later, is a picture nobody looks at', () => {
  const a = { id: 'newyork', kind: 'plane', at: 10_000 };
  assert.equal(
    onlyOpeningCamera([a, { id: 'tokyo', kind: 'plane', at: 10_010 }], 20_000),
    false,
    'two cameras',
  );
  assert.equal(
    onlyOpeningCamera([a, { ...a, at: 10_020 }], 20_000),
    false,
    'two plane requests',
  );
  assert.equal(onlyOpeningCamera([a], 9_000), false, 'after the first stop');
  // A camera never active, asked in the middle of the lap.
  const stray = { id: 'tokyo', kind: 'panel', at: 40_000 };
  assert.deepEqual(polledNeverActive([stray], changes), [stray]);
});

// Review (security): console lines and failed-resource addresses were kept
// and printed as they came. On a server with real keys such an address can
// carry the browser's Google key or the Cesium ion token.
test('console lines and their addresses are kept with every key masked', () => {
  const google = `AIzaFAKE${'x'.repeat(31)}`;
  const line = consoleEvidence(
    `GET https://tile.googleapis.com/v1/3dtiles/root.json?key=${google} 403`,
    `https://assets.ion.invalid/${google}/tileset.json?access_token=fake-ion-token`,
  );
  assert.equal(line.includes(google), false, 'no Google key');
  assert.equal(line.includes('fake-ion-token'), false, 'no ion token');
  assert.match(line, /root\.json\?key=REDACTED 403/);
  assert.match(
    line,
    / @ https:\/\/assets\.ion\.invalid\/AIza…REDACTED\/tileset\.json$/,
  );
  assert.equal(
    consoleEvidence('Mapillary MLY|4242|fake-secret failed'),
    'Mapillary MLY|REDACTED failed',
  );
  assert.equal(consoleEvidence('plain', ''), 'plain', 'no address, no @');
  assert.equal(consoleEvidence(undefined), '');
});

// Fix round (M2): the tour takes only the daylight places of the world pick
// when there are at least two, so the expected order of check 3 does too.
test('the expected stops are the daylight places of the pick, or the pick', () => {
  const tile = (id, daylight) => ({ id, daylight });
  assert.deepEqual(
    patrolStops([
      tile('sydney', true),
      tile('tokyo', true),
      tile('delhi', true),
      tile('berlin', false),
      tile('newyork', false),
    ]),
    ['sydney', 'tokyo', 'delhi'],
  );
  assert.deepEqual(
    patrolStops([tile('a', true), tile('b', true), tile('c', false)]),
    ['a', 'b'],
  );
  assert.deepEqual(
    patrolStops([tile('a', true), tile('b', false), tile('c', false)]),
    ['a', 'b', 'c'],
    'fewer than two daylight places: the pick as it is',
  );
  assert.deepEqual(patrolStops([tile('a', false), tile('b', false)]), [
    'a',
    'b',
  ]);
  assert.deepEqual(patrolStops(undefined), []);
});

// Polish round A1: the tour leaves out a camera the wall already found
// offline; the day rule applies after that.
test('the expected stops leave out the cameras the wall found offline', () => {
  const tile = (id, daylight) => ({ id, daylight });
  const pick = [
    tile('sydney', true),
    tile('tokyo', true),
    tile('delhi', true),
    tile('berlin', false),
    tile('newyork', false),
  ];
  assert.deepEqual(patrolStops(pick, ['tokyo']), ['sydney', 'delhi']);
  // Two daylight places, one offline: the pick as it is, without it.
  assert.deepEqual(
    patrolStops([tile('a', true), tile('b', true), tile('c', false)], ['b']),
    ['a', 'c'],
  );
  assert.deepEqual(patrolStops(pick, []), ['sydney', 'tokyo', 'delhi']);
});

test('the roles: the second stop is found offline by the wall, the first stop of what is left goes offline after the wall saw it', () => {
  const tile = (id, daylight) => ({ id, daylight });
  const three = [
    tile('sydney', true),
    tile('tokyo', true),
    tile('delhi', true),
    tile('berlin', false),
  ];
  assert.deepEqual(patrolRoles(three), {
    plain: ['sydney', 'tokyo', 'delhi'],
    wallOffline: 'tokyo',
    panelOffline: 'sydney',
    expected: ['sydney', 'delhi'],
  });
  // Two daylight places: leaving one out gives the pick as it is.
  const two = [tile('a', true), tile('b', true), tile('c', false)];
  assert.deepEqual(patrolRoles(two), {
    plain: ['a', 'b'],
    wallOffline: 'b',
    panelOffline: 'a',
    expected: ['a', 'c'],
  });
  assert.deepEqual(patrolRoles([]), {
    plain: [],
    wallOffline: null,
    panelOffline: null,
    expected: [],
  });
});

// Polish round A2: never closer than 15 s after a stop with a picture, never
// closer than 8 s after an offline stop.
test('the pacing judge: 15 s after a picture, 8 s after an offline stop', () => {
  const stops = [
    { id: 'a', at: 0 },
    { id: 'b', at: 15_000 },
    { id: 'c', at: 23_100 },
    { id: 'd', at: 38_100 },
  ];
  assert.deepEqual(paceProblems(stops, ['b']), []);
  // b is not offline: 8.1 s after it is too soon.
  assert.deepEqual(paceProblems(stops, []), [
    { from: 'b', to: 'c', gapMs: 8_100, floorMs: 15_000 },
  ]);
  // An offline stop left after 7 s is too soon as well.
  assert.deepEqual(
    paceProblems(
      [
        { id: 'a', at: 0 },
        { id: 'b', at: 7_000 },
      ],
      ['a'],
    ),
    [{ from: 'a', to: 'b', gapMs: 7_000, floorMs: 8_000 }],
  );
  // 300 ms of slack for the recorder's own timing.
  assert.deepEqual(
    paceProblems(
      [
        { id: 'a', at: 0 },
        { id: 'b', at: 14_750 },
      ],
      [],
    ),
    [],
  );
  assert.deepEqual(paceProblems([], []), []);
});

test('the offline cut: the dwell and when the panel said offline', () => {
  const stops = [
    { id: 'a', at: 1_000 },
    { id: 'b', at: 10_000 },
    { id: 'c', at: 25_000 },
  ];
  const feed = [
    { id: 'a', state: 'connecting', at: 1_200 },
    { id: 'a', state: 'offline', at: 2_400 },
    { id: 'b', state: 'live', at: 10_500 },
  ];
  assert.deepEqual(offlineCut(stops, feed, 'a'), {
    dwellMs: 9_000,
    saidMs: 1_400,
  });
  // Never said offline during its stop.
  assert.deepEqual(offlineCut(stops, feed, 'b'), {
    dwellMs: 15_000,
    saidMs: null,
  });
  // The last stop, or one not flown to, has no dwell to judge.
  assert.equal(offlineCut(stops, feed, 'c'), null);
  assert.equal(offlineCut(stops, feed, 'z'), null);
  // An offline word before the stop began does not count.
  assert.deepEqual(
    offlineCut(stops, [{ id: 'a', state: 'unavailable', at: 900 }], 'a'),
    { dwellMs: 9_000, saidMs: null },
  );
});

test('the offline cut is judged: 5 s after the word, never before 8 s, well short of 15 s', () => {
  // Said at 1.4 s: left at the 8 s floor.
  assert.equal(offlineCutOk({ dwellMs: 8_200, saidMs: 1_400 }), true);
  // Said at 6 s: left 5 s later.
  assert.equal(offlineCutOk({ dwellMs: 11_300, saidMs: 6_000 }), true);
  // Today's rule (left at 15 s) is not a cut.
  assert.equal(offlineCutOk({ dwellMs: 15_200, saidMs: 1_400 }), false);
  // Left before 8 s, or long after the 5 s, or never said offline.
  assert.equal(offlineCutOk({ dwellMs: 6_400, saidMs: 1_400 }), false);
  assert.equal(offlineCutOk({ dwellMs: 11_000, saidMs: 1_400 }), false);
  assert.equal(offlineCutOk({ dwellMs: 8_200, saidMs: null }), false);
  assert.equal(offlineCutOk(null), false);
});
