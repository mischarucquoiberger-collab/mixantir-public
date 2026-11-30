/**
 * The state camera packs of the pack table (catalog.js LIVE_PACKS),
 * appended after Ohio: the seven 511 sites (state511Sites.js, one loader in
 * state511.js) and Oregon (TripCheck, oregon.js).
 *
 * Every pack needs its key and makes no request without it; its status row
 * then reads "Key not set: add <NAME> to .env". `CCTV_<TOKEN>_ENABLED=0`
 * switches a pack off. Each pack serves every row from slots of its own
 * (`reserve: 'all'`), so a key never changes which cameras a keyless pack
 * shows; when the keyed slots run out, packs later in
 * CCTV_KEYED_SLOT_PRIORITY give way (cap.js thinKeyedPacks).
 */
import {
  CCTV_KEYED_LIST_REFRESH_MS,
  ODOT_LIST_REFRESH_MS,
  ODOT_LIST_STALE_MAX_MS,
  TRIPCHECK_IMAGE_ORIGIN,
} from './constants.js';
import { loadOregonSources } from './oregon.js';
import { loadState511Sources } from './state511.js';
import { STATE_511_SITES } from './state511Sites.js';

/** Env kill switch: unset or anything but "0" means enabled. */
const envEnabled = (name) => String(process.env[name] || '1').trim() !== '0';

/** The state packs, appended to the pack table after Ohio. */
export const STATE_PACKS = [
  ...STATE_511_SITES.map((site) => ({
    name: site.pack,
    title: site.title,
    envToken: site.envToken,
    flag: `CCTV_${site.envToken}_ENABLED`,
    keyEnv: site.keyEnv,
    keyRequired: true,
    reserve: 'all',
    frameOrigins: [site.imageOrigin],
    refreshMs: CCTV_KEYED_LIST_REFRESH_MS,
    enabled: () => envEnabled(`CCTV_${site.envToken}_ENABLED`),
    load: (options) => loadState511Sources(site, options),
  })),
  {
    // With ODOT_TRIPCHECK_API_KEY: the live TripCheck inventory. The World
    // pack gives up the saved Oregon cameras this pack serves, and keeps the rest.
    name: 'oregon',
    title: 'Oregon (TripCheck)',
    envToken: 'OREGON',
    flag: 'CCTV_OREGON_ENABLED',
    keyEnv: 'ODOT_TRIPCHECK_API_KEY',
    keyRequired: true,
    reserve: 'all',
    supersedes: { pack: 'world-cameras', sourceKind: 'tripcheck-odot' },
    frameOrigins: [TRIPCHECK_IMAGE_ORIGIN],
    refreshMs: ODOT_LIST_REFRESH_MS,
    maxAge: ODOT_LIST_STALE_MAX_MS,
    enabled: () => envEnabled('CCTV_OREGON_ENABLED'),
    load: loadOregonSources,
  },
];
