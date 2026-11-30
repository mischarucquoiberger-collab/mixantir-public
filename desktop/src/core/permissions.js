// Permission decisions (D14): deny by default, a short allow list for the
// app's own origin, and fullscreen for embedded frames too. Pure functions.
import { isExternalUrlAllowed } from './navigation.js';

// Allowed for the app origin in both the request and the check handler.
const APP_ALLOWED = new Set([
  'geolocation',
  'clipboard-sanitized-write',
  'speaker-selection',
  'background-sync',
  'usb',
]);

function originOf(value) {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const origin = new URL(value).origin;
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

function isAppOrigin(value, appOrigin) {
  const origin = originOf(value);
  return origin !== null && origin === originOf(appOrigin);
}

function isMailto(url) {
  try {
    return new URL(url).protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Electron's permission request handler (`setPermissionRequestHandler`).
 * @param {{ permission: string, requestingUrl?: string, mediaTypes?: string[], externalURL?: string }} details
 * @param {{ appOrigin: string }} context
 * @returns {boolean}
 */
export function decidePermissionRequest(details, { appOrigin } = {}) {
  if (!details || typeof details !== 'object') return false;
  const { permission, requestingUrl, mediaTypes = [], externalURL } = details;
  if (permission === 'fullscreen') return true;
  if (!isAppOrigin(requestingUrl, appOrigin)) return false;
  if (permission === 'media') {
    return (
      Array.isArray(mediaTypes) &&
      mediaTypes.length > 0 &&
      mediaTypes.every((type) => type === 'audio')
    );
  }
  if (permission === 'openExternal') {
    return isExternalUrlAllowed(externalURL) && isMailto(externalURL);
  }
  return APP_ALLOWED.has(permission);
}

/**
 * Electron's permission check handler (`setPermissionCheckHandler`).
 * `requestingOrigin` may carry a trailing slash, as Electron sends it.
 * @param {{ permission: string, requestingOrigin?: string, mediaType?: string }} details
 * @param {{ appOrigin: string }} context
 * @returns {boolean}
 */
export function decidePermissionCheck(details, { appOrigin } = {}) {
  if (!details || typeof details !== 'object') return false;
  const { permission, requestingOrigin, mediaType } = details;
  if (permission === 'fullscreen') return true;
  if (!isAppOrigin(requestingOrigin, appOrigin)) return false;
  if (permission === 'media') return mediaType !== 'video';
  return APP_ALLOWED.has(permission);
}

/**
 * Electron's device permission handler (`setDevicePermissionHandler`): true
 * only for a USB device the user chose before, on the app origin.
 * @param {{ deviceType: string, origin?: string, device?: object }} details
 * @param {{ appOrigin: string, grants?: { has(origin: string, device: object): boolean } }} context
 * @returns {boolean}
 */
export function decideDevicePermission(details, { appOrigin, grants } = {}) {
  if (!details || typeof details !== 'object') return false;
  const { deviceType, origin, device } = details;
  if (deviceType !== 'usb') return false;
  if (!isAppOrigin(origin, appOrigin)) return false;
  if (!grants || typeof grants.has !== 'function') return false;
  try {
    return grants.has(originOf(appOrigin), device) === true;
  } catch {
    return false;
  }
}
