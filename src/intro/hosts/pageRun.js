/**
 * One run of the opening in the web page, loaded by ./page.js only when
 * the intro is on. Modes (data-mx-intro, from flags.js):
 * - full: the splash: the loading page with the song (as far as the
 *   browser lets it sound; a key or pointer press that counts as a user
 *   action lets it), the white finale, then the root goes; Escape on it
 *   silences the song. Only with the film (?intro=film: flags.js puts the
 *   video in the root) the video plays first, with sound (muted if the
 *   browser refuses it), Escape skips it, and the gate opens at the
 *   takeover or skip (SPEC 17.2 point 5).
 * - loading: the short loading page (gate open from the start, no video,
 *   plain fade at the peak); on the web page (not in the Mac app, whose
 *   shell plays it) with the song: at once when the browser lets it,
 *   unfiltered, fading in over 0.6 s, playing on to its end after the
 *   page has gone (SPEC 17.2 point 7).
 * - shell: the page under the Mac app's launch overlay: plate and
 *   lettering only, no light, no sound; ./page.js hands over.
 * It writes data-mx-state (the sequence's phase), data-mx-progress
 * (where the light is heading, two decimals), data-mx-beat (how much the
 * finale's first part was stretched for the song's beat: the signed change
 * of its length, whole ms), data-mx-song-audio (which way the song is
 * heard: webaudio or element) and data-mx-latency (the audio output's
 * latency the song's light is shifted by, whole ms) on <html>, follows
 * data-mx-boot (written by bootReport.js) and data-mx-shell="gone", and
 * reads data-mx-skip (an Escape that came before it ran). After the end
 * the root is removed, every listener is let go, and the song is let go
 * when its own fade is over (an Escape or a hidden page still cuts that
 * tail short). The first-run card, held back while the root is there
 * (intro.css), fades in when it goes, and the keyboard focus the cover
 * took comes back (./appReveal.js).
 * A story link (?story=, ?stories) ends the short page when the app
 * uncovers, as the app starts the story (SPEC 13.1 point 11e).
 * The song (SPEC 12.5 to 12.7): it opens with the light (a filter) and
 * goes on from start to start (its place in localStorage, SONG_PLACE_KEY);
 * ?song=plain in the address switches both off for that load, with the
 * song's light: the plain song from the top.
 */
import lookTable from '../data/look.json' with { type: 'json' };
import envelope from '../data/envelope.json' with { type: 'json' };
import songData from '../data/song.json' with { type: 'json' };
import { lookTimes, normalizeLook } from '../look.js';
import { normalizeSongData, songSetup } from '../songLook.js';
import {
  SONG_PLACE_KEY,
  normalizeSongOpens,
  songContinuing,
} from '../songSound.js';
import { sequenceConfig } from '../sequence.js';
import {
  TIMINGS_KEY,
  parseTimings,
  serializeTimings,
  stagePlan,
} from '../progress.js';
import { createDirector } from '../director.js';
import { revealApp } from './appReveal.js';
import { storiesEnabled } from '../../stories/enabled.js';

export const PLAYED_KEY = 'gev:intro-played:v1';
const KINDS = { full: 'full', loading: 'loading', shell: 'standby' };
const GATE_PAINT_LIMIT_MS = 120;
// Escape and a touch's pointerdown are no user action for the browser.
const GESTURES = ['keydown', 'pointerup', 'click', 'touchend'];

function storage(window, name) {
  try {
    return window[name] ?? null;
  } catch {
    return null;
  }
}

function readStored(window, name, key) {
  try {
    return storage(window, name)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(window, name, key, value) {
  try {
    const place = storage(window, name);
    if (!place) return false;
    place.setItem(key, value);
    return true;
  } catch {
    // Storage refused: nothing is remembered.
    return false;
  }
}

/**
 * The tab's name keeps the once-per-tab mark when storage is refused
 * (flags.js reads it). This changes the name of a tab that has one (a page
 * opened by a link with a target name): the mark is added after it, so the
 * name still starts as it did, and in browsers that keep a tab's name
 * across sites the next site in that tab could read that this app had been
 * open there. Only when storage is refused, which is rare.
 */
export const NAME_MARK = 'mx-intro-played';
function markName(window) {
  try {
    const name = String(window.name || '');
    if (!name.includes(NAME_MARK))
      window.name = name ? `${name} ${NAME_MARK}` : NAME_MARK;
  } catch {
    // Nothing to keep it in.
  }
}

/** The values data-mx-boot took, in order, from one batch of records. */
export function attributeValues(records, name, current) {
  const changes = records.filter((record) => record.attributeName === name);
  return changes.map((record, i) =>
    i + 1 < changes.length ? changes[i + 1].oldValue : current,
  );
}

/**
 * Whether the address opens a story (?story= or ?stories, as the Stories
 * controller reads them): the app starts it the moment it uncovers.
 */
export function storyLinked(window) {
  // Stories switched off (src/stories/enabled.js): no address opens a story.
  if (!storiesEnabled()) return false;
  try {
    const Params = window.URLSearchParams ?? globalThis.URLSearchParams;
    const params = new Params(window.location.search);
    return params.has('story') || params.has('stories');
  } catch {
    return false;
  }
}

/** Whether the address asks for the plain song (?song=plain). */
export function songPlainAsked(window) {
  try {
    const Params = window.URLSearchParams ?? globalThis.URLSearchParams;
    return new Params(window.location.search).get('song') === 'plain';
  } catch {
    return false;
  }
}

/**
 * @param {{ window: Window, mode: 'full'|'loading'|'shell', keys?: object, look?: object, envelope?: object, song?: object, songEffects?: boolean, songContinues?: boolean }} options
 *   keys: page.js's key guard ({ onKey(handler), release() });
 *   song: the song's data (song.json); songEffects: false plays it plain
 *   (no light of the song, no filter, no beat in the finale); songContinues:
 *   false begins it at the top and keeps no place
 * @returns {{ handoff: () => void, director: object }}
 */
export function runPage({
  window,
  mode,
  keys = null,
  look: rawLook = lookTable,
  envelope: curve = envelope,
  song: rawSong = songData,
  songEffects = true,
  songContinues = true,
}) {
  const document = window.document;
  const html = document.documentElement;
  const kind = KINDS[mode];
  const look = normalizeLook(rawLook);
  const reduced =
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  let root = document.getElementById('mx-intro');
  if (!root) {
    root = document.createElement('div');
    root.id = 'mx-intro';
    root.setAttribute('aria-hidden', 'true');
    html.appendChild(root);
  }
  root.classList.add('mx-root');
  const intro = root.getAttribute('data-mx-assets') || '/intro/';
  const assets = {
    intro,
    brand: new window.URL('../brand/', new window.URL(intro, document.baseURI))
      .href,
    media: intro + 'media/',
  };
  const frame = root.querySelector('.mx-frame');
  const video = root.querySelector('video');
  const offs = [];
  let removed = false;
  let handingOff = false;
  let lastBoot = null;
  const planKind = kind === 'full' ? 'full' : 'loading';
  const stored = parseTimings(readStored(window, 'localStorage', TIMINGS_KEY));
  const plan = stagePlan(planKind, stored);

  // The song seen in the light (SPEC 12), or null for the plain song;
  // ?song=plain switches the song's effects and its continuing off. The
  // short page's song is plain (no light of the song, no filter); inside
  // the Mac app it has none (data-mx-shell: the shell plays it).
  const plain = songPlainAsked(window);
  const shortSong = kind === 'loading' && !html.hasAttribute('data-mx-shell');
  const effects = songEffects !== false && !plain && kind !== 'loading';
  const songSet = songSetup(rawSong, rawLook?.song, { effects });
  const filter = effects ? normalizeSongOpens(rawLook?.song?.opens) : null;
  const continuing = songContinuing({
    data: songSet?.data ?? normalizeSongData(rawSong),
    look: rawLook?.song,
    stored: readStored(window, 'localStorage', SONG_PLACE_KEY),
    continues: songContinues !== false && !plain,
  });

  const config = sequenceConfig({
    kind,
    // The film only when flags.js put the video in (?intro=film).
    video: kind === 'full' ? Boolean(video) : undefined,
    song: shortSong,
    reducedMotion: reduced,
    takeoverAt: look.takeoverAt,
    times: { ...lookTimes(look), expectMs: plan.total },
    beat: songSet?.data.beat
      ? { ...songSet.data.beat, ...songSet.look.beat }
      : null,
    songMs: songSet ? songSet.data.duration * 1000 : null,
  });

  function paintedThen(callback) {
    let done = false;
    const once = () => {
      if (!done) {
        done = true;
        callback();
      }
    };
    window.requestAnimationFrame(() => window.requestAnimationFrame(once));
    window.setTimeout(once, GATE_PAINT_LIMIT_MS);
  }

  /** The root stops taking keys and pointer events (the app is beneath). */
  function letGo() {
    root.classList.add('mx-passive');
    root.style.pointerEvents = 'none';
    keys?.release();
  }

  function remove() {
    if (removed) return;
    removed = true;
    letGo();
    for (const off of offs.splice(0)) off();
    root.remove();
    // The first-run card fades in and gets the focus the cover took (SPEC
    // 11.9 point 51, 13.1 points 1 and 11a).
    revealApp(document);
  }

  // The song's tail after the reveal: Escape still silences it (the keys
  // reach the app again; this only listens).
  let tailKeys = null;
  function hearTail() {
    if (tailKeys) return;
    tailKeys = (event) => {
      if (event.key === 'Escape' && !event.repeat)
        director.dispatch({ type: 'silence' });
    };
    window.addEventListener('keydown', tailKeys, true);
  }
  function stopTail() {
    if (tailKeys) window.removeEventListener('keydown', tailKeys, true);
    tailKeys = null;
  }

  const director = createDirector({
    window,
    root,
    frame,
    video,
    look,
    envelope: curve,
    config,
    plan,
    assets,
    soundMode: 'webaudio',
    lights: kind !== 'standby',
    motion: !reduced,
    song: songSet,
    filter,
    entry: continuing.entry,
    keepPlace: continuing.keepPlace,
    firstFrame: 'ready',
    // Development pages read the lettering from wordmark.svg until the look
    // table carries its path data; a built page never fetches it.
    fetchText: import.meta.env?.DEV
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
          if (effect.phase === 'done' && !handingOff) {
            remove();
            stopTail();
            // Let the run's own end finish before it lets go of itself.
            window.setTimeout(() => director.dispose(), 0);
          }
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
        case 'song-audio':
          // Which way the song is heard (for checks).
          html.setAttribute('data-mx-song-audio', effect.way);
          break;
        case 'song-place':
          // Where the next opening goes on with the song (SPEC 12.6).
          writeStored(window, 'localStorage', SONG_PLACE_KEY, effect.text);
          break;
        case 'gate-open':
          // After the takeover is on screen: the start that follows keeps
          // the main thread busy for a while.
          if (html.getAttribute('data-mx-gate') === 'closed')
            paintedThen(() => html.setAttribute('data-mx-gate', 'open'));
          break;
        case 'mark-played':
          if (!writeStored(window, 'sessionStorage', PLAYED_KEY, '1'))
            markName(window);
          break;
        case 'timings':
          writeStored(
            window,
            'localStorage',
            TIMINGS_KEY,
            serializeTimings(
              readStored(window, 'localStorage', TIMINGS_KEY),
              planKind,
              effect.timings,
            ),
          );
          break;
        case 'finale-reveal':
        case 'end':
          letGo();
          if (config.song) hearTail();
          break;
        case 'remove':
          remove();
          break;
        case 'handoff':
          // The Mac shell's cover holds the page now: the keys stay held
          // back from the app until its "go" (page.js lets them go: SPEC
          // 13.1 point 11c); this run hears none of them any more.
          removed = true;
          keys?.onKey(() => {});
          stopTail();
          for (const off of offs.splice(0)) off();
          director.dispose();
          break;
        default:
          break;
      }
    },
  });

  function listen(target, name, handler, options) {
    target.addEventListener(name, handler, options);
    offs.push(() => target.removeEventListener(name, handler, options));
  }

  // A story link: the app starts the story the moment it uncovers, so the
  // short page fades out then (its plain 0.5 s fade) rather than climb to
  // its peak and wait for the globe to settle under a story that is
  // already playing (SPEC 13.1 point 11e).
  const endAtUncovered = kind === 'loading' && storyLinked(window);
  function stage(value) {
    if (!value || value === lastBoot) return;
    lastBoot = value;
    director.arrive(value);
    director.dispatch({ type: 'stage', stage: value });
    if (endAtUncovered && value === 'uncovered')
      director.dispatch({ type: 'finale' });
  }

  // Escape: skips the video, and on the loading page silences the song.
  // Every key reaches this first (page.js's guard holds them back from the
  // app while the root is shown).
  keys?.onKey((event) => {
    // Presses on the root: the ones that count as a user action let
    // refused sound play (the guard keeps them from the window's other
    // listeners, these included).
    if (event.type !== 'keydown' && event.type !== 'keyup') {
      if (GESTURES.includes(event.type) && director.needsGesture)
        director.dispatch({ type: 'sound-unlocked' });
      return;
    }
    if (event.type !== 'keydown') return;
    if (event.key !== 'Escape') {
      if (director.needsGesture) director.dispatch({ type: 'sound-unlocked' });
      return;
    }
    // A held key repeats: one press is one Escape.
    if (event.repeat) return;
    if (['video', 'logo', 'loading', 'finale'].includes(director.state.phase))
      director.dispatch({ type: 'skip' });
  });
  // A press that counts as a user action lets refused sound play.
  for (const name of GESTURES)
    listen(
      window,
      name,
      (event) => {
        if (name === 'keydown' && event.key === 'Escape') return;
        if (director.needsGesture)
          director.dispatch({ type: 'sound-unlocked' });
      },
      true,
    );
  listen(root, 'contextmenu', (event) => event.preventDefault());

  const observer = new window.MutationObserver((records) => {
    for (const value of attributeValues(
      records,
      'data-mx-boot',
      html.getAttribute('data-mx-boot'),
    ))
      stage(value);
    if (
      records.some((record) => record.attributeName === 'data-mx-shell') &&
      html.getAttribute('data-mx-shell') === 'gone'
    )
      director.dispatch({ type: 'shell-gone' });
    if (
      records.some((record) => record.attributeName === 'data-mx-skip') &&
      html.hasAttribute('data-mx-skip')
    ) {
      html.removeAttribute('data-mx-skip');
      director.dispatch({ type: 'skip' });
    }
  });
  observer.observe(html, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['data-mx-boot', 'data-mx-shell', 'data-mx-skip'],
  });
  offs.push(() => observer.disconnect());

  director.start();
  // The short page and the stand-by have the plate as the root's
  // background (flags.js) until the stage's own plate is painted; then it
  // goes, so the plate dims with the light as the table says.
  if (kind !== 'full')
    director.stage.plateReady.then(() =>
      paintedThen(() => {
        if (!removed) root.style.backgroundImage = 'none';
      }),
    );
  // Read as state when the watchers start: stages written before this run
  // began, an overlay already gone, an Escape that came early.
  stage(html.getAttribute('data-mx-boot'));
  if (html.getAttribute('data-mx-shell') === 'gone')
    director.dispatch({ type: 'shell-gone' });
  if (html.hasAttribute('data-mx-skip')) {
    html.removeAttribute('data-mx-skip');
    director.dispatch({ type: 'skip' });
  }

  return {
    director,
    handoff() {
      if (removed) return;
      handingOff = true;
      director.dispatch({ type: 'handoff' });
    },
  };
}
