import { EXCLUSIVE_SURFACE_CLASSES } from '../exclusiveSurfaces.js';

/** The LIVE wall's kill switch: false leaves the pill and the wall unwired. */
export const CAMERA_WALL_ENABLED = true;

// The flight from orbit to a picked camera, in seconds.
const PICK_FLIGHT_SECONDS = 3.5;
/**
 * A live wall opened while the list loads waits for it this long at most
 * (the live list itself waits up to 45 s for the on-air census).
 */
export const LIVE_LIST_WAIT_MS = 90_000;
/** How often the waiting wall looks at the list besides the layer's own news. */
export const LIVE_LIST_LOOK_MS = 1000;
// Stories owns the keyboard and the screen as well, without being one of
// the exclusive surfaces.
const SCREEN_OWNERS = Object.freeze([
  ...EXCLUSIVE_SURFACE_CLASSES,
  'stories-mode',
]);

/** A pick as its tile shows it before the session's first change. */
function waitingTile(pick, slot) {
  return {
    slot,
    id: String(pick?.id ?? ''),
    name: String(pick?.name ?? ''),
    city: String(pick?.city ?? ''),
    operator: String(pick?.operator ?? ''),
    daylight: Boolean(pick?.daylight),
    state: 'loading',
    frame: null,
    stamp: 0,
    frameAt: null,
  };
}

/** A live pick as its tile shows it before the live session's first change. */
function connectingTile(pick, slot) {
  return {
    slot,
    id: String(pick?.id ?? ''),
    name: String(pick?.name ?? ''),
    city: String(pick?.city ?? ''),
    operator: String(pick?.operator ?? ''),
    feedType: pick?.feedType === 'mjpeg' ? 'mjpeg' : 'hls',
    daylight: Boolean(pick?.daylight),
    sunUp: Boolean(pick?.sunUp),
    state: 'connecting',
    element: null,
    behindMs: null,
  };
}

/**
 * The LIVE camera wall's owner: one click from the globe to a dozen live
 * pictures of a dozen operators, and one more to dive to one of them. It
 * switches Cameras on when they are off (and then clears the provisional
 * opening camera, so nothing nobody chose is polled behind the sheet), asks
 * the layer for its world sample, runs one wall session and publishes it to
 * the camera wall store. It keeps no timer of its own: the session paces
 * every picture. The wall refuses to open, and closes, while another surface
 * owns the screen (`EXCLUSIVE_SURFACE_CLASSES` or Stories).
 */
export class CameraWallControls {
  /**
   * @param {object} options
   * @param {object} options.store The camera wall store (`connect`, `publish`).
   * @param {?object} options.layer The CCTV layer: `worldSample`,
   *   `openWallSession`, `deactivateActiveCamera`, `selectCamera`,
   *   `focusCamera`, `getStats`.
   * @param {?Document} options.documentRef Whose body classes say who owns the screen.
   * @param {object} options.actions
   * @param {() => boolean} options.actions.isLayerEnabled Whether Cameras are on.
   * @param {() => Promise<boolean>} options.actions.enableLayer Switches Cameras
   *   on as the person would; resolves once the camera list is loaded.
   * @param {(activate: Function, focus: Function) => *} options.actions.runExplicitFocus
   *   The shell's explicit camera navigation (releases tracking; refuses in Cockpit).
   */
  constructor({ store, layer, documentRef, actions, runtime = {} }) {
    this._store = store;
    this._now = runtime.now ?? (() => Date.now());
    this._setInterval =
      runtime.setInterval ??
      ((fn, ms) => {
        const timer = setInterval(fn, ms);
        timer?.unref?.();
        return timer;
      });
    this._clearInterval =
      runtime.clearInterval ?? ((timer) => clearInterval(timer));
    // Ends a wait for the live list (close, destroy).
    this._stopWaiting = null;
    this._layer = layer || null;
    this._document = documentRef || null;
    this._actions = actions || {};
    // Every open and close takes a new generation, so a late answer from an
    // earlier one changes nothing.
    this._generation = 0;
    this._shown = false;
    this._opening = null;
    this._session = null;
    this._count = null;
    this._mode = 'world';
    this._columns = null;
    this._rows = null;
    this._observer = null;
    this.destroyed = false;
    store.publish(null);
    if (this._layer)
      store.connect({
        open: () => this.open(),
        close: () => this.close(),
        pick: (cameraId) => this.pick(cameraId),
      });
  }

  /**
   * Opens the wall: LOADING at once, then a dozen tiles.
   * @returns {Promise<boolean>} True once a wall session runs; false when the
   *   wall was refused, closed meanwhile or could not start.
   */
  async open() {
    if (this.destroyed || !this._layer) return false;
    if (this._shown) return this._opening ?? Boolean(this._session);
    if (this._screenIsOwned()) return false;
    this._shown = true;
    const opening = this._start(++this._generation);
    this._opening = opening;
    try {
      return await opening;
    } finally {
      if (this._opening === opening) this._opening = null;
    }
  }

  async _start(generation) {
    const current = () => !this.destroyed && generation === this._generation;
    this._watchScreen();
    // LIVE ONLY (SPEC 22.4, lane P's option): a wall of playing video; any
    // other value is the still wall of 2026-11-29.
    let live = false;
    try {
      live = this._layer.getParams?.()?.liveOnly === true;
    } catch {
      live = false;
    }
    this._mode = live ? 'live' : 'world';
    this._columns = null;
    this._publish('loading', []);
    if (!this._actions.isLayerEnabled?.()) {
      let on = false;
      try {
        on =
          (await this._actions.enableLayer?.()) !== false &&
          Boolean(this._actions.isLayerEnabled?.());
      } catch {
        on = false;
      }
      // Switching Cameras on made the opening camera active; the wall did
      // that, not the person, so it is cleared in place (no flight), also
      // when the wall was closed meanwhile (not after a destroy).
      if (on && !this.destroyed) this._layer.deactivateActiveCamera?.();
      if (!current()) return false;
      if (!on) return this._unavailable();
    }
    if (live) this._mode = 'live';
    let tiles = [];
    let bench = [];
    try {
      let sample = live ? this._liveSample() : this._layer.worldSample();
      if (live && this._listPending(sample)) {
        // SPEC 22.8: the list is still loading (the census can hold it up to
        // 2 s, SPEC 22.12): LOADING and CHECKING WHICH CAMERAS ARE ON AIR until it is
        // there, never NO LIVE CAMERA ON AIR meanwhile.
        this._publish('loading', []);
        sample = await this._waitForList(current);
        if (!current()) return false;
        if (!sample) return this._unavailable();
      }
      tiles = Array.isArray(sample?.tiles) ? sample.tiles : [];
      bench = Array.isArray(sample?.bench) ? sample.bench : [];
      if (live && Number.isFinite(sample?.columns)) {
        this._columns = sample.columns;
        this._rows = Math.max(1, Math.ceil(tiles.length / sample.columns));
      }
    } catch {
      tiles = [];
    }
    if (!tiles.length) return live ? this._empty() : this._unavailable();
    const count = Number(this._layer.getStats?.()?.count);
    this._count = Number.isFinite(count) && count > 0 ? count : null;
    this._publish('ready', tiles.map(live ? connectingTile : waitingTile));
    let session = null;
    try {
      const openSession = live
        ? this._layer.openLiveWallSession
        : this._layer.openWallSession;
      const options = {
        tiles,
        bench,
        onChange: (change) => this._onChange(generation, change),
      };
      // SPEC 22.8: the live wall suspends the layer's active camera, so it
      // gets both relay sessions of every operator; close without a pick
      // selects a camera the person chose again.
      if (live) options.suspendActive = true;
      session = openSession.call(this._layer, options);
    } catch {
      session = null;
      if (current()) return this._unavailable();
    }
    if (!current()) {
      // Closed while it was being opened (the session said so, or the
      // person did): that session must not outlive the wall.
      this._closeSession(session, { resume: false });
      return false;
    }
    if (!session) return this._unavailable();
    this._session = session;
    return true;
  }

  _liveSample() {
    return this._layer.liveSample?.();
  }

  /** Whether the live list is still loading (the sample says so, or the layer). */
  _listPending(sample) {
    if (sample?.pending === true) return true;
    try {
      return this._layer.getUIState?.()?.catalogLoading === true;
    } catch {
      return false;
    }
  }

  /**
   * Waits for the live list: looks again at every change the layer reports
   * (its `subscribe`, as the panel listens) and once a second besides.
   * @returns {Promise<?object>} The sample, or null when the wall closed,
   *   Cameras went off or the list did not come within LIVE_LIST_WAIT_MS.
   */
  _waitForList(current) {
    return new Promise((resolve) => {
      const started = this._now();
      let done = false;
      let unsubscribe = null;
      let timer = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (timer !== null) this._clearInterval(timer);
        timer = null;
        if (this._stopWaiting === stop) this._stopWaiting = null;
        try {
          unsubscribe?.();
        } catch {
          // A listener that fails to leave hears nothing it acts on.
        }
        unsubscribe = null;
        resolve(value);
      };
      const stop = () => finish(null);
      const look = () => {
        if (done) return;
        if (!current() || !this._actions.isLayerEnabled?.())
          return finish(null);
        let sample = null;
        try {
          sample = this._liveSample();
        } catch {
          return finish(null);
        }
        if (!this._listPending(sample)) return finish(sample);
        if (this._now() - started >= LIVE_LIST_WAIT_MS) finish(null);
      };
      this._stopWaiting = stop;
      timer = this._setInterval(look, LIVE_LIST_LOOK_MS);
      try {
        const off = this._layer.subscribe?.(() => look());
        if (typeof off === 'function') {
          if (done) off();
          else unsubscribe = off;
        }
      } catch {
        // No news from the layer: the once-a-second look still runs.
      }
      look();
    });
  }

  _onChange(generation, change) {
    if (this.destroyed || generation !== this._generation) return;
    if (change?.closed) {
      // The session closed itself (Cameras switched off): it needs no close.
      this._session = null;
      this.close();
      return;
    }
    if (Number.isFinite(change?.columns)) this._columns = change.columns;
    if (Number.isFinite(change?.rows)) this._rows = change.rows;
    this._publish('ready', Array.isArray(change?.tiles) ? change.tiles : []);
  }

  /** The open live wall with no camera: NO LIVE CAMERA ON AIR. */
  _empty() {
    this._count = null;
    this._publish('empty', []);
    return false;
  }

  /** The open wall with no session: CAMERA LIST UNAVAILABLE. */
  _unavailable() {
    this._count = null;
    this._publish('unavailable', []);
    return false;
  }

  _publish(phase, tiles) {
    const view = {
      open: true,
      phase,
      count: phase === 'ready' ? this._count : null,
      tiles,
    };
    if (this._mode === 'live') {
      view.mode = 'live';
      view.columns = this._columns;
      view.rows = this._rows;
      // A live wall loads while the server checks which cameras are on air.
      view.checking = phase === 'loading';
    } else {
      // The still wall's view stays the object it was on 2026-11-29 (its
      // tests compare it whole); its mode is there for the sheet to read.
      Object.defineProperty(view, 'mode', {
        value: 'world',
        enumerable: false,
      });
    }
    this._store.publish(view);
  }

  /**
   * Closes the wall and its session. Cameras stay as they are; a camera the
   * person had chosen before a live wall opened is selected again (no
   * flight), unless `resume` is false (a pick).
   */
  close({ resume = true } = {}) {
    this._generation += 1;
    this._shown = false;
    this._count = null;
    this._unwatchScreen();
    this._stopWaiting?.();
    const session = this._session;
    this._session = null;
    this._closeSession(session, { resume });
    this._store.publish(null);
  }

  _closeSession(session, { resume = true } = {}) {
    try {
      session?.close?.({ resume });
    } catch {
      // A session that fails to close has nothing left to show.
    }
  }

  /**
   * Closes the wall, then selects the camera and dives to it.
   * @param {string} cameraId A tile's camera.
   * @returns {*} The explicit focus's result; false when nothing was asked.
   */
  pick(cameraId) {
    const id = String(cameraId ?? '');
    if (this.destroyed || !this._layer || !id) return false;
    this.close({ resume: false });
    const layer = this._layer;
    return (
      this._actions.runExplicitFocus?.(
        () => (layer.selectCamera(id) ? id : null),
        (selected) => layer.focusCamera(selected, PICK_FLIGHT_SECONDS),
      ) ?? false
    );
  }

  _screenIsOwned() {
    const classes = this._document?.body?.classList;
    return SCREEN_OWNERS.some((name) => classes?.contains?.(name));
  }

  /** While the wall is shown, another surface taking the screen closes it. */
  _watchScreen() {
    this._unwatchScreen();
    const body = this._document?.body;
    const Observer =
      this._document?.defaultView?.MutationObserver ??
      globalThis.MutationObserver;
    if (!body || typeof Observer !== 'function') return;
    this._observer = new Observer(() => {
      if (this._shown && this._screenIsOwned()) this.close();
    });
    this._observer.observe(body, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  _unwatchScreen() {
    this._observer?.disconnect();
    this._observer = null;
  }

  /** Closes the wall and disconnects the store. */
  destroy() {
    if (this.destroyed) return;
    this.close({ resume: false });
    this.destroyed = true;
    this._store.connect(null);
    this._store.publish(null);
  }
}
