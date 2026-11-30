/*
 * The opening's first decision, made before the first paint (a classic
 * script in <head>, before the stylesheets; the page's policy forbids
 * inline scripts). It sets data-mx-intro on <html>:
 *   off      embedded (GEV_EMBED_INLINE, ?embed=1, the MCP panel);
 *            ?intro=0; automation (navigator.webdriver, ?welcome=0) unless
 *            ?intro=1; the Mac app says off; an Electron page without the
 *            Mac app's word (a preload that failed never plays a second
 *            video)
 *   shell    the Mac app's launch window, first load (under the overlay)
 *   loading  the short loading page (later loads, ?intro=loading, other
 *            Mac app windows, a link that carries a view: a hash, a share
 *            link's /share/<code> or one of story, stories, q, v, l, lo,
 *            sl; a browser asking to save data)
 *   full     the whole opening, once per tab session (?intro=full: always):
 *            the splash, the loading page with the song and the finale;
 *            the film first only with ?intro=film (always), which is the
 *            only way anything of the film is asked for (SPEC 17.2 point 5)
 * Inside the Mac app (data-mx-shell, set by its preload) only that word
 * counts; address switches are ignored there.
 * When the intro is off it does nothing else: no element, no request.
 * Otherwise it creates the root element (and with the film the paused
 * video over its poster, so frame 0 is on screen at the first paint) and
 * starts nothing: src/intro/hosts/page.js adopts them. With the film it
 * asks for frame 0 at once with a high priority; if it is not there for
 * the first paint, the frame starts black and fades up (0.2 s) when it
 * comes, never pops. It also catches Escape at once then (the browser's
 * Stop key while the page loads) and notes an early press as data-mx-skip
 * for the host. Without the film the root shows the plate at once, as on
 * the short loading page, and the app's start is not held back.
 * Failsafe: without a sign of life from the host (data-mx-alive) within 4 s
 * (longer, up to 12 s more, while the page's stylesheets or the deferred
 * scripts in front of the host are still loading: the host cannot run
 * before them, and it gets 4 s from when they have run) it opens the gate,
 * removes the root and sets off. No global is added.
 */
(function () {
  'use strict';
  var w = window;
  var d = document;
  var html = d.documentElement;
  var PLAYED = 'gev:intro-played:v1';
  var SHELL_SEEN = 'gev:intro-shell-seen:v1';
  var FAILSAFE_MS = 4000;
  var STYLES_STEP_MS = 500;
  var STYLES_LIMIT_MS = 12000;
  var FADE_UP_MS = 200;
  var FADE_UP_LIMIT_MS = 2500;
  // Parameters of a link that carries a view (a shared view, a search, a
  // story, the Stories landing): it gets the short loading page, not the
  // film.
  var VIEW_PARAMS = ['story', 'stories', 'q', 'v', 'l', 'lo', 'sl'];
  // File names as the look table (src/intro/data/look.json) gives them.
  var POSTER = 'poster.webp';
  var VIDEO = 'media/intro.mp4';
  var PLATE = 'plate.png';

  function param(name) {
    try {
      return new URLSearchParams(w.location.search).get(name);
    } catch (e) {
      return null;
    }
  }
  // When storage is refused, the tab's name keeps the once-per-tab mark
  // (hosts/pageRun.js writes it there then), so a reload is still short.
  var NAME_MARK = 'mx-intro-played';
  function seen(key) {
    try {
      return w.sessionStorage.getItem(key) !== null;
    } catch (e) {
      try {
        return key === PLAYED && String(w.name || '').indexOf(NAME_MARK) !== -1;
      } catch (e2) {
        return false;
      }
    }
  }
  // A share link carries its view in the path: <app>/share/<code>.
  var SHARE_PATH = /\/share\/[^/]+\/?$/;
  function carriesView() {
    try {
      if (String(w.location.hash || '').length > 1) return true;
      if (SHARE_PATH.test(String(w.location.pathname || ''))) return true;
    } catch (e) {
      // No address to read.
    }
    for (var i = 0; i < VIEW_PARAMS.length; i += 1)
      if (param(VIEW_PARAMS[i]) !== null) return true;
    return false;
  }
  function savesData() {
    try {
      var connection = w.navigator.connection;
      return Boolean(connection && connection.saveData === true);
    } catch (e) {
      return false;
    }
  }
  function remember(key) {
    try {
      w.sessionStorage.setItem(key, '1');
    } catch (e) {
      // Storage refused: every load counts as the first.
    }
  }

  var intro = param('intro');
  // The film is played first only when the address asks for it.
  var film = false;
  var shell = html.getAttribute('data-mx-shell');
  var electron = /\bElectron\//.test(String(w.navigator.userAgent || ''));
  var mode;
  if (w.GEV_EMBED_INLINE === true) {
    mode = 'off';
  } else if (shell !== null) {
    // Inside the Mac app the shell decides; the page never plays the video
    // or the song itself.
    if (shell === 'overlay') {
      if (seen(SHELL_SEEN)) {
        mode = 'loading';
      } else {
        mode = 'shell';
        remember(SHELL_SEEN);
      }
    } else if (shell === 'page') {
      mode = 'loading';
    } else {
      mode = 'off';
    }
  } else if (electron || param('embed') === '1' || intro === '0') {
    mode = 'off';
  } else if (intro === 'film') {
    mode = 'full';
    film = true;
  } else if (intro === 'full') {
    mode = 'full';
  } else if (intro === 'loading') {
    mode = 'loading';
  } else if (
    (w.navigator.webdriver === true || param('welcome') === '0') &&
    intro !== '1'
  ) {
    mode = 'off';
  } else if (carriesView() || savesData()) {
    // The view is what was asked for (the once-per-tab mark stays unset).
    mode = 'loading';
  } else {
    mode = seen(PLAYED) ? 'loading' : 'full';
  }
  html.setAttribute('data-mx-intro', mode);
  if (mode === 'off') return;

  // Images and media live next to this file (/intro/ on the web).
  var base;
  try {
    var script = d.currentScript;
    base = new URL(
      '.',
      script && script.src ? script.src : new URL('/intro/', w.location.href),
    ).href;
  } catch (e) {
    base = '/intro/';
  }

  var root = d.createElement('div');
  root.id = 'mx-intro';
  root.setAttribute('aria-hidden', 'true');
  root.setAttribute('data-mx-assets', base);
  // Critical styles inline, so the first paint shows the root without
  // waiting for any stylesheet: fixed, the whole window, true black, above
  // everything of the app (the highest is 2001). (Pointer events are
  // intro.css's: the root lets them through from the reveal on.)
  root.style.cssText =
    'position:fixed;top:0;right:0;bottom:0;left:0;z-index:9000;margin:0;' +
    'background:#000;overflow:hidden;contain:strict;container-type:size;' +
    'isolation:isolate';
  var video = null;
  if (mode === 'full' && film) {
    // The frame: a box with the video's shape that covers the window. Every
    // layer is placed in it in frame coordinates (intro.css has the same).
    var frame = d.createElement('div');
    frame.className = 'mx-frame';
    // At least 640 of the frame's 1276 pixels stay in a narrow window
    // (true black above and below), so the name is never cut off.
    frame.style.cssText =
      'position:absolute;' +
      'left:calc(50% - max(50vw, min(50vh * 1276 / 720, 50vw * 1276 / 640)));' +
      'top:calc(50% - max(50vw * 720 / 1276, min(50vh, 50vw * 720 / 640)));' +
      'width:max(100vw, min(100vh * 1276 / 720, 100vw * 1276 / 640));' +
      'height:max(100vw * 720 / 1276, min(100vh, 100vw * 720 / 640));' +
      'left:calc(50% - max(50cqw, min(50cqh * 1276 / 720, 50cqw * 1276 / 640)));' +
      'top:calc(50% - max(50cqw * 720 / 1276, min(50cqh, 50cqw * 720 / 640)));' +
      'width:max(100cqw, min(100cqh * 1276 / 720, 100cqw * 1276 / 640));' +
      'height:max(100cqw * 720 / 1276, min(100cqh, 100cqw * 720 / 640));' +
      // Frame 0 as a picture under the video, until its own frame is there.
      'background:#000 url("' +
      base +
      POSTER +
      '") 0 0 / 100% 100% no-repeat';
    video = d.createElement('video');
    video.className = 'mx-video';
    video.preload = 'auto';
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
    video.style.cssText =
      'position:absolute;top:0;left:0;width:100%;height:100%;' +
      'object-fit:cover;background:transparent;display:block';
    video.setAttribute('poster', base + POSTER);
    // When the request began: the host reads the download's pace from it.
    try {
      video.setAttribute('data-mx-at', String(Math.round(w.performance.now())));
    } catch (e) {
      // No clock: the host counts from the page's start.
    }
    video.setAttribute('src', base + VIDEO);
    frame.appendChild(video);
    root.appendChild(frame);
    // Frame 0 as early as possible, and never as a pop: if it is not there
    // for the first paint, the frame starts black and fades up when it is.
    var still = d.createElement('img');
    try {
      still.fetchPriority = 'high';
    } catch (e) {
      // An older browser.
    }
    still.src = base + POSTER;
    var faded = false;
    var fadeUp = function () {
      if (faded) return;
      faded = true;
      frame.style.opacity = '';
      try {
        if (frame.animate)
          frame.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: FADE_UP_MS,
            easing: 'ease-out',
          });
      } catch (e) {
        // Shown at once.
      }
    };
    if (w.requestAnimationFrame)
      w.requestAnimationFrame(function () {
        if ((still.complete && still.naturalWidth > 0) || video.readyState >= 2)
          return;
        frame.style.opacity = '0';
        still.addEventListener('load', fadeUp);
        still.addEventListener('error', fadeUp);
        video.addEventListener('loadeddata', fadeUp);
        w.setTimeout(fadeUp, FADE_UP_LIMIT_MS);
      });
    // The app's heavy start waits for the end of the video.
    html.setAttribute('data-mx-gate', 'closed');
  } else {
    // The plate (the video's title card) as the background: center / cover
    // is exactly the frame's mapping.
    root.style.background =
      '#000 url("' +
      base +
      PLATE +
      '") 50% 50% / max(100vw, min(100vh * 1276 / 720, 100vw * 1276 / 640)) auto no-repeat';
  }
  html.appendChild(root);

  // Escape at once while the film is to play: it must not stop the page's
  // loading, and an early press skips the video once the host runs.
  function onEscape(event) {
    if (event.key !== 'Escape') return;
    if (!root.parentNode) {
      w.removeEventListener('keydown', onEscape, true);
      return;
    }
    event.preventDefault();
    if (!html.hasAttribute('data-mx-alive'))
      html.setAttribute('data-mx-skip', '1');
  }
  if (mode === 'full' && film) w.addEventListener('keydown', onEscape, true);

  // The host is a module script: it cannot run before the page's
  // stylesheets have arrived (a slow font service delays it), nor before
  // the deferred scripts in front of it (the built page's 3D engine, 5.7
  // MB). It gets its 4 s from the moment they have run (DOMContentLoaded).
  // Wait for them, up to a limit, before deciding that the host is dead.
  var scriptsAt = d.readyState === 'loading' ? null : -Infinity;
  try {
    d.addEventListener('DOMContentLoaded', function () {
      scriptsAt = Date.now();
    });
  } catch (e) {
    scriptsAt = -Infinity;
  }
  function stylesPending() {
    var links = d.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i += 1) if (!links[i].sheet) return true;
    if (d.readyState === 'loading' || scriptsAt === null) return true;
    return Date.now() - scriptsAt < FAILSAFE_MS;
  }
  var waited = 0;
  function failsafe() {
    if (html.hasAttribute('data-mx-alive')) {
      // The host has the keys from here on.
      w.removeEventListener('keydown', onEscape, true);
      return;
    }
    if (waited < STYLES_LIMIT_MS && stylesPending()) {
      waited += STYLES_STEP_MS;
      w.setTimeout(failsafe, STYLES_STEP_MS);
      return;
    }
    if (html.getAttribute('data-mx-gate') === 'closed')
      html.setAttribute('data-mx-gate', 'open');
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch (e) {
        // Nothing to release.
      }
    }
    if (root.parentNode) root.parentNode.removeChild(root);
    w.removeEventListener('keydown', onEscape, true);
    // The host may have made the app's part inert before it stalled.
    if (d.body) d.body.inert = false;
    html.setAttribute('data-mx-intro', 'off');
  }
  w.setTimeout(failsafe, FAILSAFE_MS);
})();
