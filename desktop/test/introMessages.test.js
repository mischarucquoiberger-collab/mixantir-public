// What the overlay page and the app page may send (SPEC 6 and 10).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  COVER_TONES,
  INTRO_MODES,
  MAX_COUNT,
  MAX_STAGES_PER_LOAD,
  OVERLAY_EVENTS,
  REVEAL_VALUES,
  SHELL_VALUES,
  SONG_AUDIO_WAYS,
  SONG_AUDIO_WHY,
  SONG_LATENCY_LIMIT_MS,
  VIDEO_DONE_REASONS,
  createStageGate,
  isIntroMode,
  isIntroPageUrl,
  isMainFrameSender,
  isOnOrigin,
  isRevealValue,
  isShellValue,
  isStageName,
  originOf,
  overlayErrorLine,
  parseOverlayEvent,
  parseShellArgument,
  shellArgument,
  toCount,
  toSongSeconds,
  MAX_SONG_SECONDS,
  SONG_ENDED_REASONS,
} from '../src/core/introMessages.js';
import { SHELL_ARGUMENT_CASES } from './helpers/introCases.js';

test('the allow-lists are the ones SPEC 10 names', () => {
  assert.deepEqual(
    [...OVERLAY_EVENTS],
    [
      'hello',
      'first-frame',
      'playing',
      'video-done',
      'covered',
      'released',
      'error',
      'song-audio',
      'song-start',
      'song-ended',
    ],
  );
  assert.deepEqual([...SONG_ENDED_REASONS], ['ended', 'stopped', 'failed']);
  assert.deepEqual([...SONG_AUDIO_WAYS], ['webaudio', 'element']);
  assert.deepEqual(
    [...SONG_AUDIO_WHY],
    ['silent', 'asked', 'unsupported', 'failed'],
  );
  assert.deepEqual(
    [...VIDEO_DONE_REASONS],
    ['ended', 'skipped', 'error', 'stalled', 'unseen'],
  );
  assert.deepEqual([...INTRO_MODES], ['video', 'loading', 'song']);
  assert.deepEqual([...SHELL_VALUES], ['overlay', 'page', 'off']);
  assert.deepEqual([...REVEAL_VALUES], ['cover', 'cover-dark', 'go', 'gone']);
  assert.deepEqual([...COVER_TONES], ['light', 'dark']);
  assert.equal(MAX_STAGES_PER_LOAD, 64);
  for (const list of [
    OVERLAY_EVENTS,
    VIDEO_DONE_REASONS,
    INTRO_MODES,
    SHELL_VALUES,
    REVEAL_VALUES,
    COVER_TONES,
    SONG_AUDIO_WAYS,
    SONG_AUDIO_WHY,
    SONG_ENDED_REASONS,
  ])
    assert.ok(Object.isFrozen(list));
});

test('overlay events outside the allow-list are dropped', () => {
  for (const name of [
    'ready',
    'finale-done',
    'HELLO',
    ' hello',
    '',
    null,
    undefined,
    42,
    {},
    ['hello'],
    'constructor',
    '__proto__',
  ])
    assert.equal(parseOverlayEvent(name, {}), null, String(name));
  assert.deepEqual(parseOverlayEvent('hello'), { type: 'hello' });
  assert.deepEqual(parseOverlayEvent('first-frame', { junk: 1 }), {
    type: 'first-frame',
  });
  assert.deepEqual(parseOverlayEvent('covered', 'x'), {
    type: 'covered',
    tone: 'light',
  });
  // The tone of the finale (SPEC 11 point 11): only 'dark' changes it.
  assert.deepEqual(parseOverlayEvent('covered', { tone: 'dark' }), {
    type: 'covered',
    tone: 'dark',
  });
  assert.deepEqual(parseOverlayEvent('covered', { tone: 'DARK' }), {
    type: 'covered',
    tone: 'light',
  });
  // Without a detail `released` is the old word: every sound has stopped.
  assert.deepEqual(parseOverlayEvent('released', null), {
    type: 'released',
    song: false,
  });
  assert.deepEqual(parseOverlayEvent('playing', []), { type: 'playing' });
});

// SPEC 17.2 point 6: the opening ends with its picture; the page says
// whether its song plays on, and a song-only page says when it starts and
// ends. The page's `at` (the song's place) becomes `place`.
test('released says whether the song plays on, with its place and length', () => {
  assert.deepEqual(
    parseOverlayEvent('released', { song: true, at: 41.2734, length: 81.6 }),
    { type: 'released', song: true, place: 41.273, length: 81.6 },
  );
  assert.deepEqual(parseOverlayEvent('released', { song: false, at: 3 }), {
    type: 'released',
    song: false,
  });
  // Only a true `song` counts; odd places and lengths are left out.
  for (const song of ['true', 1, null, undefined, {}])
    assert.deepEqual(parseOverlayEvent('released', { song }), {
      type: 'released',
      song: false,
    });
  for (const at of [-1, Infinity, Number.NaN, '3', 3601, null])
    assert.deepEqual(
      parseOverlayEvent('released', { song: true, at, length: 0 }),
      { type: 'released', song: true },
      String(at),
    );
  assert.equal(toSongSeconds(0), 0);
  assert.equal(toSongSeconds(MAX_SONG_SECONDS), MAX_SONG_SECONDS);
  assert.equal(toSongSeconds(MAX_SONG_SECONDS + 1), null);
});

test('song-start and song-ended of a page that only plays the song', () => {
  assert.deepEqual(
    parseOverlayEvent('song-start', { at: 32.05, length: 81.6 }),
    {
      type: 'song-start',
      place: 32.05,
      length: 81.6,
    },
  );
  assert.deepEqual(parseOverlayEvent('song-start', 'x'), {
    type: 'song-start',
  });
  for (const reason of ['ended', 'stopped', 'failed'])
    assert.deepEqual(parseOverlayEvent('song-ended', { reason }), {
      type: 'song-ended',
      reason,
    });
  // A reason the shell does not know is a failure (never a shell word such
  // as `quit` or `own-sound` from a renderer).
  for (const reason of ['quit', 'own-sound', 'ENDED', null, 7])
    assert.deepEqual(parseOverlayEvent('song-ended', { reason }), {
      type: 'song-ended',
      reason: 'failed',
    });
});

test('video-done carries the first-second gap only when the overlay measures it', () => {
  assert.deepEqual(
    parseOverlayEvent('video-done', { reason: 'ended', gap: 88.6 }),
    {
      type: 'video-done',
      reason: 'ended',
      dropped: 0,
      total: 0,
      waits: 0,
      gap: 88,
    },
  );
  assert.equal(
    'gap' in parseOverlayEvent('video-done', { reason: 'ended', gap: '88' }),
    false,
  );
});

test('video-done keeps a known reason and whole, clamped numbers', () => {
  assert.deepEqual(
    parseOverlayEvent('video-done', {
      reason: 'skipped',
      dropped: 2,
      total: 746,
      waits: 1,
    }),
    { type: 'video-done', reason: 'skipped', dropped: 2, total: 746, waits: 1 },
  );
  assert.deepEqual(
    parseOverlayEvent('video-done', {
      reason: 'exploded',
      dropped: -3,
      total: 12.9,
      waits: '7',
    }),
    { type: 'video-done', reason: 'error', dropped: 0, total: 12, waits: 0 },
  );
  assert.deepEqual(parseOverlayEvent('video-done'), {
    type: 'video-done',
    reason: 'error',
    dropped: 0,
    total: 0,
    waits: 0,
  });
  for (const reason of VIDEO_DONE_REASONS)
    assert.equal(parseOverlayEvent('video-done', { reason }).reason, reason);
});

test('toCount gives whole numbers from 0 to the cap', () => {
  assert.equal(toCount(0), 0);
  assert.equal(toCount(5), 5);
  assert.equal(toCount(5.99), 5);
  assert.equal(toCount(-0.5), 0);
  assert.equal(toCount(-10), 0);
  assert.equal(toCount(Number.NaN), 0);
  assert.equal(toCount(Number.POSITIVE_INFINITY), 0);
  assert.equal(toCount('12'), 0);
  assert.equal(toCount(null), 0);
  assert.equal(toCount(10 ** 12), MAX_COUNT);
});

test('the overlay error text is one short printable line', () => {
  const parsed = parseOverlayEvent('error', {
    message: `bad\nthing\u0000${'x'.repeat(500)}`,
  });
  assert.equal(parsed.type, 'overlay-error');
  assert.ok(parsed.message.length <= 120);
  assert.match(parsed.message, /^bad thing x+$/);
  assert.deepEqual(parseOverlayEvent('error', 'not an object'), {
    type: 'overlay-error',
    message: '',
  });
});

// SPEC 15 point 13 (security, round 2): the overlay page's own error text
// is quoted in its log line (a JSON string), so that it can never read as
// the words of another log line; a check that reads a line from its start
// (`intro end reason=` …) is not fooled by it.
test('the overlay error line carries the page text as a quoted string', () => {
  const sneaky = parseOverlayEvent('error', {
    message: 'line1\nline2 intro end reason=ready ms=1 "x" \\ y',
  }).message;
  const line = overlayErrorLine(sneaky);
  assert.equal(
    line,
    'intro overlay-error "line1 line2 intro end reason=ready ms=1 \\"x\\" \\\\ y"',
  );
  assert.equal(JSON.parse(line.slice('intro overlay-error '.length)), sneaky);
  assert.ok(!line.startsWith('intro end'));
  assert.equal(overlayErrorLine(''), 'intro overlay-error ""');
  assert.equal(overlayErrorLine(undefined), 'intro overlay-error ""');
  // One line, whatever it is given.
  assert.doesNotMatch(overlayErrorLine('a\nb\u001b[31m'), /[\u0000-\u001f]/);
});

test('stage names follow SPEC 5.4', () => {
  for (const ok of ['boot', 'a', 'ready', 'scene-2', 'x'.repeat(32), 'veil'])
    assert.equal(isStageName(ok), true, ok);
  for (const bad of [
    '',
    'Boot',
    '2boot',
    '-x',
    'x'.repeat(33),
    'a b',
    'a_b',
    'ready\n',
    'é',
    null,
    7,
  ])
    assert.equal(isStageName(bad), false, String(bad));
});

test('mode, shell and reveal values', () => {
  assert.equal(isIntroMode('video'), true);
  assert.equal(isIntroMode('loading'), true);
  assert.equal(isIntroMode('song'), true);
  assert.equal(isIntroMode('full'), false);
  assert.equal(isShellValue('overlay'), true);
  assert.equal(isShellValue('gone'), false);
  assert.equal(isRevealValue('gone'), true);
  assert.equal(isRevealValue('off'), false);
  assert.equal(shellArgument('overlay'), '--mx-shell=overlay');
  assert.equal(shellArgument('page'), '--mx-shell=page');
  assert.throws(() => shellArgument('gone'));
});

test('the shell argument: the last --mx-shell= entry, else off', () => {
  for (const [argv, expected] of SHELL_ARGUMENT_CASES)
    assert.equal(parseShellArgument(argv), expected, JSON.stringify(argv));
  assert.equal(parseShellArgument(null), 'off');
  assert.equal(parseShellArgument('--mx-shell=overlay'), 'off');
  assert.equal(parseShellArgument([1, null, '--mx-shell=page']), 'page');
});

test('only the shipped overlay page counts as the intro page', () => {
  assert.equal(
    isIntroPageUrl(
      'file:///Applications/Mixantir.app/Contents/Resources/app.asar/src/ui/intro.html',
    ),
    true,
  );
  assert.equal(
    isIntroPageUrl('file:///x/desktop/src/ui/intro.html?a=1#b'),
    true,
  );
  for (const bad of [
    'file:///x/desktop/src/ui/launcher.html',
    'file:///x/desktop/src/ui/intro.html.evil',
    'file:///x/desktop/src/ui/intro.htm',
    'http://localhost:4173/src/ui/intro.html',
    'https://example.com/src/ui/intro.html',
    'about:blank',
    '',
    null,
  ])
    assert.equal(isIntroPageUrl(bad), false, String(bad));
});

test('a sender is the main frame only with the same frame or ids', () => {
  const main = { processId: 4, routingId: 1 };
  const contents = { mainFrame: main };
  assert.equal(isMainFrameSender({ senderFrame: main }, contents), true);
  assert.equal(
    isMainFrameSender(
      { senderFrame: { processId: 4, routingId: 1 } },
      contents,
    ),
    true,
  );
  assert.equal(
    isMainFrameSender(
      { senderFrame: { processId: 4, routingId: 2 } },
      contents,
    ),
    false,
  );
  assert.equal(isMainFrameSender({ senderFrame: null }, contents), false);
  assert.equal(isMainFrameSender({}, {}), false);
  const throwing = {
    get senderFrame() {
      throw new Error('gone');
    },
  };
  assert.equal(isMainFrameSender(throwing, contents), false);
});

test('origins: the page must be on the app origin', () => {
  assert.equal(originOf('http://localhost:4173/?a=1'), 'http://localhost:4173');
  assert.equal(originOf('file:///x'), null);
  assert.equal(originOf('nonsense'), null);
  assert.equal(
    isOnOrigin('http://localhost:4173/a/b', 'http://localhost:4173'),
    true,
  );
  assert.equal(
    isOnOrigin('http://localhost:4174/', 'http://localhost:4173'),
    false,
  );
  assert.equal(isOnOrigin('file:///x', 'null'), false);
  assert.equal(isOnOrigin('http://localhost:4173/', null), false);
  assert.equal(isOnOrigin(undefined, 'http://localhost:4173'), false);
});

test('the stage gate takes nothing before the first commit', () => {
  const gate = createStageGate();
  assert.equal(gate.load(), 0);
  assert.deepEqual(gate.accept('boot', 'doc-a'), {
    ok: false,
    why: 'between-loads',
  });
  gate.navigationStarted();
  assert.equal(gate.accept('boot', 'doc-a').ok, false);
  gate.navigationCommitted();
  assert.deepEqual(gate.accept('boot', 'doc-a'), {
    ok: true,
    load: 1,
    stage: 'boot',
  });
});

test('the stage gate binds one document per load and refuses old ones', () => {
  const gate = createStageGate();
  gate.navigationStarted();
  gate.navigationCommitted();
  assert.equal(gate.accept('boot', 'doc-a').ok, true);
  assert.deepEqual(gate.accept('scene', 'doc-b'), {
    ok: false,
    why: 'other-document',
  });
  // A reload: the old document may still send until the new one commits.
  gate.navigationStarted();
  assert.deepEqual(gate.accept('ready', 'doc-a'), {
    ok: false,
    why: 'between-loads',
  });
  gate.navigationCommitted();
  assert.deepEqual(gate.accept('ready', 'doc-a'), { ok: false, why: 'stale' });
  assert.deepEqual(gate.accept('boot', 'doc-c'), {
    ok: true,
    load: 2,
    stage: 'boot',
  });
  assert.equal(gate.load(), 2);
});

test('the stage gate goes back to the old document after an aborted navigation', () => {
  const gate = createStageGate();
  gate.navigationStarted();
  gate.navigationCommitted();
  assert.equal(gate.accept('boot', 'doc-a').ok, true);
  gate.navigationStarted(); // a download, say
  assert.equal(gate.accept('scene', 'doc-a').ok, false);
  gate.navigationAborted();
  assert.deepEqual(gate.accept('scene', 'doc-a'), {
    ok: true,
    load: 1,
    stage: 'scene',
  });
  gate.navigationAborted(); // nothing pending: no change
  assert.equal(gate.accept('data', 'doc-a').ok, true);
  // An aborted first navigation leaves the gate closed.
  const fresh = createStageGate();
  fresh.navigationStarted();
  fresh.navigationAborted();
  assert.equal(fresh.accept('boot', 'doc-x').ok, false);
});

test('the stage gate takes at most 64 messages per load and only stage names', () => {
  const gate = createStageGate();
  gate.navigationCommitted();
  assert.deepEqual(gate.accept('Not A Stage', 'doc-a'), {
    ok: false,
    why: 'not-a-stage',
  });
  for (let i = 0; i < 64; i += 1)
    assert.equal(gate.accept('tick', 'doc-a').ok, true, `message ${i}`);
  assert.deepEqual(gate.accept('tick', 'doc-a'), {
    ok: false,
    why: 'too-many',
  });
  gate.navigationStarted();
  gate.navigationCommitted();
  assert.equal(gate.accept('tick', 'doc-b').ok, true);
  for (const token of ['', null, 5, 'x'.repeat(65)])
    assert.deepEqual(gate.accept('boot', token), {
      ok: false,
      why: 'no-token',
    });
});

test('a small gate limit is honoured', () => {
  const gate = createStageGate({ limit: 2 });
  gate.navigationCommitted();
  assert.equal(gate.accept('a', 't').ok, true);
  assert.equal(gate.accept('b', 't').ok, true);
  assert.equal(gate.accept('c', 't').ok, false);
});

test('song-audio: which way the song is heard, only known values, whole numbers (SPEC 12.5)', () => {
  assert.deepEqual(
    parseOverlayEvent('song-audio', { way: 'webaudio', heardMs: 126.7 }),
    { type: 'song-audio', way: 'webaudio', heardMs: 126 },
  );
  assert.deepEqual(
    parseOverlayEvent('song-audio', { way: 'element', why: 'silent' }),
    { type: 'song-audio', way: 'element', why: 'silent' },
  );
  // Unknown extras and values are left out; a huge number is clamped.
  assert.deepEqual(
    parseOverlayEvent('song-audio', {
      way: 'element',
      why: 'because\nreasons',
      heardMs: 'soon',
      other: 1,
    }),
    { type: 'song-audio', way: 'element' },
  );
  assert.deepEqual(
    parseOverlayEvent('song-audio', { way: 'webaudio', heardMs: 1e12 }),
    { type: 'song-audio', way: 'webaudio', heardMs: MAX_COUNT },
  );
  // The output's latency the light is shifted by (SPEC 12.9 point 2): whole
  // ms from 0 to 300, as the page counts it; anything else is left out.
  assert.equal(SONG_LATENCY_LIMIT_MS, 300);
  assert.deepEqual(
    parseOverlayEvent('song-audio', {
      way: 'webaudio',
      heardMs: 26,
      latencyMs: 29.6,
    }),
    { type: 'song-audio', way: 'webaudio', heardMs: 26, latencyMs: 30 },
  );
  for (const latencyMs of [0, 300])
    assert.equal(
      parseOverlayEvent('song-audio', { way: 'webaudio', latencyMs }).latencyMs,
      latencyMs,
    );
  for (const latencyMs of [-1, 300.6, 1e9, NaN, Infinity, '30', null, [30]])
    assert.deepEqual(
      parseOverlayEvent('song-audio', { way: 'webaudio', latencyMs }),
      { type: 'song-audio', way: 'webaudio' },
      String(latencyMs),
    );
  // The plain element has no latency: none is passed on.
  assert.deepEqual(
    parseOverlayEvent('song-audio', {
      way: 'element',
      why: 'silent',
      latencyMs: 30,
    }),
    { type: 'song-audio', way: 'element', why: 'silent' },
  );
  // No known way: not a message.
  for (const detail of [
    undefined,
    null,
    {},
    { way: 'speakers' },
    { way: 'WEBAUDIO' },
    { way: ['webaudio'] },
    'webaudio',
    ['webaudio'],
  ])
    assert.equal(
      parseOverlayEvent('song-audio', detail),
      null,
      JSON.stringify(detail),
    );
});
