/**
 * The deduplication step of the camera catalog (pure).
 *
 * A pack-table entry may say that it serves, under the same ids, rows that
 * another pack serves too: the Oregon pack (live TripCheck inventory) and the
 * saved Oregon cameras of the World pack. In every catalog assembly the
 * other pack then gives up exactly the rows of that kind whose id the first
 * pack serves, and keeps every other row, so no camera is shown twice and
 * none is lost.
 *
 * Table entry: `supersedes: { pack, sourceKind }`.
 */

/** The table entries that supersede another pack's rows. */
function supersedingEntries(packTable) {
  return (Array.isArray(packTable) ? packTable : []).filter(
    (entry) =>
      entry &&
      typeof entry.name === 'string' &&
      entry.supersedes &&
      typeof entry.supersedes.pack === 'string' &&
      typeof entry.supersedes.sourceKind === 'string',
  );
}

/** The first pack named `name`, with its index, or null. */
function findPack(packs, name) {
  const index = packs.findIndex((pack) => pack?.name === name);
  return index < 0 ? null : { pack: packs[index], index };
}

/** The ids of a pack's rows (rows without an id are skipped). */
function idsOf(pack) {
  const ids = new Set();
  for (const source of pack?.sources ?? []) {
    if (source?.id) ids.add(source.id);
  }
  return ids;
}

/**
 * Ids a pack shares with the rows it may take over. Pure.
 *
 * For each table entry P with `supersedes: { pack, sourceKind }`: the ids of
 * P's rows that the pack named `supersedes.pack` also has on a row of that
 * sourceKind. Packs are matched by name; `packs` may hold more packs than
 * the table (file, env).
 *
 * @param {Array<{name: string, supersedes?: {pack: string, sourceKind: string}}>} packTable
 * @param {Array<{name: string, sources: Array<object>}>} packs - Normalised packs.
 * @returns {Map<string, Set<string>>} P's name -> ids; no entry for an empty set.
 */
export function supersedeTwins(packTable, packs) {
  const list = Array.isArray(packs) ? packs : [];
  const twins = new Map();
  for (const entry of supersedingEntries(packTable)) {
    const own = findPack(list, entry.name);
    const target = findPack(list, entry.supersedes.pack);
    if (!own || !target) continue;
    const ownIds = idsOf(own.pack);
    if (ownIds.size === 0) continue;
    const shared = new Set();
    for (const source of target.pack.sources ?? []) {
      if (
        source?.id &&
        source.sourceKind === entry.supersedes.sourceKind &&
        ownIds.has(source.id)
      )
        shared.add(source.id);
    }
    if (shared.size === 0) continue;
    const known = twins.get(entry.name);
    if (known) for (const id of shared) known.add(id);
    else twins.set(entry.name, shared);
  }
  return twins;
}

/** Reserved places of a pack that count toward the default cap. */
function reservedPlaces(pack) {
  if (pack?.growsCap) return 0;
  const reserved = Math.floor(Number(pack?.reservedCount));
  return Number.isFinite(reserved) ? Math.max(0, reserved) : 0;
}

/**
 * Take out of a pack the rows another pack serves (B1). Pure; no input
 * object or array is changed.
 *
 * For each table entry P with `supersedes: { pack, sourceKind }`: the pack
 * named `supersedes.pack` loses every row whose sourceKind equals
 * `supersedes.sourceKind` and whose id is the id of one of P's rows. Call it
 * after thinning, so only rows that P still serves count.
 *
 * @param {Array<{name: string, supersedes?: {pack: string, sourceKind: string}}>} packTable
 * @param {Array<object>} packs - Normalised packs.
 * @returns {{ packs: Array<object>, freed: number,
 *   replaced: Array<{pack: string, by: string, removed: number}> }}
 *   packs: the input array itself when no row was removed, else a new array
 *   in the same order in which the reduced pack is a copy
 *   ({ ...pack, sources, available }) with `available` lowered by the rows
 *   removed (never below the rows left); every other pack is the same object.
 *   freed: per reduced pack, min(R, rows before) - min(R, rows after), summed.
 *   R is 0 when the reduced pack is itself keyed (`growsCap`: its places were
 *   never part of the default 7,350), else max(0, floor(reservedCount)), 0
 *   when that is not a number.
 */
export function applySupersedes(packTable, packs) {
  const list = Array.isArray(packs) ? packs : [];
  let result = list;
  const replaced = [];
  /** index -> { before: original row count, pack: the original pack } */
  const reduced = new Map();
  for (const entry of supersedingEntries(packTable)) {
    const own = findPack(result, entry.name);
    const target = findPack(result, entry.supersedes.pack);
    if (!own || !target || own.index === target.index) continue;
    const ownIds = idsOf(own.pack);
    if (ownIds.size === 0) continue;
    const kind = entry.supersedes.sourceKind;
    const sources = target.pack.sources ?? [];
    const kept = sources.filter(
      (source) => !(source?.sourceKind === kind && ownIds.has(source?.id)),
    );
    const removed = sources.length - kept.length;
    if (removed === 0) continue;
    if (result === list) result = [...list];
    if (!reduced.has(target.index))
      reduced.set(target.index, {
        before: sources.length,
        pack: target.pack,
      });
    const available = Number(target.pack.available);
    result[target.index] = {
      ...target.pack,
      sources: kept,
      available: Number.isFinite(available)
        ? Math.max(kept.length, available - removed)
        : kept.length,
    };
    replaced.push({ pack: target.pack.name, by: entry.name, removed });
  }
  let freed = 0;
  for (const [index, { before, pack }] of reduced) {
    const places = reservedPlaces(pack);
    const after = result[index].sources.length;
    freed += Math.min(places, before) - Math.min(places, after);
  }
  return { packs: result, freed, replaced };
}
