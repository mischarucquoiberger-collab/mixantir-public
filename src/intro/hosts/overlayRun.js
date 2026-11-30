/**
 * The opening in the Mac app's overlay page (SPEC section 10). It talks only
 * to window.mxIntroHost (given by the overlay's preload):
 *   page -> shell: send('hello' | 'first-frame' | 'playing' | 'video-done'
 *                  { reason, dropped, total, waits, gap } | 'covered' { tone } |
 *                  'released' { song, at?, length? } | 'error' { message } |
 *                  'song-audio' { way, heardMs?, latencyMs?, why? } |
 *                  'song-start' { at, length } | 'song-ended' { reason })
 *   shell -> page: onCommand({ type: 'init', mode, sound, phase, finale,
 *                    songEffects, songContinues } |
 *                  { type: 'play' } | { type: 'skip' } |
 *                  { type: 'stage', stage } | { type: 'finale' } |
 *                  { type: 'sound', on } | { type: 'abort' } |
 *                  { type: 'song-stop', fadeMs } |
 *                  { type: 'song-pause', fadeMs } |
 *                  { type: 'song-resume', fadeMs })
 *
 * THE SONG AFTER THE PICTURE (SPEC 17.2 point 6). The same text stands at
 * the top of desktop/src/core/introMessages.js; both sides hold to it.
 *
 * The opening ends with its picture; the song is a thing of its own. A page
 * that plays only the song is this page loaded with `?only=song`: it makes
 * no picture and asks for nothing of the film (./songRun.js).
 *
 * Page -> shell:
 *   released { song, at?, length? }
 *       The picture is released: covered and taken away, or the end's own
 *       fade is over. `song` true: the song plays on in this page to its own
 *       end, from `at` seconds into the song, which is `length` seconds
 *       long; the page stays alive and says `song-ended` when it is over.
 *       `song` false (or no detail, as before): every sound of the page has
 *       stopped, and it may be closed.
 *   song-start { at, length }
 *       A song-only page: the song plays now, from `at` seconds. Once.
 *   song-ended { reason }
 *       The song is over and every sound of the page has stopped. `reason`:
 *       'ended' (its own end), 'stopped' (a song-stop, Opening Sound off, a
 *       media key), 'failed' (it could not play). Once; the shell closes the
 *       page then.
 *
 * Shell -> page, to a page that only plays the song (a song-only page, and
 * this page after `released { song: true }`):
 *   { type: 'init', mode: 'song', sound, songContinues, phase: 'wait' }
 *       A song-only page, in answer to its `hello`: play the song from the
 *       kept place by the continuing rule (SPEC 12.6, 12.10 point 1),
 *       unfiltered, fading in over 0.6 s, to its end, without looping.
 *   { type: 'song-stop', fadeMs }
 *       End the song: fade it out over `fadeMs` (0 to 2000; 0 at once), keep
 *       its place for the next start, then `song-ended { reason: 'stopped' }`.
 *       Stop Music 250, the app's own sound 1000, Opening Sound off 300, the
 *       window gone or the app quitting 0 (the page is closed right after).
 *   { type: 'song-pause', fadeMs } and { type: 'song-resume', fadeMs }
 *       The app's windows cannot be seen any more, or again (300).
 *   { type: 'sound', on }
 *       Opening Sound changed: off ends the song as a song-stop over 0.3 s.
 * Before `released` nothing of this is sent, and a page never hears it from
 * another window's load: the shell's song session (src/core/songSession.js)
 * decides when, and logs `song start way=opening|load at=<s>` and
 * `song end reason=ended|stopped|own-sound|closed|quit|limit|failed
 * ms=<played>` (`song not-started reason=<the same>` for a song-only page
 * that goes before its song began).
 *
 * It reads its folders from <html>: data-mx-assets (images), data-mx-media
 * (intro.mp4, loading.mp3), data-mx-brand (wordmark.svg; default: the
 * assets folder). The video starts loading at once, before `init`, over
 * frame 0 as a picture (poster.webp): `first-frame` is sent as soon as
 * either is on screen, and the picture goes once the video's own frame
 * is presented after play (SPEC 11.6 point 41). Loaded with `?mode=loading`
 * (the film is off, the default: SPEC 17.2 point 5) it makes neither.
 * The song plays through Web Audio as on the web page (its filter opens
 * with the light, its fades are on the audio clock). Measured in Electron
 * 45 with this page's settings, muted: an analyser on the file:// song hears
 * it 12 to 128 ms after it plays; in the built app the guard heard it at its
 * first look.
 * If the graph ever hears nothing of a playing song for 500 ms, a plain
 * element takes it on (sound.js); `song-audio` tells the shell which way
 * it went (through Web Audio with the output's latency the song's light is
 * shifted by: SPEC 12.9 point 2), and data-mx-song-audio and
 * data-mx-latency say it on <html>. init's songEffects
 * (the song's light, filter and beat) and songContinues (the song goes on
 * from start to start; its place in this page's localStorage) are on
 * unless they are false (SPEC 12.7).
 * It never ends by itself: only the finale (the page's own at settled and
 * the minimum time, or the shell's command) or abort end it. A failed
 * page is the shell's business (it sends abort).
 */
import { lookTimes, normalizeLook } from '../look.js';
import { sequenceConfig } from '../sequence.js';
import { normalizeSongData, songSetup } from '../songLook.js';
import {
  SONG_PLACE_KEY,
  normalizeSongOpens,
  songContinuing,
} from '../songSound.js';
import {
  TIMINGS_KEY,
  parseTimings,
  serializeTimings,
  stagePlan,
} from '../progress.js';
import { createDirector } from '../director.js';
import { runSong } from './songRun.js';

const PHASES = new Set(['wait', 'play', 'logo', 'finale']);
const COMMANDS = new Set([
  'init',
  'play',
  'skip',
  'stage',
  'finale',
  'sound',
  'abort',
  'song-stop',
  'song-pause',
  'song-resume',
]);
// The shell's words for a song that plays on (SPEC 17.2 point 6).
const SONG_COMMANDS = new Set(['song-stop', 'song-pause', 'song-resume']);

/** Whether this page was loaded to play only the song (`?only=song`). */
export function songOnlyAsked(window) {
  try {
    const Params = window.URLSearchParams ?? globalThis.URLSearchParams;
    return new Params(window.location.search).get('only') === 'song';
  } catch {
    return false;
  }
}

/**
 * Whether the shell loaded this page for the loading page without the film
 * (`?mode=loading`, as `init` will say): then nothing of the film is made
 * or read before `init` (SPEC 17.2 point 5).
 */
export function loadingAsked(window) {
  try {
    const Params = window.URLSearchParams ?? globalThis.URLSearchParams;
    return new Params(window.location.search).get('mode') === 'loading';
  } catch {
    return false;
  }
}

const folder = (value, fallback) => {
  const text = typeof value === 'string' && value ? value : fallback;
  return text.endsWith('/') ? text : `${text}/`;
};

function stored(window, key = TIMINGS_KEY) {
  try {
    return window.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** A host that answers by itself, for a page opened without the shell. */
function selfHost(window) {
  let listener = null;
  const later = (command) => window.setTimeout(() => listener?.(command), 0);
  return {
    send(name) {
      if (name === 'hello')
        later({
          type: 'init',
          mode: 'video',
          sound: false,
          phase: 'wait',
          finale: 'light',
        });
      if (name === 'first-frame') later({ type: 'play' });
    },
    onCommand(callback) {
      listener = callback;
    },
  };
}

/**
 * @param {Window} window
 * @param {{ look: object, envelope: object, song?: object, host?: object, fetchText?: Function|null }} options
 *   fetchText: how to read wordmark.svg (default: fetch on http pages; a
 *   file:// page cannot fetch, the lettering then comes as an image);
 *   song: the song's data (song.json), seen in the light (SPEC 12)
 */
export function runOverlay(
  window,
  { look: rawLook, envelope, song: rawSong = null, host, fetchText } = {},
) {
  const document = window.document;
  const html = document.documentElement;
  const shell = host ?? window.mxIntroHost ?? selfHost(window);
  const send = (name, detail) => {
    try {
      if (detail === undefined) shell.send(name);
      else shell.send(name, detail);
    } catch {
      // The shell went away; nothing to tell.
    }
  };
  const look = normalizeLook(rawLook);
  const intro = folder(html.getAttribute('data-mx-assets'), './');
  const assets = {
    intro,
    media: folder(html.getAttribute('data-mx-media'), `${intro}media/`),
    brand: folder(html.getAttribute('data-mx-brand'), intro),
  };
  const reduced =
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const http = /^https?:$/.test(window.location.protocol);
  // A page that plays only the song makes no picture and asks for nothing
  // of the film (SPEC 17.2 point 7).
  const songOnly = songOnlyAsked(window);
  const noFilm = songOnly || loadingAsked(window);

  // The root and, at once, frame 0 as a picture and the paused video over it.
  const root = document.createElement('div');
  root.id = 'mx-intro';
  root.className = 'mx-root';
  root.setAttribute('aria-hidden', 'true');
  root.style.cssText =
    'position:fixed;top:0;right:0;bottom:0;left:0;z-index:9000;margin:0;' +
    'background:#000;overflow:hidden;contain:strict;container-type:size;' +
    'isolation:isolate';
  const frame = document.createElement('div');
  frame.className = 'mx-frame';
  const poster = document.createElement('img');
  poster.className = 'mx-poster';
  poster.alt = '';
  poster.decoding = 'sync';
  poster.draggable = false;
  if (!noFilm) {
    poster.src =
      assets.intro + (look.video.poster.split('/').pop() || 'poster.webp');
    frame.appendChild(poster);
  }
  const video = document.createElement('video');
  video.className = 'mx-video';
  video.preload = 'auto';
  video.muted = false;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.disableRemotePlayback = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('disablepictureinpicture', '');
  video.setAttribute('disableremoteplayback', '');
  video.setAttribute(
    'controlslist',
    'nodownload nofullscreen noremoteplayback',
  );
  if (!noFilm) {
    video.setAttribute(
      'src',
      assets.media + (look.video.src.split('/').pop() || 'intro.mp4'),
    );
    frame.appendChild(video);
  }
  if (!songOnly) {
    root.appendChild(frame);
    (document.body || html).appendChild(root);
  }

  let director = null;
  // The song-only page's song (./songRun.js), once init says so.
  let songOnlyRun = null;
  const queued = [];
  const offs = [];

  function listen(target, name, handler, options) {
    target.addEventListener(name, handler, options);
    offs.push(() => target.removeEventListener(name, handler, options));
  }

  /** A page that only plays the song (init mode 'song', SPEC 17.2 point 7). */
  function initSong(command) {
    video.removeAttribute('src');
    try {
      video.load();
    } catch {
      // Never loaded.
    }
    root.remove();
    const continuing = songContinuing({
      data: normalizeSongData(rawSong),
      look: rawLook?.song,
      stored: stored(window, SONG_PLACE_KEY),
      continues: command.songContinues !== false,
    });
    html.setAttribute('data-mx-state', 'song');
    songOnlyRun = runSong({
      window,
      src: assets.media + (look.audio.src.split('/').pop() || 'loading.mp3'),
      gain: look.audio.gain,
      entry: continuing.entry,
      keepPlace: continuing.keepPlace,
      sound: command.sound !== false,
      send: (name, detail) => {
        if (name === 'song-ended') html.setAttribute('data-mx-state', 'done');
        send(name, detail);
      },
      keep: (text) => window.localStorage?.setItem(SONG_PLACE_KEY, text),
    });
  }

  function init(command) {
    if (command.mode === 'song' || songOnly) {
      initSong(command);
      return;
    }
    const phase = PHASES.has(command.phase) ? command.phase : 'wait';
    const withVideo = command.mode !== 'loading' && phase === 'wait';
    if (!withVideo) {
      video.removeAttribute('src');
      video.load();
      video.remove();
      poster.remove();
    }
    const timings = parseTimings(stored(window));
    const plan = stagePlan('overlay', timings);
    // The song seen in the light (SPEC 12), or null for the plain song;
    // the shell's switches (intro-settings.json) say what of it is on.
    const effects = command.songEffects !== false;
    const songSet = songSetup(rawSong, rawLook?.song, { effects });
    const filter = effects ? normalizeSongOpens(rawLook?.song?.opens) : null;
    const continuing = songContinuing({
      data: songSet?.data ?? normalizeSongData(rawSong),
      look: rawLook?.song,
      stored: stored(window, SONG_PLACE_KEY),
      continues: command.songContinues !== false,
    });
    const config = sequenceConfig({
      kind: 'overlay',
      video: withVideo,
      sound: command.sound !== false,
      tone: command.finale === 'dark' ? 'dark' : 'light',
      reducedMotion: reduced,
      // After a reload in the logo or the finale the shell has had it.
      announce: phase === 'wait' || phase === 'play',
      takeoverAt: look.takeoverAt,
      times: { ...lookTimes(look), expectMs: plan.total },
      beat: songSet?.data.beat
        ? { ...songSet.data.beat, ...songSet.look.beat }
        : null,
      songMs: songSet ? songSet.data.duration * 1000 : null,
    });
    director = createDirector({
      window,
      root,
      frame,
      video: withVideo ? video : null,
      poster: withVideo ? poster : null,
      plan,
      look,
      envelope,
      config,
      assets,
      soundMode: 'webaudio',
      lights: true,
      motion: !reduced,
      song: songSet,
      filter,
      entry: continuing.entry,
      keepPlace: continuing.keepPlace,
      storedTimings: timings,
      firstFrame: 'presented',
      fetchText:
        fetchText !== undefined
          ? fetchText
          : http
            ? (url) =>
                window.fetch(url).then((response) => {
                  if (!response.ok) throw new Error(String(response.status));
                  return response.text();
                })
            : null,
      onEffect(effect) {
        switch (effect.type) {
          case 'state':
            if (html.getAttribute('data-mx-state') !== effect.phase)
              html.setAttribute('data-mx-state', effect.phase);
            break;
          case 'progress':
            html.setAttribute('data-mx-progress', effect.target.toFixed(2));
            break;
          case 'beat':
            // How much the finale was stretched for the beat (for checks).
            html.setAttribute('data-mx-beat', String(effect.changeMs));
            break;
          case 'song-latency':
            // The output's latency the song's light goes by (for checks).
            html.setAttribute('data-mx-latency', String(effect.ms));
            break;
          case 'song-audio': {
            // Which way the song is heard: the shell writes it in its log.
            html.setAttribute('data-mx-song-audio', effect.way);
            const detail = { way: effect.way };
            if (Number.isFinite(effect.heardMs))
              detail.heardMs = effect.heardMs;
            if (Number.isFinite(effect.latencyMs))
              detail.latencyMs = effect.latencyMs;
            if (typeof effect.why === 'string') detail.why = effect.why;
            send('song-audio', detail);
            break;
          }
          case 'song-place':
            try {
              window.localStorage?.setItem(SONG_PLACE_KEY, effect.text);
            } catch {
              // Storage refused: the next start begins at the top.
            }
            break;
          case 'notify': {
            let detail = effect.detail;
            if (effect.name === 'released' && detail?.song === true) {
              // Where the song is and how long it is: the shell's song
              // session logs it and sets its limit (SPEC 17.2 point 6).
              const audio = director?.song?.audio;
              detail = { song: true };
              if (Number.isFinite(audio?.currentTime))
                detail.at = Math.max(0, audio.currentTime);
              if (Number.isFinite(audio?.duration) && audio.duration > 0)
                detail.length = audio.duration;
            }
            send(effect.name, detail);
            if (effect.name === 'released') {
              for (const off of offs.splice(0)) off();
            }
            break;
          }
          case 'covered':
            send('covered', {
              tone: effect.tone === 'dark' ? 'dark' : 'light',
            });
            break;
          case 'timings':
            try {
              window.localStorage?.setItem(
                TIMINGS_KEY,
                serializeTimings(stored(window), 'overlay', effect.timings),
              );
            } catch {
              // Storage refused.
            }
            break;
          default:
            break;
        }
      },
    });
    // Frame 0 directly under the video, above the plate the stage put there.
    if (withVideo && poster.isConnected) frame.insertBefore(poster, video);
    director.start();
    if (!withVideo) {
      // The first picture is the plate with the lettering: first-frame once
      // it is on the screen, never from a timer (a window that is not on
      // screen gets no frames; the shell's show limit then shows it and
      // says so: SPEC 11.8 point 48).
      director.stage.ready.then(() =>
        director.onScreen(() => director.dispatch({ type: 'first-frame' })),
      );
    }
    if (phase !== 'wait') director.dispatch({ type: 'play' });
    if (phase === 'finale') director.dispatch({ type: 'finale' });
    for (const queuedCommand of queued.splice(0)) handle(queuedCommand);
  }

  function handle(command) {
    if (!command || !COMMANDS.has(command.type)) return;
    if (command.type === 'init') {
      if (!director && !songOnlyRun) {
        try {
          init(command);
        } catch (error) {
          send('error', { message: String(error?.message || error) });
        }
      }
      return;
    }
    if (songOnlyRun) {
      songOnlyRun.command(command);
      return;
    }
    if (!director) {
      queued.push(command);
      return;
    }
    switch (command.type) {
      case 'stage':
        director.arrive(String(command.stage));
        director.dispatch({ type: 'stage', stage: command.stage });
        break;
      case 'sound':
        director.dispatch({ type: 'sound', on: command.on !== false });
        break;
      default:
        if (SONG_COMMANDS.has(command.type))
          director.dispatch({ type: command.type, fadeMs: command.fadeMs });
        else director.dispatch({ type: command.type });
    }
  }

  // (Visibility is the director's: it follows it for the whole run.)
  // The shell reads Escape itself and sends skip; a key that reaches the
  // page does the same (twice is the same as once). A held key repeats:
  // the repeats are not presses (SPEC 11.10 point 58, 13.1 point 11b), or
  // leaning on Escape to skip the film would silence the song.
  listen(
    window,
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !director) return;
      event.preventDefault();
      if (event.repeat) return;
      if (['video', 'logo', 'loading'].includes(director.state.phase))
        handle({ type: 'skip' });
    },
    true,
  );
  listen(root, 'contextmenu', (event) => event.preventDefault());

  try {
    shell.onCommand((command) => handle(command));
  } catch (error) {
    send('error', { message: String(error?.message || error) });
  }
  send('hello');
  return {
    root,
    get director() {
      return director;
    },
    /** The song-only page's song (./songRun.js), or null. */
    get songOnly() {
      return songOnlyRun;
    },
    command: handle,
  };
}
