// The orb comes back after a lost picture (src/jarvis/start.js): his core
// has no handler for a restored WebGL context, so a ready orb lost while
// Jarvis is docked is made anew as a fresh frame, skipped to his live orb
// and put where the store says he is; three failures in a row leave him
// lost (the last resort, where no frame is made, is start.lastResort.test.mjs).
// Fake orbs and a fake clock: no frame, no WebGL, no sound.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORB_GIVE_UP_MS,
  ORB_HEALTH_MS,
  REMAKE_HOLD_MS,
  REMAKE_WAITS_MS,
} from './start.js';
import { JARVIS_TIMES } from './timeline.js';
import { remakeRig } from '../testSupport/jarvisRemakeFakes.mjs';

const T = JARVIS_TIMES;
/** From the start to docked: the mark, the quiet entrance, the ready race. */
const TO_DOCKED_MS = T.markMs + 1000 + 100;
const [FIRST_WAIT, SECOND_WAIT, THIRD_WAIT] = REMAKE_WAITS_MS;

async function docked(rig) {
  await rig.clock.advance(TO_DOCKED_MS);
  assert.equal(rig.store.phase, 'docked');
  rig.dock();
  assert.equal(rig.orbs.length, 1);
  assert.equal(rig.orbs[0].named('show').length, 1, 'the first orb is up');
}

/**
 * The current frame loses its context; the clock runs to the very moment
 * the health check sees it, so the waits after it can be measured exactly.
 */
async function loseNow(rig) {
  const orb = rig.orbs.at(-1);
  rig.lose(orb);
  for (let ms = 0; ms <= ORB_HEALTH_MS; ms += 1) {
    if (orb.named('dispose').length) return;
    await rig.clock.advance(1);
  }
  assert.fail('the health check did not see the loss');
}

test('the waits are 1.5 s, then 5 s, then 15 s', () => {
  assert.deepEqual([...REMAKE_WAITS_MS], [1500, 5000, 15000]);
});

test('a ready orb lost while docked: a new frame after the wait, skipped, placed, no second greeting, and the moods reach it', async (t) => {
  const rig = remakeRig(t);
  const { store, clock, orbs, voices, mounts, log } = rig;
  await docked(rig);
  store.setMood('thinking');
  assert.equal(rig.state().orbLost, false);
  assert.equal(rig.state().orbRemakes, 0);

  await loseNow(rig);
  assert.deepEqual(
    orbs[0].calls.at(-1),
    ['dispose'],
    'the lost one is disposed',
  );
  assert.equal(
    document.body.dataset.jarvisOrb,
    'lost',
    'the small core shows meanwhile',
  );
  assert.equal(rig.state().orbLost, true);
  assert.equal(
    mounts[0].options.orb(),
    null,
    'the talk reaches no orb meanwhile',
  );

  await clock.advance(FIRST_WAIT - 10);
  assert.equal(orbs.length, 1, 'nothing before the wait is over');
  await clock.advance(10);
  assert.equal(orbs.length, 2, 'a new frame, made as the first');
  const next = orbs[1];
  assert.ok(next.element.isConnected, 'on the page');
  assert.ok(next.named('skip').length >= 1, 'skipped: no entrance in it');
  assert.equal(next.named('stage').length, 0);
  assert.equal(next.named('play').length, 0);
  assert.deepEqual(next.named('dock').at(-1), [
    'dock',
    { x: 640, y: 728, size: 80 },
    0,
  ]);
  assert.equal(next.named('show').length, 1);
  assert.deepEqual(
    next.named('mood').at(-1),
    ['mood', 'thinking'],
    'his mood as the store has it',
  );
  assert.equal(
    document.body.hasAttribute('data-jarvis-orb'),
    false,
    'the lost mark goes',
  );
  assert.equal(rig.state().orbLost, false);
  assert.equal(rig.state().orbRemakes, 1);
  assert.equal(rig.state().orbOk, true);

  // No second entrance, no greeting spoken or shown.
  assert.equal(log.made, 1);
  assert.equal(log.runs, 1);
  assert.equal(store.caption, '');
  assert.equal(
    voices.flatMap((v) => v.calls).filter(([name]) => name === 'play').length,
    0,
  );

  // Everything that holds the orb now reaches the new frame.
  assert.equal(mounts[0].options.orb(), next, "the talk mount's getter");
  assert.equal(rig.handle.orb, next, "the start's handle");
  assert.equal(window[Symbol.for('mixantir.jarvis.start')].orb, next);
  for (const mood of ['listening', 'thinking', 'speaking']) {
    store.setMood(mood);
    assert.deepEqual(next.named('mood').at(-1), ['mood', mood]);
  }
  mounts[0].options.orb()?.setLevel(0.5);
  assert.deepEqual(next.named('level').at(-1), ['level', 0.5], 'the level too');
  store.setDockRect({ x: 600, y: 700, size: 80 }, 0);
  assert.deepEqual(next.named('dock').at(-1), [
    'dock',
    { x: 600, y: 700, size: 80 },
    0,
  ]);
  assert.equal(
    orbs[0].named('show').length,
    1,
    'the lost frame is never driven again',
  );
});

test("lost while the talk is open: the new frame stands at the talk's place at once", async (t) => {
  const rig = remakeRig(t);
  const { store, clock, orbs } = rig;
  await docked(rig);
  const place = { x: 640, y: 420, size: 160 };
  store.setTalkRect(place);
  store.setExpanded(true);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT);
  const next = orbs[1];
  assert.ok(next, 'a new frame');
  assert.deepEqual(
    next.named('talkPlace')[0],
    ['talkPlace', place, 0],
    "the talk's place before its first dock",
  );
  assert.deepEqual(
    next.named('talk')[0],
    ['talk', true, 0],
    'open, with no move',
  );
  const order = next.calls.map(([name]) => name);
  assert.ok(
    order.indexOf('talk') < order.indexOf('dock'),
    'told before it docks, so it lands there',
  );
  assert.equal(next.named('talk').length, 1, 'no second open move');
  // Closing afterwards moves it back as usual.
  store.setExpanded(false);
  assert.deepEqual(next.named('talk').at(-1), ['talk', false, 320]);
});

test('a new frame not ready, then lost again: tried after 5 s and 15 s; after three failures he stays lost', async (t) => {
  const rig = remakeRig(t, {
    readies: [
      { ok: true },
      { ok: false, reason: 'context-lost' },
      { ok: true },
      { ok: false, reason: 'timeout' },
    ],
  });
  const { clock, orbs } = rig;
  await docked(rig);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT);
  assert.equal(orbs.length, 2, 'the first new frame');
  assert.deepEqual(orbs[1].calls.at(-1), ['dispose'], 'not ready: disposed');
  assert.equal(document.body.dataset.jarvisOrb, 'lost');

  await clock.advance(SECOND_WAIT - 10);
  assert.equal(orbs.length, 2, 'the second wait is 5 s');
  await clock.advance(10);
  assert.equal(orbs.length, 3, 'the second new frame');
  assert.equal(orbs[2].named('show').length, 1, 'it is up');
  assert.equal(document.body.hasAttribute('data-jarvis-orb'), false);
  // Lost again at once: one more failure.
  await loseNow(rig);
  assert.equal(document.body.dataset.jarvisOrb, 'lost');

  await clock.advance(THIRD_WAIT - 10);
  assert.equal(orbs.length, 3, 'the third wait is 15 s');
  await clock.advance(10);
  assert.equal(orbs.length, 4, 'the third new frame');
  assert.deepEqual(orbs[3].calls.at(-1), ['dispose'], 'not ready either');

  await clock.advance(REMAKE_HOLD_MS * 2);
  assert.equal(orbs.length, 4, 'no fourth new frame');
  assert.equal(
    document.body.dataset.jarvisOrb,
    'lost',
    'he stays lost as today',
  );
  assert.equal(rig.state().orbLost, true);
  assert.equal(rig.state().orbRemakes, 3);
  assert.equal(clock.pending(), 0, 'nothing waits any more');
});

test('a new frame that held, then is lost: the row starts again at 1.5 s', async (t) => {
  const rig = remakeRig(t, {
    readies: [{ ok: true }, { ok: false, reason: 'timeout' }],
  });
  const { clock, orbs } = rig;
  await docked(rig);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT);
  await clock.advance(SECOND_WAIT);
  assert.equal(orbs.length, 3, 'up at the second try');
  await clock.advance(REMAKE_HOLD_MS);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT);
  assert.equal(
    orbs.length,
    4,
    'a success resets the count: the first wait again',
  );
});

test('a new frame that never answers is given up and counts as a failure', async (t) => {
  const never = new Promise(() => {});
  const rig = remakeRig(t, { readies: [{ ok: true }, never] });
  const { clock, orbs } = rig;
  await docked(rig);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT);
  assert.equal(orbs.length, 2);
  await clock.advance(ORB_GIVE_UP_MS);
  assert.deepEqual(orbs[1].calls.at(-1), ['dispose']);
  await clock.advance(SECOND_WAIT);
  assert.equal(orbs.length, 3, 'tried again after 5 s');
});

test('an orb that was never ready is never made anew', async (t) => {
  const rig = remakeRig(t, { readies: [{ ok: false, reason: 'no-webgl2' }] });
  const { clock, orbs } = rig;
  await clock.advance(TO_DOCKED_MS);
  rig.dock();
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  await clock.advance(60000);
  assert.equal(orbs.length, 1, 'no second frame');
  assert.equal(rig.state().orbRemakes, 0);
});

test('lost during the entrance: it ends as today, and the new frame comes once he is docked', async (t) => {
  const rig = remakeRig(t);
  const { store, clock, orbs, log } = rig;
  await clock.advance(T.markMs + 100);
  assert.equal(store.phase, 'intro');
  await loseNow(rig);
  assert.equal(store.phase, 'docked', 'the loss ended the entrance');
  rig.dock();
  await clock.advance(FIRST_WAIT);
  assert.equal(orbs.length, 2, 'made anew once docked');
  assert.equal(orbs[1].named('show').length, 1);
  assert.equal(log.runs, 1, 'no second entrance');
});

test('Jarvis off: no remake', async (t) => {
  const rig = remakeRig(t);
  const { clock, orbs, handle } = rig;
  await docked(rig);
  await loseNow(rig);
  handle.dispose();
  await clock.advance(60000);
  assert.equal(orbs.length, 1);
});

test('the phone layout: no remake there; back on the desktop the normal path makes one', async (t) => {
  const rig = remakeRig(t);
  const { clock, orbs, media } = rig;
  await docked(rig);
  media.set(true);
  await loseNow(rig);
  await clock.advance(60000);
  assert.equal(orbs.length, 1, 'no frame in the phone layout');
  assert.equal(document.body.dataset.jarvisOrb, 'lost');
  media.set(false);
  await clock.advance(FIRST_WAIT);
  assert.equal(orbs.length, 2, 'the desktop again: made anew after the wait');
});

test('the start disposed during the wait: no frame is made afterwards', async (t) => {
  const rig = remakeRig(t);
  const { clock, orbs, handle } = rig;
  await docked(rig);
  await loseNow(rig);
  await clock.advance(FIRST_WAIT / 2);
  handle.dispose();
  assert.equal(clock.pending(), 0, 'the wait is cleared');
  await clock.advance(FIRST_WAIT * 4);
  assert.equal(orbs.length, 1);
  assert.equal(
    document.body.hasAttribute('data-jarvis-orb'),
    false,
    'off leaves no mark',
  );
});
