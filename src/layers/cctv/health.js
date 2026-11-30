import {
  HEALTH_FETCH_TIMEOUT_MS,
  HEALTH_FOLLOW_UP_DELAY_MS,
  HEALTH_SYNC_INTERVAL_MS,
} from './policy.js';

/**
 * Health `sourceKind` values written by the frame route (a still's row).
 * The one list: presentation.js reads it too.
 */
export const STILL_SOURCE_KINDS = new Set([
  'snapshot',
  'streetview',
  'synthetic',
]);
const FEED_STATES = new Set(['live', 'stale', 'offline']);
const STALE_REASONS = new Set(['pending', 'failed']);
/** Contract C3: where the picture's own age comes from. */
const PICTURE_AGE_SOURCES = new Set([
  'last-modified',
  'feed',
  'hash',
  'unknown',
]);
/** A server time further ahead than this is not believed (clock skew). */
const MAX_RETRY_AHEAD_MS = 600000;

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function lowerOneOf(value, allowed) {
  if (typeof value !== 'string') return '';
  const key = value.toLowerCase();
  return allowed.has(key) ? key : '';
}

/**
 * One health row as the layer keeps it. Pure. Server times are moved to this
 * clock: `serverNow` is the answer's `now` when the server sent one.
 * A missing or odd field reads as "not known" (empty string or null).
 */
export function parseHealthRow(row, receivedAt, serverNow, previous = null) {
  const r = row && typeof row === 'object' ? row : {};
  const sourceKind = String(r.sourceKind || r.feedType || '').toLowerCase();
  const state = lowerOneOf(r.state, FEED_STATES);
  const staleReason =
    state === 'stale' ? lowerOneOf(r.staleReason, STALE_REASONS) : '';
  const frameAt =
    isNumber(r.frameAgeMs) && r.frameAgeMs >= 0
      ? receivedAt - r.frameAgeMs
      : null;
  const base = Number.isFinite(serverNow) ? serverNow : receivedAt;
  const lastOkAt =
    isNumber(r.lastOkAt) && r.lastOkAt > 0
      ? Math.min(receivedAt, receivedAt - (base - r.lastOkAt))
      : null;
  let retryAt = null;
  if (isNumber(r.nextRetryAt)) {
    const at = receivedAt + (r.nextRetryAt - base);
    if (at > receivedAt && at <= receivedAt + MAX_RETRY_AHEAD_MS) retryAt = at;
  }
  const failures =
    Number.isInteger(r.failures) && r.failures >= 0 ? r.failures : 0;
  const latencyMs =
    isNumber(r.latencyMs) && r.latencyMs >= 0 ? r.latencyMs : null;
  // Contract C3: the picture's own age (not the time since the app fetched
  // it), the operator's rhythm, and when the next picture is due.
  const pictureAt =
    isNumber(r.pictureAgeMs) && r.pictureAgeMs >= 0
      ? receivedAt - r.pictureAgeMs
      : null;
  const pictureAgeSource = lowerOneOf(r.pictureAgeSource, PICTURE_AGE_SOURCES);
  const periodMs = isNumber(r.periodMs) && r.periodMs > 0 ? r.periodMs : null;
  const nextDueAt =
    isNumber(r.nextDueMs) && r.nextDueMs >= 0
      ? receivedAt + r.nextDueMs
      : pictureAt !== null && periodMs !== null
        ? pictureAt + periodMs
        : null;
  const still = STILL_SOURCE_KINDS.has(sourceKind)
    ? {
        kind: sourceKind,
        state,
        staleReason,
        frameAt,
        lastOkAt,
        retryAt,
        failures,
        pictureAt,
        pictureAgeSource,
        periodMs,
        nextDueAt,
        seenAt: receivedAt,
      }
    : (previous?.still ?? null);
  return {
    status: String(r.status || '').toLowerCase() || 'unknown',
    sourceKind,
    label: String(r.label || r.provider || ''),
    message: String(r.message || ''),
    updatedAt: isNumber(r.updatedAt) ? r.updatedAt : receivedAt,
    state,
    staleReason,
    frameAt,
    lastOkAt,
    retryAt,
    failures,
    latencyMs,
    still,
  };
}

export function createHealth({ state: layerState, source }) {
  /**
   * Fetches per-camera health status from the backend and updates _healthById.
   * Rate-limited to HEALTH_SYNC_INTERVAL_MS unless forced. A request that does
   * not answer within HEALTH_FETCH_TIMEOUT_MS is given up, so a hung read can
   * never stop the layer's tick.
   * @param {boolean} [force=false] - Bypass the interval check.
   * @param {{ keepGate?: boolean }} [options] - `keepGate`: leave
   *   `_lastHealthSyncAt` as it is, so this extra read does not push back the
   *   tick's own read (the follow-up of `noteFrameSettled`).
   */

  async function syncHealthState(force = false, { keepGate = false } = {}) {
    const now = Date.now();
    if (!force && now - layerState._lastHealthSyncAt < HEALTH_SYNC_INTERVAL_MS)
      return;
    if (!keepGate) layerState._lastHealthSyncAt = now;

    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort(
        new DOMException('Camera health request timed out', 'TimeoutError'),
      );
    }, HEALTH_FETCH_TIMEOUT_MS);
    timer?.unref?.();
    try {
      const layerSignal = layerState._sourceAbort?.signal;
      const signal = layerSignal
        ? AbortSignal.any([layerSignal, deadline.signal])
        : deadline.signal;
      const data = await source.getHealth({ signal });
      signal.throwIfAborted();
      const receivedAt = Date.now();
      const serverNow = data?.now;
      const previousById = layerState._healthById;
      const rows = Array.isArray(data?.cameras) ? data.cameras : [];
      const next = new Map();
      for (const row of rows) {
        const id = String(row?.id || '').trim();
        if (!id) continue;
        next.set(
          id,
          parseHealthRow(row, receivedAt, serverNow, previousById?.get?.(id)),
        );
      }
      layerState._healthById = next;
    } catch {
      // keep previous health map
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The panel's picture of the active camera has settled: read health once
   * more shortly after, so the picture's state shows without waiting for the
   * next tick. Never notifies subscribers (the panel's ticker reads it).
   */
  function noteFrameSettled(cameraId) {
    if (!layerState._enabled) return;
    if (cameraId == null || layerState._activeCameraId == null) return;
    if (String(cameraId) !== String(layerState._activeCameraId)) return;
    if (layerState._healthFollowUpTimer) return;
    const timer = setTimeout(async () => {
      layerState._healthFollowUpTimer = 0;
      if (!layerState._enabled) return;
      await syncHealthState(true, { keepGate: true });
    }, HEALTH_FOLLOW_UP_DELAY_MS);
    timer?.unref?.();
    layerState._healthFollowUpTimer = timer;
  }

  return { syncHealthState, noteFrameSettled };
}
