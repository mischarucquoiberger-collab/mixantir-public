// src/qaCameraWall.test.mjs — the pure judges of scripts/qa-camera-wall.mjs
// that the browser bring-up repaired: the daylight-first order is judged on
// the world pick and on the tiles that were not replaced (a replacement takes
// the next spare camera, whose sky may differ), and the console check sets
// aside only Chrome's lines for the script's own 500 answers, counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MISBEHAVING,
  consoleRecord,
  createFrameModes,
  dayBeforeNight,
  replacedSlots,
  secondReplacement,
  setAsideOwn500,
  tagsAgree,
} from '../scripts/qa-camera-wall.mjs';

const pick = (skies) => skies.map((sky, slot) => ({ id: `cam-${slot}`, sky }));

test('a replaced box may hold a night camera between daylight boxes', () => {
  // Seen in the first browser run: box 5 (daylight) went offline and took
  // the first spare, a night camera; the spares are what is left after the
  // dozen, so they are all night cameras once any tile is.
  const first = pick([
    'day',
    'day',
    'day',
    'day',
    'day',
    'day',
    'day',
    'night',
  ]);
  const now = first.map((tile) => ({ ...tile }));
  now[5] = { id: 'spare-0', sky: 'night' };
  assert.equal(dayBeforeNight(now.map((tile) => tile.sky)), false);
  assert.deepEqual(replacedSlots(first, now), {
    kept: true,
    keptOrder: true,
    replaced: [5],
  });
});

test('a camera of the pick in another box counts as moved', () => {
  const first = pick(['day', 'day', 'night', 'night']);
  const now = [first[1], first[0], first[2], first[3]];
  assert.equal(replacedSlots(first, now).kept, false);
});

test('kept tiles out of daylight-first order fail', () => {
  const first = pick(['day', 'night', 'day']);
  assert.equal(replacedSlots(first, first).keptOrder, false);
});

// Second polish pass (N1): the order is judged on each tile's group
// (data-daylight: the sun at least 8 degrees up), no longer on its Day or
// Night tag, which now says whether the sun is above the horizon: a camera
// in low sun is tagged Day among the night group. Daylight means the sun is
// up, so a tile of the daylight group always reads Day.
test('a tile of the daylight group reads Day; one of the other group may read either', () => {
  assert.equal(
    tagsAgree([
      { sky: 'day', tag: 'day' },
      { sky: 'night', tag: 'day' },
      { sky: 'night', tag: 'night' },
    ]),
    true,
  );
  assert.equal(tagsAgree([{ sky: 'day', tag: 'night' }]), false);
  assert.equal(tagsAgree([{ sky: 'night', tag: '' }]), false);
  assert.equal(tagsAgree([]), false);
});

test('a different number of boxes, or none, is not kept', () => {
  const first = pick(['day', 'night']);
  assert.equal(replacedSlots(first, first.slice(0, 1)).kept, false);
  assert.equal(replacedSlots([], []).kept, false);
});

const line500 = (path, extra = '') => ({
  type: 'error',
  text: `Failed to load resource: the server responded with a status of 500 (Internal Server Error)${extra}`,
  where: `http://localhost:4206${path}?label=x&lastGood=1`,
});

test("only Chrome's lines for the script's own 500 answers are set aside", () => {
  const own = '/api/cctv/frame/qa-wall-a';
  const events = [
    line500(own),
    line500('/api/cctv/frame/qa-wall-b'),
    { ...line500(own), type: 'warn' },
    { type: 'error', text: 'TypeError: x is undefined', where: '' },
    {
      type: 'error',
      text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
      where: `http://localhost:4206${own}`,
    },
  ];
  const { own: aside, app } = setAsideOwn500(events, [{ path: own }]);
  assert.equal(aside.length, 1);
  assert.equal(aside[0], events[0]);
  assert.deepEqual(app, events.slice(1));
});

test('never more lines are set aside than 500 answers were sent', () => {
  const own = '/api/cctv/frame/qa-wall-a';
  const events = [line500(own), line500(own), line500(own)];
  assert.equal(setAsideOwn500(events, [{ path: own }]).app.length, 2);
  assert.equal(
    setAsideOwn500(events, [{ path: own }, { path: own }]).app.length,
    1,
  );
  assert.equal(setAsideOwn500(events, []).app.length, 3);
});

test('a line without an address stays with the app', () => {
  const event = { ...line500('/x'), where: '' };
  assert.deepEqual(setAsideOwn500([event], [{ path: '/x' }]).app, [event]);
});

// Fix round (M7): on a server with real keys a console line or the address
// of a failed resource can carry the browser's Google key or the Cesium ion
// token; the script stored and printed them as they were.
test('console lines and their addresses are kept with keys masked, masked before the cut', () => {
  const key = 'AIza' + 'FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE1234';
  const record = consoleRecord({
    at: 7,
    type: 'error',
    text: `${'x'.repeat(292)}${key} and more`,
    where: `http://localhost:4206/api/x?access_token=fake-ion-token&key=${key}&lastGood=1`,
  });
  assert.equal(record.at, 7);
  assert.equal(record.type, 'error');
  assert.ok(record.text.length <= 300, String(record.text.length));
  assert.equal(record.text.includes('AIzaFAKE'), false, record.text.slice(280));
  assert.equal(
    record.where,
    'http://localhost:4206/api/x?access_token=REDACTED&key=REDACTED&lastGood=1',
  );
  // A page error has no address, and keeps none.
  const error = consoleRecord({
    at: 8,
    type: 'pageerror',
    text: `TypeError at https://tile.googleapis.com/v1/3dtiles/root.json?key=${key}`,
  });
  assert.equal('where' in error, false);
  assert.equal(error.text.includes(key), false);
  assert.match(error.text, /key=REDACTED/);
});

// Polish round A3: the first spare camera the wall asks answers offline as
// well, so its box needs a second replacement.
test('the answer modes: by the order of the pick cameras asked, and the first spare offline', () => {
  const plain = createFrameModes();
  const ids = Array.from({ length: 10 }, (_, n) => `t${n}`);
  assert.deepEqual(
    ids.map((id) => plain.assign(id)),
    ['ok', 'ok', 'ok', 'hang', 'ok', 'offline', 'ok', 'ok', 'error', 'ok'],
  );
  assert.equal(plain.firstSpareId, null);
  let evaluated = 0;
  const modes = createFrameModes(MISBEHAVING, {
    spares: () => {
      evaluated += 1;
      return ['s0', 's1', 's2'];
    },
    firstSpare: 'offline',
  });
  // Spares do not count in the order: the 4th, 6th and 9th pick camera still
  // hang, go offline and fail, wherever a spare is asked in between.
  const asked = ['t0', 't1', 't2', 't3', 't4', 't5', 's0', 's1', 't6', 't7'];
  asked.push('t8', 's2', 't9');
  assert.deepEqual(
    asked.map((id) => [id, modes.assign(id)]),
    [
      ['t0', 'ok'],
      ['t1', 'ok'],
      ['t2', 'ok'],
      ['t3', 'hang'],
      ['t4', 'ok'],
      ['t5', 'offline'],
      ['s0', 'offline'],
      ['s1', 'ok'],
      ['t6', 'ok'],
      ['t7', 'ok'],
      ['t8', 'error'],
      ['s2', 'ok'],
      ['t9', 'ok'],
    ],
  );
  // The first ask decides, and the spares are read once.
  assert.equal(modes.assign('s0'), 'offline');
  assert.equal(modes.assign('t3'), 'hang');
  assert.equal(evaluated, 1);
  assert.equal(modes.firstSpareId, 's0');
  assert.equal(modes.idOf('offline'), 't5');
});

test('the second replacement: the offline spare and the failed cameras are gone, every replaced box has a picture', () => {
  const first = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const tile = (id, state = 'live', hasFrame = true) => ({
    id,
    state,
    hasFrame,
  });
  const options = { failedIds: ['b', 'c'], spareId: 's0' };
  assert.deepEqual(
    secondReplacement(
      first,
      [tile('a'), tile('s1'), tile('s2'), tile('d')],
      options,
    ),
    { ok: true, spareShown: false, replaced: ['s1:live', 's2:live'] },
  );
  // Before polish round A3 the offline spare kept its box.
  assert.equal(
    secondReplacement(
      first,
      [tile('a'), tile('s0', 'offline', false), tile('s2'), tile('d')],
      options,
    ).ok,
    false,
  );
  // A second replacement still on its way is not yet a picture.
  assert.equal(
    secondReplacement(
      first,
      [tile('a'), tile('s1', 'loading', false), tile('s2'), tile('d')],
      options,
    ).ok,
    false,
  );
  // A failed camera still shown, or no spare known: not judged as done.
  assert.equal(
    secondReplacement(
      first,
      [tile('a'), tile('b', 'offline', false), tile('s2'), tile('d')],
      options,
    ).ok,
    false,
  );
  assert.equal(
    secondReplacement(
      first,
      first.map((each) => tile(each.id)),
      {
        failedIds: [],
        spareId: null,
      },
    ).ok,
    false,
  );
});
