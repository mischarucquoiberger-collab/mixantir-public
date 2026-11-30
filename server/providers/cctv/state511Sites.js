/**
 * The seven state 511 sites that share one camera API
 * (`/api/v2/get/cameras`, the same platform as Ontario 511): North Carolina,
 * Idaho, Georgia, Utah, Arizona, Nevada and Louisiana. Each site documents on
 * its `/developers/doc` page that a free key is required (sent in the `key`
 * query parameter) and that it allows ten calls every 60 seconds.
 *
 * Pure data, no imports: one frozen entry per site, read by the loader in
 * state511.js and the pack entries in statePacks.js. The first image host is
 * the canonical one: the list is asked there and every stored picture
 * address is rebuilt on it (`https://<host>/map/Cctv/<viewId>`).
 */

/** Freeze a list of `[lat, lon]` pairs as `{ lat, lon }` anchors. */
function anchors(pairs) {
  return Object.freeze(pairs.map(([lat, lon]) => Object.freeze({ lat, lon })));
}

/** One frozen site entry with its derived list and picture addresses. */
function site({ imageHosts, bounds, anchors: anchorList, ...rest }) {
  const hosts = Object.freeze([...imageHosts]);
  return Object.freeze({
    ...rest,
    imageHosts: hosts,
    listUrl: `https://${hosts[0]}/api/v2/get/cameras?format=json`,
    imageOrigin: `https://${hosts[0]}/map/Cctv/`,
    bounds: Object.freeze({ ...bounds }),
    anchors: anchorList,
  });
}

export const STATE_511_SITES = Object.freeze([
  site({
    pack: 'north-carolina',
    title: 'North Carolina (DriveNC)',
    label: 'North Carolina',
    envToken: 'NORTH_CAROLINA',
    keyEnv: 'DRIVENC_API_KEY',
    budget: 'drivenc',
    imageHosts: ['www.drivenc.gov', 'drivenc.gov'],
    idPrefix: 'drivenc',
    provider: 'DriveNC (NCDOT)',
    sourceKind: 'drivenc-511-api',
    license:
      'DriveNC developer API, North Carolina Department of Transportation',
    bounds: { minLat: 33.5, maxLat: 36.9, minLon: -84.6, maxLon: -75.2 },
    groundElevationM: 150,
    defaultMaxSources: 2000,
    maxSourcesCeiling: 4000,
    anchors: anchors([
      [35.2271, -80.8431], // Charlotte
      [35.7796, -78.6382], // Raleigh
      [36.0726, -79.792], // Greensboro
      [35.994, -78.8986], // Durham
      [36.0999, -80.2442], // Winston-Salem
      [35.5951, -82.5515], // Asheville
      [34.2257, -77.9447], // Wilmington
      [35.0527, -78.8784], // Fayetteville
    ]),
  }),
  site({
    pack: 'idaho',
    title: 'Idaho 511',
    label: 'Idaho',
    envToken: 'IDAHO',
    keyEnv: 'IDAHO_511_API_KEY',
    budget: 'idaho-511',
    imageHosts: ['511.idaho.gov'],
    idPrefix: 'idaho511',
    provider: 'Idaho 511 (ITD)',
    sourceKind: 'idaho-511-api',
    license:
      'Idaho 511 developer API, Idaho Transportation Department; not to be sold or distributed for profit',
    bounds: { minLat: 41.7, maxLat: 49.3, minLon: -117.6, maxLon: -110.7 },
    groundElevationM: 1200,
    defaultMaxSources: 1500,
    maxSourcesCeiling: 3000,
    anchors: anchors([
      [43.615, -116.2023], // Boise
      [47.6777, -116.7805], // Coeur d'Alene
      [43.4917, -112.0339], // Idaho Falls
      [42.8713, -112.4455], // Pocatello
      [42.5558, -114.4701], // Twin Falls
      [46.4165, -117.0177], // Lewiston
    ]),
  }),
  site({
    pack: 'georgia',
    title: 'Georgia (511GA)',
    label: 'Georgia',
    envToken: 'GEORGIA',
    keyEnv: 'GA511_API_KEY',
    budget: 'ga-511',
    imageHosts: ['511ga.org', 'www.511ga.org'],
    idPrefix: 'ga511',
    provider: '511GA (Georgia DOT)',
    sourceKind: 'ga-511-api',
    license: '511GA developer API, Georgia Department of Transportation',
    bounds: { minLat: 30.1, maxLat: 35.3, minLon: -86.0, maxLon: -80.5 },
    groundElevationM: 250,
    defaultMaxSources: 5000,
    maxSourcesCeiling: 8000,
    anchors: anchors([
      [33.749, -84.388], // Atlanta
      [32.0809, -81.0912], // Savannah
      [33.4735, -82.0105], // Augusta
      [32.8407, -83.6324], // Macon
      [32.461, -84.9877], // Columbus
    ]),
  }),
  site({
    pack: 'utah',
    title: 'Utah (UDOT Traffic)',
    label: 'Utah',
    envToken: 'UTAH',
    keyEnv: 'UDOT_API_KEY',
    budget: 'udot',
    imageHosts: ['www.udottraffic.utah.gov', 'udottraffic.utah.gov'],
    idPrefix: 'udot',
    provider: 'UDOT Traffic',
    sourceKind: 'udot-511-api',
    license: 'UDOT Traffic developer API, Utah Department of Transportation',
    bounds: { minLat: 36.7, maxLat: 42.3, minLon: -114.4, maxLon: -108.7 },
    groundElevationM: 1400,
    defaultMaxSources: 3000,
    maxSourcesCeiling: 6000,
    anchors: anchors([
      [40.7608, -111.891], // Salt Lake City
      [40.2338, -111.6585], // Provo
      [41.223, -111.9738], // Ogden
      [37.0965, -113.5684], // St. George
      [40.6461, -111.498], // Park City
    ]),
  }),
  site({
    pack: 'arizona',
    title: 'Arizona (AZ511)',
    label: 'Arizona',
    envToken: 'ARIZONA',
    keyEnv: 'AZ511_API_KEY',
    budget: 'az-511',
    imageHosts: ['az511.com', 'www.az511.com'],
    idPrefix: 'az511',
    provider: 'AZ511 (Arizona DOT)',
    sourceKind: 'az-511-api',
    license: 'AZ511 developer API, Arizona Department of Transportation',
    bounds: { minLat: 31.0, maxLat: 37.3, minLon: -115.2, maxLon: -108.7 },
    groundElevationM: 500,
    defaultMaxSources: 1500,
    maxSourcesCeiling: 3000,
    anchors: anchors([
      [33.4484, -112.074], // Phoenix
      [32.2226, -110.9747], // Tucson
      [35.1983, -111.6513], // Flagstaff
      [32.6927, -114.6277], // Yuma
    ]),
  }),
  site({
    pack: 'nevada',
    title: 'Nevada 511',
    label: 'Nevada',
    envToken: 'NEVADA',
    keyEnv: 'NEVADA_511_API_KEY',
    budget: 'nevada-511',
    imageHosts: ['www.nvroads.com', 'nvroads.com'],
    idPrefix: 'nv511',
    provider: 'Nevada 511 (NDOT)',
    sourceKind: 'nevada-511-api',
    license: 'Nevada 511 developer API, Nevada Department of Transportation',
    bounds: { minLat: 34.8, maxLat: 42.3, minLon: -120.3, maxLon: -113.7 },
    groundElevationM: 900,
    defaultMaxSources: 1500,
    maxSourcesCeiling: 3000,
    anchors: anchors([
      [36.1699, -115.1398], // Las Vegas
      [39.5296, -119.8138], // Reno
      [39.1638, -119.7674], // Carson City
      [40.8324, -115.7631], // Elko
    ]),
  }),
  site({
    pack: 'louisiana',
    title: 'Louisiana (511LA)',
    label: 'Louisiana',
    envToken: 'LOUISIANA',
    keyEnv: 'LA511_API_KEY',
    budget: 'la-511',
    imageHosts: ['511la.org', 'www.511la.org'],
    idPrefix: 'la511',
    provider: '511LA (Louisiana DOTD)',
    sourceKind: 'la-511-api',
    license:
      '511LA developer API, Louisiana Department of Transportation and Development',
    bounds: { minLat: 28.7, maxLat: 33.3, minLon: -94.3, maxLon: -88.6 },
    groundElevationM: 10,
    defaultMaxSources: 1000,
    maxSourcesCeiling: 2000,
    anchors: anchors([
      [29.9511, -90.0715], // New Orleans
      [30.4515, -91.1871], // Baton Rouge
      [32.5252, -93.7502], // Shreveport
      [30.2241, -92.0198], // Lafayette
      [30.2266, -93.2174], // Lake Charles
    ]),
  }),
]);
