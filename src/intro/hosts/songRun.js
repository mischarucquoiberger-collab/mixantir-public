/**
 * A page that only plays the song (SPEC 17.2 point 7): the Mac app's
 * overlay page loaded with `?only=song`, in a view that is never shown.
 * When the app's page loads again after the opening and no song plays, the
 * shell's song session starts the song here (the overlay's page may sound
 * without a gesture, the app's page may not). Nothing is drawn.
 *
 * The song: from the kept place by the continuing rule (SPEC 12.6, 12.10
 * point 1: `entry`), unfiltered, fading in over 0.6 s, to its own end
 * without looping. Its place is kept when it is stopped (where it will be
 * when the fade is over) and at its end (its end, so the next start enters
 * at the first strong entry point again), as the opening keeps it.
 *
 * What it says and is told is the contract at the top of ./overlayRun.js:
 *   page -> shell: song-start { at, length } once it sounds;
 *                  song-ended { reason: 'ended'|'stopped'|'failed' } once;
 *   shell -> page: song-stop { fadeMs }, song-pause { fadeMs },
 *                  song-resume { fadeMs }, sound { on } (off: a song-stop
 *                  over 0.3 s).
 * A media key's pause or stop ends it over 0.3 s, as during the opening.
 * A song that does not sound within START_LIMIT_MS failed.
 */
import { createSong } from '../sound.js';
import { serializeSongPlace, songPlaceAfter } from '../songSound.js';

/** The fade-in of a song started by a load (SPEC 17.2 point 7). */
export const SONG_IN_MS = 600;
/** Opening Sound off or a media key: the song ends over this. */
export const SONG_SILENCE_MS = 300;
/** A song that has not sounded by then could not play. */
export const START_LIMIT_MS = 4000;
const MAX_FADE_MS = 2000;
const MEDIA_ACTIONS = [
  'play',
  'pause',
  'stop',
  'seekto',
  'previoustrack',
  'nexttrack',
];

const fadeOf = (value, fallback) =>
  Number.isFinite(value)
    ? Math.min(MAX_FADE_MS, Math.max(0, Math.round(value)))
    : fallback;

/**
 * @param {object} options
 * @param {Window} options.window
 * @param {string} options.src the song's address
 * @param {number} options.gain the song's level at full fade
 * @param {{ at: number, duration: number }|null} options.entry where it
 *   begins (songContinuing), or null for the top
 * @param {number|null} options.keepPlace the length of the song the place
 *   is kept for, or null not to keep it
 * @param {boolean} options.sound Opening Sound
 * @param {(name: string, detail?: object) => void} options.send
 * @param {(text: string) => void} options.keep stores the kept place
 * @param {'webaudio'|'element'} [options.mode]
 * @param {Function} [options.createSongImpl] for tests
 * @returns {{ command: (command: object) => void, song: object, ended: () => boolean }}
 */
export function runSong({
  window,
  src,
  gain,
  entry = null,
  keepPlace = null,
  sound = true,
  send,
  keep,
  mode = 'webaudio',
  createSongImpl = createSong,
}) {
  let over = false;
  let started = false;
  let stopTimer = null;
  let limit = null;
  const tell = (name, detail) => {
    try {
      send(name, detail);
    } catch {
      // The shell went away.
    }
  };
  const store = (text) => {
    if (!text) return;
    try {
      keep(text);
    } catch {
      // Storage refused: the next start enters at the first strong point.
    }
  };

  function end(reason) {
    if (over) return;
    over = true;
    window.clearTimeout(limit);
    window.clearTimeout(stopTimer);
    releaseMediaKeys();
    try {
      song.release();
    } catch {
      // Gone already.
    }
    tell('song-ended', { reason });
  }

  const song = createSongImpl({
    window,
    src,
    gain,
    mode,
    filter: null,
    entry,
    onAudible: (audible) => {
      if (!audible || started || over) return;
      started = true;
      window.clearTimeout(limit);
      const length = song.audio.duration;
      const detail = { at: Math.max(0, song.audio.currentTime || 0) };
      if (Number.isFinite(length) && length > 0) detail.length = length;
      tell('song-start', detail);
      // No loop: it plays to its own end, then the place kept is its end.
      song.finish(() => {
        if (over) return;
        if (keepPlace > 0)
          store(serializeSongPlace(Math.max(0, keepPlace - 0.5), keepPlace));
        end('ended');
      });
    },
  });
  try {
    song.audio.loop = false;
  } catch {
    // An element that cannot say.
  }

  /** Fade out over `fadeMs`, keep the place, then say it is over. */
  function stop(fadeMs) {
    if (over || stopTimer !== null) return;
    if (started && keepPlace > 0) {
      const length = song.audio.duration;
      if (Number.isFinite(length) && Math.abs(length - keepPlace) <= 1)
        store(
          serializeSongPlace(
            songPlaceAfter({
              atS: song.audio.currentTime,
              fadeMs,
              duration: length,
            }),
            keepPlace,
          ),
        );
    }
    song.stop(fadeMs);
    stopTimer = window.setTimeout(() => end('stopped'), fadeMs);
  }

  // Media keys: the same as during the opening (silence).
  const session = window.navigator?.mediaSession ?? null;
  function claimMediaKeys() {
    if (!session) return;
    for (const action of MEDIA_ACTIONS) {
      try {
        session.setActionHandler(
          action,
          action === 'pause' || action === 'stop'
            ? () => stop(SONG_SILENCE_MS)
            : () => {},
        );
      } catch {
        // An action this browser does not know.
      }
    }
  }
  function releaseMediaKeys() {
    if (!session) return;
    for (const action of MEDIA_ACTIONS) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // An action this browser does not know.
      }
    }
  }

  if (!sound) {
    // Nothing to play with Opening Sound off: over at once.
    end('stopped');
  } else {
    claimMediaKeys();
    song.setMuted(false);
    song.start(SONG_IN_MS);
    limit = window.setTimeout(() => {
      if (!started) end('failed');
    }, START_LIMIT_MS);
    try {
      song.audio.addEventListener?.('error', () => {
        if (!started) end('failed');
      });
    } catch {
      // No element events.
    }
  }

  return {
    song,
    ended: () => over,
    command(command) {
      if (!command || over) return;
      switch (command.type) {
        case 'song-stop':
          stop(fadeOf(command.fadeMs, SONG_SILENCE_MS));
          break;
        case 'song-pause':
          song.pause(fadeOf(command.fadeMs, SONG_SILENCE_MS));
          break;
        case 'song-resume':
          song.resume(fadeOf(command.fadeMs, SONG_SILENCE_MS));
          break;
        case 'sound':
          if (command.on === false) stop(SONG_SILENCE_MS);
          break;
        default:
          break;
      }
    },
  };
}
