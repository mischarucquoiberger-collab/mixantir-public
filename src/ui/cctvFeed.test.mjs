// src/ui/cctvFeed.test.mjs
// C7: what the camera panel says about the picture (presentCctvFeed). Pure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { presentCctvFeed } from './cctvFrames.js';
import { isolate, setLocale, t } from '../i18n/index.js';

const NOW = 1_800_000_000_000;
const IDLE = Object.freeze({
  loading: false,
  error: false,
  hasFrame: false,
  slow: false,
  loadedAt: 0,
  shownAt: 0,
});
const SHOWN = Object.freeze({
  ...IDLE,
  hasFrame: true,
  loadedAt: NOW - 500,
  shownAt: NOW - 60_000,
});
const still = Object.freeze({
  id: 'a',
  sourceKind: 'snapshot',
  sourceStatus: 'ok',
  feedType: 'image',
});
const EMPTY = Object.freeze({
  tone: '',
  label: null,
  placeholder: '',
  note: '',
  preview: '',
});
const failed = Object.freeze({
  ...still,
  sourceStatus: 'degraded',
  frameState: 'stale',
  frameStaleReason: 'failed',
  frameFailures: 2,
  frameAt: NOW - 43_000,
  frameRetryAt: NOW + 20_000,
  sourceMessage: 'Serving last snapshot; refresh failed',
});

function feed(camera, frame = SHOWN, enabled = true) {
  return presentCctvFeed(camera, enabled, frame, NOW);
}

test('nothing selected', () => {
  const idle = { cameraId: '', state: 'idle', ...EMPTY };
  assert.deepEqual(presentCctvFeed(null, true, IDLE, NOW), idle);
  assert.deepEqual(presentCctvFeed(still, false, IDLE, NOW), idle);
});

test('first load', () => {
  assert.deepEqual(feed(still, { ...IDLE, loading: true }), {
    cameraId: 'a',
    state: 'connecting',
    ...EMPTY,
  });
});

test('slow first load', () => {
  assert.deepEqual(feed(still, { ...IDLE, loading: true, slow: true }), {
    cameraId: 'a',
    state: 'slow',
    ...EMPTY,
    placeholder: 'ACQUIRING FRAME · SLOW',
  });
});

test('no answer from the app', () => {
  assert.deepEqual(feed(still, { ...IDLE, error: true }), {
    cameraId: 'a',
    state: 'unavailable',
    ...EMPTY,
    placeholder: 'FRAME · UNAVAILABLE · retry pending',
    note: 'retry pending',
    preview: 'FRAME · UNAVAILABLE',
  });
});

test("a healthy still says its picture's own age, never LIVE", () => {
  // The owner's Caltrans camera: fetched 4 s ago, but the picture is 326 s
  // old and Caltrans renews it every 5 minutes.
  assert.deepEqual(
    feed({
      ...still,
      frameState: 'live',
      frameAt: NOW - 4000,
      pictureAt: NOW - 326_000,
      pictureAgeSource: 'last-modified',
      periodMs: 300_000,
    }),
    {
      cameraId: 'a',
      state: 'live',
      tone: '',
      label: 'SNAPSHOT · 5 min ago',
      placeholder: '',
      note: 'NEW PICTURE EVERY 5 MIN',
      preview: '',
    },
  );
});

test('a still whose picture age is unknown says SNAPSHOT alone', () => {
  // An older server (no picture fields) or a source that cannot say: the
  // time since the fetch is never shown as the picture's age.
  const expected = {
    cameraId: 'a',
    state: 'live',
    tone: '',
    label: 'SNAPSHOT',
    placeholder: '',
    note: '',
    preview: '',
  };
  assert.deepEqual(
    feed({ ...still, frameState: 'live', frameAt: NOW - 4000 }),
    expected,
  );
  assert.deepEqual(
    feed({
      ...still,
      frameState: 'live',
      frameAt: NOW - 4000,
      pictureAt: NOW - 4000,
      pictureAgeSource: 'unknown',
    }),
    expected,
  );
  assert.equal(
    feed({
      ...still,
      frameState: 'live',
      pictureAgeSource: 'unknown',
      periodMs: 30_000,
    }).note,
    'NEW PICTURE EVERY 30 S',
  );
});

test('the rhythm note: seconds under 90 s, else whole minutes', () => {
  const cases = [
    [10_000, 'NEW PICTURE EVERY 10 S'],
    [89_000, 'NEW PICTURE EVERY 89 S'],
    [90_000, 'NEW PICTURE EVERY 2 MIN'],
    [120_000, 'NEW PICTURE EVERY 2 MIN'],
    [300_000, 'NEW PICTURE EVERY 5 MIN'],
  ];
  for (const [periodMs, note] of cases) {
    const camera = {
      ...still,
      frameState: 'live',
      pictureAt: NOW - 1000,
      pictureAgeSource: 'hash',
      periodMs,
    };
    assert.equal(feed(camera).note, note, String(periodMs));
  }
});

test('a picture older than twice its rhythm is STALE', () => {
  const camera = {
    ...still,
    frameState: 'live',
    frameAt: NOW - 3000,
    pictureAt: NOW - 601_000,
    pictureAgeSource: 'last-modified',
    periodMs: 300_000,
  };
  assert.deepEqual(feed(camera), {
    cameraId: 'a',
    state: 'stale',
    tone: 'warn',
    label: 'SNAPSHOT · STALE',
    placeholder: '',
    note: 'LAST FRAME · 10 min ago · NEW PICTURE EVERY 5 MIN',
    preview: '',
  });
  // Exactly twice its rhythm is still healthy.
  const healthy = feed({ ...camera, pictureAt: NOW - 600_000 });
  assert.equal(healthy.label, 'SNAPSHOT · 10 min ago');
  assert.equal(healthy.tone, '');
});

test('a still whose period is not learned says its age alone and is never STALE by a period', () => {
  // A Caltrans still before the camera taught its period: the server sends
  // no X-CCTV-Period-Ms, so there is no period note and no twice-the-period
  // STALE, however old the picture.
  for (const [ageMs, label] of [
    [20_000, 'SNAPSHOT · 20 s ago'],
    [326_000, 'SNAPSHOT · 5 min ago'],
    [1_500_000, 'SNAPSHOT · 25 min ago'],
  ]) {
    assert.deepEqual(
      feed({
        ...still,
        frameState: 'live',
        frameAt: NOW - 4000,
        pictureAt: NOW - ageMs,
        pictureAgeSource: 'last-modified',
        periodMs: null,
        nextDueAt: null,
      }),
      {
        cameraId: 'a',
        state: 'live',
        tone: '',
        label,
        placeholder: '',
        note: '',
        preview: '',
      },
      label,
    );
  }
});

test('the picture age keeps counting between frames', () => {
  const camera = {
    ...still,
    frameState: 'live',
    pictureAt: NOW - 58_000,
    pictureAgeSource: 'last-modified',
  };
  const at = (now) => presentCctvFeed(camera, true, SHOWN, now).label;
  assert.equal(at(NOW), 'SNAPSHOT · 58 s ago');
  assert.equal(at(NOW + 1000), 'SNAPSHOT · 59 s ago');
  assert.equal(at(NOW + 2000), 'SNAPSHOT · 1 min ago');
});

test('an older frame after a failure', () => {
  assert.deepEqual(feed(failed), {
    cameraId: 'a',
    state: 'stale',
    tone: 'warn',
    label: 'SNAPSHOT · STALE',
    placeholder: '',
    note: 'LAST FRAME · 43 s ago · retrying in 20s',
    preview: '',
  });
  assert.equal(
    feed({ ...failed, frameAt: NOW - 180_000 }).note,
    'LAST FRAME · 3 min ago · retrying in 20s',
  );
});

test('a slow camera', () => {
  const pending = {
    ...still,
    sourceStatus: 'degraded',
    frameState: 'stale',
    frameStaleReason: 'pending',
    frameFailures: 0,
    frameAt: NOW - 24_000,
    sourceMessage: 'Serving last snapshot; refresh pending',
  };
  assert.deepEqual(feed(pending), {
    cameraId: 'a',
    state: 'slow',
    tone: 'warn',
    label: 'SNAPSHOT · SLOW',
    placeholder: '',
    note: 'LAST FRAME · 24 s ago',
    preview: '',
  });
  const { frameStaleReason, ...noReason } = pending;
  assert.equal(frameStaleReason, 'pending');
  assert.equal(feed(noReason).label, 'SNAPSHOT · SLOW');
  const retried = feed({ ...pending, frameFailures: 1 });
  assert.equal(retried.state, 'stale');
  assert.equal(retried.label, 'SNAPSHOT · STALE');
  assert.equal(retried.note, 'LAST FRAME · 24 s ago · retry pending');
});

test('offline', () => {
  const offline = {
    ...still,
    sourceKind: 'synthetic',
    sourceStatus: 'degraded',
    frameState: 'offline',
    frameFailures: 3,
    frameLastOkAt: NOW - 840_000,
    frameRetryAt: NOW + 40_000,
    sourceMessage: 'Upstream unavailable',
  };
  assert.deepEqual(feed(offline), {
    cameraId: 'a',
    state: 'offline',
    tone: 'bad',
    label: 'CAMERA · OFFLINE',
    placeholder: '',
    note: 'LAST FRAME · 14 min ago · retrying in 40s',
    preview: '',
  });
  const noTimes = { ...offline, frameLastOkAt: null, frameRetryAt: null };
  assert.equal(feed(noTimes).note, 'retry pending');
  assert.equal(
    feed({ ...noTimes, sourceMessage: 'No source configured' }).note,
    '',
  );
});

test('offline wins over a refresh that is under way', () => {
  const offline = {
    ...still,
    sourceKind: 'synthetic',
    sourceStatus: 'degraded',
    frameState: 'offline',
    frameFailures: 3,
    frameLastOkAt: NOW - 840_000,
    frameRetryAt: NOW + 40_000,
    sourceMessage: 'Upstream unavailable',
  };
  assert.equal(
    feed(offline, { ...SHOWN, loading: true, slow: true }).label,
    'CAMERA · OFFLINE',
  );
});

test('a dead camera reads offline without a state from the server', () => {
  assert.deepEqual(
    feed({
      ...still,
      sourceKind: 'synthetic',
      sourceStatus: 'degraded',
      sourceMessage: 'Upstream unavailable',
    }),
    {
      cameraId: 'a',
      state: 'offline',
      tone: 'bad',
      label: 'CAMERA · OFFLINE',
      placeholder: '',
      note: 'retry pending',
      preview: '',
    },
  );
});

test('a refresh that failed over a live picture', () => {
  assert.deepEqual(
    feed(
      { ...still, frameState: 'live', frameAt: NOW - 30_000 },
      { ...SHOWN, error: true, loadedAt: NOW - 25_000 },
    ),
    {
      cameraId: 'a',
      state: 'stale',
      tone: 'warn',
      label: 'SNAPSHOT · STALE',
      placeholder: '',
      note: 'LAST FRAME · 25 s ago · retry pending',
      preview: '',
    },
  );
});

const unknown = Object.freeze({
  id: 'a',
  sourceKind: 'ohgo-open-data',
  sourceStatus: 'unknown',
});

test('state not known yet, right after the first picture', () => {
  assert.deepEqual(feed(unknown, { ...SHOWN, shownAt: NOW - 500 }), {
    cameraId: 'a',
    state: 'connecting',
    ...EMPTY,
    label: 'FRAME · LOADING',
  });
  assert.deepEqual(feed(unknown, { ...SHOWN, shownAt: NOW - 3000 }), {
    cameraId: 'a',
    state: 'unknown',
    ...EMPTY,
  });
});

test('a later refresh does not bring the grace back', () => {
  assert.deepEqual(
    feed(unknown, { ...SHOWN, shownAt: NOW - 30_000, loadedAt: NOW - 200 }),
    { cameraId: 'a', state: 'unknown', ...EMPTY },
  );
});

test('a server that sends no state changes nothing', () => {
  const expected = { cameraId: 'a', state: 'unknown', ...EMPTY };
  assert.deepEqual(feed(still, { ...SHOWN, shownAt: NOW - 500 }), expected);
  assert.deepEqual(
    feed(still, { ...SHOWN, loading: true, slow: true }),
    expected,
  );
  assert.deepEqual(
    feed({ ...still, sourceStatus: 'degraded' }, { ...SHOWN, error: true }),
    expected,
  );
});

test('live video', () => {
  const video = (liveState) =>
    feed({ id: 'v', feedType: 'hls', isVideo: true, liveState }, IDLE);
  assert.deepEqual(video('connecting'), {
    cameraId: 'v',
    state: 'connecting',
    tone: 'warn',
    label: 'LIVE · CONNECTING',
    placeholder: 'CONNECTING',
    note: '',
    preview: 'LIVE',
  });
  assert.deepEqual(video('playing'), {
    cameraId: 'v',
    state: 'live',
    tone: 'live',
    label: 'LIVE VIDEO',
    placeholder: '',
    note: '',
    preview: 'LIVE',
  });
  const behind = (liveBehindMs) =>
    feed(
      {
        id: 'v',
        feedType: 'hls',
        isVideo: true,
        liveState: 'playing',
        liveBehindMs,
      },
      IDLE,
    );
  assert.deepEqual(behind(14_000), {
    cameraId: 'v',
    state: 'live',
    tone: 'live',
    label: 'LIVE VIDEO',
    placeholder: '',
    note: 'shown 14 s behind',
    preview: 'LIVE',
  });
  assert.equal(behind(14_499).note, 'shown 14 s behind');
  assert.equal(behind(14_500).note, 'shown 15 s behind');
  assert.equal(behind(-300).note, 'shown 0 s behind');
  assert.equal(behind(null).note, '');
  assert.equal(behind(Number.NaN).note, '');
  assert.deepEqual(video('stalled'), {
    cameraId: 'v',
    state: 'stalled',
    tone: 'warn',
    label: 'LIVE · RECONNECTING',
    placeholder: '',
    note: '',
    preview: 'LIVE',
  });
  assert.deepEqual(video('recovering'), {
    cameraId: 'v',
    state: 'reconnecting',
    tone: 'warn',
    label: 'LIVE · RECONNECTING',
    placeholder: 'RECONNECTING',
    note: '',
    preview: 'LIVE',
  });
  assert.deepEqual(video(undefined), {
    cameraId: 'v',
    state: 'unknown',
    ...EMPTY,
    preview: 'LIVE',
  });
});

// Breaker must-fix 4: a video camera with a still shows the still while its
// first session connects; the still keeps its own words and the note says
// the live video is on its way.
test('a still while live video connects says so', () => {
  const base = {
    ...still,
    isVideo: false,
    liveState: 'connecting',
    frameState: 'live',
    frameAt: NOW - 1000,
    pictureAt: NOW - 240_000,
    pictureAgeSource: 'last-modified',
    periodMs: 300_000,
  };
  const shown = feed(base);
  assert.equal(shown.label, 'SNAPSHOT · 4 min ago');
  assert.equal(shown.note, 'NEW PICTURE EVERY 5 MIN · LIVE · CONNECTING');
  // Before the still's own row has arrived.
  const early = feed({ ...base, frameState: '' });
  assert.equal(early.label, 'FRAME · LOADING');
  assert.equal(early.note, 'LIVE · CONNECTING');
});

test('stills while video is down', () => {
  const base = {
    ...still,
    isVideo: false,
    liveState: 'retrying',
    liveRetryAt: NOW + 12_000,
    frameState: 'live',
    frameAt: NOW - 1000,
    pictureAt: NOW - 2000,
    pictureAgeSource: 'last-modified',
  };
  const retrying = feed(base);
  assert.equal(retrying.label, 'SNAPSHOT · 2 s ago');
  assert.equal(retrying.tone, '');
  assert.equal(retrying.note, 'LIVE VIDEO UNAVAILABLE · retrying in 12s');
  assert.equal(
    feed({ ...base, liveState: 'down' }).note,
    'LIVE VIDEO UNAVAILABLE',
  );
  assert.equal(
    feed({ ...base, liveRetryAt: null }).note,
    'LIVE VIDEO UNAVAILABLE · retry pending',
  );
  // Contract C2: the relay marked the video unavailable, the still is 40 s
  // old and renewed every 30 s.
  const marked = feed({
    ...base,
    liveState: 'down',
    pictureAt: NOW - 40_000,
    periodMs: 30_000,
  });
  assert.equal(marked.label, 'SNAPSHOT · 40 s ago');
  assert.equal(marked.tone, '');
  assert.equal(marked.note, 'NEW PICTURE EVERY 30 S · LIVE VIDEO UNAVAILABLE');
  assert.equal(
    feed({ ...base, frameState: '' }, { ...IDLE, loading: true }).note,
    'LIVE VIDEO UNAVAILABLE · retrying in 12s',
  );
});

test("the still keeps its own kind when the row on file is the stream route's", () => {
  assert.equal(
    feed({
      ...still,
      sourceKind: 'fallback',
      sourceStatus: 'degraded',
      frameKind: 'snapshot',
      frameState: 'live',
      frameAt: NOW - 2000,
      pictureAt: NOW - 2000,
      pictureAgeSource: 'hash',
      isVideo: false,
      liveState: 'retrying',
      liveRetryAt: null,
    }).label,
    'SNAPSHOT · 2 s ago',
  );
});

test('a Québec camera', () => {
  assert.deepEqual(feed({ id: 'q', sourceKind: 'quebec-511-browser' }, IDLE), {
    cameraId: 'q',
    state: 'idle',
    ...EMPTY,
    preview: 'Camera view',
  });
});

test('ages', () => {
  const cases = [
    [NOW - 59_999, '59 s ago'],
    [NOW - 60_000, '1 min ago'],
    [NOW - 3_599_000, '59 min ago'],
    [NOW - 3_600_000, '1 h ago'],
    [NOW - 90_000_000, '1 d ago'],
    [NOW + 5000, '0 s ago'],
  ];
  for (const [pictureAt, age] of cases) {
    const camera = {
      ...still,
      frameState: 'live',
      pictureAt,
      pictureAgeSource: 'last-modified',
    };
    assert.equal(feed(camera).label, `SNAPSHOT · ${age}`);
    assert.equal(feed(camera).note, '');
  }
});

test('retry text', () => {
  const cases = [
    [NOW + 1, 'retrying in 1s'],
    [NOW, 'retry pending'],
    [NOW - 5, 'retry pending'],
    [NOW + 601_000, 'retry pending'],
    [NOW + 600_000, 'retrying in 600s'],
  ];
  for (const [frameRetryAt, last] of cases) {
    const note = feed({ ...failed, frameRetryAt }).note;
    assert.equal(note.split(' · ').at(-1), last, String(frameRetryAt));
  }
});

test('another language changes the words, not the ids', (t_) => {
  t_.after(() => setLocale('en'));
  setLocale('ru');
  const result = feed({
    ...still,
    frameState: 'live',
    frameAt: NOW - 1000,
    pictureAt: NOW - 4000,
    pictureAgeSource: 'last-modified',
    periodMs: 300_000,
  });
  assert.equal(result.label, `${t('SNAPSHOT')} · ${t('{n} s ago', { n: 4 })}`);
  assert.notEqual(result.label, 'SNAPSHOT · 4 s ago');
  assert.equal(result.note, t('NEW PICTURE EVERY {n} MIN', { n: 5 }));
  assert.notEqual(result.note, 'NEW PICTURE EVERY 5 MIN');
  assert.equal(result.state, 'live');
  assert.equal(result.tone, '');
  const video = feed(
    {
      id: 'v',
      feedType: 'hls',
      isVideo: true,
      liveState: 'playing',
      liveBehindMs: 14_000,
    },
    IDLE,
  );
  assert.equal(video.label, t('LIVE VIDEO'));
  assert.notEqual(video.label, 'LIVE VIDEO');
  assert.equal(video.note, t('shown {seconds} s behind', { seconds: 14 }));
});

test('right to left: each part is its own unit', (t_) => {
  t_.after(() => setLocale('en'));
  setLocale('ar');
  const note = feed({ ...failed, frameAt: NOW - 180_000 }).note;
  assert.equal(
    note,
    [
      t('LAST FRAME · {age}', { age: t('{n} min ago', { n: 3 }) }),
      t('retrying in {seconds}s', { seconds: 20 }),
    ]
      .map(isolate)
      .join(' · '),
  );
  assert.equal(note[0], '⁨');
  assert.equal(note.at(-1), '⁩');
  setLocale('en');
  const english = feed({ ...failed, frameAt: NOW - 180_000 }).note;
  assert.ok(!english.includes('⁨'));
  assert.ok(!english.includes('⁩'));
});

// Final round, point A: while live video is retried, the note carries one
// retry part, the video's. The still's own retry part is left out then only.
const dropped = Object.freeze({
  ...still,
  isVideo: false,
  liveState: 'retrying',
  liveRetryAt: NOW + 5000,
});
const offlineStill = Object.freeze({
  sourceKind: 'synthetic',
  sourceStatus: 'degraded',
  frameState: 'offline',
  frameFailures: 3,
  frameLastOkAt: NOW - 840_000,
  frameRetryAt: NOW + 40_000,
  sourceMessage: 'Upstream unavailable',
});

test('a video being retried over a still that is also pending says retry pending once', () => {
  const camera = {
    ...dropped,
    ...offlineStill,
    frameLastOkAt: null,
    frameRetryAt: null,
    liveRetryAt: null,
  };
  assert.equal(feed(camera).note, 'LIVE VIDEO UNAVAILABLE · retry pending');
  assert.equal(
    feed(camera, { ...IDLE, error: true }).note,
    'LIVE VIDEO UNAVAILABLE · retry pending',
  );
});

test('a video being retried over an offline still shows one countdown, the video’s', () => {
  const result = feed({ ...dropped, ...offlineStill });
  assert.equal(result.label, 'CAMERA · OFFLINE');
  assert.equal(
    result.note,
    'LAST FRAME · 14 min ago · LIVE VIDEO UNAVAILABLE · retrying in 5s',
  );
});

test('a stale still while the video is retried keeps its age, not its retry', () => {
  const stale = feed({ ...failed, ...dropped, sourceKind: 'snapshot' });
  assert.equal(stale.label, 'SNAPSHOT · STALE');
  assert.equal(
    stale.note,
    'LAST FRAME · 43 s ago · LIVE VIDEO UNAVAILABLE · retrying in 5s',
  );
  const refreshFailed = feed(
    { ...dropped, frameState: 'live', frameAt: NOW - 30_000 },
    { ...SHOWN, error: true, loadedAt: NOW - 25_000 },
  );
  assert.equal(refreshFailed.label, 'SNAPSHOT · STALE');
  assert.equal(
    refreshFailed.note,
    'LAST FRAME · 25 s ago · LIVE VIDEO UNAVAILABLE · retrying in 5s',
  );
  // The box keeps its own words: the placeholder is not the note.
  assert.equal(
    feed({ ...dropped, frameState: '' }, { ...IDLE, error: true }).placeholder,
    'FRAME · UNAVAILABLE · retry pending',
  );
});

test('the notes of a camera without live video are unchanged, state by state', () => {
  const pending = {
    ...still,
    sourceStatus: 'degraded',
    frameState: 'stale',
    frameStaleReason: 'pending',
    frameFailures: 0,
    frameAt: NOW - 24_000,
    sourceMessage: 'Serving last snapshot; refresh pending',
  };
  const cases = [
    ['connecting', still, { ...IDLE, loading: true }, ''],
    ['slow', still, { ...IDLE, loading: true, slow: true }, ''],
    ['unavailable', still, { ...IDLE, error: true }, 'retry pending'],
    [
      'offline',
      { ...still, ...offlineStill },
      SHOWN,
      'LAST FRAME · 14 min ago · retrying in 40s',
    ],
    [
      'offline',
      { ...still, ...offlineStill, frameLastOkAt: null, frameRetryAt: null },
      SHOWN,
      'retry pending',
    ],
    ['slow', pending, SHOWN, 'LAST FRAME · 24 s ago'],
    [
      'stale',
      { ...pending, frameFailures: 1 },
      SHOWN,
      'LAST FRAME · 24 s ago · retry pending',
    ],
    ['stale', failed, SHOWN, 'LAST FRAME · 43 s ago · retrying in 20s'],
    [
      'stale',
      { ...still, frameState: 'live', frameAt: NOW - 30_000 },
      { ...SHOWN, error: true, loadedAt: NOW - 25_000 },
      'LAST FRAME · 25 s ago · retry pending',
    ],
    [
      'live',
      {
        ...still,
        frameState: 'live',
        frameAt: NOW - 4000,
        pictureAt: NOW - 4000,
        periodMs: 60_000,
      },
      SHOWN,
      'NEW PICTURE EVERY 60 S',
    ],
    ['live', { ...still, frameState: 'live', frameAt: NOW - 4000 }, SHOWN, ''],
    ['connecting', unknown, { ...SHOWN, shownAt: NOW - 500 }, ''],
    ['unknown', still, SHOWN, ''],
  ];
  for (const [state, camera, frame, note] of cases) {
    const result = feed(camera, frame);
    assert.equal(result.state, state, note);
    assert.equal(result.note, note, state);
    // Video that is down for good adds its words and changes nothing else.
    const down = feed({ ...camera, liveState: 'down' }, frame);
    assert.equal(
      down.note,
      note ? `${note} · LIVE VIDEO UNAVAILABLE` : 'LIVE VIDEO UNAVAILABLE',
      `${state} down`,
    );
  }
});

// Final round, point B: once live video has fallen back to stills, the badge
// never keeps the stream's LIVE · OK over a still whose state is not known.
const fellBack = Object.freeze({
  id: 'v',
  feedType: 'hls',
  sourceKind: 'live',
  sourceStatus: 'ok',
  sourceMessage: 'Live HLS connected',
  isVideo: false,
  liveState: 'retrying',
  liveRetryAt: NOW + 5000,
});

test('right after a fallback the shown still reads FRAME · LOADING, not LIVE · OK', () => {
  for (const liveState of ['retrying', 'down']) {
    const camera = { ...fellBack, liveState };
    const shown = feed(camera, { ...SHOWN, shownAt: NOW - 200 });
    assert.equal(shown.label, 'FRAME · LOADING', liveState);
    assert.equal(shown.state, 'connecting', liveState);
    assert.equal(shown.tone, '', liveState);
    // Long after the first picture, still not the stream's words.
    const later = feed(camera, { ...SHOWN, shownAt: NOW - 60_000 });
    assert.equal(later.label, 'FRAME · LOADING', liveState);
    assert.equal(
      feed(camera, { ...SHOWN, error: true }).label,
      'FRAME · LOADING',
      liveState,
    );
  }
  assert.equal(
    feed(fellBack, SHOWN).note,
    'LIVE VIDEO UNAVAILABLE · retrying in 5s',
  );
});

test('after a fallback the still’s own state wins as soon as it is known', () => {
  const known = feed({
    ...fellBack,
    frameKind: 'snapshot',
    frameState: 'live',
    frameAt: NOW - 2000,
    pictureAt: NOW - 2000,
    pictureAgeSource: 'last-modified',
  });
  assert.equal(known.label, 'SNAPSHOT · 2 s ago');
  assert.equal(known.tone, '');
  assert.equal(
    feed({ ...fellBack, ...offlineStill, sourceKind: 'synthetic' }).label,
    'CAMERA · OFFLINE',
  );
  // A first picture on its way leaves the label to the badge (FRAME · LOADING).
  assert.equal(feed(fellBack, { ...IDLE, loading: true }).label, null);
});

test('playing video and stills without video keep their badges', () => {
  assert.equal(
    feed({ ...fellBack, isVideo: true, liveState: 'playing' }, IDLE).label,
    'LIVE VIDEO',
  );
  // SPEC 22.9: the stream's row (kind live) no longer lends LIVE · OK to a
  // still on show; the still reads as a still (was: label null, LIVE · OK).
  assert.equal(feed({ ...fellBack, liveState: '' }, SHOWN).label, 'SNAPSHOT');
});
