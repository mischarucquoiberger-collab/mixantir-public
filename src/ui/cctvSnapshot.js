/**
 * The camera panel's picture tools (CctvFrameTools.vue): the button for the
 * bigger view, and a save as PNG. The bigger view is the camera theater
 * (CctvTheater.vue), which shows the panel's own frame box, moved into it,
 * never a copy. The save copies the panel's own decoded `#cctv-frame` into a
 * canvas: no request, no new `<img>`, no moved node.
 * Imports nothing, so a view in any boundary group can use it.
 */

/** Kill switch: false takes both buttons and the bigger view away. */
export const CCTV_FRAME_TOOLS_ENABLED = true;

// Feed states (presentCctvFeed) under which the box shows no camera picture of
// its own: the server's offline card, and a layer that is off, has no camera
// or shows a Québec camera in its own overlay.
const NO_PICTURE_STATES = new Set(['offline', 'idle']);

/**
 * Whether the tools show: a still that is on screen in the panel, not live
 * video, not a Québec camera, not offline, not a picture taken out as broken,
 * and the layer on.
 * @param {{enabled?: boolean, frame?: object|null, live?: boolean,
 *   broken?: boolean, feed?: object|null}} [input] The panel store's `frame`,
 *   `live` and `feed`, `view.enabled`, and the panel's own broken flag.
 * @param {boolean} [toolsEnabled]
 * @returns {boolean}
 */
export function cctvFrameToolsShown(
  input,
  toolsEnabled = CCTV_FRAME_TOOLS_ENABLED,
) {
  if (!toolsEnabled || !input) return false;
  const { enabled, frame, live, broken, feed } = input;
  if (!enabled || live || broken) return false;
  if (!frame?.hasFrame || !frame.src) return false;
  return !NO_PICTURE_STATES.has(feed?.state);
}

/**
 * The shown camera's name and city, from the URL of its picture (the layer
 * puts them there as `label` and `city`).
 * @param {object|null} frame The panel store's `frame`.
 * @returns {{name: string, city: string}}
 */
export function cctvFrameCamera(frame) {
  const url = frame?.src || frame?.currentSrc || '';
  let params = null;
  try {
    params = url ? new URL(url, 'http://localhost/').searchParams : null;
  } catch {
    params = null;
  }
  return {
    name: params?.get('label')?.trim() || '',
    city: params?.get('city')?.trim() || '',
  };
}

const MAX_PART_LENGTH = 60;

/** Cut to `length` UTF-16 units, never inside a surrogate pair. */
function cutText(text, length) {
  const cut = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * A file name part without path, reserved, control or format characters
 * (Unicode Cc and Cf: C0 and C1 controls, bidi marks, zero widths, BOM).
 */
function filePart(text) {
  const clean = String(text ?? '')
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  return cutText(clean, MAX_PART_LENGTH).trim();
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * "City - Camera name - 2026-11-23 07.41.12.png": the picture's local time
 * (`at`, else now), with path characters removed and empty parts left out.
 * @param {{city?: string, name?: string, at?: number}} parts
 * @returns {string}
 */
export function cctvSnapshotFileName({ city, name, at } = {}) {
  const when = new Date(Number.isFinite(at) && at > 0 ? at : Date.now());
  const stamp =
    `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ` +
    `${pad(when.getHours())}.${pad(when.getMinutes())}.${pad(when.getSeconds())}`;
  const parts = [filePart(city), filePart(name)].filter(Boolean);
  if (!parts.length) parts.push('CCTV');
  return `${[...parts, stamp].join(' - ')}.png`;
}

/**
 * Whether a picture element is decoded and has a size, so it can be drawn.
 * @param {HTMLImageElement|null} image
 */
export function cctvFrameReady(image) {
  return Boolean(
    image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
  );
}

/**
 * Paint a decoded picture into a canvas at the picture's own size. A picture
 * that is not decoded touches no context.
 * @param {HTMLImageElement|null} image The panel's `#cctv-frame`.
 * @param {HTMLCanvasElement|null} canvas
 * @returns {HTMLCanvasElement|null} The canvas, or null when nothing was drawn.
 */
export function copyCctvFrame(image, canvas) {
  if (!canvas || !cctvFrameReady(image)) return null;
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  try {
    const context = canvas.getContext('2d');
    if (!context) return null;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.drawImage(image, 0, 0, width, height);
    return canvas;
  } catch {
    return null;
  }
}

/**
 * Hand the browser a canvas as a PNG download under `fileName` (the Mac app
 * shows its save dialog for it). Resolves true when the download was handed
 * over.
 * @param {HTMLCanvasElement|null} canvas
 * @param {string} fileName
 * @param {{documentRef?: Document, createObjectUrl?: (blob: Blob) => string,
 *   revokeObjectUrl?: (url: string) => void}} [options]
 * @returns {Promise<boolean>}
 */
export async function saveCctvFrame(
  canvas,
  fileName,
  {
    documentRef = globalThis.document,
    createObjectUrl = (blob) => URL.createObjectURL(blob),
    revokeObjectUrl = (url) => URL.revokeObjectURL(url),
  } = {},
) {
  if (!canvas || typeof canvas.toBlob !== 'function' || !documentRef)
    return false;
  let blob = null;
  try {
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return false;
  }
  if (!blob) return false;
  const href = createObjectUrl(blob);
  const anchor = documentRef.createElement('a');
  anchor.href = href;
  anchor.download = fileName;
  anchor.hidden = true;
  documentRef.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    revokeObjectUrl(href);
  }
  return true;
}
