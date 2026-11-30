import { isolate, msg, t } from '../i18n/index.js';

/**
 * Display text for the CCTV source health the server reports
 * (server/providers/cctv.js `setHealth`). The server keeps its English codes
 * and messages; the panel translates them where it renders.
 */

const SOURCE_KIND_LABELS = Object.freeze({
  snapshot: msg('SNAPSHOT'),
  live: msg('LIVE'),
  fallback: msg('FALLBACK'),
  upstream: msg('UPSTREAM'),
  synthetic: msg('SYNTHETIC'),
  configured: msg('CONFIGURED'),
  seed: msg('SEED'),
  image: msg('IMAGE'),
  unknown: msg('UNKNOWN'),
});

const SOURCE_STATUS_LABELS = Object.freeze({
  ok: msg('OK'),
  degraded: msg('DEGRADED'),
  error: msg('ERROR'),
  unknown: msg('UNKNOWN'),
});

const SOURCE_MESSAGES = Object.freeze({
  'Live HLS connected': msg('Live HLS connected'),
  'Live HLS unavailable': msg('Live HLS unavailable'),
  'No stream URL configured': msg('No stream URL configured'),
  'Live stream connected': msg('Live stream connected'),
  'Snapshot feed connected': msg('Snapshot feed connected'),
  'Media fetch failed': msg('Media fetch failed'),
  'Upstream snapshot active': msg('Upstream snapshot active'),
  'Fallback Street View frame': msg('Fallback Street View frame'),
  'Upstream unavailable': msg('Upstream unavailable'),
  'No source configured': msg('No source configured'),
  'Serving last snapshot; refresh failed': msg(
    'Serving last snapshot; refresh failed',
  ),
  'Serving last snapshot; refresh pending': msg(
    'Serving last snapshot; refresh pending',
  ),
  'Cached snapshot active': msg('Cached snapshot active'),
  'Provider camera under adjustment': msg('Provider camera under adjustment'),
});

/** Feed words as catalog keys; t() them where they are shown. */
export const CCTV_FEED_WORDS = Object.freeze({
  slow: msg('SLOW'),
  reconnecting: msg('RECONNECTING'),
  offline: msg('CAMERA · OFFLINE'),
  lastFrame: msg('LAST FRAME · {age}'),
  videoDown: msg('LIVE VIDEO UNAVAILABLE'),
  keyNotSet: msg('KEY NOT SET'),
  keyAdd: msg('Add {envVar} to .env, then restart'),
  keyCheck: msg('Check {envVar} in .env, then restart'),
  listUnavailable: msg('CAMERA LIST UNAVAILABLE'),
  samplesShown: msg('SAMPLE CAMERAS SHOWN'),
  liveVideo: msg('LIVE VIDEO'),
  behind: msg('shown {seconds} s behind'),
  everySeconds: msg('NEW PICTURE EVERY {n} S'),
  everyMinutes: msg('NEW PICTURE EVERY {n} MIN'),
});

const SOURCE_LABELS = Object.freeze({
  'Configured source': msg('Configured source'),
  'Configured Source': msg('Configured Source'),
  'Synthetic fallback': msg('Synthetic fallback'),
});

/** "SNAPSHOT" / "СНИМОК"; unknown codes (HLS, MJPEG…) stay as uppercase codes. */
function cctvSourceKindLabel(kind) {
  const key = String(kind || 'unknown').toLowerCase();
  return SOURCE_KIND_LABELS[key]
    ? t(SOURCE_KIND_LABELS[key])
    : key.toUpperCase();
}

/**
 * The kind word for a still (SPEC 22.9): never LIVE, which a health row of
 * kind live would otherwise lend it; such a still reads SNAPSHOT.
 */
function stillKindLabel(kind) {
  const key = String(kind || 'unknown');
  return cctvSourceKindLabel(key.toLowerCase() === 'live' ? 'snapshot' : key);
}

/** "DEGRADED" / "ПЕРЕБОИ"; unknown codes stay as uppercase codes. */
export function cctvSourceStatusLabel(status) {
  const key = String(status || 'unknown').toLowerCase();
  return SOURCE_STATUS_LABELS[key]
    ? t(SOURCE_STATUS_LABELS[key])
    : key.toUpperCase();
}

/** A server health message in the page language; unknown text passes through. */
export function cctvSourceMessageText(message) {
  const text = String(message || '');
  if (SOURCE_MESSAGES[text]) return t(SOURCE_MESSAGES[text]);
  const http = /^Upstream HTTP (\d{3})$/.exec(text);
  if (http) return t('Upstream HTTP {status}', { status: http[1] });
  const media = /^Unexpected media type (.+)$/.exec(text);
  if (media) return t('Unexpected media type {type}', { type: media[1] });
  return text;
}

/** A generic provider label from the server; real provider names pass through. */
export function cctvSourceLabelText(label) {
  const text = String(label || '');
  return SOURCE_LABELS[text] ? t(SOURCE_LABELS[text]) : text;
}

/** Longest wait for a loaded frame's decode before it is shown anyway. */
export const CCTV_FRAME_DECODE_WAIT_MS = 1000;

/** A picture request still pending after this is marked slow (D5). */
export const CCTV_FRAME_SLOW_MS = 3000;

/** A picture request still pending after this is given up (D5). */
export const CCTV_FRAME_TIMEOUT_MS = 20000;

/**
 * After a camera's first picture, how long a state the server has not yet
 * given keeps the badge's FRAME · LOADING (D3, row 16 of presentCctvFeed).
 */
export const CCTV_STATUS_GRACE_MS = 3000;

/** The preview before any frame: nothing requested, nothing shown. */
export const EMPTY_CCTV_FRAME = Object.freeze({
  cameraId: '',
  currentSrc: '',
  src: '',
  loading: false,
  error: false,
  hasFrame: false,
  wrapLoading: false,
  // The pending request has run past CCTV_FRAME_SLOW_MS.
  slow: false,
  // When the newest picture of this camera was loaded.
  loadedAt: 0,
  // When this camera's first picture was shown (a refresh does not move it).
  shownAt: 0,
});

/** Apply a change to the preview and publish it to the panel view. */
export function _setCctvFrame(change) {
  this._frame = { ...this._frame, ...change };
  this.store.setFrame(this._frame);
}

/** Stop the pending request's slow and deadline timers. */
export function _clearCctvFrameTimers() {
  clearTimeout(this._cctvFrameSlowTimer);
  clearTimeout(this._cctvFrameDeadlineTimer);
  this._cctvFrameSlowTimer = null;
  this._cctvFrameDeadlineTimer = null;
}

/** Whether the layer is on, as the badge and the feed words read it. */
function badgeEnabled(controls) {
  return !!controls._cctvState?.enabled && !!controls.actions.isEnabled();
}

export function _clearCctvFrame() {
  this._clearCctvFrameTimers();
  this._cctvFrameRequestToken += 1;
  if (this._cctvFramePreloader) {
    this._cctvFramePreloader.onload = null;
    this._cctvFramePreloader.onerror = null;
  }
  this._cctvFramePreloader = null;
  if (this._cctvFrame) this._setCctvFrame(EMPTY_CCTV_FRAME);
}

export function _queueCctvFrame(src, cameraId, cameraChanged) {
  if (this.destroyed || !this._cctvFrame || !src) return;

  this._clearCctvFrameTimers();
  if (this._cctvFramePreloader) {
    this._cctvFramePreloader.onload = null;
    this._cctvFramePreloader.onerror = null;
  }
  const token = ++this._cctvFrameRequestToken;
  // A different camera gets an honest acquisition state. Never retain the
  // prior camera's pixels under the newly selected metadata.
  const hasFrame = cameraChanged ? false : this._frame.hasFrame;
  this._setCctvFrame({
    ...(cameraChanged ? { src: '' } : {}),
    hasFrame,
    cameraId,
    currentSrc: src,
    loading: true,
    error: false,
    wrapLoading: !hasFrame,
    slow: false,
    ...(cameraChanged ? { loadedAt: 0, shownAt: 0 } : {}),
  });

  const preloader = new Image();
  this._cctvFramePreloader = preloader;
  // Two timers per request (D6): marked slow after CCTV_FRAME_SLOW_MS, given
  // up after CCTV_FRAME_TIMEOUT_MS. A request that is merely replaced is left
  // to finish (scripts/qa-camera-controls.mjs waits for it); one that ran out
  // of time is retired with the token, so a late load or decode cannot
  // publish the abandoned picture, and then cancelled.
  const current = () =>
    !this.destroyed && token === this._cctvFrameRequestToken;
  this._cctvFrameSlowTimer = setTimeout(() => {
    this._cctvFrameSlowTimer = null;
    if (!current()) return;
    this._setCctvFrame({ slow: true });
    this._syncCctvSourceBadge(
      this._cctvState?.activeCamera,
      badgeEnabled(this),
    );
  }, CCTV_FRAME_SLOW_MS);
  this._cctvFrameSlowTimer?.unref?.();
  this._cctvFrameDeadlineTimer = setTimeout(() => {
    this._cctvFrameDeadlineTimer = null;
    if (!current()) return;
    preloader.onload = null;
    preloader.onerror = null;
    this._settleCctvFrame(token, src, false);
    this._cctvFrameRequestToken += 1;
    preloader.removeAttribute?.('src');
  }, CCTV_FRAME_TIMEOUT_MS);
  this._cctvFrameDeadlineTimer?.unref?.();
  // Settle once the image is decoded, not merely loaded: the panel's <img>
  // then paints the frame the moment it takes the src, instead of showing
  // its empty box for the decode.
  // A decode that rejects after a load still has drawable data, as it was
  // before decoding was awaited. A decode that never settles (a hidden tab may
  // hold it until the page draws) shows the loaded frame after
  // CCTV_FRAME_DECODE_WAIT_MS rather than leaving the preview loading.
  preloader.onload = () => {
    if (typeof preloader.decode !== 'function') {
      this._settleCctvFrame(token, src, true);
      return;
    }
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this._settleCctvFrame(token, src, true);
    };
    const timer = setTimeout(settle, CCTV_FRAME_DECODE_WAIT_MS);
    preloader.decode().then(settle, settle);
  };
  preloader.onerror = () => this._settleCctvFrame(token, src, false);
  preloader.src = src;
}

export function _settleCctvFrame(token, src, ok) {
  if (
    this.destroyed ||
    !this._cctvFrame ||
    token !== this._cctvFrameRequestToken
  )
    return;
  // Only after the guard: a call with an old token (the decode wait of a
  // replaced request) must not disarm the current request.
  this._clearCctvFrameTimers();
  if (this._cctvFramePreloader) {
    this._cctvFramePreloader.onload = null;
    this._cctvFramePreloader.onerror = null;
  }
  this._cctvFramePreloader = null;
  const settledAt = Date.now();
  // A failure leaves a settled frame on screen.
  this._setCctvFrame(
    ok
      ? {
          loading: false,
          wrapLoading: false,
          error: false,
          src,
          slow: false,
          loadedAt: settledAt,
          ...(this._frame.hasFrame ? {} : { shownAt: settledAt }),
          hasFrame: true,
        }
      : { loading: false, wrapLoading: false, error: true, slow: false },
  );
  this._syncCctvSourceBadge(
    this._cctvState?.activeCamera,
    !!this._cctvState?.enabled && !!this.actions.isEnabled(),
  );
  // The layer reads health once more, so the picture's state shows soon (D1).
  this.cctv?.noteFrameSettled?.(this._frame.cameraId);
}

/** The source badge's label and frame state for the camera and preview. */
export function presentCctvSourceBadge(activeCamera, enabled, frame) {
  if (!enabled || !activeCamera)
    return { label: t('SOURCE · UNKNOWN'), state: 'idle' };
  if (frame.loading && !frame.hasFrame)
    return { label: t('FRAME · LOADING'), state: 'loading' };
  if (frame.error && !frame.hasFrame)
    return { label: t('FRAME · UNAVAILABLE'), state: 'error' };
  const kind = cctvSourceKindLabel(
    activeCamera.sourceKind || activeCamera.feedType || 'unknown',
  );
  const status = cctvSourceStatusLabel(activeCamera.sourceStatus || 'unknown');
  return { label: `${kind} · ${status}`, state: 'ready' };
}

/** "4 s ago", "3 min ago", "1 h ago", "2 d ago": the house age words. */
function ageText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return t('{n} s ago', { n: s });
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  return t('{n} d ago', { n: Math.floor(s / 86400) });
}

function isTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** "NEW PICTURE EVERY 30 S" under 90 s, else whole minutes; '' unknown (C4). */
function periodText(periodMs) {
  if (!isTime(periodMs)) return '';
  const s = Math.round(periodMs / 1000);
  if (s < 90) return t(CCTV_FEED_WORDS.everySeconds, { n: Math.max(1, s) });
  return t(CCTV_FEED_WORDS.everyMinutes, { n: Math.round(s / 60) });
}

/** When the picture itself was taken, or null when the server cannot say. */
function pictureTime(camera) {
  if (camera.pictureAgeSource === 'unknown') return null;
  return isTime(camera.pictureAt) ? camera.pictureAt : null;
}

/** Parts of a note or a two-part placeholder, each its own unit (E8). */
function joinParts(parts) {
  return parts.filter(Boolean).map(isolate).join(' · ');
}

const SNAPSHOT_PENDING = 'Serving last snapshot; refresh pending';
const NO_SOURCE = 'No source configured';

/**
 * What the panel says about the picture: a state id, a tone for the badge's
 * colour, the badge label (null keeps presentCctvSourceBadge's), the centred
 * text for a box with no picture, the line under the badge, and the entity
 * card's text when it has no picture. Pure; the first matching rule wins
 * (the order keeps the label from changing back and forth, D3).
 * @param {object|null} activeCamera The shown camera, with the layer's feed
 *   fields (`frameState`, `frameAt`, `liveState`…) when it has them.
 * @param {boolean} enabled Whether the layer is on.
 * @param {object} frame The panel's preview (`EMPTY_CCTV_FRAME` fields).
 * @param {number} [now]
 * @returns {{cameraId: string, state: string, tone: string,
 *   label: string|null, placeholder: string, note: string, preview: string}}
 */
export function presentCctvFeed(
  activeCamera,
  enabled,
  frame,
  now = Date.now(),
) {
  const camera = activeCamera;
  const result = (state, fields = {}) => ({
    cameraId: enabled && camera ? String(camera.id ?? '') : '',
    state,
    tone: '',
    label: null,
    placeholder: '',
    note: '',
    preview: '',
    ...fields,
  });
  if (!enabled || !camera) return result('idle');
  if (String(camera.sourceKind || '').startsWith('quebec-'))
    return result('idle', { preview: t('Camera view') });

  const live = t('LIVE');
  // SPEC 22.9: with LIVE ONLY on (`liveOnly`) a video or MJPEG camera shows
  // no still: it is worded as live video in every state, down included.
  const liveOnly = camera.liveOnly === true;
  if ((camera.isVideo || liveOnly) && !camera.browserMediaUrl) {
    const reconnecting = t(CCTV_FEED_WORDS.reconnecting);
    const videoDown = t(CCTV_FEED_WORDS.videoDown);
    const connecting = () =>
      result('connecting', {
        tone: 'warn',
        label: `${live} · ${t('CONNECTING')}`,
        placeholder: t('CONNECTING'),
        preview: live,
      });
    switch (camera.liveState) {
      case 'playing':
        // Contract C4: how far behind real time the shown picture plays, when
        // the player can say (the relay's PROGRAM-DATE-TIME); else no number.
        return result('live', {
          tone: 'live',
          label: t(CCTV_FEED_WORDS.liveVideo),
          note: isNumber(camera.liveBehindMs)
            ? t(CCTV_FEED_WORDS.behind, {
                seconds: Math.max(0, Math.round(camera.liveBehindMs / 1000)),
              })
            : '',
          preview: live,
        });
      case 'stalled':
        return result('stalled', {
          tone: 'warn',
          label: `${live} · ${reconnecting}`,
          preview: live,
        });
      case 'recovering':
        return result('reconnecting', {
          tone: 'warn',
          label: `${live} · ${reconnecting}`,
          placeholder: reconnecting,
          preview: live,
        });
      case 'connecting':
        return connecting();
      case 'retrying':
      case 'down':
        if (liveOnly) {
          const at = camera.liveRetryAt;
          const seconds = isNumber(at) ? Math.ceil((at - now) / 1000) : 0;
          return result('unavailable', {
            tone: 'bad',
            label: videoDown,
            placeholder: videoDown,
            note:
              camera.liveState !== 'retrying'
                ? ''
                : seconds >= 1 && seconds <= 600
                  ? t('retrying in {seconds}s', { seconds })
                  : t('retry pending'),
            preview: videoDown,
          });
        }
        return result('unknown', { preview: live });
      default:
        if (liveOnly) return connecting();
        return result('unknown', { preview: live });
    }
  }

  const age = (at) => ageText(now - at);
  const last = (at) =>
    isTime(at) ? t(CCTV_FEED_WORDS.lastFrame, { age: age(at) }) : '';
  const retry = (at) => {
    if (typeof at === 'number' && Number.isFinite(at)) {
      const seconds = Math.ceil((at - now) / 1000);
      if (seconds >= 1 && seconds <= 600)
        return t('retrying in {seconds}s', { seconds });
    }
    return t('retry pending');
  };
  const video =
    camera.liveState === 'retrying'
      ? [t(CCTV_FEED_WORDS.videoDown), retry(camera.liveRetryAt)]
      : camera.liveState === 'down'
        ? [t(CCTV_FEED_WORDS.videoDown)]
        : camera.liveState === 'connecting'
          ? [`${live} · ${t('CONNECTING')}`]
          : [];
  const note = (...parts) => joinParts([...parts, ...video]);
  // While live video is retried its countdown is the note's one retry part:
  // the still's own retry part is left out then (and only then).
  const stillRetry = (part) => (camera.liveState === 'retrying' ? '' : part);
  const hasFrame = !!frame?.hasFrame;

  if (frame?.loading && !hasFrame && !frame.slow)
    return result('connecting', { note: note() });
  if (frame?.loading && !hasFrame)
    return result('slow', {
      placeholder: joinParts([t('ACQUIRING FRAME'), t(CCTV_FEED_WORDS.slow)]),
      note: note(),
    });
  if (frame?.error && !hasFrame)
    return result('unavailable', {
      placeholder: joinParts([t('FRAME · UNAVAILABLE'), t('retry pending')]),
      note: note(stillRetry(t('retry pending'))),
      preview: t('FRAME · UNAVAILABLE'),
    });

  const frameState = camera.frameState || '';
  if (
    frameState === 'offline' ||
    (!frameState &&
      (camera.frameKind === 'synthetic' || camera.sourceKind === 'synthetic'))
  )
    return result('offline', {
      tone: 'bad',
      label: t(CCTV_FEED_WORDS.offline),
      note: note(
        last(camera.frameLastOkAt),
        camera.sourceMessage === NO_SOURCE
          ? ''
          : stillRetry(retry(camera.frameRetryAt)),
      ),
    });

  const kind = stillKindLabel(
    camera.frameKind || camera.sourceKind || camera.feedType,
  );
  const pending =
    camera.frameStaleReason === 'pending' ||
    (!camera.frameStaleReason && camera.sourceMessage === SNAPSHOT_PENDING);
  if (frameState === 'stale' && pending && !(camera.frameFailures > 0))
    return result('slow', {
      tone: 'warn',
      label: `${kind} · ${t(CCTV_FEED_WORDS.slow)}`,
      note: note(last(camera.frameAt)),
    });
  if (frameState === 'stale')
    return result('stale', {
      tone: 'warn',
      label: `${kind} · ${t('STALE')}`,
      note: note(last(camera.frameAt), stillRetry(retry(camera.frameRetryAt))),
    });
  if (frameState === 'live' && hasFrame && frame.error)
    return result('stale', {
      tone: 'warn',
      label: `${kind} · ${t('STALE')}`,
      note: note(
        last(frame.loadedAt || camera.frameAt),
        stillRetry(t('retry pending')),
      ),
    });
  if (frameState === 'live') {
    // A still is never LIVE (C4): its label says how old the picture itself
    // is (the operator's time, not our fetch), or SNAPSHOT alone when nobody
    // can say; the note says how often a new picture comes.
    const pictureAt = pictureTime(camera);
    const every = periodText(camera.periodMs);
    if (
      pictureAt !== null &&
      isTime(camera.periodMs) &&
      now - pictureAt > 2 * camera.periodMs
    )
      return result('stale', {
        tone: 'warn',
        label: `${kind} · ${t('STALE')}`,
        note: note(last(pictureAt), every),
      });
    return result('live', {
      label: pictureAt === null ? kind : `${kind} · ${age(pictureAt)}`,
      note: note(every),
    });
  }
  // Live video fell back to stills and the still's state is not known yet:
  // the stream's own row (LIVE · OK) must not speak for the still, so the
  // badge reads as for a first picture on its way until the still's row
  // arrives.
  if (
    !frameState &&
    (camera.liveState === 'retrying' ||
      camera.liveState === 'down' ||
      camera.liveState === 'connecting')
  )
    return result('connecting', { label: t('FRAME · LOADING'), note: note() });
  if (
    !frameState &&
    (!camera.sourceStatus || camera.sourceStatus === 'unknown') &&
    hasFrame &&
    !frame.error &&
    frame.shownAt > 0 &&
    now - frame.shownAt < CCTV_STATUS_GRACE_MS
  )
    return result('connecting', { label: t('FRAME · LOADING'), note: note() });
  // SPEC 22.9: the badge would fall through to the health row's kind; a row
  // of kind live (the MJPEG relay's, while it plays) does not make the still
  // shown here live, so the still is worded as a still.
  const rowKind = String(camera.sourceKind || camera.feedType || '');
  return result('unknown', {
    ...(rowKind.toLowerCase() === 'live' && { label: stillKindLabel(rowKind) }),
    note: note(),
  });
}

/** Whether every field of `next` equals the same field of `current`. */
function sameFields(next, current) {
  if (!current) return false;
  const keys = Object.keys(next);
  return (
    keys.length === Object.keys(current).length &&
    keys.every((key) => next[key] === current[key])
  );
}

/**
 * Publish the badge and the feed words for the shown camera. The layer's own
 * feed fields (`getActiveFeed()`) are fresher than the last notification and
 * win when they are about the same camera. Each is published only when a
 * field differs from what the store holds (tests and harnesses also write
 * the store directly).
 */
export function _syncCctvSourceBadge(activeCamera, enabled) {
  const layerFeed = this.cctv?.getActiveFeed?.();
  const camera =
    activeCamera && layerFeed && layerFeed.id === activeCamera.id
      ? { ...activeCamera, ...layerFeed }
      : activeCamera;
  // Design task 5: the shown still's next picture is due sooner than its
  // normal interval, so the layer gave an early frame URL; ask for it once.
  const early =
    camera !== activeCamera && !camera.isVideo ? camera.earlyFrameUrl : '';
  if (
    early &&
    enabled &&
    this._cctvFrame &&
    !this._frame.loading &&
    this._frame.cameraId === String(camera.id) &&
    this._frame.currentSrc !== early
  )
    this._queueCctvFrame(early, this._frame.cameraId, false);
  const badge = presentCctvSourceBadge(camera, enabled, this._frame);
  const feed = presentCctvFeed(camera, enabled, this._frame, Date.now());
  const nextBadge = {
    label: feed.label ?? badge.label,
    state: badge.state,
    tone: feed.tone,
  };
  if (!sameFields(nextBadge, this.store.sourceBadge))
    this.store.setSourceBadge(nextBadge);
  if (!sameFields(feed, this.store.feed)) this.store.setFeed(feed);
}
