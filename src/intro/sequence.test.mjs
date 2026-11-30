import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PHASES,
  TIMES,
  finaleStretch,
  initialState,
  playsThrough,
  sequenceConfig,
  step,
} from './sequence.js';

/**
 * Drives the machine like a host: keeps the timers it asks for, fires them
 * when the clock passes them, and records every effect. With `songAt`
 * (now -> the song's clock in ms, or null), the events that start the
 * finale carry the song's clock, as the director gives it.
 */
function harness(options, { songAt = null } = {}) {
  const cfg = sequenceConfig(options);
  let state = initialState(cfg);
  let now = 0;
  const timers = new Map();
  const effects = [];
  const phases = [state.phase];
  function apply(event) {
    const clock =
      songAt &&
      (event.type === 'finale' ||
        (event.type === 'timer' && event.name === 'peak'))
        ? { songMs: songAt(now) }
        : {};
    const result = step(state, { ...event, ...clock, now });
    state = result.state;
    for (const effect of result.effects) {
      effects.push({ ...effect, at: now });
      if (effect.type === 'timer') timers.set(effect.name, now + effect.ms);
      if (effect.type === 'clear-timer') timers.delete(effect.name);
    }
    if (phases[phases.length - 1] !== state.phase) phases.push(state.phase);
    return result;
  }
  return {
    cfg,
    get state() {
      return state;
    },
    get now() {
      return now;
    },
    effects,
    phases,
    timers,
    send: apply,
    /** Let `ms` pass, firing due timers in order. */
    wait(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].sort((a, b) => a[1] - b[1])[0];
        if (!due || due[1] > until) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1]);
        apply({ type: 'timer', name: due[0] });
      }
      now = until;
    },
    /** Fire every pending timer, earliest first, until none is left. */
    flush(limit = 200) {
      for (let i = 0; i < limit && timers.size; i += 1) {
        const [name, at] = [...timers].sort((a, b) => a[1] - b[1])[0];
        timers.delete(name);
        now = Math.max(now, at);
        apply({ type: 'timer', name });
      }
    },
    types: () => effects.map((effect) => effect.type),
    of: (type) => effects.filter((effect) => effect.type === type),
    notes: () =>
      effects
        .filter((effect) => effect.type === 'notify')
        .map((effect) => effect.name),
  };
}

/** Play the video from its first frame up to media time `t` (seconds). */
function playTo(h, t, { from = 0, stepS = 0.1 } = {}) {
  for (let x = from; x <= t + 1e-9; x += stepS) {
    h.send({ type: 'video-time', t: Math.round(x * 1000) / 1000 });
    if (h.state.phase !== 'video') return;
    h.wait(stepS * 1000);
  }
}

test('the full sequence: cross-fade, takeover, song at once, lettering, light, finale, done after the song', () => {
  const h = harness({
    kind: 'full',
    takeoverAt: 23.8,
    times: { expectMs: 1500 },
  });
  h.send({ type: 'start' });
  assert.equal(h.state.phase, 'video');
  assert.ok(h.timers.has('first-frame'));
  h.wait(300);
  h.send({ type: 'first-frame' });
  assert.equal(h.of('video-play').length, 1);
  assert.ok(h.timers.has('video-max') && h.timers.has('stall'));
  h.send({ type: 'playing' });
  playTo(h, 23.5);
  assert.equal(h.state.phase, 'video', 'still before the cross-fade ends');
  assert.deepEqual(
    h.of('crossfade').map(({ from, ms }) => ({ from, ms })),
    [{ from: 23.55, ms: 400 }],
    'the host hears of the cross-fade early enough to time it by media time',
  );
  assert.equal(h.of('takeover').length, 0);
  h.send({ type: 'video-time', t: 23.94 });
  assert.equal(h.state.phase, 'video');
  h.send({ type: 'video-time', t: 23.95 });
  assert.equal(h.state.phase, 'logo');
  const takeover = h.of('takeover')[0];
  assert.equal(takeover.reason, 'takeover');
  assert.equal(h.of('gate-open').length, 1);
  assert.equal(h.of('mark-played').length, 1);
  assert.equal(h.of('video-release').length, 0, 'the video plays on unseen');
  assert.equal(h.of('song-start').length, 1, 'the song begins with the logo');
  assert.equal(h.of('song-start')[0].fadeMs, 1400);
  const begin = h.of('loading-begin')[0];
  assert.deepEqual(
    { lightMs: begin.lightMs, spanMs: begin.spanMs },
    { lightMs: 300, spanMs: 3700 },
    'the light begins 0.3 s after the takeover, while the lettering fades in (SPEC 13.1 point 4); T = the rest of the 4 s minimum',
  );
  h.wait(299);
  assert.equal(h.state.phase, 'logo');
  h.wait(1);
  assert.equal(h.state.phase, 'loading');
  h.wait(620);
  h.send({ type: 'video-ended' });
  assert.equal(h.of('video-release').length, 1);
  // Fast app: settled 1.5 s after the takeover; the peak at the minimum.
  h.wait(580);
  h.send({ type: 'stage', stage: 'settled' });
  const final = h.of('progress-final')[0];
  assert.equal(final.ms, 4000 - (h.now - takeover.at));
  h.wait(final.ms);
  assert.equal(h.state.phase, 'finale');
  assert.equal(h.of('finale')[0].colour, 'white');
  // The song is not faded out: it plays on to its own end under the app.
  assert.equal(h.of('song-stop').length, 0);
  assert.equal(h.of('song-finish').length, 1);
  const finaleAt = h.of('finale')[0].at;
  h.wait(TIMES.veilDelayMs + TIMES.veilInMs);
  assert.deepEqual(h.of('covered')[0].tone, 'light');
  h.wait(TIMES.holdMs);
  assert.equal(h.of('finale-reveal')[0].at - finaleAt, 1020);
  h.wait(TIMES.veilOutMs);
  assert.equal(h.of('remove')[0].at - finaleAt, 2120, 'the root goes');
  assert.equal(h.state.phase, 'finale', 'the song still plays under the app');
  h.wait(60000);
  assert.equal(h.state.phase, 'finale', 'until its own end');
  assert.equal(h.of('song-release').length, 0);
  h.send({ type: 'song-ended' });
  assert.equal(h.state.phase, 'done');
  assert.equal(h.of('song-release')[0].at - finaleAt, 62120);
  assert.deepEqual(h.phases, [
    'off',
    'video',
    'logo',
    'loading',
    'finale',
    'done',
  ]);
});

test('the cross-fade is announced once; a jump in media time still ends in one takeover', () => {
  const h = harness({ kind: 'full', takeoverAt: 23.6 });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'video-time', t: 23.19 });
  assert.equal(h.of('crossfade').length, 0);
  h.send({ type: 'video-time', t: 23.2 });
  assert.equal(h.of('crossfade').length, 1);
  assert.equal(h.of('crossfade')[0].from, 23.35);
  h.send({ type: 'video-time', t: 24.5 });
  h.send({ type: 'video-time', t: 24.6 });
  assert.equal(h.of('crossfade').length, 1);
  assert.equal(h.of('takeover').length, 1);
  assert.equal(h.of('gate-open').length, 1);
});

test('Escape fades the video out in 250 ms, then the logo with a 2.5 s minimum; Escape on the loading page silences the song', () => {
  const h = harness({ kind: 'full', times: { expectMs: 100 } });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'playing' });
  playTo(h, 5);
  h.send({ type: 'skip' });
  assert.deepEqual(h.of('video-fade')[0].ms, 250);
  assert.equal(h.state.phase, 'video');
  h.send({ type: 'skip' });
  assert.equal(
    h.of('video-fade').length,
    1,
    'a second Escape at once changes nothing',
  );
  h.wait(250);
  assert.equal(h.state.phase, 'logo');
  assert.equal(h.of('takeover')[0].reason, 'skipped');
  assert.equal(h.of('video-release').length, 1);
  assert.equal(h.of('song-start').length, 1, 'the song begins at once');
  assert.equal(h.of('loading-begin')[0].spanMs, 2200, '2.5 s minimum');
  h.send({ type: 'skip' });
  assert.equal(
    h.of('song-stop').length,
    0,
    'an Escape while the lettering fades in is a late skip: nothing',
  );
  // A second after the takeover (SPEC 11.10 point 58: sooner it is the
  // same gesture as the skip).
  h.wait(1000);
  assert.equal(h.state.phase, 'loading');
  h.send({ type: 'skip' });
  assert.deepEqual(h.of('song-stop')[0], {
    type: 'song-stop',
    fadeMs: 300,
    curve: 'linear',
    at: h.now,
  });
  assert.equal(h.of('silence').length, 1);
  h.wait(300);
  assert.equal(h.of('song-release').length, 1, 'let go after its fade');
  h.send({ type: 'hidden' });
  h.send({ type: 'visible' });
  h.send({ type: 'sound-unlocked' });
  assert.equal(
    h.of('song-start').length + h.of('song-resume').length,
    1,
    'off for good',
  );
  h.send({ type: 'stage', stage: 'settled' });
  h.flush();
  assert.equal(h.state.phase, 'done');
  assert.equal(
    h.of('song-stop').length,
    1,
    'nothing more to fade at the finale',
  );
});

test('an Escape before the video started skips at once', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start' });
  h.send({ type: 'skip' });
  assert.equal(h.state.phase, 'logo');
  assert.equal(h.of('video-fade').length, 0);
  assert.equal(h.of('gate-open').length, 1);
  h.send({ type: 'first-frame' });
  assert.equal(h.of('video-play').length, 0);
});

test('a video that never shows a first frame goes straight to the logo (and counts as played)', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start' });
  h.wait(2499);
  assert.equal(h.state.phase, 'video');
  h.wait(1);
  assert.equal(h.state.phase, 'logo');
  assert.equal(h.of('takeover')[0].reason, 'stalled');
  assert.equal(h.of('video-play').length, 0);
  assert.equal(h.of('gate-open').length, 1);
  assert.equal(h.of('mark-played').length, 1, 'SPEC 11.4 point 28');
});

test('an error skips the video; a stall is 3 s without the time advancing while seen', () => {
  const error = harness({ kind: 'full' });
  error.send({ type: 'start' });
  error.send({ type: 'video-failed', reason: 'error' });
  assert.equal(error.of('takeover')[0].reason, 'error');
  assert.equal(error.of('mark-played').length, 1);
  const stall = harness({ kind: 'full' });
  stall.send({ type: 'start' });
  stall.send({ type: 'first-frame' });
  stall.send({ type: 'playing' });
  playTo(stall, 5);
  stall.send({ type: 'video-waiting' });
  stall.wait(2800);
  stall.send({ type: 'video-time', t: 5 });
  stall.wait(50);
  assert.equal(stall.state.phase, 'video', 'not yet 3 s');
  playTo(stall, 7, { from: 5.1 });
  assert.equal(stall.state.phase, 'video', 'advancing time keeps it going');
  stall.wait(2899);
  assert.equal(stall.state.phase, 'video');
  stall.wait(1);
  assert.equal(stall.of('takeover')[0].reason, 'stalled');
  const never = harness({ kind: 'full' });
  never.send({ type: 'start' });
  never.send({ type: 'first-frame' });
  never.wait(3000);
  assert.equal(
    never.of('takeover')[0]?.reason,
    'stalled',
    'play that never starts',
  );
});

test('a pause nobody asked for: one retry, then the video is skipped as stalled', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'playing' });
  playTo(h, 3);
  h.send({ type: 'video-paused' });
  assert.equal(h.of('video-resume').length, 1);
  assert.equal(h.state.phase, 'video');
  playTo(h, 5, { from: 3.1 });
  h.send({ type: 'video-paused' });
  assert.equal(h.state.phase, 'logo');
  assert.equal(h.of('takeover')[0].reason, 'stalled');
  const hidden = harness({ kind: 'full' });
  hidden.send({ type: 'start' });
  hidden.send({ type: 'first-frame' });
  hidden.send({ type: 'hidden' });
  hidden.send({ type: 'video-paused' });
  hidden.send({ type: 'video-paused' });
  assert.equal(hidden.of('video-resume').length, 0, 'not while unseen');
});

test('hidden pauses the video at once and skips it after 1.5 s unseen; the song plays only while seen', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'playing' });
  h.send({ type: 'hidden' });
  assert.equal(h.of('video-pause').length, 1);
  h.wait(1000);
  h.send({ type: 'visible' });
  assert.equal(h.of('video-resume').length, 1);
  playTo(h, 1);
  assert.equal(h.state.phase, 'video', 'seen again in time: it plays on');
  h.send({ type: 'hidden' });
  h.wait(1500);
  assert.equal(h.of('takeover')[0].reason, 'unseen');
  assert.equal(h.of('mark-played').length, 1);
  assert.equal(h.of('song-start').length, 0, 'no song while unseen');
  h.send({ type: 'visible' });
  assert.equal(h.of('song-start').length, 1, 'the song comes with the page');
  h.send({ type: 'hidden' });
  assert.deepEqual(h.of('song-pause')[0].fadeMs, 300);
  h.send({ type: 'visible' });
  assert.deepEqual(h.of('song-resume')[0].fadeMs, 300);
});

test('a page hidden from the start never plays the video', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start', visible: false });
  h.send({ type: 'first-frame' });
  assert.equal(h.of('video-play').length, 0);
  assert.equal(h.state.visible, false);
  h.wait(1500);
  assert.equal(h.of('takeover')[0].reason, 'unseen');
  const later = harness({ kind: 'full' });
  later.send({ type: 'start' });
  later.send({ type: 'hidden' });
  later.send({ type: 'first-frame' });
  later.wait(1500);
  assert.equal(later.of('takeover')[0].reason, 'unseen');
});

test('the short loading page: no video, no song, no minimum; the light spans the expected time; plain fade', () => {
  const h = harness({ kind: 'loading', times: { expectMs: 2000 } });
  h.send({ type: 'start' });
  assert.equal(h.state.phase, 'loading');
  assert.deepEqual(
    (({ lightMs, spanMs, rampMs }) => ({ lightMs, spanMs, rampMs }))(
      h.of('loading-begin')[0],
    ),
    { lightMs: 0, spanMs: 2000, rampMs: 300 },
  );
  h.wait(100);
  h.send({ type: 'stage', stage: 'boot' });
  h.wait(1900);
  h.send({ type: 'stage', stage: 'settled' });
  assert.equal(h.of('progress-final')[0].ms, TIMES.shortRampMs);
  h.flush();
  assert.equal(h.state.phase, 'done');
  assert.deepEqual(h.of('end')[0].kind, 'plain');
  assert.deepEqual(h.of('end')[0].ms, 500);
  for (const type of [
    'song-start',
    'video-play',
    'finale',
    'gate-open',
    'mark-played',
  ])
    assert.equal(h.of(type).length, type === 'gate-open' ? 1 : 0, type);
  const quick = harness({ kind: 'loading', times: { expectMs: 2000 } });
  quick.send({ type: 'start' });
  quick.wait(500);
  quick.send({ type: 'stage', stage: 'settled' });
  assert.equal(
    quick.of('progress-final')[0].ms,
    TIMES.shortRampMs,
    'no minimum time: it ends a short ramp after settled (SPEC 11.9 point 49)',
  );
});

test('SPEC 11.9 point 49: a long expected time never keeps a settled app waiting', () => {
  // The short page: expected 20 s, settled after 2 s: ends 0.3 s later.
  const short = harness({ kind: 'loading', times: { expectMs: 20000 } });
  short.send({ type: 'start' });
  const begin = short.of('loading-begin')[0];
  assert.deepEqual([begin.spanMs, begin.minSpanMs], [20000, 0]);
  short.wait(2000);
  short.send({ type: 'stage', stage: 'settled' });
  short.wait(300);
  assert.equal(short.state.phase, 'finale');
  assert.equal(short.of('end')[0].at, 2300);
  // The full sequence: expected 20 s, settled 2 s after the takeover: the
  // 4 s minimum.
  const full = harness({ kind: 'full', times: { expectMs: 20000 } });
  full.send({ type: 'start' });
  full.send({ type: 'first-frame' });
  full.send({ type: 'playing' });
  playTo(full, 24, { from: 23.5 });
  const takeoverAt = full.of('takeover')[0].at;
  const loading = full.of('loading-begin')[0];
  assert.deepEqual([loading.spanMs, loading.minSpanMs], [20000, 3700]);
  full.wait(2000);
  full.send({ type: 'stage', stage: 'settled' });
  full.wait(2000);
  assert.equal(full.state.phase, 'finale');
  assert.equal(full.of('finale')[0].at - takeoverAt, 4000);
});

test('reduced motion ends the full sequence with a plain fade', () => {
  const h = harness({ kind: 'full', reducedMotion: true });
  h.send({ type: 'start' });
  h.send({ type: 'skip' });
  h.send({ type: 'stage', stage: 'settled' });
  h.flush();
  assert.equal(h.of('finale').length, 0);
  assert.equal(h.of('end')[0].kind, 'plain');
  assert.equal(h.state.phase, 'done');
});

test('a failure ends at once with the 250 ms fade, in any phase', () => {
  for (const at of ['video', 'loading', 'finale']) {
    const h = harness({ kind: 'full' });
    h.send({ type: 'start' });
    if (at !== 'video') h.send({ type: 'skip' });
    if (at === 'finale') {
      h.send({ type: 'stage', stage: 'settled' });
      h.wait(3000);
      assert.equal(h.state.phase, 'finale');
    }
    h.send({ type: 'stage', stage: 'failed' });
    const end = h.of('end').at(-1);
    assert.deepEqual([end.kind, end.ms], ['fail', 250], at);
    h.flush();
    assert.equal(h.state.phase, 'done', at);
    assert.equal(h.of('remove').length, 1, at);
  }
});

test('the loading page ends 45 s after it began, whatever happens', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'start' });
  h.send({ type: 'skip' });
  const began = h.of('loading-begin')[0].at;
  h.wait(44999);
  assert.notEqual(h.state.phase, 'finale');
  h.wait(1);
  assert.equal(h.state.phase, 'finale');
  assert.equal(h.of('end')[0].kind, 'plain');
  assert.equal(h.of('end')[0].at - began, 45000);
});

test('after the reveal the song is not faded out: it plays on, and the end waits for its own end', () => {
  const finaleAfter = (audibleMs, extra) => {
    const h = harness({ kind: 'full', times: { expectMs: 100 } });
    h.send({ type: 'start' });
    h.send({ type: 'skip' });
    if (extra) extra(h);
    h.wait(audibleMs);
    h.send({ type: 'finale' });
    return h;
  };
  const h = finaleAfter(5000);
  assert.equal(h.of('song-stop').length, 0, 'no fade-out');
  assert.equal(h.of('song-finish').length, 1);
  h.wait(30000);
  assert.equal(h.of('remove').length, 1, 'the picture is gone');
  assert.equal(h.state.phase, 'finale', 'the song still plays');
  h.send({ type: 'song-ended' });
  assert.equal(h.state.phase, 'done');
  assert.equal(h.of('song-release').length, 1);
  // Should the host never say so, the song's length (and a little) ends it.
  const limit = finaleAfter(5000);
  limit.flush();
  assert.equal(limit.state.phase, 'done');
  // A song paused by a hidden page at the finale, or with the sound off,
  // is not sounding: it stops at once, as before.
  const hidden = finaleAfter(5000, (x) => x.send({ type: 'hidden' }));
  assert.equal(hidden.of('song-finish').length, 0);
  assert.equal(hidden.of('song-stop')[0].fadeMs, 0);
  const muted = finaleAfter(5000, (x) => x.send({ type: 'sound', on: false }));
  assert.equal(muted.of('song-finish').length, 0);
  assert.equal(muted.of('song-stop')[0].fadeMs, 0);
  // Opening Sound switched off in the tail: the song goes at once, then done.
  const off = finaleAfter(5000);
  off.wait(5000);
  off.send({ type: 'sound', on: false });
  assert.deepEqual(off.of('song-stop')[0].fadeMs, TIMES.songSilenceMs);
  off.wait(TIMES.songSilenceMs);
  assert.equal(off.state.phase, 'done');
  const silent = harness({ kind: 'full' });
  silent.send({ type: 'start' });
  silent.send({ type: 'silence' });
  silent.send({ type: 'skip' });
  assert.equal(
    silent.of('song-start').length,
    0,
    'a media key silenced it first',
  );
  assert.equal(silent.of('silence').length, 1);
});

test('the stand-by under the Mac overlay: logo only, fades by itself when the overlay is gone', () => {
  const gone = harness({ kind: 'standby' });
  gone.send({ type: 'start' });
  assert.equal(gone.state.phase, 'logo');
  gone.send({ type: 'shell-gone' });
  assert.equal(gone.state.phase, 'logo', 'waits for the app to settle');
  gone.send({ type: 'stage', stage: 'settled' });
  assert.equal(gone.of('end')[0].kind, 'plain');
  gone.flush();
  assert.equal(gone.state.phase, 'done');
  const quiet = harness({ kind: 'standby' });
  quiet.send({ type: 'start' });
  quiet.send({ type: 'stage', stage: 'settled' });
  quiet.wait(19999);
  assert.equal(quiet.state.phase, 'logo');
  quiet.wait(1);
  assert.equal(quiet.of('end')[0].kind, 'plain', 'no cover within 20 s');
  for (const type of ['song-start', 'progress-final', 'finale'])
    assert.equal(quiet.of(type).length, 0, type);
  const limit = harness({ kind: 'standby' });
  limit.send({ type: 'start' });
  limit.wait(45000);
  assert.equal(
    limit.of('end')[0]?.kind,
    'plain',
    'the 45 s limit counts here too',
  );
});

test('the overlay waits for play, reports to the shell, ends covered, released with its picture, then song-ended', () => {
  const h = harness({ kind: 'overlay', video: true, sound: true });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  assert.deepEqual(h.notes(), ['first-frame']);
  assert.equal(h.of('video-play').length, 0, 'not before the window shows');
  h.wait(5000);
  assert.equal(h.of('video-play').length, 0, 'the shell decides when');
  h.send({ type: 'play' });
  assert.equal(h.of('video-play').length, 1);
  h.send({ type: 'playing' });
  h.send({ type: 'playing' });
  playTo(h, 24);
  assert.deepEqual(h.notes(), ['first-frame', 'playing', 'video-done']);
  assert.deepEqual(h.of('notify').find((n) => n.name === 'video-done').detail, {
    reason: 'ended',
  });
  h.send({ type: 'video-ended' });
  for (const stage of ['server', 'page', 'boot', 'ready'])
    h.send({ type: 'stage', stage });
  h.wait(120000);
  assert.notEqual(h.state.phase, 'done', 'no time limit of its own');
  assert.equal(h.of('end').length + h.of('finale').length, 0);
  // The page decides the finale (settled, minimum time) or the shell does.
  h.send({ type: 'stage', stage: 'settled' });
  h.flush();
  assert.equal(h.state.phase, 'done');
  // SPEC 17.2 point 6: released with the picture (its song plays on), and
  // song-ended once that song is over (here: by its limit).
  assert.deepEqual(h.notes().slice(-2), ['released', 'song-ended']);
  assert.deepEqual(h.of('covered')[0].tone, 'light');
  assert.equal(h.of('remove').length, 0, 'the shell removes the overlay');
  const finaleAt = h.of('finale')[0].at;
  assert.equal(
    h.of('covered')[0].at - finaleAt,
    TIMES.veilDelayMs + TIMES.veilInMs,
  );
  const released = h.of('notify').find((n) => n.name === 'released');
  assert.equal(
    released.at - finaleAt,
    TIMES.veilDelayMs + TIMES.veilInMs + TIMES.coverShownMs,
    'released with the picture, not when the song is over',
  );
  assert.deepEqual(released.detail, { song: true });
  h.send({ type: 'hidden' });
});

test('the overlay: after covered the song fades out to its end even when the view is hidden', () => {
  const h = harness({ kind: 'overlay', video: false, sound: true });
  h.send({ type: 'start' });
  h.send({ type: 'play' });
  h.wait(3000);
  h.send({ type: 'finale' });
  h.wait(1100);
  assert.equal(h.of('covered').length, 1);
  h.send({ type: 'hidden' });
  assert.equal(h.of('song-pause').length, 0);
  h.flush();
  assert.deepEqual(h.notes().slice(-2), ['released', 'song-ended']);
});

test('the overlay in loading mode reports video-done right after play', () => {
  const h = harness({
    kind: 'overlay',
    video: false,
    sound: true,
    times: { expectMs: 100 },
  });
  h.send({ type: 'start' });
  assert.equal(h.state.phase, 'logo');
  h.send({ type: 'first-frame' });
  h.send({ type: 'play' });
  assert.deepEqual(h.notes(), ['first-frame', 'video-done']);
  assert.deepEqual(h.of('notify')[1].detail, { reason: 'skipped' });
  assert.equal(h.of('loading-begin')[0].spanMs, 2200, 'minimum 2.5 s');
  assert.equal(h.of('song-start').length, 1);
  h.wait(600);
  assert.equal(h.state.phase, 'loading');
});

test('the overlay: a video that fails before play reports video-done only after play', () => {
  const h = harness({ kind: 'overlay', video: true, sound: true });
  h.send({ type: 'start' });
  h.send({ type: 'video-failed', reason: 'error' });
  assert.equal(h.state.phase, 'logo');
  assert.deepEqual(h.notes(), []);
  h.send({ type: 'first-frame' });
  assert.deepEqual(
    h.notes(),
    ['first-frame'],
    'the plate is the first picture',
  );
  h.send({ type: 'play' });
  assert.deepEqual(h.notes(), ['first-frame', 'video-done']);
  assert.equal(h.of('notify')[1].detail.reason, 'error');
  assert.equal(h.of('loading-begin').length, 1);
});

test('the overlay: sound off keeps the song from starting; abort ends in 250 ms and releases', () => {
  const h = harness({ kind: 'overlay', video: false, sound: false });
  h.send({ type: 'start' });
  h.send({ type: 'play' });
  assert.equal(h.of('song-start').length, 0);
  h.send({ type: 'sound', on: true });
  assert.equal(h.of('song-start').length, 1);
  h.wait(1000);
  h.send({ type: 'abort' });
  assert.deepEqual(h.of('end')[0], {
    type: 'end',
    kind: 'abort',
    ms: 250,
    at: 1000,
  });
  h.wait(250);
  assert.equal(h.state.phase, 'done');
  assert.deepEqual(h.notes().slice(-1), ['released']);
});

test('the overlay: a failed page is the shell’s business', () => {
  const h = harness({ kind: 'overlay', video: false, sound: true });
  h.send({ type: 'start' });
  h.send({ type: 'play' });
  h.send({ type: 'stage', stage: 'failed' });
  assert.equal(h.of('end').length, 0);
  assert.ok(!h.notes().includes('error'));
  assert.equal(h.state.phase, 'logo');
});

test('the overlay: the shell may start the finale at any time; reduced motion or the dark tone covers with black', () => {
  for (const options of [{ reducedMotion: true }, { tone: 'dark' }]) {
    const h = harness({ kind: 'overlay', video: true, ...options });
    h.send({ type: 'start' });
    h.send({ type: 'finale' });
    assert.equal(h.of('finale')[0].colour, 'black');
    assert.equal(h.of('video-release').length, 1);
    h.wait(TIMES.veilInMs);
    assert.equal(h.of('covered')[0].tone, 'dark');
    h.flush();
    assert.equal(h.state.phase, 'done');
  }
});

test('the handoff ends the page sequence at once in every kind', () => {
  for (const kind of ['full', 'loading', 'standby']) {
    const h = harness({ kind });
    h.send({ type: 'start' });
    h.send({ type: 'handoff' });
    assert.equal(h.state.phase, 'done', kind);
    assert.equal(h.of('handoff').length, 1, kind);
    h.send({ type: 'stage', stage: 'settled' });
    assert.equal(h.effects.at(-1).type, 'handoff', 'done ignores events');
  }
});

test('events before start change nothing; unknown events and stages are ignored', () => {
  const h = harness({ kind: 'full' });
  h.send({ type: 'skip' });
  h.send({ type: 'abort' });
  h.send({ type: 'stage', stage: 'settled' });
  assert.equal(h.state.phase, 'off');
  assert.equal(h.effects.length, 0);
  h.send({ type: 'start' });
  h.send({ type: 'nonsense' });
  h.send({ type: 'stage', stage: 'Not A Stage!' });
  h.send({ type: 'stage', stage: { toString: () => 'x'.repeat(40) } });
  assert.equal(h.state.phase, 'video');
  assert.deepEqual(h.state.stages, []);
});

// Property test ---------------------------------------------------------------

/** A small seeded random generator (mulberry32). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STAGE_NAMES = [
  'server',
  'page',
  'boot',
  'scene',
  'viewer',
  'tiles',
  'systems',
  'controls',
  'data',
  'tools',
  'ready',
  'uncovered',
  'settled',
  'failed',
];
const TIMER_NAMES = [
  'first-frame',
  'video-max',
  'stall',
  'unseen',
  'skip-fade',
  'logo',
  'peak',
  'max',
  'cover-wait',
  'finale-covered',
  'finale-reveal',
  'finale-end',
  'song-out',
  'covered-shown',
  'end',
];

function randomEvent(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const kinds = [
    () => ({ type: 'start', visible: next() < 0.8 }),
    () => ({ type: 'first-frame' }),
    () => ({ type: 'play' }),
    () => ({ type: 'playing' }),
    () => ({ type: 'video-waiting' }),
    () => ({ type: 'video-time', t: next() * 26 }),
    () => ({ type: 'video-ended' }),
    () => ({ type: 'video-paused' }),
    () => ({ type: 'silence' }),
    () => ({ type: 'covered-shown' }),
    () => ({ type: 'video-failed', reason: pick(['error', 'stalled']) }),
    () => ({ type: 'skip' }),
    () => ({ type: 'hidden' }),
    () => ({ type: 'visible' }),
    () => ({ type: 'stage', stage: pick(STAGE_NAMES) }),
    () => ({ type: 'shell-gone' }),
    () => ({ type: 'finale' }),
    () => ({ type: 'sound', on: next() < 0.5 }),
    () => ({ type: 'sound-unlocked' }),
    () => ({ type: 'abort' }),
    () => ({ type: 'timer', name: pick(TIMER_NAMES) }),
    // The song after the picture (SPEC 17.2 points 6 to 10).
    () => ({ type: 'song-ended' }),
    () => ({ type: 'song-stop', fadeMs: pick([0, 250, 1000]) }),
    () => ({ type: 'song-pause', fadeMs: 300 }),
    () => ({ type: 'song-resume', fadeMs: 300 }),
    () => ({ type: 'own-sound' }),
  ];
  // Mostly real events; now and then a stray timer event out of turn.
  return pick(kinds)();
}

const OPTIONS = [
  { kind: 'full' },
  { kind: 'full', reducedMotion: true },
  { kind: 'full', video: false },
  { kind: 'loading' },
  { kind: 'loading', song: true },
  { kind: 'standby' },
  { kind: 'overlay', video: true, sound: true },
  { kind: 'overlay', video: false, sound: true },
  { kind: 'overlay', video: true, sound: false, reducedMotion: true },
  { kind: 'overlay', video: true, sound: true, tone: 'dark' },
];

test('property: any order of events followed by all time limits ends in done', () => {
  let runs = 0;
  for (const options of OPTIONS) {
    for (let seed = 1; seed <= 400; seed += 1) {
      const next = random(seed * 7919 + options.kind.length);
      const h = harness(options);
      h.send({ type: 'start' });
      const count = Math.floor(next() * 40);
      for (let i = 0; i < count; i += 1) {
        h.wait(Math.floor(next() * 3000));
        if (h.state.phase === 'done') break;
        h.send(randomEvent(next));
      }
      // The overlay never ends by itself: the shell's limits send finale.
      if (options.kind === 'overlay') h.send({ type: 'finale' });
      h.flush();
      const label = `${JSON.stringify(options)} seed ${seed}`;
      assert.equal(h.state.phase, 'done', label);
      // Phases only move forward.
      const order = h.phases.map((phase) => PHASES.indexOf(phase));
      for (let i = 1; i < order.length; i += 1)
        assert.ok(order[i] > order[i - 1], `${label}: ${h.phases}`);
      // Once only: the gate, the played mark, the song's start, the video's release.
      for (const type of [
        'gate-open',
        'mark-played',
        'song-start',
        'video-release',
      ])
        assert.ok(h.of(type).length <= 1, `${label}: ${type}`);
      // Nothing plays after the video was released.
      const released = h.of('video-release')[0];
      if (released) {
        const index = h.effects.indexOf(released);
        assert.ok(
          !h.effects
            .slice(index)
            .some((e) => e.type === 'video-play' || e.type === 'video-resume'),
          `${label}: play after release`,
        );
      }
      // Never video-done before play (SPEC 11.4 point 33).
      const done = h.effects.findIndex(
        (e) => e.type === 'notify' && e.name === 'video-done',
      );
      if (done >= 0)
        assert.ok(h.state.playAsked, `${label}: video-done without play`);
      // The song is let go only after its fade, and done comes after it.
      const songReleased = h.of('song-release').at(-1);
      if (h.of('song-stop').length)
        assert.ok(songReleased, `${label}: a stopped song is released`);
      // The song never starts after it was stopped, nor in the short kinds.
      const stopped = h.effects.findIndex((e) => e.type === 'song-stop');
      if (stopped >= 0)
        assert.ok(
          !h.effects.slice(stopped).some((e) => e.type === 'song-start'),
          `${label}: song after stop`,
        );
      if (['loading', 'standby'].includes(options.kind) && !options.song)
        assert.equal(h.of('song-start').length, 0, label);
      if (options.kind === 'overlay') {
        // released once; song-ended only after a released that said the
        // song plays on, and last (SPEC 17.2 point 6).
        const notes = h.notes();
        const at = notes.indexOf('released');
        assert.ok(at >= 0, `${label}: never released`);
        assert.equal(notes.lastIndexOf('released'), at, `${label}: twice`);
        const said = h.effects.filter(
          (e) => e.type === 'notify' && e.name === 'released',
        )[0].detail;
        if (notes.includes('song-ended')) {
          assert.deepEqual(said, { song: true }, label);
          assert.equal(notes.at(-1), 'song-ended', label);
        } else assert.equal(notes.at(-1), 'released', label);
        assert.equal(h.of('remove').length, 0, label);
      } else {
        assert.equal(
          h.of('remove').length + h.of('handoff').length,
          1,
          `${label}: ends once`,
        );
      }
      if (['loading', 'standby'].includes(options.kind))
        assert.equal(h.of('mark-played').length, 0, label);
      runs += 1;
    }
  }
  assert.equal(runs, OPTIONS.length * 400);
  assert.equal(OPTIONS.length, 10);
});

test("the song's tail can still be silenced: Escape or a media key, a hidden page, abort (SPEC 11.9 point 54)", () => {
  const toTail = (options = {}) => {
    const h = harness({ kind: 'full', times: { expectMs: 100 }, ...options });
    h.send({ type: 'start' });
    h.send({ type: 'skip' });
    h.wait(2000);
    h.send({ type: 'stage', stage: 'settled' });
    h.wait(600);
    assert.equal(h.state.phase, 'finale');
    assert.equal(h.of('song-finish').length, 1);
    return h;
  };
  // A media key's pause (or Escape) during the tail: cut over 0.3 s.
  const keyed = toTail();
  keyed.wait(3000);
  assert.equal(keyed.of('remove').length, 1, 'the picture is gone already');
  keyed.send({ type: 'silence' });
  const cut = keyed.of('song-stop')[0];
  assert.deepEqual([cut.fadeMs, cut.curve], [300, 'linear']);
  keyed.wait(300);
  assert.equal(keyed.state.phase, 'done');
  assert.equal(keyed.of('song-release').length, 1);
  // Hidden during the tail: the song pauses (0.3 s) and goes on when the
  // page is seen again; it is not cut (SPEC 17.2 point 10).
  const hidden = toTail();
  hidden.wait(3000);
  hidden.send({ type: 'hidden' });
  assert.equal(hidden.of('song-stop').length, 0);
  assert.deepEqual(
    hidden.of('song-pause').map((e) => e.fadeMs),
    [300],
  );
  hidden.wait(20000);
  assert.equal(hidden.state.phase, 'finale', 'paused, not over');
  hidden.send({ type: 'visible' });
  assert.deepEqual(
    hidden.of('song-resume').map((e) => e.fadeMs),
    [300],
  );
  hidden.send({ type: 'song-ended' });
  assert.equal(hidden.state.phase, 'done');
  // The overlay: released with its picture, saying that the song plays
  // on (SPEC 17.2 point 6); abort then cuts it in 0.25 s, and song-ended
  // says so.
  const overlay = harness({ kind: 'overlay', video: false, sound: true });
  overlay.send({ type: 'start' });
  overlay.send({ type: 'play' });
  overlay.wait(3000);
  overlay.send({ type: 'finale' });
  overlay.wait(TIMES.veilDelayMs + TIMES.veilInMs);
  overlay.send({ type: 'covered-shown' });
  assert.deepEqual(overlay.notes().slice(-1), ['released']);
  assert.deepEqual(overlay.of('notify').at(-1).detail, { song: true });
  assert.equal(overlay.state.phase, 'finale', 'the song still plays');
  overlay.wait(60000);
  assert.equal(overlay.state.phase, 'finale', 'until its own end');
  overlay.send({ type: 'abort' });
  assert.equal(overlay.of('song-stop').at(-1).fadeMs, 250);
  overlay.wait(250);
  assert.equal(overlay.state.phase, 'done');
  assert.deepEqual(overlay.notes().slice(-2), ['released', 'song-ended']);
  assert.deepEqual(overlay.of('notify').at(-1).detail, { reason: 'stopped' });
  // After covered the overlay's view is hidden: that does not cut the song.
  const removed = harness({ kind: 'overlay', video: false, sound: true });
  removed.send({ type: 'start' });
  removed.send({ type: 'play' });
  removed.wait(3000);
  removed.send({ type: 'finale' });
  removed.wait(TIMES.veilDelayMs + TIMES.veilInMs);
  removed.send({ type: 'covered-shown' });
  removed.send({ type: 'hidden' });
  assert.equal(removed.of('song-stop').length, 0);
  assert.equal(removed.of('song-pause').length, 0);
  // Released at once with the picture; song-ended when the song is over.
  assert.deepEqual(removed.notes().slice(-1), ['released']);
  removed.send({ type: 'song-ended' });
  assert.equal(removed.state.phase, 'done');
  assert.deepEqual(removed.notes().slice(-2), ['released', 'song-ended']);
  assert.deepEqual(removed.of('notify').at(-1).detail, { reason: 'ended' });
});

// SPEC 17.2 point 6: what the overlay says after its picture, and what the
// shell may still ask of a song that plays on.
test('the overlay after its picture: released with or without its song, then the shell holds and ends the song', () => {
  const toCovered = (options = {}) => {
    const h = harness({
      kind: 'overlay',
      video: false,
      sound: true,
      ...options,
    });
    h.send({ type: 'start' });
    h.send({ type: 'play' });
    h.wait(3000);
    h.send({ type: 'finale' });
    h.wait(TIMES.veilDelayMs + TIMES.veilInMs);
    h.send({ type: 'covered-shown' });
    return h;
  };
  const h = toCovered();
  assert.equal(h.of('song-finish').length, 1);
  assert.deepEqual(h.of('notify').at(-1), {
    type: 'notify',
    name: 'released',
    detail: { song: true },
    at: h.now,
  });
  // The window is minimised: the shell pauses the song; seen again, on.
  h.send({ type: 'song-pause', fadeMs: 300 });
  h.send({ type: 'song-pause', fadeMs: 300 });
  assert.deepEqual(
    h.of('song-pause').map((e) => e.fadeMs),
    [300],
  );
  h.send({ type: 'song-resume', fadeMs: 300 });
  assert.deepEqual(
    h.of('song-resume').map((e) => e.fadeMs),
    [300],
  );
  // Stop Music: over 0.25 s, then song-ended { reason: 'stopped' }.
  h.send({ type: 'song-stop', fadeMs: 250 });
  assert.deepEqual(
    h.of('song-stop').map((e) => [e.fadeMs, e.curve]),
    [[250, 'linear']],
  );
  h.wait(250);
  assert.equal(h.state.phase, 'done');
  assert.deepEqual(h.notes().slice(-2), ['released', 'song-ended']);
  assert.deepEqual(h.of('notify').at(-1).detail, { reason: 'stopped' });
  assert.equal(h.of('song-release').length, 1);
  // A song-stop of 0 ends it at once; a fade above 2 s is cut to 2 s.
  const now = toCovered();
  now.send({ type: 'song-stop', fadeMs: 0 });
  now.wait(0);
  assert.equal(now.state.phase, 'done');
  const long = toCovered();
  long.send({ type: 'song-stop', fadeMs: 99999 });
  assert.equal(long.of('song-stop')[0].fadeMs, 2000);
  // Without sound at the finale: released { song: false } once all is still.
  const silent = toCovered({ sound: false });
  assert.equal(silent.of('song-finish').length, 0);
  assert.deepEqual(silent.of('notify').at(-1).detail, { song: false });
  assert.equal(silent.state.phase, 'done');
  // Before the reveal the shell's song words do nothing.
  const early = harness({ kind: 'overlay', video: false, sound: true });
  early.send({ type: 'start' });
  early.send({ type: 'play' });
  early.wait(1000);
  for (const type of ['song-pause', 'song-resume', 'song-stop'])
    early.send({ type, fadeMs: 300 });
  assert.equal(early.of('song-pause').length, 0);
  assert.equal(early.of('song-stop').length, 0);
  // A page hidden in the finale before covered holds the song; at covered
  // the visibility rule ends and it goes on (the shell holds it now).
  const hiddenFinale = harness({ kind: 'overlay', video: false, sound: true });
  hiddenFinale.send({ type: 'start' });
  hiddenFinale.send({ type: 'play' });
  hiddenFinale.wait(3000);
  hiddenFinale.send({ type: 'finale' });
  hiddenFinale.send({ type: 'hidden' });
  assert.equal(hiddenFinale.of('song-pause').length, 1);
  hiddenFinale.wait(TIMES.veilDelayMs + TIMES.veilInMs);
  assert.equal(hiddenFinale.of('song-resume').length, 1);
});

test('another sound of the page: the song gives way over 1 s, for good (SPEC 17.2 point 9)', () => {
  // On the loading page.
  const h = harness({ kind: 'full', video: false, times: { expectMs: 100 } });
  h.send({ type: 'start' });
  h.wait(1000);
  assert.equal(h.of('song-start').length, 1);
  h.send({ type: 'own-sound' });
  assert.deepEqual(
    h.of('song-stop').map((e) => e.fadeMs),
    [1000],
  );
  h.send({ type: 'hidden' });
  h.send({ type: 'visible' });
  assert.equal(h.of('song-resume').length, 0, 'it does not come back');
  assert.equal(h.of('song-start').length, 1);
  // In the tail after the reveal.
  const tail = harness({
    kind: 'full',
    video: false,
    times: { expectMs: 100 },
  });
  tail.send({ type: 'start' });
  tail.wait(1000);
  tail.send({ type: 'stage', stage: 'settled' });
  tail.wait(4000);
  assert.equal(tail.of('song-finish').length, 1);
  tail.send({ type: 'own-sound' });
  assert.deepEqual(
    tail.of('song-stop').map((e) => e.fadeMs),
    [1000],
  );
  tail.wait(1000);
  assert.equal(tail.state.phase, 'done');
  // Kinds without a song do nothing.
  const quiet = harness({ kind: 'loading' });
  quiet.send({ type: 'start' });
  quiet.send({ type: 'own-sound' });
  assert.equal(quiet.of('song-stop').length, 0);
});

test('the splash without the film (SPEC 17.2 point 5): at the logo at once, the light, the song, at least 2.5 s', () => {
  const h = harness({ kind: 'full', video: false, times: { expectMs: 100 } });
  assert.equal(h.cfg.video, false);
  assert.equal(h.cfg.song, true);
  h.send({ type: 'start' });
  assert.equal(h.state.phase, 'logo');
  assert.deepEqual(
    h.of('takeover').map((e) => e.reason),
    ['skipped'],
  );
  assert.equal(h.of('mark-played').length, 1, 'once per tab, as the film');
  assert.equal(h.of('gate-open').length, 1);
  assert.equal(h.of('video-play').length, 0);
  assert.equal(h.of('song-start')[0].fadeMs, TIMES.songInMs);
  assert.equal(
    h.of('loading-begin')[0].minSpanMs,
    TIMES.minSkipMs - TIMES.lightMs,
  );
  h.send({ type: 'stage', stage: 'settled' });
  h.wait(TIMES.minSkipMs - 100);
  assert.equal(h.state.ending, null, 'not before 2.5 s');
  h.wait(2000);
  assert.equal(h.state.ending, 'finale');
  assert.equal(h.of('finale')[0].colour, 'white');
  // The film only when the host asks for it.
  assert.equal(sequenceConfig({ kind: 'full' }).video, true);
  assert.equal(sequenceConfig({ kind: 'full', video: true }).video, true);
});

test('the short loading page with the song (SPEC 17.2 point 7): at once, 0.6 s in, plays on after the page', () => {
  const h = harness({ kind: 'loading', song: true, times: { expectMs: 100 } });
  assert.equal(h.cfg.song, true);
  h.send({ type: 'start' });
  assert.deepEqual(
    h.of('song-start').map((e) => e.fadeMs),
    [TIMES.shortSongInMs],
  );
  assert.equal(TIMES.shortSongInMs, 600);
  h.send({ type: 'stage', stage: 'settled' });
  h.wait(1500);
  assert.equal(h.of('end')[0].kind, 'plain', 'its plain fade, no white');
  assert.equal(h.of('song-finish').length, 1, 'the song plays on');
  h.wait(TIMES.plainEndMs);
  assert.equal(h.of('remove').length, 1, 'the page is gone');
  assert.equal(h.state.phase, 'finale', 'the song still plays');
  h.send({ type: 'song-ended' });
  assert.equal(h.state.phase, 'done');
  // Refused by the browser and never let play: it stops with the page.
  const refused = harness({
    kind: 'loading',
    song: true,
    times: { expectMs: 100 },
  });
  refused.send({ type: 'start', songReports: true });
  refused.send({ type: 'stage', stage: 'settled' });
  refused.wait(1500);
  assert.equal(refused.of('song-finish').length, 0);
  assert.equal(refused.of('song-stop')[0].fadeMs, 0);
  refused.wait(TIMES.plainEndMs);
  assert.equal(refused.state.phase, 'done');
  // Without the word (the Mac app's windows) the short page has no song.
  const mac = harness({ kind: 'loading' });
  mac.send({ type: 'start' });
  assert.equal(mac.cfg.song, false);
  assert.equal(mac.of('song-start').length, 0);
});

test('a video that stalls or fails while it plays fades out (no hard cut); unseen and skipped do not', () => {
  for (const [reason, fadeMs] of [
    ['stalled', TIMES.failFadeMs],
    ['error', TIMES.failFadeMs],
  ]) {
    const h = harness({ kind: 'full' });
    h.send({ type: 'start' });
    h.send({ type: 'first-frame' });
    h.send({ type: 'playing' });
    playTo(h, 5);
    if (reason === 'stalled') h.wait(3000);
    else h.send({ type: 'video-failed', reason: 'error' });
    assert.equal(h.of('takeover')[0].reason, reason);
    assert.equal(h.of('video-release')[0].fadeMs, fadeMs, reason);
  }
  const early = harness({ kind: 'full' });
  early.send({ type: 'start' });
  early.send({ type: 'video-failed', reason: 'error' });
  assert.equal(
    early.of('video-release')[0].fadeMs,
    0,
    'nothing played yet: frame 0 gives way to the plate (the host fades the plate in)',
  );
  const unseen = harness({ kind: 'full' });
  unseen.send({ type: 'start' });
  unseen.send({ type: 'first-frame' });
  unseen.send({ type: 'playing' });
  unseen.send({ type: 'hidden' });
  unseen.wait(1500);
  assert.equal(unseen.of('video-release')[0].fadeMs, 0);
});

test('the overlay: a finale the shell forces during the video still reports video-done after play', () => {
  const h = harness({ kind: 'overlay', video: true, sound: true });
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'play' });
  h.send({ type: 'playing' });
  playTo(h, 3);
  h.send({ type: 'finale' });
  assert.deepEqual(h.notes(), ['first-frame', 'playing', 'video-done']);
  assert.equal(
    h.of('notify').find((n) => n.name === 'video-done').detail.reason,
    'skipped',
  );
  const before = harness({ kind: 'overlay', video: true, sound: true });
  before.send({ type: 'start' });
  before.send({ type: 'finale' });
  assert.ok(!before.notes().includes('video-done'), 'never before play');
});

test('the web video starts only when its download keeps ahead of it (no stutter on a slow line)', () => {
  const at = (mbit, ms, duration = 24.87) => {
    // 16.9 MB over 24.87 s: about 5.4 Mbit/s of media.
    const rate = mbit / 5.44;
    return playsThrough({
      buffered: Math.min(duration, (rate * ms) / 1000),
      elapsedMs: ms,
      duration,
    });
  };
  assert.ok(at(100, 150), 'a fast line starts at once');
  assert.ok(at(10, 400), 'twice the media rate: soon');
  assert.ok(!at(5, 2400), '5 Mbit/s: not within the first-frame limit');
  assert.ok(!at(3, 2500), '3 Mbit/s: never in time (the logo instead)');
  assert.ok(at(3, 40000), 'everything there plays');
  assert.ok(!at(100, 2), 'not before half a second is buffered');
  assert.ok(
    playsThrough({ buffered: 1, elapsedMs: 100, duration: NaN }),
    'unknown length: a lead',
  );
  assert.ok(!playsThrough({ buffered: 3, elapsedMs: 0, duration: 24 }));
});

test('SPEC 11.10 point 58: an Escape silences the song only from 1 s after the takeover or the skip', () => {
  // After the takeover (the lettering's fade is shorter than a second).
  const a = harness({
    kind: 'full',
    takeoverAt: 23.8,
    times: { letteringMs: 700 },
  });
  a.send({ type: 'start' });
  a.send({ type: 'first-frame' });
  playTo(a, 24);
  assert.equal(a.state.phase, 'logo');
  const takeoverAt = a.of('takeover')[0].at;
  a.wait(takeoverAt + 800 - a.now);
  assert.equal(a.state.phase, 'loading', 'the light began after 0.7 s');
  a.send({ type: 'skip' });
  assert.equal(a.of('silence').length, 0, '0.8 s after the takeover: not yet');
  a.wait(takeoverAt + 1050 - a.now);
  a.send({ type: 'skip' });
  assert.equal(a.of('silence').length, 1, '1.05 s after: silence');

  // A skip: the second press right after the first is one gesture.
  const b = harness({ kind: 'full', takeoverAt: 23.8 });
  b.send({ type: 'start' });
  b.send({ type: 'first-frame' });
  playTo(b, 5);
  b.send({ type: 'skip' });
  b.wait(TIMES.skipFadeMs + TIMES.letteringMs + 50);
  assert.equal(b.state.phase, 'loading');
  b.send({ type: 'skip' });
  assert.equal(b.of('silence').length, 0, 'within a second of the skip');
  b.wait(1000);
  b.send({ type: 'skip' });
  assert.equal(b.of('silence').length, 1);
});

// The white on the beat (SPEC 12.4, 12.9 point 1) -----------------------------
// The finale never waits: its first part, from its start to full white, is
// stretched or squeezed as a whole so that full white falls on the nearest
// beat.

const BEAT = Object.freeze({ bpm: 120, firstAt: 0.048 });
const LOOP = 81608;
// The look table's finale (its first part: veilDelayMs 600 + veilInMs 500).
const LOOK_TIMES = Object.freeze({
  veilDelayMs: 600,
  veilInMs: 500,
  holdMs: 150,
});
const LEAD = 1100;

/** Distance (ms) of a song time from the nearest point of a grid. */
function offGrid(ms, { bpm, firstAt }, split = 1, loop = LOOP) {
  const period = 60000 / bpm / split;
  const inLoop = loop === Infinity ? ms : ((ms % loop) + loop) % loop;
  const at = inLoop - firstAt * 1000;
  const x = at / period;
  // Before the first beat of a loop the grid of the loop before counts too.
  const near = Math.abs(x - Math.round(x)) * period;
  const fromEnd = Math.abs(
    at + loop - Math.floor((loop - firstAt * 1000) / period) * period,
  );
  return at < 0 ? Math.min(near, fromEnd) : near;
}

test('finaleStretch: 1,000 random phases at 120 BPM: full white within 10 ms of a beat, the factor inside 0.75 to 1.3, no change on average, never a wait', () => {
  const next = random(1880);
  let sum = 0;
  let widest = 0;
  for (let i = 0; i < 1000; i += 1) {
    const songMs = next() * LOOP;
    const result = finaleStretch({
      songMs,
      beat: BEAT,
      leadMs: LEAD,
      durationMs: LOOP,
    });
    assert.deepEqual(Object.keys(result).sort(), [
      'changeMs',
      'factor',
      'grid',
    ]);
    assert.ok(
      result.factor >= 0.75 && result.factor <= 1.3,
      `${songMs}: ${result.factor}`,
    );
    assert.equal(result.grid, 1, `${songMs}: on a beat, not a part of one`);
    const white = songMs + LEAD * result.factor;
    assert.ok(
      offGrid(white, BEAT) <= 10,
      `${songMs}: white ${offGrid(white, BEAT)} ms off`,
    );
    // At most half a beat either way, and the change is the factor's.
    assert.ok(
      Math.abs(result.changeMs) <= 250,
      `${songMs}: ${result.changeMs}`,
    );
    assert.ok(Math.abs(result.changeMs - LEAD * (result.factor - 1)) <= 0.5);
    sum += result.changeMs;
    widest = Math.max(widest, Math.abs(result.changeMs));
  }
  assert.ok(Math.abs(sum / 1000) <= 20, `mean change ${sum / 1000} ms`);
  assert.ok(widest > 240, 'the whole half beat is used');
});

test('finaleStretch: the nearest beat, earlier or later; the loop starts the beat again', () => {
  // Full white at 11.1 s of the song: the beats are at 11.048 and 11.548 s.
  const a = finaleStretch({ songMs: 10000, beat: BEAT, leadMs: LEAD });
  assert.equal(a.changeMs, -52);
  assert.ok(Math.abs(a.factor - 1048 / 1100) < 1e-9);
  // At 11.3 s the later beat is nearer (by 4 ms).
  const b = finaleStretch({ songMs: 10200, beat: BEAT, leadMs: LEAD });
  assert.equal(b.changeMs, 248);
  // Already on a beat: as the look table has it.
  const c = finaleStretch({ songMs: 10548 - LEAD, beat: BEAT, leadMs: LEAD });
  assert.equal(c.changeMs, 0);
  assert.equal(c.factor, 1);
  // The song loops at 81.608 s: 81 s + 1.1 s is 0.492 s into the next loop,
  // whose beats are at 0.048 and 0.548 s.
  assert.equal(
    finaleStretch({ songMs: 81000, beat: BEAT, leadMs: LEAD, durationMs: LOOP })
      .changeMs,
    56,
  );
  // Just before the loop's end the last beat (81.548 s) is nearer than the
  // next loop's first (0.048 s after the end).
  assert.equal(
    finaleStretch({
      songMs: 81600 - LEAD,
      beat: BEAT,
      leadMs: LEAD,
      durationMs: LOOP,
    }).changeMs,
    -52,
  );
  // Just past the end, the next loop's first beat is nearer.
  assert.equal(
    finaleStretch({
      songMs: 81630 - LEAD,
      beat: BEAT,
      leadMs: LEAD,
      durationMs: LOOP,
    }).changeMs,
    26,
  );
});

test('finaleStretch: a slow song aims at the nearest half beat, then the nearest quarter beat; when nothing fits it does not stretch', () => {
  const next = random(60);
  for (const [bpm, splits] of [
    [60, [1, 2]],
    [30, [1, 2, 4]],
  ]) {
    const beat = { bpm, firstAt: 0 };
    const seen = new Set();
    for (let i = 0; i < 400; i += 1) {
      const songMs = next() * 60000;
      const r = finaleStretch({ songMs, beat, leadMs: LEAD });
      seen.add(r.grid);
      assert.ok(r.factor >= 0.75 && r.factor <= 1.3, `${bpm}: ${r.factor}`);
      assert.ok(splits.includes(r.grid), `${bpm}: grid ${r.grid}`);
      const white = songMs + LEAD * r.factor;
      assert.ok(
        offGrid(white, beat, r.grid, Infinity) <= 10,
        `${bpm} ${songMs}`,
      );
      // A coarser grid whenever its nearest point fits.
      for (const coarser of splits.filter((s) => s < r.grid)) {
        const period = 60000 / bpm / coarser;
        const target = Math.round((songMs + LEAD) / period) * period;
        const f = (target - songMs) / LEAD;
        assert.ok(
          f < 0.75 || f > 1.3,
          `${bpm} ${songMs}: the ${coarser} grid fitted`,
        );
      }
    }
    assert.deepEqual([...seen].sort(), splits, `${bpm}: every grid in use`);
  }
  // 15 per minute: a quarter beat is a whole second, more than the limits
  // allow at some phases; there the finale keeps its own length.
  const slow = { bpm: 15, firstAt: 0 };
  let kept = 0;
  for (let songMs = 0; songMs < 4000; songMs += 10) {
    const r = finaleStretch({ songMs, beat: slow, leadMs: LEAD });
    if (r.grid === 0) {
      kept += 1;
      assert.deepEqual(r, { factor: 1, changeMs: 0, grid: 0 });
    }
  }
  assert.ok(kept > 0, 'somewhere nothing fits');
});

test('finaleStretch: as the look table has it without a heard song, without a beat or with limits that rule a change out', () => {
  const none = { factor: 1, changeMs: 0, grid: 0 };
  for (const songMs of [null, undefined, NaN, -5])
    assert.deepEqual(finaleStretch({ songMs, beat: BEAT, leadMs: LEAD }), none);
  assert.deepEqual(
    finaleStretch({ songMs: 10000, beat: null, leadMs: LEAD }),
    none,
  );
  assert.deepEqual(
    finaleStretch({
      songMs: 10000,
      beat: { bpm: 0, firstAt: 0 },
      leadMs: LEAD,
    }),
    none,
  );
  assert.deepEqual(
    finaleStretch({ songMs: 10000, beat: BEAT, leadMs: 0 }),
    none,
  );
  // Limits of exactly 1: never a change (the white then falls where it falls).
  assert.deepEqual(
    finaleStretch({
      songMs: 10000,
      beat: BEAT,
      leadMs: LEAD,
      minFactor: 1,
      maxFactor: 1,
    }),
    none,
  );
  // The black finale's first part is the veil-in alone (500 ms): half a
  // beat does not fit, so it aims at the nearest half beat where the beat
  // is too far.
  const next = random(500);
  for (let i = 0; i < 300; i += 1) {
    const songMs = next() * LOOP;
    const r = finaleStretch({
      songMs,
      beat: BEAT,
      leadMs: 500,
      durationMs: LOOP,
    });
    assert.ok(r.factor >= 0.75 && r.factor <= 1.3);
    assert.ok(r.grid === 1 || r.grid === 2);
    assert.ok(offGrid(songMs + 500 * r.factor, BEAT, r.grid) <= 10);
  }
});

/** A full run up to the peak with the song playing from the takeover. */
function toPeak(h, { soundOn = true } = {}) {
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'playing' });
  playTo(h, 23.9);
  h.send({ type: 'video-time', t: 23.95 });
  if (!soundOn) h.send({ type: 'sound', on: false });
  h.wait(1500);
  h.send({ type: 'stage', stage: 'settled' });
  return h.of('takeover')[0].at;
}

test('the finale never waits: it starts at the peak, and its first part is stretched so that full white falls on the nearest beat (SPEC 12.9 point 1)', () => {
  // The song's clock runs from the takeover (as if it started at 3.21 s there).
  let songStart = null;
  const h = harness(
    {
      kind: 'full',
      takeoverAt: 23.8,
      beat: BEAT,
      songMs: LOOP,
      times: LOOK_TIMES,
    },
    { songAt: (now) => (songStart === null ? null : now - songStart + 3210) },
  );
  h.send({ type: 'start' });
  h.send({ type: 'first-frame' });
  h.send({ type: 'playing' });
  playTo(h, 23.9);
  h.send({ type: 'video-time', t: 23.95 });
  songStart = h.now;
  h.wait(1500);
  h.send({ type: 'stage', stage: 'settled' });
  const peak = h.of('progress-final')[0];
  h.wait(peak.ms);
  const finale = h.of('finale')[0];
  assert.ok(finale, 'the finale began at the peak');
  assert.equal(finale.at, peak.at + peak.ms, 'no wait');
  assert.equal(h.state.phase, 'finale');
  assert.ok(!h.timers.has('beat'), 'no timer waits for the beat');
  const [beat] = h.of('beat');
  assert.equal(beat.at, finale.at, 'said at the same moment');
  assert.equal(finale.stretch, beat.factor);
  const lead = LEAD;
  assert.equal(beat.changeMs, Math.round(lead * (beat.factor - 1)));
  h.flush();
  const covered = h.of('covered')[0];
  assert.equal(covered.at - finale.at, Math.round(lead * beat.factor));
  const white = covered.at - songStart + 3210;
  assert.ok(offGrid(white, BEAT) <= 1, `white at ${white} ms of the song`);
  // The hold and the veil-out keep their own times.
  const reveal = h.of('finale-reveal')[0];
  assert.equal(reveal.at - covered.at, LOOK_TIMES.holdMs);
  assert.equal(h.state.phase, 'done');
});

test('1,000 finales the shell forces at random moments of the song: never a wait, full white within 10 ms of a beat, no change on average', () => {
  const next = random(912);
  let sum = 0;
  const lead = LEAD;
  for (let i = 0; i < 1000; i += 1) {
    const offset = next() * LOOP;
    const h = harness(
      {
        kind: 'overlay',
        video: false,
        beat: BEAT,
        songMs: LOOP,
        times: LOOK_TIMES,
      },
      { songAt: (now) => (now + offset) % LOOP },
    );
    h.send({ type: 'start' });
    h.send({ type: 'play' });
    h.wait(700 + Math.floor(next() * 500));
    const asked = h.now;
    h.send({ type: 'finale' });
    const finale = h.of('finale')[0];
    assert.ok(finale && finale.at === asked, `${i}: at once`);
    assert.ok(!h.timers.has('beat'));
    const { factor, changeMs } = h.of('beat')[0];
    assert.ok(factor >= 0.75 && factor <= 1.3, `${i}: ${factor}`);
    assert.equal(
      h.timers.get('finale-covered') - asked,
      Math.round(lead * factor),
    );
    const white = ((asked + offset) % LOOP) + lead * factor;
    assert.ok(offGrid(white, BEAT) <= 10, `${i}: ${offGrid(white, BEAT)}`);
    sum += changeMs;
    h.flush();
    assert.equal(h.state.phase, 'done');
  }
  assert.ok(Math.abs(sum / 1000) <= 20, `mean change ${sum / 1000}`);
});

test('as the look table has it without a heard song, under reduced motion, without a beat (songEffects off) or after Escape', () => {
  const cases = [
    { name: 'no clock', options: {}, songAt: () => null },
    { name: 'no beat', options: { beat: null }, songAt: () => 10000 },
    { name: 'sound off', options: {}, songAt: () => 10000, soundOn: false },
  ];
  const lead = LEAD;
  for (const { name, options, songAt, soundOn } of cases) {
    const h = harness(
      {
        kind: 'full',
        takeoverAt: 23.8,
        beat: BEAT,
        times: LOOK_TIMES,
        ...options,
      },
      { songAt },
    );
    toPeak(h, { soundOn });
    const peak = h.of('progress-final')[0];
    h.wait(peak.ms);
    assert.deepEqual(
      h.of('beat').map(({ factor, changeMs }) => ({ factor, changeMs })),
      [{ factor: 1, changeMs: 0 }],
      name,
    );
    assert.equal(h.of('finale')[0].stretch, 1, name);
    assert.equal(
      h.timers.get('finale-covered') - (peak.at + peak.ms),
      lead,
      name,
    );
  }
  // Reduced motion: the web page's plain end, nothing about the beat.
  const r = harness(
    {
      kind: 'full',
      takeoverAt: 23.8,
      beat: BEAT,
      reducedMotion: true,
      times: LOOK_TIMES,
    },
    { songAt: () => 10000 },
  );
  toPeak(r);
  r.wait(r.of('progress-final')[0].ms);
  assert.equal(r.of('beat').length, 0);
  assert.equal(r.of('end')[0].kind, 'plain');
  // The overlay under reduced motion: the black finale as the table has it.
  const o = harness(
    {
      kind: 'overlay',
      video: false,
      beat: BEAT,
      reducedMotion: true,
      times: LOOK_TIMES,
    },
    { songAt: (now) => now + 10200 },
  );
  o.send({ type: 'start' });
  o.send({ type: 'play' });
  o.wait(800);
  o.send({ type: 'finale' });
  assert.deepEqual(
    o.of('beat').map(({ factor }) => factor),
    [1],
  );
  assert.equal(o.timers.get('finale-covered') - o.now, LOOK_TIMES.veilInMs);
  // Silenced by Escape on the loading page: the song is off.
  const e = harness(
    { kind: 'full', takeoverAt: 23.8, beat: BEAT, times: LOOK_TIMES },
    { songAt: () => 10000 },
  );
  toPeak(e);
  e.send({ type: 'skip' });
  e.wait(e.of('progress-final')[0].ms);
  assert.equal(e.of('beat')[0].factor, 1);
});

test('the overlay: the dark tone aims its black (the veil-in alone) at the beat; a limit during the finale still ends it', () => {
  const h = harness(
    {
      kind: 'overlay',
      video: false,
      tone: 'dark',
      beat: BEAT,
      songMs: LOOP,
      times: LOOK_TIMES,
    },
    { songAt: (now) => now + 10000 },
  );
  h.send({ type: 'start' });
  h.send({ type: 'play' });
  h.wait(700);
  const asked = h.now;
  h.send({ type: 'finale' });
  const { factor } = h.of('beat')[0];
  const black = asked + 10000 + LOOK_TIMES.veilInMs * factor;
  assert.ok(offGrid(black, BEAT, 2) <= 10, `${black}`);
  assert.equal(
    h.timers.get('finale-covered') - asked,
    Math.round(LOOK_TIMES.veilInMs * factor),
  );
  // A second finale changes nothing.
  h.send({ type: 'finale' });
  assert.equal(h.of('finale').length, 1);
  assert.equal(h.of('beat').length, 1);
  h.flush();
  assert.equal(h.state.phase, 'done');
  // The web page's limits during the finale: a failure ends it at once.
  const w = harness(
    { kind: 'full', takeoverAt: 23.8, beat: BEAT, times: LOOK_TIMES },
    { songAt: () => 10001 },
  );
  toPeak(w);
  w.wait(w.of('progress-final')[0].ms);
  assert.equal(w.of('finale').length, 1);
  w.send({ type: 'failed' });
  w.flush();
  assert.equal(w.state.phase, 'done');
});

test('property: with a song clock, any order of events still ends in done', () => {
  for (const kind of ['full', 'overlay']) {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed * 104729 + kind.length);
      const h = harness(
        { kind, video: true, beat: BEAT, songMs: 81608 },
        { songAt: (now) => (next() < 0.2 ? null : now % 81608) },
      );
      h.send({ type: 'start' });
      const count = Math.floor(next() * 40);
      for (let i = 0; i < count; i += 1) {
        h.wait(Math.floor(next() * 3000));
        if (h.state.phase === 'done') break;
        h.send(randomEvent(next));
      }
      if (kind === 'overlay') h.send({ type: 'finale' });
      h.flush();
      assert.equal(h.state.phase, 'done', `${kind} seed ${seed}`);
      assert.ok(h.of('finale').length <= 1);
    }
  }
});

// SPEC 13.1 point 4: the light begins with the lettering's fade ----------------

test('SPEC 13.1 point 4: the light begins 0.3 s after the takeover or the skip, not after the lettering stands', () => {
  for (const [label, run] of [
    [
      'takeover',
      (h) => {
        h.send({ type: 'first-frame' });
        playTo(h, 24);
      },
    ],
    ['skip', (h) => h.send({ type: 'skip' })],
  ]) {
    const h = harness({ kind: 'full', takeoverAt: 23.8 });
    h.send({ type: 'start' });
    run(h);
    if (label === 'skip') h.wait(TIMES.skipFadeMs);
    const takeover = h.of('takeover')[0];
    assert.ok(takeover, label);
    assert.equal(h.of('loading-begin')[0].lightMs, 300, label);
    assert.ok(TIMES.lightMs < TIMES.letteringMs, 'inside the fade');
    h.wait(takeover.at + 299 - h.now);
    assert.equal(h.state.phase, 'logo', label);
    h.wait(1);
    assert.equal(h.state.phase, 'loading', label);
  }
  // The overlay's loading mode, and a lettering faster than 0.3 s.
  const o = harness({ kind: 'overlay', video: false, sound: true });
  o.send({ type: 'start' });
  o.send({ type: 'play' });
  assert.equal(o.of('loading-begin')[0].lightMs, 300);
  const quick = harness({ kind: 'full', times: { letteringMs: 200 } });
  quick.send({ type: 'start' });
  quick.send({ type: 'skip' });
  assert.equal(
    quick.of('loading-begin')[0].lightMs,
    200,
    'never after the lettering stands',
  );
});

// SPEC 13.1 point 11d: a song that was never heard ends with the picture -------

/** A full start that skips at once and reaches its finale. */
function toFinale({ heard = false, reports = true, options = {} } = {}) {
  const h = harness({ kind: 'full', times: { expectMs: 100 }, ...options });
  h.send({ type: 'start', ...(reports ? { songReports: true } : {}) });
  h.send({ type: 'skip' });
  h.wait(TIMES.skipFadeMs + 400);
  assert.equal(h.of('song-start').length, 1, 'the song was asked to play');
  if (heard) h.send({ type: 'song-heard' });
  h.wait(1000);
  h.send({ type: 'stage', stage: 'settled' });
  for (let i = 0; i < 100 && h.state.phase !== 'finale'; i += 1) h.wait(50);
  return h;
}

test('SPEC 13.1 point 11d: a song never heard (refused, missing) stops at once; done comes with the picture, not after a silent fade', () => {
  const h = toFinale({ heard: false });
  assert.equal(h.state.phase, 'finale');
  const stop = h.of('song-stop')[0];
  assert.equal(stop.fadeMs, 0, 'nothing to fade');
  h.flush();
  assert.equal(h.state.phase, 'done');
  const removed = h.of('remove')[0].at;
  assert.ok(
    h.of('song-release')[0].at <= removed,
    'the song is let go no later than the picture',
  );
  // done at the picture's end: the last phase change is the removal's.
  assert.equal(h.effects.at(-1).at, removed);
  assert.equal(h.timers.size, 0);
  // The short loading page (no song) and the overlay with sound off: as before.
  const plain = harness({ kind: 'loading', times: { expectMs: 100 } });
  plain.send({ type: 'start', songReports: true });
  plain.send({ type: 'stage', stage: 'settled' });
  plain.flush();
  assert.equal(plain.state.phase, 'done');
  assert.equal(plain.of('song-stop').length, 0);
});

test('SPEC 13.1 point 11d: a song that was heard keeps its fade under the app; a host that does not report it keeps the old rule', () => {
  const heard = toFinale({ heard: true });
  assert.equal(heard.of('song-finish').length, 1, 'plays on to its end');
  heard.wait(
    TIMES.veilDelayMs + TIMES.veilInMs + TIMES.holdMs + TIMES.veilOutMs,
  );
  assert.equal(heard.of('remove').length, 1);
  assert.equal(
    heard.state.phase,
    'finale',
    'the song still plays under the app',
  );
  heard.send({ type: 'song-ended' });
  assert.equal(heard.state.phase, 'done');
  // Heard once is heard: a later pause or hide does not make it unheard.
  const old = toFinale({ reports: false });
  assert.equal(old.of('song-finish').length, 1);
  // Unlocked late (a key during the loading page): heard from then on.
  const late = harness({ kind: 'full', times: { expectMs: 100 } });
  late.send({ type: 'start', songReports: true });
  late.send({ type: 'skip' });
  late.wait(2000);
  late.send({ type: 'song-heard' });
  late.send({ type: 'finale' });
  assert.equal(late.of('song-finish').length, 1);
  // The overlay: covered, then released at once when the song was not heard.
  const o = harness({ kind: 'overlay', video: false, sound: true });
  o.send({ type: 'start', songReports: true });
  o.send({ type: 'play' });
  o.wait(3000);
  o.send({ type: 'finale' });
  o.wait(TIMES.veilDelayMs + TIMES.veilInMs);
  o.send({ type: 'covered-shown' });
  assert.equal(o.state.phase, 'done', 'released at once: no silent tail');
  assert.equal(o.notes().at(-1), 'released');
});

test('SPEC 13.1 point 11d: with the song never heard, any order of events still ends in done, and the song is never left fading', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = random(seed * 104729);
    const h = harness({ kind: 'full', times: { expectMs: 300 } });
    h.send({ type: 'start', songReports: true });
    const count = Math.floor(next() * 30);
    for (let i = 0; i < count; i += 1) {
      h.wait(Math.floor(next() * 2000));
      const event = randomEvent(next);
      if (event.type !== 'start') h.send(event);
    }
    for (let i = 0; i < 200 && h.state.phase !== 'done'; i += 1) {
      h.flush();
      if (h.state.phase !== 'done') {
        h.send({ type: 'stage', stage: 'settled' });
        h.send({ type: 'finale' });
        h.wait(60000);
      }
    }
    assert.equal(h.state.phase, 'done', `seed ${seed}`);
    for (const stop of h.of('song-stop'))
      assert.equal(stop.fadeMs, 0, `seed ${seed}: an unheard song has no fade`);
  }
});
