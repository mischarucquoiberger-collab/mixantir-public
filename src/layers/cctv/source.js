import {
  ACTIVE_FRAME_REFRESH_MS,
  FRAME_ENDPOINT,
  MEDIA_ENDPOINT,
} from './sourcePolicy.js';
const FRAME_SOURCE_KINDS = new Set([
  'upstream-image',
  'hls-pull',
  'streetview',
  'synthetic',
]);
/** Contract C3: where the frame route says the picture's age comes from. */
const PICTURE_AGE_SOURCES = new Set([
  'last-modified',
  'feed',
  'hash',
  'unknown',
]);
/** A whole, non-negative number of ms from a response header, else null. */
function headerMs(headers, name) {
  const text = String(headers.get(name) ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}
/**
 * The picture's own facts from a frame answer (contract C3): its age when
 * answered and the time it was taken on this clock, where the age comes
 * from, the camera's rhythm, and in how many ms the next picture is due.
 * An older server sends none of them: each is then null ('' for the source).
 */
export function readPictureHeaders(headers, receivedAt = Date.now()) {
  const pictureAgeMs = headerMs(headers, 'x-cctv-picture-age-ms');
  const ageSource = String(
    headers.get('x-cctv-picture-age-source') || '',
  ).toLowerCase();
  const periodMs = headerMs(headers, 'x-cctv-period-ms');
  return {
    pictureAgeMs,
    pictureAt: pictureAgeMs === null ? null : receivedAt - pictureAgeMs,
    pictureAgeSource: PICTURE_AGE_SOURCES.has(ageSource) ? ageSource : '',
    periodMs: periodMs > 0 ? periodMs : null,
    nextDueMs: headerMs(headers, 'x-cctv-next-due-ms'),
  };
}
function safeNumber(value, fallback = NaN) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function frameUrlFor(
  camera,
  refreshMs = ACTIVE_FRAME_REFRESH_MS,
  { lastGood = false, phaseMs = 0 } = {},
) {
  const cadenceMs = Math.max(
    1000,
    safeNumber(refreshMs, ACTIVE_FRAME_REFRESH_MS),
  );
  // An early request (a picture due sooner than the interval) anchors the
  // ticks at its own time, so the next normal request is one interval later.
  const phase = safeNumber(phaseMs, 0);
  const tick =
    phase > 0
      ? `${Math.floor((Date.now() - phase) / cadenceMs)}p${phase}`
      : Math.floor(Date.now() / cadenceMs);
  const params = new URLSearchParams({
    label: camera.name,
    city: camera.city,
    lat: camera.lat.toFixed(6),
    lon: camera.lon.toFixed(6),
    heading: String(Math.round(camera.headingDeg)),
    fov: String(Math.round(camera.fovDeg)),
    pitch: String(Math.round(camera.pitchDeg || -10)),
    ts: String(tick),
  });
  // The server holds a camera's last good picture for image requests that
  // ask for it; the tool read (getFrame) stays a plain request.
  if (lastGood) params.set('lastGood', '1');
  return `${FRAME_ENDPOINT}/${encodeURIComponent(camera.id)}?${params.toString()}`;
}
function mediaUrlFor(camera) {
  return `${MEDIA_ENDPOINT}/${encodeURIComponent(camera.id)}?ts=${Math.floor(Date.now() / 15000)}`;
}
/** Supply catalog/health records and the existing registered camera URL families. */
export function createCctvSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function read(path, key, { signal } = {}) {
    signal?.throwIfAborted();
    const response = await fetchImpl(path, { cache: 'no-store', signal });
    if (!response.ok) throw new Error('Camera source HTTP ' + response.status);
    const payload = await response.json();
    signal?.throwIfAborted();
    if (!Array.isArray(payload?.[key]))
      throw new Error('Malformed camera ' + key + ' snapshot');
    return payload;
  }
  return {
    /**
     * The camera list; with `liveOnly` only the cameras whose live video is
     * on air now, with the server's `live` summary (SPEC 22.3).
     */
    getCatalog({ signal, liveOnly = false } = {}) {
      return read(
        liveOnly ? '/api/cctv/sources?live=1' : '/api/cctv/sources',
        'sources',
        { signal },
      );
    },
    getHealth(options) {
      return read('/api/cctv/health', 'cameras', options);
    },
    getFrameUrl: (camera, refreshMs, phaseMs = 0) =>
      frameUrlFor(camera, refreshMs, { lastGood: true, phaseMs }),
    getMediaUrl: mediaUrlFor,
    /** Read a registered frame and its provenance, including fallback frames. */
    async getFrame(camera, { signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(frameUrlFor(camera), {
        cache: 'no-store',
        signal,
      });
      if (!response.ok) throw new Error('Camera frame HTTP ' + response.status);
      const bytes = new Uint8Array(await response.arrayBuffer());
      signal?.throwIfAborted();
      const type = response.headers.get('content-type') || '';
      const sourceKind = response.headers.get('x-cctv-source');
      return {
        contentType: type.split(';')[0].trim().toLowerCase(),
        bytes,
        sourceKind: FRAME_SOURCE_KINDS.has(sourceKind) ? sourceKind : null,
        ...readPictureHeaders(response.headers),
      };
    },
  };
}
