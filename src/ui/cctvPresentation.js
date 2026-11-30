import {
  formatNumber,
  getLocale,
  keepCodesWithValues,
  msg,
  t,
  tn,
} from '../i18n/index.js';
import {
  CCTV_FEED_WORDS,
  cctvSourceLabelText,
  cctvSourceMessageText,
} from './cctvFrames.js';

import { createCctvVideoSurface } from './cctvVideo.js';
import { THEATER_VIDEO_FPS, cctvVideoDrawWidth } from './cctvTheater.js';
import { presentCctvCalibration } from './cctvCalibration.js';
import { roundHeadingDegrees } from '../data/headingDegrees.js';
export function _calBadgeLabel(badge) {
  switch (badge) {
    case 'calibrated':
      return t('CALIBRATED');
    case 'curated':
      return t('CURATED');
    case 'raw-prior':
      return t('RAW PRIOR');
    default:
      return '--';
  }
}

/**
 * From this many KEY NOT SET notes on, the panel folds them into one summary
 * row (with a CAMERA SOURCES shortcut); fewer show as they always did.
 */
export const CCTV_NOTES_FOLD_MIN = 2;

/** A picker option for a camera. */
function pickerOption(camera, id = camera.id) {
  return { value: id, label: `${camera.city} · ${camera.name}` };
}

/** The picker's closing line for the cameras the view leaves out. */
function outsideNoteText(count) {
  return tn(
    count,
    '{count} more camera outside this view · pan or zoom out',
    '{count} more cameras outside this view · pan or zoom out',
    { count: formatNumber(count) },
  );
}

/**
 * The camera panel's notes: a pack whose key is not set or was refused (from
 * the layer's `packNotes`), and a camera list that could not be read. Each
 * names the variable to fix; a pack's title is data and is not translated.
 * @param {unknown} notes
 * @returns {{pack: string, kind: string, title: string, text: string,
 *   hint: string}[]}
 */
export function presentCctvPackNotes(notes) {
  if (!Array.isArray(notes)) return [];
  const presented = [];
  for (const note of notes) {
    const pack = note?.pack;
    const kind = note?.kind;
    if (kind === 'key-missing') {
      presented.push({
        pack,
        kind,
        title: note.title,
        text: t(CCTV_FEED_WORDS.keyNotSet),
        hint: t(CCTV_FEED_WORDS.keyAdd, { envVar: note.keyEnv }),
      });
    } else if (kind === 'key-rejected') {
      presented.push({
        pack,
        kind,
        title: note.title,
        text: t('KEY REJECTED'),
        hint: t(CCTV_FEED_WORDS.keyCheck, { envVar: note.keyEnv }),
      });
    } else if (kind === 'list-unavailable') {
      // LIVE ONLY shows no sample camera, so it does not say it does.
      presented.push({
        pack,
        kind,
        title: t(CCTV_FEED_WORDS.listUnavailable),
        text: note.live === true ? '' : t(CCTV_FEED_WORDS.samplesShown),
        hint: '',
      });
    } else if (kind === 'no-live') {
      presented.push({
        pack,
        kind,
        title: t('NO LIVE CAMERA ON AIR'),
        text: t(
          'No camera is sending live video right now. Switch LIVE ONLY off to see snapshot cameras.',
        ),
        hint: '',
      });
    }
  }
  return presented;
}

/**
 * The panel's buttons, CAL chip, meta line and pack notes (`notes`, from
 * `presentCctvPackNotes`) for a camera state, as the CCTV panel view renders
 * them. Pure: the picker, frame, source badge, calibration readout and summary
 * stay with the controls.
 * @param {object|null} state Camera layer UI state.
 * @param {boolean} enabled Whether the layer is on.
 */
export function presentCctvPanel(state, enabled) {
  const cameras = state?.cameraIndex || state?.cameras || [];
  const catalogCount = Number.isFinite(state?.count)
    ? state.count
    : cameras.length;
  const activeId = state?.activeCameraId || '';
  const activeCamera = state?.activeCamera || null;
  // Tri-state (viewshed design §3b): off → on (wireframes) → viewshed
  // (color-coded volumes). The click handler cycles; this renders.
  const coverage = state?.coverageMode || (state?.showCoverage ? 'on' : 'off');
  const autoHop = !!state?.autoHop;
  // SPEC 22.4: on unless the layer says otherwise.
  const liveOnly = state?.liveOnly !== false;
  const showProjection = state?.showProjection !== false;
  // CAL badge (cctv-v2 design §3b, amended by LOCKED §9.2 — panel-only, no
  // in-world tint): three states from cctv.js's deriveCalBadge. Unsaved live
  // edits show EDITED over the persisted state (viewshed design §3e): SAVE
  // CAL promotes to CALIBRATED, RESET CAL clears.
  const badge = activeCamera?.calBadge || null;
  const dirty = !!activeCamera?.calDirty;
  return {
    enabled,
    navDisabled: !enabled || catalogCount === 0,
    focusDisabled: !enabled || catalogCount === 0 || !activeId,
    toggleDisabled: !enabled,
    coverage: {
      active: coverage !== 'off',
      text:
        coverage === 'viewshed'
          ? t('VIEWSHED ON')
          : coverage === 'on'
            ? t('COVERAGE ON')
            : t('COVERAGE OFF'),
    },
    autoHop: {
      active: autoHop,
      text: autoHop ? t('AUTO HOP ON') : t('AUTO HOP OFF'),
    },
    projection: {
      active: showProjection,
      text: showProjection ? t('PROJECTION ON') : t('PROJECTION OFF'),
    },
    liveOnly: {
      active: liveOnly,
      text: liveOnly ? t('LIVE ONLY ON') : t('LIVE ONLY OFF'),
      title: t('Show only cameras whose live video is on air now'),
    },
    quality: {
      label: dirty
        ? t('CAL · EDITED (UNSAVED)')
        : t('CAL · {badge}', { badge: _calBadgeLabel(badge) }),
      calBadge: dirty ? 'edited' : badge || '',
    },
    meta: metaText(state, enabled, activeCamera, catalogCount),
    camera: presentCctvCamera(activeCamera, enabled),
    calibration: presentCctvCalibration(state, enabled),
    notes: presentCctvPackNotes(state?.packNotes),
    notesFold: presentCctvNotesFold(state?.packNotes),
  };
}

/**
 * Whether the panel folds its KEY NOT SET notes into one summary row: `count`
 * of them, folded from CCTV_NOTES_FOLD_MIN on. A refused key and an unreadable
 * camera list are never counted (and never folded).
 * @param {unknown} notes The layer's `packNotes`.
 * @returns {{count: number, on: boolean}}
 */
function presentCctvNotesFold(notes) {
  const count = Array.isArray(notes)
    ? notes.filter((note) => note?.kind === 'key-missing').length
    : 0;
  return { count, on: count >= CCTV_NOTES_FOLD_MIN };
}

/**
 * The shown camera as the camera theater's head names it (SPEC 25.2): its
 * id, name, city, operator (the meta line's provider) and feed type; null
 * while the layer is off or no camera is active. Names are data.
 */
function presentCctvCamera(activeCamera, enabled) {
  if (!enabled || !activeCamera) return null;
  return {
    id: String(activeCamera.id ?? ''),
    name: String(activeCamera.name ?? ''),
    city: String(activeCamera.city ?? ''),
    operator: cctvSourceLabelText(
      activeCamera.sourceLabel || activeCamera.provider || '',
    ),
    feedType: String(activeCamera.feedType || ''),
  };
}

function metaText(state, enabled, activeCamera, catalogCount) {
  // The layer keeps its active camera while off: a disabled panel must not
  // describe a feed it no longer shows.
  if (enabled && activeCamera) {
    const provider = cctvSourceLabelText(
      activeCamera.sourceLabel || activeCamera.provider || 'Configured Source',
    );
    const statusMsg = activeCamera.sourceMessage
      ? ` · ${cctvSourceMessageText(activeCamera.sourceMessage)}`
      : '';
    // A partner-supplied feed inside a pack names its owner here.
    const credit = activeCamera.credit ? ` · ${activeCamera.credit}` : '';
    const calBadge = activeCamera.calBadge
      ? _calBadgeLabel(activeCamera.calBadge)
      : '';
    const projLabel = state?.showProjection !== false ? t('MONITOR') : t('OFF');
    return keepCodesWithValues(
      t(
        '{city} · HDG {heading} · FOV {fov} · RANGE {range}m · {projection}{calBadge} · {provider}{status}',
        {
          city: activeCamera.city,
          heading: `${roundHeadingDegrees(Number(activeCamera.headingDeg)) ?? 0}°`,
          fov: `${Math.round(activeCamera.fovDeg)}°`,
          range: Math.round(activeCamera.rangeM),
          projection: projLabel,
          calBadge: calBadge ? ` · ${calBadge}` : '',
          provider,
          status: `${credit}${statusMsg}`,
        },
      ),
    );
  }
  // A live list being read, or read empty before the server finished
  // checking (live.ready false, SPEC 22.14): the server is checking which
  // cameras are on air. A list that could not be read has no live summary.
  if (
    state?.liveOnly !== false &&
    (state?.catalogLoading ||
      (enabled && catalogCount === 0 && state?.live?.ready === false))
  )
    return t('CHECKING WHICH CAMERAS ARE ON AIR');
  // An empty live list: the same words as its panel note.
  if (
    enabled &&
    catalogCount === 0 &&
    Array.isArray(state?.packNotes) &&
    state.packNotes.some((note) => note?.kind === 'no-live')
  )
    return t('NO LIVE CAMERA ON AIR');
  if (catalogCount > 0)
    return enabled
      ? tn(
          catalogCount,
          '{count} camera loaded · click a camera to activate',
          '{count} cameras loaded · click a camera to activate',
          { count: formatNumber(catalogCount) },
        )
      : tn(
          catalogCount,
          '{count} camera loaded · enable CCTV to activate',
          '{count} cameras loaded · enable CCTV to activate',
          { count: formatNumber(catalogCount) },
        );
  return t('Enable CCTV to load camera intersections');
}

/** How often the panel looks again while the manager settles a switch-on. */
export const CCTV_ENABLE_CATCH_UP_MS = 100;
/** At most this many looks in a row (30 s), then the next notification. */
export const CCTV_ENABLE_CATCH_UP_MAX = 300;

/**
 * One timer while the layer reads on and the manager not yet: it renders the
 * last state again. Cleared as soon as both agree (or the layer reads off).
 * @param {boolean} waiting
 */
function _cctvEnableCatchUp(waiting) {
  if (!waiting) {
    clearTimeout(this._cctvEnableCatchUpTimer);
    this._cctvEnableCatchUpTimer = null;
    this._cctvEnableCatchUpTries = 0;
    return;
  }
  if (this._cctvEnableCatchUpTimer) return;
  if ((this._cctvEnableCatchUpTries || 0) >= CCTV_ENABLE_CATCH_UP_MAX) return;
  this._cctvEnableCatchUpTries = (this._cctvEnableCatchUpTries || 0) + 1;
  this._cctvEnableCatchUpTimer = setTimeout(() => {
    this._cctvEnableCatchUpTimer = null;
    _renderCctvState.call(this, this._cctvState);
  }, CCTV_ENABLE_CATCH_UP_MS);
  this._cctvEnableCatchUpTimer?.unref?.();
}

export function _renderCctvState(state) {
  if (this.destroyed) return;
  if (
    !state?.enabled ||
    !this.actions.isEnabled() ||
    state?.activeCameraId !== this._cctvState?.activeCameraId
  ) {
    this._calibrationEdit?.(false);
  }
  this._cctvState = state || null;
  // The light index, not `state.cameras`: reading that builds every camera's
  // full state, which a large catalog cannot afford on each notification.
  const cameras = state?.cameraIndex || state?.cameras || [];
  // The picker lists what is in view; the catalog is every camera.
  const catalogCount = Number.isFinite(state?.count)
    ? state.count
    : cameras.length;
  const enabled = !!state?.enabled && !!this.actions.isEnabled();
  // The layer says on before the manager marks it on (after its enable and
  // first update): this render shows the panel off, its buttons disabled. An
  // empty list sends no later notification, so look again until it agrees.
  _cctvEnableCatchUp.call(this, !!state?.enabled && !enabled);
  const activeId = state?.activeCameraId || '';
  const activeCamera = state?.activeCamera || null;
  const selectionRevision = Number(state?.activeCameraReselection);
  const reselected =
    this._lastQuebecSelectionRevision !== null &&
    Number.isFinite(selectionRevision) &&
    selectionRevision !== this._lastQuebecSelectionRevision;
  this._lastQuebecSelectionRevision = Number.isFinite(selectionRevision)
    ? selectionRevision
    : null;
  const isQuebecCamera =
    enabled && activeCamera?.sourceKind?.startsWith('quebec-');
  this._quebecCctvOverlay?.setCamera(isQuebecCamera ? activeCamera : null, {
    reselected,
  });
  if (this._cctvFrameWrap) this._cctvFrameWrap.hidden = Boolean(isQuebecCamera);

  // Auto-expand the panel when the active camera CHANGES to a new non-null
  // id while the layer is enabled. Covers click-on-globe, panel controls,
  // and voice (selectCamera/cycleCamera/focusNearest all notify through
  // this subscription). The last-seen guard keeps routine notifications
  // from re-expanding a panel the user deliberately collapsed, and timed
  // auto-hop transitions only expand on the first activation so the panel
  // does not pop open on every hop.
  const effectiveActiveId = enabled ? activeId || null : null;
  const isFirstActivation = this._lastSeenCctvActiveId === null;
  if (
    effectiveActiveId &&
    effectiveActiveId !== this._lastSeenCctvActiveId &&
    (!state?.autoHop || isFirstActivation)
  ) {
    this.actions.setPanelCollapsed('cctv-panel', false, {
      explicit: Boolean(state?.explicitSelection),
    });
  }
  this._lastSeenCctvActiveId = effectiveActiveId;
  // Switching the layer off closes the panel it opened: nothing is left to
  // show. Only the on → off change collapses, so a panel the user opens
  // while the layer is off stays open. Clear selected data layers and
  // Context isolation keep the panel: the layer comes back with it. The
  // panel chrome decides whether anything changes: a panel the desktop
  // accordion only folded still has an open saved state to close.
  if (
    this._wasCctvEnabled &&
    !enabled &&
    !this.actions.preservePanelState?.()
  ) {
    this.actions.setPanelCollapsed('cctv-panel', true);
  }
  this._wasCctvEnabled = enabled;

  this._updateCctvSyncChip(state?.loading, enabled);

  if (this._cctvSelect) {
    // A focused picker keeps the options it shows; blur re-renders it. One
    // about to be disabled cannot hold focus, so it does not count.
    const disabled = !enabled || cameras.length === 0;
    const picking = document.activeElement === this._cctvSelect && !disabled;
    // Cameras the view leaves out get one closing line, so a short list
    // does not read as the whole catalog. A disabled layer has no view.
    const outside = enabled ? Math.max(0, catalogCount - cameras.length) : 0;
    let picker = this._picker;
    // The index keeps its identity until the view or the active camera
    // changes, so an unchanged list keeps its options; a new locale words
    // the closing line again.
    if (
      !picking &&
      (picker?.source !== cameras ||
        picker.outside !== outside ||
        picker.locale !== getLocale())
    )
      picker = {
        source: cameras,
        outside,
        locale: getLocale(),
        options: cameras.map((camera) => pickerOption(camera)),
        note: outside ? outsideNoteText(outside) : '',
      };
    else if (
      picking &&
      activeId &&
      activeCamera &&
      !picker?.options.some((option) => option.value === activeId)
    ) {
      // A deferred rebuild can miss a camera activated meanwhile (auto-hop,
      // voice); add it so the picker does not go blank. It is one fewer
      // outside the view.
      const options = [
        pickerOption(activeCamera, activeId),
        ...(picker?.options || []),
      ];
      const left = Math.max(0, catalogCount - options.length);
      picker = {
        ...picker,
        options,
        note: picker?.note && left ? outsideNoteText(left) : '',
      };
    }
    this._picker = picker;
    this.store.setPicker({
      options: picker?.options || [],
      note: picker?.note || '',
      disabled,
      // The active camera is always one of the listed records. With nothing
      // active the closed picker shows the note when nothing is in view; a
      // focused picker keeps its old options, so it only clears.
      selection:
        activeId && activeCamera
          ? { value: activeId }
          : !activeId
            ? { index: !picking && cameras.length === 0 && outside ? 0 : -1 }
            : null,
    });
  }

  this.store.publish(presentCctvPanel(state, enabled));

  const liveIntent =
    enabled && !!activeCamera?.isVideo && !activeCamera?.browserMediaUrl;
  this.store.setLive(liveIntent);
  if (this._cctvVideo) {
    // The camera theater shows this very canvas large (SPEC 25.2): while it is
    // open (the panel's data-cctv-theater) the canvas paints even when the
    // panel is folded, at the width it is shown at and up to 30 fps.
    const inTheater = () =>
      this._cctvPanel?.hasAttribute?.('data-cctv-theater') === true;
    const visible =
      liveIntent &&
      !document.hidden &&
      (inTheater() || !this._cctvPanel?.classList.contains('collapsed'));
    if (!visible || this._cctvVideoCameraId !== activeId) {
      this._cctvVideoSurface?.stop();
      this._cctvVideoSurface = null;
    }
    this._cctvVideoCameraId = activeId;
    if (visible && !this._cctvVideoSurface) {
      const canvas = this._cctvVideo;
      this._cctvVideoSurface = createCctvVideoSurface(
        canvas,
        () => this.cctv.getActiveVideoElement?.(),
        {
          drawWidth: (video) =>
            cctvVideoDrawWidth({
              videoWidth: video.videoWidth,
              videoHeight: video.videoHeight,
              shown: canvas.getBoundingClientRect?.(),
              dpr: globalThis.devicePixelRatio,
            }),
          frameRate: () => (inTheater() ? THEATER_VIDEO_FPS : 15),
        },
      );
    }
  }

  if (this._cctvFrame && !liveIntent) {
    const nextSrc = enabled && !isQuebecCamera ? activeCamera?.frameUrl : null;
    const nextCameraId =
      enabled && !isQuebecCamera ? activeCamera?.id || '' : '';
    const cameraChanged = this._frame.cameraId !== nextCameraId;
    const frameLoading = this._frame.loading;
    // A same-camera refresh waits for the current image to settle. Replacing
    // src every 10 seconds can cancel a slow but healthy decode forever and
    // leave SNAPSHOT · OK beside a blank/loading preview. Camera changes are
    // immediate so navigation never waits on the prior camera's request.
    if (
      nextSrc &&
      (cameraChanged || (!frameLoading && this._frame.currentSrc !== nextSrc))
    ) {
      this._queueCctvFrame(nextSrc, nextCameraId, cameraChanged);
    }
    if (!nextSrc) {
      this._clearCctvFrame();
    }
  } else if (liveIntent) {
    this._clearCctvFrame();
  }

  this._syncCctvSourceBadge(activeCamera, enabled);
  this._typeCctvSummary(
    state?.summary ||
      t('Enable CCTV to start camera-linked intelligence summaries.'),
  );
  this._syncCctvFeedTicker(enabled && !!activeCamera);
}

/**
 * Keep the 1 Hz feed ticker while a camera is shown (D1): each tick asks the
 * layer for the active camera's feed fields and re-words the badge and note,
 * so ages move and a state shows about a second after the picture. A tick
 * does nothing while the page is hidden, or when the layer reports no feed
 * for the very camera the panel shows (a harness that sets the badge by hand
 * renders a fixture camera with the layer off).
 * @param {boolean} wanted
 */
export function _syncCctvFeedTicker(wanted) {
  if (wanted && !this.destroyed) {
    if (this._cctvFeedTicker) return;
    this._cctvFeedTicker = setInterval(() => {
      if (this.destroyed) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const shown = this._cctvState?.activeCamera;
      const live = this.cctv?.getActiveFeed?.();
      if (!shown || !live || live.id !== shown.id) return;
      this._syncCctvSourceBadge(
        shown,
        !!this._cctvState?.enabled && !!this.actions.isEnabled(),
      );
    }, 1000);
    this._cctvFeedTicker?.unref?.();
    return;
  }
  clearInterval(this._cctvFeedTicker);
  this._cctvFeedTicker = null;
}

export function _typeCctvSummary(text) {
  if (this.destroyed || !this._cctvSummary) return;
  const nextText = String(text || '').trim() || t('No summary available.');
  if (nextText === this._lastCctvSummaryText) return;
  this._lastCctvSummaryText = nextText;

  clearInterval(this._cctvSummaryTypingTimer);
  this.store.setSummary('');
  let idx = 0;
  this._cctvSummaryTypingTimer = setInterval(() => {
    if (this.destroyed) return;
    idx += 3;
    if (idx >= nextText.length) {
      this.store.setSummary(nextText);
      clearInterval(this._cctvSummaryTypingTimer);
      this._cctvSummaryTypingTimer = null;
      return;
    }
    this.store.setSummary(nextText.slice(0, idx));
  }, 20);
}

/** Publish a change to the camera grid chip; its label stays while hidden. */
export function _publishCctvChip(patch) {
  const current = this._cctvChip ?? {
    visible: false,
    labelKey: msg('loading frames'),
    immediate: false,
    progress: '0/0',
    stopped: false,
  };
  // The chip keeps its English key, so a new locale shows it again; the
  // view gets the label alone.
  const next = { ...current, ...patch };
  next.label = t(next.labelKey);
  if (
    this._cctvChip &&
    Object.keys(next).every((key) => next[key] === current[key])
  )
    return;
  this._cctvChip = next;
  const { labelKey, ...chip } = next;
  this.statusStore.publishCctv(chip);
}

export function _updateCctvSyncChip(loading, enabled) {
  if (this.destroyed) return;
  const total = Number(loading?.total) || 0;
  const loaded = Math.max(0, Math.min(Number(loading?.loaded) || 0, total));
  const busy = !!enabled && !!loading?.active && total > 0;

  if (busy) {
    clearTimeout(this._cctvChipHideTimer);
    this._cctvChipHideTimer = null;
    this._cctvChipWasBusy = true;
    // The counter is left plain on purpose: it ticks every few frames
    // during a grid load, and flapping it would read as a slot machine.
    this._publishCctvChip({
      visible: true,
      labelKey: msg('loading frames'),
      progress: `${loaded}/${total}`,
    });
    return;
  }

  if (this._cctvChipWasBusy && enabled && total > 0) {
    // Load just completed — flash the final count, then auto-hide.
    this._cctvChipWasBusy = false;
    this._publishCctvChip({
      visible: true,
      labelKey: msg('camera grid ready'),
      progress: `${total}/${total}`,
    });
    clearTimeout(this._cctvChipHideTimer);
    this._cctvChipHideTimer = window.setTimeout(() => {
      if (this.destroyed) return;
      this._cctvChipHideTimer = null;
      this._publishCctvChip({ visible: false });
    }, 1500);
    return;
  }

  if (!this._cctvChipHideTimer) {
    this._cctvChipWasBusy = false;
    this._publishCctvChip({ visible: false });
  }
}
