/**
 * Warm before the click (SPEC 22.12). When the app's page has started with
 * LIVE ONLY on and Cameras off, the live camera list is asked once in the
 * background WARM_LIST_AFTER_SHOWN_MS after the app is shown, and the answer
 * is kept for the layer's first start (`_prefetchedCatalog`; catalog.js uses
 * it while it is at most 60 s old and made with the same choice). The ask
 * also wakes the server's on-air census, so its pass runs before the click.
 *
 * - While the answer's census is not ready (`live.ready` false) the ask is
 *   repeated on the layer's own series (4, 10, 25, 60, 60, 60 s), so the
 *   kept answer stays fresh.
 * - It stops for good when the census is ready, when the series is spent,
 *   or when the layer starts (Cameras on: its own watch takes over; an ask
 *   still in flight is then waited for by the layer's first read, never
 *   repeated). It pauses while LIVE ONLY is off or the page is hidden (an
 *   ask in flight is given up) and goes on when both come back.
 * - Nothing before the app is shown, nothing with LIVE ONLY off, and never
 *   a camera picture or stream: only GET /api/cctv/sources?live=1.
 *
 * Every timer and the document are injectable; `dispose()` ends it all.
 */
import { liveSummaryFrom } from './catalog.js';
import { liveRecheckStep } from './lifecycle.js';

/** The background ask is made this long after the app is shown. */
export const WARM_LIST_AFTER_SHOWN_MS = 2500;
/** Until the app is shown, it looks this often. */
export const WARM_LIST_SHOWN_LOOK_MS = 500;

/**
 * Whether the app is shown (the rule of src/audio/ambience.js): in the Mac
 * app's launch window (`data-mx-shell="overlay"`) once the shell's opening
 * is gone; otherwise when no opening is over the page and its loading
 * screen is gone.
 */
export function warmAppShown(doc) {
  try {
    const html = doc.documentElement;
    const shell = html?.getAttribute?.('data-mx-shell');
    if (html?.getAttribute?.('data-mx-handoff') === 'go' || shell === 'gone')
      return true;
    if (shell === 'overlay') return false;
    if (doc.getElementById('mx-intro')) return false;
    const loading = doc.getElementById('loading-screen');
    return !loading || loading.classList.contains('hidden');
  } catch {
    return false;
  }
}

export function createWarmList({ state, source }) {
  let doc = null;
  // Called as plain functions: a browser's setTimeout throws "Illegal
  // invocation" when called as a method of another object.
  let timers = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  let now = () => Date.now();
  let phase = 'idle'; // idle | looking | waiting | asking | paused | done
  let timer = 0;
  let flight = null;
  let count = 0;
  let shown = false;
  let asks = 0;

  const clear = () => {
    if (timer) timers.clearTimeout(timer);
    timer = 0;
  };

  const arm = (ms, run) => {
    clear();
    timer = timers.setTimeout(() => {
      timer = 0;
      run();
    }, ms);
    timer?.unref?.();
  };

  /** The layer started (or is starting): its own reads own the list now. */
  const layerStarted = () =>
    !!state._viewer || !!state._initInFlight || state._enabled === true;

  const hidden = () => doc?.visibilityState === 'hidden';

  /** Gives up an ask in flight; the layer's first read then asks itself. */
  const dropFlight = () => {
    if (!flight) return;
    flight.dropped = true;
    flight.abort.abort();
    if (state._prefetchInFlight === flight.entry)
      state._prefetchInFlight = null;
    flight = null;
  };

  const removeListener = () => {
    doc?.removeEventListener?.('visibilitychange', onVisibility);
  };

  /** Ends the warm ask for good. An ask in flight is kept for the layer. */
  const finish = () => {
    clear();
    phase = 'done';
    removeListener();
  };

  /** Whether an ask may be made now; finishes or pauses when not. */
  const mayAsk = () => {
    if (phase === 'done') return false;
    if (layerStarted()) {
      finish();
      return false;
    }
    if (state._liveOnly !== true || hidden()) {
      clear();
      phase = 'paused';
      return false;
    }
    return true;
  };

  async function ask() {
    if (!mayAsk()) return;
    phase = 'asking';
    const abort = new AbortController();
    const promise = Promise.resolve().then(() =>
      source.getCatalog({ signal: abort.signal, liveOnly: true }),
    );
    // A rejection is handled below and by any read that waits for it.
    promise.catch(() => {});
    const entry = { liveOnly: true, at: now(), promise };
    const mine = { abort, entry, dropped: false };
    flight = mine;
    state._prefetchInFlight = entry;
    asks += 1;
    let data = null;
    try {
      data = await promise;
    } catch {
      data = null;
    }
    if (state._prefetchInFlight === entry) state._prefetchInFlight = null;
    if (flight === mine) flight = null;
    if (mine.dropped || phase === 'done') return;
    // The layer started meanwhile: its first read took this answer.
    if (layerStarted()) {
      finish();
      return;
    }
    const answered = Array.isArray(data?.sources);
    if (answered)
      state._prefetchedCatalog = { liveOnly: true, data, at: entry.at };
    const ready = answered && liveSummaryFrom(data?.live)?.ready !== false;
    if (ready) {
      finish();
      return;
    }
    next();
  }

  /** The next ask of the series, or the end when it is spent. */
  function next() {
    const wait = liveRecheckStep(count);
    if (wait === null) {
      finish();
      return;
    }
    count += 1;
    phase = 'waiting';
    arm(wait, ask);
  }

  /** Waits for the app to be shown, then for WARM_LIST_AFTER_SHOWN_MS. */
  function look() {
    if (phase === 'done') return;
    if (layerStarted()) {
      finish();
      return;
    }
    if (!shown && !warmAppShown(doc)) {
      phase = 'looking';
      arm(WARM_LIST_SHOWN_LOOK_MS, look);
      return;
    }
    shown = true;
    phase = 'waiting';
    arm(WARM_LIST_AFTER_SHOWN_MS, ask);
  }

  /** A paused series goes on after WARM_LIST_AFTER_SHOWN_MS. */
  function resume() {
    if (phase !== 'paused' || !shown) return;
    if (layerStarted()) {
      finish();
      return;
    }
    if (state._liveOnly !== true || hidden()) return;
    phase = 'waiting';
    arm(WARM_LIST_AFTER_SHOWN_MS, ask);
  }

  function onVisibility() {
    if (phase === 'done') return;
    if (layerStarted()) {
      finish();
      return;
    }
    if (hidden()) {
      if (phase === 'asking' || phase === 'waiting') {
        dropFlight();
        clear();
        phase = 'paused';
      }
      return;
    }
    resume();
  }

  return {
    /**
     * Starts the warm ask (once). Pages only: without a document nothing.
     * @param {{document?: Document, timers?: object, now?: () => number}} [options]
     */
    start(options = {}) {
      if (phase !== 'idle') return false;
      doc =
        options.document ?? (typeof document !== 'undefined' ? document : null);
      if (!doc || typeof doc.getElementById !== 'function') return false;
      if (options.timers) timers = options.timers;
      if (options.now) now = options.now;
      doc.addEventListener?.('visibilitychange', onVisibility);
      look();
      return true;
    },
    /** A LIVE ONLY change (lifecycle.setLiveOnly) before the layer started. */
    liveOnlyChanged(liveOnly) {
      if (phase === 'idle' || phase === 'done') return;
      if (layerStarted()) {
        finish();
        return;
      }
      if (liveOnly === false) {
        if (phase === 'asking' || phase === 'waiting') {
          dropFlight();
          clear();
          phase = 'paused';
        }
        return;
      }
      // On again: a fresh series.
      count = 0;
      resume();
    },
    /** Ends it all: timers, the listener, an ask in flight. */
    dispose() {
      dropFlight();
      finish();
    },
    /** For tests and probes. */
    stats: () => ({ phase, asks, count, shown }),
  };
}
