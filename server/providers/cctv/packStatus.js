/**
 * Pack-level bookkeeping shared by the camera catalog: the failure marker a
 * loader returns, the settings fingerprint that keys a saved camera list,
 * and the pure builder of one `PackStatus` row of `/api/cctv/sources` and
 * `/api/cctv/status`.
 *
 * Rows name key variables, never their values.
 */
import { createHash } from 'node:crypto';
import { CCTV_LIST_SCHEMA } from './constants.js';

/**
 * An empty pack result that says why. Non-enumerable properties, like
 * prioritizeSources, so `assert.deepEqual(result, [])` and JSON still see `[]`.
 *
 * @param {string} reason - One of the `lastError` words (`http-503`, `timeout`, ...).
 * @param {{retryAfterMs?: number}} [options]
 * @returns {Array<never> & {loadError: string, retryAfterMs: number|undefined}}
 */
export function packFailure(reason, { retryAfterMs } = {}) {
  const result = [];
  Object.defineProperty(result, 'loadError', {
    value: String(reason),
    enumerable: false,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(result, 'retryAfterMs', {
    value: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return result;
}

/** A key variable counts as set when its trimmed value is not empty. */
function keyIsSet(env, keyEnv) {
  return String(env?.[keyEnv] ?? '').trim() !== '';
}

/**
 * 16 hex characters of SHA-256 over JSON of [schema, pack.name, sorted
 * [name, value] pairs of the env names starting with `CCTV_${pack.envToken}_`,
 * pack.keyEnv ? (trimmed env[pack.keyEnv] !== '') : null]. The key's value
 * never enters the hash, only whether it is set.
 *
 * @param {{name:string, envToken:string, keyEnv?:string|null}} pack
 * @param {Record<string,string|undefined>} [env=process.env]
 * @param {number} [schema=CCTV_LIST_SCHEMA] - Test seam.
 * @returns {string}
 */
export function packFingerprint(
  pack,
  env = process.env,
  schema = CCTV_LIST_SCHEMA,
) {
  const prefix = `CCTV_${pack.envToken}_`;
  const settings = Object.keys(env ?? {})
    .filter((name) => name.startsWith(prefix) && env[name] !== undefined)
    .sort()
    .map((name) => [name, String(env[name])]);
  const keyPresence = pack.keyEnv ? keyIsSet(env, pack.keyEnv) : null;
  return createHash('sha256')
    .update(JSON.stringify([schema, pack.name, settings, keyPresence]))
    .digest('hex')
    .slice(0, 16);
}

const REASON_TEXT = Object.freeze({
  timeout: 'timed out',
  network: 'network error',
  redirect: 'redirect refused',
  'too-large': 'answer too large',
  'bad-payload': 'unexpected answer',
  'rate-limited': 'request budget in use',
  empty: 'no cameras returned',
  exception: 'internal error',
});

/** The plain-English text of a `lastError` word. */
function reasonText(reason) {
  const http = /^http-(\d{3})$/.exec(String(reason ?? ''));
  if (http) return `HTTP ${http[1]}`;
  return Object.hasOwn(REASON_TEXT, reason)
    ? REASON_TEXT[reason]
    : REASON_TEXT.exception;
}

/**
 * `lastError` clamped to the wire vocabulary: `http-<status>` or one of the
 * reason words; any other non-null value (free text from a later bug, which
 * could hold a request URL) becomes `exception`.
 */
function normalizeLastError(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (/^http-\d{3}$/.test(value)) return value;
    if (Object.hasOwn(REASON_TEXT, value)) return value;
  }
  return 'exception';
}

const REJECTED_KEY_ERRORS = new Set(['http-400', 'http-401', 'http-403']);

const OUTCOME_STATE = Object.freeze({
  fresh: 'ok',
  stale: 'stale',
  failed: 'error',
  empty: 'empty',
  loading: 'loading',
});

const ENABLED_STATES = new Set(['ok', 'stale', 'empty', 'error', 'loading']);

function nullableNumber(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * Pure. Returns the PackStatus row of the wire contract.
 *
 * @param {object} input
 * @param {{name:string, title:string, flag?:string|null, optIn?:boolean, keyEnv?:string|null, keyRequired?:boolean}} input.pack
 * @param {boolean} input.enabled - What pack.enabled() returned.
 * @param {Record<string,string|undefined>} input.env - Only env[pack.keyEnv] is read.
 * @param {boolean} input.liveSources
 * @param {{kind:'fresh'|'stale'|'failed'|'empty'|'loading', lastError:string|null, pendingRefresh:boolean}} input.outcome
 * @param {number|null} input.lastRefreshAt
 * @param {number|null} input.lastAttemptAt
 * @param {'live'|'saved'|'file'|null} input.source
 * @param {number} input.count
 * @param {number} input.available
 * @param {boolean} [input.slotsFull=false] - The keyed camera slots could not
 *   hold all of this pack's cameras (cap.js thinKeyedPacks); an `ok` or
 *   `stale` row then says how many it shows.
 */
export function buildPackStatus({
  pack,
  enabled,
  env,
  liveSources,
  outcome,
  lastRefreshAt,
  lastAttemptAt,
  source,
  count,
  available,
  slotsFull = false,
}) {
  const keyEnv = pack.keyEnv || null;
  const keyRequired = Boolean(keyEnv && pack.keyRequired);
  const keySet = keyEnv ? keyIsSet(env, keyEnv) : null;
  // Off and key-missing rows ignore the outcome record (see below).
  const recordApplies =
    Boolean(liveSources) && Boolean(enabled) && !(keyRequired && !keySet);
  const lastError = recordApplies
    ? normalizeLastError(outcome?.lastError)
    : null;
  const keyRejected = Boolean(
    keyEnv && keySet && REJECTED_KEY_ERRORS.has(lastError),
  );
  const flag = pack.flag || null;

  let state;
  let message = '';
  if (!liveSources) {
    state = 'disabled';
    message = 'Off: a local camera file is in use';
  } else if (!enabled) {
    if (pack.optIn && flag) {
      state = 'opt-in';
      message = `Off by default: set ${flag}=1 to turn on`;
    } else {
      state = 'disabled';
      message = flag ? `Turned off (${flag}=0)` : 'Turned off';
    }
  } else if (keyRequired && !keySet) {
    state = 'key-missing';
    message = `Key not set: add ${keyEnv} to .env`;
  } else {
    state = Object.hasOwn(OUTCOME_STATE, outcome?.kind)
      ? OUTCOME_STATE[outcome.kind]
      : 'loading';
    const reason = reasonText(lastError);
    if (state === 'ok') {
      if (keyRejected)
        message = `The provider rejected the key: check ${keyEnv} (showing the public list)`;
      else if (lastError)
        message = `Working with a fallback; the last keyed request failed (${reason})`;
      else if (keyEnv && !keySet) message = `No key set (optional: ${keyEnv})`;
    } else if (state === 'stale') {
      if (outcome?.pendingRefresh)
        message = 'Showing the saved list; refreshing';
      else if (keyRejected)
        message = `The provider rejected the key: check ${keyEnv} (showing the saved list)`;
      else
        message = `Showing the saved list; the last refresh failed (${reason})`;
    } else if (state === 'error') {
      message = keyRejected
        ? `The provider rejected the key: check ${keyEnv}`
        : `No cameras: ${reason}`;
    } else if (state === 'empty') {
      message = 'The provider returned no cameras';
    } else {
      message =
        lastError === 'rate-limited'
          ? 'Waiting for the request budget'
          : 'Loading';
    }
  }

  const shown = Math.max(0, Math.floor(Number(count) || 0));
  const offered = Math.max(0, Math.floor(Number(available) || 0));
  if (slotsFull === true && (state === 'ok' || state === 'stale')) {
    const slots = `Showing ${shown} of ${offered} cameras: the keyed camera slots are full`;
    message = message ? `${message}. ${slots}` : slots;
  }

  return {
    pack: pack.name,
    title: pack.title ?? pack.name,
    state,
    enabled: ENABLED_STATES.has(state),
    keyEnv,
    keyRequired,
    keySet,
    keyRejected,
    count: shown,
    available: offered,
    lastRefreshAt: nullableNumber(lastRefreshAt),
    lastAttemptAt: nullableNumber(lastAttemptAt),
    lastError,
    source: source ?? null,
    message,
  };
}
