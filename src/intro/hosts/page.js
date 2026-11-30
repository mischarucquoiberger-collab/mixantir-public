/**
 * The web page's host of the opening (index.html loads it before the app).
 * It is always loaded, so it is tiny and imports nothing: with the intro
 * off (flags.js set data-mx-intro="off", or nothing at all) and outside
 * the Mac app's launch window it does nothing. Otherwise:
 * - It holds keys and presses back from the app while the root is shown:
 *   <body> is inert (the root is a child of <html> and stays live), and
 *   capture listeners on window, registered before the app's own. Keys
 *   without Cmd, Ctrl or Alt stop there and lose their default action too
 *   (Tab would move the focus into the app beneath, Enter and Space would
 *   press its buttons; Escape would be the browser's Stop); only the
 *   function keys keep theirs. Presses on the root (pointer, mouse, touch,
 *   wheel, context menu) stop there too, so the app's document listeners
 *   never hear them. The run hears all of them first.
 * - It loads the run (./pageRun.js) and sets data-mx-alive once the run
 *   has adopted the root and started. A failed import, or intro.css not
 *   applied (its --mx-css is missing), does what flags.js's failsafe does:
 *   gate open, root removed, data-mx-intro="off".
 * - Inside the Mac app (data-mx-shell present) it obeys the shell's
 *   handoff, in every mode and also after the end or after the failsafe,
 *   until "go" was obeyed or the overlay is gone:
 *     data-mx-handoff="cover"       pure white over everything at once
 *     data-mx-handoff="cover-dark"  black with the overlay's last picture,
 *                                   the name on its plate (./nameHome.js,
 *                                   loaded with the cover; the shell
 *                                   decides the tone)
 *     then, once painted, data-mx-veil="up"
 *     data-mx-handoff="go"          the cover goes over 1.1 s (white: as the
 *                                   web page's reveal, ./coverOut.js, loaded
 *                                   with the cover; reduced motion: an even
 *                                   fade); the black dissolves while the
 *                                   name glides home to the header's title
 *                                   (SPEC 18; reduced motion, no title or
 *                                   the module late: an even fade of 0.7 s)
 *                                   and the root goes
 *   A cover that gets no "go" within 5 s goes by itself. The keys and
 *   presses stay held back from the app until "go" (SPEC 13.1 point 11c),
 *   also when the page's own run had let them go before the cover came.
 * - Whenever it removes the root (the end of the cover, giving up), or
 *   flags.js's failsafe removes it because this host came too late, the
 *   first-run card fades in and gets the focus the cover took
 *   (./appReveal.js, asked for as soon as this host has work: it is there
 *   long before the root goes, so nothing waits for it then).
 */
const MODES = new Set(['full', 'loading', 'shell']);
const VEIL_OUT_MS = 1100;
const IMPORT_LIMIT_MS = 8000;
const COVER_LIMIT_MS = 5000;
// How long "go" waits for the reveal's module before it fades evenly.
const COVER_OUT_WAIT_MS = 200;
// The black cover: how long it waits for the name before it says it is up
// (the shell waits 1 s for that), and the even fade of the black with the
// name in place when the name cannot go home (SPEC 18 point 4).
const NAME_WAIT_MS = 500;
const DARK_FADE_MS = 700;
const FUNCTION_KEY = /^F\d{1,2}$/;
// Presses that stop at the root while it is shown (passive: wheel, touch).
const PRESSES = [
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointerover',
  'pointerout',
  'mousedown',
  'mouseup',
  'mousemove',
  'mouseover',
  'mouseout',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
];
const PASSIVE_PRESSES = ['wheel', 'touchstart', 'touchmove', 'touchend'];
const EASE_OUT = 'cubic-bezier(0.333, 0.667, 0.667, 1)';
const COVERS = { cover: '#ffffff', 'cover-dark': '#000000' };
// The run's modules as the dev server names them (JSON modules carry
// Vite's `?import`).
const RUN_MODULES = [
  './pageRun.js',
  './appReveal.js',
  '../director.js',
  '../stage.js',
  '../sound.js',
  '../sequence.js',
  '../progress.js',
  '../look.js',
  '../songLook.js',
  '../songSound.js',
  '../veilOut.js',
  // The Stories switch (pageRun.js reads it for a ?story= address).
  '../../stories/enabled.js',
  '../data/look.json?import',
  '../data/envelope.json?import',
  '../data/song.json?import',
];

const html = document.documentElement;
const mode = html.getAttribute('data-mx-intro');
const underOverlay = html.getAttribute('data-mx-shell') === 'overlay';

/** The guard: on while the root is shown, released at the reveal. */
function keyGuard() {
  let handler = null;
  let on = true;
  const rootShown = () => {
    const root = document.getElementById('mx-intro');
    return root && !root.classList.contains('mx-passive') ? root : null;
  };
  const guard = (event) => {
    if (!on || !rootShown()) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!FUNCTION_KEY.test(event.key)) event.preventDefault();
    event.stopImmediatePropagation();
    if (handler) handler(event);
    else if (event.type === 'keydown' && event.key === 'Escape')
      html.setAttribute('data-mx-skip', '1');
  };
  const press = (event) => {
    const root = on ? rootShown() : null;
    if (
      !root ||
      !(event.target instanceof Node) ||
      !root.contains(event.target)
    )
      return;
    if (event.type === 'contextmenu') event.preventDefault();
    event.stopImmediatePropagation();
    handler?.(event);
  };
  const passive = { capture: true, passive: true };
  // The app's part of the page takes nothing while the root covers it
  // (SPEC 11.10 point 55): no focus, no press, no default action. The root
  // is a child of <html>, not of <body>, so it stays live.
  const body = document.body;
  const wasInert = body?.inert === true;
  if (body) body.inert = true;
  window.addEventListener('keydown', guard, true);
  window.addEventListener('keyup', guard, true);
  for (const name of PRESSES) window.addEventListener(name, press, true);
  for (const name of PASSIVE_PRESSES)
    window.addEventListener(name, press, passive);
  return {
    get held() {
      return on;
    },
    onKey(callback) {
      handler = callback;
    },
    release() {
      if (on && body && !wasInert) body.inert = false;
      on = false;
      handler = null;
      window.removeEventListener('keydown', guard, true);
      window.removeEventListener('keyup', guard, true);
      for (const name of PRESSES) window.removeEventListener(name, press, true);
      for (const name of PASSIVE_PRESSES)
        window.removeEventListener(name, press, passive);
    },
  };
}

let run = null;
let handedOff = false;
let keys = null;
// The app as without an opening once the root is gone: the first-run card
// fades in, the focus comes back (SPEC 13.1 points 1 and 11a).
let revealModule = null;
function askReveal() {
  revealModule ??= import('./appReveal.js').catch(() => null);
  return revealModule;
}
function revealApp() {
  askReveal().then((module) => module?.revealApp(document));
}

if (MODES.has(mode)) {
  keys = keyGuard();
  askReveal();
  let gaveUp = false;

  /** The run could not start: the page as without an intro (as the failsafe). */
  const giveUp = () => {
    if (run || gaveUp) return;
    gaveUp = true;
    // A cover of the Mac shell holds the keys until its "go".
    if (!handedOff) keys.release();
    if (html.getAttribute('data-mx-gate') === 'closed')
      html.setAttribute('data-mx-gate', 'open');
    const root = document.getElementById('mx-intro');
    const video = root?.querySelector('video');
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Nothing to release.
      }
    }
    if (!handedOff && root) {
      root.remove();
      revealApp();
    }
    html.setAttribute('data-mx-intro', 'off');
  };
  // However the root goes, the app gets its card and its keyboard back
  // (SPEC 13.1 point 11a). This host and the run do it themselves when they
  // remove the root; this watch is for flags.js's failsafe, which removes
  // it when this host came too late (SPEC 15.1 point 4). Once.
  const rootWatch = new MutationObserver(() => {
    if (document.getElementById('mx-intro')) return;
    rootWatch.disconnect();
    if (!run && !gaveUp && !handedOff) revealApp();
  });
  rootWatch.observe(html, { childList: true });
  const limit = setTimeout(giveUp, IMPORT_LIMIT_MS);
  // On the dev server every module is a request of its own, queued behind
  // the app's ~1400: ask for the run's modules all at once, so the video
  // starts sooner. (The build bundles them and preloads by itself.)
  if (import.meta.env?.DEV) {
    for (const name of RUN_MODULES) {
      const link = document.createElement('link');
      link.rel = 'modulepreload';
      link.href = new URL(name, import.meta.url).href;
      document.head.appendChild(link);
    }
  }
  import('./pageRun.js')
    .then(({ runPage }) => {
      clearTimeout(limit);
      // The failsafe gave up meanwhile, or a handoff came first: nothing
      // to run (a cover keeps the keys until its "go").
      if (gaveUp || handedOff || html.getAttribute('data-mx-intro') !== mode) {
        if (!handedOff) keys.release();
        return;
      }
      // intro.css did not arrive (or not in time): its layout is missing,
      // so the page is better without the opening than with it unplaced.
      const root = document.getElementById('mx-intro');
      if (
        root &&
        window.getComputedStyle(root).getPropertyValue('--mx-css').trim() !==
          '1'
      ) {
        giveUp();
        return;
      }
      run = runPage({ window, mode, keys });
      html.setAttribute('data-mx-alive', '1');
    })
    .catch(giveUp);
}

// The handoff (inside the Mac app only) -------------------------------------
if (html.hasAttribute('data-mx-shell') && (MODES.has(mode) || underOverlay)) {
  let veil = null;
  let handled = null;
  let observer = null;
  let colourShown = null;
  let coverLimit = null;
  let reveal = null;
  let home = null;
  // When the cover said it is up (page ms): the name rests from then.
  let coveredAt = null;

  /** The reveal's module, asked for with the white cover. */
  function loadReveal() {
    reveal ??= import('./coverOut.js').then(
      (module) => module.coverOut,
      () => null,
    );
    return reveal;
  }

  /** The name's module (./nameHome.js), asked for with the black cover. */
  function loadHome() {
    home ??= import('./nameHome.js').catch(() => null);
    return home;
  }
  const late = (ms) => new Promise((resolve) => setTimeout(resolve, ms, null));

  /**
   * The overlay's last picture on the black cover: the name on its plate.
   * Waits at most NAME_WAIT_MS; later, the cover stays plain black.
   */
  function nameOn(root) {
    let waiting = true;
    const still = () => waiting && veil === root;
    const drawn = loadHome()
      .then((module) =>
        module && still() ? module.drawName(root, window, still) : false,
      )
      .catch(() => false);
    return Promise.race([drawn, late(NAME_WAIT_MS)]).then(() => {
      waiting = false;
    });
  }

  function painted(callback) {
    let done = false;
    const once = () => {
      if (!done) {
        done = true;
        callback();
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(once));
    setTimeout(once, 250);
  }

  function cover(colour) {
    handedOff = true;
    run?.handoff();
    askReveal();
    // Nothing reaches the app under the cover until "go" (SPEC 13.1 point
    // 11c): the guard of this load, or a new one when the page's own run
    // had let it go already (its own ending came first).
    if (!keys?.held) keys = keyGuard();
    // This host holds the root now: flags.js's failsafe must leave it.
    if (!html.hasAttribute('data-mx-alive'))
      html.setAttribute('data-mx-alive', '1');
    if (html.getAttribute('data-mx-gate') === 'closed')
      html.setAttribute('data-mx-gate', 'open');
    colourShown = colour;
    if (colour === COVERS.cover) loadReveal();
    clearTimeout(coverLimit);
    // No "go" from the shell: the cover goes by itself.
    coverLimit = setTimeout(() => {
      if (veil) go();
    }, COVER_LIMIT_MS);
    let root = document.getElementById('mx-intro');
    if (!root) {
      root = document.createElement('div');
      root.id = 'mx-intro';
      root.setAttribute('aria-hidden', 'true');
      html.appendChild(root);
    }
    root.getAnimations?.().forEach((animation) => animation.cancel());
    root.replaceChildren();
    root.className = '';
    root.style.cssText =
      'position:fixed;top:0;right:0;bottom:0;left:0;z-index:9000;margin:0;' +
      `pointer-events:auto;opacity:1;background:${colour}`;
    veil = root;
    coveredAt = null;
    const named =
      colour === COVERS['cover-dark'] ? nameOn(root) : Promise.resolve();
    named.then(() =>
      painted(() => {
        if (veil !== root) return;
        coveredAt = window.performance?.now?.() ?? null;
        html.setAttribute('data-mx-veil', 'up');
      }),
    );
  }

  function go() {
    const root = veil ?? document.getElementById('mx-intro');
    handedOff = true;
    if (!veil) run?.handoff();
    const colour = veil ? colourShown : null;
    veil = null;
    clearTimeout(coverLimit);
    keys?.release();
    stop();
    if (!root) return;
    root.style.pointerEvents = 'none';
    root.classList.add('mx-passive');
    const even = (ms = VEIL_OUT_MS) =>
      root.animate?.([{ opacity: 1 }, { opacity: 0 }], {
        duration: ms,
        easing: EASE_OUT,
        fill: 'forwards',
      });
    const end = (ms = VEIL_OUT_MS) =>
      setTimeout(() => {
        root.remove();
        revealApp();
      }, ms + 50);
    const reduced =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    if (colour === COVERS['cover-dark']) {
      // The name goes home (its module came with the cover; if it is late,
      // or the name cannot go, the black and the name fade evenly).
      Promise.race([reduced ? null : loadHome(), late(COVER_OUT_WAIT_MS)]).then(
        (module) => {
          let ms = 0;
          try {
            ms = Number(module?.nameHome(root, window, { coveredAt })) || 0;
          } catch {
            ms = 0;
          }
          if (ms > 0) end(ms);
          else {
            even(DARK_FADE_MS);
            end(DARK_FADE_MS);
          }
        },
      );
      return;
    }
    if (colour !== COVERS.cover || reduced) {
      even();
      end();
      return;
    }
    // White: the same ending as the web page's (its module came with the
    // cover; if it is late, an even fade).
    Promise.race([
      loadReveal(),
      new Promise((resolve) => setTimeout(resolve, COVER_OUT_WAIT_MS, null)),
    ]).then((coverOut) => {
      let shaped = false;
      try {
        shaped = Boolean(coverOut?.(root, window, VEIL_OUT_MS));
      } catch {
        shaped = false;
      }
      if (!shaped) even();
      end();
    });
  }

  /** The watcher's life ends with go, or when the overlay is gone. */
  function stop() {
    observer?.disconnect();
    observer = null;
  }

  const handoff = () => {
    if (html.getAttribute('data-mx-shell') === 'gone' && !veil) {
      stop();
      return;
    }
    const value = html.getAttribute('data-mx-handoff');
    if (value === handled) return;
    handled = value;
    if (typeof value === 'string' && Object.hasOwn(COVERS, value))
      cover(COVERS[value]);
    else if (value === 'go') go();
  };
  observer = new MutationObserver(handoff);
  observer.observe(html, {
    attributes: true,
    attributeFilter: ['data-mx-handoff', 'data-mx-shell'],
  });
  // Read as state: a handoff written before this ran.
  handoff();
}
