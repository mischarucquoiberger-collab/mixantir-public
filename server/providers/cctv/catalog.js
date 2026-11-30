import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CCTV_SOURCE_FILE,
  CCTV_BOOTSTRAP_PATIENCE_MS,
  CCTV_BOOTSTRAP_SLOW_FAILS,
  CCTV_FOLLOW_UP_MAX_TRIES,
  CCTV_KEYED_LIST_REFRESH_MS,
  CCTV_KEYED_SLOTS_CEILING,
  CCTV_LIST_NEGATIVE_MS,
  CCTV_LIST_STALE_MAX_MS,
  CCTV_LIST_VOLATILE_STALE_MAX_MS,
  CCTV_RATE_BUDGETS,
  CCTV_SECRET_ENV_NAMES,
  CCTV_SOURCE_CACHE_MS,
  OHGO_IMAGE_ORIGIN,
  ONTARIO_511_IMAGE_ORIGIN,
  OTTAWA_IMAGE_ORIGIN,
  TFL_IMAGE_ORIGIN,
  WORLD_CCTV_SOURCE_COUNT,
  WSDOT_IMAGE_ORIGIN,
} from './constants.js';
import {
  allocateSourceCap,
  countGrowingReservedSlots,
  isExplicitCatalogCap,
  resolveCatalogCap,
  thinKeyedPacks,
} from './cap.js';
import { loadGroundHeights, joinGroundHeights } from './groundHeights.js';
import { createPackListCache } from './listCache.js';
import { cameraRegion, normalizeSourceItem } from './normalize.js';
import { loadLithuaniaSources } from './lithuania.js';
import { loadOhgoSources } from './ohgo.js';
import { loadOttawaSourcesFromOpenData } from './ottawa.js';
import { buildPackStatus, packFailure, packFingerprint } from './packStatus.js';
import { loadQuebecSources, QUEBEC_CAMERA_SOURCE_COUNT } from './quebec.js';
import { createRateBudgets } from './rateBudget.js';
import { STATE_PACKS } from './statePacks.js';
import { applySupersedes, supersedeTwins } from './supersede.js';
import { loadTaiwanSources } from './taiwan.js';
import { loadWorldCameraSources } from './worldCameras.js';
import { loadWsdotSources } from './wsdot.js';
import {
  loadAustinSourcesFromOpenData,
  loadCaltransSourcesFromOpenData,
  loadTflSourcesFromOpenData,
  loadOntarioSourcesFromOpenData,
  loadFintrafficSourcesFromOpenData,
  loadDriveBcSourcesFromOpenData,
  loadTxdotSourcesFromOpenData,
  loadTallinnSourcesFromCatalog,
  loadTarkteeSourcesFromDatex,
  loadWarendorfSourcesFromCatalog,
  loadNswSourcesFromOpenData,
  loadCalgarySourcesFromOpenData,
  loadCataloniaSourcesFromOpenData,
  loadIcelandSourcesFromOpenData,
  loadHkSourcesFromOpenData,
  loadDelDOTSourcesFromOpenData,
  loadKingCountySourcesFromOpenData,
  loadVegvesenSourcesFromOpenData,
  loadNycSourcesFromOpenData,
  loadTorontoSourcesFromOpenData,
  loadFloridaSourcesFromOpenData,
  loadHoustonSourcesFromOpenData,
  loadA22SourcesFromOpenDataHub,
} from './sources.js';

/** Env kill switch: unset or anything but "0" means enabled. */
const envEnabled = (name) => String(process.env[name] || '1').trim() !== '0';
/** Env opt-in: only "1" enables. For packs whose feed access needs an
 * operator agreement or whose terms are unconfirmed, so an unset flag never
 * reaches the upstream. */
const envOptIn = (name) => String(process.env[name] || '').trim() === '1';

/**
 * Live open-data packs, in merge order. Adding a region is one entry here
 * plus its loader (in sources.js or its own module); the catalog cap is
 * shared across entries round-robin (cap.js), so a new pack never silently
 * evicts an older one.
 * Each pack fails independently (allSettled) and is gated by its own env
 * kill switch, or by an opt-in flag where access needs an agreement or the
 * terms are unconfirmed.
 *
 * Metadata, read by the saved camera lists (listCache.js) and the pack
 * status rows (packStatus.js):
 * - `title`: the name a status row shows; `envToken`: the `CCTV_<TOKEN>_`
 *   prefix of the pack's own settings (part of its list fingerprint);
 * - `flag`: the variable `enabled` reads, `optIn` for the opt-in packs;
 * - `keyEnv`/`keyRequired`: the pack's key variable (a name, never a value);
 * - `reserve`: `'all'` serves every row from slots of its own, `'loader'`
 *   the rows the loader marks with `reservedCount`; both grow the default
 *   cap by exactly those rows, so a key never changes a keyless pack;
 * - `frameOrigins`: image directories saved rows are re-pinned to;
 * - `supersedes`: `{ pack, sourceKind }`, rows of another pack that this
 *   pack serves instead under the same id (supersede.js);
 * - `refreshMs` (default 15 min; for an optional key, only while it is
 *   set), `maxAge` (default 24 h) of a saved list, and `cache: false` for
 *   packs read from files, which are never saved.
 */
const KEYED_LIST = { refreshMs: CCTV_KEYED_LIST_REFRESH_MS };
const LIVE_PACKS = [
  {
    name: 'austin',
    title: 'Austin, Texas',
    envToken: 'AUSTIN',
    enabled: () => true,
    load: loadAustinSourcesFromOpenData,
  },
  {
    name: 'caltrans',
    title: 'California (Caltrans)',
    envToken: 'CALTRANS',
    enabled: () => true,
    load: loadCaltransSourcesFromOpenData,
  },
  {
    name: 'tfl',
    title: 'London (TfL JamCams)',
    envToken: 'TFL',
    flag: 'CCTV_TFL_ENABLED',
    keyEnv: 'TFL_APP_KEY',
    keyRequired: false,
    reserve: 'loader',
    frameOrigins: [TFL_IMAGE_ORIGIN],
    ...KEYED_LIST,
    enabled: () => envEnabled('CCTV_TFL_ENABLED'),
    load: loadTflSourcesFromOpenData,
  },
  {
    name: 'ontario',
    title: 'Ontario 511',
    envToken: 'ONTARIO',
    flag: 'CCTV_ONTARIO_ENABLED',
    keyEnv: 'ONTARIO_511_API_KEY',
    keyRequired: true,
    reserve: 'all',
    frameOrigins: [ONTARIO_511_IMAGE_ORIGIN],
    ...KEYED_LIST,
    enabled: () => envEnabled('CCTV_ONTARIO_ENABLED'),
    load: loadOntarioSourcesFromOpenData,
  },
  {
    name: 'fintraffic',
    title: 'Finland (Fintraffic)',
    envToken: 'FINTRAFFIC',
    flag: 'CCTV_FINTRAFFIC_ENABLED',
    enabled: () => envEnabled('CCTV_FINTRAFFIC_ENABLED'),
    load: loadFintrafficSourcesFromOpenData,
  },
  {
    name: 'drivebc',
    title: 'British Columbia (DriveBC)',
    envToken: 'DRIVEBC',
    flag: 'CCTV_DRIVEBC_ENABLED',
    enabled: () => envEnabled('CCTV_DRIVEBC_ENABLED'),
    load: loadDriveBcSourcesFromOpenData,
  },
  {
    name: 'ottawa',
    title: 'Ottawa',
    envToken: 'OTTAWA',
    flag: 'CCTV_OTTAWA_ENABLED',
    keyEnv: 'OTTAWA_CAMERA_CERTIFICATE',
    keyRequired: true,
    reserve: 'all',
    frameOrigins: [OTTAWA_IMAGE_ORIGIN],
    ...KEYED_LIST,
    enabled: () => envEnabled('CCTV_OTTAWA_ENABLED'),
    load: loadOttawaSourcesFromOpenData,
  },
  {
    name: 'txdot',
    title: 'Texas (TxDOT)',
    envToken: 'TXDOT',
    flag: 'CCTV_TXDOT_ENABLED',
    enabled: () => envEnabled('CCTV_TXDOT_ENABLED'),
    load: loadTxdotSourcesFromOpenData,
  },
  {
    name: 'tallinn',
    title: 'Tallinn',
    envToken: 'TALLINN',
    flag: 'CCTV_TALLINN_ENABLED',
    cache: false,
    enabled: () => envEnabled('CCTV_TALLINN_ENABLED'),
    load: loadTallinnSourcesFromCatalog,
  },
  {
    name: 'tarktee',
    title: 'Estonia (Tarktee)',
    envToken: 'TARKTEE',
    flag: 'CCTV_TARKTEE_ENABLED',
    maxAge: CCTV_LIST_VOLATILE_STALE_MAX_MS,
    enabled: () => envEnabled('CCTV_TARKTEE_ENABLED'),
    load: loadTarkteeSourcesFromDatex,
  },
  {
    name: 'warendorf',
    title: 'Warendorf',
    envToken: 'WARENDORF',
    flag: 'CCTV_WARENDORF_ENABLED',
    cache: false,
    enabled: () => envEnabled('CCTV_WARENDORF_ENABLED'),
    load: loadWarendorfSourcesFromCatalog,
  },
  {
    name: 'nsw',
    title: 'New South Wales',
    envToken: 'NSW',
    flag: 'CCTV_NSW_ENABLED',
    enabled: () => envEnabled('CCTV_NSW_ENABLED'),
    load: loadNswSourcesFromOpenData,
  },
  {
    name: 'calgary',
    title: 'Calgary',
    envToken: 'CALGARY',
    flag: 'CCTV_CALGARY_ENABLED',
    enabled: () => envEnabled('CCTV_CALGARY_ENABLED'),
    load: loadCalgarySourcesFromOpenData,
  },
  {
    name: 'catalonia',
    title: 'Catalonia',
    envToken: 'CATALONIA',
    flag: 'CCTV_CATALONIA_ENABLED',
    enabled: () => envEnabled('CCTV_CATALONIA_ENABLED'),
    load: loadCataloniaSourcesFromOpenData,
  },
  {
    name: 'iceland',
    title: 'Iceland',
    envToken: 'ICELAND',
    flag: 'CCTV_ICELAND_ENABLED',
    enabled: () => envEnabled('CCTV_ICELAND_ENABLED'),
    load: loadIcelandSourcesFromOpenData,
  },
  {
    name: 'hk',
    title: 'Hong Kong',
    envToken: 'HK',
    flag: 'CCTV_HK_ENABLED',
    enabled: () => envEnabled('CCTV_HK_ENABLED'),
    load: loadHkSourcesFromOpenData,
  },
  {
    name: 'deldot',
    title: 'Delaware (DelDOT)',
    envToken: 'DELDOT',
    flag: 'CCTV_DELDOT_ENABLED',
    enabled: () => envEnabled('CCTV_DELDOT_ENABLED'),
    load: loadDelDOTSourcesFromOpenData,
  },
  {
    name: 'kingcounty',
    title: 'King County, Washington',
    envToken: 'KINGCOUNTY',
    flag: 'CCTV_KINGCOUNTY_ENABLED',
    enabled: () => envEnabled('CCTV_KINGCOUNTY_ENABLED'),
    load: loadKingCountySourcesFromOpenData,
  },
  {
    // With WSDOT_API_KEY: the documented Traveler API plus the public layer;
    // without it, exactly the public layer's nearest cameras (wsdot.js).
    name: 'wsdot',
    title: 'Washington State (WSDOT)',
    envToken: 'WSDOT',
    flag: 'CCTV_WSDOT_ENABLED',
    keyEnv: 'WSDOT_API_KEY',
    keyRequired: false,
    reserve: 'loader',
    frameOrigins: [WSDOT_IMAGE_ORIGIN],
    ...KEYED_LIST,
    enabled: () => envEnabled('CCTV_WSDOT_ENABLED'),
    load: loadWsdotSources,
  },
  {
    name: 'vegvesen',
    title: 'Norway (Statens vegvesen)',
    envToken: 'VEGVESEN',
    flag: 'CCTV_VEGVESEN_ENABLED',
    enabled: () => envEnabled('CCTV_VEGVESEN_ENABLED'),
    load: loadVegvesenSourcesFromOpenData,
  },
  {
    // NYC DOT requires a data-sharing agreement for this feed, so the pack is
    // off unless the operator opts in (see DATA_SOURCES.md).
    name: 'nyc',
    title: 'New York City',
    envToken: 'NYC',
    flag: 'CCTV_NYC_ENABLED',
    optIn: true,
    enabled: () => envOptIn('CCTV_NYC_ENABLED'),
    load: loadNycSourcesFromOpenData,
  },
  {
    name: 'toronto',
    title: 'Toronto',
    envToken: 'TORONTO',
    flag: 'CCTV_TORONTO_ENABLED',
    enabled: () => envEnabled('CCTV_TORONTO_ENABLED'),
    load: loadTorontoSourcesFromOpenData,
  },
  {
    // Opt-in until the Via Lietuva open-data terms are confirmed to cover the
    // camera photos (see DATA_SOURCES.md).
    name: 'lithuania',
    title: 'Lithuania',
    envToken: 'LITHUANIA',
    flag: 'CCTV_LITHUANIA_ENABLED',
    optIn: true,
    enabled: () => envOptIn('CCTV_LITHUANIA_ENABLED'),
    load: loadLithuaniaSources,
  },
  {
    // FL511's terms limit its content to individual, personal use (other use
    // needs FDOT's written consent), so the pack is off unless the operator
    // opts in (see DATA_SOURCES.md).
    name: 'florida',
    title: 'Florida (FL511)',
    envToken: 'FLORIDA',
    flag: 'CCTV_FLORIDA_ENABLED',
    optIn: true,
    maxAge: CCTV_LIST_VOLATILE_STALE_MAX_MS,
    enabled: () => envOptIn('CCTV_FLORIDA_ENABLED'),
    load: loadFloridaSourcesFromOpenData,
  },
  {
    name: 'taiwan',
    title: 'Taiwan',
    envToken: 'TAIWAN',
    flag: 'CCTV_TAIWAN_ENABLED',
    enabled: () => envEnabled('CCTV_TAIWAN_ENABLED'),
    load: loadTaiwanSources,
  },
  {
    name: 'houston',
    title: 'Houston',
    envToken: 'HOUSTON',
    flag: 'CCTV_HOUSTON_ENABLED',
    optIn: true,
    enabled: () => envOptIn('CCTV_HOUSTON_ENABLED'),
    load: loadHoustonSourcesFromOpenData,
  },
  {
    name: 'quebec',
    title: 'Québec',
    envToken: 'QUEBEC',
    flag: 'CCTV_QUEBEC_ENABLED',
    cache: false,
    enabled: () => envEnabled('CCTV_QUEBEC_ENABLED'),
    load: loadQuebecSources,
    reservedCount: QUEBEC_CAMERA_SOURCE_COUNT,
  },
  {
    name: 'world-cameras',
    title: 'Oregon and Japan (World)',
    envToken: 'WORLD_CAMERAS',
    flag: 'CCTV_WORLD_CAMERAS_ENABLED',
    cache: false,
    enabled: () => envEnabled('CCTV_WORLD_CAMERAS_ENABLED'),
    load: loadWorldCameraSources,
    reservedCount: WORLD_CCTV_SOURCE_COUNT,
  },
  {
    name: 'a22',
    title: 'Brenner motorway (A22)',
    envToken: 'A22',
    flag: 'CCTV_A22_ENABLED',
    enabled: () => envEnabled('CCTV_A22_ENABLED'),
    load: loadA22SourcesFromOpenDataHub,
  },
  {
    // Appended last so the round-robin order, the fits-all order and the
    // first camera of every existing catalog stay as they were.
    name: 'ohio',
    title: 'Ohio (OHGO)',
    envToken: 'OHIO',
    flag: 'CCTV_OHIO_ENABLED',
    keyEnv: 'OHGO_API_KEY',
    keyRequired: true,
    reserve: 'all',
    frameOrigins: [OHGO_IMAGE_ORIGIN],
    ...KEYED_LIST,
    enabled: () => envEnabled('CCTV_OHIO_ENABLED'),
    load: loadOhgoSources,
  },
  ...STATE_PACKS,
];
/**
 * Load CCTV sources from a local JSON file (CCTV_SOURCES_FILE env or default).
 *
 * @returns {Array<object>} Array of raw source objects, or [] on error.
 */
function loadSourcesFromFile(sourceRoot) {
  const sourceFile = process.env.CCTV_SOURCES_FILE || DEFAULT_CCTV_SOURCE_FILE;
  const resolved = path.isAbsolute(sourceFile)
    ? sourceFile
    : path.resolve(sourceRoot, sourceFile);
  try {
    if (!fs.existsSync(resolved)) return [];
    const raw = fs.readFileSync(resolved, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn(
      '[CCTV] failed to read source file:',
      resolved,
      error?.message || error,
    );
    return [];
  }
}

/**
 * Load CCTV sources from the CCTV_SOURCES_JSON env variable (inline JSON).
 *
 * @returns {Array<object>} Array of raw source objects, or [] if unset/invalid.
 */
function loadSourcesFromEnv() {
  const raw = process.env.CCTV_SOURCES_JSON;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const positiveOr = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? value : fallback;
/**
 * How long a saved list of `pack` is reused without asking its provider. A
 * pack whose key is optional and not set (London, Washington without their
 * keys) serves its keyless list, refreshed every CCTV_SOURCE_CACHE_MS as
 * before the keyed packs; its own `refreshMs` applies while the key is set.
 */
const refreshMsOf = (pack) =>
  pack.keyEnv && !pack.keyRequired && !keyIsSet(pack)
    ? CCTV_SOURCE_CACHE_MS
    : positiveOr(pack.refreshMs, CCTV_SOURCE_CACHE_MS);
/** Oldest saved list of `pack` that may still be served. */
const maxAgeOf = (pack) => positiveOr(pack.maxAge, CCTV_LIST_STALE_MAX_MS);
const keyIsSet = (pack) =>
  Boolean(pack.keyEnv) && String(process.env[pack.keyEnv] ?? '').trim() !== '';
/** A required key variable is unset or blank. */
const keyMissing = (pack) =>
  Boolean(pack.keyEnv && pack.keyRequired) && !keyIsSet(pack);
/** Key values the saved lists must never contain (8 characters or more). */
const secretValues = () =>
  CCTV_SECRET_ENV_NAMES.map((name) =>
    String(process.env[name] ?? '').trim(),
  ).filter((value) => value.length >= 8);

/** `pack.enabled()`, with a throwing switch read as off. */
function packEnabled(pack) {
  try {
    return Boolean(pack.enabled());
  } catch {
    return false;
  }
}

/** Reserved rows of one pack's result for allocateSourceCap. */
function reservedCountOf(pack, items) {
  if (pack.reserve === 'all') return Number.MAX_SAFE_INTEGER;
  if (pack.reserve === 'loader')
    return Math.max(0, Math.floor(Number(items?.reservedCount) || 0));
  return pack.reservedCount;
}

/**
 * Create an independent catalog rooted in the consuming application.
 *
 * @param {object} [options]
 * @param {string} [options.sourceRoot=process.cwd()]
 * @param {string|null} [options.cacheDir=null] - Absolute directory for the
 *   saved camera lists and request budgets, or null for memory only.
 * @param {object} [options.budgets] - Request budgets (rateBudget.js); by
 *   default the camera budgets on `cacheDir`.
 * @param {Array<object>} [options.livePacks] - Test seam: the pack table.
 * @param {number} [options.bootstrapPatienceMs] - Test seam: the start-up
 *   wait for a pack that was slow and empty twice in a row; 0 switches it off,
 *   and with it the held start of a short-lived saved list (runPack).
 */
export function createCctvCatalog({
  sourceRoot = process.cwd(),
  cacheDir = null,
  budgets = createRateBudgets({ budgets: CCTV_RATE_BUDGETS, dir: cacheDir }),
  livePacks = LIVE_PACKS,
  bootstrapPatienceMs = CCTV_BOOTSTRAP_PATIENCE_MS,
} = {}) {
  /** @type {Array<object>} Cached merged + normalized CCTV source list. */
  let _cctvSourceCache = [];
  /** @type {number} Epoch-ms when the source cache was last refreshed. */
  let _cctvSourceCacheAt = 0;
  /** @type {Promise<Array<object>>|null} In-flight refresh, shared by concurrent
   * callers so a post-TTL burst launches ONE refetch, not one per request. */
  let _cctvSourceInflight = null;
  /** @type {WeakMap<Array<object>, Array<{pack: string, available: number, served: number}>>}
   * Packs that serve fewer cameras than they offer, keyed by the source list
   * they describe, so a request served the old list during a background
   * refresh never pairs it with the new list's trim notes. */
  const _cctvTrimmedPacks = new WeakMap();
  /** Pack status rows and catalog facts, keyed by the list they describe, like the trim notes. */
  const _cctvPackStatus = new WeakMap();
  const _cctvCatalogInfo = new WeakMap();
  /** The names of the packs whose pictures are held, keyed by the list they describe. */
  const _cctvPicturesHeld = new WeakMap();
  /**
   * Saved row lists served at start with their pictures held (runPack) ->
   * the time they were downloaded. An assembly that uses one of these very
   * arrays marks its pack, so the mark follows the rows, never a flag read
   * at another moment.
   */
  const heldRows = new WeakMap();

  const lists = createPackListCache({ dir: cacheDir, secrets: secretValues });
  /** pack name -> the rows it contributed to the last assembly. */
  const results = new Map();
  /** pack name -> { kind, lastError, pendingRefresh, source } of its last run. */
  const records = new Map();
  /** pack name -> epoch ms the last loader call started / last succeeded. */
  const attemptedAt = new Map();
  const refreshedAt = new Map();
  /** pack name -> the loader call in progress ({ promise, settled }). */
  const running = new Map();
  /** pack name -> when a follow-up assembly should run it again. */
  const reloadSoon = new Map();
  /** pack name -> consecutive request-budget refusals. */
  const refusals = new Map();
  let bootstrapped = false;
  let followUpAt = 0;
  let followUpTimer = null;
  let lateLoads = 0;
  let disposed = false;
  let lastCapLine = '';
  let lastSlotsLine = '';

  const setResult = (name, rows, record) => {
    results.set(name, rows);
    records.set(name, record);
    return rows;
  };

  /** A saved entry with rows that is young enough to serve. */
  const usable = (pack, entry, now) =>
    Boolean(entry) &&
    Array.isArray(entry.sources) &&
    entry.sources.length > 0 &&
    Number.isFinite(entry.fetchedAt) &&
    now - entry.fetchedAt <= maxAgeOf(pack);

  /**
   * A saved entry with rows of a pack with a shortened maximum age (its
   * picture addresses are copied verbatim and may rotate: Tarktee, Florida),
   * past that age but not past CCTV_LIST_STALE_MAX_MS. Off with patience 0.
   */
  const heldStart = (pack, entry, now) =>
    bootstrapPatienceMs > 0 &&
    maxAgeOf(pack) < CCTV_LIST_STALE_MAX_MS &&
    Boolean(entry) &&
    Array.isArray(entry.sources) &&
    entry.sources.length > 0 &&
    Number.isFinite(entry.fetchedAt) &&
    now - entry.fetchedAt > maxAgeOf(pack) &&
    now - entry.fetchedAt <= CCTV_LIST_STALE_MAX_MS;

  function armFollowUp() {
    if (disposed || followUpAt === 0 || _cctvSourceInflight) return;
    clearTimeout(followUpTimer);
    followUpTimer = setTimeout(
      () => {
        followUpTimer = null;
        if (disposed) return;
        // Node timers can fire a millisecond before Date.now() says they are
        // due; getCctvSources() would then see nothing due and nobody would
        // arm the timer again. Wait the rest instead.
        if (followUpAt !== 0 && Date.now() < followUpAt) {
          armFollowUp();
          return;
        }
        serveCatalog({ fromTimer: true }).catch(() => {});
      },
      Math.max(0, followUpAt - Date.now()),
    );
    followUpTimer.unref?.();
  }

  function scheduleFollowUp(delayMs) {
    if (disposed) return;
    followUpAt = Math.min(followUpAt || Infinity, Date.now() + delayMs);
    armFollowUp();
  }

  /**
   * One loader call for `pack`, single-flight per pack. It stores the pack's
   * rows and record itself, so a start that stopped waiting for it (the short
   * wait) only needs a follow-up assembly to show the result.
   */
  function loadPack(pack, fingerprint, entry) {
    const known = running.get(pack.name);
    if (known) return known;
    const startedAt = Date.now();
    const held = usable(pack, entry, startedAt) ? entry.sources : null;
    const previous = held
      ? {
          count: held.length,
          ageMs: startedAt - entry.fetchedAt,
          via: held.via ?? null,
        }
      : null;
    const origins = { frameOrigins: pack.frameOrigins };
    attemptedAt.set(pack.name, startedAt);
    const job = { settled: false, promise: null };
    job.promise = Promise.resolve()
      .then(() => pack.load({ sourceRoot, budgets, previous }))
      .catch(() => packFailure('exception'))
      .then(async (items) => {
        const slow = Date.now() - startedAt >= CCTV_BOOTSTRAP_PATIENCE_MS;
        const failed =
          !Array.isArray(items) ||
          Boolean(items.loadError) ||
          (items.length === 0 && held !== null);
        let rows;
        let record;
        if (!failed && items.length > 0) {
          await lists
            .saveSuccess(pack.name, fingerprint, items)
            .catch(() => null);
          refusals.delete(pack.name);
          refreshedAt.set(pack.name, Date.now());
          rows = items;
          record = {
            kind: 'fresh',
            lastError: items.warning ?? null,
            pendingRefresh: false,
            source: 'live',
          };
        } else if (!failed) {
          await lists
            .saveFailure(pack.name, fingerprint, 'empty', { slow, ...origins })
            .catch(() => null);
          rows = [];
          record = {
            kind: 'empty',
            lastError: 'empty',
            pendingRefresh: false,
            source: null,
          };
        } else {
          const reason = items?.loadError
            ? String(items.loadError)
            : Array.isArray(items)
              ? 'empty'
              : 'exception';
          const limited = reason === 'rate-limited';
          await lists
            .saveFailure(pack.name, fingerprint, reason, {
              slow: !limited && slow,
              ...origins,
            })
            .catch(() => null);
          let pending = false;
          if (limited) {
            const tries = (refusals.get(pack.name) ?? 0) + 1;
            refusals.set(pack.name, tries);
            if (tries <= CCTV_FOLLOW_UP_MAX_TRIES) {
              const delay = Math.max(
                250,
                Math.min(120_000, (Number(items.retryAfterMs) || 0) + 250),
              );
              reloadSoon.set(pack.name, Date.now() + delay);
              scheduleFollowUp(delay);
              pending = true;
            }
          } else refusals.delete(pack.name);
          rows = held ?? [];
          record = held
            ? {
                kind: 'stale',
                lastError: reason,
                pendingRefresh: pending,
                source: 'saved',
              }
            : {
                kind: pending ? 'loading' : 'failed',
                lastError: reason,
                pendingRefresh: pending,
                source: null,
              };
        }
        setResult(pack.name, rows, record);
        job.settled = true;
        return rows;
      })
      .finally(() => {
        if (running.get(pack.name) === job) running.delete(pack.name);
      });
    running.set(pack.name, job);
    return job;
  }

  /** One pack's rows for an assembly (saved, loaded, or nothing), with its record. */
  async function runPack(pack, { bootstrap }) {
    const name = pack.name;
    if (!packEnabled(pack)) {
      lists.forget(name);
      return setResult(name, [], { kind: 'off' });
    }
    if (keyMissing(pack)) {
      // The loader logs the one "key not set" note and makes no request.
      try {
        await pack.load({ sourceRoot, budgets, previous: null });
      } catch {
        /* nothing to serve either way */
      }
      lists.forget(name);
      return setResult(name, [], { kind: 'key-missing' });
    }
    if (pack.cache === false) {
      attemptedAt.set(name, Date.now());
      let items;
      try {
        items = await pack.load({ sourceRoot, budgets, previous: null });
      } catch {
        items = packFailure('exception');
      }
      const rows = Array.isArray(items) ? items : [];
      if (rows.length > 0 && !items.loadError)
        refreshedAt.set(name, Date.now());
      return setResult(name, items?.loadError ? [] : rows, {
        kind: items?.loadError ? 'failed' : rows.length > 0 ? 'fresh' : 'empty',
        lastError: items?.loadError ?? null,
        pendingRefresh: false,
        source: 'file',
      });
    }

    const fingerprint = packFingerprint(pack);
    const entry = await lists
      .load(name, fingerprint, { frameOrigins: pack.frameOrigins })
      .catch(() => null);
    const now = Date.now();
    const isUsable = usable(pack, entry, now);
    const age = isUsable ? now - entry.fetchedAt : Infinity;
    const fresh =
      isUsable &&
      age <
        Math.min(
          refreshMsOf(pack),
          positiveOr(entry.sources.refreshMs, Infinity),
        );
    const savedSource = entry?.origin === 'disk' ? 'saved' : 'live';
    if (fresh) {
      refreshedAt.set(name, entry.fetchedAt);
      return setResult(name, entry.sources, {
        kind: 'fresh',
        lastError: entry.sources.warning ?? null,
        pendingRefresh: false,
        source: savedSource,
      });
    }
    if (bootstrap && isUsable) {
      refreshedAt.set(name, entry.fetchedAt);
      reloadSoon.set(name, now);
      scheduleFollowUp(0);
      return setResult(name, entry.sources, {
        kind: 'stale',
        lastError: entry.failReason ?? entry.sources.warning ?? null,
        pendingRefresh: true,
        source: savedSource,
      });
    }
    // After a break: a short-lived list too old for its picture addresses
    // keeps its places in the first list at once, like a saved list being
    // refreshed, and the follow-up assembly downloads it once, as any start
    // did; until then the picture route asks nobody for its cameras
    // (picturesHeld). Nothing is written; a failed download serves nothing
    // of it (loadPack treats the entry as not usable), as before.
    if (bootstrap && heldStart(pack, entry, now)) {
      heldRows.set(entry.sources, entry.fetchedAt);
      reloadSoon.set(name, now);
      scheduleFollowUp(0);
      return setResult(name, entry.sources, {
        kind: 'stale',
        lastError: entry.failReason ?? entry.sources.warning ?? null,
        pendingRefresh: true,
        source: savedSource,
      });
    }

    const job = loadPack(pack, fingerprint, entry);
    const shortWait =
      bootstrap &&
      bootstrapPatienceMs > 0 &&
      Boolean(entry) &&
      entry.slowFails >= CCTV_BOOTSTRAP_SLOW_FAILS &&
      Number.isFinite(entry.failedAt) &&
      now - entry.failedAt < CCTV_LIST_NEGATIVE_MS;
    if (!shortWait) return job.promise;

    let timer;
    const won = await Promise.race([
      job.promise.then(
        (rows) => ({ rows }),
        () => ({ rows: [] }),
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), bootstrapPatienceMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (won) return won.rows;
    if (job.settled) return results.get(name) ?? [];
    lateLoads += 1;
    console.log(
      `[CCTV] ${name} is slow to answer; starting without it and adding its cameras when it loads`,
    );
    job.promise
      .catch(() => {})
      .finally(() => {
        lateLoads -= 1;
        if (!disposed) scheduleFollowUp(0);
      });
    return setResult(name, [], {
      kind: 'loading',
      lastError: null,
      pendingRefresh: true,
      source: null,
    });
  }

  /**
   * Assemble and cache the merged CCTV source list.
   *
   * Merges every source pack (live open-data packs, local file, env
   * variable), deduplicates by ID, shares the catalog cap fairly across
   * packs, and caches for CCTV_SOURCE_CACHE_MS. Past that, the cached list is
   * returned while a background refresh replaces it; only a first load waits.
   * A follow-up assembly (a pack served from its saved list at start, a pack
   * that finished loading late, a pack its request budget refused) runs
   * between regular refreshes and never makes a request wait.
   *
   * @returns {Promise<Array<object>>} Deduplicated, capped source list.
   */
  async function getCctvSources() {
    return serveCatalog();
  }

  /**
   * getCctvSources() with the caller's kind. The follow-up timer passes
   * `fromTimer`: when the last assembly came back empty less than a TTL ago,
   * its call is a follow-up assembly (only the packs that asked), not the
   * full refresh an empty catalog gives a request, so a pack that failed
   * seconds ago is not called again (spec T8, "a follow-up never reruns a
   * pack that just failed"). A request still refreshes every pack (A8).
   */
  async function serveCatalog({ fromTimer = false } = {}) {
    const now = Date.now();
    const assembledRecently =
      _cctvSourceCacheAt > 0 &&
      now - _cctvSourceCacheAt <= CCTV_SOURCE_CACHE_MS;
    const emptyFollowUp =
      fromTimer && _cctvSourceCache.length === 0 && assembledRecently;
    const expired =
      !emptyFollowUp && !(_cctvSourceCache.length && assembledRecently);
    const followUpDue = !disposed && followUpAt !== 0 && now >= followUpAt;
    if (!expired && !followUpDue) return _cctvSourceCache;
    // Single-flight: a burst of requests arriving past the TTL shares ONE refresh
    // instead of each launching the full multi-provider refetch. The `.finally`
    // clears the ref so the next post-TTL cycle starts fresh.
    if (!_cctvSourceInflight) {
      let only = null;
      if (expired) {
        reloadSoon.clear();
        followUpAt = 0;
      } else {
        only = new Set();
        let next = 0;
        for (const [name, due] of reloadSoon) {
          if (due <= now) {
            only.add(name);
            reloadSoon.delete(name);
          } else next = next ? Math.min(next, due) : due;
        }
        followUpAt = next;
      }
      clearTimeout(followUpTimer);
      followUpTimer = null;
      _cctvSourceInflight = refreshCctvSources({ only }).finally(() => {
        _cctvSourceInflight = null;
        armFollowUp();
      });
      // A background refresh has no caller waiting on it: report its failure
      // here, once per refresh rather than once per request it serves. Keep
      // the old catalog for another TTL, as an empty refresh does, so a refresh
      // that keeps failing is retried once per TTL, not back to back.
      if (_cctvSourceCache.length) {
        _cctvSourceInflight.catch((error) => {
          _cctvSourceCacheAt = Date.now();
          console.warn(
            '[CCTV] background catalog refresh failed; serving',
            _cctvSourceCache.length,
            'cameras from the last catalog:',
            error?.message || error,
          );
        });
      }
    }
    // With a catalog in hand, answer with it while the refresh runs: the
    // refresh lasts as long as the slowest pack (Tarktee's DATEX feeds take up
    // to its 30 s timeout), and every /api/cctv request would otherwise wait
    // for it. Only the first load, with nothing to serve yet, waits.
    return _cctvSourceCache.length ? _cctvSourceCache : _cctvSourceInflight;
  }

  /**
   * Assemble and cache the merged CCTV source list from file/env + live packs.
   * Always resolves (loaders self-catch to []); on a fully-empty refresh with a
   * good prior catalog it serves stale rather than blanking the CCTV layer.
   *
   * @param {{only: Set<string>|null}} options - For a follow-up assembly, the
   *   packs to run again; every other pack contributes what it did last time.
   * @returns {Promise<Array<object>>} Deduplicated, capped source list.
   */
  async function refreshCctvSources({ only = null } = {}) {
    const fromFile = loadSourcesFromFile(sourceRoot);
    const fromEnv = loadSourcesFromEnv();

    const forceAustin =
      String(process.env.CCTV_FORCE_AUSTIN || '').trim() === '1';
    const preferAustin =
      String(process.env.CCTV_PREFER_AUSTIN || '1').trim() !== '0';
    // Live open-data packs load unless a file/env pack is configured and live
    // packs aren't forced — the same gate that governed the Austin-only fetch
    // now governs every entry in LIVE_PACKS.
    const needsLiveSources =
      forceAustin || (fromFile.length + fromEnv.length === 0 && preferAustin);
    const bootstrap = needsLiveSources && !bootstrapped;
    if (needsLiveSources) bootstrapped = true;
    const liveResults = needsLiveSources
      ? await Promise.allSettled(
          // Invoked inside the promise so a loader that throws synchronously
          // (a file-based pack on a malformed row) is isolated like any other
          // failed pack instead of rejecting the whole refresh.
          livePacks.map((pack) =>
            Promise.resolve().then(() =>
              only && !only.has(pack.name) && packEnabled(pack)
                ? (results.get(pack.name) ?? [])
                : runPack(pack, { bootstrap }),
            ),
          ),
        )
      : [];
    // The download time of each pack whose rows in this assembly are a
    // saved list served with its pictures held (runPack), else undefined.
    const heldAt = livePacks.map((pack, index) =>
      liveResults[index]?.status === 'fulfilled'
        ? heldRows.get(liveResults[index].value)
        : undefined,
    );
    const picturesHeld = new Set(
      livePacks
        .filter((pack, index) => heldAt[index] !== undefined)
        .map((pack) => pack.name),
    );
    // Live packs first so file/env overrides win on duplicate IDs; each pack
    // keeps its own priority order and the catalog cap is shared fairly.
    const normalizePack = (
      name,
      items,
      reservedCount = 0,
      growsCap = false,
    ) => {
      const list = Array.isArray(items) ? items : [];
      return {
        name,
        sources: list
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({ ...normalizeSourceItem(item), pack: name }))
          .filter((item) => item.id),
        available: Number.isFinite(list.available)
          ? list.available
          : list.length,
        region: list.region ?? null,
        reservedCount,
        growsCap,
      };
    };
    const offered = [
      ...livePacks.map((pack, index) => {
        let items = [];
        if (liveResults[index]?.status === 'fulfilled')
          items = liveResults[index].value;
        else if (liveResults[index])
          setResult(pack.name, [], {
            kind: 'failed',
            lastError: 'exception',
            pendingRefresh: false,
            source: null,
          });
        return normalizePack(
          pack.name,
          items,
          reservedCountOf(pack, items),
          pack.reserve === 'all' || pack.reserve === 'loader',
        );
      }),
      normalizePack('file', fromFile),
      normalizePack('env', fromEnv),
    ];
    // Keyed packs over the limit give way in priority order before the cap is
    // resolved, so the cap grows by exactly what they are served and keyless
    // packs keep their cameras. An explicit CCTV_MAX_SOURCES is the total: no thinning.
    const explicitCap = isExplicitCatalogCap(process.env.CCTV_MAX_SOURCES);
    const slots = thinKeyedPacks(offered, {
      ceiling: explicitCap ? Infinity : CCTV_KEYED_SLOTS_CEILING,
      exempt: supersedeTwins(livePacks, offered),
    });
    // The World pack gives up the saved Oregon cameras that the Oregon pack
    // serves in this assembly, and only those.
    const deduped = applySupersedes(livePacks, slots.packs);
    const packs = deduped.packs;
    const maxCount = resolveCatalogCap(process.env.CCTV_MAX_SOURCES, {
      extraSlots: countGrowingReservedSlots(packs),
      freedSlots: deduped.freed,
    });
    const allocation = allocateSourceCap(packs, maxCount);
    // Shipped ground heights (src/data/local_data/cctv_ground_heights/, produced by
    // scripts/precompute-cctv-heights.mjs) ride along on the served source so
    // the client can place a camera and its monitor plane with zero sampling.
    const capped = joinGroundHeights(
      allocation.sources,
      loadGroundHeights(sourceRoot),
    );
    const trimmed = allocation.packs.filter((pack) => pack.kept < pack.offered);
    // Each pack's own nearest-first cap and the shared catalog cap both trim.
    const trimmedPacks = packs
      .map((pack, index) => ({
        pack: pack.name,
        available: Math.max(pack.available, allocation.packs[index].offered),
        served: allocation.packs[index].kept,
        // Where the pack's cameras are, including those not served.
        region: pack.region ?? cameraRegion(pack.sources),
      }))
      .filter((pack) => pack.served < pack.available);
    if (trimmed.length) {
      const detail = trimmed
        .map((pack) => `${pack.name} ${pack.kept}/${pack.offered}`)
        .join(', ');
      const capLine = `[CCTV] source catalog exceeds cap ${maxCount}; shared round-robin across packs (${detail}). Raise CCTV_MAX_SOURCES or lower a per-pack cap to change the mix.`;
      // Information, not a warning: a default install offers more cameras
      // than the cap on every refresh. A follow-up repeats it only when it
      // changed.
      if (only === null || capLine !== lastCapLine) {
        console.log(capLine);
        lastCapLine = capLine;
      }
    }
    // Information: the keyed packs want more places than the keyed slots
    // hold, and the later packs gave way. Printed when the figures change.
    if (slots.thinned.length > 0) {
      const detail = slots.thinned
        .map((t) => `${t.pack} ${t.kept}/${t.wanted}`)
        .join(', ');
      const slotsLine = `[CCTV] keyed camera slots full: showing ${slots.served} of ${slots.wanted} keyed cameras, earlier packs first (${detail}). Raise CCTV_KEYED_SLOTS_CEILING in server/providers/cctv/constants.js to show more.`;
      if (slotsLine !== lastSlotsLine) {
        console.log(slotsLine);
        lastSlotsLine = slotsLine;
      }
    } else lastSlotsLine = '';
    // One status row per pack, built with this list (packStatus.js).
    const packStatus = livePacks.map((pack, index) => {
      const enabled = packEnabled(pack);
      const active = needsLiveSources && enabled && !keyMissing(pack);
      const record = active ? records.get(pack.name) : null;
      return buildPackStatus({
        pack,
        enabled,
        env: process.env,
        liveSources: needsLiveSources,
        outcome: record ?? { kind: 'loading', lastError: null },
        // A held list shows its download time, as a saved list being
        // refreshed does; after a failed download nothing of it is left.
        lastRefreshAt: active
          ? (heldAt[index] ?? refreshedAt.get(pack.name) ?? null)
          : null,
        lastAttemptAt: active ? (attemptedAt.get(pack.name) ?? null) : null,
        source: record?.source ?? null,
        count: allocation.packs[index].kept,
        available: Math.max(
          packs[index].available,
          allocation.packs[index].offered,
        ),
        slotsFull: slots.thinned.some((t) => t.pack === pack.name),
      });
    });
    if (capped.length > 0 || _cctvSourceCache.length === 0) {
      _cctvSourceCache = capped;
      _cctvTrimmedPacks.set(capped, trimmedPacks);
      _cctvPackStatus.set(capped, packStatus);
      _cctvPicturesHeld.set(capped, picturesHeld);
      _cctvCatalogInfo.set(capped, {
        cap: maxCount,
        liveSources: needsLiveSources,
        generatedAt: Date.now(),
        ttlMs: CCTV_SOURCE_CACHE_MS,
        // The keyed-slot limit is not in force under an explicit total.
        keyedSlots: explicitCap
          ? {
              limit: null,
              wanted: slots.wanted,
              served: null,
              thinned: [],
            }
          : {
              limit: CCTV_KEYED_SLOTS_CEILING,
              wanted: slots.wanted,
              served: slots.served,
              thinned: slots.thinned,
            },
      });
    } else {
      // Every source came back empty (all live packs timed out / upstream outage)
      // but a good catalog is already cached — serve it stale rather than blanking
      // every CCTV route. Advancing the timestamp waits one TTL before retrying,
      // which (with single-flight) bounds load on a persistently-down upstream.
      console.warn(
        `[CCTV] source refresh returned empty; serving ${_cctvSourceCache.length} stale cameras`,
      );
    }
    _cctvSourceCacheAt = Date.now();
    return _cctvSourceCache;
  }

  /** Packs serving fewer cameras than they offer in `sources` (by default the
   * current catalog). Pass the list a request was served to keep the two in
   * step while a background refresh swaps the catalog. */
  getCctvSources.trimmedPacks = (sources = _cctvSourceCache) =>
    _cctvTrimmedPacks.get(sources) ?? [];
  /** The pack status rows built with `sources` ([] for a list this catalog did not build). */
  getCctvSources.packStatus = (sources = _cctvSourceCache) =>
    _cctvPackStatus.get(sources) ?? [];
  /**
   * The packs whose cameras in `sources` come from a saved list too old for
   * their picture addresses (empty for a list this catalog did not build):
   * the picture route asks nobody for those cameras.
   */
  getCctvSources.picturesHeld = (sources = _cctvSourceCache) =>
    new Set(_cctvPicturesHeld.get(sources));
  /** Cap, live-pack gate, assembly time and TTL of `sources`, and whether a newer list may follow. */
  getCctvSources.catalogInfo = (sources = _cctvSourceCache) => {
    const info = _cctvCatalogInfo.get(sources) ?? {
      cap: resolveCatalogCap(process.env.CCTV_MAX_SOURCES),
      liveSources: false,
      generatedAt: 0,
      ttlMs: CCTV_SOURCE_CACHE_MS,
      keyedSlots: {
        limit: CCTV_KEYED_SLOTS_CEILING,
        wanted: 0,
        served: 0,
        thinned: [],
      },
    };
    return {
      ...info,
      refreshing:
        _cctvSourceInflight !== null || followUpAt !== 0 || lateLoads > 0,
    };
  };
  getCctvSources.budgets = budgets;
  /** Stop scheduling: an instance a restart replaced makes no further follow-up. */
  getCctvSources.dispose = () => {
    disposed = true;
    followUpAt = 0;
    clearTimeout(followUpTimer);
    followUpTimer = null;
  };
  /** Resolves once the saved camera lists' file writes have ended (a close awaits it). */
  getCctvSources.settled = () => lists.settled();
  return getCctvSources;
}
