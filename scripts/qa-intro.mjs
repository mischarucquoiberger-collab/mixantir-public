#!/usr/bin/env node
/**
 * The opening (src/intro, docs/INTRO.md) in headless Chrome, checked
 * against SPEC sections 3, 8 and 11 of the Mixantir job. Every browser runs
 * with --mute-audio; sound that must be allowed gets
 * --autoplay-policy=no-user-gesture-required, and the checks of a refusal
 * keep the browser's default policy. Puppeteer sets navigator.webdriver,
 * so the opening is forced on with ?intro=1 / ?intro=film where it is wanted.
 * The film plays first only with ?intro=film (SPEC 17.2 point 5): the
 * checks written for the opening with the film ask for it by name; the
 * whole opening without it (the splash) is ?intro=full or a first load.
 * Checks (names for --only):
 *   first-frame   the first picture after navigation is frame 0 (compared
 *                 with public/intro/poster.webp) and how fast it comes
 *   playback      every frame presented (getVideoPlaybackQuality and the
 *                 frame callback's presentedFrames; 0 dropped of 746 is the
 *                 target, more than 2 fails); the longest gap between
 *                 presented frames in the first second (over 100 ms is a
 *                 finding)
 *   takeover      the lettering's brightness every 100 ms from 23.0 to
 *                 26.0 s of the sequence never dips; the picture just before
 *                 and after the cross-fade differs by no more than noise
 *   crossfade     the lettering's brightness never steps by more than noise
 *                 from 23.4 to 24.2 s (every frame)
 *   gate          no WebGL context and no request of the engine's start
 *                 (its workers, assets and third-party files) before the
 *                 takeover; both right after it (its code may load
 *                 earlier: reported)
 *   progress      data-mx-progress never goes down, changes with the stages,
 *                 reaches 1 only when the app has settled; the light around
 *                 the lettering grows from stage to stage; its peak lies
 *                 between progress 0.9 and 1
 *   evenness      a real start under the 4 s minimum: the shown progress
 *                 against time (a table) stays under the even ceiling
 *   reveal        white covers the whole window, then the app is visible
 *                 and usable: the root is gone, #loading-screen is hidden,
 *                 the search shortcut reaches the app, no intro element;
 *                 nothing sounds but the song, which plays on (SPEC 17.1
 *                 point 3), and after Escape no playing media element and
 *                 no running AudioContext; console clean
 *   skip          Escape during the video skips (logo within 0.4 s); other
 *                 keys and clicks do nothing; the light begins 0.3 s after
 *                 the takeover (with the lettering's fade); Escape on the
 *                 loading page silences the song for good
 *   early-escape  Escape 300 ms after navigation in full mode still loads
 *                 the app
 *   reload        a reload shows the short loading page (no video, no
 *                 audio, no white frame, no minimum time, keys pressed while
 *                 its root is shown held back from the app); the short
 *                 page's own song (SPEC 17.2 point 7: asked for, plays on
 *                 after the page has gone); ?intro=loading, ?intro=full (the
 *                 splash: no video, nothing of the film asked for) and
 *                 ?intro=film
 *   off           plain automation, ?intro=0 and ?embed=1: no root, the DOM
 *                 is today's, no media request, play() never called,
 *                 console clean, only the intro's three static files
 *   missing-media the video answers 404, then the song answers 404: the app
 *                 is reached (the logo phase read from the page's own record
 *                 of its states) and the console has nothing but those 404s
 *   sound-refused the browser's default autoplay policy: the video plays
 *                 muted and a key press turns its sound on; Escape then a
 *                 click lets the refused song play; a song never let play
 *                 ends with the picture (no silent fade, media keys let go)
 *   hidden        visibility emulated as hidden during the video: it pauses
 *                 at once and is skipped after 1.5 s; a page hidden from the
 *                 start never plays it; the app loads
 *   failure       the app's start fails (one request blocked): the opening
 *                 ends at once and the error text is visible
 *   reduced-motion  no drift, no breathing, no white; the light still
 *                 follows progress; a plain fade
 *   shapes        1440x900 at device pixel ratio 1 and 2, 1024x640,
 *                 2560x1600, 480x870, 390x844: the frame's box, and each
 *                 letter of the vector lettering on the video's letter
 *                 (centre within 0.5 frame pixel, width within 1)
 *   media-session  media keys: pause silences the opening, the title is
 *                 the page's, everything is cleared at the end; the short
 *                 loading page's own song holds them too (SPEC 17.2 point
 *                 7), and silenced they are cleared at the end
 *   narrow-settle  390x844 and 1440x900: the app settles within 2.5 s of
 *                 uncovering and the globe rests afterwards
 *   unrequested-pause  a pause nobody asked for: one retry, then skipped
 *   signal        AnalyserNodes on the media elements (they work although
 *                 the run is muted): the video's sound, the song reaching its
 *                 level after its fade-in, never both at full level, silence
 *                 at the end; the light breathes only while the song is heard
 *   breathing     no breathing animation while no song can be heard
 *   standby       the page under the Mac app's launch overlay
 *                 (data-mx-shell="overlay", set before any page script):
 *                 a quiet stand-by (plate and lettering, no light, no media);
 *                 data-mx-handoff cover gives pure white and data-mx-veil
 *                 "up", cover-dark black with only the lettering on it, go
 *                 fades it away; "gone"
 *                 ends it with a plain fade once the app has settled; a
 *                 reload of that window gives the short loading page and
 *                 still hands over; under the cover no key reaches the app
 *                 until "go" (also after the page's own ending)
 *   overlay       dev/intro-shell with the stand-in shell: hello to
 *                 released (with the picture, saying that the song plays
 *                 on: SPEC 17.2 point 6), skip, abort, finale by command, sound off,
 *                 loading mode, a reload that gets init with phase logo, the
 *                 dark tone; the first picture is frame 0
 *   look          the loading page at progress 0, 0.2, 0.4, 0.6, 0.8, 0.9
 *                 and 1.0, and the finale (the real stage.js) at five
 *                 moments, against the artwork lane's reference compositor
 *                 (--reference) and its saved renders, with the drift at
 *                 t = 20 s and the breathing at 0.7 as in those renders; the
 *                 veil-in drawn as the table's gradient (lens 0) too; the
 *                 red side lights (look.json sides) in both, the reference
 *                 drawing them with look.js's own functions (checked)
 *   sides         the side lights (SPEC 17.1 point 2, 17.3 point 15) at
 *                 1920x1080, 1440x900, 1111x777, 2560x1080 and 390x844: at
 *                 progress 1 on the web page each side's brightest red
 *                 column within 2 px of the window's own edge, its light
 *                 reaching inwards by sides.width of the window (within a
 *                 tenth); at progress 0 (the real stage's own progress)
 *                 nothing of them drawn; stepped by 0.05 their strength
 *                 never falls, no step over twice the mean step (1920x1080,
 *                 390x844); on a kick the red they add rises by 12 to 40 %
 *                 (progress 0.5 and 1)
 * Checks of round 1's findings (each keeps one fault fixed):
 *   under-light   a real full run: frame 0 (the star field) is gone under
 *                 the loading page (top rows black, a corner as the short
 *                 page's); the short page drops the plate background once
 *                 its own plate is painted; a missing video or plate
 *                 never shows the star field (measured with the side
 *                 lights hidden: they light the window's edges by design)
 *   veil-light    the finale's white is added light (plus-lighter) in both
 *                 hosts: the lettering never darkens on the way to white
 *   pointer       from the reveal and from a plain fade on, a click goes
 *                 to the app, not to the root
 *   keys-under    Tab, Enter and Space on the loading page press nothing
 *                 and move no focus; clicks and wheel on the root reach no
 *                 document listener
 *   stale-timings stored timings of a very slow start never keep a settled
 *                 app waiting (short page and full sequence): the finale on
 *                 time, the reveal moved only by the beat's change
 *   slow-start    the app's start held: the light still builds (above 0.2
 *                 after 20 s); at the 45 s limit the old loader is there
 *                 the moment the root goes (no bare app, no pop)
 *   slow-video    the video served at 3 Mbit/s (below its own rate): no
 *                 stutter (it is skipped calmly, or plays without a wait);
 *                 at 40 Mbit/s it plays
 *   busy-takeover a 1.2 s long task at 23.2 s: the lettering stays lit
 *                 through the takeover (the cross-fade runs by itself)
 *   escape-held   a held Escape (key repeat) skips once and keeps the song,
 *                 on the web page and in the overlay page (dev/intro-shell);
 *                 an Escape while the lettering fades in keeps it too
 *   links         a link that carries a view (#…, ?story=, ?stories) gets
 *                 the short page, no film, and no once-per-tab mark; a share
 *                 link (/share/<code>) too, its notice waiting for the start
 *                 cover; a story link's story begins as the page goes
 *   welcome       the first-run card opens only with ?welcome=1: without
 *                 it no card comes after the short page, the splash or the
 *                 Mac overlay's dark ending, and the keys reach the app;
 *                 with it the card is out of sight while the root is there
 *                 and comes in after it; after the short page, the whole
 *                 opening and the Mac overlay's cover its main button has
 *                 the keyboard and Enter moves it on; under the overlay it
 *                 fades in as the root goes
 *   name-home     the Mac overlay's dark ending on the page (SPEC 18):
 *                 cover-dark holds the lettering on black at the place and
 *                 size of the look table (and of the stand-by's own
 *                 lettering), at 1440x900 and 390x844; at "go" the header's
 *                 title is hidden while the name glides to it and shown at
 *                 the end, the name lands on the title, the cover is gone
 *                 within 1.6 s; reduced motion and no title in the page
 *                 give the even fade (the name stays in place); the title
 *                 is shown again also when its animations are cut off
 *   cover-limit   the page under the Mac overlay: a cover without "go"
 *                 goes by itself after 5 s; the white goes as the web's
 *                 reveal (a hole from the name); a cover written before
 *                 the scripts survives the failsafe
 *   intro-css     intro.css missing: the opening gives way at once, the app
 *                 starts
 *   tail          in the song's tail after the reveal (SPEC 17.2 points 9
 *                 and 10): Escape stops it within 0.6 s; a hidden page
 *                 pauses it within 0.6 s and it goes on when seen again;
 *                 another media element of the page that starts to play
 *                 makes it give way within 1.4 s
 *   fade-up       frame 0 late (1 s): the first picture fades up from black,
 *                 no pop
 * The song seen in the light (SPEC 12.1 to 12.4, checks of 12.8):
 *   song-data     song.json is there: eight bands of the song's length (the
 *                 served song's own), bpm between 60 and 200, the entry
 *                 points on bar starts and not in the last 12 s; the entry
 *                 a first start uses, and every entry of the walk from
 *                 start to start, holds in a fast start's lit stretch at
 *                 least two kicks on the beat and a moment where the left
 *                 and the right half of the name differ by more than 0.3
 *                 (SPEC 12.10 point 2)
 *   song-letters  the loading page frozen at song times where one band is
 *                 high and another low (read from song.json): the light
 *                 behind the first one's letter is clearly brighter; at the
 *                 page's own progress 0 no letter light at all; the sharp
 *                 letters measure the same with and without the lights
 *   song-sync     the letters' lights, the swell, the kick light and the
 *                 side lights' flare run only (no sparks are made:
 *                 song.sparks.peak 0) while the song is heard and follow what is heard
 *                 (audio.currentTime less data-mx-latency; within 60 ms;
 *                 after a hidden page and back, after a loop);
 *                 Escape's silence takes them away; measured on every
 *                 frame, from 150 ms after the light first runs and from
 *                 120 ms after a really hidden tab is seen again, within
 *                 30 ms; a busy loop of 400 ms right before a time update,
 *                 eight tries: the lights and the breathing within 30 ms on
 *                 every frame from 120 ms after it on, and on the frames
 *                 before that too
 *   song-beat     full white within 50 ms of a beat of what is heard when
 *                 the song plays; the finale never waits: it begins at the
 *                 light's peak, its first part stretched by 0.75 to 1.3 as
 *                 data-mx-beat (the signed change) says; the look table's
 *                 length when the song is not heard; nothing of the song's
 *                 light after the end
 *   song-refused  no song light while the browser refuses the song; it comes
 *                 with the song after a key press, and the song is heard
 *                 through Web Audio with its filter
 *   song-reduced  reduced motion: the song, but no letter lights, swell,
 *                 sparks or stretch for the beat
 *   song-overlay  the overlay host (dev/intro-shell): the song's light in
 *                 step, and the shell's finale on the beat, at once
 * What is heard of the song (SPEC 12.5 to 12.7, checks of 12.8):
 *   song-filter   the sound opens with the light: the filter's corner
 *                 stands at about 420 Hz before the light, rises with the
 *                 progress and is fully open at its end; an analyser after
 *                 it hears more of the high sounds at progress 1, and on
 *                 the way there (corner 2 to 12 kHz), than at 0.1, for the
 *                 same stretch of the song
 *                 (analysers work although the run is muted)
 *   song-continues  a first full run enters the song at its first strong
 *                 entry point (song.json firstStart; SPEC 12.10 point 1)
 *                 and, stopped with Escape in the song's tail after the
 *                 picture, keeps a place; a second run enters the song at the
 *                 strong bar start before it; with storage refused it
 *                 enters at firstStart too; ?song=plain starts at the top,
 *                 unfiltered, with no letter lights, and keeps no place
 *   song-guard    the song's analyser made deaf: after 500 ms of nothing
 *                 the song goes on in a plain element at the same place,
 *                 its light follows that element, and the page says so
 *   song-way      the overlay host: the song through Web Audio, said to
 *                 the shell (song-audio); deaf, the plain element, said
 *                 too; ?song=plain (the shell's switches off): no filter
 *   song-latency  the light follows what is heard (SPEC 12.9 point 2): with
 *                 the AudioContext's output timestamp patched to say 150 ms,
 *                 data-mx-latency is 150, the letters' lights, the swell and
 *                 the side lights' flare run 150 ms behind the song's clock, and full
 *                 white falls on the heard beat (150 ms after a sent one);
 *                 a patched 400 ms counts as 0
 *   song-pulse    the pulse is plainly seen (SPEC 12.10 point 8), measured
 *                 on the frozen page at 1920x1080 in the song's strong
 *                 part: on a kick the glow's box (the bloom's) brightens by
 *                 15 to 25 % (the median of the beats; each by at least
 *                 10 %; the side lights off, as the box reaches into them)
 *                 and is back within 0.3 s, at progress 0.5 and 1; a
 *                 lit letter's halo rises by at least 20 levels at progress
 *                 0.5 and 14 at 1; stepped at 60 pictures a second no step
 *                 is larger than a quarter of the light's range; at 2x the
 *                 sharp letters keep their edge (the step from white to
 *                 just outside them at least 85 % of the step without the
 *                 song's light); at 2x on a full hit at progress 0.3 the
 *                 letters' light is brightest close below their feet (no
 *                 dark strip under the lit letters)
 *   song-strips   pictures for the design critic: the name at every beat of
 *                 two bars at the entry a first start uses, one bar at
 *                 eighth notes, the loading page at progress 0.2, 0.5, 0.8
 *                 and 1 at a strong and a quiet moment, the peak with and
 *                 without the song's light (1x and 2x), the finale with its
 *                 beat marked, a kick at 60 pictures a second
 *   strips        picture strips for the design critic (see below)
 *   timings       (only when named) five starts on the server; the stage
 *                 timings' medians, in the form of DEFAULT_TIMINGS
 * Strips (--strips, default <shots>/strips), web host and (a to c) overlay
 * host: (a) the last three seconds of the video through the takeover into
 * the loading page, 10 pictures per second; (b) the loading page at
 * progress 0, 0.2, 0.4, 0.6, 0.8, 0.9, 1.0 at 1920x1080; (c) the finale and
 * the reveal, 20 pictures per second; (d) the short loading page; (e) the
 * window shapes at progress 0.6; (f) 200 % crops of the dark gradients.
 *
 * Never starts a server. Run against the dev server (keyless is fine):
 *   env -u HOST npx vite --port 5311 --strictPort --host 127.0.0.1
 *   node scripts/qa-intro.mjs --url http://127.0.0.1:5311
 * Options: --url <origin> (default QA_BASE_URL or http://localhost:4173),
 * --only <name,name,...>, --shots <dir> (default qa-shots/intro),
 * --strips <dir>, --reference <preview.html> (default
 * scripts/intro-artwork/preview.html, the artwork's reference compositor;
 * saved renders in ../preview/frames/ beside it are compared too when they
 * are there; `look` asked for by name with no reference page fails, in a
 * whole run it is skipped), --runs <n> (for
 * timings, default 5). Exit code: 0 all passed (a [SKIP] or [INFO] is not a
 * failure), 1 a check failed, 2 no server, no browser or no video to check,
 * 3 bad arguments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  curveAt,
  frameMapping,
  layerAt,
  normalizeLook,
  transformOf,
} from '../src/intro/look.js';
import { TIMES } from '../src/intro/sequence.js';
import {
  arriveStage,
  progressAt,
  stagePlan,
  startProgress,
} from '../src/intro/progress.js';
import {
  fastStartLit,
  halvesApart,
  letterBands,
  normalizeSongData,
  normalizeSongLook,
  voiceFactor,
  voiceLevels,
} from '../src/intro/songLook.js';
import {
  kicksOnBeats,
  songEntry,
  songPlaceAfter,
} from '../src/intro/songSound.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOK_RAW = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'src/intro/data/look.json'), 'utf8'),
);
const LOOK = normalizeLook(LOOK_RAW);
const readData = (name) => {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(ROOT, `src/intro/data/${name}`), 'utf8'),
    );
  } catch {
    return null;
  }
};
// The song seen in the light (SPEC 12): its data and the look's song block.
const SONG_RAW = readData('song.json');
const SONG = normalizeSongData(SONG_RAW);
const SONG_LOOK = normalizeSongLook(LOOK_RAW.song);
const ENVELOPE = readData('envelope.json');
const TAKEOVER_END = LOOK.takeoverAt + 0.15;
// The side lights' limits (the check `sides`), set from measurements on
// 2026-11-29 (1920x1080 and 390x844, headless Chrome on the Mac):
// stepped by 0.05 in progress the largest step of their strength was 1.30
// and 1.26 times the mean step (the curves' own slopes allow about 1.4),
// so no step over 2 times; on a full kick the red they add rose by 21.1 to
// 26.2 % (at progress 0.5 and 1; look.json sides.kick.gain 0.35 is the
// most before clipping), so 12 to 40 %.
const SIDE_STEP = 2;
const SIDE_KICK = [12, 40];
/**
 * The side lights (look.json sides, SPEC 17.1 point 2) at progress p as
 * stage.js sets them (look.js layerAt and transformOf on the normalized
 * table), or null when the table turns them off.
 */
export function sideValues(p, look = LOOK) {
  if (!look.sides) return null;
  const v = layerAt(look.sides, p);
  return { opacity: v.opacity, transform: transformOf(v), sx: v.sx };
}
const CROSS_START = LOOK.takeoverAt - 0.25;

// ── Arguments ──────────────────────────────────────────────────────────────

export const CHECKS = Object.freeze([
  'first-frame',
  'playback',
  'takeover',
  'crossfade',
  'gate',
  'progress',
  'evenness',
  'reveal',
  'skip',
  'early-escape',
  'reload',
  'off',
  'missing-media',
  'sound-refused',
  'hidden',
  'failure',
  'reduced-motion',
  'shapes',
  'narrow-settle',
  'media-session',
  'unrequested-pause',
  'signal',
  'breathing',
  'standby',
  'overlay',
  'look',
  'sides',
  'under-light',
  'veil-light',
  'pointer',
  'keys-under',
  'stale-timings',
  'slow-start',
  'slow-video',
  'busy-takeover',
  'escape-held',
  'links',
  'welcome',
  'name-home',
  'cover-limit',
  'intro-css',
  'tail',
  'fade-up',
  'song-data',
  'song-letters',
  'song-sync',
  'song-beat',
  'song-refused',
  'song-reduced',
  'song-overlay',
  'song-filter',
  'song-continues',
  'song-guard',
  'song-way',
  'song-latency',
  'song-pulse',
  'song-strips',
  'strips',
  'timings',
]);
// Run only when named.
const ON_REQUEST = new Set(['timings']);
export const VALUE_FLAGS = Object.freeze([
  '--url',
  '--only',
  '--shots',
  '--strips',
  '--reference',
  '--runs',
]);

/**
 * The run's options; an unknown flag or check, or a flag without its
 * value, throws.
 */
export function parseArgs(argv, env = process.env) {
  const options = {
    url: env.QA_BASE_URL || 'http://localhost:4173',
    only: null,
    shots: 'qa-shots/intro',
    strips: null,
    // The artwork's reference compositor, kept with its generator scripts.
    reference: path.join(ROOT, 'scripts/intro-artwork/preview.html'),
    runs: 5,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!VALUE_FLAGS.includes(flag)) throw new Error(`Unknown option ${flag}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--'))
      throw new Error(`${flag} needs a value`);
    i += 1;
    if (flag === '--url') options.url = value;
    else if (flag === '--only') {
      const names = value.split(',').map((name) => name.trim());
      for (const name of names)
        if (!CHECKS.includes(name)) throw new Error(`Unknown check ${name}`);
      options.only = new Set(names);
    } else if (flag === '--shots') options.shots = value;
    else if (flag === '--strips') options.strips = value;
    else if (flag === '--reference') options.reference = value;
    else if (flag === '--runs') {
      options.runs = Number(value);
      if (!Number.isInteger(options.runs) || options.runs < 1)
        throw new Error('--runs needs a whole number from 1');
    }
  }
  try {
    options.url = new URL(options.url).origin;
  } catch {
    throw new Error(`--url is not an address: ${options.url}`);
  }
  options.strips ??= path.join(options.shots, 'strips');
  return options;
}

/** Whether a check is wanted in this run. */
export function wanted(options, name) {
  if (options.only) return options.only.has(name);
  return !ON_REQUEST.has(name);
}

// ── Numbers ────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? value
    : Math.round(value * 10 ** digits) / 10 ** digits;
export const median = (values) => {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};

/** The frame's box in the window (CSS px): the cover rule with 640 px kept. */
export function frameBox(width, height) {
  const w = Math.max(
    width,
    Math.min((height * 1276) / 720, (width * 1276) / 640),
  );
  const h = (w * 720) / 1276;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h, scale: w / 1276 };
}

/** The values of one attribute in order, from records [t, name, value]. */
export function timeline(records, name) {
  return records.filter((r) => r[1] === name).map(([t, , value]) => [t, value]);
}

/** Whether a list of numbers never goes down. */
export const neverDown = (values) =>
  values.every((value, i) => i === 0 || value >= values[i - 1] - 1e-9);

/**
 * The sequence's time (seconds of media time) at a page time, from the
 * frame callback's log [[pageMs, mediaTime], ...]: the last entry before it
 * plus the time since (after the video is gone the clock runs on).
 */
export function mediaTimeAt(log, pageMs) {
  if (!log.length) return null;
  let entry = log[0];
  for (const item of log) {
    if (item[0] > pageMs) break;
    entry = item;
  }
  return entry[1] + (pageMs - entry[0]) / 1000;
}

/** Edges of a letter column from its brightness profile (half the peak). */
export function columnEdges(profile, from) {
  let peak = 0;
  for (const value of profile) peak = Math.max(peak, value);
  if (peak <= 0) return null;
  const half = peak / 2;
  let left = null;
  let right = null;
  for (let i = 1; i < profile.length; i += 1)
    if (profile[i] >= half && profile[i - 1] < half) {
      left =
        from + i - 1 + (half - profile[i - 1]) / (profile[i] - profile[i - 1]);
      break;
    }
  for (let i = profile.length - 2; i >= 0; i -= 1)
    if (profile[i] >= half && profile[i + 1] < half) {
      right = from + i + (profile[i] - half) / (profile[i] - profile[i + 1]);
      break;
    }
  if (left === null || right === null) return null;
  return { left, right, centre: (left + right) / 2, width: right - left };
}

// ── Pictures ───────────────────────────────────────────────────────────────

let sharpModule = null;
async function sharp() {
  sharpModule ??= (await import('sharp')).default;
  return sharpModule;
}

/** A PNG or JPEG as raw RGB. */
async function decode(buffer) {
  const s = await sharp();
  const { data, info } = await s(Buffer.from(buffer))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const LUMA = (data, i) =>
  0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];

/**
 * What the side lights add to a picture: `on` less `off` (the same page,
 * the side lights hidden), in red. For each half of the window, from its
 * own edge inwards: the brightest column (the most red added, summed over
 * the rows) as its distance from the edge in px, and the reach (the
 * farthest column from the edge where some row gains at least `floor`
 * levels); `strength` the red the side adds per pixel of the window.
 * `mean` the red added per pixel in all, `max` the largest change of any
 * channel anywhere.
 */
export function sideLight(on, off, floor = 2) {
  const W = on.width;
  const H = on.height;
  const sum = new Float64Array(W);
  const top = new Float64Array(W);
  let total = 0;
  let max = 0;
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 3;
      for (let c = 0; c < 3; c += 1)
        max = Math.max(max, Math.abs(on.data[i + c] - off.data[i + c]));
      const r = on.data[i] - off.data[i];
      if (r <= 0) continue;
      sum[x] += r;
      total += r;
      if (r > top[x]) top[x] = r;
    }
  const half = (column) => {
    let best = 0;
    let brightestAt = null;
    let reach = 0;
    let added = 0;
    for (let d = 0; d < Math.floor(W / 2); d += 1) {
      const x = column(d);
      added += sum[x];
      if (sum[x] > best) {
        best = sum[x];
        brightestAt = d;
      }
      if (top[x] >= floor) reach = d + 1;
    }
    return { brightestAt, reach, strength: added / (W * H) };
  };
  return {
    left: half((d) => d),
    right: half((d) => W - 1 - d),
    mean: total / (W * H),
    max,
  };
}

/** Mean luma (0..255) of a rectangle (window px, clamped to the picture). */
function meanLuma(picture, rect) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(picture.width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(picture.height, Math.ceil(rect.y + rect.h));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1)
    for (let x = x0; x < x1; x += 1) {
      sum += LUMA(picture.data, (y * picture.width + x) * 3);
      count += 1;
    }
  return count ? sum / count : 0;
}

/** Luma range of a picture: min, max, mean. */
function lumaStats(picture) {
  let min = 255;
  let max = 0;
  let sum = 0;
  const n = picture.width * picture.height;
  for (let i = 0; i < n; i += 1) {
    const l = LUMA(picture.data, i * 3);
    min = Math.min(min, l);
    max = Math.max(max, l);
    sum += l;
  }
  return { min, max, mean: sum / n };
}

/** A picture at a quarter of its size (area average): fine detail such as
 * a star field then compares without its resampling noise. */
async function quarter(picture) {
  const s = await sharp();
  return decode(
    await s(Buffer.from(picture.data), {
      raw: { width: picture.width, height: picture.height, channels: 3 },
    })
      .resize(Math.round(picture.width / 4), Math.round(picture.height / 4), {
        kernel: 'cubic',
      })
      .png()
      .toBuffer(),
  );
}

/** Per-pixel difference of two equal-size pictures inside a rectangle. */
function difference(a, b, rect = { x: 0, y: 0, w: a.width, h: a.height }) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(a.width, b.width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(a.height, b.height, Math.ceil(rect.y + rect.h));
  let sum = 0;
  let max = 0;
  let over16 = 0;
  let over40 = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1)
    for (let x = x0; x < x1; x += 1) {
      const i = (y * a.width + x) * 3;
      const j = (y * b.width + x) * 3;
      for (let c = 0; c < 3; c += 1) {
        const d = Math.abs(a.data[i + c] - b.data[j + c]);
        sum += d;
        max = Math.max(max, d);
        if (d > 16) over16 += 1;
        if (d > 40) over40 += 1;
        count += 1;
      }
    }
  return {
    mean: round(sum / Math.max(1, count), 3),
    max,
    over16: round((100 * over16) / Math.max(1, count), 3),
    over40: round((100 * over40) / Math.max(1, count), 3),
  };
}

/** The lettering's box in window px for a frame box and a pixel ratio. */
function letteringRect(box, dpr = 1, pad = 0) {
  const { x, y, w, h } = LOOK.wordmark;
  return {
    x: (box.x + (x - pad) * box.scale) * dpr,
    y: (box.y + (y - pad) * box.scale) * dpr,
    w: (w + 2 * pad) * box.scale * dpr,
    h: (h + 2 * pad) * box.scale * dpr,
  };
}

/**
 * Each letter's edge profile in a picture of the lettering: for every column
 * the summed horizontal change of brightness over the cap height. Its peaks
 * are the letter's vertical edges, where a glow around them (the video's)
 * changes little.
 */
function letterEdges(picture, box, dpr = 1) {
  const y0 = Math.max(
    0,
    Math.round((box.y + (LOOK.wordmark.y + 4) * box.scale) * dpr),
  );
  const y1 = Math.min(
    picture.height,
    Math.round(
      (box.y + (LOOK.wordmark.y + LOOK.wordmark.h - 4) * box.scale) * dpr,
    ),
  );
  return LOOK.wordmark.letters.map(([a, b]) => {
    const from = Math.max(0, Math.floor((box.x + (a - 8) * box.scale) * dpr));
    const to = Math.min(
      picture.width - 2,
      Math.ceil((box.x + (b + 8) * box.scale) * dpr),
    );
    const profile = [];
    for (let x = from; x <= to; x += 1) {
      let sum = 0;
      for (let y = y0; y < y1; y += 1)
        sum += Math.abs(
          LUMA(picture.data, (y * picture.width + x + 1) * 3) -
            LUMA(picture.data, (y * picture.width + x) * 3),
        );
      profile.push(sum);
    }
    return { from, profile };
  });
}

/** The outermost edge peaks of a profile (above half its highest). */
function outerEdges(profile) {
  const peak = Math.max(...profile);
  const peaks = [];
  for (let i = 1; i < profile.length - 1; i += 1)
    if (
      profile[i] >= peak / 2 &&
      profile[i] >= profile[i - 1] &&
      profile[i] > profile[i + 1]
    )
      peaks.push(i + refine(profile, i));
  return peaks.length >= 2 ? [peaks[0], peaks.at(-1)] : null;
}

/** Sub-sample position of a peak (a parabola through three points). */
function refine(values, i) {
  const [a, b, c] = [values[i - 1], values[i], values[i + 1]];
  const d = a - 2 * b + c;
  return d === 0 ? 0 : (0.5 * (a - c)) / d;
}

/**
 * How far each letter of picture B lies from the same letter of picture A
 * (frame px; the shift that best lines up their edge profiles) and how much
 * wider it is (between its outermost edges).
 */
export function letterOffsets(a, b, scale) {
  return a.map((left, i) => {
    const right = b[i];
    if (!right || right.profile.length !== left.profile.length) return null;
    const n = left.profile.length;
    let best = 0;
    let bestScore = -Infinity;
    const scores = new Map();
    for (let shift = -6; shift <= 6; shift += 1) {
      let score = 0;
      for (let x = 0; x < n; x += 1) {
        const y = x - shift;
        if (y >= 0 && y < n) score += left.profile[y] * right.profile[x];
      }
      scores.set(shift, score);
      if (score > bestScore) {
        bestScore = score;
        best = shift;
      }
    }
    const around = [scores.get(best - 1), bestScore, scores.get(best + 1)];
    const fine = around.every(Number.isFinite) ? refine(around, 1) : 0;
    const edgesA = outerEdges(left.profile);
    const edgesB = outerEdges(right.profile);
    return {
      shift: (best + fine) / scale,
      wider:
        edgesA && edgesB
          ? (edgesB[1] - edgesB[0] - (edgesA[1] - edgesA[0])) / scale
          : null,
    };
  });
}

/** Thumbnails in a grid with a label each, as one PNG. */
async function contactSheet(items, file, { columns = 10, width = 320 } = {}) {
  if (!items.length) return null;
  const s = await sharp();
  const first = await s(Buffer.from(items[0].buffer)).metadata();
  const height = Math.round((width * first.height) / first.width);
  const label = 18;
  const rows = Math.ceil(items.length / columns);
  const tiles = await Promise.all(
    items.map(async (item, i) => {
      const image = await s(Buffer.from(item.buffer))
        .resize(width, height)
        .png()
        .toBuffer();
      const text = String(item.label).replace(/[<&>]/g, '');
      const caption = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${label}"><rect width="100%" height="100%" fill="#111"/><text x="4" y="13" font-family="Menlo, monospace" font-size="12" fill="#ddd">${text}</text></svg>`,
      );
      return [
        {
          input: image,
          left: (i % columns) * width,
          top: Math.floor(i / columns) * (height + label) + label,
        },
        {
          input: caption,
          left: (i % columns) * width,
          top: Math.floor(i / columns) * (height + label),
        },
      ];
    }),
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await s({
    create: {
      width: columns * width,
      height: rows * (height + label),
      channels: 3,
      background: '#000',
    },
  })
    .composite(tiles.flat())
    .png()
    .toFile(file);
  return file;
}

// ── In the page ────────────────────────────────────────────────────────────

/**
 * Instruments a page before its first script (a test-only global,
 * window.__mxqa): attribute changes on <html> with their times, the first
 * WebGL context, play() calls, media elements and AudioContexts made, the
 * frame callback's log of the video, the media session's handlers, and,
 * when asked, analysers on the media elements and emulated visibility.
 */
function instrument(opts) {
  const now = () => performance.now();
  // The page makes well over a thousand requests on the dev server; the
  // browser keeps only 250 resource timings unless told otherwise (the
  // gate's check would then see nothing and could not fail).
  try {
    performance.setResourceTimingBufferSize(100000);
  } catch {
    // An older browser.
  }
  const qa = {
    rec: [],
    webgl: null,
    plays: [],
    elements: [],
    contexts: [],
    frames: [],
    media: {},
    mediaCalls: [],
    metadata: null,
    signal: [],
    paints: [],
    mediaEvents: [],
    filters: [],
    hidden: Boolean(opts.hiddenFromStart),
  };
  Object.defineProperty(window, '__mxqa', { value: qa });
  const ATTRS = [
    'data-mx-intro',
    'data-mx-gate',
    'data-mx-alive',
    'data-mx-state',
    'data-mx-progress',
    'data-mx-boot',
    'data-mx-veil',
    'data-mx-handoff',
    'data-mx-shell',
    'data-mx-skip',
    'data-mx-beat',
    'data-mx-song-audio',
    'data-mx-latency',
  ];
  new MutationObserver((records) => {
    const t = now();
    const byName = {};
    for (const r of records) {
      if (r.target !== document.documentElement) continue;
      (byName[r.attributeName] ??= []).push(r);
    }
    for (const [name, list] of Object.entries(byName))
      list.forEach((r, i) =>
        qa.rec.push([
          t,
          name,
          i + 1 < list.length
            ? list[i + 1].oldValue
            : document.documentElement.getAttribute(name),
        ]),
      );
  }).observe(document, {
    attributes: true,
    attributeOldValue: true,
    subtree: true,
    attributeFilter: ATTRS,
  });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        qa.paints.push([entry.name, entry.startTime]);
    }).observe({ type: 'paint', buffered: true });
  } catch {
    // No paint timing.
  }
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest);
    if (context && /webgl/i.test(String(type)) && qa.webgl === null)
      qa.webgl = now();
    return context;
  };
  const play = HTMLMediaElement.prototype.play;
  // Each song element's time when it first plays, and its last time while
  // it played with its file (every 20 ms): the continuing song and the
  // guard's hand-over (a pause followed by load() fires no pause event).
  qa.audioStarts = [];
  qa.audioLast = {};
  HTMLMediaElement.prototype.play = function (...args) {
    qa.plays.push([now(), this.localName, String(this.currentSrc || this.src)]);
    if (!qa.elements.includes(this)) {
      qa.elements.push(this);
      if (this.localName === 'audio') {
        const element = this;
        const index = qa.elements.filter((e) => e.localName === 'audio').length;
        element.addEventListener(
          'playing',
          () => qa.audioStarts.push([index, now(), element.currentTime]),
          { once: true },
        );
        const last = setInterval(() => {
          if (!element.paused && element.getAttribute('src'))
            qa.audioLast[index] = [index, now(), element.currentTime];
          else if (!element.getAttribute('src')) clearInterval(last);
        }, 20);
      }
    }
    return play.apply(this, args);
  };
  // The song's filter (SPEC 12.5): every BiquadFilterNode made.
  const Base = window.BaseAudioContext;
  if (Base?.prototype?.createBiquadFilter) {
    const makeFilter = Base.prototype.createBiquadFilter;
    Base.prototype.createBiquadFilter = function (...args) {
      const filter = makeFilter.apply(this, args);
      qa.filters.push(filter);
      return filter;
    };
  }
  // The check of the guard: every analyser hears nothing.
  if (opts.deaf && window.AnalyserNode) {
    window.AnalyserNode.prototype.getFloatTimeDomainData = function (buffer) {
      buffer.fill(0);
    };
    window.AnalyserNode.prototype.getByteTimeDomainData = function (buffer) {
      buffer.fill(128);
    };
  }
  const Context = window.AudioContext;
  if (Context)
    window.AudioContext = new Proxy(Context, {
      construct(target, args, newTarget) {
        const context = Reflect.construct(target, args, newTarget);
        qa.contexts.push(context);
        return context;
      },
    });
  // Emulated visibility (the check's own switch).
  const visibility = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'visibilityState',
  );
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get() {
      return qa.hidden ? 'hidden' : visibility.get.call(document);
    },
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get() {
      return document.visibilityState === 'hidden';
    },
  });
  qa.setHidden = (hidden) => {
    qa.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  // Media keys.
  const session = navigator.mediaSession;
  if (session) {
    const set = session.setActionHandler.bind(session);
    session.setActionHandler = (action, handler) => {
      qa.mediaCalls.push([now(), action, Boolean(handler)]);
      qa.media[action] = handler;
      return set(action, handler);
    };
    const meta = Object.getOwnPropertyDescriptor(
      MediaSession.prototype,
      'metadata',
    );
    Object.defineProperty(session, 'metadata', {
      configurable: true,
      get() {
        return meta.get.call(session);
      },
      set(value) {
        qa.metadata = value ? value.title : null;
        meta.set.call(session, value);
      },
    });
  }
  // The video's frames, from the moment it exists.
  let watched = null;
  const watch = setInterval(() => {
    const video = document.querySelector('#mx-intro video');
    if (!video || video === watched) return;
    watched = video;
    qa.video = video;
    const onFrame = (at, meta) => {
      qa.frames.push([
        at,
        meta.mediaTime,
        meta.presentedFrames,
        now(),
        meta.presentationTime,
      ]);
      if (video.isConnected) video.requestVideoFrameCallback(onFrame);
      else clearInterval(watch);
    };
    video.requestVideoFrameCallback(onFrame);
    qa.quality = () => {
      const q = video.getVideoPlaybackQuality();
      return {
        total: q.totalVideoFrames,
        dropped: q.droppedVideoFrames,
      };
    };
    video.addEventListener('playing', () => {
      qa.playingAt ??= now();
    });
    for (const name of ['playing', 'waiting'])
      video.addEventListener(name, () =>
        qa.mediaEvents.push([
          name,
          now(),
          document.documentElement.getAttribute('data-mx-state'),
        ]),
      );
    if (opts.signal) {
      video.addEventListener(
        'playing',
        () => {
          if (qa.videoAnalyser) return;
          try {
            const context = new Context();
            const source = context.createMediaElementSource(video);
            const analyser = context.createAnalyser();
            analyser.fftSize = 2048;
            source.connect(analyser);
            analyser.connect(context.destination);
            qa.videoAnalyser = analyser;
          } catch (error) {
            qa.signalError = String(error);
          }
        },
        { once: true },
      );
    }
  }, 5);
  if (opts.signal) {
    // The song's level after its gain (before the speakers).
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (destination, ...rest) {
      const result = connect.call(this, destination, ...rest);
      if (
        destination instanceof AudioDestinationNode &&
        this instanceof GainNode &&
        !qa.songAnalyser
      ) {
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 2048;
        connect.call(this, analyser);
        qa.songAnalyser = analyser;
      }
      return result;
    };
    const buffer = new Float32Array(2048);
    const rms = (analyser) => {
      if (!analyser) return null;
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const v of buffer) sum += v * v;
      return Math.sqrt(sum / buffer.length);
    };
    setInterval(() => {
      qa.signal.push([now(), rms(qa.videoAnalyser), rms(qa.songAnalyser)]);
    }, 50);
  }
}

/** What the page says about the opening now. */
function pageState() {
  const html = document.documentElement;
  const root = document.getElementById('mx-intro');
  const qa = window.__mxqa;
  const loader = document.getElementById('loading-screen');
  const status = loader?.querySelector('.loader-status');
  return {
    intro: html.getAttribute('data-mx-intro'),
    state: html.getAttribute('data-mx-state'),
    gate: html.getAttribute('data-mx-gate'),
    boot: html.getAttribute('data-mx-boot'),
    progress: html.getAttribute('data-mx-progress'),
    alive: html.hasAttribute('data-mx-alive'),
    root: Boolean(root),
    introNodes: document.querySelectorAll(
      '#mx-intro, .mx-frame, .mx-layer, .mx-veil, .mx-video, [class*="mx-veil"]',
    ).length,
    htmlChildren: [...html.children].map((el) => el.localName),
    video: root?.querySelector('video')
      ? {
          paused: root.querySelector('video').paused,
          muted: root.querySelector('video').muted,
          time: root.querySelector('video').currentTime,
          opacity: getComputedStyle(root.querySelector('video')).opacity,
        }
      : null,
    loaderHidden: loader?.classList.contains('hidden') ?? null,
    inert: document.body?.inert === true,
    loaderDisplay: loader ? getComputedStyle(loader).display : null,
    loaderVisibility: loader ? getComputedStyle(loader).visibility : null,
    status: status?.textContent ?? null,
    statusColor: status ? getComputedStyle(status).color : null,
    plays: qa?.plays.length ?? null,
    playing: (qa?.elements ?? []).filter((el) => !el.paused).length,
    withSource: (qa?.elements ?? []).filter((el) => el.getAttribute('src'))
      .length,
    contexts: (qa?.contexts ?? []).map((context) => context.state),
    breathing: document
      .getAnimations()
      .filter(
        (a) =>
          a.playState === 'running' &&
          a.effect?.target?.classList?.contains('mx-breath'),
      ).length,
    drifting: document
      .getAnimations()
      .filter(
        (a) =>
          a.playState === 'running' &&
          a.effect?.target?.classList?.contains('mx-drift'),
      ).length,
    animations: document
      .getAnimations()
      .filter((a) => a.playState === 'running').length,
    active: document.activeElement?.localName ?? null,
    activeInIntro: Boolean(document.activeElement?.closest?.('#mx-intro')),
    now: performance.now(),
  };
}

// ── The run ────────────────────────────────────────────────────────────────

async function reachable(origin) {
  try {
    const response = await fetch(`${origin}/`, {
      signal: AbortSignal.timeout(15000),
    });
    return response.status;
  } catch {
    return 0;
  }
}

async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 3;
    return;
  }
  if ((await reachable(options.url)) !== 200) {
    console.error(`No server answers at ${options.url}`);
    process.exitCode = 2;
    return;
  }
  const media = await fetch(`${options.url}/intro/media/intro.mp4`, {
    method: 'HEAD',
  }).catch(() => null);
  if (!media || media.status !== 200) {
    console.error(
      'The opening video is not served (public/intro/media/intro.mp4 is not in git: see docs/INTRO.md)',
    );
    process.exitCode = 2;
    return;
  }
  const { default: puppeteer } = await import('puppeteer');
  const { chromeExecutablePath } = await import('./qa-chrome.mjs');
  fs.mkdirSync(options.shots, { recursive: true });
  fs.mkdirSync(options.strips, { recursive: true });

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`,
    );
    if (!ok) failures += 1;
    return ok;
  };
  const skip = (name, why) => console.log(`[SKIP] ${name} — ${why}`);
  const info = (name, detail) =>
    console.log(
      `[INFO] ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`,
    );

  const GPU =
    process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--use-gl=angle', '--use-angle=swiftshader'];

  /** A fresh browser (fresh storage) for one scenario. */
  async function browserFor({ sound = true } = {}) {
    return puppeteer.launch({
      headless: true,
      executablePath: chromeExecutablePath(),
      protocolTimeout: 300_000,
      args: [
        '--no-sandbox',
        '--mute-audio',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        ...(sound ? ['--autoplay-policy=no-user-gesture-required'] : []),
        ...GPU,
      ],
    });
  }

  /**
   * A page with the instruments, the console and failed requests recorded,
   * and an optional request rule ((request) => 'abort' | {status} | null).
   */
  async function pageFor(
    browser,
    {
      width = 1440,
      height = 900,
      dpr = 1,
      reduced = false,
      signal = false,
      hiddenFromStart = false,
      shell = null,
      rule = null,
      deaf = false,
      noStorage = false,
    } = {},
  ) {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: dpr });
    if (reduced)
      await page.emulateMediaFeatures([
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ]);
    const consoleLines = [];
    const requests = [];
    page.on('console', (message) => {
      if (['error', 'warning', 'warn'].includes(message.type()))
        consoleLines.push(`${message.type()}: ${message.text()}`);
    });
    page.on('pageerror', (error) =>
      consoleLines.push(`pageerror: ${error.message}`),
    );
    page.on('request', (request) => requests.push(request.url()));
    if (rule) {
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const answer = rule(request);
        if (answer === 'abort') void request.abort('failed');
        else if (answer === 'hold') {
          // Never answered: the request hangs.
        } else if (answer && typeof answer.respond === 'function')
          void Promise.resolve(answer.respond(request)).catch(() => {});
        else if (answer && answer.delayMs)
          setTimeout(
            () => void request.continue().catch(() => {}),
            answer.delayMs,
          );
        else if (answer && answer.status)
          void request.respond({
            status: answer.status,
            contentType: answer.contentType || 'text/plain',
            body: answer.body ?? '',
          });
        else void request.continue();
      });
    }
    await page.evaluateOnNewDocument(instrument, {
      signal,
      hiddenFromStart,
      deaf,
    });
    if (noStorage)
      // Storage refused (as a browser that blocks site data does).
      await page.evaluateOnNewDocument(() => {
        for (const name of ['localStorage', 'sessionStorage'])
          Object.defineProperty(window, name, {
            configurable: true,
            get() {
              throw new DOMException('refused', 'SecurityError');
            },
          });
      });
    if (shell)
      // As the Mac app's preload does: the word is on <html> before any
      // page script runs.
      await page.evaluateOnNewDocument((value) => {
        const set = () => {
          if (!document.documentElement) return false;
          if (!document.documentElement.hasAttribute('data-mx-shell'))
            document.documentElement.setAttribute('data-mx-shell', value);
          return true;
        };
        if (!set()) {
          const observer = new MutationObserver(() => {
            if (set()) observer.disconnect();
          });
          observer.observe(document, { childList: true });
        }
      }, shell);
    return { page, consoleLines, requests };
  }

  /**
   * Evaluate in the page WITHOUT a user gesture (Puppeteer's own evaluate
   * runs with one, which would quietly give the page the user activation
   * that sound needs). Returns the value; throws the page's exception.
   */
  const sessions = new WeakMap();
  async function ev(page, fn, ...args) {
    let cdp = sessions.get(page);
    if (!cdp) {
      cdp = await page.createCDPSession();
      sessions.set(page, cdp);
    }
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      returnByValue: true,
      awaitPromise: true,
      userGesture: false,
    });
    if (exceptionDetails)
      throw new Error(
        exceptionDetails.exception?.description || exceptionDetails.text,
      );
    return result.value;
  }
  const state = (page) => ev(page, pageState);
  const records = (page) => ev(page, () => window.__mxqa.rec);
  async function waitFor(page, fn, timeout = 30000, ...args) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (await ev(page, fn, ...args)) return true;
      } catch {
        // A navigation in between: try again.
      }
      await sleep(50);
    }
    return false;
  }
  const waitState = (page, wantedState, timeout = 60000) =>
    waitFor(
      page,
      (s) => document.documentElement.getAttribute('data-mx-state') === s,
      timeout,
      wantedState,
    );
  /**
   * Whether <html>'s attribute `name` took `value` at any moment, read from
   * the page's own record of its changes (window.__mxqa.rec, made by a
   * MutationObserver from before the first script): a phase that lasts a
   * fraction of a second cannot be missed, however busy the page is.
   */
  const waitRecorded = (page, name, value, timeout = 30000) =>
    waitFor(
      page,
      (name, value) =>
        (window.__mxqa?.rec ?? []).some(
          ([, n, v]) => n === name && v === value,
        ),
      timeout,
      name,
      value,
    );
  const waitPlaying = (page, timeout = 15000) =>
    waitFor(
      page,
      () => {
        const video = document.querySelector('#mx-intro video');
        return Boolean(video && !video.paused && video.currentTime > 0.05);
      },
      timeout,
    );
  const seek = (page, seconds) =>
    ev(
      page,
      (s) => {
        const video = document.querySelector('#mx-intro video');
        if (video) video.currentTime = s;
      },
      seconds,
    );
  /** The app's own console lines that are not ours to judge. */
  const appNoise = (line) =>
    /Password field is not contained|\[vite\]|Download the Vue Devtools/.test(
      line,
    );
  const frameOf = (page) =>
    ev(page, () => {
      const frame = document.querySelector('#mx-intro .mx-frame');
      if (!frame) return null;
      const r = frame.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, scale: r.width / 1276 };
    });

  /** A screencast of the page (compositor frames with their times). */
  async function screencast(page, { format = 'png', quality } = {}) {
    const cdp = await page.createCDPSession();
    const frames = [];
    const origin = await ev(page, () => performance.timeOrigin);
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      frames.push({
        buffer: Buffer.from(data, 'base64'),
        pageMs: metadata.timestamp * 1000 - origin,
      });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', {
      format,
      ...(quality ? { quality } : {}),
      everyNthFrame: 1,
    });
    return {
      frames,
      // The page's time origin when the cast began (frames' pageMs count from it).
      origin,
      async stop() {
        await cdp.send('Page.stopScreencast').catch(() => {});
        await cdp.detach().catch(() => {});
        return frames;
      },
    };
  }

  const shotPath = (name) => path.join(options.shots, `${name}.png`);
  const stripPath = (name) => path.join(options.strips, `${name}.png`);
  async function shot(page, name, extra = {}) {
    const file = shotPath(name);
    await page.screenshot({ path: file, ...extra }).catch(() => {});
    return file;
  }

  /**
   * Freeze the loading page at progress p: every animation stops, each
   * layer takes its values at p (look.js), the breathing at the level
   * `env` (1 - pulse + pulse * env; 1 is at rest), the drift at its place
   * `t` seconds after the light began (0: phase 0), the glint off, the
   * side lights at their values at p and their kick's flare at rest. The
   * stage's own placement, blends and masks are what is drawn.
   */
  async function freezeAt(page, p, { env = 1, t = 0 } = {}) {
    const values = {};
    for (const layer of LOOK.layers) {
      const v = layerAt(layer, p);
      values[layer.id] = {
        opacity: v.opacity,
        transform: transformOf(v),
        breath: 1 - layer.pulse + layer.pulse * env,
        // The drift's offset as a share of one tile (direction 1 moves the
        // strip from -50 % to 0 %, direction -1 from 0 % to -50 %).
        shift: layer.drift
          ? ((((layer.drift.direction * t) / layer.drift.periodSec) % 1) + 1) %
            1
          : null,
      };
    }
    await ev(
      page,
      (values, side) => {
        const root = document.getElementById('mx-intro');
        for (const animation of root.getAnimations({ subtree: true }))
          animation.cancel();
        if (side)
          for (const outer of root.querySelectorAll('.mx-side')) {
            outer.style.visibility = '';
            outer.style.opacity = String(side.opacity);
            outer.style.transform = side.transform;
          }
        for (const flare of root.querySelectorAll('.mx-side-kick'))
          flare.style.opacity = '0';
        for (const outer of root.querySelectorAll('.mx-layer')) {
          const v = values[outer.dataset.mxLayer];
          if (!v) continue;
          outer.style.visibility = '';
          outer.style.opacity = String(v.opacity);
          if (!outer.classList.contains('mx-tile'))
            outer.style.transform = v.transform;
          const inner = outer.querySelector(':scope > .mx-breath');
          if (inner) inner.style.opacity = String(v.breath);
          const strip = outer.querySelector('.mx-drift');
          if (strip && v.shift !== null)
            strip.style.transform = `translateX(${-50 + v.shift * 50}%)`;
        }
        for (const spot of root.querySelectorAll('.mx-glint-spot'))
          spot.style.opacity = '0';
      },
      values,
      sideValues(p),
    );
    await ev(
      page,
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  }

  /**
   * A short loading page, frozen: the root as it stands at progress p. The
   * app is kept from starting (its stages would start new animations).
   */
  async function frozenPage(
    browser,
    p,
    size,
    { url = '/?intro=loading', env = 1, t = 0 } = {},
  ) {
    const { page } = await pageFor(browser, {
      ...size,
      rule: (request) =>
        new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
    });
    await page.goto(`${options.url}${url}`, { waitUntil: 'domcontentloaded' });
    await waitFor(
      page,
      () =>
        document.querySelectorAll('#mx-intro .mx-layer').length > 3 &&
        document.querySelector(
          '#mx-intro [data-mx-layer="wordmark"] svg, #mx-intro [data-mx-layer="wordmark"] img',
        ),
      20000,
    );
    await sleep(400);
    await freezeAt(page, p, { env, t });
    return page;
  }

  const results = {};

  // ── first-frame, playback, gate, reveal (one whole opening) ──────────────
  async function wholeOpening() {
    const names = ['first-frame', 'playback', 'gate', 'reveal', 'strips'];
    if (!names.some((n) => wanted(options, n))) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page, consoleLines, requests } = await pageFor(browser);
      const cast = await screencast(page, { format: 'jpeg', quality: 92 });
      const started = Date.now();
      // welcome=0: the first-run card stays away, so the app's own
      // shortcut can be tried after the reveal.
      const navigation = page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      // The first picture of the new page.
      const firstShown = await waitFor(
        page,
        () => {
          const qa = window.__mxqa;
          return qa && qa.paints.some(([name]) => name === 'first-paint');
        },
        20000,
      );
      await navigation;
      await sleep(400);
      await cast.stop();
      const posterAt = await ev(page, () => window.__mxqa.paints);
      const box = frameBox(1440, 900);
      const s = await sharp();
      const expected = await decode(
        await s(path.join(ROOT, 'public/intro/poster.webp'))
          .resize(Math.round(box.w), Math.round(box.h), { fit: 'fill' })
          .extract({
            left: Math.round(-box.x),
            top: Math.round(-box.y),
            width: 1440,
            height: 900,
          })
          .png()
          .toBuffer(),
      );
      // The first picture of this page with something in it (the frames
      // before are the empty page or the root's black).
      let first = null;
      const before = [];
      // Only the new page's own pictures count as "before" it: from its
      // first paint on (cast time). The browser's blank tab in between is
      // its own (dark grey, #121212, when the Mac is in the dark appearance).
      const newOrigin = await ev(page, () => performance.timeOrigin);
      const paintEntry = posterAt.find(([name]) => name === 'first-paint');
      const paintedFrom = paintEntry
        ? newOrigin + paintEntry[1] - cast.origin
        : null;
      let blankTab = 0;
      for (const frame of cast.frames) {
        if (frame.pageMs < 0) continue;
        const picture = await decode(frame.buffer);
        if (picture.width !== 1440) continue;
        const stats = lumaStats(picture);
        if (stats.max - stats.min < 30) {
          if (paintedFrom !== null && frame.pageMs < paintedFrom - 16)
            blankTab += 1;
          else before.push(stats);
          continue;
        }
        first = { ...frame, picture, stats };
        break;
      }
      // Black, or the browser's empty white page before the first paint;
      // never anything else (no flash of the app, no grey).
      const blackBefore = before.every(
        (stats) => stats.max <= 8 || stats.min >= 250,
      );
      if (wanted(options, 'first-frame')) {
        if (!firstShown || !first)
          check('first-frame: a first picture', false, { posterAt });
        else {
          const diff = difference(
            await quarter(first.picture),
            await quarter(expected),
          );
          fs.writeFileSync(shotPath('first-frame'), first.buffer);
          check(
            'first-frame: the first picture is frame 0 (poster; compared at 1/4 size)',
            diff.mean <= 2 && diff.over40 <= 0.1,
            {
              ...diff,
              atMs: round(first.pageMs, 0),
            },
          );
          check(
            "first-frame: nothing but black before it (from the page's first paint on)",
            blackBefore,
            {
              frames: before.length,
              means: before.map((stats) => round(stats.mean, 1)),
              blankTabBeforePaint: blankTab,
            },
          );
          const paint = posterAt.find(([name]) => name === 'first-paint');
          info(
            'first-frame: first paint (ms after navigation)',
            round(paint?.[1], 0),
          );
          check(
            'first-frame: frame 0 on screen within 1 s of navigation',
            first.pageMs <= 1000,
            {
              ms: round(first.pageMs, 0),
            },
          );
        }
      }
      if (!(await waitPlaying(page))) {
        check('playback: the video plays', false, await state(page));
        return;
      }
      const playingAt = await ev(page, () => window.__mxqa.playingAt);
      info(
        'first-frame: video playing (ms after navigation)',
        round(playingAt, 0),
      );
      // The whole video, then the loading page, the finale and the reveal.
      await waitFor(
        page,
        (t) => {
          const v = window.__mxqa.video;
          return !v || !v.isConnected || v.currentTime >= t;
        },
        40000,
        LOOK.takeoverAt - 0.6,
      );
      const qualityNearEnd = await ev(page, () => window.__mxqa.quality?.());
      const takeoverOk = await waitState(page, 'logo', 10000);
      const atTakeover = await ev(page, () => ({
        quality: window.__mxqa.quality?.(),
        frames: window.__mxqa.frames.length,
      }));
      await waitFor(page, () => !window.__mxqa.video?.isConnected, 5000);
      const finale = await waitState(page, 'finale', 60000);
      const finaleCast = finale
        ? await screencast(page, { format: 'jpeg', quality: 90 })
        : null;
      await waitFor(page, () => !document.getElementById('mx-intro'), 8000);
      await sleep(300);
      const finaleFrames = finaleCast ? await finaleCast.stop() : [];
      await waitState(page, 'done', 15000);
      const end = await state(page);
      const frames = await ev(page, () => window.__mxqa.frames);
      const rec = await records(page);
      const webgl = await ev(page, () => window.__mxqa.webgl);
      const resources = await ev(page, () =>
        performance
          .getEntriesByType('resource')
          .map((entry) => [entry.name, entry.startTime]),
      );
      results.wholeRec = rec;
      // playback
      if (wanted(options, 'playback')) {
        const last = frames.at(-1);
        const presented = last ? last[2] - frames[0][2] + 1 : 0;
        const quality = atTakeover.quality ?? qualityNearEnd;
        check(
          'playback: dropped frames up to the takeover (target 0, at most 2)',
          Boolean(quality) && quality.dropped <= 2,
          quality,
        );
        check(
          'playback: every frame presented (frame callback, of 746)',
          presented >= 744,
          { presented, lastMediaTime: last && round(last[1], 3) },
        );
        // Between presented frames once the video plays: their presentation
        // times, shared out over the frames presented in between (a late
        // callback misses frames that were on screen all the same). Frame 0
        // stands while paused before play; that wait is not a gap.
        const moving = frames.filter((f) => f[1] > 0.001);
        const p0 = moving[0]?.[4] ?? 0;
        let gap = 0;
        let callbackGap = 0;
        for (
          let i = 1;
          i < moving.length && moving[i][4] - p0 <= 1000;
          i += 1
        ) {
          const presented = Math.max(1, moving[i][2] - moving[i - 1][2]);
          gap = Math.max(gap, (moving[i][4] - moving[i - 1][4]) / presented);
          callbackGap = Math.max(callbackGap, moving[i][0] - moving[i - 1][0]);
        }
        info(
          'playback: longest gap between presented frames in the first second (ms)',
          round(gap, 1),
        );
        info(
          'playback: longest gap between frame callbacks in the first second (ms; a late callback, not the picture)',
          round(callbackGap, 1),
        );
        info(
          'playback: frame 0 held after "playing" until the next frame (ms)',
          round(p0 - playingAt, 1),
        );
        if (gap > 100)
          info('playback: FINDING — a start hitch over 100 ms', round(gap, 1));
        let lateGap = 0;
        for (let i = 1; i < frames.length; i += 1)
          if (frames[i][1] < LOOK.takeoverAt)
            lateGap = Math.max(lateGap, frames[i][0] - frames[i - 1][0]);
        info(
          'playback: longest gap between frame callbacks before the takeover (ms)',
          round(lateGap, 1),
        );
      }
      // gate
      const takeoverAt = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'logo',
      )?.[0];
      if (wanted(options, 'gate')) {
        // What the engine asks for when the 3D view is made (its workers,
        // assets and third-party files under /cesium/): the start the gate
        // holds. Its code itself (the dev server's module, the built page's
        // deferred Cesium.js) may load during the video; it is reported.
        const cesium = resources.filter(([name]) =>
          /\/cesium\/(Workers|Assets|ThirdParty)\//.test(name),
        );
        const code = resources.filter(
          ([name]) =>
            /cesium/i.test(name) &&
            !/\.css(\?|$)/.test(name) &&
            !/\/cesium\/(Workers|Assets|ThirdParty|Widgets)\//.test(name),
        );
        info('gate: requests seen (resource timings)', resources.length);
        info(
          "gate: the engine's code requested at (ms after navigation; before the takeover is allowed)",
          round(code[0]?.[1], 0),
        );
        const before = cesium.filter(([, t]) => t < takeoverAt);
        const gateOpen = timeline(rec, 'data-mx-gate').find(
          ([, v]) => v === 'open',
        )?.[0];
        check(
          'gate: no Cesium request before the takeover',
          takeoverOk && before.length === 0,
          {
            before: before.length,
            firstCesiumMs: round(cesium[0]?.[1], 0),
            takeoverMs: round(takeoverAt, 0),
          },
        );
        check(
          'gate: no WebGL context before the takeover, one right after it',
          webgl !== null && webgl > takeoverAt && webgl - takeoverAt < 15000,
          {
            webglMs: round(webgl, 0),
            afterTakeoverMs: round(webgl - takeoverAt, 0),
          },
        );
        check(
          'gate: opened just after the takeover',
          gateOpen !== undefined &&
            gateOpen - takeoverAt >= 0 &&
            gateOpen - takeoverAt < 400,
          { ms: round(gateOpen - takeoverAt, 0) },
        );
        check(
          "gate: the engine's start comes after the takeover (its first request, ms after it)",
          cesium.length > 0 && cesium[0][1] >= takeoverAt,
          { ms: round(cesium[0]?.[1] - takeoverAt, 0), files: cesium.length },
        );
      }
      // (c) the finale and the reveal, 20 pictures per second.
      if (wanted(options, 'strips') && finaleFrames.length) {
        const picked = [];
        let next = finaleFrames[0].pageMs;
        for (const frame of finaleFrames)
          if (frame.pageMs >= next) {
            picked.push({
              buffer: frame.buffer,
              label: `${round(frame.pageMs - finaleFrames[0].pageMs, 0)} ms`,
            });
            next += 50;
          }
        await contactSheet(picked, stripPath('c-web-finale-reveal'), {
          columns: 8,
          width: 300,
        });
      }
      // reveal
      if (wanted(options, 'reveal')) {
        let white = null;
        let whiteCount = 0;
        for (const frame of finaleFrames) {
          const stats = lumaStats(await decode(frame.buffer));
          if (stats.min >= 250) {
            whiteCount += 1;
            white ??= frame;
          }
        }
        check('reveal: white covers the whole window', Boolean(white), {
          frames: finaleFrames.length,
          white: whiteCount,
        });

        check(
          'reveal: the root is gone, no intro element left',
          !end.root && end.introNodes === 0,
          end,
        );
        check(
          'reveal: #loading-screen is hidden',
          end.loaderHidden === true && end.loaderVisibility === 'hidden',
        );
        check('reveal: the app is not inert any more', end.inert === false, {
          inert: end.inert,
        });
        // The song plays on after the reveal (SPEC 17.1 point 3): nothing
        // but the song sounds; Escape ends it, and then nothing is left.
        const sounding = await ev(page, () =>
          window.__mxqa.elements
            .filter((el) => !el.paused)
            .map((el) => `${el.localName} ${el.getAttribute('src') ?? ''}`),
        );
        check(
          'reveal: after the reveal nothing sounds but the song (it plays on)',
          !end.video &&
            sounding.length <= 1 &&
            sounding.every((s) => /^audio .*loading\.mp3/.test(s)),
          { video: end.video, sounding },
        );
        await page.keyboard.press('Escape');
        const silent = await waitFor(
          page,
          () =>
            window.__mxqa.elements.every(
              (el) => el.paused && !el.getAttribute('src'),
            ) && window.__mxqa.contexts.every((c) => c.state === 'closed'),
          1500,
        );
        const left = await state(page);
        check(
          "reveal: Escape ends the song's tail: no media element playing or holding its file, no AudioContext running",
          silent,
          {
            playing: left.playing,
            withSource: left.withSource,
            contexts: left.contexts,
          },
        );
        await page.keyboard.press('Slash');
        await sleep(300);
        const focus = await ev(page, () => ({
          tag: document.activeElement?.localName,
          type: document.activeElement?.getAttribute('type'),
        }));
        check(
          'reveal: a key reaches the app (/ focuses the search)',
          focus.tag === 'input',
          focus,
        );
        await shot(page, 'reveal-app');
        const errors = consoleLines.filter(
          (line) => !appNoise(line) && !/intro\.mp4/.test(line),
        );
        check(
          'reveal: console clean from navigation to the app',
          errors.length === 0,
          errors.slice(0, 6),
        );
        info('reveal: requests', requests.length);
        info('reveal: total seconds', round((Date.now() - started) / 1000, 1));
      }
    } finally {
      await browser.close();
    }
  }

  // ── takeover, crossfade, strip (a) ───────────────────────────────────────
  async function takeoverRun(host = 'web') {
    const names = ['takeover', 'crossfade', 'strips'];
    if (!names.some((n) => wanted(options, n))) return;
    if (
      host === 'overlay' &&
      !wanted(options, 'strips') &&
      !wanted(options, 'overlay')
    )
      return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      const address =
        host === 'web'
          ? `${options.url}/?intro=film`
          : `${options.url}/dev/intro-shell/?timeline=normal`;
      await page.goto(address, { waitUntil: 'domcontentloaded' });
      if (!(await waitPlaying(page))) {
        check(`takeover (${host}): the video plays`, false, await state(page));
        return;
      }
      await seek(page, 21.4);
      await waitFor(
        page,
        () =>
          (window.__mxqa.video?.currentTime ?? 0) >= 21.7 &&
          window.__mxqa.video.currentTime < 22.5,
        10000,
      );
      const box = await frameOf(page);
      const cast = await screencast(page, { format: 'png' });
      // Until 26.5 s of the sequence (the video is gone after 24.87 s).
      await waitFor(
        page,
        () => {
          const qa = window.__mxqa;
          const last = qa.frames.at(-1);
          return last && last[1] + (performance.now() - last[3]) / 1000 >= 26.6;
        },
        15000,
      );
      const frames = await cast.stop();
      const log = (await ev(page, () => window.__mxqa.frames)).map(
        ([at, mediaTime]) => [at, mediaTime],
      );
      const rec = await records(page);
      const rect = letteringRect(box, 1);
      const samples = [];
      for (const frame of frames) {
        const t = mediaTimeAt(log, frame.pageMs);
        if (t === null || t < 21.8 || t > 26.6) continue;
        const picture = await decode(frame.buffer);
        samples.push({ t, luma: meanLuma(picture, rect), frame, picture });
      }
      const near = (t) =>
        samples.reduce(
          (best, s) =>
            !best || Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best,
          null,
        );
      const label = host === 'web' ? 'takeover' : 'overlay takeover';
      if (
        wanted(options, 'takeover') &&
        (host === 'web' || wanted(options, 'overlay'))
      ) {
        const grid = [];
        for (let t = 23.0; t <= 26.0001; t += 0.1) grid.push(near(round(t, 1)));
        const base = grid[0]?.luma ?? 0;
        const lowest = Math.min(...grid.map((s) => s.luma));
        info(
          `${label}: lettering brightness every 100 ms from 23.0 s`,
          grid.map((s) => round(s.luma, 1)),
        );
        check(
          `${label}: the lettering's brightness never dips (23.0 to 26.0 s)`,
          lowest >= base * 0.95,
          {
            at23: round(base, 2),
            lowest: round(lowest, 2),
          },
        );
        // The noise: the video's own change over the same time while the
        // lettering stands (it pushes in very slowly).
        const early = near(
          CROSS_START - 0.03 - (TAKEOVER_END - CROSS_START + 0.03),
        );
        const before = near(CROSS_START - 0.03);
        const after = samples.filter((s) => s.t <= TAKEOVER_END + 0.012).at(-1);
        if (early && before && after) {
          const region = letteringRect(box, 1, 60);
          const noise = difference(early.picture, before.picture, region);
          const diff = difference(before.picture, after.picture, region);
          check(
            `${label}: the picture before and after the cross-fade differs by no more than noise`,
            diff.mean <= Math.max(1, 1.5 * noise.mean) &&
              diff.over40 <= Math.max(0.1, 1.5 * noise.over40),
            {
              before: round(before.t, 3),
              after: round(after.t, 3),
              ...diff,
              noise,
            },
          );
          fs.writeFileSync(
            shotPath(`${host}-takeover-before`),
            before.frame.buffer,
          );
          fs.writeFileSync(
            shotPath(`${host}-takeover-after`),
            after.frame.buffer,
          );
        }
      }
      if (
        wanted(options, 'crossfade') &&
        (host === 'web' || wanted(options, 'overlay'))
      ) {
        const span = samples.filter((s) => s.t >= 23.4 && s.t <= 24.2);
        let step = 0;
        for (let i = 1; i < span.length; i += 1)
          step = Math.max(step, Math.abs(span[i].luma - span[i - 1].luma));
        const takeoverMs = timeline(rec, 'data-mx-state').find(
          ([, v]) => v === 'logo',
        )?.[0];
        check(
          `${host === 'web' ? 'crossfade' : 'overlay crossfade'}: no step in the lettering's brightness from 23.4 to 24.2 s (every frame)`,
          span.length >= 15 && step <= 1.5,
          {
            frames: span.length,
            largestStep: round(step, 3),
          },
        );
        info(
          `${host === 'web' ? 'crossfade' : 'overlay crossfade'}: takeover at media time`,
          round(mediaTimeAt(log, takeoverMs), 3),
        );
      }
      if (wanted(options, 'strips')) {
        const items = [];
        for (let t = 21.9; t <= 25.4; t += 0.1) {
          const s = near(round(t, 1));
          if (s)
            items.push({ buffer: s.frame.buffer, label: `${round(s.t, 2)} s` });
        }
        await contactSheet(items, stripPath(`a-${host}-takeover`), {
          columns: 6,
          width: 360,
        });
      }
    } finally {
      await browser.close();
    }
  }

  // ── progress, breathing (no song), evenness ──────────────────────────────
  async function progressRun() {
    const names = ['progress', 'breathing', 'evenness'];
    if (!names.some((n) => wanted(options, n))) return;
    // The browser's default policy: the song is refused, so nothing breathes
    // and the light is a function of progress alone.
    const browser = await browserFor({ sound: false });
    try {
      const { page, consoleLines } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      if (!(await waitPlaying(page))) {
        check('progress: the video plays', false, await state(page));
        return;
      }
      await seek(page, 22.6);
      await waitState(page, 'logo', 10000);
      const box = await frameOf(page);
      const cast = await screencast(page, { format: 'jpeg', quality: 95 });
      const samples = [];
      const sampler = setInterval(async () => {
        try {
          samples.push(
            await ev(page, () => {
              const bloom = document.querySelector(
                '#mx-intro [data-mx-layer="bloom"]',
              );
              return {
                t: performance.now(),
                bloom: bloom ? Number(getComputedStyle(bloom).opacity) : null,
                breathing: document
                  .getAnimations()
                  .filter(
                    (a) =>
                      a.playState === 'running' &&
                      a.effect?.target?.classList?.contains('mx-breath'),
                  ).length,
              };
            }),
          );
        } catch {
          // The page moved on.
        }
      }, 100);
      await waitState(page, 'finale', 60000);
      clearInterval(sampler);
      const frames = await cast.stop();
      const rec = await records(page);
      const progress = timeline(rec, 'data-mx-progress').map(([t, v]) => [
        t,
        Number(v),
      ]);
      const boot = timeline(rec, 'data-mx-boot');
      const takeoverMs = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'logo',
      )?.[0];
      const settledMs = boot.find(([, v]) => v === 'settled')?.[0];
      const oneAt = progress.find(([, v]) => v >= 1)?.[0];
      if (wanted(options, 'progress')) {
        check(
          'progress: data-mx-progress never goes down',
          neverDown(progress.map(([, v]) => v)),
          progress.map(([t, v]) => [round(t - takeoverMs, 0), v]),
        );
        const changed = boot.filter(([t]) =>
          progress.some(([pt]) => pt >= t - 1 && pt <= t + 80),
        );
        check(
          'progress: it changes with the stages',
          changed.length >= boot.length - 2,
          {
            stages: boot.map(([t, v]) => `${v}@${round(t - takeoverMs, 0)}`),
            changedWith: changed.length,
          },
        );
        check(
          'progress: it reaches 1 only when the app has settled',
          oneAt !== undefined &&
            settledMs !== undefined &&
            oneAt >= settledMs - 1,
          {
            oneMs: round(oneAt - takeoverMs, 0),
            settledMs: round(settledMs - takeoverMs, 0),
          },
        );
        // The light around the lettering at each stage (+ 400 ms), from the
        // screencast: it grows.
        const glow = {
          x: box.x + 40 * box.scale,
          y: box.y + 200 * box.scale,
          w: 1196 * box.scale,
          h: 320 * box.scale,
        };
        const at = async (t) => {
          let best = null;
          for (const frame of frames)
            if (!best || Math.abs(frame.pageMs - t) < Math.abs(best.pageMs - t))
              best = frame;
          return best ? meanLuma(await decode(best.buffer), glow) : null;
        };
        const ladder = [];
        for (const [t, stage] of boot)
          ladder.push([stage, round(await at(t + 400), 2)]);
        const finaleMs = timeline(rec, 'data-mx-state').find(
          ([, v]) => v === 'finale',
        )?.[0];
        const peak = await at(finaleMs - 30);
        ladder.push(['peak', round(peak, 2)]);
        info(
          'progress: light around the lettering at each stage (+0.4 s)',
          ladder,
        );
        const values = ladder.map(([, v]) => v).filter(Number.isFinite);
        let grows = true;
        for (let i = 1; i < values.length; i += 1)
          if (values[i] < values[i - 1] * 0.97) grows = false;
        check(
          'progress: the light grows from stage to stage',
          grows && values.at(-1) > values[0] * 1.5,
          ladder,
        );
        // Its peak: the brightest moment of the loading page is at p >= 0.9.
        let brightest = null;
        for (const frame of frames) {
          if (frame.pageMs > finaleMs) continue;
          const l = meanLuma(await decode(frame.buffer), glow);
          if (!brightest || l > brightest.l) brightest = { l, t: frame.pageMs };
        }
        const pAt = progress.filter(([t]) => t <= brightest.t).at(-1)?.[1];
        check(
          'progress: the peak lies between progress 0.9 and 1',
          pAt >= 0.9,
          {
            brightestMs: round(brightest.t - takeoverMs, 0),
            progressTarget: pAt,
          },
        );
      }
      if (wanted(options, 'breathing')) {
        const loading = samples.filter((s) => s.t > takeoverMs + 800);
        check(
          'breathing: no breathing animation while no song can be heard',
          loading.length > 5 && loading.every((s) => s.breathing === 0),
          {
            samples: loading.length,
            most: Math.max(0, ...loading.map((s) => s.breathing)),
          },
        );
      }
      if (wanted(options, 'evenness')) {
        // The shown progress from the bloom's opacity (strictly rising in p).
        const bloom = LOOK.layers.find((l) => l.id === 'bloom');
        const invert = (o) => {
          const curve = bloom.opacity;
          for (let i = 1; i < curve.length; i += 1) {
            const [p0, v0] = curve[i - 1];
            const [p1, v1] = curve[i];
            if (o <= v1)
              return p0 + ((p1 - p0) * (o - v0)) / Math.max(1e-9, v1 - v0);
          }
          return 1;
        };
        // The light begins 0.3 s after the takeover, inside the lettering's
        // fade (SPEC 13.1 point 4; the sequence's own times).
        const lightAt =
          takeoverMs + Math.min(TIMES.lightMs, LOOK.wordmark.fadeInMs || 700);
        const begin = lightAt;
        const table = samples
          .filter((s) => s.bloom !== null && s.t >= lightAt - 50)
          .map((s) => [
            round((s.t - takeoverMs) / 1000, 1),
            round(invert(s.bloom), 3),
          ]);
        const rows = [];
        for (let t = 0.5; t <= 4.2; t += 0.5) {
          const row = table.find(([x]) => x >= t);
          if (row) rows.push(row);
        }
        info(
          'evenness: shown progress against seconds after the takeover',
          rows,
        );
        // The ceiling: 0.9 * (t - light) / T until the band, T = the rest
        // of the 4 s minimum after the light began (3.7 s here).
        const span = 4000 - (lightAt - takeoverMs);
        const over = table.filter(([x, p]) => {
          const t = x * 1000 - (begin - takeoverMs);
          const band = 0.85 * span;
          return t < band && p > (0.9 * t) / span + 0.03;
        });
        check(
          'evenness: the light never runs ahead of the even ceiling',
          over.length === 0,
          over.slice(0, 5),
        );
        const mid = table.find(([x]) => x >= 2.0);
        info('evenness: progress 2.0 s after the takeover', mid);
      }
      const errors = consoleLines.filter((line) => !appNoise(line));
      if (wanted(options, 'progress'))
        check(
          'progress: console clean',
          errors.length === 0,
          errors.slice(0, 5),
        );
    } finally {
      await browser.close();
    }
  }

  // ── skip, early-escape ───────────────────────────────────────────────────
  async function skipRun() {
    if (wanted(options, 'skip')) {
      const browser = await browserFor({ sound: true });
      try {
        const { page, consoleLines } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        await sleep(1500);
        for (const key of ['Space', 'Enter', 'KeyH', 'Digit1', 'Slash', 'KeyC'])
          await page.keyboard.press(key);
        await page.mouse.click(720, 450);
        await page.mouse.click(100, 800);
        await sleep(300);
        const still = await state(page);
        check(
          'skip: other keys and clicks do nothing',
          still.state === 'video' && still.video && !still.video.paused,
          still.video,
        );
        const before = Date.now();
        await page.keyboard.press('Escape');
        const logo = await waitState(page, 'logo', 2000);
        const ms = Date.now() - before;
        // The gate opens once the logo is painted (two frames).
        await waitFor(
          page,
          () =>
            document.documentElement.getAttribute('data-mx-gate') === 'open',
          600,
        );
        const after = await state(page);
        check(
          'skip: Escape during the video shows the logo within 0.4 s',
          logo && ms <= 450,
          { ms },
        );
        check(
          'skip: the video is let go, the gate is open',
          !after.video && after.gate === 'open',
          { video: after.video, gate: after.gate },
        );
        // The light begins 0.3 s after the takeover, while the lettering
        // still fades in (SPEC 13.1 point 4), from the page's own record.
        await waitState(page, 'loading', 3000);
        const states = timeline(await records(page), 'data-mx-state');
        const logoAt = states.find(([, v]) => v === 'logo')?.[0];
        const lightAt = states.find(([, v]) => v === 'loading')?.[0];
        const lightMs =
          Number.isFinite(logoAt) && Number.isFinite(lightAt)
            ? round(lightAt - logoAt, 0)
            : null;
        check(
          'skip: the light begins about 0.3 s after the takeover (with the lettering fade, not after it)',
          lightMs !== null && lightMs >= 250 && lightMs <= 450,
          { lightMs },
        );
        // The song starts; a second Escape silences it for good.
        const songOn = await waitFor(
          page,
          () =>
            window.__mxqa.elements.some(
              (el) => el.localName === 'audio' && !el.paused,
            ),
          6000,
        );
        check('skip: the song begins after the skip', songOn);
        // A second press right after the skip is the same gesture (SPEC
        // 11.10 point 58): the song goes on.
        const early = Date.now() - before;
        if (early < 900) {
          await page.keyboard.press('Escape');
          await sleep(400);
          const playingStill = await ev(
            page,
            () =>
              window.__mxqa.elements.filter(
                (el) => el.localName === 'audio' && !el.paused,
              ).length,
          );
          check(
            'skip: an Escape within a second of the skip keeps the song',
            playingStill === 1,
            { pressedMsAfterSkip: early, playing: playingStill },
          );
        } else info('skip: the song began only after a second', { early });
        await sleep(Math.max(0, before + 1400 - Date.now()));
        await page.keyboard.press('Escape');
        const silenced = await waitFor(
          page,
          () =>
            window.__mxqa.elements
              .filter((el) => el.localName === 'audio')
              .every((el) => el.paused || !el.getAttribute('src')),
          1500,
        );
        check(
          'skip: Escape on the loading page silences the song (0.3 s)',
          silenced,
        );
        await page.keyboard.press('KeyA');
        await page.mouse.click(720, 450);
        await sleep(600);
        const quiet = await ev(
          page,
          () =>
            window.__mxqa.elements.filter(
              (el) => el.localName === 'audio' && !el.paused,
            ).length,
        );
        check('skip: and it stays off', quiet === 0, { playing: quiet });
        const done = await waitState(page, 'done', 60000);
        const end = await state(page);
        check(
          'skip: the app is reached',
          done && end.loaderHidden === true && !end.root,
          end,
        );
        const errors = consoleLines.filter(
          (line) => !appNoise(line) && !/intro\.mp4/.test(line),
        );
        check('skip: console clean', errors.length === 0, errors.slice(0, 5));
      } finally {
        await browser.close();
      }
    }
    if (wanted(options, 'early-escape')) {
      const browser = await browserFor({ sound: true });
      try {
        // The host comes 1.5 s late, so the press surely comes before it
        // runs (flags.js holds the press for it).
        const { page, consoleLines } = await pageFor(browser, {
          rule: (request) =>
            new URL(request.url()).pathname === '/src/intro/hosts/page.js'
              ? { delayMs: 1500 }
              : null,
        });
        const navigation = page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        await waitFor(
          page,
          () => performance.now() >= 300 && Boolean(document.documentElement),
          10000,
        );
        const pressedAt = await ev(page, () => performance.now());
        const aliveAtPress = await ev(page, () =>
          document.documentElement.hasAttribute('data-mx-alive'),
        );
        await page.keyboard.press('Escape');
        info(
          'early-escape: Escape pressed at (ms after navigation)',
          round(pressedAt, 0),
        );
        await navigation;
        const logo = await waitState(page, 'logo', 10000);
        const rec = await records(page);
        check(
          'early-escape: Escape 300 ms after navigation skips the video',
          logo && !aliveAtPress,
          { aliveAtPress, states: timeline(rec, 'data-mx-state') },
        );
        const done = await waitState(page, 'done', 60000);
        const end = await state(page);
        check(
          'early-escape: the app loads',
          done && end.loaderHidden === true && !end.root,
          { state: end.state, loaderHidden: end.loaderHidden },
        );
        const errors = consoleLines.filter(
          (line) => !appNoise(line) && !/intro\.mp4/.test(line),
        );
        check(
          'early-escape: console clean',
          errors.length === 0,
          errors.slice(0, 5),
        );
      } finally {
        await browser.close();
      }
    }
  }

  // ── reload, ?intro=loading, ?intro=full, ?intro=film ─────────────────────
  /** The opening's picture is over (its song may play on: SPEC 17.1 point 3). */
  const pictureGone = (page, ms) =>
    waitFor(page, () => !document.getElementById('mx-intro'), ms);
  async function reloadRun() {
    if (!wanted(options, 'reload') && !wanted(options, 'strips')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page, consoleLines, requests } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await page.keyboard.press('Escape');
      await pictureGone(page, 60000);
      // The app writes the view into the address, and a link that carries
      // a view gets the short page by itself (SPEC 11.9 point 50): a new
      // load of the bare address in the same tab shows that the
      // once-per-tab mark is what makes it short.
      const addressAfter = await ev(page, () => location.href);
      await page.goto(`${options.url}/?intro=1`, {
        waitUntil: 'domcontentloaded',
      });
      const bare = await ev(page, () => ({
        mode: document.documentElement.getAttribute('data-mx-intro'),
        address: location.href,
      }));
      if (wanted(options, 'reload'))
        check(
          'reload: the bare address again in the same tab is the short page (the once-per-tab mark)',
          bare.mode === 'loading',
          { ...bare, addressAfterFirst: addressAfter },
        );
      await pictureGone(page, 60000);
      requests.length = 0;
      const t0 = Date.now();
      await page.reload({ waitUntil: 'domcontentloaded' });
      const mode = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-intro'),
      );
      // Every frame of the short page, to count white ones (a white finale
      // here must fail, as the judges' planted one did not: SPEC 13.1
      // point 11f).
      const reloadCast = await screencast(page, {
        format: 'jpeg',
        quality: 80,
      });
      const stripFrames = [];
      // Keys are held back from the app while the root shows.
      await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-boot') === 'ready' ||
          document.documentElement.getAttribute('data-mx-boot') === 'uncovered',
        30000,
      );
      const underCover = await state(page);
      if (underCover.root) {
        await page.keyboard.press('Slash');
        await sleep(200);
      }
      const held = await ev(page, () => document.activeElement?.localName);
      // Three moments of the short page, 0.4 s apart, labelled with the
      // time since the reload and where the light was heading.
      for (let i = 0; i < 3; i += 1) {
        if (
          !(await ev(page, () => Boolean(document.getElementById('mx-intro'))))
        )
          break;
        const buffer = await page.screenshot();
        const heading = await ev(page, () =>
          document.documentElement.getAttribute('data-mx-progress'),
        );
        stripFrames.push({
          buffer,
          label: `${round((Date.now() - t0) / 1000, 1)} s after the reload, heading ${heading}`,
        });
        await sleep(400);
      }
      // The short page's picture ends with the app; its song plays on
      // (SPEC 17.2 point 7), so the end of the picture is what counts.
      const done = await pictureGone(page, 60000);
      const seconds = (Date.now() - t0) / 1000;
      const songOn = await songPlaying(page);
      const castFrames = await reloadCast.stop();
      let whiteFrames = 0;
      for (const frame of castFrames)
        if (lumaStats(await decode(frame.buffer)).min >= 250) whiteFrames += 1;
      const rec = await records(page);
      const end = await state(page);
      const ending = timeline(rec, 'data-mx-state').map(([, v]) => v);
      if (wanted(options, 'reload')) {
        check('reload: the short loading page', mode === 'loading', { mode });
        check(
          'reload: no video and nothing of the film asked for; the song is (SPEC 17.2 point 7)',
          !requests.some((u) => /\.mp4(\?|$)|poster\.webp/.test(u)) &&
            requests.some((u) => /loading\.mp3(\?|$)/.test(u)),
          {
            media: requests.filter((u) => /\.(mp4|mp3|webp)/.test(u)),
            plays: end.plays,
          },
        );
        check(
          'reload: the short page started the song and it plays on after the page has gone',
          end.plays > 0 && songOn === true && !end.root,
          { plays: end.plays, songOn, root: end.root },
        );
        check(
          'reload: no white finale (a plain fade: no white frame)',
          !ending.includes('video') &&
            done &&
            castFrames.length > 10 &&
            whiteFrames === 0,
          { ending, frames: castFrames.length, white: whiteFrames },
        );
        check('reload: no minimum time (ends with the app)', seconds < 12, {
          seconds: round(seconds, 1),
        });
        // Only a key pressed while the root was shown proves anything.
        check(
          'reload: keys are held back from the app under the cover',
          underCover.root === true && held !== 'input',
          { held, rootShown: underCover.root },
        );
        check(
          'reload: the app afterwards',
          end.loaderHidden === true && !end.root,
        );
      }
      if (wanted(options, 'strips'))
        await contactSheet(stripFrames, stripPath('d-web-short-loading'), {
          columns: 3,
          width: 480,
        });
      // ?intro=loading, ?intro=full (the splash: SPEC 17.2 point 5) and
      // ?intro=film on a fresh tab: the film, and anything of it asked
      // for, only with ?intro=film.
      for (const [query, expected, film] of [
        ['?intro=loading', 'loading', false],
        ['?intro=full', 'full', false],
        ['?intro=film', 'full', true],
      ]) {
        const p2 = await browser.newPage();
        await p2.setViewport({ width: 1024, height: 640 });
        await p2.evaluateOnNewDocument(instrument, {});
        const asked = [];
        p2.on('request', (request) => asked.push(request.url()));
        await p2.goto(`${options.url}/${query}`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(1500);
        const got = await ev(p2, () =>
          document.documentElement.getAttribute('data-mx-intro'),
        );
        const videoThere = await ev(p2, () =>
          Boolean(document.querySelector('#mx-intro video')),
        );
        const filmAsked = asked.some((u) => /intro\.mp4|poster\.webp/.test(u));
        if (wanted(options, 'reload'))
          check(
            `reload: ${query} gives ${expected}, ${film ? 'with' : 'without'} the film`,
            got === expected && videoThere === film && filmAsked === film,
            { got, videoThere, filmAsked },
          );
        await p2.close();
      }
      const errors = consoleLines.filter(
        (line) => !appNoise(line) && !/intro\.mp4/.test(line),
      );
      if (wanted(options, 'reload'))
        check('reload: console clean', errors.length === 0, errors.slice(0, 5));
    } finally {
      await browser.close();
    }
  }

  // ── off ──────────────────────────────────────────────────────────────────
  async function offRun() {
    if (!wanted(options, 'off')) return;
    const browser = await browserFor({ sound: true });
    try {
      for (const query of ['', '?intro=0', '?embed=1', '?welcome=0']) {
        const { page, consoleLines, requests } = await pageFor(browser);
        await page.goto(`${options.url}/${query}`, {
          waitUntil: 'domcontentloaded',
        });
        const early = await state(page);
        await waitFor(
          page,
          () =>
            document
              .getElementById('loading-screen')
              ?.classList.contains('hidden'),
          60000,
        );
        await sleep(500);
        const end = await state(page);
        const intro = requests.filter((u) =>
          /\/intro\/|\/brand\/|src\/intro\//.test(u),
        );
        const label = `off ${query || '(plain automation)'}`;
        check(
          `${label}: no root, the DOM is today's`,
          early.intro === 'off' &&
            !early.root &&
            end.introNodes === 0 &&
            JSON.stringify(end.htmlChildren) === '["head","body"]',
          { intro: early.intro, children: end.htmlChildren },
        );
        // The opening's pictures and media live under /intro/ and /brand/
        // (the app's own pictures are not the opening's business).
        const media = requests.filter((u) =>
          /^\/intro\/(?!flags\.js)|^\/brand\//.test(new URL(u).pathname),
        );
        check(
          `${label}: no request for the opening's pictures or media, play() never called`,
          media.length === 0 && end.plays === 0,
          { media, plays: end.plays },
        );
        check(
          `${label}: of the intro only flags.js, intro.css, page.js (and main.js's gate and report)`,
          intro.every((u) =>
            /intro\/flags\.js|src\/intro\/intro\.css|src\/intro\/hosts\/page\.js|src\/intro\/gate\.js|src\/intro\/bootReport\.js/.test(
              u,
            ),
          ),
          intro.map((u) => new URL(u).pathname),
        );
        const errors = consoleLines.filter((line) => !appNoise(line));
        check(
          `${label}: console clean`,
          errors.length === 0,
          errors.slice(0, 5),
        );
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }

  // ── missing media ────────────────────────────────────────────────────────
  async function missingRun() {
    if (!wanted(options, 'missing-media')) return;
    for (const [what, pattern] of [
      ['the video', /\/intro\/media\/intro\.mp4/],
      ['the song', /\/intro\/media\/loading\.mp3/],
    ]) {
      const browser = await browserFor({ sound: true });
      try {
        let answered = 0;
        const { page, consoleLines } = await pageFor(browser, {
          rule: (request) => {
            if (pattern.test(request.url())) {
              answered += 1;
              return { status: 404, body: 'missing' };
            }
            return null;
          },
        });
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        if (what === 'the song') {
          await waitPlaying(page);
          await page.keyboard.press('Escape');
        }
        // From the page's record of its states, not by polling: the logo
        // lasts about 0.6 s and a busy page answers late (SPEC 12.9 point 4).
        const logo = await waitRecorded(page, 'data-mx-state', 'logo', 8000);
        const done = await waitRecorded(page, 'data-mx-state', 'done', 60000);
        const rec = await records(page);
        const end = await state(page);
        const states = timeline(rec, 'data-mx-state').map(([, v]) => v);
        check(
          `missing-media: without ${what} the app is reached`,
          logo &&
            done &&
            states.indexOf('logo') >= 0 &&
            states.indexOf('logo') < states.indexOf('done') &&
            end.loaderHidden === true &&
            !end.root,
          { states },
        );
        const errors = consoleLines.filter(
          (line) =>
            !appNoise(line) &&
            !/Failed to load resource: the server responded with a status of 404/.test(
              line,
            ),
        );
        check(
          `missing-media: without ${what} the console has only the 404s`,
          errors.length === 0 && answered > 0,
          { answered, errors: errors.slice(0, 5) },
        );
      } finally {
        await browser.close();
      }
    }
  }

  // ── sound refused ────────────────────────────────────────────────────────
  async function soundRefusedRun() {
    if (!wanted(options, 'sound-refused')) return;
    {
      const browser = await browserFor({ sound: false });
      try {
        const { page, consoleLines } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        const playing = await waitPlaying(page);
        const s1 = await state(page);
        check(
          'sound-refused: the video plays muted',
          playing && s1.video?.muted === true && !s1.video.paused,
          s1.video,
        );
        await page.keyboard.press('KeyA');
        await sleep(500);
        const s2 = await state(page);
        check(
          'sound-refused: after a key press the sound is on',
          s2.video?.muted === false && !s2.video.paused && s2.state === 'video',
          s2.video,
        );
        const volume = await ev(
          page,
          () => document.querySelector('#mx-intro video')?.volume,
        );
        info(
          'sound-refused: video volume 0.5 s after the key (comes in over 0.3 s)',
          round(volume, 2),
        );
        const errors = consoleLines.filter((line) => !appNoise(line));
        check(
          'sound-refused: console clean (a refused play() is caught)',
          errors.length === 0,
          errors.slice(0, 5),
        );
      } finally {
        await browser.close();
      }
    }
    {
      const browser = await browserFor({ sound: false });
      try {
        const { page } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        await page.keyboard.press('Escape');
        await waitState(page, 'logo', 3000);
        await sleep(1500);
        const before = await ev(
          page,
          () =>
            window.__mxqa.elements.filter(
              (el) => el.localName === 'audio' && !el.paused,
            ).length,
        );
        await page.mouse.click(720, 450);
        const on = await waitFor(
          page,
          () =>
            window.__mxqa.elements.some(
              (el) => el.localName === 'audio' && !el.paused,
            ),
          3000,
        );
        check(
          'sound-refused: Escape then a click lets the refused song play',
          before === 0 && on,
          { before },
        );
        await sleep(600);
        const s = await state(page);
        check(
          'sound-refused: the light breathes once the song is heard',
          s.breathing > 0,
          { breathing: s.breathing },
        );
      } finally {
        await browser.close();
      }
    }
    {
      // Refused and never let play (Escape is no user action): the
      // opening ends with its picture, no silent fade of up to 8 s with the
      // media keys held (SPEC 13.1 point 11d).
      const browser = await browserFor({ sound: false });
      try {
        const { page } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film&welcome=0`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        await page.keyboard.press('Escape');
        await waitFor(page, () => !document.getElementById('mx-intro'), 60000);
        const goneAt = Date.now();
        const done = await waitState(page, 'done', 10000);
        const lag = Date.now() - goneAt;
        const after = await ev(page, () => ({
          left: Object.keys(window.__mxqa.media).filter(
            (k) => window.__mxqa.media[k],
          ),
          playing: window.__mxqa.elements.filter(
            (el) => el.localName === 'audio' && !el.paused,
          ).length,
        }));
        check(
          'sound-refused: a song never heard ends with the picture (done within 0.6 s of the root going), media keys let go',
          done && lag < 600 && after.left.length === 0 && after.playing === 0,
          { doneAfterRootMs: lag, ...after },
        );
      } finally {
        await browser.close();
      }
    }
  }

  // ── hidden ───────────────────────────────────────────────────────────────
  async function hiddenRun() {
    if (!wanted(options, 'hidden')) return;
    {
      const browser = await browserFor({ sound: true });
      try {
        const { page, consoleLines } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        await sleep(800);
        await ev(page, () => window.__mxqa.setHidden(true));
        await sleep(150);
        const s1 = await state(page);
        check(
          'hidden: the video pauses at once',
          s1.video?.paused === true && s1.state === 'video',
          s1.video,
        );
        const skipped = await waitState(page, 'logo', 2500);
        const rec = await records(page);
        const hiddenAt = await ev(page, () => performance.now());
        void hiddenAt;
        const logoAt = timeline(rec, 'data-mx-state').find(
          ([, v]) => v === 'logo',
        )?.[0];
        check('hidden: skipped after 1.5 s unseen', skipped, {
          logoMs: round(logoAt, 0),
        });
        await sleep(1500);
        const songWhileHidden = await ev(
          page,
          () =>
            window.__mxqa.elements.filter(
              (el) => el.localName === 'audio' && !el.paused,
            ).length,
        );
        check('hidden: no song while unseen', songWhileHidden === 0);
        await ev(page, () => window.__mxqa.setHidden(false));
        const done = await waitState(page, 'done', 60000);
        const end = await state(page);
        check('hidden: the app loads', done && end.loaderHidden === true, {
          loaderHidden: end.loaderHidden,
        });
        const errors = consoleLines.filter(
          (line) => !appNoise(line) && !/intro\.mp4/.test(line),
        );
        check('hidden: console clean', errors.length === 0, errors.slice(0, 5));
      } finally {
        await browser.close();
      }
    }
    {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser, { hiddenFromStart: true });
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        const skipped = await waitState(page, 'logo', 4000);
        const plays = await ev(
          page,
          () =>
            window.__mxqa.plays.filter(([, name]) => name === 'video').length,
        );
        check(
          'hidden: a page hidden from the start never plays the video',
          skipped && plays === 0,
          { plays },
        );
        await ev(page, () => window.__mxqa.setHidden(false));
        const done = await waitState(page, 'done', 60000);
        check('hidden: and then the app loads', done);
      } finally {
        await browser.close();
      }
    }
  }

  // ── failure ──────────────────────────────────────────────────────────────
  async function failureRun() {
    if (!wanted(options, 'failure')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page, consoleLines } = await pageFor(browser, {
        rule: (request) =>
          /\/src\/render\/cesium\/application\.js/.test(request.url())
            ? 'abort'
            : null,
      });
      await page.goto(`${options.url}/?intro=loading`, {
        waitUntil: 'domcontentloaded',
      });
      const failed = await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-boot') === 'failed',
        30000,
      );
      const failedAt = await ev(page, () => performance.now());
      const done = await waitState(page, 'done', 3000);
      const doneAt = await ev(page, () => performance.now());
      await sleep(300);
      const end = await state(page);
      check('failure: the app reports its failure', failed);
      check(
        'failure: the opening ends at once (0.25 s fade)',
        done && doneAt - failedAt < 1000 && !end.root,
        { ms: round(doneAt - failedAt, 0) },
      );
      check(
        'failure: the error text is visible',
        end.loaderDisplay !== 'none' &&
          end.loaderVisibility === 'visible' &&
          /^Error/.test(end.status ?? ''),
        { status: end.status, display: end.loaderDisplay },
      );
      await shot(page, 'failure');
      const errors = consoleLines.filter(
        (line) =>
          !appNoise(line) &&
          !/Mixantir initialization failed|Failed to load resource|Failed to fetch dynamically imported module|net::ERR_FAILED/.test(
            line,
          ),
      );
      check(
        'failure: no console error but the expected ones',
        errors.length === 0,
        errors.slice(0, 5),
      );
    } finally {
      await browser.close();
    }
  }

  // ── reduced motion ───────────────────────────────────────────────────────
  async function reducedRun() {
    if (!wanted(options, 'reduced-motion')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { reduced: true });
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 22.8);
      await waitState(page, 'loading', 10000);
      await sleep(1200);
      const s = await state(page);
      check(
        'reduced-motion: no drift, no breathing',
        s.drifting === 0 && s.breathing === 0,
        { drifting: s.drifting, breathing: s.breathing },
      );
      const finale = await waitState(page, 'finale', 60000);
      const cast = await screencast(page, { format: 'jpeg', quality: 90 });
      await waitFor(page, () => !document.getElementById('mx-intro'), 5000);
      const frames = await cast.stop();
      let white = 0;
      for (const frame of frames)
        if (lumaStats(await decode(frame.buffer)).min >= 250) white += 1;
      const rec = await records(page);
      const progress = timeline(rec, 'data-mx-progress').map(([, v]) =>
        Number(v),
      );
      check(
        'reduced-motion: the light still follows progress',
        progress.length > 3 && neverDown(progress) && progress.at(-1) === 1,
        progress,
      );
      check('reduced-motion: no white, a plain fade', finale && white === 0, {
        frames: frames.length,
        white,
      });
      await waitState(page, 'done', 15000);
    } finally {
      await browser.close();
    }
  }

  // ── shapes ───────────────────────────────────────────────────────────────
  async function shapesRun() {
    if (!wanted(options, 'shapes') && !wanted(options, 'strips')) return;
    const shapes = [
      [1440, 900, 1],
      [1440, 900, 2],
      [1024, 640, 1],
      [2560, 1600, 1],
      [480, 870, 1],
      [390, 844, 1],
    ];
    const browser = await browserFor({ sound: true });
    try {
      for (const [width, height, dpr] of shapes) {
        if (!wanted(options, 'shapes')) break;
        const label = `shapes ${width}x${height}@${dpr}x`;
        const { page } = await pageFor(browser, { width, height, dpr });
        await page.goto(`${options.url}/?intro=film`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        const box = await frameOf(page);
        const want = frameBox(width, height);
        check(
          `${label}: the frame's box (cover, 640 frame px kept)`,
          Math.abs(box.w - want.w) < 0.6 &&
            Math.abs(box.x - want.x) < 0.6 &&
            Math.abs(box.y - want.y) < 0.6,
          {
            box: [round(box.x), round(box.y), round(box.w), round(box.h)],
            want: [round(want.x), round(want.y), round(want.w), round(want.h)],
          },
        );
        // After the takeover: the lettering as shown (plate and vector), the
        // vector alone, and the video's own frame at the takeover drawn by a
        // video element of the check in the same frame box.
        await seek(page, 22.9);
        await waitState(page, 'loading', 10000);
        const hideAllBut = (keep) =>
          ev(
            page,
            (keep) => {
              for (const outer of document.querySelectorAll(
                '#mx-intro .mx-layer, #mx-intro .mx-glint',
              )) {
                for (const a of outer.getAnimations({ subtree: true }))
                  a.cancel();
                const on = keep.includes(outer.dataset.mxLayer);
                outer.style.visibility = on ? 'visible' : 'hidden';
                outer.style.opacity = on ? '1' : '0';
                outer.style.transform = on ? 'none' : outer.style.transform;
              }
              document.querySelector('#mx-intro .mx-frame').style.background =
                '#000';
            },
            keep,
          );
        const paint = () =>
          ev(
            page,
            () =>
              new Promise((r) =>
                requestAnimationFrame(() => requestAnimationFrame(r)),
              ),
          );
        await hideAllBut(['plate', 'wordmark']);
        await paint();
        const shownShot = await page.screenshot({ encoding: 'binary' });
        await hideAllBut(['wordmark']);
        await paint();
        const vectorShot = await page.screenshot({ encoding: 'binary' });
        await hideAllBut(['plate']);
        await paint();
        const plateShot = await page.screenshot({ encoding: 'binary' });
        await hideAllBut([]);
        const seeked = await ev(
          page,
          (t) =>
            new Promise((resolve) => {
              const frame = document.querySelector('#mx-intro .mx-frame');
              const video = document.createElement('video');
              video.className = 'mx-video mx-check-video';
              video.muted = true;
              video.preload = 'auto';
              video.src = '/intro/media/intro.mp4';
              video.addEventListener(
                'loadeddata',
                () => {
                  video.currentTime = t;
                },
                { once: true },
              );
              video.addEventListener(
                'seeked',
                () =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve(video.currentTime)),
                  ),
                { once: true },
              );
              frame.appendChild(video);
              setTimeout(() => resolve(null), 8000);
            }),
          LOOK.takeoverAt + 0.03,
        );
        const videoShot = await page.screenshot({ encoding: 'binary' });
        await ev(page, () =>
          document.querySelector('.mx-check-video')?.remove(),
        );
        const source = await ev(
          page,
          () =>
            document.querySelector('#mx-intro [data-mx-layer="wordmark"]')
              ?.dataset.mxSource,
        );
        const pics = {
          video: letterEdges(await decode(videoShot), box, dpr),
          vector: letterEdges(await decode(vectorShot), box, dpr),
          plate: letterEdges(await decode(plateShot), box, dpr),
          shown: letterEdges(await decode(shownShot), box, dpr),
        };
        const scale = box.scale * dpr;
        const offsets = letterOffsets(pics.video, pics.vector, scale);
        const onPlate = letterOffsets(pics.plate, pics.vector, scale);
        const deltas = offsets.map((o) => (o ? round(o.shift, 3) : null));
        const worst = offsets.reduce(
          (m, o) => (o ? Math.max(m, Math.abs(o.shift)) : Infinity),
          0,
        );
        const plateWorst = onPlate.reduce(
          (m, o) => (o ? Math.max(m, Math.abs(o.shift)) : Infinity),
          0,
        );
        check(
          `${label}: every letter of the vector lettering lies on the video's at the takeover (within 0.5 frame px)`,
          seeked !== null && worst <= 0.5,
          { source, videoAt: round(seeked, 3), deltas },
        );
        check(
          `${label}: and on the plate's (within 0.5 frame px)`,
          plateWorst <= 0.5,
          { deltas: onPlate.map((o) => o && round(o.shift, 3)) },
        );
        // Doubled edges: a stem's left and right edge in the picture as shown
        // (plate and vector together) must be the vector's own. The letters
        // with upright stems (M I N T I R; X and A have none) are measured.
        const sides = [0, 1, 4, 5, 6, 7].map((i) => {
          const a = outerEdges(pics.vector[i].profile);
          const b = outerEdges(pics.shown[i].profile);
          return a && b
            ? Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / scale
            : null;
        });
        // A doubled edge shows from about a device pixel apart: the limit is
        // 0.6 frame px or 0.8 device px, whichever is larger.
        const limit = Math.max(0.6, 0.8 / scale);
        const measured = sides.filter((v) => v !== null);
        check(
          `${label}: no doubled edges (each stem's edges as shown are the vector's)`,
          measured.length >= 4 && Math.max(...measured) <= limit,
          { edges: sides.map((v) => round(v, 3)), limit: round(limit, 2) },
        );
        if (width === 1440 && dpr === 1) {
          fs.writeFileSync(shotPath('shape-1440-video'), videoShot);
          fs.writeFileSync(shotPath('shape-1440-vector'), vectorShot);
          fs.writeFileSync(shotPath('shape-1440-shown'), shownShot);
        }
        if (width < 700)
          fs.writeFileSync(
            shotPath(`shape-${width}x${height}-vector`),
            vectorShot,
          );
        await page.close();
      }
      if (wanted(options, 'strips')) {
        const items = [];
        for (const [width, height] of [
          [1440, 900],
          [1024, 640],
          [2560, 1600],
          [480, 870],
          [390, 844],
        ]) {
          const page = await frozenPage(browser, 0.6, { width, height });
          items.push({
            buffer: await page.screenshot(),
            label: `${width}x${height} p 0.6`,
          });
          await page.close();
        }
        for (const item of items)
          fs.writeFileSync(
            stripPath(`e-web-${item.label.split(' ')[0]}`),
            item.buffer,
          );
      }
    } finally {
      await browser.close();
    }
  }

  // ── media session, unrequested pause, signal ─────────────────────────────
  /**
   * A narrow window: the app settles soon after it uncovers, so the short
   * page does not stand at its peak (SPEC 13.1 point 3). In a window up to
   * 720 px wide the app's panel layout used to rewrite its own classes on
   * every frame, so the globe never came to rest and the page waited out
   * the renderer's whole limit (6 s then; at most 2.5 s now).
   */
  async function narrowSettleRun() {
    if (!wanted(options, 'narrow-settle')) return;
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser, { width, height });
        await page.goto(`${options.url}/?intro=loading&welcome=0`, {
          waitUntil: 'domcontentloaded',
        });
        await waitState(page, 'done', 60000);
        const boot = timeline(await records(page), 'data-mx-boot');
        const at = (name) => boot.find(([, v]) => v === name)?.[0];
        const waitMs = round(at('settled') - at('uncovered'), 0);
        check(
          `narrow-settle: ${width}x${height}: settled within 2.5 s of uncovered`,
          Number.isFinite(waitMs) && waitMs <= 2600,
          { waitMs },
        );
        // And the globe rests afterwards (no redraw on every frame).
        const redraws = await ev(page, async () => {
          const scene = window.__godsEyeView?.viewer?.scene;
          if (!scene) return null;
          let count = 0;
          const off = scene.postRender.addEventListener(() => (count += 1));
          await new Promise((resolve) => setTimeout(resolve, 1500));
          off();
          return count;
        });
        check(
          `narrow-settle: ${width}x${height}: the globe rests once settled (redraws in 1.5 s)`,
          redraws !== null && redraws <= 10,
          { redraws },
        );
      } finally {
        await browser.close();
      }
    }
  }

  async function mediaSessionRun() {
    if (!wanted(options, 'media-session')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      const claimed = await ev(page, () => ({
        actions: Object.keys(window.__mxqa.media).filter(
          (k) => window.__mxqa.media[k],
        ),
        title: window.__mxqa.metadata,
        page: document.title,
      }));
      check(
        'media-session: the opening holds the media keys, titled as the page',
        claimed.actions.includes('pause') &&
          claimed.actions.includes('stop') &&
          claimed.title === claimed.page,
        claimed,
      );
      await ev(page, () => window.__mxqa.media.pause?.({ action: 'pause' }));
      await sleep(200);
      const s = await state(page);
      check(
        'media-session: pause silences the opening (the picture goes on)',
        s.video?.muted === true && !s.video.paused,
        s.video,
      );
      await page.keyboard.press('Escape');
      await waitState(page, 'logo', 3000);
      await sleep(2500);
      const song = await ev(
        page,
        () =>
          window.__mxqa.elements.filter(
            (el) => el.localName === 'audio' && !el.paused,
          ).length,
      );
      check('media-session: no song after it', song === 0, { playing: song });
      await waitState(page, 'done', 60000);
      const cleared = await ev(page, () => ({
        left: Object.keys(window.__mxqa.media).filter(
          (k) => window.__mxqa.media[k],
        ),
        title: window.__mxqa.metadata,
      }));
      check(
        'media-session: everything cleared at the end',
        cleared.left.length === 0 && cleared.title === null,
        cleared,
      );
    } finally {
      await browser.close();
    }
    // The short loading page has its own song now (SPEC 17.2 point 7): while
    // it sounds it holds the media keys as the opening does; silenced with
    // Escape, everything is cleared at the end.
    const short = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(short);
      await page.goto(`${options.url}/?intro=loading`, {
        waitUntil: 'domcontentloaded',
      });
      await waitState(page, 'loading', 10000);
      const sounding = await waitFor(
        page,
        () =>
          window.__mxqa.elements.some(
            (el) =>
              el.localName === 'audio' && !el.paused && el.getAttribute('src'),
          ),
        8000,
      );
      await sleep(300);
      const keys = () =>
        ev(page, () => ({
          actions: Object.keys(window.__mxqa.media).filter(
            (k) => window.__mxqa.media[k],
          ),
          title: window.__mxqa.metadata ?? null,
          page: document.title,
          root: Boolean(document.getElementById('mx-intro')),
        }));
      const during = await keys();
      check(
        "media-session: the short loading page's song holds the media keys, titled as the page",
        sounding &&
          during.actions.includes('pause') &&
          during.actions.includes('stop') &&
          during.title === during.page,
        { sounding, ...during },
      );
      await page.keyboard.press('Escape');
      const ended = await waitState(page, 'done', 60000);
      await sleep(300);
      const left = await keys();
      check(
        'media-session: the short page silenced with Escape: everything cleared at the end',
        ended && left.actions.length === 0 && left.title === null,
        { ended, ...left },
      );
    } finally {
      await short.close();
    }
  }

  async function pauseRun() {
    if (!wanted(options, 'unrequested-pause')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await sleep(1000);
      await ev(page, () => document.querySelector('#mx-intro video').pause());
      const resumed = await waitFor(
        page,
        () => {
          const v = document.querySelector('#mx-intro video');
          return v && !v.paused;
        },
        1000,
      );
      check('unrequested-pause: one retry plays it on', resumed);
      await sleep(500);
      await ev(page, () => document.querySelector('#mx-intro video').pause());
      const skipped = await waitState(page, 'logo', 1500);
      check(
        'unrequested-pause: a second one skips the video (stalled)',
        skipped,
      );
      // The picture's end is the app (the song may play on after it: SPEC
      // 17.1 point 3, so 'done' can come much later).
      const done = await pictureGone(page, 60000);
      check('unrequested-pause: the app is reached', done);
    } finally {
      await browser.close();
    }
  }

  async function signalRun() {
    if (!wanted(options, 'signal') && !wanted(options, 'breathing')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { signal: true });
      await page.goto(`${options.url}/?intro=film`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await sleep(1200);
      await seek(page, 19.5);
      await waitState(page, 'loading', 15000);
      await sleep(2500);
      const breathing = (await state(page)).breathing;
      await waitState(page, 'done', 60000);
      await sleep(600);
      const signal = await ev(page, () => window.__mxqa.signal);
      const rec = await records(page);
      const error = await ev(page, () => window.__mxqa.signalError ?? null);
      const takeoverMs = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'logo',
      )?.[0];
      const finaleMs = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'finale',
      )?.[0];
      const doneMs = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'done',
      )?.[0];
      const window_ = (from, to, key) =>
        signal.filter(([t]) => t >= from && t < to).map((row) => row[key] ?? 0);
      const mean = (list) =>
        list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
      const videoBefore = mean(window_(takeoverMs - 3000, takeoverMs, 1));
      const songEarly = mean(window_(takeoverMs + 200, takeoverMs + 600, 2));
      const songSteady = mean(window_(takeoverMs + 2000, finaleMs, 2));
      const endRows = signal.filter(([t]) => t > doneMs + 100);
      if (wanted(options, 'signal')) {
        info('signal: mean RMS', {
          videoBeforeTakeover: round(videoBefore, 4),
          songFirst0_6s: round(songEarly, 4),
          songSteady: round(songSteady, 4),
          error,
        });
        check("signal: the video's sound is there", videoBefore > 0.005, {
          videoBefore: round(videoBefore, 4),
        });
        check(
          'signal: the song reaches its level after its fade-in',
          songSteady > 0.01 && songEarly < songSteady * 0.7,
          { songEarly: round(songEarly, 4), songSteady: round(songSteady, 4) },
        );
        const videoFull = Math.max(
          ...window_(takeoverMs - 3000, takeoverMs, 1),
        );
        const both = signal.filter(
          ([, v, s]) =>
            (v ?? 0) > 0.5 * videoFull && (s ?? 0) > 0.5 * songSteady * 1.4,
        );
        check('signal: never both at full level', both.length === 0, {
          moments: both.length,
        });
        check(
          'signal: silence at the end',
          endRows.length > 3 &&
            endRows.every(([, v, s]) => (v ?? 0) < 1e-4 && (s ?? 0) < 1e-4),
          { rows: endRows.length, last: endRows.at(-1) },
        );
        const table = [];
        for (let t = -1000; t <= doneMs - takeoverMs; t += 500) {
          const row = signal.find(([x]) => x >= takeoverMs + t);
          if (row)
            table.push([
              round(t / 1000, 1),
              round(row[1] ?? 0, 4),
              round(row[2] ?? 0, 4),
            ]);
        }
        info('signal: seconds from the takeover, video RMS, song RMS', table);
      }
      if (wanted(options, 'breathing'))
        check(
          'breathing: the light breathes while the song is heard',
          breathing > 0,
          { breathing },
        );
    } finally {
      await browser.close();
    }
  }

  // ── the page under the Mac overlay ───────────────────────────────────────
  async function standbyRun() {
    if (!wanted(options, 'standby')) return;
    const browser = await browserFor({ sound: true });
    try {
      const html = (page, name, value) =>
        ev(
          page,
          (name, value) => {
            if (value === null) document.documentElement.removeAttribute(name);
            else document.documentElement.setAttribute(name, value);
          },
          name,
          value,
        );
      const { page, consoleLines, requests } = await pageFor(browser, {
        shell: 'overlay',
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitState(page, 'logo', 10000);
      const s1 = await state(page);
      const layers = await ev(page, () =>
        [...document.querySelectorAll('#mx-intro .mx-layer')].map(
          (el) => el.dataset.mxLayer,
        ),
      );
      check(
        'standby: the Mac launch window gives a quiet stand-by (address switches ignored)',
        s1.intro === 'shell' && s1.state === 'logo' && !s1.video,
        { intro: s1.intro, state: s1.state },
      );
      check(
        'standby: plate and lettering only, no light',
        JSON.stringify(layers) === JSON.stringify(['plate', 'wordmark']),
        layers,
      );
      await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-boot') === 'settled',
        60000,
      );
      await sleep(400);
      const s2 = await state(page);
      check(
        'standby: no media, no light, the root stays until the handoff',
        s2.root &&
          s2.plays === 0 &&
          !requests.some((u) => /\.(mp4|mp3)(\?|$)/.test(u)) &&
          s2.state === 'logo',
        { root: s2.root, plays: s2.plays, state: s2.state },
      );
      const coverAt = Date.now();
      await html(page, 'data-mx-handoff', 'cover');
      const up = await waitFor(
        page,
        () => document.documentElement.getAttribute('data-mx-veil') === 'up',
        1000,
      );
      const upMs = Date.now() - coverAt;
      const white = lumaStats(await decode(await page.screenshot())).min;
      check(
        'standby: cover is pure white over everything, then data-mx-veil="up"',
        up && white >= 254.5,
        { min: white, upMs },
      );
      // Under the white and before "go" nothing reaches the app (SPEC 13.1
      // point 11c): the search shortcut, Tab and Enter press nothing.
      const heldUnderWhite = await keysHeld(page);
      check(
        'standby: under the white cover the keys are held back until "go"',
        heldUnderWhite.held,
        heldUnderWhite,
      );
      await html(page, 'data-mx-handoff', 'go');
      const gone = await waitFor(
        page,
        () => !document.getElementById('mx-intro'),
        2000,
      );
      await sleep(200);
      const s3 = await state(page);
      check(
        'standby: go fades the white away and removes the root',
        gone && s3.introNodes === 0,
        { introNodes: s3.introNodes },
      );
      await page.keyboard.press('Slash');
      await sleep(300);
      const focus = await ev(page, () => document.activeElement?.localName);
      check('standby: the app has the keys afterwards', focus === 'input', {
        focus,
      });
      const errors = consoleLines.filter((line) => !appNoise(line));
      check('standby: console clean', errors.length === 0, errors.slice(0, 5));
      // A reload of the same window: the short loading page, and the handoff
      // still works (the root is made again), here with the dark tone.
      await html(page, 'data-mx-handoff', null);
      await page.reload({ waitUntil: 'domcontentloaded' });
      const mode = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-intro'),
      );
      await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-state') === 'done' ||
          document.documentElement.getAttribute('data-mx-boot') === 'settled',
        60000,
      );
      await html(page, 'data-mx-handoff', 'cover-dark');
      await waitFor(
        page,
        () => document.documentElement.getAttribute('data-mx-veil') === 'up',
        1000,
      );
      // The dark cover is black with the name on it (SPEC 18 point 2; its
      // place and size are name-home's): the window's corners are black,
      // the name is white.
      const darkPicture = await decode(await page.screenshot());
      const darkName = await ev(page, () => {
        const r = document
          .querySelector('#mx-intro [data-mx-cover="name"]')
          ?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      });
      const corners = Math.max(
        ...[
          [0, 0],
          [darkPicture.width - 40, 0],
          [0, darkPicture.height - 40],
          [darkPicture.width - 40, darkPicture.height - 40],
        ].map(([x, y]) => meanLuma(darkPicture, { x, y, w: 40, h: 40 })),
      );
      const nameLight = darkName
        ? lumaStats(
            await decode(
              await page.screenshot({
                clip: {
                  x: darkName.x,
                  y: darkName.y,
                  width: darkName.w,
                  height: darkName.h,
                },
              }),
            ),
          ).max
        : 0;
      check(
        'standby: after a reload the short loading page, and cover-dark is black with the name on it',
        mode === 'loading' && corners <= 5 && nameLight >= 250,
        { mode, corners: round(corners, 1), nameLight, name: darkName },
      );
      // The page's own short page had ended (its keys let go): the cover
      // holds them again until "go".
      const heldAfterOwnEnd = await keysHeld(page);
      check(
        "standby: a cover after the page's own ending holds the keys back too",
        heldAfterOwnEnd.held,
        heldAfterOwnEnd,
      );
      await html(page, 'data-mx-handoff', 'go');
      await waitFor(page, () => !document.getElementById('mx-intro'), 2000);
      await page.close();
      // The overlay gone early: a plain fade once the app has settled.
      const second = await pageFor(browser, { shell: 'overlay' });
      await second.page.goto(`${options.url}/?welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitState(second.page, 'logo', 10000);
      await html(second.page, 'data-mx-shell', 'gone');
      const ended = await waitState(second.page, 'done', 60000);
      const s4 = await state(second.page);
      check(
        'standby: gone ends it with a plain fade once the app has settled',
        ended && !s4.root && s4.boot === 'settled',
        { state: s4.state, boot: s4.boot },
      );
    } finally {
      await browser.close();
    }
  }

  /**
   * Whether keys reach the app now: the search shortcut, Tab and Enter
   * (trusted presses) for 0.4 s; the app's part must stay inert and
   * nothing in it may take the focus.
   */
  async function keysHeld(page) {
    await ev(page, () => {
      window.__mxKeys = 0;
      document.addEventListener('keydown', () => (window.__mxKeys += 1));
    });
    for (const key of ['Slash', 'Tab', 'Enter']) {
      await page.keyboard.press(key);
      await sleep(130);
    }
    const now = await ev(page, () => ({
      heard: window.__mxKeys,
      active: document.activeElement?.localName ?? null,
      inert: document.body.inert === true,
      root: Boolean(document.getElementById('mx-intro')),
    }));
    return {
      ...now,
      held: now.heard === 0 && now.inert && now.root && now.active === 'body',
    };
  }

  // ── overlay host ─────────────────────────────────────────────────────────
  async function overlayRun() {
    if (!wanted(options, 'overlay') && !wanted(options, 'strips')) return;
    const standIn = (page) =>
      ev(page, () => ({
        sent: window.mxShellStandIn.sent.map((m) => ({
          name: m.name,
          detail: m.detail,
          at: m.at,
        })),
      }));
    const names = (list) => list.sent.map((m) => m.name);
    const run = async (query, drive, { sound = true } = {}) => {
      const browser = await browserFor({ sound });
      try {
        const { page, consoleLines } = await pageFor(browser);
        await page.goto(`${options.url}/dev/intro-shell/${query}`, {
          waitUntil: 'domcontentloaded',
        });
        const out = await drive(page);
        const errors = consoleLines.filter(
          (line) => !appNoise(line) && !/intro\.mp4|ERR_ABORTED/.test(line),
        );
        return { ...out, errors, log: await standIn(page) };
      } finally {
        await browser.close();
      }
    };
    if (wanted(options, 'overlay')) {
      // hello to released, with the video sought near its end.
      const normal = await run('?timeline=fast', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'playing'),
          10000,
        );
        await seek(page, 21.5);
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'covered'),
          40000,
        );
        const white = lumaStats(await decode(await page.screenshot())).min;
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
          15000,
        );
        return { white };
      });
      const sequence = names(normal.log);
      // song-audio (SPEC 12.5): which way the song is heard, once, when it
      // begins after the video.
      check(
        'overlay: hello, first-frame, playing, video-done, song-audio, covered, released',
        JSON.stringify(sequence) ===
          JSON.stringify([
            'hello',
            'first-frame',
            'playing',
            'video-done',
            'song-audio',
            'covered',
            'released',
          ]),
        sequence,
      );
      const done = normal.log.sent.find((m) => m.name === 'video-done')?.detail;
      check(
        'overlay: video-done { ended, whole numbers }',
        done?.reason === 'ended' &&
          ['dropped', 'total', 'waits', 'gap'].every(
            (k) => Number.isInteger(done[k]) && done[k] >= 0,
          ),
        done,
      );
      const covered = normal.log.sent.find((m) => m.name === 'covered');
      check(
        'overlay: covered is pure white, tone light',
        normal.white >= 254.5 && covered?.detail?.tone === 'light',
        { min: normal.white, detail: covered?.detail },
      );
      // SPEC 17.2 point 6: released with the picture, saying that the song
      // plays on (where it is, how long it is); song-ended comes later.
      const released = normal.log.sent.find((m) => m.name === 'released');
      const releasedAfter =
        released && covered ? released.at - covered.at : null;
      check(
        'overlay: released with its picture (within 0.6 s of covered), saying that the song plays on',
        releasedAfter !== null &&
          releasedAfter >= 0 &&
          releasedAfter <= 600 &&
          released.detail?.song === true &&
          Number.isFinite(released.detail?.at) &&
          released.detail?.length > 60,
        { ms: releasedAfter, detail: released?.detail },
      );
      check(
        'overlay: console clean',
        normal.errors.length === 0,
        normal.errors.slice(0, 5),
      );
      // skip
      const skipped = await run('?timeline=fast', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'playing'),
          10000,
        );
        await sleep(800);
        await ev(page, () => window.mxShellStandIn.command({ type: 'skip' }));
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'video-done'),
          3000,
        );
        return {};
      });
      check(
        'overlay: skip gives video-done skipped, with the counts read before the release (SPEC 11.8 point 47)',
        skipped.log.sent.find((m) => m.name === 'video-done')?.detail
          ?.reason === 'skipped' &&
          skipped.log.sent.find((m) => m.name === 'video-done').detail.total >
            0,
        skipped.log.sent.find((m) => m.name === 'video-done')?.detail,
      );
      // abort
      const aborted = await run('?timeline=none', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'playing'),
          10000,
        );
        await ev(page, () => window.mxShellStandIn.command({ type: 'abort' }));
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
          3000,
        );
        const dark = lumaStats(await decode(await page.screenshot())).max;
        return { dark };
      });
      check(
        'overlay: abort fades to black and releases, no covered',
        names(aborted.log).includes('released') &&
          !names(aborted.log).includes('covered') &&
          aborted.dark <= 5,
        { sent: names(aborted.log), max: aborted.dark },
      );
      // finale by command, during loading, no stages at all
      const forced = await run('?mode=loading&timeline=none', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'video-done'),
          6000,
        );
        await sleep(2500);
        const before = await state(page);
        await ev(page, () => window.mxShellStandIn.command({ type: 'finale' }));
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
          15000,
        );
        return { before };
      });
      check(
        'overlay: loading mode: no video, video-done skipped with zeros right after play',
        !names(forced.log).includes('playing') &&
          JSON.stringify(
            forced.log.sent.find((m) => m.name === 'video-done')?.detail,
          ) ===
            JSON.stringify({
              reason: 'skipped',
              dropped: 0,
              total: 0,
              waits: 0,
              gap: 0,
            }),
        forced.log.sent.slice(0, 3),
      );
      check(
        'overlay: it never ends by itself; the finale by command covers and releases',
        forced.before.state === 'loading' &&
          names(forced.log).slice(-2).join() === 'covered,released',
        { state: forced.before.state, sent: names(forced.log) },
      );
      // sound off
      const quiet = await run('?sound=0&timeline=fast', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'playing'),
          10000,
        );
        await seek(page, 22.5);
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
          30000,
        );
        return {
          audio: await ev(
            page,
            () => window.__mxqa.plays.filter(([, n]) => n === 'audio').length,
          ),
          muted: await ev(page, () =>
            window.__mxqa.elements
              .filter((el) => el.localName === 'video')
              .every((el) => el.muted),
          ),
        };
      });
      check(
        'overlay: sound off: no song, the video muted',
        quiet.audio === 0 && quiet.muted,
        quiet,
      );
      // reload in the logo
      const reload = await run('?phase=logo&timeline=fast', async (page) => {
        // The shell replays the stages so far after every init.
        await waitFor(
          page,
          () =>
            window.mxShellStandIn.sent.some((m) => m.name === 'first-frame'),
          5000,
        );
        await ev(page, () =>
          window.mxShellStandIn.playTimeline(
            window.mxShellStandIn.timelines.fast,
          ),
        );
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
          20000,
        );
        return {};
      });
      check(
        'overlay: a reload with phase logo: no video, no second video-done, to released',
        !names(reload.log).includes('video-done') &&
          !names(reload.log).includes('playing') &&
          names(reload.log).includes('released'),
        names(reload.log),
      );
      // the dark tone
      const dark = await run(
        '?finale=dark&mode=loading&timeline=fast',
        async (page) => {
          await waitFor(
            page,
            () => window.mxShellStandIn.sent.some((m) => m.name === 'covered'),
            20000,
          );
          // SPEC 18 point 1: the light has drawn back, the name stays white
          // on black (its plate's own soft glow round it): the window's
          // corners and side edges are black, the name is white.
          const picture = await decode(await page.screenshot());
          const { width: w, height: h } = picture;
          const edges = Math.max(
            ...[
              [0, 0, 40, 40],
              [w - 40, 0, 40, 40],
              [0, h - 40, 40, 40],
              [w - 40, h - 40, 40, 40],
              [0, 0, 24, h],
              [w - 24, 0, 24, h],
            ].map(([x, y, cw, ch]) =>
              meanLuma(picture, { x, y, w: cw, h: ch }),
            ),
          );
          const box = tableNameBox(w, h);
          const name = lumaStats(
            await decode(
              await page.screenshot({
                clip: { x: box.x, y: box.y, width: box.w, height: box.h },
              }),
            ),
          ).max;
          await waitFor(
            page,
            () => window.mxShellStandIn.sent.some((m) => m.name === 'released'),
            15000,
          );
          return { edges, name };
        },
      );
      const tone = dark.log.sent.find((m) => m.name === 'covered')?.detail
        ?.tone;
      check(
        'overlay: init finale dark: covered is black with the name on it, tone dark',
        tone === 'dark' && dark.edges <= 5 && dark.name >= 250,
        { tone, edges: round(dark.edges, 1), name: dark.name },
      );
      // the first picture
      const first = await run('?auto=0', async (page) => {
        await waitFor(
          page,
          () => window.mxShellStandIn.sent.some((m) => m.name === 'hello'),
          5000,
        );
        await ev(page, () =>
          window.mxShellStandIn.command({
            type: 'init',
            mode: 'video',
            sound: true,
            phase: 'wait',
            finale: 'light',
          }),
        );
        await waitFor(
          page,
          () =>
            window.mxShellStandIn.sent.some((m) => m.name === 'first-frame'),
          5000,
        );
        return { picture: await page.screenshot(), box: await frameOf(page) };
      });
      const s = await sharp();
      const box = first.box;
      const expected = await decode(
        await s(path.join(ROOT, 'public/intro/poster.webp'))
          .resize(Math.round(box.w), Math.round(box.h), { fit: 'fill' })
          .extract({
            left: Math.round(-box.x),
            top: Math.round(-box.y),
            width: 1440,
            height: 900,
          })
          .png()
          .toBuffer(),
      );
      const diff = difference(
        await quarter(await decode(first.picture)),
        await quarter(expected),
      );
      const ffAt = first.log.sent.find((m) => m.name === 'first-frame')?.at;
      check(
        'overlay: at first-frame the picture is frame 0 (1/4 size)',
        diff.mean <= 2 && diff.over40 <= 0.1,
        { ...diff, firstFrameMs: ffAt },
      );
    }
    if (wanted(options, 'strips')) await takeoverRun('overlay');
  }

  // ── the look against the reference compositor ────────────────────────────
  /**
   * The finale of the real stage (src/intro/stage.js, imported as the
   * pages import it) on an empty page, frozen `ms` after its start: the
   * light at progress 1, the drift at t, the breathing at env (frozen into
   * the finale as the table says), every animation of the finale paused at
   * that moment (and of the reveal after the hold). `lens` overrides
   * finale.veilIn.lens (0: the table's own gradient).
   */
  function finaleHarness({ env, t, lens }) {
    return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/src/intro/intro.css">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}</style>
</head><body><script type="module">
import { createStage } from '/src/intro/stage.js';
import { normalizeLook, lookTimes } from '/src/intro/look.js';
const raw = await (await fetch('/src/intro/data/look.json')).json();
${lens === null ? '' : `raw.finale.veilIn.lens = ${lens};`}
const envelope = await (await fetch('/src/intro/data/envelope.json')).json();
const look = normalizeLook(raw);
const times = lookTimes(look);
const root = document.createElement('div');
root.id = 'mx-intro';
document.documentElement.appendChild(root);
const stage = createStage({ document, root, look, envelope,
  url: (n) => '/intro/' + n, wordmarkUrl: '/brand/wordmark.svg' });
await stage.ready;
stage.showLogo(0);
stage.progress([{ offset: 0, p: 1 }, { offset: 1, p: 1 }], 1);
stage.breathe(0);
await stage.letteringReady;
await new Promise((r) => setTimeout(r, 50));
for (const e of stage.layers)
  if (e.breath) {
    const f = 1 - e.layer.pulse + e.layer.pulse * ${env};
    e.breath.effect.setKeyframes([{ opacity: f }, { opacity: f }]);
  }
for (const a of document.getAnimations()) {
  const el = a.effect?.target;
  if (el?.classList?.contains('mx-drift')) { a.pause(); a.currentTime = ${t} * 1000; }
  else if (el?.classList?.contains('mx-breath')) { a.pause(); a.currentTime = 0; }
  else a.finish();
}
for (const s of root.querySelectorAll('.mx-glint-spot')) s.style.opacity = '0';
window.__at = async (ms) => {
  const before = new Set(document.getAnimations());
  stage.finale({ colour: 'white', times, reduced: false, p: 1 });
  const hold = times.veilDelayMs + times.veilInMs + times.holdMs;
  for (const a of document.getAnimations().filter((a) => !before.has(a))) {
    a.pause();
    a.currentTime = Math.min(ms, hold);
  }
  if (ms >= hold) {
    const held = new Set(document.getAnimations());
    stage.reveal(times.veilOutMs);
    for (const a of document.getAnimations().filter((a) => !held.has(a))) {
      a.pause();
      a.currentTime = ms - hold;
    }
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return true;
};
window.__ready = true;
</script></body></html>`;
  }

  async function lookRun() {
    if (!wanted(options, 'look')) return;
    if (!fs.existsSync(options.reference)) {
      const why = `no reference page at ${options.reference} (scripts/intro-artwork/preview.html; or pass --reference)`;
      // Asked for by name, a missing reference is a failure, never a quiet
      // skip (SPEC 13.1 point 11f).
      if (options.only?.has('look'))
        check('look: the reference page', false, why);
      else skip('look', why);
      return;
    }
    const reference = fs.readFileSync(options.reference, 'utf8');
    // The artwork lane's own renders, 1920x1080, env 0.7, t 20 s.
    const renders = path.join(
      path.dirname(options.reference),
      '../preview/frames',
    );
    const SIZE = { width: 1920, height: 1080 };
    const ENV = 0.7;
    const T = 20;
    const serve = (extra) => (request) => {
      const u = new URL(request.url());
      if (u.pathname === '/__mxqa/preview.html')
        return { status: 200, contentType: 'text/html', body: reference };
      if (u.pathname === '/__mxqa/look.json')
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(LOOK_RAW),
        };
      if (extra && u.pathname === '/__mxqa/finale.html')
        return { status: 200, contentType: 'text/html', body: extra };
      return null;
    };
    async function referenceAt(browser, query) {
      const { page } = await pageFor(browser, { ...SIZE, rule: serve(null) });
      await page.goto(
        `${options.url}/__mxqa/preview.html?${query}&env=${ENV}&env0=${ENV}&t=${T}&intro=/intro/&look=/__mxqa/look.json`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitFor(page, () => window.__ready === true, 20000);
      await sleep(200);
      const buffer = await page.screenshot();
      // How the reference drew the side lights: with look.js's own
      // functions (as stage.js does), or its copy of their arithmetic.
      sidesFrom.add(await ev(page, () => window.__sidesFrom ?? null));
      await page.close();
      return buffer;
    }
    const sidesFrom = new Set();
    async function finaleAt(browser, ms, lens) {
      const { page, consoleLines } = await pageFor(browser, {
        ...SIZE,
        rule: serve(finaleHarness({ env: ENV, t: T, lens })),
      });
      await page.goto(`${options.url}/__mxqa/finale.html`, {
        waitUntil: 'domcontentloaded',
      });
      await waitFor(page, () => window.__ready === true, 20000);
      await ev(page, (ms) => window.__at(ms), ms);
      const buffer = await page.screenshot();
      await page.close();
      if (consoleLines.length)
        info(`look: finale harness console`, consoleLines);
      return buffer;
    }
    const savedAt = async (name) => {
      const file = path.join(renders, `${name}.png`);
      return fs.existsSync(file) ? decode(fs.readFileSync(file)) : null;
    };
    const browser = await browserFor({ sound: true });
    try {
      // The loading page: as the reference draws the table, to the pixel
      // but for the resampling of the drifting textures and the lettering's
      // anti-aliasing. Measured with the side lights and the calmer centre
      // (SPEC 17.1 point 2; 2026-11-29): mean 0.09 to 0.21, over 16 levels
      // 0.05 to 0.09 % of the pixels (the look before: up to 0.4 and
      // 0.15 %); the limits about twice that, 0.45 and 0.2 % (no lower
      // limit: 0 is a perfect match). The side lights' reach drawn without
      // its curve (scale 1 at every progress) gave mean 0.8 to 1.9.
      for (const p of [0, 0.2, 0.4, 0.6, 0.8, 0.9, 1.0]) {
        const ours = await frozenPage(browser, p, SIZE, { env: ENV, t: T });
        const a = await ours.screenshot();
        await ours.close();
        const b = await referenceAt(browser, `p=${p}`);
        fs.writeFileSync(shotPath(`look-${p}-ours`), a);
        fs.writeFileSync(shotPath(`look-${p}-reference`), b);
        const A = await decode(a);
        const diff = difference(A, await decode(b));
        check(
          `look: progress ${p} drawn as the reference compositor draws it`,
          diff.mean <= 0.45 && diff.over16 <= 0.2,
          diff,
        );
        const saved = await savedAt(`p${p === 1 ? '1' : p}`);
        if (saved)
          check(
            `look: progress ${p} against the artwork lane's own render`,
            (() => {
              const d = difference(A, saved);
              return d.mean <= 0.8 && d.over16 <= 0.5;
            })(),
            difference(A, saved),
          );
        else info(`look: no saved render for progress ${p} in ${renders}`);
      }
      // Like with like: the reference drew the side lights (look.json
      // sides) with the stage's own gradient and curves from look.js.
      check(
        'look: the reference page draws the side lights with src/intro/look.js (sideBackground, layerAt)',
        LOOK.sides ? sidesFrom.size === 1 && sidesFrom.has('look.js') : true,
        { from: [...sidesFrom] },
      );
      // The finale: the ramps (300, 600 ms), full white (1175 ms) and the
      // veil-out (1800 ms, over black here) as the reference draws them.
      // The veil-in itself opens as a lens (SPEC 11.9 point 53), which the
      // reference does not have: shown for the record at 900 ms, and checked
      // as the table's own gradient with lens 0 at 900, 1000 and 1050 ms.
      const SAVED = { 600: 'fin-swell', 900: 'fin-bloom', 1175: 'fin-white' };
      for (const [ms, lens, limit] of [
        [300, null, { mean: 0.6, over16: 0.5 }],
        [600, null, { mean: 0.6, over16: 0.5 }],
        [900, null, null],
        [1175, null, { mean: 0.6, over16: 0.5 }],
        [1800, null, { mean: 0.6, over16: 0.5 }],
        [900, 0, { mean: 2, over16: 1.5 }],
        [1000, 0, { mean: 2, over16: 1.5 }],
        [1050, 0, { mean: 2, over16: 1.5 }],
      ]) {
        const a = await finaleAt(browser, ms, lens);
        const b = await referenceAt(browser, `phase=finale&ms=${ms}`);
        const tag = `look-finale-${ms}${lens === null ? '' : `-lens${lens}`}`;
        fs.writeFileSync(shotPath(`${tag}-ours`), a);
        fs.writeFileSync(shotPath(`${tag}-reference`), b);
        const A = await decode(a);
        const diff = difference(A, await decode(b));
        const name = `look: finale ${ms} ms${lens === null ? '' : ` (lens ${lens})`} drawn as the reference compositor draws it`;
        if (limit)
          check(
            name,
            diff.mean <= limit.mean && diff.over16 <= limit.over16,
            diff,
          );
        else info(`${name} (the lens differs by design)`, diff);
        const saved =
          lens === null && SAVED[ms] ? await savedAt(SAVED[ms]) : null;
        if (saved && limit)
          check(
            `look: finale ${ms} ms against the artwork lane's own render`,
            (() => {
              const d = difference(A, saved);
              return d.mean <= limit.mean + 0.2 && d.over16 <= limit.over16;
            })(),
            difference(A, saved),
          );
      }
    } finally {
      await browser.close();
    }
  }

  // ── sides: the red side lights at the window's edges ─────────────────────
  /**
   * The real stage (src/intro/stage.js, intro.css, look.json) on an empty
   * page, as finaleHarness: window.__at(p, sides) sets the light to
   * progress p by the stage's own progress() (look.js curves), runs every
   * animation to its end (the drift and the breathing held at their
   * start, the glint off), and shows or hides the side lights.
   */
  function sidesHarness() {
    return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/src/intro/intro.css">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}</style>
</head><body><script type="module">
import { createStage } from '/src/intro/stage.js';
import { normalizeLook } from '/src/intro/look.js';
const raw = await (await fetch('/src/intro/data/look.json')).json();
const envelope = await (await fetch('/src/intro/data/envelope.json')).json();
const look = normalizeLook(raw);
const root = document.createElement('div');
root.id = 'mx-intro';
document.documentElement.appendChild(root);
const stage = createStage({ document, root, look, envelope,
  url: (n) => '/intro/' + n, wordmarkUrl: '/brand/wordmark.svg' });
await stage.ready;
stage.showLogo(0);
await stage.letteringReady;
await new Promise((r) => setTimeout(r, 50));
window.__at = async (p, sides = true) => {
  stage.progress([{ offset: 0, p }, { offset: 1, p }], 1);
  for (const a of document.getAnimations()) {
    const el = a.effect?.target;
    if (el?.classList?.contains('mx-drift') || el?.classList?.contains('mx-breath')) {
      a.pause(); a.currentTime = 0;
    } else a.finish();
  }
  for (const s of root.querySelectorAll('.mx-glint-spot')) s.style.opacity = '0';
  for (const s of root.querySelectorAll('.mx-side')) s.style.display = sides ? '' : 'none';
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return [...root.querySelectorAll('.mx-side')].map((s) => {
    const r = s.getBoundingClientRect();
    return { side: s.dataset.mxSide, opacity: getComputedStyle(s).opacity,
      left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
};
window.__ready = true;
</script></body></html>`;
  }

  /**
   * The side lights (look.json sides; SPEC 17.1 point 2, 17.3 point 15):
   * at every window shape, at progress 1 on the real web page, each side's
   * brightest red column lies at the window's own edge (within 2 px) and
   * its light reaches inwards by the table's share of the window's width
   * (within a tenth of it); at progress 0 (the real stage's own progress)
   * nothing of them is drawn; their strength rises with progress without a
   * step; on a kick of the song they are brighter than between kicks.
   */
  async function sidesRun() {
    if (!wanted(options, 'sides')) return;
    if (!LOOK.sides)
      return skip('sides', 'look.json turns the side lights off');
    const SHAPES = [
      [1920, 1080],
      [1440, 900],
      [1111, 777],
      [2560, 1080],
      [390, 844],
    ];
    const harness = sidesHarness();
    const rule = (request) =>
      new URL(request.url()).pathname === '/__mxqa/sides.html'
        ? { status: 200, contentType: 'text/html', body: harness }
        : null;
    const share = LOOK.sides.width * sideValues(1).sx;
    const browser = await browserFor({ sound: true });
    try {
      const shapes = [];
      const zero = [];
      const sweeps = [];
      for (const [width, height] of SHAPES) {
        // Progress 1 on the real web page (the short loading page, frozen).
        const page = await frozenPage(browser, 1, { width, height });
        const on = await decode(await page.screenshot());
        const placed = await ev(page, () =>
          [...document.querySelectorAll('#mx-intro .mx-side')].map((s) => {
            const r = s.getBoundingClientRect();
            return [s.dataset.mxSide, Math.round(r.left), Math.round(r.right)];
          }),
        );
        // The same page without them, frozen once more (the page's own
        // timers may have moved its light in between).
        await ev(page, () => {
          for (const s of document.querySelectorAll('#mx-intro .mx-side'))
            s.style.display = 'none';
        });
        await freezeAt(page, 1);
        const off = await decode(await page.screenshot());
        await page.close();
        const light = sideLight(on, off);
        const want = share * width;
        shapes.push({
          shape: `${width}x${height}`,
          placed,
          brightestPx: [light.left.brightestAt, light.right.brightestAt],
          reachPx: [light.left.reach, light.right.reach],
          wantPx: round(want, 1),
        });
        // Progress 0 and the sweep: the real stage's own progress.
        const { page: bare, consoleLines } = await pageFor(browser, {
          width,
          height,
          rule,
        });
        await bare.goto(`${options.url}/__mxqa/sides.html`, {
          waitUntil: 'domcontentloaded',
        });
        await waitFor(bare, () => window.__ready === true, 20000);
        const pair = async (p) => {
          const boxes = await ev(bare, (p) => window.__at(p, true), p);
          const a = await decode(await bare.screenshot());
          await ev(bare, (p) => window.__at(p, false), p);
          const b = await decode(await bare.screenshot());
          return { boxes, light: sideLight(a, b) };
        };
        const atZero = await pair(0);
        zero.push({
          shape: `${width}x${height}`,
          sides: atZero.boxes.length,
          opacity: atZero.boxes.map((b) => b.opacity),
          maxChange: atZero.light.max,
        });
        if (width === 1920 || width === 390) {
          const series = [];
          for (let k = 0; k <= 20; k += 1) {
            const { light: l } = await pair(k / 20);
            series.push([k / 20, round(l.left.strength + l.right.strength, 3)]);
          }
          sweeps.push({ shape: `${width}x${height}`, series });
        }
        await bare.close();
        if (consoleLines.length) info('sides: harness console', consoleLines);
      }
      check(
        "sides: at progress 1 each side light's brightest red column lies at the window's own edge (within 2 px), at every window shape",
        shapes.every(
          (s) =>
            s.brightestPx.every((d) => d !== null && d <= 2) &&
            s.placed.length === 2,
        ),
        shapes.map((s) => [s.shape, s.brightestPx, s.placed]),
      );
      check(
        `sides: at progress 1 each side light reaches inwards by look.json's share of the window (${round(share, 3)}; within a tenth of it), at every window shape`,
        shapes.every((s) =>
          s.reachPx.every((r) => Math.abs(r - s.wantPx) <= 0.1 * s.wantPx),
        ),
        shapes.map((s) => [s.shape, s.reachPx, s.wantPx]),
      );
      check(
        'sides: at progress 0 nothing of them is drawn (the picture with them is the picture without them), at every window shape',
        zero.every((z) => z.sides === 2 && z.maxChange === 0),
        zero,
      );
      // Rising without a step: never down, and no step of 0.05 in progress
      // larger than SIDE_STEP times the mean step (the curves' own slopes
      // give at most about 1.4: opacity 1.17 to 0.83 per unit, the reach
      // from 0.45 to 1).
      const rises = sweeps.map(({ shape, series }) => {
        const range = series.at(-1)[1] - series[0][1];
        const mean = range / (series.length - 1);
        let biggest = 0;
        let lowest = Infinity;
        for (let i = 1; i < series.length; i += 1) {
          const d = series[i][1] - series[i - 1][1];
          biggest = Math.max(biggest, d);
          lowest = Math.min(lowest, d);
        }
        return {
          shape,
          range: round(range, 2),
          biggestStepPerMean: round(biggest / Math.max(1e-9, mean), 2),
          lowestStep: round(lowest, 3),
          series,
        };
      });
      check(
        `sides: their strength rises with progress without a step (never down; no step of 0.05 over ${SIDE_STEP} times the mean step)`,
        rises.length === 2 &&
          rises.every(
            (r) =>
              r.range > 0 &&
              r.lowestStep >= 0 &&
              r.biggestStepPerMean <= SIDE_STEP,
          ),
        rises,
      );
      await sideKicks(browser);
    } finally {
      await browser.close();
    }
  }

  /**
   * On a kick of the song the side lights flare: the real loading page with
   * the song heard (its own flare animations, at song time t), the rest of
   * the song's light held off and the breathing held still, at progress 0.5
   * and 1: the red the sides add (against the same page with them hidden)
   * at the kick's peak against just before it.
   */
  async function sideKicks(browser) {
    if (!SONG || !SONG_RAW.beat) return skip('sides: kick', 'no song.json');
    const made = await songPage(browser, { width: 1920, height: 1080 });
    try {
      await waitSongLight(made.page);
      const period = 60 / SONG_RAW.beat.bpm;
      const strong = SONG.firstStart ?? 32;
      const beats = [];
      for (
        let k = Math.ceil((strong + 2 - SONG_RAW.beat.firstAt) / period);
        beats.length < 3;
        k += 4
      ) {
        const t = SONG_RAW.beat.firstAt + k * period;
        const i = Math.round(t * SONG.fps);
        if (Math.max(...SONG.kick.slice(i - 1, i + 3)) >= 250) beats.push(t);
        if (t > SONG.duration - 5) break;
      }
      const still = { voices: false, thump: false, kick: false };
      const shot = async () => decode(await made.page.screenshot());
      const flares = [];
      for (const p of [0.5, 1])
        for (const beat of beats) {
          const breath = breathEnvAt(beat - 0.1);
          await freezeSong(made.page, {
            p,
            t: beat,
            ...still,
            sides: false,
            breath,
          });
          const off = await shot();
          const series = [];
          for (const f of [-6, -4, -2, 0, 2, 4, 6, 9, 12]) {
            await freezeSong(made.page, {
              p,
              t: beat + f / 60,
              ...still,
              sideFlare: true,
              breath,
            });
            series.push([f, sideLight(await shot(), off).mean]);
          }
          const rest = Math.min(
            ...series.filter(([f]) => f <= 0).map(([, v]) => v),
          );
          const peak = Math.max(...series.map(([, v]) => v));
          flares.push({
            p,
            beat: round(beat, 3),
            rest: round(rest, 2),
            peak: round(peak, 2),
            risePct: round((100 * (peak - rest)) / Math.max(1e-9, rest), 1),
          });
        }
      check(
        `sides: on a kick of the song the side lights are brighter than between kicks (the red they add rises by ${SIDE_KICK[0]} to ${SIDE_KICK[1]} %, each beat, at progress 0.5 and 1)`,
        flares.length >= 6 &&
          flares.every(
            (f) => f.risePct >= SIDE_KICK[0] && f.risePct <= SIDE_KICK[1],
          ),
        flares,
      );
    } finally {
      await made.page.close();
    }
  }

  // ── strips (b), (f), overlay (b) ─────────────────────────────────────────
  async function stripsRun() {
    if (!wanted(options, 'strips')) return;
    const browser = await browserFor({ sound: true });
    try {
      const ladder = [];
      for (const p of [0, 0.2, 0.4, 0.6, 0.8, 0.9, 1.0]) {
        const page = await frozenPage(browser, p, {
          width: 1920,
          height: 1080,
        });
        const buffer = await page.screenshot();
        fs.writeFileSync(stripPath(`b-web-p${p.toFixed(1)}`), buffer);
        ladder.push({ buffer, label: `p ${p}` });
        if (p === 0.6) {
          // (f) 200 % crops of the dark gradients: the gas's edges, the
          // streak's far end, the bloom's falloff.
          const s = await sharp();
          const box = frameBox(1920, 1080);
          const crops = [
            ['f-web-gas-edge-left', 60, 250],
            ['f-web-streak-end-right', 1020, 340],
            ['f-web-bloom-falloff-top', 560, 200],
            ['f-web-gas-edge-bottom', 640, 470],
          ];
          for (const [name, fx, fy] of crops) {
            const left = Math.max(0, Math.round(box.x + fx * box.scale - 120));
            const top = Math.max(0, Math.round(box.y + fy * box.scale - 80));
            await s(Buffer.from(buffer))
              .extract({ left, top, width: 240, height: 160 })
              .resize(480, 320, { kernel: 'nearest' })
              .png()
              .toFile(stripPath(name));
          }
        }
        await page.close();
      }
      await contactSheet(ladder, stripPath('b-web-ladder'), {
        columns: 4,
        width: 480,
      });
      // The overlay host's loading page at the same values.
      const overlayLadder = [];
      for (const p of [0, 0.4, 0.8, 1.0]) {
        const page = await frozenPage(
          browser,
          p,
          { width: 1920, height: 1080 },
          { url: '/dev/intro-shell/?mode=loading&timeline=none' },
        );
        overlayLadder.push({
          buffer: await page.screenshot(),
          label: `overlay p ${p}`,
        });
        await page.close();
      }
      await contactSheet(overlayLadder, stripPath('b-overlay-ladder'), {
        columns: 4,
        width: 480,
      });
      // The overlay's finale up to covered (it ends there; the shell
      // removes it), 20 pictures per second.
      const { page } = await pageFor(browser);
      await page.goto(
        `${options.url}/dev/intro-shell/?mode=loading&timeline=fast`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitState(page, 'loading', 10000);
      await waitState(page, 'finale', 30000);
      const cast = await screencast(page, { format: 'jpeg', quality: 90 });
      await waitFor(
        page,
        () => window.mxShellStandIn.sent.some((m) => m.name === 'covered'),
        5000,
      );
      await sleep(300);
      const frames = await cast.stop();
      const picked = [];
      let next = frames[0]?.pageMs ?? 0;
      for (const frame of frames)
        if (frame.pageMs >= next) {
          picked.push({
            buffer: frame.buffer,
            label: `${round(frame.pageMs - frames[0].pageMs, 0)} ms`,
          });
          next += 50;
        }
      await contactSheet(picked, stripPath('c-overlay-finale'), {
        columns: 8,
        width: 300,
      });
      await page.close();
    } finally {
      await browser.close();
    }
  }

  // ── timings (five starts) ────────────────────────────────────────────────
  async function timingsRun() {
    if (!wanted(options, 'timings')) return;
    const runs = { full: [], loading: [] };
    for (let i = 0; i < options.runs; i += 1) {
      for (const kind of ['full', 'loading']) {
        const browser = await browserFor({ sound: true });
        try {
          const { page } = await pageFor(browser);
          await page.goto(`${options.url}/?intro=${kind}`, {
            waitUntil: 'domcontentloaded',
          });
          if (kind === 'full') {
            await waitPlaying(page);
            await seek(page, 22.6);
          }
          await waitFor(
            page,
            () =>
              document.documentElement.getAttribute('data-mx-boot') ===
              'settled',
            60000,
          );
          await sleep(300);
          const stored = await ev(page, () =>
            localStorage.getItem('gev:intro-timings:v1'),
          );
          const parsed = JSON.parse(stored || '{}')[kind] ?? null;
          runs[kind].push(parsed);
          info(`timings: run ${i + 1} ${kind}`, parsed);
        } finally {
          await browser.close();
        }
      }
    }
    for (const kind of ['full', 'loading']) {
      const stages = Object.keys(runs[kind].find(Boolean) ?? {});
      const medians = Object.fromEntries(
        stages.map((stage) => [
          stage,
          Math.round(median(runs[kind].map((r) => r?.[stage]))),
        ]),
      );
      const total = Object.values(medians).reduce((a, b) => a + b, 0);
      info(
        `timings: medians of ${options.runs} starts, ${kind} (total ${total} ms)`,
        medians,
      );
    }
  }

  // ── round 1's findings: each check keeps one fault fixed ─────────────────
  /** A full run into its loading page quickly (the video sought near its end). */
  async function toLoading(page, address = '/?intro=film&welcome=0') {
    await page.goto(`${options.url}${address}`, {
      waitUntil: 'domcontentloaded',
    });
    if (!(await waitPlaying(page))) return false;
    await seek(page, 22.6);
    return waitState(page, 'loading', 15000);
  }
  /** Brightness of a corner away from the light (top left, 400 x 200 px). */
  function cornerStats(picture) {
    let max = 0;
    let over40 = 0;
    let sum = 0;
    let n = 0;
    for (let y = 0; y < 200; y += 1)
      for (let x = 0; x < 400; x += 1) {
        const l = LUMA(picture.data, (y * picture.width + x) * 3);
        max = Math.max(max, l);
        if (l > 40) over40 += 1;
        sum += l;
        n += 1;
      }
    return { mean: round(sum / n, 2), max: round(max, 1), over40 };
  }
  const cornerClean = (stats) => stats.over40 === 0 && stats.max <= 25;
  const frameBackground = (page) =>
    ev(page, () => {
      const frame = document.querySelector('#mx-intro .mx-frame');
      return frame ? getComputedStyle(frame).backgroundImage : null;
    });
  const songPlaying = (page) =>
    ev(page, () =>
      window.__mxqa.elements.some(
        (el) =>
          el.localName === 'audio' && !el.paused && el.getAttribute('src'),
      ),
    );
  /** The progress shown, read back from a light layer's animated opacity. */
  const EMBER = LOOK.layers.find((layer) => layer.id === 'ember');
  function shownProgress(opacity) {
    const curve = EMBER?.opacity ?? [];
    for (let i = 1; i < curve.length; i += 1) {
      const [p0, v0] = curve[i - 1];
      const [p1, v1] = curve[i];
      if (opacity <= v1 + 1e-9 && v1 > v0)
        return p0 + ((p1 - p0) * (opacity - v0)) / (v1 - v0);
    }
    return curve.length ? curve.at(-1)[0] : null;
  }
  const emberOpacity = (page) =>
    ev(page, () => {
      const el = document.querySelector('#mx-intro [data-mx-layer="ember"]');
      return el ? Number(getComputedStyle(el).opacity) : null;
    });

  /** The side lights out of the picture (a style rule; nothing else moves). */
  const sidesHidden = async (page) => {
    await page.addStyleTag({
      content: '#mx-intro .mx-side { display: none !important; }',
    });
    await sleep(100);
  };

  async function underLightRun() {
    if (!wanted(options, 'under-light')) return;
    let browser = await browserFor({ sound: true });
    try {
      // A real run (not a frozen page): the last picture before the finale.
      const { page } = await pageFor(browser);
      if (!(await toLoading(page))) {
        check('under-light: the loading page', false, await state(page));
        return;
      }
      await sleep(1200);
      const background = await frameBackground(page);
      check(
        'under-light: frame 0 is gone under the loading page (the frame has no picture)',
        background === 'none',
        { background },
      );
      // The side lights light the window's edges by design (SPEC 17.1 point
      // 2): hidden here, so what is measured is what lies under the page.
      await sidesHidden(page);
      const cast = await screencast(page, { format: 'png' });
      await waitState(page, 'finale', 30000);
      const frames = await cast.stop();
      const finaleAt = timeline(await records(page), 'data-mx-state').find(
        ([, v]) => v === 'finale',
      )?.[0];
      const last = frames.filter((f) => f.pageMs < finaleAt - 30).at(-1);
      if (!last) check('under-light: a picture before the finale', false);
      else {
        const picture = await decode(last.buffer);
        fs.writeFileSync(shotPath('under-light-peak'), last.buffer);
        const top = meanLuma(picture, { x: 0, y: 0, w: picture.width, h: 100 });
        const corner = cornerStats(picture);
        check(
          'under-light: just before the finale the top 100 rows are black (mean at most 2.5)',
          top <= 2.5,
          { mean: round(top, 2) },
        );
        check(
          'under-light: a corner away from the light is as the short page (no star field)',
          cornerClean(corner),
          corner,
        );
      }
    } finally {
      await browser.close();
    }
    // The short page: the plate background goes once its own plate is up.
    browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=loading&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      const dropped = await waitFor(
        page,
        () => {
          const root = document.getElementById('mx-intro');
          return root && getComputedStyle(root).backgroundImage === 'none';
        },
        6000,
      );
      check(
        "under-light: the short page drops the root's plate background (the plate layer dims alone)",
        dropped,
      );
    } finally {
      await browser.close();
    }
    // A video that is missing, or a plate that is missing.
    for (const [label, file] of [
      ['video', '/intro/media/intro.mp4'],
      ['plate', '/intro/plate.png'],
    ]) {
      browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser, {
          rule: (request) =>
            new URL(request.url()).pathname === file ? { status: 404 } : null,
        });
        let crossed = null;
        if (label === 'video') {
          await page.goto(`${options.url}/?intro=film&welcome=0`, {
            waitUntil: 'domcontentloaded',
          });
          await waitState(page, 'loading', 15000);
        } else {
          await page.goto(`${options.url}/?intro=film&welcome=0`, {
            waitUntil: 'domcontentloaded',
          });
          await waitPlaying(page);
          await seek(page, 22.6);
          await waitFor(
            page,
            () => (window.__mxqa.video?.currentTime ?? 0) >= 23.8,
            8000,
          );
          crossed = await ev(page, () => {
            const v = window.__mxqa.video;
            return v ? Number(getComputedStyle(v).opacity) : null;
          });
          await waitState(page, 'loading', 10000);
        }
        await sleep(1500);
        await sidesHidden(page);
        const picture = await decode(await page.screenshot());
        const corner = cornerStats(picture);
        const background = await frameBackground(page);
        check(
          `under-light: ${label} missing: no star field on the loading page`,
          cornerClean(corner) && (background === 'none' || background === null),
          { ...corner, background },
        );
        if (label === 'plate')
          check(
            'under-light: plate missing: the video is not cross-faded to nothing (it plays on to its own fade)',
            crossed === null || crossed > 0.9,
            { videoOpacityAt23_8: crossed },
          );
      } finally {
        await browser.close();
      }
    }
  }

  async function veilLightRun() {
    if (!wanted(options, 'veil-light')) return;
    for (const host of ['web', 'overlay']) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser);
        if (host === 'web') {
          if (!(await toLoading(page))) {
            check('veil-light: the loading page', false, await state(page));
            continue;
          }
        } else {
          await page.goto(`${options.url}/dev/intro-shell/?timeline=fast`, {
            waitUntil: 'domcontentloaded',
          });
          await waitPlaying(page);
          await seek(page, 22.6);
          await waitState(page, 'loading', 15000);
        }
        const box = await frameOf(page);
        await waitState(page, 'finale', 30000);
        const cast = await screencast(page, { format: 'png' });
        const finaleAt = await ev(page, () => performance.now());
        await sleep(700);
        const blends = await ev(page, () =>
          [
            ...document.querySelectorAll(
              '#mx-intro .mx-veil-rim, #mx-intro .mx-veil-core',
            ),
          ].map((el) => getComputedStyle(el).mixBlendMode),
        );
        await sleep(900);
        const frames = await cast.stop();
        check(
          `veil-light (${host}): every glow of the white is added light (plus-lighter)`,
          blends.length >= 2 && blends.every((b) => b === 'plus-lighter'),
          blends,
        );
        const rect = letteringRect(box, 1);
        let start = null;
        let lowest = Infinity;
        let white = false;
        for (const frame of frames) {
          if (frame.pageMs < finaleAt - 20) continue;
          const picture = await decode(frame.buffer);
          const luma = meanLuma(picture, rect);
          start ??= luma;
          lowest = Math.min(lowest, luma);
          if (lumaStats(picture).min >= 250) {
            white = true;
            break;
          }
        }
        check(
          `veil-light (${host}): the lettering never darkens on the way to white`,
          white && start !== null && lowest >= start - 1,
          { start: round(start, 1), lowest: round(lowest, 1), white },
        );
      } finally {
        await browser.close();
      }
    }
  }

  async function pointerRun() {
    if (!wanted(options, 'pointer')) return;
    for (const [label, address] of [
      ['the reveal', '/?intro=film&welcome=0'],
      ['the plain fade', '/?intro=loading&welcome=0'],
    ]) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser);
        if (label === 'the reveal') {
          if (!(await toLoading(page, address))) {
            check('pointer: the loading page', false, await state(page));
            continue;
          }
          await waitState(page, 'finale', 30000);
          await waitFor(
            page,
            () =>
              document
                .getElementById('mx-intro')
                ?.classList.contains('mx-passive'),
            4000,
          );
        } else {
          await page.goto(`${options.url}${address}`, {
            waitUntil: 'domcontentloaded',
          });
          await waitState(page, 'finale', 30000);
        }
        await sleep(80);
        const seen = await ev(page, () => {
          const root = document.getElementById('mx-intro');
          window.__mxqa.clickTargets = [];
          document.addEventListener(
            'click',
            (event) =>
              window.__mxqa.clickTargets.push(
                Boolean(event.target.closest?.('#mx-intro')),
              ),
            true,
          );
          return {
            root: Boolean(root),
            pointerEvents: root ? getComputedStyle(root).pointerEvents : null,
            hit: Boolean(
              document.elementFromPoint(720, 450)?.closest('#mx-intro'),
            ),
          };
        });
        await page.mouse.click(720, 450);
        const targets = await ev(page, () => window.__mxqa.clickTargets);
        check(
          `pointer: from ${label} on, a click goes to the app`,
          !seen.hit &&
            (!seen.root || seen.pointerEvents === 'none') &&
            targets.length > 0 &&
            targets.every((inRoot) => !inRoot),
          { ...seen, targets },
        );
      } finally {
        await browser.close();
      }
    }
  }

  async function keysUnderRun() {
    if (!wanted(options, 'keys-under')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      if (!(await toLoading(page))) {
        check('keys-under: the loading page', false, await state(page));
        return;
      }
      await waitFor(
        page,
        () =>
          ['ready', 'uncovered', 'settled'].includes(
            document.documentElement.getAttribute('data-mx-boot'),
          ),
        15000,
      );
      const before = await ev(page, () => {
        const qa = window.__mxqa;
        qa.heard = [];
        for (const name of ['click', 'pointerdown', 'mousedown', 'wheel'])
          for (const capture of [true, false])
            document.addEventListener(name, () => qa.heard.push(name), capture);
        const a = document.activeElement;
        return a ? `${a.localName}#${a.id}.${a.className}` : null;
      });
      for (const key of ['Tab', 'Tab', 'Tab', 'Enter', 'Tab', 'Space'])
        await page.keyboard.press(key);
      await page.mouse.click(720, 450);
      await page.mouse.wheel({ deltaY: 300 });
      await sleep(250);
      const after = await ev(page, () => {
        const a = document.activeElement;
        return {
          active: a ? `${a.localName}#${a.id}.${a.className}` : null,
          heard: window.__mxqa.heard,
          state: document.documentElement.getAttribute('data-mx-state'),
          inert: document.body.inert === true,
          rootShown: Boolean(
            document.getElementById('mx-intro') &&
            !document
              .getElementById('mx-intro')
              .classList.contains('mx-passive'),
          ),
        };
      });
      check(
        'keys-under: Tab, Enter and Space under the cover press nothing and move no focus; clicks and wheel on the root reach no document listener',
        after.rootShown && after.active === before && after.heard.length === 0,
        { before, ...after },
      );
      check(
        'keys-under: the app beneath is inert while the cover is shown (SPEC 11.10 point 55)',
        after.inert === true,
        { inert: after.inert },
      );
    } finally {
      await browser.close();
    }
  }

  async function staleTimingsRun() {
    if (!wanted(options, 'stale-timings')) return;
    const huge = Object.fromEntries(
      [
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
      ].map((stage) => [stage, 60000]),
    );
    for (const kind of ['loading', 'full']) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser);
        await page.evaluateOnNewDocument(
          (text) => {
            try {
              localStorage.setItem('gev:intro-timings:v1', text);
            } catch {
              // No storage.
            }
          },
          JSON.stringify({ full: huge, loading: huge }),
        );
        if (kind === 'full') await toLoading(page);
        else
          await page.goto(`${options.url}/?intro=loading&welcome=0`, {
            waitUntil: 'domcontentloaded',
          });
        // When the app is uncovered: the root lets presses through (the
        // reveal of the full finale, or the short page's plain fade).
        await ev(page, () => {
          window.__mxqaReveal = null;
          const watch = () => {
            const root = document.getElementById('mx-intro');
            if (
              window.__mxqaReveal === null &&
              root?.classList.contains('mx-passive')
            )
              window.__mxqaReveal = performance.now();
          };
          new MutationObserver(watch).observe(document.documentElement, {
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
          });
          watch();
        });
        await waitState(page, 'finale', 50000);
        await waitFor(page, () => window.__mxqaReveal !== null, 5000);
        const revealed = await ev(page, () => window.__mxqaReveal);
        const rec = await records(page);
        const at = (name, value) =>
          timeline(rec, name).find(([, v]) => v === value)?.[0];
        const settled = at('data-mx-boot', 'settled');
        const finale = at('data-mx-state', 'finale');
        const takeover = at('data-mx-state', 'logo');
        // The finale never waits for the beat; its first part may be
        // stretched or squeezed so that full white falls on the beat (SPEC
        // 12.9 point 1): the reveal moves by that change (data-mx-beat,
        // signed), and by nothing else.
        const said = timeline(rec, 'data-mx-beat')[0]?.[1];
        const change = said === undefined ? 0 : Number(said);
        const due =
          kind === 'full'
            ? Math.max(takeover + 4000, settled + 600)
            : settled + 300;
        const revealDue =
          kind === 'full'
            ? due +
              LOOK.finale.veilDelayMs +
              LOOK.finale.veilInMs +
              change +
              LOOK.finale.holdMs
            : due;
        check(
          `stale-timings (${kind}): stored timings of a 60 s start never keep a settled app waiting`,
          Number.isFinite(finale) &&
            Number.isFinite(settled) &&
            Number.isInteger(change) &&
            Math.abs(change) <= 30000 / (SONG_RAW?.beat?.bpm ?? 120) + 1 &&
            finale <= due + 400 &&
            Number.isFinite(revealed) &&
            revealed <= revealDue + 400,
          {
            settledToFinaleMs: round(finale - settled, 0),
            changeMs: change,
            lateMs: round(finale - due, 0),
            revealLateMs: Number.isFinite(revealed)
              ? round(revealed - revealDue, 0)
              : null,
          },
        );
      } finally {
        await browser.close();
      }
    }
  }

  async function slowStartRun() {
    if (!wanted(options, 'slow-start')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          /\/node_modules\/\.vite\/deps\/cesium\.js/.test(request.url())
            ? 'hold'
            : null,
      });
      if (!(await toLoading(page))) {
        check('slow-start: the loading page', false, await state(page));
        return;
      }
      const began = Date.now();
      const sample = async (seconds) => {
        await sleep(Math.max(0, seconds * 1000 - (Date.now() - began)));
        const opacity = await emberOpacity(page);
        return opacity === null ? null : shownProgress(opacity);
      };
      const at3 = await sample(3);
      const at12 = await sample(12);
      const at20 = await sample(20);
      info('slow-start: shown progress at 3, 12 and 20 s of a held start', [
        round(at3, 3),
        round(at12, 3),
        round(at20, 3),
      ]);
      check(
        'slow-start: the light still builds while the start hangs (above 0.2 after 20 s, still rising)',
        at20 > 0.2 && at20 > at12 && at12 >= at3,
        { at3, at12, at20 },
      );
      // The 45 s limit: the old loader is there the moment the root goes.
      const seen = await waitFor(
        page,
        () =>
          document.getElementById('mx-intro')?.classList.contains('mx-passive'),
        40000,
      );
      // Hidden by opacity under the cover (SPEC 13.1 point 11e): both
      // must say it is there from the fade on.
      const during = await ev(page, () => {
        const loader = document.getElementById('loading-screen');
        if (!loader) return null;
        const style = getComputedStyle(loader);
        return style.visibility === 'visible' && Number(style.opacity) > 0.99
          ? 'visible'
          : `${style.visibility} ${style.opacity}`;
      });
      await waitFor(page, () => !document.getElementById('mx-intro'), 5000);
      const after = await ev(page, () => {
        const loader = document.getElementById('loading-screen');
        return {
          visibility: loader ? getComputedStyle(loader).visibility : null,
          opacity: loader ? getComputedStyle(loader).opacity : null,
          state: document.documentElement.getAttribute('data-mx-state'),
        };
      });
      check(
        'slow-start: at the 45 s limit the old loader is there from the fade on (no bare app, no pop afterwards)',
        seen && during === 'visible' && after.visibility === 'visible',
        { during, ...after },
      );
    } finally {
      await browser.close();
    }
  }

  async function slowVideoRun() {
    if (!wanted(options, 'slow-video')) return;
    const file = fs.readFileSync(
      path.join(ROOT, 'public/intro/media/intro.mp4'),
    );
    /** The video served in range pieces at a given rate. */
    const throttled =
      (bitsPerSecond, chunk = 192 * 1024) =>
      (request) => {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range || '');
        const start = range ? Number(range[1]) : 0;
        const end = Math.min(
          file.length - 1,
          start + chunk - 1,
          range && range[2] ? Number(range[2]) : Infinity,
        );
        const body = file.subarray(start, end + 1);
        return new Promise((resolve) =>
          setTimeout(resolve, (body.length * 8 * 1000) / bitsPerSecond),
        ).then(() =>
          request.respond({
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${file.length}`,
              'Accept-Ranges': 'bytes',
            },
            contentType: 'video/mp4',
            body,
          }),
        );
      };
    for (const mbit of [3, 40]) {
      const browser = await browserFor({ sound: true });
      try {
        const respond = throttled(mbit * 1e6);
        const { page } = await pageFor(browser, {
          rule: (request) =>
            new URL(request.url()).pathname === '/intro/media/intro.mp4'
              ? { respond }
              : null,
        });
        await page.goto(`${options.url}/?intro=film&welcome=0`, {
          waitUntil: 'domcontentloaded',
        });
        await waitFor(
          page,
          () =>
            document.documentElement.getAttribute('data-mx-state') !== 'video',
          mbit === 3 ? 12000 : 9000,
        );
        if (mbit !== 3) await sleep(3000);
        const events = await ev(page, () => window.__mxqa.mediaEvents);
        const plays = await ev(
          page,
          () => window.__mxqa.plays.filter((p) => p[1] === 'video').length,
        );
        const firstPlaying = events.findIndex(([name]) => name === 'playing');
        const waitsWhilePlaying =
          firstPlaying < 0
            ? 0
            : events
                .slice(firstPlaying)
                .filter(
                  ([name, , phase]) => name === 'waiting' && phase === 'video',
                ).length;
        if (mbit === 3) {
          const left = await ev(page, () =>
            document.documentElement.getAttribute('data-mx-state'),
          );
          check(
            'slow-video (3 Mbit/s): no stutter: skipped calmly to the logo, or played without a wait',
            left !== 'video' && waitsWhilePlaying === 0,
            { plays, waitsWhilePlaying, state: left, events: events.length },
          );
        } else {
          check(
            'slow-video (40 Mbit/s): the video plays',
            plays >= 1 && firstPlaying >= 0 && waitsWhilePlaying === 0,
            { plays, waitsWhilePlaying },
          );
        }
      } finally {
        await browser.close();
      }
    }
  }

  async function busyTakeoverRun() {
    if (!wanted(options, 'busy-takeover')) return;
    // Headless Chrome does not always draw while a page's main thread is
    // blocked: up to three tries for one that drew during the block.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser);
        await page.goto(`${options.url}/?intro=film&welcome=0`, {
          waitUntil: 'domcontentloaded',
        });
        if (!(await waitPlaying(page))) {
          check('busy-takeover: the video plays', false);
          return;
        }
        await seek(page, 22.4);
        await waitFor(
          page,
          () => (window.__mxqa.video?.currentTime ?? 0) >= 22.7,
          8000,
        );
        const box = await frameOf(page);
        const cast = await screencast(page, { format: 'png' });
        await waitFor(
          page,
          () => (window.__mxqa.video?.currentTime ?? 0) >= 23.2,
          8000,
        );
        // A long task on the page's main thread.
        await ev(page, () => {
          const end = performance.now() + 1200;
          while (performance.now() < end) {
            // Busy.
          }
        });
        await waitState(page, 'loading', 10000);
        await sleep(300);
        const frames = await cast.stop();
        const log = (await ev(page, () => window.__mxqa.frames)).map(
          ([at, mediaTime]) => [at, mediaTime],
        );
        const rect = letteringRect(box, 1);
        const samples = [];
        for (const frame of frames) {
          const t = mediaTimeAt(log, frame.pageMs);
          if (t === null || t < 23.0 || t > 24.6) continue;
          samples.push({ t, luma: meanLuma(await decode(frame.buffer), rect) });
        }
        const during = samples.filter((s) => s.t > 23.4 && s.t < 24.35);
        const base = samples[0]?.luma ?? 0;
        const lowest = Math.min(...samples.map((s) => s.luma));
        if (during.length < 10 && attempt < 3) continue;
        if (during.length < 10) {
          skip(
            'busy-takeover',
            `the browser drew ${during.length} frames during the long task in 3 tries`,
          );
          return;
        }
        info(
          'busy-takeover: lettering brightness against media time',
          samples
            .filter((x, i) => i % 4 === 0 || x.luma < base * 0.9)
            .map((x) => [round(x.t, 2), round(x.luma, 0)]),
        );
        check(
          'busy-takeover: a 1.2 s long task at 23.2 s: the lettering stays lit through the takeover (the cross-fade runs without the main thread)',
          lowest >= base * 0.9,
          {
            attempt,
            framesDuringTask: during.length,
            at23: round(base, 1),
            lowest: round(lowest, 1),
          },
        );
        return;
      } finally {
        await browser.close();
      }
    }
  }

  /** Escape held down for 2 s: one press, then the key's own repeats. */
  async function holdEscape(page) {
    const cdp = await page.createCDPSession();
    const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    // Held for 2 s: repeats go on past the second after the skip in which
    // a second press counts as the same gesture (SPEC 11.10 point 58).
    for (let i = 0; i < 40; i += 1) {
      await sleep(50);
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        autoRepeat: true,
        ...key,
      });
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await cdp.detach().catch(() => {});
  }

  async function escapeHeldRun() {
    if (!wanted(options, 'escape-held')) return;
    // Held down: the first press skips, the repeats are nothing.
    let browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await sleep(1500);
      await holdEscape(page);
      await waitState(page, 'loading', 5000);
      await sleep(1500);
      check(
        'escape-held: a held Escape skips once and keeps the song',
        await songPlaying(page),
        await state(page),
      );
    } finally {
      await browser.close();
    }
    // The same in the Mac overlay's page (dev/intro-shell; the shell lets
    // the key's repeats through to it): SPEC 13.1 point 11b.
    browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/dev/intro-shell/?timeline=none`, {
        waitUntil: 'domcontentloaded',
      });
      await waitFor(
        page,
        () => window.mxShellStandIn.sent.some((m) => m.name === 'playing'),
        10000,
      );
      await sleep(1500);
      await holdEscape(page);
      await waitState(page, 'loading', 5000);
      await sleep(1500);
      const sent = await ev(page, () =>
        window.mxShellStandIn.sent.map((m) => m.name),
      );
      check(
        'escape-held: in the overlay page a held Escape skips once and keeps the song',
        (await songPlaying(page)) && sent.includes('video-done'),
        { state: (await state(page)).state, sent },
      );
    } finally {
      await browser.close();
    }
    // Escape while the lettering fades in: a late skip, not a silence.
    browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 22.6);
      await waitState(page, 'logo', 10000);
      await page.keyboard.press('Escape');
      await sleep(1600);
      check(
        'escape-held: an Escape while the lettering fades in keeps the song',
        await songPlaying(page),
        await state(page),
      );
    } finally {
      await browser.close();
    }
  }

  async function linksRun() {
    if (!wanted(options, 'links')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page, requests } = await pageFor(browser);
      await page.goto(
        `${options.url}/?intro=1&welcome=0#lat=35.6812&lon=139.7671`,
        { waitUntil: 'domcontentloaded' },
      );
      await sleep(1500);
      const got = await ev(page, () => ({
        mode: document.documentElement.getAttribute('data-mx-intro'),
        played: sessionStorage.getItem('gev:intro-played:v1'),
        video: Boolean(document.querySelector('#mx-intro video')),
      }));
      // The short page's own song is asked for (SPEC 17.2 point 7); nothing
      // of the film is.
      const media = requests.filter((url) => /\.mp4|\.mp3/.test(url));
      check(
        'links: a link that carries a view gets the short page: no film, no once-per-tab mark',
        got.mode === 'loading' &&
          !got.video &&
          got.played === null &&
          media.every((url) => /\/loading\.mp3(\?|$)/.test(url)),
        { ...got, media },
      );
    } finally {
      await browser.close();
    }
    // A share link (/share/<code>) carries its view too; one that cannot be
    // opened says so, and its notice does not start at once under the
    // short page (SPEC 13.1 point 11e): the app waits for its start cover,
    // which the opening's root still is (the old loader is hidden by
    // opacity, never read as gone), up to its own limit of 1 s (the
    // app's rule; the opening cannot hold it longer without changing the
    // app). And a story link: the short page fades as the app starts the
    // story.
    for (const [label, address] of [
      ['a share link that cannot be opened', '/share/zzzzzz?intro=1'],
      ['a story link', '/?intro=1&story=orbital-watch'],
      // The Stories landing counts as a story link (SPEC 15.1 point 5).
      ['a story landing link (?stories)', '/?intro=1&stories'],
    ]) {
      const b = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(b);
        await page.goto(`${options.url}${address}`, {
          waitUntil: 'domcontentloaded',
        });
        // Every 40 ms: the root (shown, going, gone), the notice, the story.
        const seen = [];
        const t0 = Date.now();
        while (Date.now() - t0 < 30000) {
          const now = await ev(page, () => {
            const root = document.getElementById('mx-intro');
            const notice = [...document.querySelectorAll('body *')].find(
              (el) =>
                el.childElementCount === 0 &&
                /can.t be opened/.test(el.textContent) &&
                el.getClientRects().length > 0 &&
                getComputedStyle(el).visibility === 'visible',
            );
            return {
              t: Math.round(performance.now()),
              mode: document.documentElement.getAttribute('data-mx-intro'),
              root: root
                ? root.classList.contains('mx-passive')
                  ? 'going'
                  : 'shown'
                : 'gone',
              notice: Boolean(notice),
              story: document.body.classList.contains('stories-mode'),
            };
          }).catch(() => null);
          if (now) seen.push(now);
          if (now?.root === 'gone' && (now.notice || now.story)) break;
          await sleep(40);
        }
        const first = (key) => seen.find((s) => s[key])?.t ?? null;
        const going =
          seen.find((s) => s.root !== 'shown' && s.mode === 'loading')?.t ??
          null;
        const what = label.startsWith('a story') ? 'story' : 'notice';
        const began = first(what);
        const shownWhile = seen.filter((s) => s[what] && s.root === 'shown');
        const boot = timeline(await records(page), 'data-mx-boot');
        const readyAt = boot.find(([, v]) => v === 'ready')?.[0] ?? null;
        const detail = {
          began,
          going,
          readyAt: readyAt === null ? null : round(readyAt, 0),
          underCoverMs: shownWhile.length
            ? shownWhile.at(-1).t - shownWhile[0].t
            : 0,
        };
        if (what === 'story')
          check(
            `links: ${label}: the short page, and the story begins only when the page is going or gone`,
            seen[0]?.mode === 'loading' &&
              began !== null &&
              going !== null &&
              began >= going - 120,
            detail,
          );
        else
          check(
            `links: ${label}: the short page, and the notice waits for the start cover (not at once under it)`,
            seen[0]?.mode === 'loading' &&
              began !== null &&
              readyAt !== null &&
              began >= readyAt + 800,
            detail,
          );
      } finally {
        await b.close();
      }
    }
  }

  async function welcomeRun() {
    if (!wanted(options, 'welcome')) return;
    // The card opens only when the address asks for it (?welcome=1, the
    // owner's word of 2026-11-29): without it no card comes after the
    // opening, and the keys reach the app at once.
    for (const [label, address, shell] of [
      ['the short loading page', '/?intro=loading', null],
      ['the splash (the whole opening without the film)', '/?intro=full', null],
      ["the Mac overlay's dark ending", '/', 'overlay'],
    ]) {
      const b = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(b, { shell });
        await page.goto(`${options.url}${address}`, {
          waitUntil: 'domcontentloaded',
        });
        if (shell) {
          await waitFor(
            page,
            () =>
              document.documentElement.getAttribute('data-mx-boot') ===
              'settled',
            60000,
          );
          await ev(page, () =>
            document.documentElement.setAttribute(
              'data-mx-handoff',
              'cover-dark',
            ),
          );
          await waitFor(
            page,
            () =>
              document.documentElement.getAttribute('data-mx-veil') === 'up',
            3000,
          );
          await ev(page, () =>
            document.documentElement.setAttribute('data-mx-handoff', 'go'),
          );
        }
        const ended = await waitFor(
          page,
          () =>
            !document.getElementById('mx-intro') &&
            document.documentElement.getAttribute('data-mx-boot') === 'settled',
          60000,
        );
        // The card would have come by now (it fades in as the root goes).
        await sleep(1500);
        const card = await ev(page, () => {
          const el = document.getElementById('first-run-launcher');
          return el
            ? {
                visibility: getComputedStyle(el).visibility,
                opacity: Number(getComputedStyle(el).opacity),
              }
            : null;
        });
        await page.keyboard.press('Slash');
        await sleep(300);
        const focus = await ev(page, () => ({
          active: document.activeElement?.localName ?? null,
          inert: document.body.inert === true,
        }));
        check(
          `welcome: without ?welcome=1 no first-run card after ${label}, and the keys reach the app`,
          ended &&
            (card === null ||
              card.visibility !== 'visible' ||
              card.opacity < 0.01) &&
            focus.active === 'input' &&
            !focus.inert,
          { ended, card, focus },
        );
      } finally {
        await b.close();
      }
    }
    // With ?welcome=1 the card comes after the opening.
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/?intro=loading&welcome=1`, {
        waitUntil: 'domcontentloaded',
      });
      let seenUnder = false;
      let existedUnder = false;
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        const now = await ev(page, () => {
          const items = [
            ...document.querySelectorAll('[data-gev-view="welcome"] > *'),
          ];
          return {
            root: Boolean(document.getElementById('mx-intro')),
            count: items.length,
            visible: items.some(
              (el) => getComputedStyle(el).visibility === 'visible',
            ),
          };
        }).catch(() => null);
        if (!now) continue;
        if (!now.root) break;
        if (now.count) existedUnder = true;
        if (now.visible) seenUnder = true;
        await sleep(60);
      }
      // A fresh profile asked with ?welcome=1 always gets the card (a card
      // that never comes is a failure, not a reason to skip).
      await waitFor(
        page,
        () => Boolean(document.getElementById('first-run-launcher')),
        4000,
      );
      await sleep(700);
      const after = await ev(page, () => {
        const card = document.getElementById('first-run-launcher');
        return card
          ? {
              visibility: getComputedStyle(card).visibility,
              opacity: Number(getComputedStyle(card).opacity),
            }
          : null;
      });
      check(
        'welcome: the first-run card is out of sight while the root is there, and comes in after it',
        !seenUnder &&
          after !== null &&
          after.visibility === 'visible' &&
          after.opacity > 0.9,
        { seenUnder, existedUnder, after },
      );
      await cardAnswers(page, 'the short loading page');
    } finally {
      await browser.close();
    }
    // The whole opening (Escape skips the film): the card has the keyboard.
    let full = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(full);
      await page.goto(`${options.url}/?intro=film&welcome=1`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await sleep(1200);
      await page.keyboard.press('Escape');
      await waitFor(page, () => !document.getElementById('mx-intro'), 60000);
      await cardAnswers(page, 'the full opening');
    } finally {
      await full.close();
    }
    // The page under the Mac overlay: after cover and go the card fades in
    // as the root goes (SPEC 13.1 point 1) and has the keyboard (11a).
    full = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(full, { shell: 'overlay' });
      await page.goto(`${options.url}/?welcome=1`, {
        waitUntil: 'domcontentloaded',
      });
      await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-boot') === 'settled',
        30000,
      );
      // The card is made under the stand-by (its focus call is lost there).
      await waitFor(
        page,
        () =>
          document
            .getElementById('first-run-launcher')
            ?.classList.contains('visible'),
        6000,
      );
      await ev(page, () =>
        document.documentElement.setAttribute('data-mx-handoff', 'cover'),
      );
      await waitFor(
        page,
        () => document.documentElement.getAttribute('data-mx-veil') === 'up',
        3000,
      );
      // The card's opacity on every frame from the root's removal on.
      await ev(page, () => {
        window.__mxCard = [];
        const html = document.documentElement;
        new MutationObserver((_, observer) => {
          if (document.getElementById('mx-intro')) return;
          observer.disconnect();
          const from = performance.now();
          const sample = () => {
            const card = document.getElementById('first-run-launcher');
            window.__mxCard.push([
              Math.round(performance.now() - from),
              card ? Number(getComputedStyle(card).opacity) : null,
            ]);
            if (performance.now() - from < 450) requestAnimationFrame(sample);
          };
          sample();
        }).observe(html, { childList: true });
        html.setAttribute('data-mx-handoff', 'go');
      });
      await waitFor(page, () => !document.getElementById('mx-intro'), 4000);
      await sleep(700);
      const samples = await ev(page, () => window.__mxCard);
      const between = new Set(
        samples
          .filter(([ms, o]) => ms <= 400 && o > 0.001 && o < 0.999)
          .map(([, o]) => o.toFixed(3)),
      );
      check(
        'welcome: under the Mac overlay the card fades in as the root goes (three values between 0 and 1 within 0.4 s)',
        between.size >= 3,
        { distinct: between.size, samples: samples.slice(0, 12) },
      );
      await cardAnswers(
        page,
        'the page under the Mac overlay, after cover and go',
      );
    } finally {
      await full.close();
    }
    // The host's run held back: flags.js's failsafe removes the root, and
    // the card still gets the keyboard (SPEC 15.1 point 4).
    full = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(full, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/intro/hosts/pageRun.js'
            ? 'hold'
            : null,
      });
      await page.goto(`${options.url}/?intro=loading&welcome=1`, {
        waitUntil: 'domcontentloaded',
      });
      const gone = await waitFor(
        page,
        () =>
          !document.getElementById('mx-intro') &&
          document.documentElement.getAttribute('data-mx-intro') === 'off' &&
          !document.documentElement.hasAttribute('data-mx-alive'),
        30000,
      );
      if (!gone)
        check(
          "welcome: with the host's run held back, flags.js's failsafe removes the root",
          false,
          await state(page),
        );
      else await cardAnswers(page, "flags.js's failsafe (the host held back)");
    } finally {
      await full.close();
    }
  }

  /**
   * After the opening the first-run card has the keyboard: its main button
   * is focused and Enter moves the card on (SPEC 13.1 point 11a). Without
   * the opening that is what the app does by itself.
   */
  async function cardAnswers(page, label) {
    const up = await waitFor(
      page,
      () =>
        document
          .getElementById('first-run-launcher')
          ?.classList.contains('visible') &&
        !document.getElementById('mx-intro'),
      8000,
    );
    if (!up) {
      // A fresh profile asked with ?welcome=1 always gets the card.
      check(`welcome: after ${label} the first-run card is up`, false, {
        card: await ev(page, () =>
          Boolean(document.getElementById('first-run-launcher')),
        ),
        root: await ev(page, () =>
          Boolean(document.getElementById('mx-intro')),
        ),
      });
      return;
    }
    await sleep(600);
    const read = () =>
      ev(page, () => {
        const active = document.activeElement;
        return {
          primary: Boolean(active?.hasAttribute?.('data-first-run-primary')),
          active: active ? active.localName : null,
          title: document
            .getElementById('first-run-title')
            ?.textContent?.trim(),
        };
      });
    const before = await read();
    await page.keyboard.press('Enter');
    await sleep(900);
    const after = await read();
    check(
      `welcome: after ${label} the card's main button has the keyboard and Enter moves the card on`,
      before.primary && Boolean(after.title) && after.title !== before.title,
      { before, after },
    );
  }

  // ── the dark ending under the Mac overlay (SPEC 18) ─────────────────────
  /** Where the look table puts the sharp lettering in a w x h window. */
  const tableNameBox = (w, h) => {
    const map = frameMapping(w, h, LOOK.frame);
    return {
      x: map.x + LOOK.wordmark.x * map.scale,
      y: map.y + LOOK.wordmark.y * map.scale,
      w: LOOK.wordmark.w * map.scale,
      h: LOOK.wordmark.h * map.scale,
    };
  };
  const boxApart = (a, b) =>
    a && b
      ? Math.max(...['x', 'y', 'w', 'h'].map((k) => Math.abs(a[k] - b[k])))
      : Infinity;
  /** The box of the pixels at least `floor` bright (null: none). */
  function brightBox(picture, floor = 240) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < picture.height; y += 1)
      for (let x = 0; x < picture.width; x += 1)
        if (LUMA(picture.data, (y * picture.width + x) * 3) >= floor) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /**
   * A page under the stand-in for the shell (data-mx-shell="overlay"),
   * settled, with the stand-by's own lettering read, then covered dark.
   */
  async function darkCovered(
    browser,
    { width = 1440, height = 900, reduced = false } = {},
  ) {
    const made = await pageFor(browser, {
      shell: 'overlay',
      width,
      height,
      reduced,
    });
    const { page } = made;
    await page.goto(`${options.url}/?welcome=0`, {
      waitUntil: 'domcontentloaded',
    });
    const settled = await waitFor(
      page,
      () => document.documentElement.getAttribute('data-mx-boot') === 'settled',
      60000,
    );
    // The fonts and the header's layout settle before the handoff, as they
    // have in the real app by the time the shell covers.
    await sleep(800);
    const boxOf = (selector) =>
      ev(
        page,
        (s) => {
          const r = document.querySelector(s)?.getBoundingClientRect();
          return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
        },
        selector,
      );
    // The ink of the lettering's paths (the union of their boxes): the
    // stand-by's svg spans the whole frame, the cover's only the name.
    const inkOf = (selector) =>
      ev(
        page,
        (s) => {
          const rects = [...document.querySelectorAll(`${s} path`)].map((el) =>
            el.getBoundingClientRect(),
          );
          if (!rects.length) return null;
          const x = Math.min(...rects.map((r) => r.left));
          const y = Math.min(...rects.map((r) => r.top));
          return {
            x,
            y,
            w: Math.max(...rects.map((r) => r.right)) - x,
            h: Math.max(...rects.map((r) => r.bottom)) - y,
          };
        },
        selector,
      );
    const standby = await inkOf('#mx-intro .mx-wordmark svg');
    await ev(page, () =>
      document.documentElement.setAttribute('data-mx-handoff', 'cover-dark'),
    );
    const up = await waitFor(
      page,
      () => document.documentElement.getAttribute('data-mx-veil') === 'up',
      3000,
    );
    await sleep(150);
    const name = await boxOf('#mx-intro [data-mx-cover="name"]');
    const nameInk = await inkOf('#mx-intro [data-mx-cover="name"]');
    return { ...made, settled, up, standby, name, nameInk };
  }

  /**
   * "go", and every frame for 2.4 s: the cover, its black's and the name's
   * opacity, the name's box, the header title's opacity (as drawn: its
   * animations included) and its box. `before` runs in the page first
   * with the title element (to plant a case); `during` 100 ms after go.
   */
  async function goSampled(page, { before = null, during = null } = {}) {
    await ev(
      page,
      (beforeSource, duringSource) => {
        const title = document.getElementById('title-wordmark');
        window.__mxTitle = title;
        window.__mxTitleStyle = title ? title.style.opacity : null;
        if (beforeSource) new Function('title', beforeSource)(title);
        window.__mxHome = [];
        const from = performance.now();
        const box = (el) => {
          const r = el?.getBoundingClientRect();
          return r ? [r.x, r.y, r.width, r.height] : null;
        };
        const sample = () => {
          const root = document.getElementById('mx-intro');
          const name = root?.querySelector('[data-mx-cover="name"]');
          const black = root?.querySelector('[data-mx-cover="black"]');
          window.__mxHome.push({
            ms: Math.round(performance.now() - from),
            root: Boolean(root),
            rootOpacity: root ? Number(getComputedStyle(root).opacity) : null,
            black: black ? Number(getComputedStyle(black).opacity) : null,
            name: box(name),
            nameOpacity: name ? Number(getComputedStyle(name).opacity) : null,
            title: title ? Number(getComputedStyle(title).opacity) : null,
            titleBox: box(title),
          });
          if (performance.now() - from < 2400) requestAnimationFrame(sample);
        };
        document.documentElement.setAttribute('data-mx-handoff', 'go');
        sample();
        if (duringSource)
          setTimeout(() => new Function('title', duringSource)(title), 100);
      },
      before,
      during,
    );
    await sleep(2600);
    return ev(page, () => ({
      samples: window.__mxHome,
      styleBefore: window.__mxTitleStyle,
      styleAfter: window.__mxTitle ? window.__mxTitle.style.opacity : null,
    }));
  }
  const goneAtOf = (samples) => samples.find((s) => !s.root)?.ms ?? null;

  async function nameHomeRun() {
    if (!wanted(options, 'name-home')) return;
    const browser = await browserFor({ sound: true });
    try {
      // The dark cover holds the name where the overlay drew it: the look
      // table's box (the frame's cover rule, the narrow-window rule) and
      // the stand-by's own lettering; only the name is bright on black.
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ]) {
        const c = await darkCovered(browser, { width, height });
        const expected = tableNameBox(width, height);
        const picture = await decode(await c.page.screenshot());
        const bright = brightBox(picture);
        const corners = Math.max(
          ...[
            [0, 0],
            [width - 30, 0],
            [0, height - 30],
            [width - 30, height - 30],
          ].map(([x, y]) => meanLuma(picture, { x, y, w: 30, h: 30 })),
        );
        const inside =
          bright !== null &&
          bright.x >= expected.x - 2 &&
          bright.y >= expected.y - 2 &&
          bright.x + bright.w <= expected.x + expected.w + 2 &&
          bright.y + bright.h <= expected.y + expected.h + 2 &&
          bright.w >= expected.w * 0.9;
        check(
          `name-home: at ${width}x${height} the dark cover holds the lettering on black at the look table's place and size (and the stand-by's)`,
          c.settled &&
            c.up &&
            boxApart(c.name, expected) <= 0.5 &&
            boxApart(c.nameInk, c.standby) <= 1 &&
            inside &&
            corners <= 5,
          {
            name: c.name,
            table: expected,
            standbyInk: c.standby,
            nameInk: c.nameInk,
            bright,
            corners: round(corners, 1),
          },
        );
        if (width === 1440) {
          // "go": the name goes home to the header's title.
          const { samples, styleBefore, styleAfter } = await goSampled(c.page);
          const goneAt = goneAtOf(samples);
          const onWay = samples.filter(
            (s) => s.root && s.ms >= 50 && s.nameOpacity >= 0.99,
          );
          const last = samples.at(-1);
          const lastDrawn = samples.filter((s) => s.root && s.name).at(-1);
          const t = last?.titleBox;
          const n = lastDrawn?.name;
          const landed =
            Boolean(t && n) &&
            Math.abs(n[0] - t[0]) <= 3 &&
            n[1] >= t[1] - 3 &&
            n[1] + n[3] <= t[1] + t[3] + 3 &&
            n[2] >= t[2] * 0.85 &&
            n[2] <= t[2] * 1.05;
          check(
            'name-home: at "go" the title is hidden while the name is on its way and shown at the end',
            onWay.length >= 10 &&
              onWay.every((s) => s.title !== null && s.title <= 0.02) &&
              last.title >= 0.99 &&
              styleAfter === styleBefore,
            {
              onWay: onWay.length,
              titleOnWay: [...new Set(onWay.map((s) => s.title))].slice(0, 5),
              titleEnd: last?.title,
              styleBefore,
              styleAfter,
            },
          );
          check(
            'name-home: the name glides and lands on the title, the black dissolves, the cover is gone within 1.6 s',
            goneAt !== null &&
              goneAt <= 1600 &&
              landed &&
              boxApart(
                samples[0].name && {
                  x: samples[0].name[0],
                  y: samples[0].name[1],
                  w: samples[0].name[2],
                  h: samples[0].name[3],
                },
                expected,
              ) <= 0.5 &&
              lastDrawn.black !== null &&
              lastDrawn.black <= 0.05,
            {
              goneAt,
              first: samples[0].name,
              lastName: n,
              lastBlack: lastDrawn?.black,
              title: t,
            },
          );
          const errors = c.consoleLines.filter((line) => !appNoise(line));
          check(
            'name-home: console clean',
            errors.length === 0,
            errors.slice(0, 5),
          );
        }
        await c.page.close();
      }
      // The even fade (SPEC 18 point 4): the name stays in place and fades
      // with the black over 0.7 s; the title is never hidden.
      for (const [label, opts, before] of [
        ['with reduced motion', { reduced: true }, null],
        ['with no title in the page', {}, "title.removeAttribute('id')"],
      ]) {
        const c = await darkCovered(browser, opts);
        const { samples, styleAfter, styleBefore } = await goSampled(c.page, {
          before,
        });
        const goneAt = goneAtOf(samples);
        const drawn = samples.filter((s) => s.root && s.name);
        const still = drawn.every(
          (s) =>
            boxApart(
              { x: s.name[0], y: s.name[1], w: s.name[2], h: s.name[3] },
              c.name,
            ) <= 0.5,
        );
        const fades = drawn.map((s) => s.rootOpacity);
        const between = new Set(
          fades.filter((o) => o > 0.02 && o < 0.98).map((o) => o.toFixed(2)),
        );
        const falling = fades.every(
          (o, i) => i === 0 || o <= fades[i - 1] + 1e-6,
        );
        check(
          `name-home: ${label} the even fade: the name stays in place and fades with the black, gone within 1.6 s, the title shown`,
          goneAt !== null &&
            goneAt >= 550 &&
            goneAt <= 1600 &&
            still &&
            falling &&
            between.size >= 5 &&
            samples.every((s) => s.title === null || s.title >= 0.99) &&
            styleAfter === styleBefore,
          {
            goneAt,
            still,
            falling,
            between: between.size,
            titleLow: samples.filter((s) => s.title !== null && s.title < 0.99)
              .length,
          },
        );
        await c.page.close();
      }
      // The title is always shown again: its animations cut off 100 ms after
      // go, the limit of 1.5 s brings it back.
      {
        const c = await darkCovered(browser);
        const { samples, styleAfter, styleBefore } = await goSampled(c.page, {
          during: 'title.getAnimations().forEach((a) => a.cancel())',
        });
        const hidden = samples.some((s) => s.title !== null && s.title <= 0.02);
        const shownAt = samples.find(
          (s, i) => i > 0 && s.ms > 150 && s.title >= 0.99,
        )?.ms;
        check(
          "name-home: the title's animations cut off: the title is shown again by the 1.5 s limit",
          hidden &&
            shownAt !== undefined &&
            shownAt <= 1700 &&
            samples.at(-1).title >= 0.99 &&
            styleAfter === styleBefore,
          { hidden, shownAt, end: samples.at(-1).title, styleAfter },
        );
        await c.page.close();
      }
    } finally {
      await browser.close();
    }
  }

  async function coverLimitRun() {
    if (!wanted(options, 'cover-limit')) return;
    // A cover that gets no go; the white goes with the web's reveal.
    let browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { shell: 'overlay' });
      await page.goto(`${options.url}/`, { waitUntil: 'domcontentloaded' });
      await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-boot') === 'settled',
        30000,
      );
      const coveredAt = await ev(page, () => {
        document.documentElement.setAttribute('data-mx-handoff', 'cover');
        return performance.now();
      });
      await waitFor(
        page,
        () => document.documentElement.getAttribute('data-mx-veil') === 'up',
        2000,
      );
      const shaped = await waitFor(
        page,
        () =>
          /radial-gradient/.test(
            document.getElementById('mx-intro')?.style.maskImage ?? '',
          ),
        8000,
      );
      const goneAt = (await waitFor(
        page,
        () => !document.getElementById('mx-intro'),
        5000,
      ))
        ? await ev(page, () => performance.now())
        : null;
      check(
        'cover-limit: a white cover without "go" goes by itself after 5 s, opening from the name as the web reveal does',
        shaped &&
          goneAt !== null &&
          goneAt - coveredAt >= 5000 &&
          goneAt - coveredAt <= 7500,
        { shaped, ms: goneAt === null ? null : round(goneAt - coveredAt, 0) },
      );
    } finally {
      await browser.close();
    }
    // A document that starts covered: the failsafe leaves the cover.
    browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { shell: 'overlay' });
      await page.evaluateOnNewDocument(() => {
        const set = () => {
          if (!document.documentElement) return false;
          document.documentElement.setAttribute('data-mx-handoff', 'cover');
          return true;
        };
        if (!set())
          new MutationObserver((_, observer) => {
            if (set()) observer.disconnect();
          }).observe(document, { childList: true });
      });
      await page.goto(`${options.url}/`, { waitUntil: 'domcontentloaded' });
      await waitFor(page, () => performance.now() > 4600, 8000);
      const at46 = await ev(page, () => ({
        root: Boolean(document.getElementById('mx-intro')),
        intro: document.documentElement.getAttribute('data-mx-intro'),
      }));
      check(
        'cover-limit: a cover written before the scripts survives the 4 s failsafe',
        at46.root,
        at46,
      );
    } finally {
      await browser.close();
    }
  }

  async function introCssRun() {
    if (!wanted(options, 'intro-css')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/intro/intro.css'
            ? { status: 404 }
            : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      const off = await waitFor(
        page,
        () => document.documentElement.getAttribute('data-mx-intro') === 'off',
        6000,
      );
      const started = await waitFor(
        page,
        () => Boolean(document.querySelector('canvas')),
        40000,
      );
      const s = await state(page);
      check(
        'intro-css: intro.css missing: the opening gives way at once and the app starts',
        off && started && !s.root && s.gate === 'open',
        s,
      );
    } finally {
      await browser.close();
    }
  }

  async function tailRun() {
    if (!wanted(options, 'tail')) return;
    for (const how of [
      'Escape',
      'hidden',
      'own-sound',
      'muted-video',
      'radio',
    ]) {
      const browser = await browserFor({ sound: true });
      try {
        const { page } = await pageFor(browser);
        if (!(await toLoading(page))) {
          check('tail: the loading page', false, await state(page));
          continue;
        }
        await waitState(page, 'finale', 30000);
        await waitFor(page, () => !document.getElementById('mx-intro'), 5000);
        const inTail = await songPlaying(page);
        const t0 = Date.now();
        if (how === 'hidden') {
          // SPEC 17.2 point 10: a hidden page pauses the song that plays on
          // (0.3 s), and it goes on when the page is seen again.
          await ev(page, () => window.__mxqa.setHidden(true));
          const paused = await waitFor(
            page,
            () =>
              !window.__mxqa.elements.some(
                (el) =>
                  el.localName === 'audio' &&
                  !el.paused &&
                  el.getAttribute('src'),
              ),
            2000,
          );
          const ms = Date.now() - t0;
          const kept = await ev(page, () =>
            document.documentElement.getAttribute('data-mx-state'),
          );
          await sleep(1000);
          await ev(page, () => window.__mxqa.setHidden(false));
          const again = await waitFor(
            page,
            () =>
              window.__mxqa.elements.some(
                (el) =>
                  el.localName === 'audio' &&
                  !el.paused &&
                  el.getAttribute('src'),
              ),
            2000,
          );
          check(
            "tail: a hidden page pauses the song's tail within 0.6 s, and it goes on when seen again",
            inTail && paused && ms <= 600 && kept === 'finale' && again,
            { inTail, ms, state: kept, again },
          );
          continue;
        }
        if (how === 'muted-video' || how === 'radio') {
          // SPEC 17.2 point 9, the judge's finding of 29 November: a video
          // that plays muted is not heard and leaves the song alone until it
          // is unmuted; the radio plays from `new Audio()`, outside the
          // document, whose play event reaches no listener of the page, so
          // the radio's own code (src/layers/radio/playback.js, loaded from
          // the dev server with a stand-in for its layer's state) says so.
          const other = await ev(
            page,
            async (kind) => {
              // Three seconds of silence, as a file an element can play.
              const n = 24000;
              const bytes = new Uint8Array(44 + n);
              const view = new DataView(bytes.buffer);
              const text = (at, s) =>
                [...s].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
              text(0, 'RIFF');
              view.setUint32(4, 36 + n, true);
              text(8, 'WAVEfmt ');
              view.setUint32(16, 16, true);
              view.setUint16(20, 1, true);
              view.setUint16(22, 1, true);
              view.setUint32(24, 8000, true);
              view.setUint32(28, 8000, true);
              view.setUint16(32, 1, true);
              view.setUint16(34, 8, true);
              text(36, 'data');
              view.setUint32(40, n, true);
              bytes.fill(128, 44);
              const url = URL.createObjectURL(
                new Blob([bytes], { type: 'audio/wav' }),
              );
              let element;
              if (kind === 'muted-video') {
                element = document.createElement('video');
                element.muted = true;
                document.body.appendChild(element);
              } else {
                const { createPlayback } =
                  await import('/src/layers/radio/playback.js');
                const radio = {
                  _audio: null,
                  _voiceDucked: false,
                  _userVolume: 0.5,
                  _playGeneration: 1,
                  _audioStationId: 'qa',
                  _activePlaybackAttempt: { generation: 1, stationId: 'qa' },
                  _audioState: 'loading',
                  _tuningAwaitingStationId: null,
                };
                createPlayback({
                  state: radio,
                  services: {},
                  parts: {
                    presentation: { emitState() {} },
                    tuningNoise: { clearRadioTuningNoise() {} },
                  },
                  source: {},
                }).installAudio();
                element = radio._audio;
              }
              element.loop = true;
              element.src = url;
              window.__qaOther = element;
              await element.play();
              return {
                playing: !element.paused,
                muted: element.muted,
                inPage: element.isConnected,
              };
            },
            how,
          );
          const t1 = Date.now();
          const songOnly = () =>
            ev(page, () =>
              window.__mxqa.elements.some(
                (el) =>
                  el.localName === 'audio' &&
                  el !== window.__qaOther &&
                  !el.paused &&
                  el.getAttribute('src'),
              ),
            );
          let stayed = null;
          let t2 = t1;
          if (how === 'muted-video') {
            await sleep(1800);
            stayed = await songOnly();
            t2 = Date.now();
            await ev(page, () => {
              window.__qaOther.muted = false;
            });
          }
          const done = await waitState(page, 'done', 2900);
          const ms = Date.now() - t2;
          const songLeft = await songOnly();
          await ev(page, () => window.__qaOther?.pause());
          check(
            how === 'muted-video'
              ? "tail: a video that plays muted leaves the song's tail alone; unmuted, the song gives way within 1.4 s"
              : "tail: the radio (an element outside the page): the song's tail gives way within 1.4 s",
            inTail &&
              other?.playing === true &&
              (how === 'muted-video'
                ? other.muted === true && stayed === true
                : other.inPage === false) &&
              done &&
              ms <= 1400 &&
              !songLeft,
            { inTail, other, stayed, ms, songLeft },
          );
          continue;
        }
        if (how === 'Escape') await page.keyboard.press('Escape');
        else
          // SPEC 17.2 point 9: another media element of the page starts to
          // play (a second of silence): the song gives way over 1 s.
          await ev(page, () => {
            const other = document.createElement('audio');
            other.src =
              'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
            document.body.appendChild(other);
            other.play().catch(() => {});
          });
        const limit = how === 'Escape' ? 600 : 1400;
        const done = await waitState(page, 'done', limit + 1500);
        const ms = Date.now() - t0;
        const after = await state(page);
        const songLeft = await songPlaying(page);
        check(
          how === 'Escape'
            ? "tail: Escape in the song's tail stops it within 0.6 s"
            : "tail: another sound of the page: the song's tail gives way within 1.4 s",
          inTail && done && ms <= limit && !songLeft,
          { inTail, ms, playing: after.playing, contexts: after.contexts },
        );
      } finally {
        await browser.close();
      }
    }
  }

  async function fadeUpRun() {
    if (!wanted(options, 'fade-up')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        // Frame 0 late from both its sources (the picture and the video).
        rule: (request) =>
          ['/intro/poster.webp', '/intro/media/intro.mp4'].includes(
            new URL(request.url()).pathname,
          )
            ? { delayMs: 1000 }
            : null,
      });
      const cast = await screencast(page, { format: 'jpeg', quality: 90 });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      // Frames from before the page's own document are the blank tab's.
      const opened =
        (await ev(page, () => performance.timeOrigin)) - cast.origin;
      await sleep(1800);
      const frames = await cast.stop();
      const means = [];
      for (const frame of frames) {
        if (frame.pageMs < Math.max(0, opened)) continue;
        const picture = await decode(frame.buffer);
        if (picture.width !== 1440) continue;
        const stats = lumaStats(picture);
        // The browser's empty white page before the first paint, also when
        // it is still drawn at its first size of 800 x 600 in the larger
        // window (seen once in a whole run under load: a mean of 94.44,
        // which is 800 x 600 / (1440 x 900) of white), its top left white.
        if (stats.min >= 250 || LUMA(picture.data, 0) >= 250) continue;
        means.push([round(frame.pageMs, 0), stats.mean]);
      }
      const full = Math.max(...means.map(([, m]) => m));
      // The rise up to the first picture at 90 % of its brightness: a fade
      // shows pictures on the way; a pop goes from black to it at once.
      const top = means.findIndex(([, m]) => m >= 0.9 * full);
      const rise = top >= 0 ? means.slice(0, top + 1) : means;
      let jump = 0;
      for (let i = 1; i < rise.length; i += 1)
        jump = Math.max(jump, rise[i][1] - rise[i - 1][1]);
      const between = rise.filter(
        ([, m]) => m > 0.1 * full && m < 0.9 * full,
      ).length;
      check(
        'fade-up: frame 0 late: the first picture comes up from black, no pop',
        means.length >= 3 && full > 3 && between >= 2 && jump <= 0.6 * full,
        {
          frames: means.length,
          fullMean: round(full, 2),
          largestStep: round(jump, 2),
          picturesOnTheWay: between,
          first: means.slice(0, 8).map(([t, m]) => [t, round(m, 2)]),
        },
      );
    } finally {
      await browser.close();
    }
  }

  // ── The song seen in the light (SPEC 12.1 to 12.4, checks of 12.8) ──────

  const LETTER_NAMES = (LOOK.wordmark.paths ?? []).map(
    (path, i) => `${path.letter || '?'}${i === 6 ? '(2)' : ''}`,
  );
  const letterName = (k) => LETTER_NAMES[k] ?? `letter ${k + 1}`;

  /**
   * The song time (s) where letter `hi`'s light stands most above letter
   * `lo`'s, as the letters show it (the look's limits on each step).
   */
  function songMoment(hi, lo, { from = 20, to = 70 } = {}) {
    const bands = letterBands(LOOK.wordmark.letters.length);
    const a = voiceLevels(SONG.bands[bands[hi]], SONG_LOOK.voices);
    const b = voiceLevels(SONG.bands[bands[lo]], SONG_LOOK.voices);
    let best = null;
    const end = Math.min(a.length, Math.round(to * SONG.fps));
    for (let i = Math.round(from * SONG.fps); i < end; i += 1)
      if (!best || a[i] - b[i] > best.d)
        best = { d: a[i] - b[i], t: i / SONG.fps, hi: a[i], lo: b[i] };
    return best;
  }

  /**
   * The breathing's level at song time t as the page plays it (look.js
   * breathKeyframes: the loudness curve's peaks in groups, linear between
   * them), so a picture stepped at 60 per second breathes as the page does.
   */
  function breathEnvAt(t) {
    const values = ENVELOPE?.values;
    if (!Array.isArray(values) || values.length < 2) return 1;
    const fps = ENVELOPE.fps || 30;
    const group = Math.max(1, Math.ceil(values.length / 1500));
    const levels = [];
    for (let i = 0; i < values.length; i += group)
      levels.push(Math.max(...values.slice(i, i + group)) / 255);
    const duration = values.length / fps;
    const x =
      ((((t % duration) + duration) % duration) / duration) *
      (levels.length - 1);
    const i = Math.min(levels.length - 2, Math.floor(x));
    return levels[i] + (levels[i + 1] - levels[i]) * (x - i);
  }

  /** The first song time (s) where the kick is at rest (the box unswollen). */
  const KICK_REST =
    SONG && SONG.kick.indexOf(0) >= 0 ? SONG.kick.indexOf(0) / SONG.fps : 0;

  /**
   * A full opening on its loading page with the song heard and the app held
   * back (no stage arrives: the page waits, up to its 45 s limit).
   */
  async function songPage(
    browser,
    {
      width = 1920,
      height = 1080,
      dpr = 1,
      reduced = false,
      signal = false,
    } = {},
  ) {
    const made = await pageFor(browser, {
      width,
      height,
      dpr,
      reduced,
      signal,
      rule: (request) =>
        new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
    });
    await made.page.goto(`${options.url}/?intro=film&welcome=0`, {
      waitUntil: 'domcontentloaded',
    });
    if (!(await waitPlaying(made.page)))
      throw new Error('the video did not play');
    await seek(made.page, 20.5);
    // The light's first stretch is set up at the takeover; from 'loading'
    // on no new progress animation comes (no stage arrives).
    if (!(await waitState(made.page, 'loading', 15000)))
      throw new Error('no loading page');
    return made;
  }

  /**
   * The song's animations now and how far each is from the clock of what
   * is heard (ms): the song's clock (the first audio element's, or with
   * `playing` the one that plays now, after the guard's hand-over) less the
   * output's latency the page says it uses (data-mx-latency, SPEC 12.9
   * point 2). `rawWorst`: the same against the song's clock itself.
   * Only the running ones count: the page makes them before they are
   * needed and keeps them through a pause, paused and held at rest (SPEC
   * 13.2 points 13 and 13a); `held` says how many are kept so.
   */
  const songNow = (page, playing = false) =>
    ev(
      page,
      (playing) => {
        const audios = (window.__mxqa.elements || []).filter(
          (element) => element.localName === 'audio',
        );
        const audio = playing
          ? (audios.filter((element) => !element.paused).at(-1) ?? null)
          : audios[0];
        const t = audio ? audio.currentTime * 1000 : null;
        const said = document.documentElement.getAttribute('data-mx-latency');
        const latency = Number.isFinite(Number(said)) ? Number(said) : 0;
        // The animations' clock is the time of the frame being made, a little
        // before now: the song's time then.
        const lag = performance.now() - document.timeline.currentTime;
        const all = document
          .getAnimations()
          .filter(
            (a) => typeof a.id === 'string' && a.id.startsWith('mx-song-'),
          );
        const list = all.filter((a) => a.playState === 'running');
        const away = (a, shift) => {
          const d = a.effect.getTiming().duration;
          if (t === null || !(d > 0) || a.currentTime === null) return null;
          const shown = ((a.currentTime % d) + d) % d;
          const want = (((t - lag - shift) % d) + d) % d;
          const x = Math.abs(shown - want);
          return Math.min(x, d - x);
        };
        const offsets = list.map((a) => away(a, latency));
        const raw = list.map((a) => away(a, 0)).filter((x) => x !== null);
        const kinds = {};
        for (const a of list) {
          const kind = a.id.split('-')[2];
          kinds[kind] = (kinds[kind] ?? 0) + 1;
        }
        return {
          t: t === null ? null : Math.round(t),
          paused: audio ? audio.paused : null,
          count: list.length,
          running: list.length,
          held: all.length - list.length,
          kinds,
          latency: said,
          worst: offsets.some((x) => x !== null)
            ? Math.round(Math.max(...offsets.filter((x) => x !== null)))
            : null,
          rawWorst: raw.length ? Math.round(Math.max(...raw)) : null,
          rawBest: raw.length ? Math.round(Math.min(...raw)) : null,
        };
      },
      playing,
    );

  /** The song's clock held: the page no longer hears the song's events. */
  const holdSong = (page) =>
    ev(page, () => {
      const audio = (window.__mxqa.elements || []).find(
        (element) => element.localName === 'audio',
      );
      if (!audio || window.__mxqaSongHeld) return Boolean(audio);
      window.__mxqaSongHeld = true;
      for (const name of [
        'playing',
        'seeked',
        'timeupdate',
        'pause',
        'volumechange',
      ])
        audio.addEventListener(
          name,
          (event) => event.stopImmediatePropagation(),
          true,
        );
      return true;
    });

  /**
   * Freeze the loading page with the song in it: the light at progress p
   * as freezeAt does (the breathing at the song's own loudness at t, or at
   * `breath` when given), the song's animations at song time t, and the
   * song's light switched by parts (voices: the letters' lights at their
   * progress factor or off; thump: the swell at t or at rest; sparks: at
   * their factor or off; kick: the kick light at its factor or off;
   * sides: the side lights at their values at p or off; sideFlare (as
   * kick unless given): the side lights' flare on the kick at t or at
   * rest). `gates: false` leaves the factors as the page set them.
   */
  async function freezeSong(
    page,
    {
      p,
      t,
      voices = true,
      thump = true,
      sparks = true,
      kick = true,
      sides = true,
      sideFlare = kick,
      gates = true,
      drift = 20,
      breath = null,
    },
  ) {
    await holdSong(page);
    const env = breath ?? breathEnvAt(t);
    const values = {};
    for (const layer of LOOK.layers) {
      const v = layerAt(layer, p);
      values[layer.id] = {
        opacity: v.opacity,
        transform: transformOf(v),
        breath: 1 - layer.pulse + layer.pulse * env,
        shift: layer.drift
          ? ((((layer.drift.direction * drift) / layer.drift.periodSec) % 1) +
              1) %
            1
          : null,
      };
    }
    await ev(
      page,
      (
        values,
        voiceGate,
        sparkGate,
        gates,
        t,
        thumpAt,
        kickGate,
        side,
        sideAt,
      ) => {
        const root = document.getElementById('mx-intro');
        const song = (a) =>
          typeof a.id === 'string' && a.id.startsWith('mx-song-');
        for (const animation of root.getAnimations({ subtree: true }))
          if (!song(animation)) animation.cancel();
        if (side)
          for (const outer of root.querySelectorAll('.mx-side')) {
            outer.style.visibility = '';
            outer.style.opacity = String(side.opacity);
            outer.style.transform = side.transform;
          }
        for (const outer of root.querySelectorAll('.mx-layer')) {
          const v = values[outer.dataset.mxLayer];
          if (!v) continue;
          outer.style.visibility = '';
          outer.style.opacity = String(v.opacity);
          if (!outer.classList.contains('mx-tile'))
            outer.style.transform = v.transform;
          const inner = outer.querySelector(':scope > .mx-breath');
          if (inner) inner.style.opacity = String(v.breath);
          const strip = outer.querySelector('.mx-drift');
          if (strip && v.shift !== null)
            strip.style.transform = `translateX(${-50 + v.shift * 50}%)`;
        }
        if (gates) {
          for (const gate of root.querySelectorAll('.mx-voices'))
            gate.style.opacity = String(voiceGate);
          for (const gate of root.querySelectorAll('.mx-spark-gate'))
            gate.style.opacity = String(sparkGate);
          for (const gate of root.querySelectorAll('.mx-kick-gate'))
            gate.style.opacity = String(kickGate);
        }
        for (const animation of root.getAnimations({ subtree: true })) {
          if (!song(animation)) continue;
          const d = animation.effect.getTiming().duration;
          animation.pause();
          const at = animation.id.startsWith('mx-song-thump')
            ? thumpAt
            : animation.id.startsWith('mx-song-side')
              ? sideAt
              : t;
          animation.currentTime = (((at * 1000) % d) + d) % d;
        }
        for (const spot of root.querySelectorAll('.mx-glint-spot'))
          spot.style.opacity = '0';
      },
      values,
      voices ? voiceFactor(SONG_LOOK, p) : 0,
      sparks ? curveAt(SONG_LOOK.sparks.progress, p) : 0,
      gates,
      t,
      thump ? t : KICK_REST,
      kick ? curveAt(SONG_LOOK.kick.progress, p) : 0,
      sides ? sideValues(p) : { opacity: 0, transform: 'none' },
      sideFlare ? t : KICK_REST,
    );
    await ev(
      page,
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  }

  /**
   * Until the song's light really runs. The page makes the song's
   * animations early and lets them run for 0.4 s, unseen, before they are
   * needed (the warm-up, SPEC 13.2 point 13), then holds them at rest; a
   * page frozen in that moment would look lit and stay dark. So the
   * letters' animations must still run 0.5 s after they were first seen
   * running, with no rest animation on a letter's light.
   */
  async function waitSongLight(page, timeout = 8000) {
    const lit = () => {
      const all = document.getAnimations();
      const running = all.some(
        (a) =>
          typeof a.id === 'string' &&
          a.id.startsWith('mx-song-voice') &&
          a.playState === 'running',
      );
      const resting = all.some(
        (a) =>
          !(typeof a.id === 'string' && a.id.startsWith('mx-song-')) &&
          a.effect?.target?.classList?.contains('mx-voice') &&
          a.playState !== 'idle',
      );
      return running && !resting;
    };
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (!(await waitFor(page, lit, Math.max(1, end - Date.now()))))
        return false;
      await sleep(500);
      if (await ev(page, lit).catch(() => false)) return true;
    }
    return false;
  }

  // ── song-data ──────────────────────────────────────────────────────────
  async function songDataRun() {
    if (!wanted(options, 'song-data')) return;
    const file = path.join(ROOT, 'src/intro/data/song.json');
    if (
      !check(
        'song-data: src/intro/data/song.json is there and drives the light',
        Boolean(SONG),
        { file },
      )
    )
      return;
    const frames = Math.ceil(SONG.duration * SONG.fps);
    const bar = (60 / SONG_RAW.beat.bpm) * SONG_RAW.beat.beatsPerBar;
    const offBar = SONG_RAW.starts.map((t) => {
      const x = (t - SONG_RAW.beat.firstBarAt) / bar;
      return Math.abs(x - Math.round(x)) * bar;
    });
    // The song as the page plays it: its length from the served file.
    const browser = await browserFor({ sound: true });
    let served = null;
    try {
      const { page } = await pageFor(browser);
      await page.goto(`${options.url}/intro/media/README.md`, {
        waitUntil: 'domcontentloaded',
      });
      served = await ev(
        page,
        (src) =>
          new Promise((resolve) => {
            const audio = document.createElement('audio');
            audio.preload = 'metadata';
            audio.onloadedmetadata = () => resolve(audio.duration);
            audio.onerror = () => resolve(null);
            audio.src = src;
            setTimeout(() => resolve(null), 10000);
          }),
        `${options.url}/intro/media/loading.mp3`,
      );
    } finally {
      await browser.close();
    }
    check(
      "song-data: eight bands of the song's length, bpm between 60 and 200, starts on bar starts",
      SONG.bands.length === 8 &&
        SONG.bands.every((band) => Math.abs(band.length - frames) <= 1) &&
        Number.isFinite(served) &&
        Math.abs(served - SONG.duration) <= 0.1 &&
        SONG_RAW.beat.bpm >= 60 &&
        SONG_RAW.beat.bpm <= 200 &&
        SONG_RAW.starts.length > 0 &&
        offBar.every((d) => d < 0.01) &&
        SONG_RAW.starts.every((t) => t <= SONG.duration - 12),
      {
        bands: SONG.bands.map((band) => band.length),
        dataSeconds: SONG.duration,
        songSeconds: served === null ? null : round(served, 3),
        beat: SONG_RAW.beat,
        starts: SONG_RAW.starts,
        largestOffBar: round(Math.max(0, ...offBar), 4),
        sparks: SONG.sparks.length,
      },
    );
    // SPEC 12.10 point 2: where a start enters the song, the letters have
    // something to play. A fast start's lit stretch (the letters' lights
    // nearly full, up to the finale), for the first start's entry and for
    // every entry the walk from start to start can take.
    const lit = fastStartLit(SONG_LOOK, {
      lightMs: Math.min(TIMES.lightMs, TIMES.letteringMs),
      minMs: TIMES.minTakeoverMs,
      expectMs: TIMES.expectMs,
      rampMs: TIMES.rampMs,
    });
    const entryOf = (place) =>
      songEntry({
        place,
        starts: SONG.starts,
        strong: SONG.strongStarts,
        first: SONG.firstStart,
        duration: SONG.duration,
      });
    const fadeMs = Math.min(
      TIMES.songOutMaxMs,
      Math.max(TIMES.songOutMinMs, TIMES.songOutBudgetMs - lit.toS * 1000),
    );
    const walk = [];
    let place = null;
    for (let i = 0; i < 12; i += 1) {
      const at = entryOf(place);
      if (!walk.includes(at)) walk.push(at);
      place = songPlaceAfter({
        atS: at + lit.toS,
        fadeMs,
        duration: SONG.duration,
      });
    }
    const entries = walk.map((at) => {
      const from = at + lit.fromS;
      const to = at + lit.toS;
      return {
        at,
        kicks: kicksOnBeats(SONG, from, to).kicks,
        halves: round(halvesApart(SONG, SONG_LOOK, from, to), 2),
      };
    });
    check(
      "song-data: the first start's entry and every entry of the walk hold two kicks on the beat and a name that plays left against right while the letters are lit (SPEC 12.10 point 2)",
      entryOf(null) === walk[0] &&
        entries.every((entry) => entry.kicks >= 2 && entry.halves > 0.3),
      {
        firstStart: SONG.firstStart,
        strongStarts: SONG.strongStarts,
        litAfterTakeoverS: [round(lit.fromS, 2), round(lit.toS, 2)],
        entries,
      },
    );
  }

  // ── song-letters ───────────────────────────────────────────────────────
  async function songLettersRun() {
    if (!wanted(options, 'song-letters')) return;
    if (!SONG) return skip('song-letters', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      const SIZE = { width: 1920, height: 1080 };
      const { page } = await songPage(browser, SIZE);
      await waitSongLight(page);
      const box = frameBox(SIZE.width, SIZE.height);
      const around = (k, pad = 14) => {
        const [a, b] = LOOK.wordmark.letters[k];
        return {
          x: box.x + (a - pad) * box.scale,
          y: box.y + (LOOK.wordmark.y - pad) * box.scale,
          w: (b - a + 2 * pad) * box.scale,
          h: (LOOK.wordmark.h + 2 * pad) * box.scale,
        };
      };
      // Progress 0, the page's own: every progress animation at its start
      // (the light's first stretch starts at progress 0), the song's light
      // at a loud moment. The letters' lights must add nothing; forced to
      // their full factor they would (so the picture can see them).
      const loud = songMoment(0, 7);
      await holdSong(page);
      await ev(
        page,
        (t) => {
          const root = document.getElementById('mx-intro');
          for (const a of root.getAnimations({ subtree: true })) {
            const target = a.effect?.target;
            if (typeof a.id === 'string' && a.id.startsWith('mx-song-')) {
              const d = a.effect.getTiming().duration;
              a.pause();
              a.currentTime = (t * 1000) % d;
            } else if (a.effect.getTiming().iterations === Infinity) {
              a.pause();
              a.currentTime = 0;
            } else if (
              target?.classList?.contains('mx-layer') ||
              target?.classList?.contains('mx-voices') ||
              target?.classList?.contains('mx-spark-gate')
            ) {
              a.pause();
              a.currentTime = 0;
            } else a.finish();
          }
          for (const spot of root.querySelectorAll('.mx-glint-spot'))
            spot.style.opacity = '0';
          return new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          );
        },
        loud.t,
      );
      const zeroGate = await ev(
        page,
        () =>
          getComputedStyle(document.querySelector('#mx-intro .mx-voices'))
            .opacity,
      );
      const p0 = await decode(await page.screenshot());
      await ev(page, () => {
        for (const g of document.querySelectorAll('#mx-intro .mx-voices'))
          g.style.display = 'none';
        return new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      const p0without = await decode(await page.screenshot());
      await ev(page, () => {
        for (const g of document.querySelectorAll('#mx-intro .mx-voices')) {
          g.style.display = '';
          for (const a of g.getAnimations()) a.cancel();
          g.style.opacity = '1';
        }
        return new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      const p0forced = await decode(await page.screenshot());
      const word = letteringRect(box, 1, 30);
      const none = difference(p0, p0without, word);
      const forced = difference(p0forced, p0without, word);
      check(
        'song-letters: at progress 0 no letter light at all (the page as without them)',
        Number(zeroGate) === 0 && none.max <= 2 && forced.mean > 1,
        { gate: zeroGate, withAgainstWithout: none, forcedOn: forced },
      );
      // One band high and another low: the light behind the first one's
      // letter is clearly brighter (the same picture with the letters'
      // lights off is the base; the swell and the sparks held off).
      for (const [hi, lo] of [
        [0, 7],
        [7, 0],
        [2, 5],
      ]) {
        const m = songMoment(hi, lo);
        await freezeSong(page, {
          p: 1,
          t: m.t,
          thump: false,
          sparks: false,
          kick: false,
        });
        const on = await decode(await page.screenshot());
        await freezeSong(page, {
          p: 1,
          t: m.t,
          voices: false,
          thump: false,
          sparks: false,
          kick: false,
        });
        const off = await decode(await page.screenshot());
        const gain = (k) => meanLuma(on, around(k)) - meanLuma(off, around(k));
        const gHi = gain(hi);
        const gLo = gain(lo);
        check(
          `song-letters: at ${round(m.t, 3)} s (band ${hi} at ${round(m.hi, 2)}, band ${lo} at ${round(m.lo, 2)}) the light behind ${letterName(hi)} is clearly brighter than behind ${letterName(lo)}`,
          gHi >= 6 && gHi >= 3 * Math.max(0.5, gLo),
          { brighterBy: [round(gHi, 2), round(gLo, 2)] },
        );
      }
      // The sharp letters measure the same with all of the song's light
      // (letters' lights, swell, kick light, sparks) and without any of it: the
      // lettering's own box does not move or grow, and inside the letters
      // (their own shape, from a picture of the lettering alone, one pixel
      // in from the edge) every pixel stays white.
      const many = songMoment(0, 7, { from: 30, to: 40 });
      const wordBox = () =>
        ev(page, () => {
          const r = document
            .querySelector('#mx-intro [data-mx-layer="wordmark"] svg')
            .getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        });
      await freezeSong(page, { p: 1, t: many.t });
      const on = await decode(await page.screenshot());
      const onBox = await wordBox();
      await freezeSong(page, {
        p: 1,
        t: many.t,
        voices: false,
        thump: false,
        sparks: false,
        kick: false,
      });
      const off = await decode(await page.screenshot());
      const offBox = await wordBox();
      await ev(page, () => {
        const root = document.getElementById('mx-intro');
        for (const el of root.querySelectorAll(
          '.mx-canvas, .mx-tile, .mx-frame > *, .mx-layer:not([data-mx-layer="wordmark"])',
        ))
          if (!el.closest('[data-mx-layer="wordmark"]'))
            el.style.visibility = 'hidden';
        return new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      const glyphs = await decode(await page.screenshot());
      const rect = letteringRect(box, 1, 2);
      const inside = (x, y) =>
        LUMA(glyphs.data, (y * glyphs.width + x) * 3) >= 250;
      let white = 0;
      let lost = 0;
      for (let y = Math.floor(rect.y); y < rect.y + rect.h; y += 1)
        for (let x = Math.floor(rect.x); x < rect.x + rect.w; x += 1) {
          if (
            !inside(x, y) ||
            !inside(x - 1, y) ||
            !inside(x + 1, y) ||
            !inside(x, y - 1) ||
            !inside(x, y + 1)
          )
            continue;
          white += 1;
          const i = (y * on.width + x) * 3;
          if (LUMA(on.data, i) < 250 || LUMA(off.data, i) < 250) lost += 1;
        }
      const moved = Math.max(...onBox.map((v, i) => Math.abs(v - offBox[i])));
      check(
        'song-letters: the sharp letters measure the same with and without the lights',
        moved <= 0.01 && white > 1000 && lost === 0,
        {
          letteringBoxMovedPx: round(moved, 3),
          insidePixels: white,
          insideNotWhite: lost,
        },
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-sync ──────────────────────────────────────────────────────────
  async function songSyncRun() {
    if (!wanted(options, 'song-sync')) return;
    if (!SONG) return skip('song-sync', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await sleep(800);
      const during = await songNow(page);
      await seek(page, 20.5);
      await waitState(page, 'logo', 15000);
      await waitSongLight(page);
      const samples = async (n, gap = 250) => {
        const list = [];
        for (let i = 0; i < n; i += 1) {
          await sleep(gap);
          list.push(await songNow(page));
        }
        return list;
      };
      const heard = await samples(6);
      const expected =
        LOOK.wordmark.letters.length * (1 + SONG_LOOK.voices.layers.length);
      const first = heard.at(-1);
      // Sparks only where the look makes them (song.sparks.peak; 0 since
      // SPEC 17.1 point 2: none); the side lights' flare, one per side.
      const sparks = SONG_LOOK.sparks.peak > 0 ? 2 : 0;
      const sides = LOOK.sides ? 2 : 0;
      const kicks = Object.values(SONG_LOOK.kick.layers).filter(
        (gain) => gain > 0,
      ).length;
      check(
        `song-sync: the letters' lights, the swell, the kick's light and the side lights' flare (${sides}) run only once the song is heard; sparks: ${sparks}`,
        during.count === 0 &&
          first.kinds.voice + first.kinds.stretch === expected &&
          first.kinds.thump >= 1 &&
          (first.kinds.kick ?? 0) === kicks &&
          (first.kinds.spark ?? 0) === sparks &&
          (first.kinds.side ?? 0) === sides &&
          first.running === first.count,
        { duringVideo: during.count, heard: first.kinds },
      );
      check(
        "song-sync: they follow the song's clock (within 60 ms)",
        heard.every((s) => s.worst !== null && s.worst <= 60),
        heard.map((s) => [s.t, s.worst]),
      );
      // Hidden: the song pauses, the light rests: no song animation runs.
      await ev(page, () => window.__mxqa.setHidden(true));
      await sleep(700);
      const hidden = await songNow(page);
      // A resumed song whose sound comes late (seen by the breaker: 'playing'
      // a quarter second before the time advances): from the next 'playing'
      // the song's clock stands for 250 ms, then goes on from there.
      await ev(page, () => {
        const audio = window.__mxqa.elements.find(
          (e) => e.localName === 'audio',
        );
        const real = Object.getOwnPropertyDescriptor(
          HTMLMediaElement.prototype,
          'currentTime',
        );
        let held = null;
        audio.addEventListener(
          'playing',
          () => {
            held = { at: performance.now(), from: real.get.call(audio) };
          },
          { once: true, capture: true },
        );
        Object.defineProperty(audio, 'currentTime', {
          configurable: true,
          get() {
            const now = real.get.call(this);
            if (!held) return now;
            if (performance.now() - held.at < 250) return held.from;
            return now - 0.25;
          },
          set(value) {
            real.set.call(this, value + (held ? 0.25 : 0));
          },
        });
      });
      await ev(page, () => window.__mxqa.setHidden(false));
      // From its first frame back (SPEC 13.2 point 13a): every 30 ms right
      // after the page is seen again, the light either still rests or runs
      // within 60 ms of what is heard (it starts once the clock moves).
      const early = [];
      for (let i = 0; i < 20; i += 1) {
        early.push(await songNow(page));
        await sleep(30);
      }
      await sleep(150);
      const back = await samples(4);
      const running = early.filter((s) => s.count > 0);
      check(
        'song-sync: hidden, the song pauses and its light rests; back, it follows the clock again (within 60 ms)',
        hidden.paused === true &&
          hidden.count === 0 &&
          back.every(
            (s) => s.count === first.count && s.worst !== null && s.worst <= 60,
          ),
        {
          hidden: [hidden.paused, hidden.count, hidden.held],
          back: back.map((s) => [s.t, s.count, s.worst]),
        },
      );
      check(
        'song-sync: back from hidden, the light is in step from its first frame: every 30 ms it rests or runs within 60 ms of what is heard (SPEC 13.2 point 13a)',
        running.length > 0 &&
          running.every((s) => s.worst !== null && s.worst <= 60),
        early.map((s) => [s.t, s.count, s.worst]),
      );
      // The loop: the song runs past its end and begins again.
      await ev(page, () => {
        const audio = window.__mxqa.elements.find(
          (e) => e.localName === 'audio',
        );
        audio.currentTime = audio.duration - 0.8;
      });
      await sleep(1500);
      const looped = await samples(4);
      check(
        'song-sync: after a loop of the song the light follows its clock (within 60 ms)',
        looped.every((s) => s.t < 4000 && s.worst !== null && s.worst <= 60),
        looped.map((s) => [s.t, s.worst]),
      );
      // Escape on the loading page silences the song: its light goes too.
      await sleep(600);
      await page.keyboard.press('Escape');
      await sleep(700);
      const silenced = await songNow(page);
      check(
        'song-sync: silenced by Escape, the light rests (no song animation runs)',
        silenced.count === 0,
        silenced,
      );
    } finally {
      await browser.close();
    }
    await songSyncRealRun();
    await songSyncStallRun();
  }

  /**
   * In the page, on every frame: how far the song's running animations are
   * from what is heard (the song's clock less data-mx-latency), the moment
   * the page was last seen again, and whether the song plays. A row is
   * [time, seen, lights running, worst light (ms), breathing running, worst
   * breathing (ms)].
   */
  function syncProbe() {
    const rows = (window.__mxqaSync = []);
    window.__mxqaShown = null;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible')
        window.__mxqaShown = performance.now();
    });
    const step = () => {
      const audios = (window.__mxqa.elements || []).filter(
        (element) => element.localName === 'audio',
      );
      const audio =
        audios.filter((element) => !element.paused).at(-1) ?? audios[0];
      const said = Number(
        document.documentElement.getAttribute('data-mx-latency'),
      );
      const latency = Number.isFinite(said) ? said : 0;
      const lag = performance.now() - document.timeline.currentTime;
      let running = 0;
      let worst = 0;
      let breathing = 0;
      let breathWorst = 0;
      if (audio && !audio.paused) {
        const t = audio.currentTime * 1000 - lag - latency;
        for (const a of document.getAnimations()) {
          if (a.playState !== 'running' || a.currentTime === null) continue;
          const timing = a.effect?.getTiming?.();
          const light = typeof a.id === 'string' && a.id.startsWith('mx-song-');
          // The breathing follows the song too (stage.js breathe).
          const breath =
            !light &&
            timing?.iterations === Infinity &&
            Boolean(a.effect.target?.classList?.contains('mx-breath'));
          if (!light && !breath) continue;
          const d = timing.duration;
          if (!(d > 0)) continue;
          const x = Math.abs(
            (((a.currentTime % d) + d) % d) - (((t % d) + d) % d),
          );
          if (light) {
            running += 1;
            worst = Math.max(worst, Math.min(x, d - x));
          } else {
            breathing += 1;
            breathWorst = Math.max(breathWorst, Math.min(x, d - x));
          }
        }
      }
      rows.push([
        Math.round(performance.now()),
        document.visibilityState === 'visible' ? 1 : 0,
        running,
        Math.round(worst),
        breathing,
        Math.round(breathWorst),
      ]);
      if (rows.length < 20000) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return true;
  }

  /**
   * The light in step from its first moments, measured on every frame in
   * the page (SPEC 15.1 point 3): from 150 ms after the song's light first
   * runs, and from 120 ms after a really hidden tab is seen again (another
   * tab in front, not the check's own switch), the lights run within 30 ms
   * of what is heard, or rest.
   */
  async function songSyncRealRun() {
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await ev(page, syncProbe);
      await seek(page, 20.5);
      await waitState(page, 'loading', 15000);
      await waitSongLight(page);
      await sleep(1500);
      const start = await ev(page, () => window.__mxqaSync.splice(0));
      const from = start.find(([, , running]) => running > 0)?.[0] ?? null;
      const after = (rows, ms) =>
        rows.filter(([t, seen, running]) => seen && running && t >= ms);
      const firstRows = from === null ? [] : after(start, from + 150);
      const outFirst = firstRows.filter(([, , , worst]) => worst > 30);
      check(
        "song-sync: the light's first start: from 150 ms after it first runs, every frame within 30 ms of what is heard",
        from !== null && firstRows.length >= 30 && outFirst.length === 0,
        {
          firstFrames: start
            .filter(([t]) => from !== null && t >= from && t < from + 300)
            .map(([t, , running, worst]) => [t - from, running, worst]),
          frames: firstRows.length,
          worstAfter150: firstRows.length
            ? Math.max(...firstRows.map(([, , , worst]) => worst))
            : null,
        },
      );
      const rounds = [];
      for (const hiddenMs of [1200, 2000]) {
        const other = await browser.newPage();
        await other.bringToFront();
        await sleep(hiddenMs);
        const hidden = await ev(page, () => document.visibilityState);
        await page.bringToFront();
        await sleep(1300);
        const shown = await ev(page, () => window.__mxqaShown);
        const rows = await ev(page, () => window.__mxqaSync.splice(0));
        await other.close();
        const back = shown === null ? [] : after(rows, shown + 120);
        const runsAt =
          shown === null
            ? null
            : (rows.find(([t, , running]) => t >= shown && running > 0)?.[0] ??
              null);
        rounds.push({
          hidden,
          runsAfterMs: runsAt === null ? null : runsAt - Math.round(shown),
          frames: back.length,
          worstFrom120: back.length
            ? Math.max(...back.map(([, , , worst]) => worst))
            : null,
          first: rows
            .filter(([t]) => shown !== null && t >= shown && t < shown + 300)
            .map(([t, , running, worst]) => [
              t - Math.round(shown),
              running,
              worst,
            ]),
        });
      }
      check(
        'song-sync: a really hidden tab, seen again: the light runs again within 1 s, and from 120 ms after it is seen every frame is within 30 ms of what is heard',
        rounds.every(
          (r) =>
            r.hidden === 'hidden' &&
            r.runsAfterMs !== null &&
            r.runsAfterMs <= 1000 &&
            r.frames >= 20 &&
            r.worstFrom120 <= 30,
        ),
        rounds,
      );
    } finally {
      await browser.close();
    }
  }

  /**
   * In the page: a busy loop of `ms` planted right before the song's next
   * time update(s), `times` of them in all. It runs in a listener on the
   * song's own element that comes before the page's (a capturing one), so
   * the page's update follows in the same task while the document's
   * timeline still stands at the frame before the stall. Each stall is
   * recorded as [start, end, the timeline at its end] (page ms).
   */
  function plantStall(ms) {
    const audios = (window.__mxqa.elements || []).filter(
      (element) => element.localName === 'audio',
    );
    const audio =
      audios.filter((element) => !element.paused).at(-1) ?? audios[0];
    if (!audio) return false;
    window.__mxqaStalls = [];
    window.__mxqaStallArmed = 0;
    audio.addEventListener(
      'timeupdate',
      () => {
        if (!(window.__mxqaStallArmed > 0)) return;
        window.__mxqaStallArmed -= 1;
        const from = performance.now();
        while (performance.now() - from < ms) {
          // Busy: no frame is made.
        }
        window.__mxqaStalls.push([
          from,
          performance.now(),
          document.timeline.currentTime,
        ]);
      },
      { capture: true },
    );
    return true;
  }

  /**
   * After a stall the lights never run ahead of the music (SPEC 16 point
   * 1): a busy loop of 400 ms planted right before a time update, eight
   * tries; from 120 ms after the stall on, every frame of the song's lights
   * and of the breathing is within 30 ms of what is heard, and so is every
   * frame before that, from the stall's end.
   */
  async function songSyncStallRun() {
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await ev(page, syncProbe);
      await seek(page, 20.5);
      await waitState(page, 'loading', 15000);
      await waitSongLight(page);
      await sleep(1000);
      const planted = await ev(page, plantStall, 400);
      const tries = [];
      for (let i = 0; planted && i < 8; i += 1) {
        await ev(page, () => {
          window.__mxqaSync.splice(0);
          window.__mxqaStallArmed = 1;
        });
        const began = Date.now();
        while (
          Date.now() - began < 3000 &&
          (await ev(page, () => window.__mxqaStalls.length)) <= i
        )
          await sleep(50);
        await sleep(1000);
        const stall = await ev(page, (n) => window.__mxqaStalls[n] ?? null, i);
        const rows = await ev(page, () => window.__mxqaSync.splice(0));
        if (!stall) {
          tries.push({ stalled: false });
          continue;
        }
        const [from, to, timelineAt] = stall;
        const lit = rows.filter(([, seen, running]) => seen && running);
        const after = lit.filter(([t]) => t >= to + 120);
        const early = lit.filter(([t]) => t >= to && t < to + 120);
        const worstOf = (list, column) =>
          list.length ? Math.max(...list.map((row) => row[column])) : null;
        const breathOf = (list) => list.filter((row) => row[4] > 0);
        tries.push({
          stalled: true,
          stallMs: Math.round(to - from),
          // How long the frame clock had stood when the page synced.
          clockStoodMs: Math.round(to - timelineAt),
          frames: after.length,
          breathFrames: breathOf(after).length,
          worstLights: worstOf(after, 3),
          worstBreathing: worstOf(breathOf(after), 5),
          earlyFrames: early.length,
          earlyWorstLights: worstOf(early, 3),
          earlyWorstBreathing: worstOf(breathOf(early), 5),
          // The frames up to 300 ms after the stall: [ms after it, lights
          // off by, breathing off by].
          first: rows
            .filter(([t]) => t >= to && t < to + 300)
            .map(([t, , , worst, , breath]) => [
              Math.round(t - to),
              worst,
              breath,
            ]),
        });
      }
      check(
        'song-sync: a stall of 400 ms right before a time update, eight tries: from 120 ms after it on, every frame of the lights and of the breathing is within 30 ms of what is heard (SPEC 16 point 1)',
        tries.length === 8 &&
          tries.every(
            (r) =>
              r.stalled &&
              r.clockStoodMs >= 380 &&
              r.frames >= 20 &&
              r.breathFrames >= 20 &&
              r.worstLights <= 30 &&
              r.worstBreathing <= 30,
          ),
        { planted, tries },
      );
      // The same stalls, their first frames: a light set against the
      // standing frame clock shows there in every try (the old stage.js:
      // 300 ms ahead), while the window above sees it only when the next
      // time update comes late.
      check(
        'song-sync: the same stalls, the frames before 120 ms after each: the lights and the breathing within 30 ms of what is heard too',
        tries.length === 8 &&
          tries.every(
            (r) =>
              r.stalled &&
              r.earlyFrames >= 3 &&
              r.earlyWorstLights <= 30 &&
              r.earlyWorstBreathing !== null &&
              r.earlyWorstBreathing <= 30,
          ),
        tries.map((r) => ({
          earlyFrames: r.earlyFrames,
          earlyWorstLights: r.earlyWorstLights,
          earlyWorstBreathing: r.earlyWorstBreathing,
        })),
      );
    } finally {
      await browser.close();
    }
  }

  /**
   * In the page, from the finale's start: the song's clock against the
   * page's, when the veil reaches full white (page ms), when the finale's
   * veil began (`began`: its animations' start, page ms), and the output's
   * latency the page used (data-mx-latency).
   */
  function watchWhite() {
    const audio = (window.__mxqa.elements || []).find(
      (e) => e.localName === 'audio',
    );
    window.__mxqaWhite = {
      clock: [],
      white: null,
      began: null,
      finaleAt: null,
      latency: null,
    };
    const w = window.__mxqaWhite;
    const tick = () => {
      if (audio && !audio.paused && audio.readyState >= 2)
        w.clock.push([performance.now(), audio.currentTime * 1000]);
      if (
        w.white === null &&
        document.documentElement.getAttribute('data-mx-state') === 'finale'
      ) {
        w.finaleAt ??= performance.now();
        const veils = document
          .getAnimations()
          .filter((a) => a.effect?.target?.classList?.contains('mx-veil-rim'));
        if (veils.length && veils.every((a) => a.startTime !== null)) {
          w.white = Math.max(
            ...veils.map(
              (a) => a.startTime + a.effect.getComputedTiming().endTime,
            ),
          );
          w.began = Math.min(...veils.map((a) => a.startTime));
          const said = Number(
            document.documentElement.getAttribute('data-mx-latency'),
          );
          w.latency = Number.isFinite(said) ? said : 0;
        }
      }
    };
    // How long after the light reached its peak the finale began (ms): when
    // the finale cancels the light's progress animations, the time since
    // their own end (page time: their start plus their end; a finished
    // animation holds its current time at its end, so that cannot tell).
    // SPEC 12.9 point 1: no wait.
    w.peakLateMs = null;
    const cancel = Animation.prototype.cancel;
    Animation.prototype.cancel = function () {
      try {
        if (
          w.peakLateMs === null &&
          this.effect?.target?.classList?.contains('mx-layer') &&
          this.startTime !== null &&
          document.documentElement.getAttribute('data-mx-state') === 'finale'
        )
          w.peakLateMs =
            performance.now() -
            (this.startTime + this.effect.getComputedTiming().endTime);
      } catch {
        // Not ours to judge.
      }
      return cancel.call(this);
    };
    setInterval(tick, 10);
    return Boolean(audio);
  }

  /**
   * The song's time heard at full white (ms: its clock less the output's
   * latency the page used) and its distance to the nearest beat; the
   * finale's first part (from the veil's start to full white, ms) against
   * the look table's.
   */
  function onBeat(watch) {
    if (!watch || watch.white === null || !watch.clock.length) return null;
    // The clock sample nearest to the white (the song plays at rate 1).
    const near = watch.clock.reduce((a, b) =>
      Math.abs(b[0] - watch.white) < Math.abs(a[0] - watch.white) ? b : a,
    );
    const loop = SONG.duration * 1000;
    const latency = watch.latency ?? 0;
    const heard = near[1] + (watch.white - near[0]) - latency;
    const song = ((heard % loop) + loop) % loop;
    const period = 60000 / SONG_RAW.beat.bpm;
    const x = (song - SONG_RAW.beat.firstAt * 1000) / period;
    const lead = LOOK.finale.veilDelayMs + LOOK.finale.veilInMs;
    const length = watch.began === null ? null : watch.white - watch.began;
    return {
      songMs: Math.round(song),
      latencyMs: latency,
      offBeatMs: round(Math.abs(x - Math.round(x)) * period, 1),
      // + : the white came after the beat.
      afterBeatMs: round((x - Math.round(x)) * period, 1),
      // Against the song's clock itself (what is sent, not what is heard).
      sentOffBeatMs: round(
        Math.abs(((((x + latency / period) % 1) + 1.5) % 1) - 0.5) * period,
        1,
      ),
      firstPartMs: length === null ? null : round(length, 1),
      factor: length === null ? null : round(length / lead, 4),
      sampledMsBefore: round(watch.white - near[0], 1),
    };
  }

  /**
   * The finale's first part as data-mx-beat says (SPEC 12.9 point 1): its
   * length is the look table's plus the signed change, the factor stays in
   * the look's limits, and the change is at most half a beat either way.
   */
  function stretchedAsSaid(at, beat) {
    const change = Number(beat);
    const lead = LOOK.finale.veilDelayMs + LOOK.finale.veilInMs;
    const half = 30000 / SONG_RAW.beat.bpm;
    return (
      at !== null &&
      at.firstPartMs !== null &&
      beat !== null &&
      Number.isInteger(change) &&
      Math.abs(change) <= half + 1 &&
      Math.abs(at.firstPartMs - (lead + change)) <= 3 &&
      at.factor >= SONG_LOOK.beat.minFactor - 0.003 &&
      at.factor <= SONG_LOOK.beat.maxFactor + 0.003
    );
  }

  // ── song-beat ──────────────────────────────────────────────────────────
  async function songBeatRun() {
    if (!wanted(options, 'song-beat') && !wanted(options, 'song-strips'))
      return;
    if (!SONG || !SONG_RAW.beat)
      return skip('song-beat', 'no beat in song.json');
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { width: 1440, height: 900 });
      const cast = wanted(options, 'song-strips') ? { frames: [] } : null;
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 20.5);
      await waitState(page, 'loading', 15000);
      // A fresh start reaches its finale at nearly the same moment of the
      // song every time, and full white would fall within a few ms of a beat
      // even unstretched: the song goes on 230 ms further, so that only the
      // stretch (SPEC 12.9 point 1) can put the white on a beat.
      await ev(page, () => {
        const audio = window.__mxqa.elements.find(
          (e) => e.localName === 'audio',
        );
        if (audio) audio.currentTime += 0.23;
      });
      await ev(page, watchWhite);
      // The picture of the finale, for the strip.
      let shots = null;
      if (cast) {
        await waitFor(
          page,
          () =>
            document.documentElement.getAttribute('data-mx-progress') ===
            '1.00',
          60000,
        );
        shots = await screencast(page, { format: 'jpeg', quality: 88 });
      }
      await waitState(page, 'finale', 60000);
      await sleep(cast ? 2700 : 1600);
      const watch = await ev(page, () => window.__mxqaWhite);
      const frames = shots ? await shots.stop() : [];
      await waitState(page, 'done', 30000);
      await sleep(300);
      const after = await songNow(page);
      const leftover = await ev(
        page,
        () =>
          document.querySelectorAll(
            '.mx-voice, .mx-voice-letter, .mx-spark, .mx-swell',
          ).length,
      );
      const beat = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-beat'),
      );
      const at = onBeat(watch);
      if (wanted(options, 'song-beat')) {
        check(
          'song-beat: full white within 50 ms of a beat when the song plays (of what is heard: its clock less data-mx-latency)',
          at !== null && at.offBeatMs <= 50,
          { changeMs: beat, ...at },
        );
        check(
          "song-beat: the finale never waits: it begins at the light's peak, its first part stretched by 0.75 to 1.3 as data-mx-beat says",
          stretchedAsSaid(at, beat) &&
            Number.isFinite(watch.peakLateMs) &&
            watch.peakLateMs <= 60,
          {
            peakLateMs: round(watch.peakLateMs, 1),
            changeMs: beat,
            firstPartMs: at?.firstPartMs,
            factor: at?.factor,
          },
        );
        check(
          "song-beat: after the end no song animation and no element of the song's light is left",
          after.count === 0 && leftover === 0,
          { animations: after.count, elements: leftover },
        );
      }
      if (cast && frames.length && at) {
        // The finale with its beat marked: every second picture, labelled
        // with the song's time against the beat of full white.
        const white = watch.white;
        const picked = [];
        let next = -Infinity;
        for (const frame of frames) {
          const rel = frame.pageMs - white;
          if (rel < -1300 || rel > 1500) continue;
          if (frame.pageMs < next) continue;
          next = frame.pageMs + 60;
          picked.push({ buffer: frame.buffer, rel });
        }
        // The picture nearest to full white (the beat) is marked.
        const nearest = picked.reduce(
          (best, item, k) =>
            Math.abs(item.rel) < Math.abs(picked[best].rel) ? k : best,
          0,
        );
        for (const [k, item] of picked.entries())
          item.label = `${item.rel >= 0 ? '+' : ''}${round(item.rel, 0)} ms from full white${k === nearest ? '  = THE BEAT' : ''}`;
        await contactSheet(picked, songStripPath('song-5-finale-on-the-beat'), {
          columns: 8,
          width: 300,
        });
        info('song-strips: finale on the beat', {
          pictures: picked.length,
          ...at,
        });
      }
    } finally {
      await browser.close();
    }
    if (!wanted(options, 'song-beat')) return;
    // No heard song (the browser refuses sound, nobody presses a key): no
    // wait for the beat.
    const quiet = await browserFor({ sound: false });
    try {
      const { page } = await pageFor(quiet, { width: 1440, height: 900 });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 20.5);
      await waitState(page, 'finale', 60000);
      const rec = await records(page);
      const beat = timeline(rec, 'data-mx-beat')[0];
      const finale = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'finale',
      );
      const anims = await songNow(page);
      check(
        "song-beat: without a heard song the finale keeps the look table's length and does not wait (data-mx-beat 0)",
        beat &&
          beat[1] === '0' &&
          finale &&
          Math.abs(finale[0] - beat[0]) <= 30,
        {
          changeMs: beat?.[1] ?? null,
          finaleAfterMs: beat && finale ? round(finale[0] - beat[0], 1) : null,
          songAnimations: anims.count,
        },
      );
    } finally {
      await quiet.close();
    }
  }

  // ── song-refused, song-reduced ─────────────────────────────────────────
  async function songRefusedRun() {
    if (!wanted(options, 'song-refused')) return;
    if (!SONG) return skip('song-refused', 'no song.json');
    const browser = await browserFor({ sound: false });
    try {
      const { page } = await pageFor(browser, {
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 20.5);
      await waitState(page, 'loading', 15000);
      await sleep(1500);
      const refused = await songNow(page);
      // A key that counts as a user action lets the song play: its light comes.
      await page.keyboard.press('KeyA');
      const came = await waitSongLight(page, 4000);
      await sleep(500);
      const unlocked = await songNow(page);
      check(
        'song-refused: no song light while the browser refuses the song; it comes with the song after a key press',
        refused.count === 0 &&
          came &&
          unlocked.count > 0 &&
          unlocked.worst !== null &&
          unlocked.worst <= 60,
        { refused: refused.count, unlocked: [unlocked.count, unlocked.worst] },
      );
      // What is heard once the key let it play (SPEC 12.5): Web Audio and
      // its filter, as without the refusal.
      const heard = await ev(page, () => ({
        way: document.documentElement.getAttribute('data-mx-song-audio'),
        filters: window.__mxqa.filters.length,
      }));
      check(
        'song-refused: after the key the song plays through Web Audio, with its filter',
        heard.way === 'webaudio' && heard.filters >= 1,
        heard,
      );
    } finally {
      await browser.close();
    }
  }

  async function songReducedRun() {
    if (!wanted(options, 'song-reduced')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, { reduced: true });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      await waitPlaying(page);
      await seek(page, 20.5);
      await waitState(page, 'loading', 15000);
      await sleep(1500);
      const state = await songNow(page);
      const elements = await ev(
        page,
        () =>
          document.querySelectorAll(
            '.mx-voice, .mx-voice-letter, .mx-spark, .mx-swell',
          ).length,
      );
      const audible = await ev(page, () =>
        (window.__mxqa.elements || []).some(
          (e) => e.localName === 'audio' && !e.paused,
        ),
      );
      await waitState(page, 'done', 60000);
      const beat = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-beat'),
      );
      check(
        'song-reduced: reduced motion: the song plays, no letter lights, no swell, no sparks, no stretch for the beat',
        audible &&
          state.count === 0 &&
          elements === 0 &&
          (beat === null || beat === '0'),
        { songPlays: audible, animations: state.count, elements, beat },
      );
      // The filter and the continuing song are sound, not motion (SPEC 12.7).
      const filters = await ev(page, () => window.__mxqa.filters.length);
      const kept = await keptPlace(page);
      check(
        'song-reduced: reduced motion keeps the filter and the continuing song',
        filters >= 1 && typeof kept === 'string' && kept.startsWith('{"at":'),
        { filters, kept },
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-overlay ───────────────────────────────────────────────────────
  async function songOverlayRun() {
    if (!wanted(options, 'song-overlay')) return;
    if (!SONG) return skip('song-overlay', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser);
      await page.goto(
        `${options.url}/dev/intro-shell/?mode=loading&timeline=none`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitState(page, 'loading', 15000);
      // The overlay's song plays from the element (no AudioContext).
      const came = await waitSongLight(page, 6000);
      await sleep(600);
      const now = await songNow(page);
      check(
        "song-overlay: the overlay host (development page) shows the song's light in step with its clock",
        came && now.count > 0 && now.worst !== null && now.worst <= 60,
        { came, ...now },
      );
      await ev(page, watchWhite);
      await sleep(400);
      const asked = await ev(page, () => {
        const t = performance.now();
        window.mxShellStandIn.command({ type: 'finale' });
        return t;
      });
      await waitState(page, 'finale', 5000);
      await sleep(1600);
      const watch = await ev(page, () => window.__mxqaWhite);
      const at = onBeat(watch);
      const startedMs =
        watch.began === null ? null : round(watch.began - asked, 1);
      const beat = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-beat'),
      );
      check(
        "song-overlay: the shell's finale lands its full white on a beat (within 50 ms), at once, stretched as data-mx-beat says",
        at !== null &&
          at.offBeatMs <= 50 &&
          stretchedAsSaid(at, beat) &&
          startedMs !== null &&
          startedMs <= 50,
        { changeMs: beat, startedAfterCommandMs: startedMs, ...at },
      );
    } finally {
      await browser.close();
    }
  }

  // ── What is heard of the song (SPEC 12.5 to 12.7, checks of 12.8) ──────

  const SONG_PLACE_KEY = 'gev:intro-song-at:v1';
  /** The page's own stages, as bootReport.js writes them (the app held back). */
  const writeStages = (page, stages) =>
    ev(
      page,
      async (stages) => {
        for (const stage of stages) {
          document.documentElement.setAttribute('data-mx-boot', stage);
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
      },
      stages,
    );
  /** The kept place of the song, as the page reads it. */
  const keptPlace = (page) =>
    ev(
      page,
      (key) => {
        try {
          return window.localStorage.getItem(key);
        } catch {
          return 'refused';
        }
      },
      SONG_PLACE_KEY,
    );
  /**
   * The entry the page should take for a kept place: with strong entry
   * points (SPEC 12.10 point 1) the strong bar start before it, or
   * firstStart; without them the bar start before it, or the top.
   */
  function expectedEntry(text) {
    let place = null;
    try {
      const raw = JSON.parse(text);
      if (Math.abs(raw.of - SONG.duration) <= 1) place = raw.at;
    } catch {
      place = null;
    }
    const usable = Number.isFinite(place) && place < SONG.duration - 12;
    if (SONG.strongStarts.length) {
      if (!usable) return SONG.firstStart;
      let entry = null;
      for (const start of SONG.strongStarts)
        if (start <= place + 1e-9) entry = start;
      return entry ?? SONG.firstStart;
    }
    if (!usable) return 0;
    let entry = 0;
    for (const start of SONG.starts) if (start <= place + 1e-9) entry = start;
    return entry;
  }

  /** In the page: the filter's corner and the light's target, every 50 ms. */
  function watchCorner() {
    window.__mxqaCorner = [];
    const id = setInterval(() => {
      const filter = window.__mxqa.filters[0];
      const html = document.documentElement;
      window.__mxqaCorner.push([
        performance.now(),
        Number(html.getAttribute('data-mx-progress')),
        filter ? filter.frequency.value : null,
        html.getAttribute('data-mx-state'),
        filter ? filter.context.sampleRate / 2 : null,
      ]);
      if (html.getAttribute('data-mx-state') === 'done') clearInterval(id);
    }, 50);
  }

  /**
   * In the page: the share of the high sounds (from 3 kHz) after the
   * song's filter and gain, for the stretch of the song from `at` s over
   * `ms`: the playing song is set back to `at` first, so every measure hears
   * the same music.
   */
  function highShare(at, ms) {
    const qa = window.__mxqa;
    const analyser = qa.songAnalyser;
    const audio = (qa.elements || [])
      .filter((e) => e.localName === 'audio' && !e.paused)
      .at(-1);
    if (!analyser || !audio) return null;
    analyser.smoothingTimeConstant = 0;
    return new Promise((resolve) => {
      const bins = new Float32Array(analyser.frequencyBinCount);
      const hz = analyser.context.sampleRate / analyser.fftSize;
      let high = 0;
      let all = 0;
      let samples = 0;
      const measure = () => {
        const begin = performance.now();
        const tick = () => {
          analyser.getFloatFrequencyData(bins);
          for (let i = 1; i < bins.length; i += 1) {
            if (!Number.isFinite(bins[i])) continue;
            const power = 10 ** (bins[i] / 10);
            all += power;
            if (i * hz >= 3000) high += power;
          }
          samples += 1;
          if (performance.now() - begin >= ms)
            resolve({
              share: all > 0 ? high / all : null,
              samples,
              from: at,
              to: audio.currentTime,
            });
          else setTimeout(tick, 40);
        };
        // The analyser's window (2048 samples) holds only the new stretch.
        setTimeout(tick, 60);
      };
      audio.addEventListener('seeked', measure, { once: true });
      audio.currentTime = at;
    });
  }

  // ── song-filter ────────────────────────────────────────────────────────
  async function songFilterRun() {
    if (!wanted(options, 'song-filter')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        signal: true,
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      if (!(await waitPlaying(page))) throw new Error('the video did not play');
      await seek(page, 20.5);
      await waitState(page, 'logo', 15000);
      await ev(page, watchCorner);
      await waitState(page, 'loading', 5000);
      // The light creeps (no stage comes): about progress 0.1 after 3.5 s.
      await sleep(3500);
      const stretch = await ev(page, () => {
        const audio = window.__mxqa.elements
          .filter((e) => e.localName === 'audio' && !e.paused)
          .at(-1);
        return audio ? Math.max(0, audio.currentTime - 1.5) : null;
      });
      if (stretch === null) throw new Error('no song playing');
      const low = await ev(page, highShare, stretch, 400);
      const lowCorner = (await ev(page, () => window.__mxqaCorner.at(-1)))[2];
      // The app's stages up to uncovered: the light goes to about 0.6.
      await writeStages(page, [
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
      ]);
      // In between: as soon as the corner stands between 2 and 12 kHz.
      await waitFor(
        page,
        () => {
          const hz = window.__mxqaCorner.at(-1)?.[2];
          return hz >= 2000 && hz <= 12000;
        },
        4000,
      );
      const midRow = await ev(page, () => window.__mxqaCorner.at(-1));
      const midCorner = midRow[2];
      const between = midCorner >= 2000 && midCorner <= 12000;
      const mid = between ? await ev(page, highShare, stretch, 400) : null;
      // Settled: the light rises to its peak, the finale begins at 1.
      await writeStages(page, ['settled']);
      await waitState(page, 'finale', 20000);
      const top = await ev(page, highShare, stretch, 400);
      await waitState(page, 'done', 30000);
      const corner = await ev(page, () => window.__mxqaCorner);
      const way = await ev(page, () =>
        document.documentElement.getAttribute('data-mx-song-audio'),
      );
      const filters = await ev(page, () => window.__mxqa.filters.length);
      const loading = corner.filter(
        ([, , hz, phase]) =>
          hz !== null && (phase === 'loading' || phase === 'logo'),
      );
      const nyquist = corner.find((row) => row[4])?.[4] ?? 24000;
      const first = corner.find(([, , hz]) => hz !== null);
      // A new stretch of the light is sampled anew: a step back of a few
      // per cent at most where it takes over.
      const rises = loading.every(
        (row, i) => i === 0 || row[2] >= loading[i - 1][2] * 0.97,
      );
      const distinct = new Set(
        loading
          .filter(([, , hz]) => hz > 500 && hz < 15000)
          .map(([, , hz]) => Math.round(hz / 50)),
      ).size;
      const atFinale = corner.find(([, , , phase]) => phase === 'finale');
      check(
        'song-filter: the corner stands at about 420 Hz before the light, rises with the progress and is fully open at its end',
        filters >= 1 &&
          first &&
          first[2] >= 380 &&
          first[2] <= 470 &&
          rises &&
          distinct >= 3 &&
          atFinale &&
          atFinale[2] >= 0.95 * nyquist,
        {
          filters,
          firstHz: first ? round(first[2], 0) : null,
          at01Hz: round(lowCorner, 0),
          onTheWayHz: round(midCorner, 0),
          atFinaleHz: atFinale ? round(atFinale[2], 0) : null,
          nyquist,
          rises,
          distinctBetween: distinct,
        },
      );
      check(
        'song-filter: an analyser hears more of the high sounds at progress 1, and on the way there, than at 0.1, for the same stretch of the song',
        low?.share > 0 &&
          mid?.share > 2 * low.share &&
          top?.share > 3 * low.share,
        {
          stretchS: round(stretch, 2),
          shareAt01: low?.share ?? null,
          shareOnTheWay: mid?.share ?? null,
          onTheWayHz: round(midCorner, 0),
          onTheWayProgress: round(
            (Math.log(midCorner / 420) / Math.log(24000 / 420)) * 0.9,
            2,
          ),
          shareAt1: top?.share ?? null,
          ratio1to01: low?.share ? round(top.share / low.share, 1) : null,
          samples: [low?.samples, mid?.samples, top?.samples],
        },
      );
      check(
        'song-filter: the web page hears the song through Web Audio (data-mx-song-audio)',
        way === 'webaudio',
        { way },
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-continues ─────────────────────────────────────────────────────
  async function songContinuesRun() {
    if (!wanted(options, 'song-continues')) return;
    if (!SONG || !SONG.starts.length)
      return skip('song-continues', 'no entry points in song.json');
    const browser = await browserFor({ sound: true });
    try {
      /** One opening in this browser: up to the song, or to its end. */
      const opening = async (url, { toEnd = false, ...made } = {}) => {
        const { page } = await pageFor(browser, made);
        await page.goto(`${options.url}${url}`, {
          waitUntil: 'domcontentloaded',
        });
        // What the pages before kept (a page closed while its song plays
        // keeps its place too: pagehide).
        const keptAtStart = await keptPlace(page);
        if (!(await waitPlaying(page)))
          throw new Error('the video did not play');
        await seek(page, 20.5);
        await waitState(page, 'logo', 15000);
        await waitFor(page, () => window.__mxqa.audioStarts.length > 0, 8000);
        await ev(page, watchWhite);
        const start = await ev(page, () => window.__mxqa.audioStarts[0]);
        // The letters' lights, while the song plays on the loading page.
        await sleep(1800);
        const lights = await songNow(page);
        let atStop = null;
        if (toEnd) {
          // The song plays on after the picture (SPEC 17.1 point 3): Escape
          // in its tail stops it, and the place kept is where the song will
          // be when its fade is over.
          await waitState(page, 'finale', 60000);
          await waitFor(
            page,
            () => !document.getElementById('mx-intro'),
            10000,
          );
          // Stopped past the next strong entry point after firstStart, so
          // the place kept leads the next start somewhere else.
          const past =
            (SONG.strongStarts.find((t) => t > (SONG.firstStart ?? 0) + 1) ??
              0) + 0.3;
          await waitFor(
            page,
            (t) =>
              window.__mxqa.elements.some(
                (el) =>
                  el.localName === 'audio' && !el.paused && el.currentTime >= t,
              ),
            15000,
            past,
          );
          atStop = await ev(
            page,
            () =>
              window.__mxqa.elements.find(
                (el) =>
                  el.localName === 'audio' &&
                  !el.paused &&
                  el.getAttribute('src'),
              )?.currentTime ?? null,
          );
          await page.keyboard.press('Escape');
          await waitState(page, 'done', 5000);
          await sleep(200);
        }
        const kept = await keptPlace(page);
        const filters = await ev(page, () => window.__mxqa.filters.length);
        const beat = await ev(page, () =>
          document.documentElement.getAttribute('data-mx-beat'),
        );
        await page.close();
        return {
          entered: start ? round(start[2], 3) : null,
          atStop,
          kept,
          keptAtStart,
          filters,
          lights: lights.count,
          beat,
        };
      };
      const first = await opening('/?intro=film&welcome=0', { toEnd: true });
      let place = null;
      try {
        place = JSON.parse(first.kept);
      } catch {
        place = null;
      }
      const loop = SONG.duration;
      const ahead =
        place && first.atStop !== null
          ? (((place.at - first.atStop) % loop) + loop) % loop
          : null;
      // The first start enters at the song's first strong entry point (SPEC
      // 12.10 point 1), or at its top when it has none.
      const firstEntry = SONG.firstStart ?? 0;
      check(
        'song-continues: a first full run enters the song at its first strong entry point (firstStart); stopped with Escape in its tail it keeps a place (where the song will be when its fade is over)',
        first.entered !== null &&
          Math.abs(first.entered - firstEntry) <= 0.35 &&
          place &&
          Math.abs(place.of - SONG.duration) < 0.01 &&
          ahead !== null &&
          ahead >= 0 &&
          ahead <= 3,
        {
          entered: first.entered,
          firstStart: SONG.firstStart,
          songAtStop: first.atStop && round(first.atStop, 2),
          kept: first.kept,
          aheadOfStopS: ahead && round(ahead, 2),
        },
      );
      const want = expectedEntry(first.kept);
      const second = await opening('/?intro=film&welcome=0');
      check(
        'song-continues: a second run enters the song at the (strong) bar start before that place',
        want > 0 &&
          want !== firstEntry &&
          second.entered !== null &&
          Math.abs(second.entered - want) <= 0.35,
        { kept: first.kept, barStart: want, entered: second.entered },
      );
      const refused = await opening('/?intro=film&welcome=0', {
        noStorage: true,
      });
      check(
        'song-continues: with storage refused it enters at firstStart (the top without strong entry points)',
        refused.entered !== null &&
          Math.abs(refused.entered - firstEntry) <= 0.35,
        {
          entered: refused.entered,
          firstStart: firstEntry,
          storage: refused.kept,
        },
      );
      const plain = await opening('/?intro=film&welcome=0&song=plain', {
        toEnd: true,
      });
      check(
        'song-continues: ?song=plain starts at the top, unfiltered, with no letter lights and no stretch for the beat, and keeps no place',
        plain.entered !== null &&
          plain.entered < 0.35 &&
          plain.filters === 0 &&
          plain.lights === 0 &&
          (plain.beat === null || plain.beat === '0') &&
          plain.kept === plain.keptAtStart,
        {
          entered: plain.entered,
          filters: plain.filters,
          lights: plain.lights,
          beat: plain.beat,
          keptBefore: plain.keptAtStart,
          keptAfter: plain.kept,
        },
      );
      // A reload while the song plays on the web page (SPEC 12.6; the
      // judge's finding of 29 November: every reload began the song at
      // firstStart again): its place is kept at pagehide, as the Mac app
      // keeps it at a quit, and the reloaded short page enters the song at
      // the bar start before it.
      const { page: short } = await pageFor(browser);
      await short.goto(`${options.url}/?intro=loading&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      const keptAtLoad = await keptPlace(short);
      await waitFor(short, () => window.__mxqa.audioStarts.length > 0, 15000);
      await sleep(3000);
      const playedTo = await ev(
        short,
        () =>
          window.__mxqa.elements.find(
            (el) =>
              el.localName === 'audio' && !el.paused && el.getAttribute('src'),
          )?.currentTime ?? null,
      );
      await short.reload({ waitUntil: 'domcontentloaded' });
      const keptAtReload = await keptPlace(short);
      await waitFor(short, () => window.__mxqa.audioStarts.length > 0, 15000);
      const enteredAgain = await ev(
        short,
        () => window.__mxqa.audioStarts[0]?.[2] ?? null,
      );
      await short.close();
      let reloadAt = null;
      try {
        reloadAt = JSON.parse(keptAtReload).at;
      } catch {
        reloadAt = null;
      }
      check(
        'song-continues: a reload while the song plays keeps its place, and the reloaded page enters the song at the bar start before it',
        playedTo !== null &&
          keptAtReload !== keptAtLoad &&
          Number.isFinite(reloadAt) &&
          reloadAt >= playedTo &&
          reloadAt - playedTo <= 1 &&
          enteredAgain !== null &&
          Math.abs(enteredAgain - expectedEntry(keptAtReload)) <= 0.35,
        {
          keptAtLoad,
          playedTo: playedTo && round(playedTo, 2),
          keptAtReload,
          barStart: expectedEntry(keptAtReload),
          entered: enteredAgain && round(enteredAgain, 3),
        },
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-guard ─────────────────────────────────────────────────────────
  async function songGuardRun() {
    if (!wanted(options, 'song-guard')) return;
    const browser = await browserFor({ sound: true });
    try {
      const { page } = await pageFor(browser, {
        deaf: true,
        rule: (request) =>
          new URL(request.url()).pathname === '/src/main.js' ? 'abort' : null,
      });
      await page.goto(`${options.url}/?intro=film&welcome=0`, {
        waitUntil: 'domcontentloaded',
      });
      if (!(await waitPlaying(page))) throw new Error('the video did not play');
      await seek(page, 20.5);
      await waitState(page, 'logo', 15000);
      const handed = await waitFor(
        page,
        () =>
          document.documentElement.getAttribute('data-mx-song-audio') ===
          'element',
        5000,
      );
      await sleep(1800);
      const rec = await records(page);
      const takeoverAt = timeline(rec, 'data-mx-state').find(
        ([, v]) => v === 'logo',
      )?.[0];
      const saidAt = timeline(rec, 'data-mx-song-audio').find(
        ([, v]) => v === 'element',
      )?.[0];
      const audio = await ev(page, () => ({
        elements: window.__mxqa.elements
          .filter((e) => e.localName === 'audio')
          .map((e) => ({
            paused: e.paused,
            src: Boolean(e.getAttribute('src')),
            volume: Math.round(e.volume * 1000) / 1000,
            t: e.currentTime,
          })),
        starts: window.__mxqa.audioStarts,
        last: window.__mxqa.audioLast,
      }));
      const [one, two] = audio.elements;
      const left = audio.last[1] ?? null;
      const took = audio.starts.find(([index]) => index === 2);
      const light = await songNow(page, true);
      check(
        'song-guard: a song the analyser hears nothing of goes on in a plain element at the same place after 500 ms, and the page says so',
        handed &&
          audio.elements.length === 2 &&
          one.paused &&
          !one.src &&
          two &&
          !two.paused &&
          two.volume > 0.3 &&
          left &&
          took &&
          Math.abs(took[2] - left[2]) <= 0.3 &&
          saidAt - takeoverAt >= 500 &&
          saidAt - takeoverAt <= 2500,
        {
          handedAfterMs:
            saidAt && takeoverAt ? round(saidAt - takeoverAt, 0) : null,
          elements: audio.elements,
          leftAtS: left ? round(left[2], 3) : null,
          tookOnAtS: took ? round(took[2], 3) : null,
        },
      );
      check(
        "song-guard: the song's light follows the plain element's clock (within 60 ms)",
        light.count > 0 && light.worst !== null && light.worst <= 60,
        light,
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-way: the overlay host ─────────────────────────────────────────
  // ── song-latency ───────────────────────────────────────────────────────
  /**
   * The AudioContext's output timestamp patched to say that what the graph
   * makes is heard `seconds` later (once the real one says sound flows).
   */
  const fakeLatency = (page, seconds) =>
    page.evaluateOnNewDocument((seconds) => {
      const real = window.AudioContext?.prototype?.getOutputTimestamp;
      if (!real) return;
      window.AudioContext.prototype.getOutputTimestamp = function () {
        const stamp = real.call(this);
        if (!(stamp.contextTime > 0)) return stamp;
        return {
          contextTime: this.currentTime - seconds,
          performanceTime: performance.now(),
        };
      };
    }, seconds);

  /** The signed shift of the song's light behind the song's clock (ms). */
  const lightShift = (page) =>
    ev(page, () => {
      const audio = (window.__mxqa.elements || []).find(
        (e) => e.localName === 'audio',
      );
      if (!audio) return null;
      const t = audio.currentTime * 1000;
      const lag = performance.now() - document.timeline.currentTime;
      const list = document
        .getAnimations()
        .filter(
          (a) =>
            typeof a.id === 'string' &&
            a.id.startsWith('mx-song-') &&
            a.playState === 'running' &&
            a.currentTime !== null,
        );
      const shifts = list.map((a) => {
        const d = a.effect.getTiming().duration;
        const shown = ((a.currentTime % d) + d) % d;
        const sent = (((t - lag) % d) + d) % d;
        // In (-d/2, d/2]: positive, the light runs behind the song's clock.
        return ((((sent - shown) % d) + d * 1.5) % d) - d / 2;
      });
      shifts.sort((a, b) => a - b);
      return shifts.length
        ? {
            count: shifts.length,
            median: Math.round(shifts[Math.floor(shifts.length / 2)]),
            min: Math.round(shifts[0]),
            max: Math.round(shifts.at(-1)),
          }
        : null;
    });

  async function songLatencyRun() {
    if (!wanted(options, 'song-latency')) return;
    if (!SONG || !SONG_RAW.beat) return skip('song-latency', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      for (const [seconds, used] of [
        [0.15, 150],
        [0.4, 0],
      ]) {
        const { page } = await pageFor(browser);
        await fakeLatency(page, seconds);
        await page.goto(`${options.url}/?intro=film&welcome=0`, {
          waitUntil: 'domcontentloaded',
        });
        await waitPlaying(page);
        await seek(page, 20.5);
        await waitState(page, 'logo', 15000);
        await waitSongLight(page);
        await waitFor(
          page,
          () => document.documentElement.hasAttribute('data-mx-latency'),
          4000,
        );
        await ev(page, watchWhite);
        await sleep(600);
        const said = await ev(page, () =>
          document.documentElement.getAttribute('data-mx-latency'),
        );
        const shifts = [];
        const heard = [];
        for (let i = 0; i < 4; i += 1) {
          await sleep(250);
          shifts.push(await lightShift(page));
          heard.push(await songNow(page));
        }
        const medians = shifts.map((x) => x?.median ?? null);
        check(
          `song-latency: an output latency of ${Math.round(seconds * 1000)} ms ${used ? 'shifts' : 'counts as 0 for'} the song's light (data-mx-latency ${used})`,
          said === String(used) &&
            medians.every((x) => x !== null && Math.abs(x - used) <= 40) &&
            heard.every((x) => x.worst !== null && x.worst <= 60),
          {
            latency: said,
            lightBehindSongClockMs: medians,
            heardWorstMs: heard.map((x) => x.worst),
          },
        );
        if (used) {
          // Full white on the heard beat, which is the latency after a sent
          // one.
          await waitState(page, 'finale', 60000);
          await sleep(1600);
          const watch = await ev(page, () => window.__mxqaWhite);
          const at = onBeat(watch);
          const beat = await ev(page, () =>
            document.documentElement.getAttribute('data-mx-beat'),
          );
          const period = 60000 / SONG_RAW.beat.bpm;
          const sentOff = Math.min(used % period, period - (used % period));
          check(
            'song-latency: with it full white falls on the heard beat (within 50 ms), not on the sent one',
            at !== null &&
              at.latencyMs === used &&
              at.offBeatMs <= 50 &&
              Math.abs(at.sentOffBeatMs - sentOff) <= 50 &&
              stretchedAsSaid(at, beat),
            { changeMs: beat, ...at },
          );
        }
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }

  async function songWayRun() {
    if (!wanted(options, 'song-way')) return;
    const browser = await browserFor({ sound: true });
    try {
      const overlayOnce = async (query, made = {}) => {
        const { page } = await pageFor(browser, made);
        await page.goto(
          `${options.url}/dev/intro-shell/?mode=loading&timeline=none${query}`,
          { waitUntil: 'domcontentloaded' },
        );
        await waitState(page, 'loading', 15000);
        await waitFor(
          page,
          () => document.documentElement.hasAttribute('data-mx-song-audio'),
          5000,
        );
        await sleep(400);
        const out = await ev(page, () => ({
          way: document.documentElement.getAttribute('data-mx-song-audio'),
          said: window.mxShellStandIn.sent
            .filter((m) => m.name === 'song-audio')
            .map((m) => m.detail),
          filters: window.__mxqa.filters.length,
          playing: window.__mxqa.elements.filter(
            (e) => e.localName === 'audio' && !e.paused,
          ).length,
          audios: window.__mxqa.elements.filter((e) => e.localName === 'audio')
            .length,
        }));
        await page.close();
        return out;
      };
      const normal = await overlayOnce('');
      check(
        'song-way: the overlay host plays the song through Web Audio and tells the shell once (heard within 300 ms)',
        normal.way === 'webaudio' &&
          normal.said.length === 1 &&
          normal.said[0].way === 'webaudio' &&
          Number.isFinite(normal.said[0].heardMs) &&
          normal.said[0].heardMs <= 300 &&
          normal.filters >= 1,
        normal,
      );
      const deaf = await overlayOnce('', { deaf: true });
      check(
        'song-way: deaf, the overlay hands the song to a plain element and tells the shell why',
        deaf.way === 'element' &&
          deaf.said.length === 1 &&
          deaf.said[0].way === 'element' &&
          deaf.said[0].why === 'silent' &&
          deaf.audios === 2 &&
          deaf.playing === 1,
        deaf,
      );
      const plain = await overlayOnce('&song=plain');
      check(
        "song-way: the shell's switches off (init songEffects false): no filter, the song itself still heard",
        plain.way === 'webaudio' && plain.filters === 0 && plain.playing === 1,
        plain,
      );
    } finally {
      await browser.close();
    }
  }

  // ── song-pulse: the pulse is plainly seen (SPEC 12.10 point 8) ─────────
  async function songPulseRun() {
    if (!wanted(options, 'song-pulse')) return;
    if (!SONG || !SONG_RAW.beat) return skip('song-pulse', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      const SIZE = { width: 1920, height: 1080 };
      const box = frameBox(SIZE.width, SIZE.height);
      const frameRect = ([x, y, w, h]) => ({
        x: box.x + x * box.scale,
        y: box.y + y * box.scale,
        w: w * box.scale,
        h: h * box.scale,
      });
      const glow = frameRect(LOOK.layers.find((l) => l.id === 'bloom').box);
      const around = (k, pad = 14) => {
        const [a, b] = LOOK.wordmark.letters[k];
        return frameRect([
          a - pad,
          LOOK.wordmark.y - pad,
          b - a + 2 * pad,
          LOOK.wordmark.h + 2 * pad,
        ]);
      };
      // A loading page lasts at most 45 s: a fresh one now and then.
      let made = null;
      let since = 0;
      const page = async (dpr = 1) => {
        if (!made || made.dpr !== dpr || Date.now() - since > 30000) {
          await made?.page.close();
          made = null;
          // Once more when a loaded machine kept the page from its loading
          // page in time.
          for (let attempt = 0; !made; attempt += 1)
            try {
              made = { ...(await songPage(browser, { ...SIZE, dpr })), dpr };
            } catch (error) {
              if (attempt >= 1) throw error;
            }
          await waitSongLight(made.page);
          since = Date.now();
        }
        return made.page;
      };
      // The picture of the page the last freeze was made on: never a fresh
      // page made in between (one that is not frozen gave a single wild
      // picture in a kick's series when the 30 s refresh fell there).
      const shot = async (dpr = 1, clip) =>
        decode(
          await (made?.dpr === dpr ? made.page : await page(dpr)).screenshot(
            clip ? { clip } : {},
          ),
        );
      // (1) Kicks in the song's strong part: full kicks on the beat.
      const period = 60 / SONG_RAW.beat.bpm;
      const strong = SONG.firstStart ?? 32;
      const beats = [];
      for (
        let k = Math.ceil((strong + 2 - SONG_RAW.beat.firstAt) / period);
        beats.length < 3;
        k += 4
      ) {
        const t = SONG_RAW.beat.firstAt + k * period;
        const i = Math.round(t * SONG.fps);
        if (Math.max(...SONG.kick.slice(i - 1, i + 3)) >= 250) beats.push(t);
        if (t > SONG.duration - 5) break;
      }
      const kicks = [];
      // The glow's box (the bloom's, frame x 50 to 1230) reaches into the
      // side lights (SPEC 17.1 point 2: up to a third of the window from
      // each edge). The glow's own pulse is measured with the side lights
      // off; the same kick with them on (their light and their flare, as
      // seen) is kept for the record and for the step check. The side
      // lights' own flare has its check in `sides`.
      const kickSeries = async (p, beat, sides) => {
        const series = [];
        for (let f = -6; f <= 24; f += 1) {
          await freezeSong(await page(), { p, t: beat + f / 60, sides });
          series.push([f, meanLuma(await shot(), glow)]);
        }
        const rest = Math.min(
          ...series.filter(([f]) => f <= 0).map(([, v]) => v),
        );
        const peak = Math.max(
          ...series.filter(([f]) => f >= -2 && f <= 10).map(([, v]) => v),
        );
        const rise = peak - rest;
        const peakAt = series.find(([, v]) => v === peak)[0];
        const back = series.find(
          ([f, v]) => f > peakAt && v - rest <= 0.25 * rise,
        );
        let seen = 0;
        for (let i = 1; i < series.length; i += 1)
          seen = Math.max(seen, Math.abs(series[i][1] - series[i - 1][1]));
        return { rest, rise, peakAt, back, seen };
      };
      for (const p of [0.5, 1])
        for (const beat of beats) {
          const { rest, rise, peakAt, back, seen } = await kickSeries(
            p,
            beat,
            false,
          );
          const withSides = LOOK.sides ? await kickSeries(p, beat, true) : null;
          // For the record: the song's own pulse (the letters' lights, the
          // kick light, the swell) with the breathing held still. They peak
          // at different moments, so their sum's range is smaller than the
          // sum of theirs; each keeps to a quarter of its own range.
          const own = [];
          const held = breathEnvAt(beat - 0.1);
          for (let f = -6; f <= 12; f += 1) {
            await freezeSong(await page(), {
              p,
              t: beat + f / 60,
              breath: held,
              sides: false,
            });
            own.push(meanLuma(await shot(), glow));
          }
          const ownRise = Math.max(...own) - Math.min(...own);
          let step = 0;
          for (let i = 1; i < own.length; i += 1)
            step = Math.max(step, Math.abs(own[i] - own[i - 1]));
          kicks.push({
            p,
            beat: round(beat, 3),
            risePct: round((100 * rise) / rest, 1),
            backMs: back ? Math.round(((back[0] - peakAt) * 1000) / 60) : null,
            // As seen: the kick's rise in the glow's box, breathing and all.
            stepShare: round(seen / Math.max(1e-9, rise), 2),
            stepOver: round(seen - 0.25 * rise, 2),
            songOnlyStepShare: round(step / Math.max(1e-9, ownRise), 2),
            // With the side lights on, as seen in the glow's box.
            ...(withSides && {
              withSides: {
                risePct: round((100 * withSides.rise) / withSides.rest, 1),
                stepShare: round(
                  withSides.seen / Math.max(1e-9, withSides.rise),
                  2,
                ),
                stepOver: round(withSides.seen - 0.25 * withSides.rise, 2),
              },
            }),
          });
        }
      const median = (list) => {
        const sorted = [...list].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)];
      };
      const byP = (p) => kicks.filter((k) => k.p === p);
      check(
        "song-pulse: on a kick the glow's box brightens by 15 to 25 % (the median; each beat by at least 10 %) and is back within 0.3 s, at progress 0.5 and 1",
        [0.5, 1].every((p) => {
          const list = byP(p);
          const mid = median(list.map((k) => k.risePct));
          return (
            list.length >= 3 &&
            mid >= 15 &&
            mid <= 25 &&
            list.every(
              (k) => k.risePct >= 10 && k.backMs !== null && k.backMs <= 300,
            )
          );
        }),
        kicks,
      );
      // (2) A lit letter's halo: the letters' lights alone, on against off.
      const shown = letterBands(LOOK.wordmark.letters.length).map((band) =>
        voiceLevels(SONG.bands[band], SONG_LOOK.voices),
      );
      const momentFor = (k) => {
        let best = null;
        const from = Math.round((strong + 1) * SONG.fps);
        const to = Math.round(
          Math.min(SONG.duration - 12, strong + 31) * SONG.fps,
        );
        for (let i = from; i < to; i += 1) {
          const others =
            shown.reduce((sum, list, j) => (j === k ? sum : sum + list[i]), 0) /
            (shown.length - 1);
          const d = shown[k][i] - others;
          if (!best || d > best.d) best = { d, t: i / SONG.fps };
        }
        return best.t;
      };
      const lightsOnly = { thump: false, sparks: false, kick: false };
      const halos = [];
      const steps = [];
      for (const p of [0.5, 1])
        for (const k of [0, 3, 7]) {
          const t = momentFor(k);
          await freezeSong(await page(), { p, t, ...lightsOnly });
          const on = meanLuma(await shot(), around(k));
          await freezeSong(await page(), {
            p,
            t,
            voices: false,
            ...lightsOnly,
          });
          const off = meanLuma(await shot(), around(k));
          halos.push({
            p,
            letter: letterName(k),
            t: round(t, 3),
            rise: round(on - off, 1),
          });
          // (3) Its attack at 60 pictures a second, the breathing held
          // still: no step over a quarter of the light's range.
          const series = [];
          const breath = breathEnvAt(t);
          for (let f = -9; f <= 6; f += 1) {
            await freezeSong(await page(), {
              p,
              t: t + f / 60,
              breath,
              ...lightsOnly,
            });
            series.push(meanLuma(await shot(), around(k)));
          }
          await freezeSong(await page(), {
            p,
            t,
            voices: false,
            breath,
            ...lightsOnly,
          });
          const base = meanLuma(await shot(), around(k));
          const range = Math.max(...series) - base;
          let step = 0;
          for (let i = 1; i < series.length; i += 1)
            step = Math.max(step, Math.abs(series[i] - series[i - 1]));
          steps.push({
            p,
            letter: letterName(k),
            range: round(range, 1),
            step: round(step, 1),
            share: round(step / Math.max(1e-9, range), 2),
            over: round(step - 0.25 * range, 2),
          });
        }
      check(
        "song-pulse: a lit letter's halo rises by at least 20 levels at progress 0.5 and 14 at progress 1",
        halos.every((h) => h.rise >= (h.p === 0.5 ? 20 : 14)),
        halos,
      );
      check(
        "song-pulse: stepped at 60 pictures a second no step is larger than a quarter of the range, to within half a level (a letter's attack, the breathing held still; the kick in the glow's box as seen)",
        // A quarter of the range, to within half a level of 255 (a mean
        // brightness step that small cannot be seen, and the breathing,
        // drawn in the look table's own steps of a quarter, moves with it).
        steps.every((s) => s.over <= 0.5) &&
          kicks.every(
            (k) =>
              k.stepOver <= 0.5 &&
              (!k.withSides || k.withSides.stepOver <= 0.5),
          ),
        {
          letters: steps,
          kicks: kicks.map((k) => [
            k.p,
            k.beat,
            k.stepShare,
            k.songOnlyStepShare,
            k.withSides?.stepShare ?? null,
          ]),
        },
      );
      // (4) The sharp letters' edge at 2x: white to just outside them.
      const clip = {
        x: Math.round(box.x + 370 * box.scale),
        y: Math.round(box.y + 322 * box.scale),
        width: Math.round(540 * box.scale),
        height: Math.round(78 * box.scale),
      };
      const edges = [];
      for (const p of [0.3, 0.6, 1])
        for (const t of [momentFor(0), momentFor(7)]) {
          await freezeSong(await page(2), { p, t });
          const on = await shot(2, clip);
          await freezeSong(await page(2), {
            p,
            t,
            voices: false,
            thump: false,
            sparks: false,
            kick: false,
          });
          const off = await shot(2, clip);
          await ev(await page(2), () => {
            const root = document.getElementById('mx-intro');
            for (const el of root.querySelectorAll(
              '.mx-canvas, .mx-tile, .mx-frame > *, .mx-layer:not([data-mx-layer="wordmark"])',
            ))
              if (!el.closest('[data-mx-layer="wordmark"]'))
                el.style.visibility = 'hidden';
            return new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
          });
          const glyph = await shot(2, clip);
          await ev(await page(2), () => {
            for (const el of document.querySelectorAll(
              '#mx-intro [style*="visibility: hidden"]',
            ))
              el.style.visibility = '';
          });
          const at = (pic, x, y) => LUMA(pic.data, (y * pic.width + x) * 3);
          const inside = (x, y) =>
            x >= 0 &&
            y >= 0 &&
            x < glyph.width &&
            y < glyph.height &&
            at(glyph, x, y) >= 250;
          let n = 0;
          let sumOn = 0;
          let sumOff = 0;
          for (let y = 2; y < glyph.height - 2; y += 1)
            for (let x = 2; x < glyph.width - 2; x += 1) {
              if (at(glyph, x, y) > 20) continue;
              let near = false;
              for (let dy = -2; dy <= 2 && !near; dy += 1)
                for (let dx = -2; dx <= 2; dx += 1)
                  if (
                    Math.abs(dx) + Math.abs(dy) <= 2 &&
                    inside(x + dx, y + dy)
                  ) {
                    near = true;
                    break;
                  }
              if (!near) continue;
              n += 1;
              sumOn += at(on, x, y);
              sumOff += at(off, x, y);
            }
          edges.push({
            p,
            t: round(t, 3),
            stepOn: round(255 - sumOn / n, 1),
            stepOff: round(255 - sumOff / n, 1),
          });
        }
      check(
        "song-pulse: at 2x the sharp letters keep their edge (the step from white to just outside them at least 85 % of the step without the song's light)",
        edges.length > 0 && edges.every((e) => e.stepOn >= 0.85 * e.stepOff),
        edges,
      );
      // (5) No dark band at the lit letters (SPEC 15.1 point 1). A letter's
      // light that stretches up and down with its band takes its cut-out
      // (the hollow) with it, so on a hit the light stands off below the
      // feet and above the tops: a dark strip that flashes with the beat.
      // At 2x on a full hit (the moment the weakest letter is lit most) at
      // progress 0.3, the letters' lights alone (nothing else drawn),
      // straight down from every foot of the name: where the light is
      // brightest, in frame px from the letter's edge (the glyph's half
      // level). Measured, the median of the 14 feet: stretch 0.14 8.9,
      // 0.04 6.2, 0 4.9; so the limit is 7.5.
      const FOOT_LIMIT_FPX = 7.5;
      let full = null;
      for (
        let i = Math.round((strong + 1) * SONG.fps);
        i < Math.round((SONG.duration - 12) * SONG.fps);
        i += 1
      ) {
        const low = Math.min(...shown.map((list) => list[i]));
        if (!full || low > full.low) full = { low, t: i / SONG.fps };
      }
      const footClip = {
        x: Math.round(box.x + 370 * box.scale),
        y: Math.round(box.y + 322 * box.scale),
        width: Math.round(540 * box.scale),
        height: Math.round(100 * box.scale),
      };
      const footPage = await page(2);
      const only = (which) =>
        ev(
          footPage,
          (which) => {
            const root = document.getElementById('mx-intro');
            if (which === 'glyph') {
              for (const el of root.querySelectorAll(
                '.mx-canvas, .mx-tile, .mx-frame > *, .mx-layer:not([data-mx-layer="wordmark"])',
              ))
                if (!el.closest('[data-mx-layer="wordmark"]'))
                  el.style.visibility = 'hidden';
            } else if (which === 'light') {
              for (const el of root.children) el.style.visibility = 'hidden';
              for (const el of root.querySelectorAll('.mx-voices'))
                el.style.visibility = 'visible';
            } else
              for (const el of root.querySelectorAll('[style*="visibility"]'))
                el.style.visibility = '';
            return new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
          },
          which,
        );
      await freezeSong(footPage, { p: 0.3, t: full.t, ...lightsOnly });
      await only('glyph');
      const footGlyph = await decode(
        await footPage.screenshot({ clip: footClip }),
      );
      await only('all');
      await only('light');
      const footLight = await decode(
        await footPage.screenshot({ clip: footClip }),
      );
      await only('all');
      const feet = [];
      {
        const dpr = 2;
        const fpx = dpr * box.scale;
        const at = (pic, x, y) => LUMA(pic.data, (y * pic.width + x) * 3);
        LOOK.wordmark.letters.forEach(([a, b], k) => {
          const x0 = Math.round((box.x + a * box.scale - footClip.x) * dpr);
          const x1 = Math.round((box.x + b * box.scale - footClip.x) * dpr);
          // Each column's lowest row of the letter, and the letter's baseline.
          const bottoms = [];
          for (
            let x = Math.max(1, x0);
            x <= Math.min(footGlyph.width - 2, x1);
            x += 1
          ) {
            let bottom = -1;
            for (let y = 0; y < footGlyph.height; y += 1)
              if (at(footGlyph, x, y) >= 128) bottom = y;
            bottoms.push([x, bottom]);
          }
          const base = Math.max(...bottoms.map(([, y]) => y));
          if (base < 0) return;
          // The feet: runs of at least three columns that reach the baseline.
          const runs = [];
          let run = [];
          for (const [x, y] of bottoms) {
            if (y >= base - 1) run.push(x);
            else if (run.length) runs.push(run.splice(0));
          }
          if (run.length) runs.push(run);
          for (const foot of runs.filter((r) => r.length >= 3)) {
            const x = foot[Math.floor(foot.length / 2)];
            const g0 = at(footGlyph, x, base);
            const g1 = at(footGlyph, x, base + 1);
            const edge = base + (g0 - 128) / Math.max(1e-6, g0 - g1);
            let best = null;
            for (
              let y = base + 1;
              y < Math.min(footLight.height, base + 1 + Math.round(16 * fpx));
              y += 1
            ) {
              let sum = 0;
              for (let dx = -1; dx <= 1; dx += 1)
                sum += at(footLight, x + dx, y);
              if (!best || sum / 3 > best.level)
                best = { level: sum / 3, d: (y - edge) / fpx };
            }
            feet.push({
              letter: letterName(k),
              brightestFpx: round(best.d, 2),
              level: round(best.level, 1),
            });
          }
        });
      }
      const footMedian = median(feet.map((f) => f.brightestFpx));
      check(
        `song-pulse: no dark band at the lit letters: at 2x on a full hit at progress 0.3, straight down from the name's feet, the letters' light is brightest within ${FOOT_LIMIT_FPX} frame px of the letter's edge (the median of the feet; SPEC 15.1 point 1)`,
        feet.length >= 8 &&
          footMedian !== null &&
          footMedian <= FOOT_LIMIT_FPX &&
          feet.every((f) => f.level > 5),
        {
          t: round(full.t, 3),
          stretch: SONG_LOOK.voices.stretch,
          medianFpx: round(footMedian, 2),
          feet: feet.map((f) => [f.letter, f.brightestFpx, f.level]),
        },
      );
      await made?.page.close();
    } finally {
      await browser.close();
    }
  }

  // ── song-strips: pictures for the design critic ────────────────────────
  const songStripPath = (name) => path.join(options.strips, `${name}.png`);

  async function songStripsRun() {
    if (!wanted(options, 'song-strips')) return;
    if (!SONG) return skip('song-strips', 'no song.json');
    const browser = await browserFor({ sound: true });
    try {
      const SIZE = { width: 1920, height: 1080 };
      const box = frameBox(SIZE.width, SIZE.height);
      const nameClip = {
        x: Math.round(box.x + 250 * box.scale),
        y: Math.round(box.y + 250 * box.scale),
        width: Math.round(776 * box.scale),
        height: Math.round(222 * box.scale),
      };
      const { page } = await songPage(browser, SIZE);
      await waitSongLight(page);
      const beat = SONG_RAW.beat;
      const period = 60 / beat.bpm;
      const beatsSince = (t) => (t - beat.firstBarAt) / period;
      // Each letter's level at t (tenths), as the letters show it.
      const bands = letterBands(LOOK.wordmark.letters.length);
      const shown = bands.map((band) =>
        voiceLevels(SONG.bands[band], SONG_LOOK.voices),
      );
      const label = (t) => {
        const b = Math.round(beatsSince(t) * 4) / 4;
        const bar = Math.floor(b / beat.beatsPerBar) + 1;
        const inBar = (b % beat.beatsPerBar) + 1;
        const i = Math.round(t * SONG.fps);
        const levels = shown
          .map(
            (list, k) => `${letterName(k)[0]}${Math.round((list[i] ?? 0) * 9)}`,
          )
          .join(' ');
        return `${round(t, 2)} s bar ${bar} beat ${inBar} | ${levels}`;
      };
      // (1) The name at eight moments of two bars (every beat) from the
      // entry a first start uses (SPEC 12.10 point 1), each at the progress
      // a fast first start shows then (the song begins at the takeover).
      const drop =
        SONG.firstStart ??
        SONG_RAW.starts.find((t) => t >= 30) ??
        beat.firstBarAt;
      const lightMs = Math.min(TIMES.lightMs, TIMES.letteringMs);
      const minSpanMs = TIMES.minTakeoverMs - lightMs;
      let fast = startProgress(stagePlan('full'), lightMs, {
        spanMs: Math.max(minSpanMs, TIMES.expectMs),
        minSpanMs,
        rampMs: TIMES.rampMs,
      });
      for (const stage of fast.plan.order)
        fast = arriveStage(fast, stage, 1900);
      fast = arriveStage(fast, 'settled', 1900);
      const two = [];
      for (let k = 0; k < 8; k += 1) {
        const t = drop + k * period;
        const p = round(progressAt(fast, (t - drop) * 1000), 2);
        await freezeSong(page, { p, t });
        two.push({
          buffer: await page.screenshot({ clip: nameClip }),
          label: `${label(t)} | p ${p}`,
        });
      }
      await contactSheet(two, songStripPath('song-1-two-bars-every-beat'), {
        columns: 2,
        width: 960,
      });
      // (2) One bar at eighth notes.
      const eighths = [];
      for (let k = 0; k < 8; k += 1) {
        const t = drop + 4 * period + (k * period) / 2;
        await freezeSong(page, { p: 0.6, t });
        eighths.push({
          buffer: await page.screenshot({ clip: nameClip }),
          label: label(t),
        });
      }
      await contactSheet(eighths, songStripPath('song-2-one-bar-eighths'), {
        columns: 2,
        width: 960,
      });
      // (3) The loading page at progress 0.2, 0.5, 0.8 and 1.0, the song at
      // a strong moment (a kick in the drop) and at a quiet one (the
      // opening's held chord).
      const strong = drop + 2 * period;
      const quiet = 6.0;
      const ladder = [];
      for (const [t, what] of [
        [strong, 'strong'],
        [quiet, 'quiet'],
      ])
        for (const p of [0.2, 0.5, 0.8, 1.0]) {
          await freezeSong(page, { p, t });
          ladder.push({
            buffer: await page.screenshot(),
            label: `p ${p}, ${what} (${round(t, 2)} s)`,
          });
        }
      await contactSheet(
        ladder,
        songStripPath('song-3-loading-strong-and-quiet'),
        {
          columns: 4,
          width: 480,
        },
      );
      // (4) The peak beside the same peak without the song's light; and at 2x.
      await freezeSong(page, { p: 1, t: strong });
      const peak = await page.screenshot();
      await freezeSong(page, {
        p: 1,
        t: strong,
        voices: false,
        thump: false,
        sparks: false,
      });
      const plain = await page.screenshot();
      await contactSheet(
        [
          {
            buffer: peak,
            label: `peak (p 1) with the song's light, ${round(strong, 2)} s`,
          },
          { buffer: plain, label: 'the same peak without it' },
        ],
        songStripPath('song-4-peak-with-and-without'),
        { columns: 2, width: 960 },
      );
      await page.close();
      const sharp2 = await songPage(browser, { ...SIZE, dpr: 2 });
      await waitSongLight(sharp2.page);
      await freezeSong(sharp2.page, { p: 1, t: strong });
      const peak2 = await sharp2.page.screenshot({ clip: nameClip });
      await freezeSong(sharp2.page, {
        p: 1,
        t: strong,
        voices: false,
        thump: false,
        sparks: false,
      });
      const plain2 = await sharp2.page.screenshot({ clip: nameClip });
      await contactSheet(
        [
          { buffer: peak2, label: 'peak with the song light, 2x, the name' },
          { buffer: plain2, label: 'without, 2x' },
        ],
        songStripPath('song-4b-peak-2x'),
        { columns: 1, width: 1560 },
      );
      await sharp2.page.close();
      // (6) A kick at 60 pictures a second: from 100 ms before the beat to
      // 400 ms after it, at progress 0.6, the name and its glow.
      const kickPage = await songPage(browser, SIZE);
      await waitSongLight(kickPage.page);
      const glowClip = {
        x: Math.round(box.x + 140 * box.scale),
        y: Math.round(box.y + 200 * box.scale),
        width: Math.round(1000 * box.scale),
        height: Math.round(320 * box.scale),
      };
      const kickAt = drop + 4 * period;
      const kickFrames = [];
      for (let f = -6; f <= 24; f += 1) {
        await freezeSong(kickPage.page, { p: 0.6, t: kickAt + f / 60 });
        kickFrames.push({
          buffer: await kickPage.page.screenshot({ clip: glowClip }),
          label: `${f >= 0 ? '+' : ''}${Math.round((f * 1000) / 60)} ms ${f === 0 ? '(the beat)' : ''}`,
        });
      }
      await contactSheet(kickFrames, songStripPath('song-6-kick-60fps'), {
        columns: 6,
        width: 400,
      });
      await kickPage.page.close();
      info('song-strips: written', options.strips);
    } finally {
      await browser.close();
    }
  }

  const scenarios = [
    wholeOpening,
    () => takeoverRun('web'),
    progressRun,
    skipRun,
    reloadRun,
    offRun,
    missingRun,
    soundRefusedRun,
    hiddenRun,
    failureRun,
    reducedRun,
    shapesRun,
    narrowSettleRun,
    mediaSessionRun,
    pauseRun,
    signalRun,
    standbyRun,
    overlayRun,
    lookRun,
    sidesRun,
    underLightRun,
    veilLightRun,
    pointerRun,
    keysUnderRun,
    staleTimingsRun,
    slowStartRun,
    slowVideoRun,
    busyTakeoverRun,
    escapeHeldRun,
    linksRun,
    welcomeRun,
    nameHomeRun,
    coverLimitRun,
    introCssRun,
    tailRun,
    fadeUpRun,
    songDataRun,
    songLettersRun,
    songSyncRun,
    songBeatRun,
    songRefusedRun,
    songReducedRun,
    songOverlayRun,
    songFilterRun,
    songContinuesRun,
    songGuardRun,
    songWayRun,
    songLatencyRun,
    songPulseRun,
    songStripsRun,
    stripsRun,
    timingsRun,
  ];
  for (const scenario of scenarios) {
    try {
      await scenario();
    } catch (error) {
      check(
        `${scenario.name || 'scenario'} ran to its end`,
        false,
        String(error?.stack || error)
          .split('\n')
          .slice(0, 4),
      );
    }
  }
  console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
  process.exitCode = failures ? 1 : 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
