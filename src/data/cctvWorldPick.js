/**
 * @module cctvWorldPick
 * @description The LIVE wall's world pick (plan A1, contract C1): from the
 * whole camera list, a short list of still cameras that shows the world at a
 * glance. One camera per operator, every two picks far apart, places in
 * daylight first, tiles ordered east to west, and the same pick for the whole
 * of one UTC hour, so reopening the wall inside the hour shows the same
 * places and the server's held pictures are reused.
 *
 * Pure: no imports, no DOM, no clock of its own (the caller passes `nowMs`).
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const EARTH_RADIUS_KM = 6371;
const DEG = Math.PI / 180;

/**
 * The sun at least this high counts as daylight (bright enough to see): the
 * wall's order (daylight first) and FOLLOW THE SUN's stops. A pick's
 * `daylight`.
 */
export const WORLD_PICK_DAYLIGHT_DEG = 8;

/**
 * The sun at least this high is above the horizon: a tile's Day tag (Night
 * below it), so the tag matches the picture also in low sun, as all day in
 * the far north in winter. A pick's `sunUp`; it changes no order.
 */
export const WORLD_PICK_SUN_UP_DEG = 0;

/** Default number of wall tiles, spare cameras and their spacing. */
export const WORLD_PICK_COUNT = 12;
export const WORLD_PICK_BENCH = 6;
export const WORLD_PICK_MIN_SEPARATION_KM = 300;

/**
 * Low-precision solar elevation (Astronomical Almanac formula, good to a few
 * tenths of a degree), enough to tell day from night for a camera.
 * @param {number} latDeg - Observer latitude in degrees.
 * @param {number} lonDeg - Observer longitude in degrees, east positive.
 * @param {number} ms - UTC epoch milliseconds.
 * @returns {number} Sun elevation in degrees, -90..90.
 */
export function sunElevationDeg(latDeg, lonDeg, ms) {
  // Days since J2000.0 (2000-01-01 12:00 TT, taken as UTC here).
  const n = ms / DAY_MS + 2440587.5 - 2451545.0;
  const meanLongitude = 280.46 + 0.9856474 * n;
  const meanAnomaly = (357.528 + 0.9856003 * n) * DEG;
  const eclipticLongitude =
    (meanLongitude +
      1.915 * Math.sin(meanAnomaly) +
      0.02 * Math.sin(2 * meanAnomaly)) *
    DEG;
  const obliquity = (23.439 - 0.0000004 * n) * DEG;
  const rightAscension = Math.atan2(
    Math.cos(obliquity) * Math.sin(eclipticLongitude),
    Math.cos(eclipticLongitude),
  );
  const declination = Math.asin(
    Math.sin(obliquity) * Math.sin(eclipticLongitude),
  );
  const gmstDeg = (18.697374558 + 24.06570982441908 * n) * 15;
  const hourAngle = (gmstDeg + lonDeg) * DEG - rightAscension;
  const phi = latDeg * DEG;
  const sinElevation =
    Math.sin(phi) * Math.sin(declination) +
    Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle);
  return Math.asin(Math.max(-1, Math.min(1, sinElevation))) / DEG;
}

/** Whether a sun height counts as daylight for the order and the tour. */
export function inWorldPickDaylight(sunDeg) {
  return typeof sunDeg === 'number' && sunDeg >= WORLD_PICK_DAYLIGHT_DEG;
}

/** Whether a sun height is above the horizon, for a tile's Day tag. */
export function sunIsUp(sunDeg) {
  return typeof sunDeg === 'number' && sunDeg >= WORLD_PICK_SUN_UP_DEG;
}

/** 32-bit FNV-1a of a string: a stable, cheap tie-break that varies by hour. */
function hashOf(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Great-circle distance in km. */
function distanceKm(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A whole number of at least zero, or the fallback. */
function wholeCount(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : fallback;
}

/**
 * Picks the wall's cameras.
 *
 * Rules: still cameras only; one per operator (`provider`, compared trimmed
 * and in lower case); every two picks (tiles and bench together) at least
 * `minSeparationKm` apart; daylight (sun >= 8 degrees) before night; tiles
 * ordered east to west inside each of the two groups; the bench shares no
 * operator with the tiles. Each pick also says whether its sun is above the
 * horizon (`sunUp`, its Day or Night tag), which changes no order. Day and night are judged at the middle of the
 * UTC hour and ties are broken by a hash of the hour and the camera id, so
 * the same UTC hour gives the same pick whatever the order of the input.
 *
 * @param {Array<{id:string, name:string, city:string, provider:string,
 *   lat:number, lon:number, still:boolean}>} cameras
 * @param {Object} [options]
 * @param {number} [options.nowMs=Date.now()]
 * @param {number} [options.count=12] - Tiles wanted.
 * @param {number} [options.bench=6] - Spare cameras wanted.
 * @param {number} [options.minSeparationKm=300]
 * @returns {{tiles: Pick[], bench: Pick[]}} with
 *   Pick = {id, name, city, operator, lat, lon, daylight, sunDeg, sunUp}
 */
export function pickWorldCameras(
  cameras,
  {
    nowMs = Date.now(),
    count = WORLD_PICK_COUNT,
    bench = WORLD_PICK_BENCH,
    minSeparationKm = WORLD_PICK_MIN_SEPARATION_KM,
  } = {},
) {
  const tileCount = wholeCount(count, WORLD_PICK_COUNT);
  const benchCount = wholeCount(bench, WORLD_PICK_BENCH);
  const wanted = tileCount + benchCount;
  if (!Array.isArray(cameras) || wanted === 0) return { tiles: [], bench: [] };
  const separation = Math.max(0, Number(minSeparationKm) || 0);
  const hour = Math.floor(
    (Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()) / HOUR_MS,
  );
  const judgedAt = hour * HOUR_MS + HOUR_MS / 2;

  // One pass: keep valid still cameras with what the ordering needs.
  const candidates = [];
  const operatorRank = new Map();
  for (const camera of cameras) {
    if (!camera || camera.still !== true) continue;
    const id = typeof camera.id === 'string' ? camera.id : '';
    const lat = Number(camera.lat);
    const lon = Number(camera.lon);
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const operator = String(camera.provider ?? '').trim();
    const key = operator.toLowerCase();
    if (!operatorRank.has(key))
      operatorRank.set(key, hashOf(`${hour}|operator|${key}`));
    const sunDeg = Math.round(sunElevationDeg(lat, lon, judgedAt) * 10) / 10;
    candidates.push({
      id,
      name: String(camera.name ?? ''),
      city: String(camera.city ?? ''),
      operator,
      key,
      lat,
      lon,
      sunDeg,
      daylight: inWorldPickDaylight(sunDeg),
      sunUp: sunIsUp(sunDeg),
      rank: hashOf(`${hour}|${id}`),
    });
  }

  candidates.sort(
    (a, b) =>
      Number(b.daylight) - Number(a.daylight) ||
      operatorRank.get(a.key) - operatorRank.get(b.key) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) ||
      a.rank - b.rank ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const accepted = [];
  const usedOperators = new Set();
  for (const candidate of candidates) {
    if (accepted.length >= wanted) break;
    if (usedOperators.has(candidate.key)) continue;
    if (accepted.some((pick) => distanceKm(pick, candidate) < separation))
      continue;
    usedOperators.add(candidate.key);
    accepted.push(candidate);
  }

  const toPick = ({
    id,
    name,
    city,
    operator,
    lat,
    lon,
    daylight,
    sunDeg,
    sunUp,
  }) => ({
    id,
    name,
    city,
    operator,
    lat,
    lon,
    daylight,
    sunDeg,
    sunUp,
  });
  const tiles = accepted
    .slice(0, tileCount)
    .sort(
      (a, b) =>
        Number(b.daylight) - Number(a.daylight) ||
        b.lon - a.lon ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map(toPick);
  return {
    tiles,
    bench: accepted.slice(tileCount, wanted).map(toPick),
  };
}
