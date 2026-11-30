import {
  CCTV_KEYED_SLOT_PRIORITY,
  CCTV_KEYED_SLOTS_CEILING,
  CCTV_MAX_SOURCES_CEILING,
  CCTV_SHARED_SOURCE_SLOTS,
  DEFAULT_CCTV_MAX_SOURCES,
} from './constants.js';

/**
 * Resolve the catalog-wide source cap from an env value.
 *
 * Keyed packs (Ontario, Ottawa, Ohio, and the rows Washington and London
 * offer beyond their keyless caps) are served from reserved slots, and
 * `extraSlots` grows the default and the ceiling by exactly those rows, so
 * adding a key never changes which cameras a keyless pack shows.
 * `freedSlots` are reserved keyless places whose cameras a keyed pack
 * serves instead (the saved Oregon cameras that the Oregon pack took over):
 * they shrink the default cap, so the shared places stay exactly 4,000.
 * An explicit CCTV_MAX_SOURCES is the total.
 *
 * @param {string|number|undefined} raw - CCTV_MAX_SOURCES as configured.
 * @param {{extraSlots?: number, freedSlots?: number}} [options]
 * @returns {number} Cap bounded to [8, CCTV_MAX_SOURCES_CEILING + extra].
 */
export function resolveCatalogCap(
  raw,
  { extraSlots = 0, freedSlots = 0 } = {},
) {
  const freed = Number.isFinite(freedSlots)
    ? Math.max(
        0,
        Math.min(
          DEFAULT_CCTV_MAX_SOURCES - CCTV_SHARED_SOURCE_SLOTS,
          Math.floor(freedSlots),
        ),
      )
    : 0;
  const gross = Number.isFinite(extraSlots)
    ? Math.max(0, Math.floor(extraSlots))
    : 0;
  const extra = Math.min(CCTV_KEYED_SLOTS_CEILING, gross - freed);
  const fallback = DEFAULT_CCTV_MAX_SOURCES + extra;
  const parsed = Number(raw || fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(
    8,
    Math.min(CCTV_MAX_SOURCES_CEILING + Math.max(0, extra), Math.floor(parsed)),
  );
}

/** True when resolveCatalogCap takes `raw` (CCTV_MAX_SOURCES) as the total: set and a number. */
export function isExplicitCatalogCap(raw) {
  return Boolean(raw) && Number.isFinite(Number(raw));
}

/**
 * Cut keyed packs so the places they add stay within `ceiling` (B3).
 *
 * For each pack marked `growsCap`: won = its rows that win their id (the id
 * rule of countGrowingReservedSlots); r = min(won.length, its reservedCount);
 * cuttable = its won rows whose id is not in exempt.get(pack.name);
 * t = min(r, cuttable.length). `wanted` is the sum of t.
 *
 * When wanted is over the ceiling, places are handed out pack by pack: first
 * the packs named in `priority`, in that order, then every other growsCap
 * pack in the order of `packs`. Each pack is given g = min(t, places left).
 * A pack given g < t loses the last t - g of its cuttable rows (its own
 * order is nearest first, so the far end goes) and, when its reservedCount
 * is a real count, that count drops by the same number. Exempt rows, packs
 * given all they want and every pack without growsCap are untouched.
 *
 * @param {Array<object>} packs - Normalised packs in table order.
 * @param {object} [options]
 * @param {number} [options.ceiling=CCTV_KEYED_SLOTS_CEILING] - Infinity cuts nothing.
 * @param {ReadonlyArray<string>} [options.priority=CCTV_KEYED_SLOT_PRIORITY]
 * @param {Map<string, Set<string>>} [options.exempt] - Pack name -> ids never
 *   counted and never cut (supersede.js supersedeTwins).
 * @returns {{ packs: Array<object>, thinned: Array<{pack: string, wanted: number, kept: number}>,
 *   wanted: number, served: number }} `packs` is the input array itself when
 *   nothing was cut, else a new array in the same order whose cut packs are
 *   copies ({ ...pack, sources, reservedCount }); `served` is
 *   min(wanted, ceiling); `thinned` lists the cut packs in the order the
 *   places were handed out, with `.wanted` = r and `.kept` = r minus the cut
 *   (0 for a pack left without room).
 */
export function thinKeyedPacks(
  packs,
  {
    ceiling = CCTV_KEYED_SLOTS_CEILING,
    priority = CCTV_KEYED_SLOT_PRIORITY,
    exempt = new Map(),
  } = {},
) {
  const list = Array.isArray(packs) ? packs : [];
  const owner = new Map();
  for (const pack of list) {
    for (const source of pack?.sources ?? []) {
      if (!source?.id) continue;
      owner.set(source.id, source);
    }
  }
  const lanes = [];
  list.forEach((pack, index) => {
    if (!pack?.growsCap) return;
    const sources = pack.sources ?? [];
    const won = sources.filter(
      (source) => source?.id && owner.get(source.id) === source,
    );
    const reserved = Math.max(
      0,
      Math.min(won.length, Math.floor(Number(pack.reservedCount) || 0)),
    );
    const skip = exempt?.get?.(pack.name);
    const cuttable = skip ? won.filter((source) => !skip.has(source.id)) : won;
    lanes.push({
      pack,
      index,
      reserved,
      cuttable,
      want: Math.min(reserved, cuttable.length),
    });
  });
  const wanted = lanes.reduce((sum, lane) => sum + lane.want, 0);
  const limit = Number.isNaN(Number(ceiling))
    ? 0
    : Math.max(0, Number(ceiling));
  const served = Math.min(wanted, limit);
  if (wanted <= limit) return { packs: list, thinned: [], wanted, served };

  const rank = new Map();
  (Array.isArray(priority) ? priority : []).forEach((name, position) => {
    if (!rank.has(name)) rank.set(name, position);
  });
  const order = [...lanes].sort((a, b) => {
    const ra = rank.has(a.pack.name) ? rank.get(a.pack.name) : Infinity;
    const rb = rank.has(b.pack.name) ? rank.get(b.pack.name) : Infinity;
    if (ra !== rb) return ra - rb;
    return a.index - b.index;
  });

  const result = [...list];
  const thinned = [];
  let left = limit;
  for (const lane of order) {
    const given = Math.min(lane.want, left);
    left -= given;
    const cut = lane.want - given;
    if (cut <= 0) continue;
    const drop = new Set(lane.cuttable.slice(lane.cuttable.length - cut));
    const reservedCount = Number(lane.pack.reservedCount);
    result[lane.index] = {
      ...lane.pack,
      sources: (lane.pack.sources ?? []).filter((source) => !drop.has(source)),
      reservedCount:
        Number.isFinite(reservedCount) &&
        reservedCount < Number.MAX_SAFE_INTEGER
          ? Math.max(0, reservedCount - cut)
          : lane.pack.reservedCount,
    };
    thinned.push({
      pack: lane.pack.name,
      wanted: lane.reserved,
      kept: lane.reserved - cut,
    });
  }
  return { packs: result, thinned, wanted, served };
}

/**
 * Rows that packs marked `growsCap` will take from reserved slots, with
 * allocateSourceCap's id rule (the last occurrence of an id anywhere wins; a
 * row counts for the pack that won it): per growing pack, the rows it won,
 * limited by its `reservedCount`.
 *
 * @param {Array<{name:string, sources:Array<object>, reservedCount?:number, growsCap?:boolean}>} packs
 * @returns {number}
 */
export function countGrowingReservedSlots(packs) {
  const owner = new Map();
  for (const pack of packs) {
    for (const source of pack.sources ?? []) {
      if (!source?.id) continue;
      owner.set(source.id, source);
    }
  }
  let total = 0;
  for (const pack of packs) {
    if (!pack.growsCap) continue;
    const won = (pack.sources ?? []).filter(
      (source) => source?.id && owner.get(source.id) === source,
    ).length;
    total += Math.max(
      0,
      Math.min(won, Math.floor(Number(pack.reservedCount) || 0)),
    );
  }
  return total;
}

/**
 * Merge source packs under one cap without starving any of them.
 *
 * Every pack arrives already ordered by its own priority (nearest-to-anchor
 * first) and already trimmed to its own per-pack cap. When the packs together
 * exceed the catalog cap, the cap is filled ROUND-ROBIN — one camera from
 * each pack per turn, in each pack's own order — so a lowered
 * CCTV_MAX_SOURCES thins every region a little instead of deleting whichever
 * pack happened to be appended last. A pack with a `reservedCount` keeps up to
 * that many rows only from the capacity ABOVE the shared floor, so a
 * reservation adds room and never shrinks the other packs' round-robin
 * share; at or below the floor reserved packs are ordinary lanes. Duplicate
 * ids resolve last-pack-wins so
 * file/env overrides keep replacing live records; the record is then counted
 * against the pack that won it.
 *
 * @param {Array<{name:string, sources:Array<object>}>} packs - Normalized
 *   packs in merge order (earlier packs lose duplicate ids to later ones).
 * @param {number} maxCount - Catalog cap.
 * @param {object} [options]
 * @param {number} [options.sharedFloor=CCTV_SHARED_SOURCE_SLOTS] - Slots kept
 *   for the round-robin before reservations apply.
 * @returns {{sources:Array<object>, packs:Array<{name:string, offered:number, kept:number}>}}
 */
export function allocateSourceCap(
  packs,
  maxCount,
  { sharedFloor = CCTV_SHARED_SOURCE_SLOTS } = {},
) {
  const owner = new Map();
  for (const pack of packs) {
    for (const source of pack.sources) {
      if (!source?.id) continue;
      owner.set(source.id, { pack: pack.name, source });
    }
  }
  const lanes = packs.map((pack) => {
    // Only the record that WON its id (the last occurrence anywhere, so also
    // the last within this pack) takes a lane slot; earlier duplicates never
    // count against the cap.
    const queue = pack.sources.filter(
      (source) => source?.id && owner.get(source.id)?.source === source,
    );
    return {
      name: pack.name,
      queue,
      reserved: Math.max(
        0,
        Math.min(queue.length, Math.floor(Number(pack.reservedCount) || 0)),
      ),
      next: 0,
      kept: 0,
    };
  });
  const total = lanes.reduce((sum, lane) => sum + lane.queue.length, 0);
  const limit = Math.min(total, Math.max(0, Math.floor(maxCount)));

  const sources = [];
  const reservedSources = [];
  if (limit >= total) {
    for (const lane of lanes) {
      sources.push(...lane.queue);
      lane.kept = lane.queue.length;
    }
  } else {
    // Reserved packs draw only on the capacity above the shared floor, then
    // every lane (reserved ones included) shares the rest round-robin.
    const reserveBudget = Math.max(0, limit - Math.max(0, sharedFloor));
    while (reservedSources.length < reserveBudget) {
      let tookReserved = false;
      for (const lane of lanes) {
        if (reservedSources.length >= reserveBudget) break;
        if (lane.kept >= lane.reserved) continue;
        reservedSources.push(lane.queue[lane.next]);
        lane.next += 1;
        lane.kept += 1;
        tookReserved = true;
      }
      if (!tookReserved) break;
    }
    while (sources.length + reservedSources.length < limit) {
      for (const lane of lanes) {
        if (sources.length + reservedSources.length >= limit) break;
        if (lane.next >= lane.queue.length) continue;
        sources.push(lane.queue[lane.next]);
        lane.next += 1;
        lane.kept += 1;
      }
    }
  }
  return {
    // Keep the shared round-robin sequence first so the default active camera
    // remains in its established region; guaranteed regional rows follow it.
    sources: [...sources, ...reservedSources],
    packs: lanes.map((lane) => ({
      name: lane.name,
      offered: lane.queue.length,
      kept: lane.kept,
    })),
  };
}
