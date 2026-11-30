// The launch overlay's reducer (SPEC 6): the normal run with its exact
// effects, both orders of server and video, Escape, every limit, events out
// of order and repeated, failures in every phase, and a property test over
// random event orders.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  INTRO_EFFECTS,
  INTRO_LIMITS,
  INTRO_PHASES,
  acceptsEscape,
  canSkipVideo,
  createIntroState,
  endClosesLauncher,
  holdsWindow,
  isIntroOver,
  isPageHeld,
  step,
} from '../src/core/introState.js';

const URL_ = 'http://localhost:4173/';

/**
 * Feeds events one by one. A timer event without an id gets the id of the
 * timer that is armed now (as the driver would fire it).
 */
function run(events, options = {}) {
  let state = createIntroState({ t0: 0, ...options });
  const all = [];
  const each = [];
  for (const raw of events) {
    const event = { ...raw };
    if (event.type === 'timer' && event.id === undefined)
      event.id = state.timers[event.name];
    const out = step(state, event);
    state = out.state;
    all.push(...out.effects);
    each.push(out.effects);
  }
  return { state, effects: all, each };
}

const types = (effects) => effects.map((e) => e.type);
const sends = (effects) =>
  effects.filter((e) => e.type === 'send').map((e) => e.command);
const logs = (effects) =>
  effects.filter((e) => e.type === 'log').map((e) => e.text);
const ofType = (effects, type) => effects.filter((e) => e.type === type);

/** The events of a launch up to the loading page with the page alive. */
const UNTIL_PAGE = [
  { type: 'start', at: 0 },
  { type: 'hello', at: 150 },
  { type: 'overlay-loaded', at: 200 },
  { type: 'first-frame', at: 380 },
  { type: 'playing', at: 450 },
  { type: 'server-ready', url: URL_, at: 3000 },
  {
    type: 'video-done',
    reason: 'ended',
    dropped: 0,
    total: 714,
    waits: 0,
    at: 24_300,
  },
  { type: 'page-stage', stage: 'boot', load: 1, at: 24_800 },
];

test('the limits and names are the ones SPEC 6 gives', () => {
  assert.deepEqual(
    { ...INTRO_LIMITS },
    {
      show: 1200,
      hello: 1500,
      cold: 5000,
      screen: 1500,
      video: 40_000,
      page: 60_000,
      finale: 8_000,
      veil: 1_000,
      release: 10_000,
      abort: 500,
      overall: 200_000,
    },
  );
  assert.ok(Object.isFrozen(INTRO_LIMITS));
  assert.deepEqual(
    [...INTRO_PHASES].sort(),
    [
      'attach',
      'broken',
      'done',
      'finale',
      'handoff',
      'logo',
      'shown',
      'video',
    ].sort(),
  );
});

test('the normal run, in order, with its exact effects', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'ready', load: 1, at: 30_000 },
    { type: 'page-stage', stage: 'settled', load: 1, at: 31_000 },
    { type: 'covered', at: 32_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 32_040 },
    { type: 'released', at: 34_300 },
  ]);
  const expected = [
    // start
    [
      { type: 'log', text: 'intro start mode=video sound=on ms=0' },
      { type: 'set-muted', muted: false },
      { type: 'arm', name: 'show', ms: 1200, id: 1 },
      { type: 'arm', name: 'overall', ms: 200_000, id: 2 },
    ],
    // hello
    [
      {
        type: 'send',
        command: {
          type: 'init',
          mode: 'video',
          sound: true,
          phase: 'wait',
          finale: 'light',
          songEffects: true,
          songContinues: true,
        },
      },
    ],
    // overlay-loaded: the page has spoken already, no hello limit
    [],
    // first-frame
    [
      { type: 'clear', name: 'show' },
      { type: 'show-window', focus: true },
      { type: 'log', text: 'intro shown ms=380 reason=first-frame' },
      { type: 'send', command: { type: 'play' } },
      { type: 'arm', name: 'video', ms: 40_000, id: 3 },
    ],
    // playing
    [{ type: 'log', text: 'intro playing ms=450' }],
    // server-ready during the video: progress only, no load
    [{ type: 'send', command: { type: 'stage', stage: 'server' } }],
    // video-done: now the page loads
    [
      { type: 'clear', name: 'video' },
      {
        type: 'log',
        text: 'intro video-done reason=ended dropped=0 total=714 waits=0 ms=24300',
      },
      { type: 'load-page', url: URL_ },
      { type: 'log', text: 'intro page-load ms=24300' },
      { type: 'send', command: { type: 'stage', stage: 'page' } },
      { type: 'arm', name: 'page', ms: 60_000, id: 4 },
    ],
    // the page's first stage
    [
      { type: 'log', text: 'intro page-first stage=boot ms=24800' },
      { type: 'send', command: { type: 'stage', stage: 'boot' } },
    ],
    [{ type: 'send', command: { type: 'stage', stage: 'ready' } }],
    // settled: the overlay decides when its finale starts; the shell waits
    [
      { type: 'send', command: { type: 'stage', stage: 'settled' } },
      { type: 'log', text: 'intro settled ms=31000' },
      { type: 'clear', name: 'page' },
      { type: 'arm', name: 'finale', ms: 8000, id: 5 },
    ],
    // covered: step one of the handoff
    [
      { type: 'clear', name: 'finale' },
      { type: 'page-attr', value: 'cover' },
      { type: 'arm', name: 'veil', ms: 1000, id: 6 },
      { type: 'log', text: 'intro handoff ms=32000' },
    ],
    // the page's veil: step two
    [
      { type: 'clear', name: 'veil' },
      { type: 'remove-overlay' },
      { type: 'focus-page' },
      { type: 'page-attr', value: 'go' },
      { type: 'restore-background' },
      { type: 'log', text: 'intro removed ms=32040 veil=page wait=40' },
      { type: 'arm', name: 'release', ms: 10_000, id: 7 },
    ],
    // released: the contents are closed
    [
      { type: 'clear', name: 'release' },
      { type: 'close-overlay' },
      { type: 'clear', name: 'overall' },
      { type: 'log', text: 'intro end reason=ready ms=34300 veil=40' },
      { type: 'ended', reason: 'ready', revealed: true, launcher: false },
    ],
  ];
  assert.equal(each.length, expected.length);
  for (let i = 0; i < expected.length; i += 1)
    assert.deepEqual(each[i], expected[i], `step ${i}`);
  assert.equal(state.phase, 'done');
  assert.deepEqual(state.timers, {});
  assert.equal(isIntroOver(state), true);
  assert.equal(holdsWindow(state), false);
});

test('every effect the reducer emits is a declared one', () => {
  const { effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'timer', name: 'veil', at: 31_300 },
    { type: 'timer', name: 'release', at: 35_300 },
  ]);
  for (const effect of effects)
    assert.ok(INTRO_EFFECTS.includes(effect.type), effect.type);
});

test('an end-to-end run mutes the overlay and never focuses the window', () => {
  const { effects } = run(UNTIL_PAGE.slice(0, 4), { e2e: true });
  assert.deepEqual(ofType(effects, 'set-muted'), [
    { type: 'set-muted', muted: true },
  ]);
  assert.deepEqual(ofType(effects, 'show-window'), [
    { type: 'show-window', focus: false },
  ]);
  assert.equal(logs(effects)[0], 'intro start mode=video sound=on e2e=1 ms=0');
});

test('Opening Sound off mutes; Opening Video off starts in loading mode', () => {
  const { effects } = run(UNTIL_PAGE.slice(0, 2), {
    mode: 'loading',
    sound: false,
  });
  assert.deepEqual(ofType(effects, 'set-muted'), [
    { type: 'set-muted', muted: true },
  ]);
  assert.deepEqual(sends(effects)[0], {
    type: 'init',
    mode: 'loading',
    sound: false,
    phase: 'wait',
    finale: 'light',
    songEffects: true,
    songContinues: true,
  });
  assert.equal(logs(effects)[0], 'intro start mode=loading sound=off ms=0');
});

test('a server that is ready during the video waits for video-done', () => {
  const { each, state } = run(UNTIL_PAGE.slice(0, 6));
  assert.equal(state.phase, 'video');
  assert.equal(state.pageRequested, false);
  assert.equal(isPageHeld(state), true);
  assert.equal(
    each.flat().some((e) => e.type === 'load-page'),
    false,
  );
});

test('a server that is ready after video-done loads the page at once', () => {
  const events = [
    ...UNTIL_PAGE.slice(0, 5),
    { type: 'video-done', reason: 'ended', total: 746, at: 24_300 },
    { type: 'server-ready', url: URL_, at: 40_000 },
  ];
  const { each, state } = run(events);
  assert.equal(
    each[5].some((e) => e.type === 'load-page'),
    false,
  );
  assert.deepEqual(each[6], [
    { type: 'send', command: { type: 'stage', stage: 'server' } },
    { type: 'load-page', url: URL_ },
    { type: 'log', text: 'intro page-load ms=40000' },
    { type: 'send', command: { type: 'stage', stage: 'page' } },
    { type: 'arm', name: 'page', ms: 60_000, id: 4 },
  ]);
  assert.equal(state.phase, 'logo');
  assert.equal(isPageHeld(state), false);
});

test('Escape during the video sends one skip; at other times nothing', () => {
  const before = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 10 },
    { type: 'escape', at: 20 },
  ]);
  assert.equal(sends(before.effects).length, 1); // only init
  assert.equal(acceptsEscape(before.state), false);

  const during = run([...UNTIL_PAGE.slice(0, 5), { type: 'escape', at: 5000 }]);
  assert.equal(acceptsEscape(run(UNTIL_PAGE.slice(0, 5)).state), true);
  assert.deepEqual(sends(during.each.at(-1)), [{ type: 'skip' }]);
  assert.deepEqual(logs(during.each.at(-1)), ['intro skip ms=5000']);
  // Skip Opening goes off; Escape is still read until the handoff.
  assert.equal(canSkipVideo(during.state), false);
  assert.equal(acceptsEscape(during.state), true);

  const twice = run([
    ...UNTIL_PAGE.slice(0, 5),
    { type: 'escape', at: 5000 },
    { type: 'escape', at: 5100 },
    { type: 'video-done', reason: 'skipped', dropped: 0, total: 150, at: 5300 },
    { type: 'escape', at: 6000 },
  ]);
  // One skip for the video; the Escape during the loading page is passed on
  // (the overlay silences the song, SPEC 11 point 5).
  assert.equal(sends(twice.effects).filter((c) => c.type === 'skip').length, 2);
  assert.deepEqual(sends(twice.each.at(-1)), [{ type: 'skip' }]);
  assert.deepEqual(logs(twice.each.at(-1)), [
    'intro escape ms=6000 phase=logo',
  ]);
  assert.equal(twice.state.phase, 'logo');
  assert.ok(
    logs(twice.effects).includes(
      'intro video-done reason=skipped dropped=0 total=150 waits=0 ms=5300',
    ),
  );
});

test('the show limit shows the window without a first frame', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 100 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'first-frame', at: 1500 },
  ]);
  assert.deepEqual(each[2], [
    { type: 'show-window', focus: true },
    { type: 'log', text: 'intro shown ms=1200 reason=show-limit' },
    { type: 'send', command: { type: 'play' } },
    { type: 'arm', name: 'video', ms: 40_000, id: 3 },
  ]);
  assert.deepEqual(each[3], []); // the late first frame changes nothing
  assert.equal(state.phase, 'shown');
});

// SPEC 13.3 point 20c (the breaker: with the overlay script broken the window
// was shown empty at 1.38 s and the start window took over only at 1.74 s):
// before the overlay's first hello the show limit does not show the window;
// it stays at opacity 0 until hello, or until the overlay counts as broken.
test('the show limit before hello keeps the window unseen; hello shows it and plays', () => {
  const { each } = run([
    { type: 'start', at: 0 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'hello', at: 1400 },
  ]);
  assert.deepEqual(each[1], [
    { type: 'log', text: 'intro show-held reason=no-hello ms=1200' },
    // The overlay page has not even loaded: its renderer may be starting
    // cold, so hello gets the longer limit (round 1 of the review).
    { type: 'arm', name: 'hello', ms: 5000, id: 3 },
  ]);
  assert.deepEqual(each[2], [
    { type: 'clear', name: 'hello' },
    {
      type: 'send',
      command: {
        type: 'init',
        mode: 'video',
        sound: true,
        phase: 'wait',
        finale: 'light',
        songEffects: true,
        songContinues: true,
      },
    },
    { type: 'show-window', focus: true },
    { type: 'log', text: 'intro shown ms=1400 reason=show-limit' },
    { type: 'send', command: { type: 'play' } },
    { type: 'arm', name: 'video', ms: 40_000, id: 4 },
  ]);
});

test('a broken overlay is never shown: no hello, then the launcher with the window hidden', () => {
  const { each, effects, state } = run([
    { type: 'start', at: 0 },
    { type: 'overlay-loaded', at: 300 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'first-frame', at: 1300 }, // no script spoke: nothing counts
    { type: 'timer', name: 'hello', at: 1800 },
  ]);
  assert.deepEqual(each[2], [
    { type: 'log', text: 'intro show-held reason=no-hello ms=1200' },
  ]);
  assert.equal(ofType(effects, 'show-window').length, 0);
  assert.equal(state.shown, false);
  assert.equal(state.phase, 'broken');
  assert.deepEqual(ofType(effects, 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'overlay-failed', hideWindow: true },
  ]);
});

test('commands wait for the first hello and keep their order', () => {
  const { each } = run([
    { type: 'start', at: 0 },
    { type: 'server-ready', url: URL_, at: 50 },
    { type: 'sound', on: false, at: 60 },
    { type: 'hello', at: 100 },
  ]);
  assert.deepEqual(sends(each[1]), []);
  assert.deepEqual(each[2], [{ type: 'set-muted', muted: true }]);
  assert.deepEqual(sends(each[3]), [
    {
      type: 'init',
      mode: 'video',
      sound: false,
      phase: 'wait',
      finale: 'light',
      songEffects: true,
      songContinues: true,
    },
    { type: 'stage', stage: 'server' },
    { type: 'sound', on: false },
  ]);
});

test('no hello at all: the overlay counts as failed', () => {
  const loaded = run([
    { type: 'start', at: 0 },
    { type: 'overlay-loaded', at: 300 },
    { type: 'timer', name: 'hello', at: 1800 },
  ]);
  assert.deepEqual(loaded.each[1], [
    { type: 'arm', name: 'hello', ms: 1500, id: 3 },
  ]);
  assert.equal(loaded.state.phase, 'broken');
  assert.deepEqual(types(loaded.each[2]), [
    'clear',
    'remove-overlay',
    'restore-background',
    'close-overlay',
    'log',
    'fallback-launcher',
  ]);
  assert.deepEqual(ofType(loaded.each[2], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'overlay-failed', hideWindow: true },
  ]);
  assert.equal(logs(loaded.each[2])[0], 'intro broken reason=no-hello ms=1800');
  // The overall limit is still armed: broken always ends in done.
  assert.deepEqual(Object.keys(loaded.state.timers), ['overall']);
});

test('the video limit skips and goes on to the loading page', () => {
  const { each, state } = run([
    ...UNTIL_PAGE.slice(0, 6),
    { type: 'timer', name: 'video', at: 40_380 },
  ]);
  assert.deepEqual(sends(each.at(-1)), [
    { type: 'skip' },
    { type: 'stage', stage: 'page' },
  ]);
  assert.ok(
    logs(each.at(-1)).includes(
      'intro video-done reason=limit dropped=0 total=0 waits=0 ms=40380',
    ),
  );
  assert.equal(state.phase, 'logo');
  assert.equal(state.pageRequested, true);
});

test('the page limit asks for the finale, the finale limit forces the handoff', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'timer', name: 'page', at: 84_300 },
    { type: 'timer', name: 'finale', at: 92_300 },
    { type: 'timer', name: 'veil', at: 92_600 },
    { type: 'timer', name: 'release', at: 96_600 },
  ]);
  assert.deepEqual(each[8], [
    { type: 'send', command: { type: 'finale' } },
    { type: 'log', text: 'intro finale-forced reason=page-limit ms=84300' },
    { type: 'arm', name: 'finale', ms: 8000, id: 5 },
  ]);
  assert.deepEqual(each[9], [
    { type: 'page-attr', value: 'cover' },
    { type: 'arm', name: 'veil', ms: 1000, id: 6 },
    { type: 'log', text: 'intro handoff ms=92300 forced=finale-limit' },
  ]);
  assert.deepEqual(types(each[10]), [
    'remove-overlay',
    'focus-page',
    'page-attr',
    'restore-background',
    'log',
    'arm',
  ]);
  assert.equal(logs(each[10])[0], 'intro removed ms=92600 veil=limit wait=300');
  assert.deepEqual(each[11], [
    { type: 'close-overlay' },
    { type: 'clear', name: 'overall' },
    { type: 'log', text: 'intro end reason=finale-limit ms=96600 veil=300' },
    { type: 'ended', reason: 'finale-limit', revealed: true, launcher: false },
  ]);
  assert.equal(state.phase, 'done');
});

test('covered after a forced finale with a silent page hands over at once', () => {
  const { each, state } = run([
    ...UNTIL_PAGE.slice(0, 7),
    { type: 'timer', name: 'page', at: 84_300 },
    { type: 'covered', at: 85_000 },
  ]);
  assert.deepEqual(each.at(-1), [
    { type: 'clear', name: 'finale' },
    { type: 'page-attr', value: 'cover' },
    { type: 'arm', name: 'veil', ms: 1000, id: 6 },
    { type: 'log', text: 'intro handoff ms=85000 forced=page-limit' },
  ]);
  assert.equal(state.phase, 'handoff');
});

test('the finale limit after settled forces the handoff when covered never comes', () => {
  const { state, effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'timer', name: 'finale', at: 38_000 },
  ]);
  assert.equal(state.phase, 'handoff');
  assert.deepEqual(sends(effects).at(-1), { type: 'finale' });
  assert.ok(
    logs(effects).includes('intro handoff ms=38000 forced=finale-limit'),
  );
});

test('the overall limit reveals a loaded page or falls back to the launcher', () => {
  const withPage = run([
    ...UNTIL_PAGE,
    { type: 'timer', name: 'overall', at: 200_000 },
  ]);
  assert.deepEqual(withPage.each.at(-1), [
    { type: 'clear', name: 'page' },
    { type: 'remove-overlay' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
    { type: 'restore-background' },
    { type: 'close-overlay' },
    { type: 'log', text: 'intro end reason=total-limit ms=200000' },
    { type: 'ended', reason: 'total-limit', revealed: true, launcher: false },
  ]);

  const noServer = run([
    ...UNTIL_PAGE.slice(0, 5),
    { type: 'video-done', reason: 'ended', total: 746, at: 24_300 },
    { type: 'timer', name: 'overall', at: 200_000 },
    { type: 'server-ready', url: URL_, at: 210_000 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 211_000 },
    { type: 'page-stage', stage: 'ready', load: 1, at: 212_000 },
  ]);
  // The window was shown long ago: it stays, with the launcher above it.
  assert.deepEqual(ofType(noServer.each[6], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'total-limit', hideWindow: false },
  ]);
  // The page still loads when the server comes, and is told the overlay is gone.
  assert.deepEqual(noServer.each[7], [
    { type: 'load-page', url: URL_ },
    { type: 'log', text: 'intro page-load ms=210000 late=1' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
  ]);
  // The launcher that stood in since the limit goes with the page's first
  // word (it stayed open for good before).
  assert.deepEqual(noServer.each[8], [
    { type: 'log', text: 'intro page-first stage=boot ms=211000' },
    { type: 'close-launcher' },
    { type: 'log', text: 'intro launcher-closed ms=211000' },
    { type: 'page-attr', value: 'gone' },
  ]);
  assert.deepEqual(noServer.each[9], []);
  assert.equal(noServer.state.phase, 'done');
});

test('the overall limit with a ready server during the video loads the page now', () => {
  const { each, state } = run([
    ...UNTIL_PAGE.slice(0, 6),
    { type: 'timer', name: 'overall', at: 200_000 },
  ]);
  assert.deepEqual(each.at(-1), [
    { type: 'clear', name: 'video' },
    { type: 'remove-overlay' },
    { type: 'load-page', url: URL_ },
    { type: 'log', text: 'intro page-load ms=200000 late=1' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
    { type: 'restore-background' },
    { type: 'close-overlay' },
    { type: 'log', text: 'intro end reason=total-limit ms=200000' },
    { type: 'ended', reason: 'total-limit', revealed: true, launcher: false },
  ]);
  assert.equal(state.phase, 'done');
});

test('an overlay failure with a ready server loads the page at once', () => {
  const { each, state } = run([
    ...UNTIL_PAGE.slice(0, 6),
    { type: 'overlay-failed', reason: 'gone-crashed', at: 5000 },
  ]);
  assert.deepEqual(each.at(-1), [
    { type: 'clear', name: 'video' },
    { type: 'remove-overlay' },
    { type: 'load-page', url: URL_ },
    { type: 'log', text: 'intro page-load ms=5000 late=1' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
    { type: 'restore-background' },
    { type: 'close-overlay' },
    { type: 'log', text: 'intro broken reason=gone-crashed ms=5000' },
    { type: 'clear', name: 'overall' },
    { type: 'log', text: 'intro end reason=overlay-failed ms=5000' },
    {
      type: 'ended',
      reason: 'overlay-failed',
      revealed: true,
      launcher: false,
    },
  ]);
  assert.equal(state.phase, 'done');
  assert.equal(state.launcher, false);
});

test('the veil limit removes the overlay when the page never shows its veil', () => {
  const { state, effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'timer', name: 'veil', at: 31_300 },
  ]);
  assert.equal(state.removed, true);
  assert.ok(
    logs(effects).includes('intro removed ms=31300 veil=limit wait=300'),
  );
  assert.equal(state.handoff, 'removed');
});

test('the release limit closes the overlay when released never comes', () => {
  const { state, effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_050 },
    { type: 'timer', name: 'release', at: 35_050 },
  ]);
  assert.equal(state.phase, 'done');
  assert.equal(state.closed, true);
  assert.ok(logs(effects).includes('intro end reason=ready ms=35050 veil=50'));
});

test('a second hello gets the current phase and never a second play', () => {
  const phases = [];
  let state = createIntroState({ t0: 0 });
  const feed = (event) => {
    const out = step(state, event);
    state = out.state;
    return out.effects;
  };
  feed({ type: 'start', at: 0 });
  phases.push(sends(feed({ type: 'hello', at: 1 }))[0].phase);
  feed({ type: 'first-frame', at: 2 });
  feed({ type: 'playing', at: 3 });
  const again = feed({ type: 'hello', at: 4 });
  phases.push(sends(again)[0].phase);
  assert.equal(
    sends(again).some((c) => c.type === 'play'),
    false,
  );
  feed({ type: 'server-ready', url: URL_, at: 5 });
  feed({ type: 'video-done', reason: 'ended', at: 6 });
  feed({ type: 'page-stage', stage: 'boot', load: 1, at: 7 });
  const third = feed({ type: 'hello', at: 8 });
  phases.push(sends(third)[0].phase);
  // The progress so far is replayed after init.
  assert.deepEqual(
    sends(third).map((c) => c.stage ?? c.type),
    ['init', 'server', 'page', 'boot'],
  );
  feed({ type: 'page-stage', stage: 'settled', load: 1, at: 9 });
  phases.push(sends(feed({ type: 'hello', at: 10 }))[0].phase);
  assert.deepEqual(phases, ['wait', 'play', 'logo', 'finale']);
});

test('repeated and out-of-order overlay events are ignored', () => {
  const { state, effects } = run([
    { type: 'hello', at: 0 }, // before start
    { type: 'start', at: 1 },
    { type: 'playing', at: 2 }, // before shown
    { type: 'covered', at: 3 }, // during attach
    { type: 'released', at: 4 },
    { type: 'hello', at: 5 },
    { type: 'first-frame', at: 6 },
    { type: 'first-frame', at: 7 },
    { type: 'playing', at: 8 },
    { type: 'playing', at: 9 },
    { type: 'covered', at: 10 }, // during the video
    { type: 'video-done', reason: 'ended', at: 11 },
    { type: 'video-done', reason: 'error', at: 12 },
    { type: 'timer', name: 'show', id: 1, at: 13 }, // stale id
    { type: 'timer', name: 'nonsense', id: 99, at: 14 },
    { type: 'bogus', at: 15 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 16 }, // no page asked for
  ]);
  assert.equal(ofType(effects, 'show-window').length, 1);
  assert.equal(sends(effects).filter((c) => c.type === 'play').length, 1);
  assert.equal(
    logs(effects).filter((t) => t.startsWith('intro video-done')).length,
    1,
  );
  assert.equal(
    logs(effects).filter((t) => t.startsWith('intro playing')).length,
    1,
  );
  assert.equal(state.phase, 'logo');
  assert.equal(state.covered, false);
  assert.equal(state.released, false);
});

test('a video-done before the first frame counts once the window is shown', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 10 },
    { type: 'video-done', reason: 'error', at: 20 },
    { type: 'first-frame', at: 30 },
  ]);
  assert.deepEqual(each[2], []);
  assert.deepEqual(types(each[3]), [
    'clear',
    'show-window',
    'log',
    'send',
    'arm',
    'clear',
    'log',
  ]);
  assert.equal(state.phase, 'logo');
});

test('stages of an older page load are ignored; a new load gets the attribute again', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    // The page reloads before its veil: load 2 gets `cover` again.
    { type: 'page-stage', stage: 'boot', load: 2, at: 31_100 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_150 }, // stale
    { type: 'page-stage', stage: 'veil', load: 2, at: 31_200 },
  ]);
  assert.deepEqual(each[10], [{ type: 'page-attr', value: 'cover' }]);
  assert.deepEqual(each[11], []);
  assert.equal(ofType(each[12], 'remove-overlay').length, 1);
  assert.equal(state.handoff, 'removed');
});

test('covered before the page has spoken waits for its first stage', () => {
  const { each, state } = run([
    ...UNTIL_PAGE.slice(0, 7),
    { type: 'covered', at: 25_000 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 26_000 },
  ]);
  assert.deepEqual(each[7], []);
  assert.deepEqual(types(each[8]), ['log', 'clear', 'page-attr', 'arm', 'log']);
  assert.equal(logs(each[8])[0], 'intro page-first stage=boot ms=26000');
  assert.equal(state.phase, 'handoff');
});

test('covered with a page that never speaks: the page limit hands over', () => {
  const { effects, state } = run([
    ...UNTIL_PAGE.slice(0, 7),
    { type: 'covered', at: 25_000 },
    { type: 'timer', name: 'page', at: 84_300 },
  ]);
  assert.equal(state.phase, 'handoff');
  assert.ok(logs(effects).includes('intro handoff ms=84300 forced=page-limit'));
});

test('released before the removal closes the overlay right after it', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'released', at: 31_100 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_200 },
  ]);
  assert.deepEqual(each[10], []);
  assert.deepEqual(types(each[11]), [
    'clear',
    'remove-overlay',
    'focus-page',
    'page-attr',
    'restore-background',
    'log',
    'close-overlay',
    'clear',
    'log',
    'ended',
  ]);
  assert.equal(state.phase, 'done');
});

// SPEC 17.2 point 6: the opening ends with its picture. The overlay says
// `released` when its picture is released and whether its song plays on;
// the opening ends then (`intro end reason=ready` as before), and a song
// that plays on is handed to the song session with the overlay's contents
// (never closed by the opening).
test('released with a song that plays on: the opening ends, the contents goes to the song session', () => {
  const { each, state, effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'released', song: true, place: 41.27, length: 81.6, at: 31_100 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_200 },
  ]);
  assert.deepEqual(each[10], []);
  assert.deepEqual(each[11], [
    { type: 'clear', name: 'veil' },
    { type: 'remove-overlay' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'go' },
    { type: 'restore-background' },
    { type: 'log', text: 'intro removed ms=31200 veil=page wait=200' },
    { type: 'hand-song', song: { place: 41.27, length: 81.6 } },
    { type: 'clear', name: 'overall' },
    { type: 'log', text: 'intro end reason=ready ms=31200 veil=200' },
    { type: 'ended', reason: 'ready', revealed: true, launcher: false },
  ]);
  assert.equal(ofType(effects, 'close-overlay').length, 0);
  assert.equal(state.phase, 'done');
  assert.equal(state.closed, true);
  // After the removal: released with its song, the same.
  const late = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_200 },
    { type: 'released', song: true, place: 10, at: 31_300 },
  ]);
  assert.deepEqual(late.each.at(-1).slice(0, 2), [
    { type: 'clear', name: 'release' },
    { type: 'hand-song', song: { place: 10, length: null } },
  ]);
  assert.equal(late.state.endReason, 'ready');
  // The release limit is SPEC 11.4 point 38's 10 s again: released comes
  // with the picture, no longer at the song's end.
  assert.equal(INTRO_LIMITS.release, 10_000);
});

test('a song that plays on is never handed over on the abort or the restart path', () => {
  const failed = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'failed', load: 1, at: 26_000 },
    { type: 'released', song: true, place: 3, length: 81.6, at: 26_300 },
  ]);
  assert.equal(ofType(failed.effects, 'hand-song').length, 0);
  assert.equal(ofType(failed.effects, 'close-overlay').length, 1);
  const restarted = run([
    ...UNTIL_PAGE,
    { type: 'restart', at: 26_000 },
    { type: 'released', song: true, at: 26_250 },
  ]);
  assert.equal(ofType(restarted.effects, 'hand-song').length, 0);
  assert.equal(ofType(restarted.effects, 'close-overlay').length, 1);
  // No released at all after the removal: the limit closes it (song cut).
  const silent = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_200 },
    { type: 'timer', name: 'release', at: 41_200 },
  ]);
  assert.equal(ofType(silent.effects, 'hand-song').length, 0);
  assert.equal(ofType(silent.effects, 'close-overlay').length, 1);
});

test('a page that reports failed ends the intro at once (abort)', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'failed', load: 1, at: 26_000 },
    { type: 'released', at: 26_300 },
  ]);
  assert.deepEqual(each[8], [
    { type: 'clear', name: 'page' },
    { type: 'send', command: { type: 'abort' } },
    { type: 'log', text: 'intro abort reason=page-failed ms=26000' },
    { type: 'arm', name: 'abort', ms: 500, id: 5 },
  ]);
  assert.deepEqual(each[9], [
    { type: 'clear', name: 'abort' },
    { type: 'remove-overlay' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
    { type: 'restore-background' },
    { type: 'close-overlay' },
    { type: 'clear', name: 'overall' },
    { type: 'log', text: 'intro end reason=page-failed ms=26300' },
    { type: 'ended', reason: 'page-failed', revealed: true, launcher: false },
  ]);
  assert.equal(state.phase, 'done');
});

test('a crashed page restarts the page limit and waits for its reload', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'page-crashed', at: 30_500 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'boot', load: 2, at: 33_000 },
  ]);
  assert.deepEqual(each[9], [
    { type: 'clear', name: 'finale' },
    { type: 'arm', name: 'page', ms: 60_000, id: 6 },
  ]);
  assert.equal(each[10].length, 0); // the page is not alive: wait
  assert.deepEqual(types(each[11]), ['clear', 'page-attr', 'arm', 'log']);
  assert.equal(state.phase, 'handoff');
});

test('the menu sound switch mutes at once and tells the overlay', () => {
  const { each } = run([
    ...UNTIL_PAGE.slice(0, 5),
    { type: 'sound', on: false, at: 5000 },
    { type: 'sound', on: false, at: 5100 },
    { type: 'sound', on: true, at: 6000 },
  ]);
  assert.deepEqual(each[5], [
    { type: 'set-muted', muted: true },
    { type: 'send', command: { type: 'sound', on: false } },
  ]);
  assert.deepEqual(each[6], []);
  assert.deepEqual(each[7], [
    { type: 'set-muted', muted: false },
    { type: 'send', command: { type: 'sound', on: true } },
  ]);
  const e2e = run(
    [...UNTIL_PAGE.slice(0, 5), { type: 'sound', on: true, at: 5000 }],
    { e2e: true, sound: false },
  );
  assert.deepEqual(ofType(e2e.each.at(-1), 'set-muted'), [
    { type: 'set-muted', muted: true },
  ]);
});

// ---------------------------------------------------------------------------
// Failures in every phase.

const PHASE_PREFIXES = {
  attach: [
    { type: 'start', at: 0 },
    { type: 'hello', at: 100 },
  ],
  shown: UNTIL_PAGE.slice(0, 4),
  video: UNTIL_PAGE.slice(0, 5),
  'logo-waiting': [
    ...UNTIL_PAGE.slice(0, 5),
    { type: 'video-done', reason: 'ended', total: 746, at: 24_300 },
  ],
  'logo-page': UNTIL_PAGE,
  finale: [
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
  ],
  'handoff-cover': [
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
  ],
  'handoff-removed': [
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_050 },
  ],
};

/** The end every run must reach. */
function assertEnded(state, effects, label) {
  assert.equal(state.phase, 'done', `${label}: phase ${state.phase}`);
  assert.equal(state.removed, true, `${label}: not removed`);
  assert.equal(state.closed, true, `${label}: not closed`);
  assert.ok(
    state.revealed ||
      state.launcher ||
      ['window-closed', 'restart'].includes(state.endReason),
    `${label}: neither revealed nor launcher`,
  );
  assert.deepEqual(state.timers, {}, `${label}: timers left`);
  assert.ok(ofType(effects, 'ended').length === 1, `${label}: one ended`);
}

for (const [name, prefix] of Object.entries(PHASE_PREFIXES)) {
  test(`overlay failure during ${name} removes and closes the overlay`, () => {
    const { state, effects } = run([
      ...prefix,
      { type: 'overlay-failed', reason: 'crashed', at: 50_000 },
      { type: 'server-ready', url: URL_, at: 60_000 },
      { type: 'timer', name: 'overall', at: 200_000 },
    ]);
    assertEnded(state, effects, name);
    assert.ok(ofType(effects, 'remove-overlay').length === 1, name);
    assert.ok(ofType(effects, 'close-overlay').length === 1, name);
    assert.equal(ofType(effects, 'load-page').length, 1, name);
  });

  test(`server failure during ${name} ends in the launcher or the page`, () => {
    const { state, effects } = run([
      ...prefix,
      { type: 'server-failed', kind: 'server-exited', at: 50_000 },
    ]);
    assertEnded(state, effects, name);
    assert.ok(state.launcher, `${name}: launcher`);
  });

  test(`closing the window during ${name} closes the overlay`, () => {
    const { state, effects } = run([
      ...prefix,
      { type: 'window-closed', at: 50_000 },
    ]);
    assertEnded(state, effects, name);
    assert.ok(
      logs(effects).some((text) =>
        /^intro end reason=window-closed ms=50000( veil=\d+)?$/.test(text),
      ),
    );
    // Nothing is shown or loaded afterwards.
    const after = step(state, { type: 'server-ready', url: URL_, at: 60_000 });
    assert.ok(
      after.effects.every((e) => e.type !== 'show-window'),
      'no show after close',
    );
  });

  test(`a page load failure during ${name} ends in the launcher`, () => {
    const { state, effects } = run([
      ...prefix,
      { type: 'page-load-failed', at: 50_000 },
    ]);
    assertEnded(state, effects, name);
    assert.ok(state.launcher);
  });

  test(`an overlay error message during ${name} counts as a failure`, () => {
    const { state, effects } = run([
      ...prefix,
      { type: 'overlay-error', message: 'boom', at: 50_000 },
      { type: 'timer', name: 'overall', at: 200_000 },
    ]);
    assert.equal(state.phase, 'done', name);
    assert.equal(state.removed && state.closed, true, name);
    assert.ok(ofType(effects, 'ended').length === 1, name);
  });
}

test('an overlay failure before the page loads hands the start to the launcher', () => {
  const { each, state } = run([
    ...PHASE_PREFIXES.video,
    { type: 'overlay-failed', reason: 'crashed', at: 5000 },
    { type: 'server-ready', url: URL_, at: 6000 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 7000 },
  ]);
  assert.deepEqual(ofType(each[5], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'overlay-failed', hideWindow: false },
  ]);
  assert.deepEqual(types(each[6]), [
    'load-page',
    'log',
    'focus-page',
    'page-attr',
    'clear',
    'log',
    'ended',
  ]);
  // The page is alive in the window that was shown all along: the launcher
  // that stood in for the start goes (it stayed above the app before).
  assert.deepEqual(each[7], [
    { type: 'log', text: 'intro page-first stage=boot ms=7000' },
    { type: 'close-launcher' },
    { type: 'log', text: 'intro launcher-closed ms=7000' },
    { type: 'page-attr', value: 'gone' },
  ]);
  assert.equal(state.phase, 'done');
  assert.equal(state.standIn, false);
});

test('a window never shown waits hidden and is shown when its page is alive', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'overlay-failed', reason: 'load-failed', at: 200 },
    { type: 'server-ready', url: URL_, at: 3000 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 3500 },
    { type: 'page-stage', stage: 'ready', load: 1, at: 3600 },
  ]);
  assert.deepEqual(ofType(each[1], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'overlay-failed', hideWindow: true },
  ]);
  assert.equal(ofType(each[1], 'show-window').length, 0);
  assert.deepEqual(each[3], [
    { type: 'log', text: 'intro page-first stage=boot ms=3500' },
    { type: 'show-window', focus: true },
    { type: 'log', text: 'intro shown ms=3500 reason=page' },
    { type: 'close-launcher' },
    { type: 'log', text: 'intro launcher-closed ms=3500' },
    { type: 'page-attr', value: 'gone' },
  ]);
  assert.deepEqual(each[4], []);
  assert.equal(state.phase, 'done');

  // A page that never reports stages is shown when it has loaded.
  const silent = run(
    [
      { type: 'start', at: 0 },
      { type: 'overlay-failed', reason: 'load-failed', at: 200 },
      { type: 'server-ready', url: URL_, at: 3000 },
      { type: 'page-loaded', at: 3400 },
      { type: 'page-loaded', at: 3500 },
    ],
    { e2e: true },
  );
  assert.deepEqual(silent.each[3], [
    { type: 'show-window', focus: false },
    { type: 'log', text: 'intro shown ms=3400 reason=page-loaded' },
    { type: 'close-launcher' },
    { type: 'log', text: 'intro launcher-closed ms=3400' },
  ]);
  assert.deepEqual(silent.each[4], []);
  assert.deepEqual(silent.each[4], []);
});

test('page-loaded changes nothing while the overlay runs', () => {
  const { each } = run([...UNTIL_PAGE, { type: 'page-loaded', at: 25_000 }]);
  assert.deepEqual(each.at(-1), []);
});

test('after the window closed no page is loaded', () => {
  const { effects } = run([
    { type: 'start', at: 0 },
    { type: 'window-closed', at: 100 },
    { type: 'server-ready', url: URL_, at: 3000 },
  ]);
  assert.equal(ofType(effects, 'load-page').length, 0);
  const later = run([
    ...UNTIL_PAGE.slice(0, 4),
    { type: 'overlay-failed', reason: 'crashed', at: 2000 },
    { type: 'window-closed', at: 2500 },
    { type: 'server-ready', url: URL_, at: 3000 },
  ]);
  assert.equal(ofType(later.effects, 'load-page').length, 0);
});

test('an overlay failure under the white of cover tells the page go', () => {
  const { effects } = run([
    ...PHASE_PREFIXES['handoff-cover'],
    { type: 'overlay-failed', reason: 'crashed', at: 31_100 },
  ]);
  assert.deepEqual(ofType(effects, 'page-attr').at(-1), {
    type: 'page-attr',
    value: 'go',
  });
});

// ---------------------------------------------------------------------------
// The property test.

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STAGES = [
  'boot',
  'scene',
  'viewer',
  'ready',
  'cover',
  'settled',
  'veil',
  'failed',
];
const REASONS = ['ended', 'skipped', 'error', 'stalled', 'unseen'];

function randomEvent(rand, state, at) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const kinds = [
    'hello',
    'first-frame',
    'playing',
    'video-done',
    'covered',
    'released',
    'overlay-error',
    'overlay-loaded',
    'overlay-failed',
    'server-ready',
    'server-failed',
    'window-closed',
    'restart',
    'escape',
    'page-stage',
    'page-stage',
    'page-stage',
    'page-load-failed',
    'page-crashed',
    'page-loaded',
    'sound',
    'hold-released',
    'timer',
    'timer',
    'stale-timer',
  ];
  // Failures are rarer than the rest, so that long runs happen too.
  let kind = pick(kinds);
  if (
    ['server-failed', 'window-closed', 'page-load-failed', 'restart'].includes(
      kind,
    ) &&
    rand() < 0.8
  )
    kind = 'page-stage';
  switch (kind) {
    case 'video-done':
      return {
        type: kind,
        reason: pick(REASONS),
        dropped: Math.floor(rand() * 3),
        total: Math.floor(rand() * 746),
        waits: 0,
        at,
      };
    case 'server-ready':
      return { type: kind, url: URL_, at };
    case 'page-stage':
      return {
        type: kind,
        stage: pick(STAGES),
        load: 1 + Math.floor(rand() * 3),
        at,
      };
    case 'sound':
      return { type: kind, on: rand() < 0.5, at };
    case 'hold-released':
      return { type: kind, name: pick(['folder', 'screen', 'other']), at };
    case 'covered':
      return { type: kind, tone: rand() < 0.3 ? 'dark' : 'light', at };
    case 'released':
      // With a song that plays on, or the old word (SPEC 17.2 point 6).
      return rand() < 0.5
        ? { type: kind, song: true, place: 30, length: 81.6, at }
        : { type: kind, song: false, at };
    case 'overlay-failed':
      return { type: kind, reason: 'crashed', at };
    case 'timer': {
      const armed = Object.keys(state.timers);
      if (armed.length === 0) return { type: 'escape', at };
      const name = pick(armed);
      return { type: 'timer', name, id: state.timers[name], at };
    }
    case 'stale-timer':
      return {
        type: 'timer',
        name: pick(Object.keys(INTRO_LIMITS)),
        id: Math.floor(rand() * 20),
        at,
      };
    default:
      return { type: kind, at };
  }
}

/** Effect rules that must hold for any order of events. */
function checkEffects(effects, label) {
  let removes = 0;
  let closes = 0;
  let loads = 0;
  let shows = 0;
  let plays = 0;
  let ended = 0;
  let closed = false;
  let removed = false;
  let fallbacks = 0;
  let launcherCloses = 0;
  let abortsAfterRemoval = 0;
  for (const effect of effects) {
    if (effect.type === 'fallback-launcher') fallbacks += 1;
    if (effect.type === 'close-launcher') {
      launcherCloses += 1;
      // Only a launcher that stood in for the start is closed.
      assert.ok(fallbacks > 0, `${label}: close-launcher without a fallback`);
    }
    assert.ok(INTRO_EFFECTS.includes(effect.type), `${label}: ${effect.type}`);
    if (effect.type === 'remove-overlay') {
      removes += 1;
      removed = true;
    }
    // Handing the contents to the song session ends it for the opening as
    // closing it does (SPEC 17.2 point 6).
    if (effect.type === 'close-overlay' || effect.type === 'hand-song') {
      closes += 1;
      closed = true;
    }
    if (effect.type === 'load-page') loads += 1;
    if (effect.type === 'show-window') {
      shows += 1;
      // A window shown after the overlay ended was never shown before and
      // is shown for its page.
      if (removed || closed)
        assert.ok(loads > 0, `${label}: late show without a page`);
    }
    if (effect.type === 'ended') ended += 1;
    if (effect.type === 'send') {
      assert.ok(!closed, `${label}: send after close`);
      // After the removal only Restart Server's abort may still reach the
      // overlay (its song's tail fades in 0.25 s instead of being cut).
      if (removed) {
        assert.equal(
          effect.command.type,
          'abort',
          `${label}: send after removal`,
        );
        abortsAfterRemoval += 1;
      }
      if (effect.command.type === 'play') plays += 1;
    }
  }
  assert.ok(removes <= 1, `${label}: removed ${removes} times`);
  assert.ok(closes <= 1, `${label}: closed ${closes} times`);
  assert.ok(loads <= 1, `${label}: loaded ${loads} times`);
  assert.ok(shows <= 1, `${label}: shown ${shows} times`);
  assert.ok(plays <= 1, `${label}: play ${plays} times`);
  assert.ok(launcherCloses <= 1, `${label}: launcher closed ${launcherCloses}`);
  assert.ok(abortsAfterRemoval <= 1, `${label}: ${abortsAfterRemoval} aborts`);
  assert.equal(ended, 1, `${label}: ended ${ended} times`);
}

const FAILURE_EVENTS = [
  'server-failed',
  'page-load-failed',
  'window-closed',
  'restart',
];

test('any order of events, then all timers: always done, overlay removed', () => {
  const seed = Number(process.env.INTRO_SEED) || (Date.now() % 2 ** 31) + 1;
  // Printed so that a failure can be repeated with INTRO_SEED=<seed>.
  console.log(`introState property seed=${seed}`);
  const rand = mulberry32(seed);
  const RUNS = 3000;
  for (let r = 0; r < RUNS; r += 1) {
    const holdDraw = rand();
    const options = {
      mode: rand() < 0.3 ? 'loading' : 'video',
      sound: rand() < 0.8,
      e2e: rand() < 0.5,
      finale: rand() < 0.3 ? 'dark' : 'light',
      // What main.js passes: the folder always, the screen when the saved
      // window was full screen; and none, as the tests above.
      holds:
        holdDraw < 0.4
          ? ['folder']
          : holdDraw < 0.6
            ? ['folder', 'screen']
            : [],
      t0: 0,
    };
    let state = createIntroState(options);
    const effects = [];
    const trail = [];
    // A launcher that stands in for the start (an overlay failure or a
    // limit) must go once the page is alive in the window: the lifecycle
    // review found it left above the running app.
    let standInUp = false;
    // SPEC 15 point 12: once Restart Server was taken (its log line), the
    // run never turns into a failure with a start window, nothing waits for
    // the overall limit, a broken overlay ends at once, and the end says
    // `restart`.
    let restarted = false;
    const feed = (event) => {
      trail.push(event);
      const before = state;
      const out = step(state, event);
      state = out.state;
      effects.push(...out.effects);
      const tail = () => trail.map((e) => e.type).join(',');
      if (restarted)
        assert.equal(
          ofType(out.effects, 'fallback-launcher').length,
          0,
          `seed ${seed} run ${r}: a start window after Restart Server (${tail()})`,
        );
      if (logs(out.effects).some((t) => t.startsWith('intro restart '))) {
        restarted = true;
        if (before.phase === 'broken')
          assert.equal(
            state.phase,
            'done',
            `seed ${seed} run ${r}: Restart Server in broken did not end at once (${tail()})`,
          );
      }
      if (restarted && state.phase !== 'done')
        assert.equal(
          state.timers.overall,
          undefined,
          `seed ${seed} run ${r}: after Restart Server the end waits for the overall limit (${tail()})`,
        );
      for (const effect of out.effects) {
        if (
          effect.type === 'fallback-launcher' &&
          !['server-failed', 'page-load-failed'].includes(effect.reason)
        )
          standInUp = true;
        if (effect.type === 'close-launcher') standInUp = false;
      }
      if (FAILURE_EVENTS.includes(event.type)) standInUp = false;
      // SPEC 13.3 point 20c: the window is never shown while the overlay has
      // not said hello, except for its page after the overlay ended.
      for (const effect of out.effects)
        if (effect.type === 'show-window')
          assert.ok(
            state.helloCount > 0 || state.removed,
            `seed ${seed} run ${r}: shown before hello (${trail.map((e) => e.type).join(',')})`,
          );
      const alive =
        event.type === 'page-loaded' ||
        (event.type === 'page-stage' &&
          typeof event.stage === 'string' &&
          Number.isInteger(event.load) &&
          event.load >= Math.max(1, before.pageLoad));
      if (alive && before.pageRequested && !before.windowClosed)
        assert.equal(
          standInUp,
          false,
          `seed ${seed} run ${r}: the page is alive and the launcher that stood in for the start stays (${trail.map((e) => e.type).join(',')})`,
        );
    };
    let at = 0;
    feed({ type: 'start', at });
    const length = Math.floor(rand() * 40);
    for (let i = 0; i < length; i += 1) {
      at += Math.floor(rand() * 3000);
      feed(randomEvent(rand, state, at));
    }
    // Then every timer fires, in the order they would (shortest first).
    let guard = 0;
    while (Object.keys(state.timers).length > 0) {
      guard += 1;
      assert.ok(guard < 100, `seed ${seed} run ${r}: timers never stop`);
      const [name, id] = Object.entries(state.timers).sort(
        (a, b) => state.limits[a[0]] - state.limits[b[0]],
      )[0];
      at += state.limits[name];
      feed({ type: 'timer', name, id, at });
    }
    // A ready server always gets its page, unless the start failed or the
    // window went away.
    const seen = new Set(trail.map((e) => e.type));
    if (
      trail.some((e) => e.type === 'server-ready' && e.url) &&
      !seen.has('server-failed') &&
      !seen.has('page-load-failed') &&
      !seen.has('window-closed') &&
      !seen.has('restart')
    )
      assert.equal(
        ofType(effects, 'load-page').length,
        1,
        `seed ${seed} run ${r}: server ready but the page never loaded`,
      );
    const label = `seed ${seed} run ${r} end=${state.endReason} (${trail
      .map(
        (e) =>
          `${e.type}${e.name ? `:${e.name}` : ''}${e.stage ? `:${e.stage}@${e.load}` : ''}`,
      )
      .join(',')})`;
    assertEnded(state, effects, label);
    checkEffects(effects, label);
    if (restarted)
      assert.equal(
        state.endReason,
        'restart',
        `${label}: after Restart Server`,
      );
  }
});

// ---------------------------------------------------------------------------
// SPEC 11: holds before `play`, Escape until the handoff, the tone, the
// abort limit, `gone` for every later load, and the log's measurements.

test('play waits for the folder: shown at the first frame, played when it answers', () => {
  const { each, state } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'escape', at: 500 }, // remembered
      { type: 'hold-released', name: 'folder', at: 2600 },
    ],
    { holds: ['folder'] },
  );
  assert.equal(
    logs(each[0])[0],
    'intro start mode=video sound=on wait=folder ms=0',
  );
  // The window is shown with frame 0 standing still; nothing plays yet, and
  // the video limit does not count.
  assert.deepEqual(each[2], [
    { type: 'clear', name: 'show' },
    { type: 'show-window', focus: true },
    { type: 'log', text: 'intro shown ms=380 reason=first-frame wait=folder' },
  ]);
  assert.deepEqual(logs(each[3]), ['intro skip ms=500 early=1']);
  assert.deepEqual(sends(each[3]), []);
  assert.deepEqual(each[4], [
    { type: 'log', text: 'intro wait-end name=folder ms=2600' },
    { type: 'send', command: { type: 'play' } },
    { type: 'arm', name: 'video', ms: 40_000, id: 3 },
    { type: 'send', command: { type: 'skip' } },
  ]);
  assert.equal(state.playSent, true);
  assert.equal(canSkipVideo(state), false);
});

test('a folder that answered before the first frame does not hold play', () => {
  const { each } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'hold-released', name: 'folder', at: 260 },
      { type: 'first-frame', at: 380 },
    ],
    { holds: ['folder'] },
  );
  assert.deepEqual(logs(each[2]), ['intro wait-end name=folder ms=260']);
  assert.deepEqual(sends(each[3]), [{ type: 'play' }]);
});

test('a ready server releases the folder hold (an attached server has none)', () => {
  const { effects, state } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'server-ready', url: URL_, at: 900 },
    ],
    { holds: ['folder'] },
  );
  assert.ok(
    logs(effects).includes('intro wait-end name=folder ms=900 by=server'),
  );
  assert.equal(state.playSent, true);
});

test('a saved full screen holds play until it is entered, at most 1.5 s', () => {
  const entered = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'hold-released', name: 'screen', at: 900 },
    ],
    { holds: ['screen'] },
  );
  assert.deepEqual(
    ofType(entered.each[0], 'arm').map((e) => e.name),
    ['show', 'overall', 'screen'],
  );
  assert.deepEqual(sends(entered.each[2]), []);
  assert.deepEqual(types(entered.each[3]), ['clear', 'log', 'send', 'arm']);
  const limit = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'timer', name: 'screen', at: 1500 },
    ],
    { holds: ['screen'] },
  );
  assert.deepEqual(logs(limit.each[3]), [
    'intro wait-end name=screen ms=1500 limit=1',
  ]);
  assert.deepEqual(sends(limit.each[3]), [{ type: 'play' }]);
});

test('the video limit counts from play, not from the show', () => {
  const { each } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'hold-released', name: 'folder', at: 5000 },
    ],
    { holds: ['folder'] },
  );
  assert.deepEqual(ofType(each[2], 'arm'), []);
  assert.deepEqual(ofType(each[3], 'arm'), [
    { type: 'arm', name: 'video', ms: 40_000, id: 3 },
  ]);
});

test('Escape during the loading page is passed on; none after the handoff began', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'escape', at: 25_000 },
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'escape', at: 30_500 },
    { type: 'covered', at: 31_000 },
    { type: 'escape', at: 31_010 },
  ]);
  assert.deepEqual(sends(each[8]), [{ type: 'skip' }]);
  assert.deepEqual(logs(each[8]), ['intro escape ms=25000 phase=logo']);
  assert.deepEqual(logs(each[10]), ['intro escape ms=30500 phase=finale']);
  assert.deepEqual(each[12], []);
  assert.equal(acceptsEscape(state), false);
});

test('the tone travels with the handoff: covered dark gives cover-dark', () => {
  const dark = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', tone: 'dark', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_100 },
  ]);
  assert.deepEqual(ofType(dark.effects, 'page-attr'), [
    { type: 'page-attr', value: 'cover-dark' },
    { type: 'page-attr', value: 'go' },
  ]);
  // A forced handoff takes the tone init asked for (finaleLight false).
  const forced = run(
    [
      ...UNTIL_PAGE,
      { type: 'timer', name: 'page', at: 84_300 },
      { type: 'timer', name: 'finale', at: 92_300 },
    ],
    { finale: 'dark' },
  );
  assert.deepEqual(ofType(forced.effects, 'page-attr'), [
    { type: 'page-attr', value: 'cover-dark' },
  ]);
  assert.equal(sends(forced.effects)[0].finale, 'dark');
});

test('a failed page: abort, then gone after released or the 0.5 s limit', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'failed', load: 1, at: 26_000 },
    { type: 'timer', name: 'abort', at: 26_500 },
  ]);
  assert.deepEqual(each[8].at(-1), {
    type: 'arm',
    name: 'abort',
    ms: 500,
    id: 5,
  });
  assert.deepEqual(types(each[9]), [
    'remove-overlay',
    'focus-page',
    'page-attr',
    'restore-background',
    'close-overlay',
    'clear',
    'log',
    'ended',
  ]);
  assert.deepEqual(ofType(each[9], 'page-attr'), [
    { type: 'page-attr', value: 'gone' },
  ]);
  assert.ok(logs(each[9]).includes('intro end reason=page-failed ms=26500'));
  assert.equal(state.phase, 'done');
});

test('every load after the overlay is gone is told gone at its first stage', () => {
  const { each, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_040 },
    { type: 'released', at: 33_000 },
    { type: 'page-stage', stage: 'boot', load: 2, at: 40_000 },
    { type: 'page-stage', stage: 'ready', load: 2, at: 40_100 },
    { type: 'page-stage', stage: 'boot', load: 3, at: 50_000 },
  ]);
  assert.equal(state.phase, 'done');
  assert.deepEqual(each[12], [{ type: 'page-attr', value: 'gone' }]);
  assert.deepEqual(each[13], []);
  assert.deepEqual(each[14], [{ type: 'page-attr', value: 'gone' }]);
  // While the view is gone but its song still fades, a reload is gone too.
  const fading = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_040 },
    { type: 'page-stage', stage: 'boot', load: 2, at: 32_000 },
  ]);
  assert.deepEqual(fading.each.at(-1), [{ type: 'page-attr', value: 'gone' }]);
});

test('the log carries the measured veil wait and the first-second gap', () => {
  const { effects } = run([
    ...UNTIL_PAGE.slice(0, 6),
    {
      type: 'video-done',
      reason: 'ended',
      dropped: 0,
      total: 714,
      waits: 0,
      gap: 88,
      at: 24_300,
    },
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000, probe: true },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_336 },
    { type: 'released', at: 33_000 },
  ]);
  const text = logs(effects);
  assert.ok(
    text.includes(
      'intro video-done reason=ended dropped=0 total=714 waits=0 gap=88 ms=24300',
    ),
  );
  assert.ok(text.includes('intro page-probe stage=settled ms=30000'));
  assert.ok(text.includes('intro removed ms=31336 veil=page wait=336'));
  assert.ok(text.includes('intro end reason=ready ms=33000 veil=336'));
});

// The two measuring lines (every launch leaves its page timings in the log):
// the page's first stage once per launch, and its settled once.
test('the log has the page’s first stage once and its settled once', () => {
  const { effects } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'ready', load: 1, at: 25_000 },
    { type: 'page-stage', stage: 'settled', load: 1, at: 25_400 },
    { type: 'page-stage', stage: 'settled', load: 1, at: 25_500 },
    // a reload of the page before the handoff: a new load, no second line
    { type: 'page-stage', stage: 'boot', load: 2, at: 26_000 },
    { type: 'page-stage', stage: 'settled', load: 2, at: 26_500 },
  ]);
  const lines = logs(effects);
  assert.deepEqual(
    lines.filter((t) => t.startsWith('intro page-first')),
    ['intro page-first stage=boot ms=24800'],
  );
  assert.deepEqual(
    lines.filter((t) => t.startsWith('intro settled')),
    ['intro settled ms=25400'],
  );
  // Nothing before the page was asked for counts.
  const early = run([
    ...UNTIL_PAGE.slice(0, 6),
    { type: 'page-stage', stage: 'boot', load: 1, at: 5000 },
  ]);
  assert.equal(
    logs(early.effects).some((t) => t.startsWith('intro page-first')),
    false,
  );
});

// Skip Opening is about the video: with Opening Video off there is none.
test('without the video Skip Opening is never enabled', () => {
  let state = createIntroState({ t0: 0, mode: 'loading' });
  for (const event of [
    { type: 'start', at: 0 },
    { type: 'hello', at: 150 },
    { type: 'first-frame', at: 300 },
  ]) {
    state = step(state, event).state;
    assert.equal(canSkipVideo(state), false, event.type);
  }
  assert.equal(state.playSent, true);
  // With the video it is enabled once play was sent.
  let video = createIntroState({ t0: 0, mode: 'video' });
  for (const event of [
    { type: 'start', at: 0 },
    { type: 'hello', at: 150 },
    { type: 'first-frame', at: 300 },
  ])
    video = step(video, event).state;
  assert.equal(canSkipVideo(video), true);
});

// ---------------------------------------------------------------------------
// Round 1 of the lane's review: the launcher that stands in for the start,
// and the end that must not take a launcher Restart Server just showed.

test('an overlay crash after the window was shown, before the server: the launcher goes with the page', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 150 },
    { type: 'overlay-loaded', at: 200 },
    { type: 'first-frame', at: 350 },
    { type: 'overlay-failed', reason: 'gone-crashed', at: 386 },
    { type: 'server-ready', url: URL_, at: 1688 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 1811 },
    { type: 'page-stage', stage: 'ready', load: 1, at: 2500 },
    { type: 'page-loaded', at: 2600 },
  ]);
  // The window stays (it was shown), black, with the launcher above it.
  assert.deepEqual(ofType(each[4], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'overlay-failed', hideWindow: false },
  ]);
  assert.equal(state.launcher, true);
  // The end at the late load still says `launcher` (main.js keeps it then)…
  assert.deepEqual(ofType(each[5], 'ended'), [
    {
      type: 'ended',
      reason: 'overlay-failed',
      revealed: true,
      launcher: true,
    },
  ]);
  // …and the page's first word closes it, once.
  assert.deepEqual(ofType(each[6], 'close-launcher'), [
    { type: 'close-launcher' },
  ]);
  assert.ok(logs(each[6]).includes('intro launcher-closed ms=1811'));
  assert.deepEqual(ofType(each[7], 'close-launcher'), []);
  assert.deepEqual(ofType(each[8], 'close-launcher'), []);
});

test('no hello at all, server later: the launcher goes with the page', () => {
  const { effects } = run([
    { type: 'start', at: 0 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'timer', name: 'hello', at: 2700 },
    { type: 'server-ready', url: URL_, at: 5000 },
    { type: 'page-stage', stage: 'boot', load: 1, at: 5200 },
  ]);
  assert.deepEqual(
    types(effects).filter((x) => /launcher/.test(x)),
    ['fallback-launcher', 'close-launcher'],
  );
});

test('a failure screen is never closed by the page, nor after the window went', () => {
  // The overlay failed (the launcher stands in), then the start failed: the
  // launcher shows the error and keeps it.
  const failed = run([
    ...PHASE_PREFIXES.video,
    { type: 'overlay-failed', reason: 'crashed', at: 5000 },
    { type: 'server-failed', kind: 'server-exited', at: 6000 },
    { type: 'page-loaded', at: 7000 },
  ]);
  assert.equal(ofType(failed.effects, 'close-launcher').length, 0);
  // A limit, then the window closed before the page spoke.
  const closed = run([
    ...PHASE_PREFIXES.video,
    { type: 'timer', name: 'overall', at: 200_000 },
    { type: 'window-closed', at: 200_100 },
    { type: 'server-ready', url: URL_, at: 201_000 },
    { type: 'page-loaded', at: 202_000 },
  ]);
  assert.equal(ofType(closed.effects, 'close-launcher').length, 0);
  assert.equal(ofType(closed.effects, 'load-page').length, 0);
  // A normal run never asks for it.
  const normal = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'settled', load: 1, at: 30_000 },
    { type: 'covered', at: 31_000 },
    { type: 'page-stage', stage: 'veil', load: 1, at: 31_050 },
    { type: 'released', at: 33_000 },
    { type: 'page-loaded', at: 33_100 },
  ]);
  assert.equal(ofType(normal.effects, 'close-launcher').length, 0);
});

test('the end closes the launcher only for a running start, never for a closed window', () => {
  const cases = [
    [{ reason: 'ready', launcher: false }, 'running', true],
    [{ reason: 'overlay-failed', launcher: false }, 'running', true],
    [{ reason: 'page-failed', launcher: false }, 'running', true],
    // Help → Restart Server showed the launcher, then closed the window.
    [{ reason: 'window-closed', launcher: false }, 'running', false],
    [{ reason: 'window-closed', launcher: false }, 'starting', false],
    // SPEC 13.3 point 20b: the end of a restart says `restart`, and the
    // launcher Restart Server showed must stay just the same.
    [{ reason: 'restart', launcher: false }, 'running', false],
    [{ reason: 'restart', launcher: false }, 'starting', false],
    // The launcher stands in for the start, or shows a failure.
    [{ reason: 'overlay-failed', launcher: true }, 'running', false],
    [{ reason: 'total-limit', launcher: true }, 'running', false],
    [{ reason: 'server-failed', launcher: true }, 'failed', false],
    [{ reason: 'ready', launcher: false }, 'failed', false],
    [{ reason: 'ready', launcher: false }, 'starting', false],
    [undefined, 'running', true],
  ];
  for (const [ended, phase, expected] of cases)
    assert.equal(
      endClosesLauncher(ended, phase),
      expected,
      `${JSON.stringify(ended)} ${phase}`,
    );
});

test('a cold overlay gets 5 s for hello at the show limit, and 1.5 s once its page has loaded', () => {
  // Cold: shown by the limit, the page loads late, then says nothing.
  const cold = run([
    { type: 'start', at: 0 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'overlay-loaded', at: 4000 },
    { type: 'timer', name: 'hello', at: 5500 },
  ]);
  assert.deepEqual(ofType(cold.each[1], 'arm'), [
    { type: 'arm', name: 'hello', ms: 5000, id: 3 },
  ]);
  // Its load starts the SPEC's 1.5 s (SPEC 11 point 35), replacing the cold one.
  assert.deepEqual(ofType(cold.each[2], 'arm'), [
    { type: 'arm', name: 'hello', ms: 1500, id: 4 },
  ]);
  assert.equal(cold.state.phase, 'broken');
  assert.ok(
    logs(cold.effects).includes('intro broken reason=no-hello ms=5500'),
  );
  // The renderer came up within the cold limit: the opening plays.
  const late = run([
    { type: 'start', at: 0 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'timer', name: 'hello', id: 99, at: 2700 }, // stale: ignored
    { type: 'hello', at: 3100 },
    { type: 'first-frame', at: 3300 },
  ]);
  assert.equal(late.state.phase, 'shown');
  assert.equal(late.state.playSent, true);
  // Loaded before the show limit: the 1.5 s from the load stand.
  const warm = run([
    { type: 'start', at: 0 },
    { type: 'overlay-loaded', at: 300 },
    { type: 'timer', name: 'show', at: 1200 },
    { type: 'timer', name: 'hello', at: 1800 },
  ]);
  assert.deepEqual(ofType(warm.each[2], 'arm'), []);
  assert.equal(warm.state.phase, 'broken');
});

// DELTAS (04:51): the 200 s limit also runs while `play` waits for the macOS
// folder question. When it drops the opening, the log says why in one line;
// a folder that answers later still gets a clean start.
test('the overall limit while play waits for the folder says why the opening was dropped', () => {
  const { each, state } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'overlay-loaded', at: 160 },
      { type: 'first-frame', at: 380 },
      { type: 'timer', name: 'overall', at: 200_000 },
      { type: 'hold-released', name: 'folder', at: 230_000 },
      { type: 'server-ready', url: URL_, at: 231_000 },
      { type: 'page-stage', stage: 'boot', load: 1, at: 231_500 },
    ],
    { holds: ['folder'] },
  );
  assert.deepEqual(logs(each[4]), [
    'intro dropped reason=total-limit wait=folder ms=200000',
    'intro end reason=total-limit ms=200000',
  ]);
  // The window was shown with frame 0: it stays, the launcher stands in.
  assert.deepEqual(ofType(each[4], 'fallback-launcher'), [
    { type: 'fallback-launcher', reason: 'total-limit', hideWindow: false },
  ]);
  // The late answer changes nothing; the page loads when the server is ready.
  assert.deepEqual(each[5], []);
  assert.deepEqual(each[6], [
    { type: 'load-page', url: URL_ },
    { type: 'log', text: 'intro page-load ms=231000 late=1' },
    { type: 'focus-page' },
    { type: 'page-attr', value: 'gone' },
  ]);
  assert.ok(ofType(each[7], 'close-launcher').length === 1);
  assert.equal(state.phase, 'done');
  // Without a hold left, the overall limit writes no such line.
  const plain = run([
    ...UNTIL_PAGE,
    { type: 'timer', name: 'overall', at: 200_000 },
  ]);
  assert.ok(!logs(plain.effects).some((t) => t.startsWith('intro dropped')));
});

// SPEC 12.5 and 12.7: the song's switches travel in init; the overlay says
// which way the song is heard and the log keeps it.
test('init carries the song switches (on by default); the start line says when one is off', () => {
  const on = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 100 },
  ]);
  assert.deepEqual(sends(on.effects)[0], {
    type: 'init',
    mode: 'video',
    sound: true,
    phase: 'wait',
    finale: 'light',
    songEffects: true,
    songContinues: true,
  });
  assert.equal(logs(on.effects)[0], 'intro start mode=video sound=on ms=0');
  const off = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 100 },
      // A reloaded overlay gets them again.
      { type: 'hello', at: 900 },
    ],
    { songEffects: false, songContinues: false },
  );
  const inits = sends(off.effects).filter((c) => c.type === 'init');
  assert.equal(inits.length, 2);
  for (const init of inits) {
    assert.equal(init.songEffects, false);
    assert.equal(init.songContinues, false);
  }
  assert.equal(
    logs(off.effects)[0],
    'intro start mode=video sound=on song-effects=off song-continues=off ms=0',
  );
  // Anything but false is on.
  const odd = run([{ type: 'start' }, { type: 'hello' }], {
    songEffects: 'no',
    songContinues: 0,
  });
  assert.equal(sends(odd.effects)[0].songEffects, true);
  assert.equal(sends(odd.effects)[0].songContinues, true);
});

test('song-audio: one log line per report, with how soon it was heard or why not', () => {
  const { effects, state } = run([
    ...UNTIL_PAGE,
    { type: 'song-audio', way: 'webaudio', heardMs: 126, at: 25000 },
    { type: 'song-audio', way: 'element', why: 'silent', at: 25600 },
    { type: 'song-audio', way: 'element', at: 25700 },
    { type: 'song-audio', way: 'speakers', at: 25800 },
  ]);
  const lines = logs(effects).filter((line) => line.startsWith('intro song'));
  assert.deepEqual(lines, [
    'intro song audio=webaudio heard=126 ms=25000',
    'intro song audio=element why=silent ms=25600',
    'intro song audio=element ms=25700',
  ]);
  // Nothing else changes: no effect but the line.
  const only = run([
    ...UNTIL_PAGE,
    { type: 'song-audio', way: 'webaudio', heardMs: 12, at: 25000 },
  ]);
  const before = run(UNTIL_PAGE);
  assert.deepEqual(only.state.phase, before.state.phase);
  assert.deepEqual(only.effects.slice(before.effects.length), [
    { type: 'log', text: 'intro song audio=webaudio heard=12 ms=25000' },
  ]);
  assert.equal(state.phase, before.state.phase);
});

test('song-audio: through Web Audio the line says the latency the light is shifted by (SPEC 12.9 point 2)', () => {
  const { effects } = run([
    ...UNTIL_PAGE,
    {
      type: 'song-audio',
      way: 'webaudio',
      heardMs: 26,
      latencyMs: 30,
      at: 25000,
    },
    { type: 'song-audio', way: 'webaudio', latencyMs: 0, at: 25100 },
    // Not a whole number from the validator: not written.
    {
      type: 'song-audio',
      way: 'webaudio',
      heardMs: 5,
      latencyMs: 2.5,
      at: 25200,
    },
  ]);
  assert.deepEqual(
    logs(effects).filter((line) => line.startsWith('intro song')),
    [
      'intro song audio=webaudio heard=26 latency=30 ms=25000',
      'intro song audio=webaudio latency=0 ms=25100',
      'intro song audio=webaudio heard=5 ms=25200',
    ],
  );
});

test('song-audio: at most eight lines from one overlay, none once it is closed', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    type: 'song-audio',
    way: 'element',
    why: 'silent',
    at: 25000 + i,
  }));
  const { effects } = run([...UNTIL_PAGE, ...many]);
  assert.equal(
    logs(effects).filter((line) => line.startsWith('intro song')).length,
    8,
  );
  const closed = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 100 },
    { type: 'window-closed', at: 200 },
    { type: 'song-audio', way: 'webaudio', at: 300 },
  ]);
  assert.ok(
    !logs(closed.effects).some((line) => line.startsWith('intro song')),
  );
});

// ---------------------------------------------------------------------------
// SPEC 13.3: the judges' and the breaker's findings in the reducer.

// Point 21: the real overlay never plays before `play`, but a `playing` that
// came before it must not move the reducer (maybePlay needs phase shown).
test('a playing before play changes nothing; play is still sent when the hold goes', () => {
  const { each, state } = run(
    [
      { type: 'start', at: 0 },
      { type: 'hello', at: 150 },
      { type: 'first-frame', at: 380 },
      { type: 'playing', at: 400 }, // play not sent yet (folder pending)
      { type: 'hold-released', name: 'folder', at: 2600 },
      { type: 'playing', at: 2650 },
    ],
    { holds: ['folder'] },
  );
  assert.deepEqual(each[3], []);
  assert.deepEqual(sends(each[4]), [{ type: 'play' }]);
  assert.deepEqual(logs(each[5]), ['intro playing ms=2650']);
  assert.equal(state.phase, 'video');
  assert.equal(state.playSent, true);
});

// Point 20c: a first frame before the first hello (a script that never
// spoke cannot have painted the poster for us) does not show the window
// either; the hello that follows does, with the first frame as the reason.
test('a first frame before hello waits for hello', () => {
  const { each } = run([
    { type: 'start', at: 0 },
    { type: 'first-frame', at: 300 },
    { type: 'hello', at: 320 },
  ]);
  assert.deepEqual(each[1], []);
  assert.deepEqual(types(each[2]), [
    'send', // init
    'clear', // the show limit
    'show-window',
    'log',
    'send', // play
    'arm',
  ]);
  assert.ok(logs(each[2]).includes('intro shown ms=320 reason=first-frame'));
});

// Point 20b (the breaker: Restart Server during the opening cut the overlay
// and the song at once and the log said window-closed): the overlay is told
// `abort` (its picture and song fade out in its own 0.25 s), the window goes
// as before, the overlay's contents lives on until `released` or the abort
// limit, and the end line says `restart`.
const RESTART_PHASES = [
  'attach',
  'shown',
  'video',
  'logo-waiting',
  'logo-page',
  'finale',
  'handoff-cover',
  'handoff-removed',
];

for (const name of RESTART_PHASES) {
  test(`Restart Server during ${name}: abort, the window goes, closed on released, end reason restart`, () => {
    const { state, effects, each } = run([
      ...PHASE_PREFIXES[name],
      { type: 'restart', at: 50_000 },
      { type: 'window-closed', at: 50_005 },
      { type: 'released', at: 50_260 },
    ]);
    const n = PHASE_PREFIXES[name].length;
    const [atRestart, atClose, atReleased] = each.slice(n);
    assert.deepEqual(
      sends(atRestart).filter((c) => c.type === 'abort'),
      [{ type: 'abort' }],
      name,
    );
    assert.ok(
      logs(atRestart).some((t) => t.startsWith('intro restart ms=50000 ')),
      name,
    );
    assert.deepEqual(ofType(atRestart, 'arm'), [
      { type: 'arm', name: 'abort', ms: 500, id: state.nextTimerId - 1 },
    ]);
    // The window going does not cut the song: no close, no end yet.
    assert.equal(ofType(atClose, 'close-overlay').length, 0, name);
    assert.equal(ofType(atClose, 'ended').length, 0, name);
    assert.equal(ofType(atReleased, 'close-overlay').length, 1, name);
    assert.deepEqual(ofType(atReleased, 'ended'), [
      {
        type: 'ended',
        reason: 'restart',
        revealed: name === 'handoff-removed',
        launcher: false,
      },
    ]);
    assert.ok(
      logs(atReleased).some((t) =>
        /^intro end reason=restart ms=50260( veil=\d+)?$/.test(t),
      ),
      name,
    );
    assert.equal(state.phase, 'done');
    assert.equal(state.removed && state.closed, true);
    assert.deepEqual(state.timers, {});
    // Nothing is loaded or shown for a window that is gone.
    assert.equal(
      ofType(effects.slice(effects.indexOf(atRestart[0])), 'load-page').length,
      0,
    );
    assert.equal(
      ofType(effects.slice(effects.indexOf(atRestart[0])), 'show-window')
        .length,
      0,
    );
  });
}

test('Restart Server: the abort limit closes the overlay when released never comes', () => {
  const { each, state } = run([
    ...PHASE_PREFIXES['logo-page'],
    { type: 'restart', at: 40_000 },
    { type: 'window-closed', at: 40_002 },
    { type: 'timer', name: 'abort', at: 40_500 },
  ]);
  const last = each.at(-1);
  assert.equal(ofType(last, 'close-overlay').length, 1);
  assert.ok(logs(last).includes('intro end reason=restart ms=40500'));
  assert.equal(state.phase, 'done');
});

test('Restart Server before the overlay said hello: nothing to fade, the window ends it at once', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'restart', at: 100 },
    { type: 'hello', at: 120 }, // too late: no init for an overlay that goes
    { type: 'window-closed', at: 130 },
  ]);
  assert.deepEqual(sends(each[1]), []);
  assert.deepEqual(each[2], []);
  assert.equal(ofType(each[3], 'close-overlay').length, 1);
  assert.ok(logs(each[3]).includes('intro end reason=restart ms=130'));
  assert.equal(state.phase, 'done');
});

test('Restart Server after the end, twice, or after the window went changes nothing', () => {
  const done = run([
    ...PHASE_PREFIXES['handoff-removed'],
    { type: 'released', at: 33_000 },
    { type: 'restart', at: 40_000 },
  ]);
  assert.deepEqual(done.each.at(-1), []);
  const twice = run([
    ...PHASE_PREFIXES.video,
    { type: 'restart', at: 5000 },
    { type: 'restart', at: 5001 },
  ]);
  assert.deepEqual(twice.each.at(-1), []);
  const closed = run([
    ...PHASE_PREFIXES.video,
    { type: 'window-closed', at: 5000 },
    { type: 'restart', at: 5001 },
  ]);
  assert.deepEqual(closed.each.at(-1), []);
  assert.equal(closed.state.endReason, 'window-closed');
});

test('Restart Server while a failed page is already aborting: one abort, the end says restart', () => {
  const { effects, state } = run([
    ...UNTIL_PAGE,
    { type: 'page-stage', stage: 'failed', load: 1, at: 26_000 },
    { type: 'restart', at: 26_100 },
    { type: 'window-closed', at: 26_101 },
    { type: 'released', at: 26_250 },
  ]);
  assert.equal(sends(effects).filter((c) => c.type === 'abort').length, 1);
  assert.equal(state.endReason, 'restart');
  assert.equal(state.phase, 'done');
});

// SPEC 15 point 12 (the Mac judge, round 2): two orders after Restart
// Server that main.js cannot produce today, but that the reducer alone
// ended wrongly. (a) A failure of the server or of the page load within the
// fade: before, the end said server-failed or page-load-failed and a start
// window was asked for; now the fade goes on and the end says restart.
const LATE_FAILURES = [
  { type: 'server-failed', kind: 'server-exited' },
  { type: 'page-load-failed' },
];
for (const failure of LATE_FAILURES) {
  for (const name of ['attach', 'video', 'logo-page', 'handoff-removed']) {
    for (const closeFirst of [false, true]) {
      const order = closeFirst ? 'the window goes, then' : 'then';
      test(`Restart Server during ${name}, ${order} ${failure.type} within the fade: no start window, the end says restart`, () => {
        const prefix = PHASE_PREFIXES[name];
        const events = closeFirst
          ? [
              { type: 'restart', at: 50_000 },
              { type: 'window-closed', at: 50_005 },
              { ...failure, at: 50_100 },
            ]
          : [
              { type: 'restart', at: 50_000 },
              { ...failure, at: 50_100 },
              { type: 'window-closed', at: 50_150 },
            ];
        const { state, effects, each } = run([
          ...prefix,
          ...events,
          { type: 'released', at: 50_260 },
          { type: 'timer', name: 'abort', at: 50_500 },
        ]);
        const after = effects.slice(effects.indexOf(each[prefix.length][0]));
        assert.equal(ofType(after, 'fallback-launcher').length, 0, name);
        assert.equal(ofType(after, 'ended').length, 1, name);
        assert.equal(ofType(after, 'ended')[0].reason, 'restart', name);
        assert.equal(ofType(after, 'ended')[0].launcher, false, name);
        assert.ok(
          logs(after).some((t) => /^intro end reason=restart ms=\d+/.test(t)),
          name,
        );
        assert.ok(
          !logs(after).some((t) =>
            /^intro end reason=(server-failed|page-load-failed)/.test(t),
          ),
          name,
        );
        assertEnded(state, effects, name);
        assert.equal(state.endReason, 'restart', name);
      });
    }
  }
}

// (b) Restart Server while the overlay is broken (it failed before the page
// was loaded, and the start window stands in): before, the reducer waited
// for the window's close or the 200 s limit; now it ends at once.
test('Restart Server while the overlay is broken ends at once, with restart', () => {
  const { each, state } = run([
    { type: 'start', at: 0 },
    { type: 'hello', at: 100 },
    { type: 'overlay-loaded', at: 120 },
    { type: 'overlay-failed', reason: 'crashed', at: 500 },
    { type: 'restart', at: 2000 },
  ]);
  const last = each.at(-1);
  assert.equal(state.phase, 'done');
  assert.deepEqual(state.timers, {});
  assert.ok(logs(last).includes('intro restart ms=2000 phase=broken'));
  assert.ok(logs(last).includes('intro end reason=restart ms=2000'));
  assert.deepEqual(ofType(last, 'ended'), [
    { type: 'ended', reason: 'restart', revealed: false, launcher: true },
  ]);
  assert.equal(ofType(last, 'fallback-launcher').length, 0);
  assert.equal(ofType(last, 'load-page').length, 0);
  // The end keeps the launcher Restart Server shows (endClosesLauncher).
  assert.equal(endClosesLauncher(ofType(last, 'ended')[0], 'running'), false);
  // Later facts change nothing: no page for the window that goes.
  for (const later of [
    { type: 'server-ready', url: URL_, at: 3000 },
    { type: 'window-closed', at: 3001 },
    { type: 'restart', at: 3002 },
  ])
    assert.deepEqual(step(state, later).effects, [], later.type);
  // The same when no hello ever came (the overlay counted as broken by its
  // hello limit).
  const silent = run([
    { type: 'start', at: 0 },
    { type: 'overlay-loaded', at: 120 },
    { type: 'timer', name: 'hello', at: 1620 },
    { type: 'restart', at: 1700 },
  ]);
  assert.equal(silent.state.phase, 'done');
  assert.equal(silent.state.endReason, 'restart');
  assert.deepEqual(silent.state.timers, {});
});

test('a plain close of the window still ends at once with window-closed', () => {
  const { each } = run([
    ...PHASE_PREFIXES['logo-page'],
    { type: 'window-closed', at: 30_000 },
  ]);
  assert.equal(ofType(each.at(-1), 'close-overlay').length, 1);
  assert.ok(
    logs(each.at(-1)).includes('intro end reason=window-closed ms=30000'),
  );
});
