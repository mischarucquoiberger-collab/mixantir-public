// The last resort (src/jarvis/start.js): his talk could not be mounted (it
// threw, or its root or slot is missing), so the old bar is back whole. It
// looks as the phone layout does, with no orb over the bar's field, and the
// person is told once, in the app's brief notice, when the old bar can be
// seen: docked on the desktop layout. Fake orbs and a fake clock: no frame,
// no WebGL, no sound.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORB_HEALTH_MS } from './start.js';
import { JARVIS_TIMES } from './timeline.js';
import { HOST_WORDS } from './talk/words.js';
import { remakeRig } from '../testSupport/jarvisRemakeFakes.mjs';

const T = JARVIS_TIMES;
/** From the start to docked: the mark, the quiet entrance, the ready race. */
const TO_DOCKED_MS = T.markMs + 1000 + 100;
/** The one sentence, through the rig's translator. */
const SENTENCE = `«${HOST_WORDS.talkFailed}»`;

/** The console lines of the test, kept off the test's output. */
function quietWarn(t) {
  const warn = console.warn;
  const warned = [];
  console.warn = (...args) => warned.push(args);
  t.after(() => (console.warn = warn));
  return warned;
}

test('the sentence is the one of the release note', () => {
  assert.equal(
    HOST_WORDS.talkFailed,
    'Jarvis could not start his conversation. The old bar is here instead.',
  );
});

test('the mount throws during the entrance: the console line at once, the notice only at the dock, and never again', async (t) => {
  const warned = quietWarn(t);
  const rig = remakeRig(t, { mountThrows: true, entranceMs: 8000 });
  const { store, clock, notices, media } = rig;
  await clock.advance(T.markMs + 100);
  assert.equal(store.phase, 'intro', 'the entrance covers the page');
  assert.equal(store.talk, 'failed');
  assert.equal(warned.length, 1, 'the console line where it failed');
  assert.deepEqual(notices, [], 'no notice nobody can see');
  await clock.advance(8000 - 200);
  assert.equal(store.phase, 'intro');
  assert.deepEqual(notices, [], 'still none while the entrance plays');
  await clock.advance(200 + 1100);
  assert.equal(store.phase, 'docked');
  assert.deepEqual(notices, [SENTENCE], 'exactly one, at the dock');
  // The phone layout and back, and a long while: never a second one.
  media.set(true);
  media.set(false);
  await clock.advance(60000);
  assert.deepEqual(notices, [SENTENCE]);
  assert.equal(warned.length, 1);
});

test('the mount throws when he is already docked: one notice at once', async (t) => {
  quietWarn(t);
  const rig = remakeRig(t, { phone: true, mountThrows: true });
  const { store, clock, notices, media } = rig;
  await clock.advance(TO_DOCKED_MS);
  assert.equal(store.phase, 'docked');
  assert.equal(store.talk, 'none', 'the phone layout mounts nothing');
  assert.deepEqual(notices, []);
  // The desktop layout: the talk is mounted soon after, and that throws.
  media.set(false);
  await clock.advance(50);
  assert.equal(store.talk, 'failed');
  assert.deepEqual(notices, [SENTENCE], 'said at the failure itself');
  await clock.advance(60000);
  assert.equal(notices.length, 1);
});

test('the phone layout: the old bar is its design, so nothing is ever said', async (t) => {
  quietWarn(t);
  const rig = remakeRig(t, { phone: true, mountThrows: true });
  const { store, clock, notices } = rig;
  await clock.advance(TO_DOCKED_MS + 60000);
  assert.equal(store.talk, 'none');
  assert.deepEqual(notices, []);
});

test('failed on the desktop, docked in the phone layout: said when the window comes back to the desktop', async (t) => {
  quietWarn(t);
  const rig = remakeRig(t, { mountThrows: true, entranceMs: 8000 });
  const { store, clock, notices, media } = rig;
  await clock.advance(T.markMs + 100);
  assert.equal(store.talk, 'failed');
  media.set(true);
  await clock.advance(9000);
  assert.equal(store.phase, 'docked');
  assert.equal(store.talk, 'failed', 'the phone layout keeps the state');
  assert.deepEqual(notices, [], 'not in the phone layout');
  media.set(false);
  assert.deepEqual(notices, [SENTENCE], 'the desktop again: said now');
  media.set(true);
  media.set(false);
  assert.equal(notices.length, 1, 'once per page');
});

for (const missing of ['root', 'slot']) {
  test(`the talk's ${missing} missing at the mount: the same last resort, said once at the dock`, async (t) => {
    const warned = quietWarn(t);
    const rig = remakeRig(t, { missing });
    const { store, clock, notices, mounts, orbs } = rig;
    await clock.advance(T.markMs + 100);
    assert.equal(store.talk, 'failed', 'not "none": this is the fault');
    assert.equal(mounts.length, 0, 'nothing was mounted');
    assert.equal(warned.length, 1, 'the console line at once');
    assert.deepEqual(notices, [], 'not during the entrance');
    await clock.advance(1000);
    assert.equal(store.phase, 'docked');
    assert.deepEqual(notices, [SENTENCE]);
    assert.equal(orbs[0].named('show').length, 0, 'no orb over the bar');
    assert.ok(orbs[0].named('hide').length >= 1, 'the orb is hidden');
  });
}

test('a caller without his talk (mountTalk null): nothing is said and nothing changes', async (t) => {
  const warned = quietWarn(t);
  const rig = remakeRig(t, { withTalk: false });
  const { store, clock, notices } = rig;
  await clock.advance(TO_DOCKED_MS + 60000);
  assert.equal(store.talk, 'none');
  assert.deepEqual(notices, []);
  assert.equal(warned.length, 0);
});

test('a talk that mounts says nothing', async (t) => {
  const rig = remakeRig(t);
  await rig.clock.advance(TO_DOCKED_MS);
  assert.equal(rig.store.talk, 'mounted');
  assert.deepEqual(rig.notices, []);
});

test('in the last resort the orb is hidden and not driven, his voice answers without it, and a lost orb is not made anew', async (t) => {
  quietWarn(t);
  const rig = remakeRig(t, { mountThrows: true });
  const { store, clock, orbs, speakers } = rig;
  await clock.advance(TO_DOCKED_MS);
  // Even if a dock said it were there, the orb stays away from the bar.
  rig.dock();
  const orb = orbs[0];
  assert.equal(orb.named('show').length, 0, 'never shown over the old bar');
  assert.ok(orb.named('hide').length >= 1, 'hidden');
  const told = orb.calls.length;
  for (const mood of ['listening', 'thinking', 'speaking', 'idle'])
    store.setMood(mood);
  store.setDockRect({ x: 600, y: 700, size: 80 }, 0);
  store.setTalkRect({ x: 640, y: 420, size: 160 });
  assert.deepEqual(
    orb.calls.slice(told),
    [],
    'a mood, a dock or a talk place reaches no frame',
  );
  assert.equal(speakers.length, 1, 'his voice still answers the old chat');
  assert.equal(speakers[0].options.orb(), null, 'and drives no orb');
  assert.equal(rig.state().dockVisible, true, 'the fake dock says it is there');

  // Lost now: disposed, and no frame is planned or made.
  rig.lose(orb);
  await clock.advance(ORB_HEALTH_MS);
  assert.deepEqual(orb.calls.at(-1), ['dispose']);
  await clock.advance(60000);
  assert.equal(orbs.length, 1, 'a lost orb stays lost');
  assert.equal(rig.state().orbRemakes, 0);
  assert.equal(clock.pending(), 0, 'nothing waits to make one');
});
