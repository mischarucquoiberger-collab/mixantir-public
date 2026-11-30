/**
 * Runs one start of the opening in a page: feeds the sequence its events
 * (video, timers, stages, the host's commands) and carries out the
 * effects it asks for with the stage, the song and the video. Shared by the
 * web host (hosts/pageRun.js) and the Mac overlay host (hosts/overlayRun.js);
 * what differs between them (the gate, storage, messages to the shell) goes
 * to `onEffect`.
 *
 * The sequence is driven by media time, events and timers, never by
 * animation frames alone (they stop while the page is hidden). Visibility
 * is read as state as well as from its event: before every event the
 * sequence is told if the page's visibility changed unnoticed.
 */
import { initialState, playsThrough, step } from './sequence.js';
import {
  arriveStage,
  measuredTimings,
  progressAt,
  progressSamples,
  stagePlan,
  startProgress,
} from './progress.js';
import { createStage } from './stage.js';
import { createSong, watchClock } from './sound.js';
import { serializeSongPlace, songPlaceAfter } from './songSound.js';

const UNMUTE_MS = 300;
// How often the web host looks at the download while frame 0 stands.
const READY_POLL_MS = 100;
// The cross-fade is re-timed when media time and the animation drift apart
// by more than this.
const CROSS_DRIFT_MS = 40;
// The plate comes in over frame 0 when the video ends before it played.
const PLATE_IN_MS = 400;
// After two drawn frames, how long the overlay waits for the report that
// its first picture is on the screen (it comes about 40 ms after them).
const PRESENT_GRACE_MS = 200;
// The video's black cut (media seconds), when the look table does not say:
// the song's light is made and drawn once there, unseen, before it is
// needed (SPEC 13.2 point 13; look.json song.warmAt).
const WARM_AT_S = 20.4;
// Without the film the song's light is made at the takeover, right before
// the song starts: it is made once the song is heard (or after this long,
// when it is not going to be), so that its making does not hold the song's
// start back (SPEC 17.2 point 12).
const WARM_WAIT_MS = 400;
const fileName = (path, fallback) =>
  String(path || '')
    .split('/')
    .pop() || fallback;
// The watch timer fires this much before a media time that matters; the
// cross-fade itself is timed from media time, so this only has to be early.
const WATCH_LEAD_MS = 60;
// The song's own last seconds fade out (equal power) while the app's music
// cross-fades in over them (SPEC 23.2, src/audio/ambience.js).
const SONG_TAIL_MS = 4000;
const MEDIA_ACTIONS = [
  'play',
  'pause',
  'stop',
  'seekbackward',
  'seekforward',
  'seekto',
  'previoustrack',
  'nexttrack',
  'skipad',
];

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {HTMLElement} options.root
 * @param {HTMLElement|null} options.frame
 * @param {HTMLVideoElement|null} options.video
 * @param {HTMLImageElement|null} [options.poster] frame 0 as a picture under the video (overlay)
 * @param {object} options.look normalized look table
 * @param {object|null} options.envelope
 * @param {object} options.config sequenceConfig(...)
 * @param {object} [options.plan] stagePlan(...) (default: from storedTimings)
 * @param {{ intro: string, brand: string, media: string }} options.assets
 * @param {'webaudio'|'element'} options.soundMode
 * @param {boolean} options.lights
 * @param {boolean} options.motion
 * @param {object} [options.storedTimings] parsed timings of earlier starts
 * @param {'presented'|'ready'} [options.firstFrame] how the first frame is known
 * @param {boolean} [options.mediaSession] own the media keys while it runs
 * @param {(effect: object, director: object) => void} options.onEffect
 * @param {(url: string) => Promise<string>} [options.fetchText]
 * @param {{ data: object, look: object }|null} [options.song] the song seen
 *   in the light (songLook.js songSetup); null for the plain song
 * @param {object|null} [options.filter] the filter that opens with the
 *   light (songSound.js normalizeSongOpens; SPEC 12.5), null for none
 * @param {{ at: number, duration: number }|null} [options.entry] where the
 *   song begins (seconds) and the length of the song it was found for
 *   (SPEC 12.6)
 * @param {number|null} [options.keepPlace] keep the song's place for the
 *   next start (the `song-place` effect): the length of the song the data
 *   was made for, or null not to keep it
 */
export function createDirector({
  window,
  root,
  frame,
  video,
  poster = null,
  look,
  envelope,
  config,
  plan: givenPlan = null,
  assets,
  soundMode,
  lights,
  motion,
  storedTimings = {},
  firstFrame = 'ready',
  mediaSession = true,
  onEffect,
  fetchText,
  song: songSet = null,
  filter = null,
  entry = null,
  keepPlace = null,
}) {
  const document = window.document;
  const now = () => window.performance.now();
  const timers = new Map();
  const listeners = [];
  let state = initialState(config);
  const planKind =
    config.kind === 'full' || config.kind === 'overlay'
      ? config.kind
      : 'loading';
  const plan = givenPlan ?? stagePlan(planKind, storedTimings);
  let progress = null;
  let song = null;
  let disposed = false;
  let waits = 0;
  let mutedFallback = false;
  let watch = null;
  let frameCallback = null;
  let expectPause = 0;
  let unmuteRamp = null;
  let longestGap = 0;
  let firstPresentedAt = null;
  let lastPresented = null;
  let crossAnimation = null;
  let readyPoll = null;
  // The video's own frames have been on screen (frame 0 as a picture is
  // not needed any more).
  let presented = false;
  let keepPoster = false;
  let songPrepared = false;
  let videoGone = false;
  // The song has been heard in this start (its place is worth keeping).
  let songHeard = false;
  // The light's progress from now on, for the filter: [{ atMs, p }].
  let songPlan = null;
  let songOpened = false;
  const early = [];
  const queue = [];
  // When the song's clock was read for the event being handled (page ms),
  // or null: the finale's picture is timed from that moment.
  let clockAt = null;
  let dispatching = false;
  // The song's light follows the clock only once it really moves after the
  // song began to be heard (SPEC 13.2 point 13a).
  let clockMoving = false;
  let clockWatch = null;
  // The song's light waits to be made until the song is heard (warmSoon).
  let warmTimer = null;
  const warmAt = Number.isFinite(songSet?.look?.warmAt)
    ? songSet.look.warmAt
    : WARM_AT_S;

  const stage = createStage({
    document,
    root,
    frame,
    video: config.video ? video : null,
    look,
    envelope,
    url: (name) => assets.intro + name,
    // The lettering's folder is the brand folder (the look table names the
    // file relative to the intro folder, as on the web).
    wordmarkUrl: assets.brand + fileName(look.wordmark.src, 'wordmark.svg'),
    lights,
    motion,
    fetchText,
    // The song seen in the light: only where the song plays.
    song: config.song ? songSet : null,
  });
  // The song's data must be the song's: a song of another length (its file
  // was changed without making the data again) plays plain.
  let songFits = Boolean(songSet);
  let songChecked = false;
  function checkSong() {
    if (songChecked || !song) return;
    const seconds = song.audio.duration;
    if (!Number.isFinite(seconds)) return;
    songChecked = true;
    if (songSet && Math.abs(seconds - songSet.data.duration) > 1) {
      songFits = false;
      stage.songOff();
    }
  }
  /**
   * What is heard of the song now (ms into it): its own clock less the
   * output's latency (SPEC 12.9 point 2; sound.js latencyMs, 0 for the plain
   * element). The letters' lights, the swell, the sparks, the breathing and
   * the beat of the finale all follow this clock.
   */
  const heardMs = (ms) => ms - (song?.latencyMs ?? 0);
  /** The heard clock (ms) while the song can be heard and its data fits; else null. */
  function songClock() {
    if (!song || !song.audible || !songFits) return null;
    const ms = heardMs(song.audio.currentTime * 1000);
    return Number.isFinite(ms) ? ms : null;
  }

  function listen(target, name, handler, options) {
    target.addEventListener(name, handler, options);
    listeners.push(() => target.removeEventListener(name, handler, options));
  }

  const hiddenNow = () => document.visibilityState === 'hidden';

  /** Events are handled one at a time, in order (effects may send more). */
  function dispatch(event) {
    if (disposed) return state;
    queue.push(event);
    if (dispatching) return state;
    dispatching = true;
    try {
      while (queue.length && !disposed) handle(queue.shift());
    } finally {
      dispatching = false;
    }
    return state;
  }

  function handle(event) {
    // Visibility as state: a change nobody reported comes first.
    if (
      state.phase !== 'off' &&
      event.type !== 'hidden' &&
      event.type !== 'visible' &&
      state.visible === hiddenNow()
    )
      handle({ type: hiddenNow() ? 'hidden' : 'visible' });
    // The events that start the finale carry the song's clock: its first
    // part is stretched so that full white falls on the beat (SPEC 12.9
    // point 1), counted from this moment.
    const at = now();
    const clock =
      event.type === 'finale' ||
      (event.type === 'timer' && event.name === 'peak')
        ? { songMs: songClock() }
        : null;
    const result = step(state, { ...event, ...clock, now: at });
    state = result.state;
    clockAt = clock ? at : null;
    onEffect({ type: 'state', phase: state.phase }, api);
    for (const effect of result.effects) {
      try {
        run(effect);
      } catch (error) {
        // An effect that cannot be carried out must not stop the sequence.
        onEffect({ type: 'effect-failed', effect, error }, api);
      }
    }
    // Without the film the song is due at the takeover: it is loaded and
    // placed at its entry as soon as the first picture is on the screen
    // (not before: the first picture must not wait for it), so that its
    // start waits for nothing; the Mac overlay's `play` comes some time
    // after its first picture (SPEC 17.2 point 12).
    if (event.type === 'first-frame' && config.song && !config.video)
      prepareSong();
    // The picture is over: nothing new is drawn (endPicture).
    if (state.visualDone) endPicture();
    if (state.phase === 'done') finished();
  }

  // Timers --------------------------------------------------------------------
  function setTimer(name, ms) {
    window.clearTimeout(timers.get(name));
    timers.set(
      name,
      window.setTimeout(() => {
        timers.delete(name);
        dispatch({ type: 'timer', name });
      }, ms),
    );
  }

  function clearTimer(name) {
    window.clearTimeout(timers.get(name));
    timers.delete(name);
  }

  // Progress ------------------------------------------------------------------
  function showProgress() {
    if (!progress || !lights) return;
    const from = Math.max(now(), progress.begin);
    const { samples, duration, target } = progressSamples(progress, from, 32);
    // The stretch the light really shows (a late light catches up from
    // nothing): the sound opens with it, at its own times (SPEC 12.5).
    const shown = stage.progress(samples, duration, from - now()) ?? {
      samples,
      duration,
    };
    songPlan = shown.samples.map(({ offset, p }) => ({
      atMs: from + offset * shown.duration,
      p,
    }));
    song?.follow(songPlan);
    onEffect({ type: 'progress', target }, api);
  }

  let placeKept = false;
  /** The song's place for the next start goes to the host (`song-place`). */
  function keepPlaceText(text) {
    placeKept = true;
    onEffect({ type: 'song-place', text }, api);
  }

  /**
   * The song fades out: the filter opens fully, and the place the song will
   * have reached when the fade is over is kept for the next start (SPEC
   * 12.6): only a song that was heard, and only the song the data was made
   * for.
   */
  function songOut(fadeMs) {
    songOpened = true;
    song?.open(filter?.openMs ?? 0);
    if (!song || !songHeard || !(keepPlace > 0)) return;
    const length = song.audio.duration;
    if (!Number.isFinite(length) || Math.abs(length - keepPlace) > 1) return;
    const place = songPlaceAfter({
      atS: song.audio.currentTime,
      fadeMs,
      duration: length,
    });
    const text = serializeSongPlace(place, keepPlace);
    if (text) keepPlaceText(text);
  }

  /**
   * After the reveal the song plays on to its own end (song-finish): the
   * filter opens fully, the song stops looping, and when it has ended the
   * place kept is its end, so the next start enters at song.json's
   * firstStart again (songEntry: a place near the end is not used).
   */
  function songFinish() {
    songOpened = true;
    if (!song) {
      dispatch({ type: 'song-ended' });
      return;
    }
    song.open(filter?.openMs ?? 0);
    song.finish(() => {
      if (songHeard && keepPlace > 0) {
        const text = serializeSongPlace(
          Math.max(0, keepPlace - 0.5),
          keepPlace,
        );
        if (text) keepPlaceText(text);
      }
      dispatch({ type: 'song-ended' });
    }, SONG_TAIL_MS);
  }

  /**
   * The picture is over (the root removed, or the overlay covered) while the
   * song may still play: nothing new is drawn any more. In the web page the
   * stage is taken down at once (the root is gone). In the overlay it is
   * kept as it is until the page itself is let go (dispose, or the shell
   * closing the page): the covered overlay stays on the screen until the
   * shell takes its view away, and taking the stage down cancels its
   * animations, so the light would show again over the cover, or the name
   * would vanish from the black. The page cannot tell when its view is
   * taken away: the shell switches its background throttling off, and such
   * a page says "visible" to the end (seen in the real app on 2026-11-29),
   * so nothing waits for that. A removed view draws nothing, so the kept
   * stage costs nothing while the song plays on.
   */
  let pictureGone = false;
  function endPicture() {
    if (pictureGone) return;
    pictureGone = true;
    window.clearTimeout(warmTimer);
    warmTimer = null;
    clockWatch?.stop();
    clockWatch = null;
    clockMoving = false;
    if (config.kind !== 'overlay') destroyStage();
  }

  let stageGone = false;
  function destroyStage() {
    if (stageGone) return;
    stageGone = true;
    stage.destroy();
  }

  // The real arrival times, for the timings stored for the next start:
  // measured from the real start of the light, not from when it was shown.
  const arrivals = {};
  let lightAt = null;

  function storeTimings() {
    if (lightAt === null || !Number.isFinite(arrivals.settled)) return;
    const timings = measuredTimings({ plan, begin: lightAt, arrivals });
    if (timings) onEffect({ type: 'timings', timings }, api);
  }

  function arrive(name) {
    if (!(name in arrivals)) arrivals[name] = now();
    if (!progress) {
      early.push([name, now()]);
      return;
    }
    const before = progress;
    progress = arriveStage(progress, name, Math.max(now(), progress.begin));
    if (name === 'settled') storeTimings();
    if (progress !== before && progress.segment !== before.segment) {
      showProgress();
      if (now() >= progress.begin) stage.glint(progressAt(progress, now()));
    }
  }

  // Video ---------------------------------------------------------------------
  /**
   * The video's counts for video-done (SPEC 10 and 11.8 point 47): frames
   * dropped and decoded, waits, and the longest wait between presented
   * frames in the first second of playback (whole ms). Read before the video
   * is released (a released element counts nothing), then kept.
   */
  let kept = null;
  function quality() {
    if (kept) return kept;
    const q = video?.getVideoPlaybackQuality?.();
    return {
      dropped: Math.max(0, Math.round(q?.droppedVideoFrames ?? 0)),
      total: Math.max(0, Math.round(q?.totalVideoFrames ?? 0)),
      waits,
      gap: Math.max(0, Math.round(longestGap)),
    };
  }

  function time(t) {
    if (!Number.isFinite(t)) return;
    if (t >= warmAt) warmSong();
    dispatch({ type: 'video-time', t });
  }

  /**
   * The song's light made and drawn once, unseen, before it is needed (SPEC
   * 13.2 point 13): at the video's black cut, or at the takeover when it
   * comes first (a skip, the loading page). At the song's time where it
   * will enter.
   */
  function warmSong() {
    window.clearTimeout(warmTimer);
    warmTimer = null;
    if (!config.song || !songSet || disposed || pictureGone) return;
    stage.warmSong(Math.max(0, (entry?.at ?? 0) * 1000));
  }

  /**
   * At the takeover (no film, a skip): the song's light is made once the
   * song is heard, in a task of its own after the song's start, or after
   * WARM_WAIT_MS when the song does not sound (SPEC 17.2 point 12). Its
   * making took the main thread for long enough to hold the song's first
   * sound back by about 0.6 s; the first picture is not touched by it.
   */
  function warmSoon() {
    if (!config.song || !songSet || disposed || warmTimer !== null) return;
    warmTimer = window.setTimeout(warmSong, WARM_WAIT_MS);
  }

  /**
   * The song began to be heard (again): its light follows once its clock
   * really moves, so it is in step from its first frame (SPEC 13.2 point
   * 13a; a resume reports 'playing' some time before the clock advances).
   */
  function followClock() {
    clockWatch?.stop();
    clockMoving = false;
    clockWatch = watchClock({
      window,
      read: () => song?.audio?.currentTime,
      onMoved: () => {
        clockWatch = null;
        if (disposed || pictureGone || !song?.audible) return;
        clockMoving = true;
        stage.breathe(heardMs(song.audio.currentTime * 1000), { force: true });
      },
    });
  }

  /** A timer aimed just before the next media time that matters. */
  function watchTimes() {
    window.clearTimeout(watch);
    if (!video || video.paused || state.phase !== 'video') return;
    const { t } = config;
    const marks = [
      config.takeoverAt - (t.crossLeadMs + t.crossPrepareMs) / 1000,
      config.takeoverAt + t.crossTailMs / 1000,
    ];
    const next = marks.find((mark) => mark > video.currentTime + 0.001);
    if (next === undefined) {
      time(video.currentTime);
      return;
    }
    const rate = video.playbackRate || 1;
    const left = ((next - video.currentTime) * 1000) / rate;
    watch = window.setTimeout(
      () => {
        time(video.currentTime);
        watchTimes();
      },
      Math.max(0, left - WATCH_LEAD_MS),
    );
  }

  function onFrame(at, metadata) {
    frameCallback = null;
    if (disposed || !video) return;
    // The first second's longest gap between presented frames (a start
    // hitch shows here; SPEC 11.1 point 13).
    // From the frames' presentation times, shared out over the frames
    // presented in between (a callback that came late missed frames that
    // were on screen all the same). The first interval starts when the video
    // began to play: frame 0 held after play is the start hitch.
    const shown = metadata?.presentationTime ?? at;
    const count = metadata?.presentedFrames ?? 0;
    if (lastPresented !== null && shown - firstPresentedAt <= 1000)
      longestGap = Math.max(
        longestGap,
        (shown - lastPresented[0]) / Math.max(1, count - lastPresented[1]),
      );
    lastPresented = [shown, count];
    if (!video.paused && !presented) {
      presented = true;
      dropPoster();
    }
    if (state.phase !== 'video') return;
    time(metadata?.mediaTime ?? video.currentTime);
    if (state.phase === 'video')
      frameCallback = video.requestVideoFrameCallback(onFrame);
  }

  function firstFrameNow() {
    if (!state.firstFrame) dispatch({ type: 'first-frame' });
  }

  function wireVideo() {
    if (!config.video || !video) return;
    if (firstFrame === 'presented') {
      // The overlay: the first picture is on screen, whatever comes first:
      // frame 0 as the poster picture, or the video's own frame 0
      // presented while paused (SPEC 11.6 point 41).
      // Only a presented frame counts, never a timer: a window that is not
      // on screen gets no frames from macOS (no display refresh) for about
      // a second, and a first-frame sent from a timer then showed a window
      // with nothing drawn in it (SPEC 11.8 point 48). The shell's show
      // limit covers a page that never paints. With paint timing, the
      // video's own frame callback does not count either: it comes when the
      // frame is handed to the compositor, about 40 ms before it is on the
      // screen (measured in the built app), and the shell makes the window
      // opaque at first-frame.
      if (video.requestVideoFrameCallback && !hasPaintTiming())
        video.requestVideoFrameCallback(() => firstFrameNow());
      onScreen(firstFrameNow);
    } else {
      // The web page: frame 0 stands as a picture; the video starts once
      // its download keeps ahead of playback to the end (a slow line would
      // make it stutter). If that does not come within the first-frame
      // limit, the sequence goes to the logo instead.
      const since = Number(video.getAttribute('data-mx-at'));
      const requested = Number.isFinite(since) && since >= 0 ? since : 0;
      const check = () => {
        if (disposed || state.firstFrame || state.phase !== 'video') {
          window.clearInterval(readyPoll);
          return;
        }
        if (video.readyState < 3) return;
        const duration = Number.isFinite(video.duration)
          ? video.duration
          : look.video.duration;
        if (
          playsThrough({
            buffered: bufferedFromStart(video),
            elapsedMs: now() - requested,
            duration,
          })
        ) {
          window.clearInterval(readyPoll);
          firstFrameNow();
        }
      };
      for (const name of [
        'loadeddata',
        'canplay',
        'canplaythrough',
        'progress',
      ])
        listen(video, name, check);
      readyPoll = window.setInterval(check, READY_POLL_MS);
      window.setTimeout(check, 0);
    }
    listen(video, 'playing', () => {
      if (firstPresentedAt === null) {
        firstPresentedAt = now();
        lastPresented = [firstPresentedAt, -1];
      }
      dispatch({ type: 'playing' });
      watchTimes();
      anchorCross();
      if (!frameCallback && video.requestVideoFrameCallback)
        frameCallback = video.requestVideoFrameCallback(onFrame);
      // Without frame callbacks: the video's own frame is up by now.
      if (!video.requestVideoFrameCallback)
        window.setTimeout(() => {
          if (!video.paused && !presented) {
            presented = true;
            dropPoster();
          }
        }, 200);
    });
    listen(video, 'ratechange', anchorCross);
    listen(video, 'waiting', () => {
      waits += 1;
      dispatch({ type: 'video-waiting' });
    });
    listen(video, 'timeupdate', () => {
      time(video.currentTime);
      watchTimes();
      anchorCross();
    });
    listen(video, 'seeked', () => {
      time(video.currentTime);
      watchTimes();
      anchorCross();
    });
    listen(video, 'pause', () => {
      // The cross-fade waits with the video (never after the takeover: a
      // cancelled animation that is paused comes back at its start).
      if (state.phase === 'video' && crossAnimation?.playState === 'running')
        crossAnimation.pause();
      if (expectPause > 0) {
        expectPause -= 1;
        return;
      }
      // At its end a video pauses by itself: that is `ended`, not a pause.
      if (video.ended || hiddenNow()) return;
      dispatch({ type: 'video-paused' });
    });
    listen(video, 'ended', () => dispatch({ type: 'video-ended' }));
    listen(video, 'error', () =>
      dispatch({ type: 'video-failed', reason: 'error' }),
    );
    // Read as state when adopting it: an error that came before.
    if (video.error)
      window.setTimeout(
        () => dispatch({ type: 'video-failed', reason: 'error' }),
        0,
      );
  }

  function pauseVideo() {
    if (!video || video.paused) return;
    expectPause += 1;
    video.pause();
  }

  function playVideo({ resume = false } = {}) {
    if (!video) return;
    if (!resume) video.muted = !state.soundOn || state.silenced;
    const failed = (error) => {
      if (disposed || state.phase !== 'video') return;
      if (error?.name === 'AbortError') return;
      if (error?.name === 'NotAllowedError' && !video.muted) {
        // No sound without a gesture: play muted, the sound comes on with
        // the first key or pointer press that counts as one.
        mutedFallback = true;
        video.muted = true;
        onEffect({ type: 'sound-refused' }, api);
        video
          .play()
          ?.catch?.(() => dispatch({ type: 'video-failed', reason: 'error' }));
        return;
      }
      dispatch({ type: 'video-failed', reason: 'error' });
    };
    try {
      video.play()?.catch?.(failed);
    } catch (error) {
      failed(error);
    }
  }

  /** The end of the buffered range that holds the current time (seconds). */
  function bufferedFromStart(element) {
    try {
      const ranges = element.buffered;
      const at = element.currentTime || 0;
      for (let i = 0; i < ranges.length; i += 1)
        if (ranges.start(i) <= at + 0.05 && ranges.end(i) > at)
          return ranges.end(i);
    } catch {
      // No ranges yet.
    }
    return 0;
  }

  /**
   * The cross-fade (SPEC 11.1 point 1): the plate comes in over the video
   * as one compositor animation, scheduled from media time as soon as the
   * video plays and re-timed when it pauses, seeks, resumes or drifts. So a
   * main thread that is busy near the takeover cannot make it late. Only
   * once the plate can be drawn; otherwise the video plays on to its own
   * fade.
   */
  const crossFrom = config.takeoverAt - config.t.crossLeadMs / 1000;
  const crossMs = config.t.crossLeadMs + config.t.crossTailMs;
  function dropCross() {
    if (crossAnimation && !stage.underShown) crossAnimation.cancel?.();
    crossAnimation = null;
  }
  function anchorCross() {
    if (
      disposed ||
      !video ||
      !config.video ||
      state.phase !== 'video' ||
      state.skipping
    )
      return;
    if (!stage.underDecoded()) {
      dropCross();
      return;
    }
    if (video.paused) {
      crossAnimation?.pause?.();
      return;
    }
    const rate = video.playbackRate || 1;
    // Until the fade begins (negative: inside it already).
    const delay = ((crossFrom - video.currentTime) * 1000) / rate;
    const lead = crossAnimation?.mxLead;
    if (crossAnimation && Number.isFinite(lead) && delay <= lead) {
      // Re-timed in place: where it should be in its own time.
      const want = lead - delay;
      const paused = crossAnimation.playState === 'paused';
      const current = crossAnimation.currentTime;
      if (
        paused ||
        current === null ||
        Math.abs(current - want) > CROSS_DRIFT_MS
      )
        crossAnimation.currentTime = want;
      if (paused) crossAnimation.play();
      return;
    }
    // Made (again) from now: earlier than its own lead allows (a seek back).
    crossAnimation = stage.crossUnder(Math.max(0, delay), crossMs / rate);
    if (crossAnimation && delay < 0) crossAnimation.currentTime = -delay;
  }

  /**
   * The video gives way over `ms` (Escape; a stall or failure while it was
   * seen): the plate comes in over it, or without a plate it fades to black.
   */
  function giveWay(ms) {
    if (!video) return;
    crossAnimation = null;
    if (stage.underDecoded()) {
      stage.showUnder(ms);
      return;
    }
    video
      .animate?.([{ opacity: getComputedOpacity(video) }, { opacity: 0 }], {
        duration: Math.max(1, ms),
        fill: 'forwards',
      })
      ?.finished?.catch?.(() => {});
  }

  function fadeVideo(ms) {
    if (!video) return;
    giveWay(ms);
    rampVolume(video, 0, ms);
  }

  /** Frame 0 as a picture goes (the frame's background, the overlay's img). */
  function dropPoster() {
    keepPoster = false;
    if (frame && frame.style.backgroundImage !== 'none')
      frame.style.backgroundImage = 'none';
    poster?.remove();
  }

  /**
   * After the takeover, what stands under the lettering is the plate on
   * black (SPEC 4, 7): never frame 0 (the star field would show through as
   * the plate dims). If the video never showed its own frames, frame 0 is
   * what the eye sees: the plate comes in over it, then it goes.
   */
  function settleUnder() {
    // Frame 0 stays only while it is what the eye sees.
    if (presented) dropPoster();
    else keepPoster = true;
    stage.underReady.then((ok) => {
      if (disposed) return;
      if (!ok) {
        dropPoster();
        return;
      }
      // Not yet in (it decoded late, or the video never played): it comes
      // in now, over frame 0 or black.
      if (!stage.underShown) stage.showUnder(PLATE_IN_MS);
      window.setTimeout(() => {
        if (!disposed) dropPoster();
      }, PLATE_IN_MS + 50);
    });
  }

  /** The song is loaded once, early enough to start the moment it is due. */
  function prepareSong() {
    if (songPrepared || !config.song) return;
    songPrepared = true;
    songOf()?.prepare();
  }

  function getComputedOpacity(element) {
    const value = Number(window.getComputedStyle(element).opacity);
    return Number.isFinite(value) ? value : 1;
  }

  /** The element's volume from where it is to `to` over `ms`, by elapsed time. */
  function rampVolume(element, to, ms) {
    window.clearInterval(unmuteRamp);
    const from = element.volume;
    const start = now();
    unmuteRamp = window.setInterval(() => {
      const u = Math.min(1, (now() - start) / Math.max(1, ms));
      try {
        element.volume = Math.max(0, Math.min(1, from + (to - from) * u));
      } catch {
        // A released element.
      }
      if (u >= 1) window.clearInterval(unmuteRamp);
    }, 16);
  }

  /**
   * Let go of the video: stopped, its data dropped, the element removed.
   * With `fadeMs` (a video that stalled or failed while it was seen) it
   * first fades out over the plate.
   */
  function releaseVideo(fadeMs = 0) {
    if (video && !kept) kept = quality();
    window.clearTimeout(watch);
    window.clearInterval(readyPoll);
    window.clearInterval(unmuteRamp);
    if (frameCallback !== null && video?.cancelVideoFrameCallback)
      video.cancelVideoFrameCallback(frameCallback);
    frameCallback = null;
    if (!keepPoster) poster?.remove();
    if (!video || videoGone) return;
    if (
      fadeMs > 0 &&
      !disposed &&
      video.isConnected &&
      video.style.visibility !== 'hidden'
    ) {
      try {
        if (!video.paused) expectPause += 1;
        video.pause();
      } catch {
        // Gone already.
      }
      giveWay(fadeMs);
      window.setTimeout(() => releaseVideo(0), fadeMs);
      return;
    }
    videoGone = true;
    try {
      if (!video.paused) expectPause += 1;
      video.pause();
      video.removeAttribute('src');
      for (const source of [...video.querySelectorAll('source')])
        source.remove();
      video.load();
    } catch {
      // Gone already.
    }
    video.remove();
  }

  /**
   * The first picture is on the screen: the page's first contentful paint
   * (the poster, the plate) has been presented. Chromium reports it only
   * once that frame was shown, so a window that gets no frames reports
   * nothing, and a frame that is drawn but not yet on the screen does not
   * count. Without paint timing (tests), two animation frames.
   */
  function hasPaintTiming() {
    const Observer = window.PerformanceObserver;
    return (
      typeof Observer === 'function' &&
      Observer.supportedEntryTypes?.includes?.('paint') === true
    );
  }

  function onScreen(callback) {
    const Observer = window.PerformanceObserver;
    if (!hasPaintTiming()) {
      paintedTwice(callback);
      return;
    }
    let done = false;
    let observer = null;
    let grace = null;
    const stop = () => {
      observer?.disconnect();
      window.clearTimeout(grace);
    };
    const fire = () => {
      if (done || disposed) return;
      done = true;
      stop();
      callback();
    };
    try {
      observer = new Observer((list) => {
        if (
          list
            .getEntries()
            .some((entry) => entry.name === 'first-contentful-paint')
        )
          fire();
      });
      observer.observe({ type: 'paint', buffered: true });
      listeners.push(stop);
    } catch {
      paintedTwice(callback);
      return;
    }
    // Frames are being drawn but no paint report came (one is due within
    // about 40 ms): after a short grace the picture counts as shown. Never
    // without frames: a window that gets none waits for the shell's limit.
    paintedTwice(() => {
      if (!done) grace = window.setTimeout(fire, PRESENT_GRACE_MS);
    });
  }

  /**
   * Two frames: the picture is painted. With `limitMs`, also the time limit
   * when frames do not come (never for `first-frame`, which must mean that
   * the picture is on the screen).
   */
  function paintedTwice(callback, limitMs = null) {
    let done = false;
    const once = () => {
      if (done || disposed) return;
      done = true;
      callback();
    };
    window.requestAnimationFrame?.(() => window.requestAnimationFrame?.(once));
    if (limitMs !== null) window.setTimeout(once, limitMs);
  }

  // Song ----------------------------------------------------------------------
  function songOf() {
    if (song || !config.song) return song;
    song = createSong({
      window,
      src: assets.media + fileName(look.audio.src, 'loading.mp3'),
      gain: look.audio.gain,
      mode: soundMode,
      filter,
      entry,
      onTime: (ms) => {
        checkSong();
        // Not yet moving: the time event is a moment to look.
        if (pictureGone) return;
        if (!clockMoving) {
          clockWatch?.look();
          return;
        }
        stage.breathe(heardMs(ms));
      },
      onAudible: (audible) => {
        if (audible) {
          // The sequence hears of it once: a song never heard ends at once
          // with the picture (SPEC 13.1 point 11d).
          if (!songHeard) dispatch({ type: 'song-heard' });
          songHeard = true;
          checkSong();
          // The song's light is made now that the song sounds, in a task of
          // its own (the song's fade is scheduled first).
          if (warmTimer !== null) {
            window.clearTimeout(warmTimer);
            warmTimer = window.setTimeout(warmSong, 0);
          }
          if (!pictureGone) followClock();
        } else {
          clockWatch?.stop();
          clockWatch = null;
          clockMoving = false;
          if (!pictureGone) stage.restBreath();
        }
        onEffect({ type: 'song-audible', audible }, api);
      },
      // The output's latency was read (the song's start, a resume, the
      // plain element): the light takes the new heard clock at once.
      onLatency: (ms) => {
        if (song?.audible && clockMoving)
          stage.breathe(heardMs(song.audio.currentTime * 1000), {
            force: true,
          });
        onEffect({ type: 'song-latency', ms }, api);
      },
      // Which way the song is heard (SPEC 12.5): the host tells the shell.
      onWay: (way, detail) =>
        onEffect({ type: 'song-audio', way, ...detail }, api),
    });
    song.setMuted(!state.soundOn);
    if (songPlan) song.follow(songPlan);
    if (songOpened) song.open(0);
    return song;
  }

  // Media keys and Now Playing (SPEC 11.1 point 6) ----------------------------
  const session = mediaSession ? window.navigator?.mediaSession : null;
  function claimMediaKeys() {
    if (!session) return;
    try {
      const Metadata = window.MediaMetadata;
      if (Metadata) session.metadata = new Metadata({ title: document.title });
      for (const action of MEDIA_ACTIONS) {
        try {
          session.setActionHandler(
            action,
            action === 'pause' || action === 'stop'
              ? () => dispatch({ type: 'silence' })
              : () => {},
          );
        } catch {
          // An action this browser does not know.
        }
      }
    } catch {
      // No media session here.
    }
  }
  function releaseMediaKeys() {
    if (!session) return;
    try {
      for (const action of MEDIA_ACTIONS) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // An action this browser does not know.
        }
      }
      session.metadata = null;
    } catch {
      // Nothing to clear.
    }
  }

  // Effects -------------------------------------------------------------------
  function run(effect) {
    switch (effect.type) {
      case 'timer':
        setTimer(effect.name, effect.ms);
        break;
      case 'clear-timer':
        clearTimer(effect.name);
        break;
      case 'video-play':
        playVideo();
        break;
      case 'video-pause':
        pauseVideo();
        break;
      case 'video-resume':
        playVideo({ resume: true });
        break;
      case 'crossfade':
        // Scheduled since the video began to play; this only makes sure.
        anchorCross();
        prepareSong();
        onEffect({ ...effect, scheduled: Boolean(crossAnimation) }, api);
        break;
      case 'video-fade':
        fadeVideo(effect.ms);
        break;
      case 'video-release':
        releaseVideo(effect.fadeMs);
        break;
      case 'takeover': {
        // The plate under the video takes its place: after the cross-fade,
        // or after a skip's fade. A video that stalled or failed fades out
        // on its release; without a plate it plays on to its own fade.
        const reason = effect.reason;
        if (video && config.video && stage.underDecoded()) {
          // After the cross-fade (or a jump past it), a skip's fade, or
          // unseen: the plate stands over the video, which then goes from
          // sight. A stall or failure brings the plate in on the release;
          // a skip before the video played lets it come in over frame 0
          // (settleUnder).
          if (reason === 'takeover' && crossAnimation) {
            stage.showUnder(0);
            video.style.visibility = 'hidden';
            crossAnimation = null;
          } else if (reason === 'skipped' || reason === 'unseen') {
            if (reason === 'unseen' && !stage.underShown) stage.showUnder(0);
            video.style.visibility = 'hidden';
          }
        }
        if (config.video) settleUnder();
        stage.showLogo(config.t.letteringMs);
        // The song first, its light after it (SPEC 17.2 point 12).
        warmSoon();
        prepareSong();
        // The overlay: the first picture may be this one (SPEC 11.4 point 33).
        if (config.kind === 'overlay' && !state.firstFrame)
          stage.ready.then(() => onScreen(firstFrameNow));
        onEffect(effect, api);
        break;
      }
      case 'loading-begin':
        lightAt = now() + effect.lightMs;
        progress = startProgress(plan, lightAt, {
          spanMs: effect.spanMs,
          rampMs: effect.rampMs,
        });
        // Stages that came before the light count as reached.
        for (const [name, at] of early.splice(0))
          progress = arriveStage(progress, name, Math.max(at, progress.begin));
        showProgress();
        storeTimings();
        onEffect(effect, api);
        break;
      case 'progress-final':
        showProgress();
        break;
      case 'song-start':
        songOf()?.start(effect.fadeMs);
        break;
      case 'song-pause':
        song?.pause(effect.fadeMs);
        break;
      case 'song-resume':
        song?.resume(effect.fadeMs);
        break;
      case 'song-stop':
        songOut(effect.fadeMs);
        song?.stop(effect.fadeMs, effect.curve);
        onEffect(effect, api);
        break;
      case 'song-finish':
        songFinish();
        break;
      case 'song-release':
        song?.release();
        break;
      case 'sound':
        if (video) video.muted = !effect.on;
        song?.setMuted(!effect.on);
        break;
      case 'silence':
        if (video) video.muted = true;
        mutedFallback = false;
        onEffect(effect, api);
        break;
      case 'sound-unlocked':
        if (video && mutedFallback && state.soundOn && !state.silenced) {
          // The sound comes in over 0.3 s.
          video.volume = 0;
          video.muted = false;
          rampVolume(video, 1, UNMUTE_MS);
          window.setTimeout(() => {
            if (video && !video.paused && !video.muted) mutedFallback = false;
          }, 0);
        }
        song?.unlock(UNMUTE_MS);
        break;
      case 'finale':
        stage.finale({
          colour: effect.colour,
          times: config.t,
          reduced: config.reducedMotion,
          p: progress ? progressAt(progress, now()) : 1,
          // Stretched for the beat from the moment the song's clock was
          // read, not from the next frame.
          at: clockAt,
          stretch: effect.stretch,
        });
        onEffect(effect, api);
        break;
      case 'finale-reveal':
        stage.reveal(config.t.veilOutMs);
        onEffect(effect, api);
        break;
      case 'covered':
        paintedTwice(() => {
          onEffect(effect, api);
          dispatch({ type: 'covered-shown' });
        }, 200);
        break;
      case 'end':
        if (config.kind === 'overlay') stage.retire(effect.ms);
        else stage.fadeOut(effect.ms);
        onEffect(effect, api);
        break;
      case 'notify':
        onEffect(
          effect.name === 'video-done'
            ? {
                ...effect,
                detail: {
                  ...effect.detail,
                  ...quality(),
                },
              }
            : effect,
          api,
        );
        break;
      default:
        onEffect(effect, api);
    }
  }

  /** Done: nothing waits any more (the limits of earlier phases included). */
  function finished() {
    for (const id of timers.values()) window.clearTimeout(id);
    timers.clear();
    window.clearTimeout(watch);
    window.clearInterval(readyPoll);
    releaseMediaKeys();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(warmTimer);
    clockWatch?.stop();
    finished();
    for (const off of listeners.splice(0)) off();
    if (config.video) releaseVideo();
    song?.release();
    destroyStage();
  }

  const api = {
    get state() {
      return state;
    },
    stage,
    plan,
    dispatch,
    arrive,
    quality,
    dispose,
    onScreen,
    get song() {
      return song;
    },
    get progress() {
      return progress;
    },
    /** Whether a key or pointer press that counts would let sound play. */
    get needsGesture() {
      return (
        (mutedFallback && state.phase === 'video') ||
        Boolean(song && song.locked && !state.silenced)
      );
    },
    get mutedFallback() {
      return mutedFallback;
    },
    start() {
      wireVideo();
      // The media keys only where a song can play (SPEC 13.1 point 11d):
      // not on the short loading page or in the stand-by.
      if (config.song) claimMediaKeys();
      // Visibility for the whole run, the song's tail included.
      listen(document, 'visibilitychange', () =>
        dispatch({ type: hiddenNow() ? 'hidden' : 'visible' }),
      );
      // Another media element of the page is heard (a video with sound, the
      // voice session's element): the song gives way (SPEC 17.2 point 9).
      // Media events do not bubble; a listener on the document in the
      // capture phase hears them all. The opening's own video is not another
      // sound, and the song's own element is not in the document. An element
      // that plays muted or at volume 0 (the camera and news videos) is not
      // heard until it is unmuted while it plays. The app's sounds that play
      // from outside the document (the radio's `new Audio()`, the voice
      // session) send the window event `gev:app-sound` instead
      // (src/layers/radio/playback.js, src/voice/session.js).
      if (config.song) {
        const heard = (event) => {
          const target = event.target;
          if (!target || target === video || root.contains?.(target)) return;
          if (target === song?.audio) return;
          if (target.muted || !(target.volume > 0)) return;
          if (event.type === 'volumechange' && target.paused) return;
          dispatch({ type: 'own-sound' });
        };
        listen(document, 'play', heard, true);
        listen(document, 'volumechange', heard, true);
        listen(window, 'gev:app-sound', () => dispatch({ type: 'own-sound' }));
        // A reload or a closed tab cuts the song: its place is kept as at a
        // stop, so the next load goes on from there (SPEC 12.6; the Mac app
        // keeps it at Stop Music and at quit). A place that a stop or the
        // song's own end kept already stays.
        listen(window, 'pagehide', () => {
          if (!placeKept) songOut(0);
        });
      }
      // The plate under the light: the cross-fade waits for it.
      stage.underReady.then(() => anchorCross());
      // (Without the film the song is loaded and placed at its entry once
      // the first picture is on the screen: see handle.)
      dispatch({ type: 'start', visible: !hiddenNow(), songReports: true });
      return api;
    },
  };
  return api;
}
