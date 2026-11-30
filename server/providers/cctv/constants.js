export const DEFAULT_CCTV_SOURCE_FILE = 'config/cctv_sources.austin.json';
/** Austin Open Data portal endpoint for traffic camera records. */
export const DEFAULT_AUSTIN_ROWS_URL =
  'https://data.austintexas.gov/api/views/b4k4-adkb/rows.json?accessType=DOWNLOAD';
/** Default cap on Austin cameras after distance-based prioritization. */
export const DEFAULT_AUSTIN_MAX_SOURCES = 250;
/**
 * Slots every pack shares round-robin before any reservation applies. A
 * reserved pack (Québec, World) only takes capacity above this floor, so a
 * cap at or below it thins every region evenly (see cap.js).
 */
export const CCTV_SHARED_SOURCE_SLOTS = 4000;
/**
 * Catalog-wide default: the 4,000 shared slots plus room reserved for the
 * 1,120 Québec and 2,230 World image locations.
 */
export const DEFAULT_CCTV_MAX_SOURCES = 7350;
/** Hard upper bound for CCTV_MAX_SOURCES; also sizes the health map. */
export const CCTV_MAX_SOURCES_CEILING = 8000;
/** Reference point for Austin camera prioritization (Congress & 6th). */
export const AUSTIN_DOWNTOWN = { lat: 30.2672, lon: -97.7431 };
/** Caltrans CCTV: one JSON feed per district, identical schema statewide. */
/** TxDOT ITS: one keyless JSON catalog per district (25 districts statewide). */
const TXDOT_ORIGIN = 'https://its.txdot.gov';
export const TXDOT_CCTV_STATUS_URL = (district) =>
  `${TXDOT_ORIGIN}/its/DistrictIts/GetCctvStatusListByDistrict?districtCode=${encodeURIComponent(district)}`;
/** Per-camera frame. Returns JSON `{snippet:<base64 jpeg>}`, not an image body;
 * media.js decodes it (fetchTxdotSnapshot) and only for this origin. */
export const TXDOT_CCTV_SNAPSHOT_URL = `${TXDOT_ORIGIN}/its/DistrictIts/GetCctvSnapshotByIcdId`;
/** Valid TxDOT district codes (the ITS map's own districtCodes list). */
export const TXDOT_DISTRICTS = new Set([
  'ABL',
  'AMA',
  'ATL',
  'AUS',
  'BMT',
  'BWD',
  'BRY',
  'CHS',
  'CRP',
  'DAL',
  'ELP',
  'FTW',
  'HOU',
  'LRD',
  'LBB',
  'LFK',
  'ODA',
  'PAR',
  'PHR',
  'SJT',
  'SAT',
  'TYL',
  'WAC',
  'WFS',
  'YKM',
]);
/** Districts fetched by default: Austin (the reference camera city) and San
 * Antonio. A statewide default was rejected: per-pack prioritization is
 * nearest-to-any-anchor, so Dallas's dense core would take most slots.
 * CCTV_TXDOT_DISTRICTS opens up the rest ("AUS,SAT,HOU,DAL,FTW" for the five
 * big metros, or any of the 25 codes). */
export const DEFAULT_TXDOT_DISTRICTS = 'AUS,SAT';
export const DEFAULT_TXDOT_MAX_SOURCES = 500;
/** Prioritization anchors: downtown cores of the metro districts a user can
 * select. Cameras rank by distance to the NEAREST anchor, so a widened
 * CCTV_TXDOT_DISTRICTS still ranks sensibly instead of against Austin alone. */
export const TXDOT_ANCHORS = [
  { lat: 30.2672, lon: -97.7431 }, // Austin
  { lat: 29.4241, lon: -98.4936 }, // San Antonio
  { lat: 29.7604, lon: -95.3698 }, // Houston
  { lat: 32.7767, lon: -96.797 }, // Dallas
  { lat: 32.7555, lon: -97.3308 }, // Fort Worth
];
/** Ground-elevation priors in metres, by district. The TxDOT payload carries
 * no elevation, and on a keyless (no-tileset) stack the client's ground snap
 * never fires, so this prior is the only height a camera gets there. Texas
 * spans sea level (Houston) to ~1,140 m (El Paso). */
export const TXDOT_DISTRICT_ELEVATION_M = Object.freeze({
  ABL: 520,
  AMA: 1099,
  ATL: 105,
  AUS: 149,
  BMT: 5,
  BWD: 425,
  BRY: 111,
  CHS: 250,
  CRP: 7,
  DAL: 131,
  ELP: 1140,
  FTW: 199,
  HOU: 15,
  LRD: 132,
  LBB: 992,
  LFK: 91,
  ODA: 890,
  PAR: 185,
  PHR: 30,
  SJT: 585,
  SAT: 198,
  TYL: 165,
  WAC: 143,
  WFS: 289,
  YKM: 70,
});
export const TXDOT_DEFAULT_ELEVATION_M = 150;
export const CALTRANS_CCTV_URL = (district) =>
  `https://cwwp2.dot.ca.gov/data/d${district}/cctv/cctvStatusD${String(district).padStart(2, '0')}.json`;
/** Districts fetched by default: SF Bay (4), LA (7), San Diego (11), Sacramento (3). */
export const DEFAULT_CALTRANS_DISTRICTS = '4,7,11,3';
export const DEFAULT_CALTRANS_MAX_SOURCES = 300;
/**
 * Caltrans's own live-video host. The district feeds list, per camera,
 * `imageData.streamingVideoURL` as `https://wzmedia.dot.ca.gov/D<n>/<name>.stream/playlist.m3u8`
 * (1,115 of 1,857 inService rows in districts 4, 7, 11 and 3 on 2026-11-29; every one on this host).
 */
export const CALTRANS_VIDEO_ORIGIN = 'https://wzmedia.dot.ca.gov';
/** Prioritization anchors: downtown cores of the four default metros. */
export const CALTRANS_ANCHORS = [
  { lat: 37.7793, lon: -122.4193 }, // San Francisco
  { lat: 34.0537, lon: -118.2428 }, // Los Angeles
  { lat: 32.7157, lon: -117.1611 }, // San Diego
  { lat: 38.5816, lon: -121.4944 }, // Sacramento
];
export const FLORIDA_CCTV_URL =
  'https://services.arcgis.com/3wFbqsFPLeKqOlIK/arcgis/rest/services/FL511_Traffic_Cameras/FeatureServer/0/query';
export const FLORIDA_IMAGE_HOSTS = [
  'images-dis.divas.cloud',
  'snapshots.divas.cloud',
];
export const DEFAULT_FLORIDA_MAX_SOURCES = 500;
/** Byte cap per catalog page (2,000 rows, about 650 KiB measured). */
export const FLORIDA_MAX_CATALOG_BYTES = 2 * 1024 * 1024;
/** Catalog page ceiling: 40 pages covers 4,000+ cameras even at 100 rows a page. */
export const FLORIDA_MAX_CATALOG_PAGES = 40;
export const FLORIDA_ANCHORS = [
  { lat: 25.7617, lon: -80.1918 }, // Miami
  { lat: 28.5384, lon: -81.3789 }, // Orlando
  { lat: 27.9506, lon: -82.4572 }, // Tampa
  { lat: 30.3322, lon: -81.6557 }, // Jacksonville
  { lat: 30.4383, lon: -84.2807 }, // Tallahassee
  { lat: 26.1224, lon: -80.1373 }, // Fort Lauderdale
  { lat: 26.7153, lon: -80.0534 }, // West Palm Beach
  { lat: 30.4213, lon: -87.2169 }, // Pensacola (panhandle)
];
/** TfL JamCams: one keyless list endpoint; frames live on a public S3 bucket. */
export const TFL_JAMCAM_URL = 'https://api.tfl.gov.uk/Place/Type/JamCam';
export const TFL_IMAGE_ORIGIN =
  'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/';
export const DEFAULT_TFL_MAX_SOURCES = 250;
export const LONDON_CENTER = { lat: 51.5074, lon: -0.1278 };
/** Ontario 511: CARS/511 camera catalog, which needs a developer key (ONTARIO_511_API_KEY); frame URLs are still images. */
export const ONTARIO_511_CAMERAS_URL =
  'https://511on.ca/api/v2/get/cameras?format=json&lang=en';
export const ONTARIO_511_IMAGE_ORIGIN = 'https://511on.ca/map/Cctv/';
export const DEFAULT_ONTARIO_MAX_SOURCES = 1000;
export const ONTARIO_ANCHORS = [
  { lat: 43.4516, lon: -80.4925 }, // Kitchener
  { lat: 43.6532, lon: -79.3832 }, // Toronto
  { lat: 45.4215, lon: -75.6972 }, // Ottawa
  { lat: 43.2557, lon: -79.8711 }, // Hamilton
  { lat: 42.9849, lon: -81.2453 }, // London, Ontario
  { lat: 42.3149, lon: -83.0364 }, // Windsor
];
/** Fintraffic road weather cameras (Digitraffic): one keyless GeoJSON list
 * covering all of Finland. Each STATION carries N presets (fixed camera views)
 * that share the station position; one preset is one camera here. */
export const FINTRAFFIC_STATIONS_URL =
  'https://tie.digitraffic.fi/api/weathercam/v1/stations';
/** Frames: `<origin><presetId>.jpg`. Preset ids are synthesized into this
 * origin rather than read from the payload, so no upstream field can steer the
 * frame proxy off-host. */
export const FINTRAFFIC_IMAGE_ORIGIN = 'https://weathercam.digitraffic.fi/';
/** Digitraffic asks every client to identify itself on API calls. */
export const DIGITRAFFIC_USER = 'gods-eye-view';
export const DEFAULT_FINTRAFFIC_MAX_SOURCES = 300;
/** Ground-elevation prior, in metres, for stations that report no altitude.
 * 228 of 809 stations carry a real metre value (median 94 m); the rest report
 * 0, which means "not reported" rather than sea level — Kouvola (~80 m of real
 * elevation) reports 0. The observed median stands in for those. */
export const FINTRAFFIC_GROUND_ELEVATION_M = 90;
/** Prioritization anchors: the population centres strung along Finland's main
 * road spine (vt1 Turku, vt3 Tampere, vt4 Jyväskylä–Oulu–Rovaniemi, vt5
 * Kuopio), so a cap keeps national coverage rather than just the capital. */
export const FINLAND_ANCHORS = [
  { lat: 60.1699, lon: 24.9384 }, // Helsinki
  { lat: 60.4518, lon: 22.2666 }, // Turku
  { lat: 61.4978, lon: 23.761 }, // Tampere
  { lat: 62.2426, lon: 25.7473 }, // Jyväskylä
  { lat: 62.8924, lon: 27.677 }, // Kuopio
  { lat: 65.0121, lon: 25.4651 }, // Oulu
  { lat: 66.5039, lon: 25.7294 }, // Rovaniemi
];
/** Global cap on total CCTV sources served by the proxy: the default per-pack
 * caps summed (Austin 250 + Caltrans 300 + TfL 250 + DriveBC 250). */
/** DriveBC highway cameras (British Columbia): the keyless camera list served by
 * the DriveBC.ca site (github.com/bcgov/DriveBC.ca). The DataBC HighwayCams CSV
 * lists the same cameras but still carries retired images.drivebc.ca frame URLs,
 * so frames are built from the numeric camera id on the current image host. */
export const DRIVEBC_WEBCAMS_URL = 'https://www.drivebc.ca/api/webcams/';
export const DRIVEBC_IMAGE_URL = (id) =>
  `https://www.drivebc.ca/images/${id}.jpg`;
export const DEFAULT_DRIVEBC_MAX_SOURCES = 250;
/** Prioritization anchors: downtown Vancouver and Victoria. */
export const DRIVEBC_ANCHORS = [
  { lat: 49.2827, lon: -123.1207 }, // Vancouver
  { lat: 48.4284, lon: -123.3656 }, // Victoria
];
/** City of Ottawa traffic cameras: documented JSON list (keyless). */
export const OTTAWA_CAMERAS_URL =
  'https://traffic.ottawa.ca/map/service/camera';
/**
 * Keyless canonical frame URL for one camera number. The city's Traffic Camera
 * Images API needs a certificate (OTTAWA_CAMERA_CERTIFICATE), which the frame
 * proxy adds at request time so it never appears in a catalog response.
 */
export const OTTAWA_IMAGE_URL = (cameraNumber) =>
  `https://traffic.ottawa.ca/opendata/camera?c=${encodeURIComponent(cameraNumber)}`;
/** Pinned frame directory, for redirect containment in the media proxy. */
export const OTTAWA_IMAGE_ORIGIN = 'https://traffic.ottawa.ca/opendata/';
/** The API lets one certificate and user id fetch a camera once a minute. */
export const OTTAWA_FRAME_REFRESH_MS = 60 * 1000;
/** Alphanumeric user id this server sends with its certificate. */
export const OTTAWA_API_USER_ID = 'gev';
export const DEFAULT_OTTAWA_MAX_SOURCES = 250;
/** Prioritization anchor: downtown Ottawa (Parliament Hill). */
export const OTTAWA_ANCHORS = [{ lat: 45.4215, lon: -75.6972 }];
/**
 * Taiwan Highway Bureau MJPEG servers. Each camera is one root path segment,
 * so the pin is the host root: a redirect must stay on the same server.
 */
export const TAIWAN_HIGHWAY_IMAGE_ORIGINS = Object.freeze(
  [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `https://cctv-ss0${n}.thb.gov.tw/`),
);
/** Direct still-image directories from the World cams add-on's eligible packs. */
export const TRIPCHECK_IMAGE_ORIGIN =
  'https://www.tripcheck.com/roadcams/cams/';
export const MLIT_RIVER_IMAGE_ORIGIN = 'https://cam.river.go.jp/cam/now/';
export const DEFAULT_WORLD_CCTV_SOURCE_FILE =
  'config/cctv_sources.world-image-cameras.json';
export const WORLD_CCTV_SOURCE_COUNT = 2230;
/** Tallinn intersection cameras: curated catalog + public stills on ristmikud.tallinn.ee. */
export const DEFAULT_TALLINN_SOURCE_FILE = 'config/cctv_sources.tallinn.json';
export const DEFAULT_TALLINN_MAX_SOURCES = 255;
export const TALLINN_IMAGE_ORIGIN = 'https://ristmikud.tallinn.ee/';
export const TALLINN_CENTER = { lat: 59.437, lon: 24.753 };
/** Transpordiamet / Tarktee road-weather cameras: keyless DATEX2 feeds. */
export const TARKTEE_LOCATIONS_URL =
  'https://tarktee.transpordiamet.ee/api/v1/datex/roadCameraLocations';
export const TARKTEE_IMAGES_URL =
  'https://tarktee.transpordiamet.ee/api/v1/datex/roadCameraImages';
export const TARKTEE_IMAGE_ORIGIN = 'https://tarktee.transpordiamet.ee/images/';
export const DEFAULT_TARKTEE_MAX_SOURCES = 179;
/** Hard ceiling per Tarktee DATEX XML document (~120–165 KB live). */
export const TARKTEE_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
export const TARKTEE_ANCHORS = [
  { lat: 59.437, lon: 24.753 }, // Tallinn
  { lat: 58.378, lon: 26.729 }, // Tartu
  { lat: 58.3859, lon: 24.4971 }, // Pärnu
  { lat: 59.3797, lon: 28.1791 }, // Narva
];
/** Warendorf (Germany): the Marktplatz municipal webcam from a curated catalog file. */
export const DEFAULT_WARENDORF_SOURCE_FILE =
  'config/cctv_sources.warendorf.json';
export const WARENDORF_IMAGE_ORIGINS = Object.freeze([
  'http://webcam.warendorf.de/',
  'https://www.kreis-warendorf.de/',
]);
/** Live Traffic NSW (Transport for NSW): keyless public camera catalog. */
export const NSW_CAMERAS_URL =
  'https://data.livetraffic.com/cameras/traffic-cam.json';
export const NSW_IMAGE_ORIGIN = 'https://webcams.transport.nsw.gov.au/';
export const DEFAULT_NSW_MAX_SOURCES = 250;
export const SYDNEY_CENTER = { lat: -33.8688, lon: 151.2093 };
/**
 * The NSW webcam host answers non-browser clients with HTTP 200 and a short
 * HTML body instead of the frame (verified 2026-09-13), so the proxy
 * identifies as a browser for that one host. See media.js.
 */
export const NSW_IMAGE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/**
 * Longest NSW `view` sentence still usable as a label. NSW occasionally
 * repurposes `view` for a multi-paragraph works notice; real descriptions top
 * out around 120 characters.
 */
export const NSW_MAX_VIEW_LABEL = 140;
/** Open Calgary traffic cameras: one keyless Socrata endpoint for the whole
 * city; frames are stills on a City of Calgary host. */
export const DEFAULT_CALGARY_ROWS_URL =
  'https://data.calgary.ca/resource/k7p9-kppz.json?$limit=500';
/** The only origin Calgary camera frames may come from. The catalog publishes
 * most rows as `http://`; that host serves HTTPS and 301-redirects to it, so
 * URLs are upgraded and then pinned here before registration. */
export const CALGARY_IMAGE_ORIGIN = 'https://trafficcam.calgary.ca/';
export const DEFAULT_CALGARY_MAX_SOURCES = 220;
/** Centre Street / 7 Avenue: the prioritization anchor. */
export const CALGARY_DOWNTOWN = { lat: 51.0461, lon: -114.0626 };
/** Hard ceiling on the Calgary catalog body. The whole city is ~215 rows and
 * under 100 KB; this only exists so an upstream that streams an unbounded
 * body cannot be buffered without limit. */
export const CALGARY_MAX_CATALOG_BYTES = 4 * 1024 * 1024;

/**
 * Catalonia traffic cameras (Servei Català de Trànsit): one keyless WFS/GML
 * XML list (verified 2026-09-15, hourly catalog refresh), fetched over https
 * (verified 2026-09-27: same 200 body, no redirect). The feed carries a
 * `font` field naming the actual publisher per camera — SCT's own highway
 * cameras plus hotlinked Barcelona (IMI) and Terrassa municipal cameras are
 * kept, each confirmed to return a real frame. Frame URLs are checked
 * against a host allowlist rather than one pinned origin, since each
 * publisher serves from its own host.
 */
export const CATALONIA_CAMERAS_URL =
  'https://www.gencat.cat/transit/opendata/cameres.xml';
/** Byte ceiling for the Catalonia catalog read (~90 KB observed 2026-09-27),
 * so a runaway body cannot be buffered without limit. */
export const CATALONIA_MAX_CATALOG_BYTES = 1024 * 1024;
/** Allowed image hosts, one per kept `font` publisher in the feed, each
 * mapped to the one directory its frame links live in (every link in the
 * 2026-10 feed shares it); a link must name a single file directly inside. */
export const CATALONIA_IMAGE_HOSTS = Object.freeze(
  new Map([
    ['mct.gencat.cat', '/mct2bo/'], // SCT
    ['www.bcn.cat', '/transit/imatges/'], // IMI (Ajuntament de Barcelona)
    ['emap.terrassa.cat', '/it_terrassa/'], // Ajuntament de Terrassa
  ]),
);
/** SCT `sctidcam` values: a bare image filename, which also keys the camera
 * id (the feed's `fid` embeds an upstream server-start stamp). */
export const CATALONIA_SCT_CAMERA_FILE_RE = /^[a-z0-9]+\.(gif|jpe?g)$/i;
/** Per-`font` partner credit, shown beside the provider in the CCTV panel
 * (same pattern as DriveBC's partner-supplied cameras). SCT is the feed's
 * own publisher and carries no separate credit. */
export const CATALONIA_FONT_CREDIT = Object.freeze({
  IMI: 'Ajuntament de Barcelona',
  Terrassa: 'Ajuntament de Terrassa',
});
/** Ground-elevation priors in metres, by `font`: the feed carries no
 * elevation, and this pack spans sea level (Barcelona) to Terrassa's plateau
 * (~270 m). The client's ground snap corrects these on 3D-tile stacks. */
export const CATALONIA_FONT_ELEVATION_M = Object.freeze({
  SCT: 80,
  IMI: 20,
  Terrassa: 270,
});
export const DEFAULT_CATALONIA_MAX_SOURCES = 150;
/** Prioritization anchors: Barcelona and Terrassa. */
export const CATALONIA_ANCHORS = [
  { lat: 41.3874, lon: 2.1686 }, // Barcelona
  { lat: 41.5636, lon: 2.0111 }, // Terrassa
];

/**
 * Icelandic Road and Coastal Administration (Vegagerðin, IRCA) road cameras:
 * one keyless JSON list, one row per camera view (about 500 views at roughly
 * 170 stations, verified 2026-11-06). Frames are stills on the IRCA host, each
 * rewritten by the publisher every few minutes. Camera images are published
 * under CC BY 4.0 (IRCA terms of use, "Open data" section).
 */
export const ICELAND_CAMERAS_URL =
  'https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1';
/** The only directory Iceland camera frames may come from. */
export const ICELAND_IMAGE_ORIGIN =
  'https://www.vegagerdin.is/vgdata/vefmyndavelar/';
/** Byte ceiling for the Iceland catalog read (~150 KB observed 2026-11-06). */
export const ICELAND_MAX_CATALOG_BYTES = 2 * 1024 * 1024;
/** Ground-elevation prior in metres: the feed carries none, and the country
 * runs from sea level to highland passes. The client's ground snap corrects
 * this on 3D-tile stacks. */
export const ICELAND_GROUND_ELEVATION_M = 60;
/** The feed lists about 500 views; the default keeps half so the shared
 * catalog cap still leaves room for denser regions. */
export const DEFAULT_ICELAND_MAX_SOURCES = 250;
/** Prioritization anchors: Reykjavík and the regional centres, so a cap keeps
 * every region's nearest cameras instead of only the capital's. */
export const ICELAND_ANCHORS = [
  { lat: 64.1466, lon: -21.9426 }, // Reykjavík
  { lat: 65.6885, lon: -18.1262 }, // Akureyri
  { lat: 65.2639, lon: -14.3948 }, // Egilsstaðir
  { lat: 66.0749, lon: -23.1351 }, // Ísafjörður
  { lat: 63.9331, lon: -20.9971 }, // Selfoss
];

/** Hong Kong Transport Department traffic snapshot cameras: keyless English
 * locations XML on DATA.GOV.HK; frames are stills on the TD CCTV host. */
export const DEFAULT_HK_CAMERAS_URL =
  'https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml';
/** The only origin HK camera frames may come from. Verified 2026-10-11: still
 * URLs answer 200 on this host with no redirect hop. */
export const HK_IMAGE_ORIGIN = 'https://tdcctv.data.one.gov.hk/';
/** Above the full TD English catalog (~1,013 cameras) so a default install
 * keeps nearly all of them. Catalog-wide round-robin still applies when the
 * sum of packs exceeds DEFAULT_CCTV_MAX_SOURCES (Norway-style). */
export const DEFAULT_HK_MAX_SOURCES = 1100;
/** Prioritization anchors across Hong Kong Island, Kowloon and the New
 * Territories so a lowered cap keeps territory-wide coverage rather than
 * only the harbour corridor. */
export const HK_ANCHORS = [
  { lat: 22.2819, lon: 114.158 }, // Central
  { lat: 22.2976, lon: 114.1722 }, // Tsim Sha Tsui
  { lat: 22.3827, lon: 114.19 }, // Sha Tin
  { lat: 22.3701, lon: 114.114 }, // Tsuen Wan
  { lat: 22.4503, lon: 114.1688 }, // Tai Po
  { lat: 22.493, lon: 114.139 }, // Fanling
  { lat: 22.391, lon: 113.977 }, // Tuen Mun
  { lat: 22.4445, lon: 114.022 }, // Yuen Long
  { lat: 22.307, lon: 114.26 }, // Tseung Kwan O
];
/** Hard ceiling on the locations XML body. The live English list is ~400 KB
 * for ~1,000 cameras; this only exists so an unbounded upstream cannot be
 * buffered without limit. */
export const HK_MAX_CATALOG_BYTES = 4 * 1024 * 1024;

/** Statens vegvesen (Norway) road cameras: the keyless OGC API Features view
 * of the official DATEX 3.1 CCTV site table, one GeoJSON request for the whole
 * country (~900 cameras). The raw DATEX node needs an account; this view does
 * not. Frames are stills on the agency's camera host. */
export const DEFAULT_VEGVESEN_CCTV_URL =
  'https://ogckart-sn1.atlas.vegvesen.no/ogc/features/v1/collections/datex_3_1:CctvSimple/items?f=application/geo%2Bjson&limit=5000';
/** The only origin Vegvesen camera frames may come from. */
export const VEGVESEN_IMAGE_ORIGIN =
  'https://kamera.atlas.vegvesen.no/api/images/';
/** Live HLS for the ~140 cameras that publish video; only this exact
 * per-camera manifest path is registered. */
export const VEGVESEN_VIDEO_URL = (cameraId) =>
  `https://kamera.vegvesen.no/public/${cameraId}/manifest.m3u8`;
/** Above the ~850 working cameras so the pack keeps them all on its own. The
 * catalog-wide DEFAULT_CCTV_MAX_SOURCES cap still applies across packs and is
 * filled round-robin, so a full default install may thin this pack. */
export const DEFAULT_VEGVESEN_MAX_SOURCES = 900;
/** Hard ceiling on the catalog body. The whole country is ~800 KB. */
export const VEGVESEN_MAX_CATALOG_BYTES = 8 * 1024 * 1024;
/** Prioritization anchors: the largest cities from south to north, so a cap
 * keeps national coverage rather than just the capital region. */
export const NORWAY_ANCHORS = [
  { lat: 59.9139, lon: 10.7522 }, // Oslo
  { lat: 60.3913, lon: 5.3221 }, // Bergen
  { lat: 58.97, lon: 5.7331 }, // Stavanger
  { lat: 63.4305, lon: 10.3951 }, // Trondheim
  { lat: 58.1467, lon: 7.9956 }, // Kristiansand
  { lat: 67.2804, lon: 14.4049 }, // Bodø
  { lat: 69.6492, lon: 18.9553 }, // Tromsø
];

/** Kartverket's keyless point-height API (CC BY 4.0): terrain height above
 * sea level (NN2000), used as the Vegvesen cameras' ground prior because the
 * camera feed's points are 2D. */
export const KARTVERKET_HEIGHT_URL =
  'https://ws.geonorge.no/hoydedata/v1/punkt';
/** Points per request. The API takes up to 50, but above ~20 it answers the
 * extra points from contour lines (`hoydekurver`, metres to ~20 m off) or not
 * at all; at 20 nearly every camera resolves from the 1 m terrain model. */
export const KARTVERKET_MAX_POINTS = 20;
/** Requests in flight at once. The whole country is ~36 requests of
 * 0.6-9.5 s each, so a cold lookup takes ~6-13 s. */
export const KARTVERKET_CONCURRENCY = 8;
/** Deadline for one complete lookup, shared by every request. A lookup cut
 * short by it is resumed on the next refresh, without a backoff. */
export const KARTVERKET_LOOKUP_TIMEOUT_MS = 30 * 1000;
/** One request that takes longer than this counts as a failing service. */
export const KARTVERKET_REQUEST_TIMEOUT_MS = 10 * 1000;
/** The Vegvesen lane's budget, measured from the start of the loader (catalog
 * fetch included), for waiting on heights. Under the 15 s per-provider fetch
 * timeout so this pack is never the catalog's slowest lane. A lookup still
 * running after it keeps filling the cache for the next refresh. */
export const KARTVERKET_CATALOG_WAIT_MS = 12 * 1000;
/** The lane only waits when more than this share of its cameras has no
 * answer yet (a cold cache). A few new cameras or expired misses are looked
 * up in the background instead of holding the refresh. */
export const KARTVERKET_WAIT_MISSING_SHARE = 0.1;
/** A point Kartverket has no height for (some ferry quays and bridges) is not
 * asked about again for this long. */
export const KARTVERKET_NULL_TTL_MS = 6 * 60 * 60 * 1000;
/** After a failing request (408, 429, 5xx, a network error, a request
 * timeout or an unreadable body), no lookup starts for this long, or for the
 * Retry-After the service sent, bounded to [1 min, 1 h]. Longer than the
 * 15-minute catalog refresh (CCTV_SOURCE_CACHE_MS), so a failing service
 * costs one attempt per backoff, not one per refresh. */
export const KARTVERKET_FAILURE_BACKOFF_MS = 30 * 60 * 1000;
export const KARTVERKET_MAX_BACKOFF_MS = 60 * 60 * 1000;
export const KARTVERKET_MAX_RESPONSE_BYTES = 256 * 1024;
/** Plausible Norwegian terrain: below sea level only at the shore, and no road
 * camera sits above ~1,500 m. Anything outside is treated as no height. */
export const KARTVERKET_HEIGHT_RANGE_M = Object.freeze({ min: -20, max: 2500 });
/** Same identity the other CCTV upstream requests send. */
export const KARTVERKET_USER_AGENT = 'gods-eye-view-cctv-proxy/1.0';

/** NYC DOT Traffic Management Center cameras: one keyless JSON list for the
 * five boroughs (~980 cameras). Frames are stills synthesized from each
 * camera UUID on the city's webcam host — never taken from the payload. */
export const NYC_CAMERAS_URL = 'https://webcams.nyctmc.org/api/cameras';
/** The only origin NYC camera frames may come from. The catalog's `imageUrl`
 * is ignored; the registered path is always this origin plus a validated
 * UUID plus `/image`. */
export const NYC_IMAGE_ORIGIN = 'https://webcams.nyctmc.org/api/cameras/';
export const NYC_IMAGE_URL = (id) => `${NYC_IMAGE_ORIGIN}${id}/image`;
export const NYC_CAMERA_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_NYC_MAX_SOURCES = 250;
/** Hard ceiling on the NYC catalog body. The live list is ~980 rows / ~250 KB;
 * this only exists so an upstream that streams an unbounded body cannot be
 * buffered without limit. */
export const NYC_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** Ground-elevation prior in metres. Matches the New York CITY_POIS prior;
 * the client's one-shot ground snap corrects it wherever 3D tiles load. */
export const NYC_GROUND_ELEVATION_M = 10;
/** Prioritization anchors: one per borough so a cap keeps citywide coverage
 * rather than Midtown alone. */
export const NYC_ANCHORS = [
  { lat: 40.758, lon: -73.9855 }, // Manhattan (Times Square)
  { lat: 40.7128, lon: -74.006 }, // Lower Manhattan
  { lat: 40.6782, lon: -73.9442 }, // Brooklyn
  { lat: 40.7282, lon: -73.7949 }, // Queens
  { lat: 40.8448, lon: -73.8648 }, // Bronx
  { lat: 40.5795, lon: -74.1502 }, // Staten Island
];

/** Houston TranStar cameras: one keyless JSON list for the metro (~1,000
 * cameras with a numeric id). Frames are stills synthesized from that id on
 * the city's snapshot host — never taken from the payload. The catalog is
 * served as `application/javascript`; asking for `application/json` gets HTTP
 * 406, so the loader accepts any media type. */
export const HOUSTON_CAMERAS_URL =
  'https://traffic.houstontranstar.org/data/layers/cctvSnapshots_json.js';
/** The only origin Houston camera frames may come from. The catalog's `url`
 * is a `showWin(...)` viewer helper and is ignored; the registered path is
 * always this origin plus `/snapshots/cctv/<id>.jpg`. */
export const HOUSTON_IMAGE_ORIGIN = 'https://www.houstontranstar.org/';
export const HOUSTON_IMAGE_URL = (id) =>
  `${HOUSTON_IMAGE_ORIGIN}snapshots/cctv/${id}.jpg`;
/** Numeric TranStar snapshot ids: 3–5 digits, no leading zero. Id `0` is a
 * different (non-snapshot) camera class in the same list. */
export const HOUSTON_CAMERA_ID_RE = /^[1-9]\d{2,4}$/;
export const DEFAULT_HOUSTON_MAX_SOURCES = 250;
export const HOUSTON_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** Ground-elevation prior in metres. The TranStar payload carries none, and
 * Houston sits a few metres above sea level. */
export const HOUSTON_GROUND_ELEVATION_M = 15;
/** Downtown Houston (Main @ Texas): the primary prioritization anchor. */
export const HOUSTON_DOWNTOWN = { lat: 29.7604, lon: -95.3698 };
export const HOUSTON_ANCHORS = [
  { lat: 29.7604, lon: -95.3698 }, // Downtown
  { lat: 29.739, lon: -95.461 }, // Uptown / Galleria
  { lat: 29.71, lon: -95.398 }, // Texas Medical Center
  { lat: 29.9902, lon: -95.3368 }, // IAH
  { lat: 29.3013, lon: -94.7977 }, // Galveston
];

/** Autostrada del Brennero (A22, Brenner–Modena) webcams: the keyless Open
 * Data Hub (NOI Techpark, South Tyrol) tourism API republishes Autobrennero's
 * own camera list with coordinates, one request for the whole motorway
 * (13 cameras). Frames are stills on the operator's host, refreshed about
 * once a minute. */
export const DEFAULT_A22_CCTV_URL =
  'https://tourism.api.opendatahub.com/v1/WebcamInfo?source=a22&pagesize=200&removenullvalues=true';
/** The only origin A22 camera frames may come from: `km<N>.jpg` per camera. */
export const A22_IMAGE_ORIGIN = 'https://www.autobrennero.it/WebCamImg/';
/** Hard ceiling on the catalog body. The whole motorway is ~45 KB. */
export const A22_MAX_CATALOG_BYTES = 2 * 1024 * 1024;
/** Orthometric ground elevation (m) at each camera, keyed by its motorway
 * kilometre, from the Copernicus GLO-90 DEM via Open-Meteo's elevation API.
 * The feed's coordinates are 2D and the road climbs from the Po valley (~20 m)
 * to the Brenner Pass (~1,370 m), so one flat prior would bury the Alpine
 * cameras. A camera not listed here uses A22_DEFAULT_GROUND_ELEVATION_M. */
export const A22_GROUND_ELEVATION_BY_KM = Object.freeze({
  1: 1365,
  68: 375,
  77: 301,
  100: 219,
  129: 206,
  138: 204,
  159: 175,
  205: 188,
  228: 72,
  240: 38,
  272: 16,
  285: 19,
  313: 40,
});
export const A22_DEFAULT_GROUND_ELEVATION_M = 200;

/** DelDOT CCTV: one keyless statewide JSON catalog; live video via RTMP-over-HTTP (rtmpt:80). */
export const DELDOT_CCTV_URL = 'https://tmc.deldot.gov/json/videocamera.json';
export const DEFAULT_DELDOT_MAX_SOURCES = 300;
export const DELDOT_ANCHORS = [
  { lat: 39.7459, lon: -75.5466 }, // Wilmington (New Castle)
  { lat: 39.1582, lon: -75.5244 }, // Dover (Kent)
  { lat: 38.6906, lon: -75.3877 }, // Georgetown (Sussex)
];

/** King County, WA road cameras: keyless public ArcGIS FeatureServer layer
 * ("King County and WSDOT Traffic Cameras", King County DOT Road Services).
 * GeoJSON with WGS84 point geometry. `outFields` is an explicit list on
 * purpose: the layer also carries asset-administration columns (including
 * staff names in `ModifiedBy`) that must never be fetched. Uniquely among the
 * packs, the county publishes each camera's hardware `Manufacturer`/`Model`
 * (Cohu 3950/3965, Bosch AUTODOME, Axis Q6135-LE, …), carried through as the
 * source's `model`. */
export const KING_COUNTY_CAMERAS_URL =
  'https://services.arcgis.com/Ej0PsM5Aw677QF1W/arcgis/rest/services/TRAFFICCAMERA_POINT_2029/FeatureServer/0/query?where=1%3D1&outFields=AssetID,Location,ImageURL,Live,Model,Manufacturer,Owner,CurrentStatus&f=geojson';
/** Frames come only from the county's own image handler host. */
export const KING_COUNTY_IMAGE_ORIGIN = 'https://info.kingcounty.gov/';
/** The whole catalog is ~125 rows (~59 live county cameras); no thinning by
 * default. */
export const DEFAULT_KING_COUNTY_MAX_SOURCES = 125;
/** Prioritization anchor: Renton, roughly central to the county road network. */
export const KING_COUNTY_ANCHORS = [{ lat: 47.4829, lon: -122.2171 }];
/** Hard ceiling on the King County catalog body. The whole layer is ~125 rows
 * and well under 100 KB; this only exists so an upstream that streams an
 * unbounded body cannot be buffered without limit. */
export const KING_COUNTY_MAX_CATALOG_BYTES = 1024 * 1024;
/**
 * City of Toronto RESCU traffic cameras: the municipal network the province's
 * 511 pack does not cover — downtown arterials plus the Gardiner, DVP, Allen
 * and Lake Shore. One keyless list for the whole city (~336 cameras), from the
 * City's open data portal. It is fetched on every catalog refresh, but the
 * upstream file is not updated often and may lag the live camera network.
 *
 * The list is served as JSONP (`jsonTMCEarthCamerasCallback({...})`); the
 * portal publishes the same data as .xml and .csv beside it.
 */
export const TORONTO_RESCU_LIST_URL =
  'https://opendata.toronto.ca/transportation/tmc/rescucameraimages/Data/tmcearthcameras.json';
/**
 * The only origin Toronto camera frames may come from. The list carries no URL
 * field: frame URLs are BUILT from this origin and a strictly-digits camera
 * number (`loc####.jpg`, the convention the dataset documents), so no upstream
 * field can steer the frame proxy off-host.
 */
export const TORONTO_RESCU_IMAGE_ORIGIN =
  'https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/';
/** The whole city fits under this; the cap exists to stay tunable, not to trim. */
export const DEFAULT_TORONTO_MAX_SOURCES = 336;
/** Yonge / Queen: the prioritization anchor. */
export const TORONTO_DOWNTOWN = { lat: 43.6532, lon: -79.3832 };
/** The city climbs from 76 m at the lake to 209 m at Steeles, so no single
 * number fits: this is the mean across the 336 camera sites. The ground-height
 * sidecar has no Toronto entries yet, so this prior seeds placement; a camera
 * that gains a sidecar entry uses it instead, and the client's ground snap
 * corrects the prior wherever 3D tiles are loaded. */
export const TORONTO_GROUND_ELEVATION_M = 116;
/** Hard ceiling on the RESCU list body. The whole city is ~336 rows and under
 * 60 KB; this only exists so an upstream that streams an unbounded body cannot
 * be buffered without limit. */
export const TORONTO_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** WSDOT Travel Center cameras (Washington State): keyless Esri JSON on the
 * official open-data host — ~1,700 point features in EPSG:3857 (Web Mercator),
 * ETag/Last-Modified served. WSDOT's metadata marks the feed "low volume" use;
 * the catalog is fetched once per CCTV_SOURCE_CACHE_MS refresh. */
export const WSDOT_CAMERAS_URL =
  'https://data.wsdot.wa.gov/travelcenter/Cameras.json';
/** Only frames on WSDOT's own image host are registered; the catalog also
 * lists ~70 partner cameras (Oregon DOT, City of Seattle, lodges, airports)
 * whose own terms apply. */
export const WSDOT_IMAGE_ORIGIN = 'https://images.wsdot.wa.gov/';
export const DEFAULT_WSDOT_MAX_SOURCES = 250;
/** Hard ceiling on the WSDOT catalog body. The live layer is ~400 KB; this
 * only exists so an upstream that streams an unbounded body cannot be
 * buffered without limit. */
export const WSDOT_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** Prioritization anchors: downtown Seattle and Spokane. */
export const WSDOT_ANCHORS = [
  { lat: 47.6062, lon: -122.3321 }, // Seattle
  { lat: 47.6588, lon: -117.426 }, // Spokane
];

/** Camera CATALOGS change rarely; 15 min keeps multi-megabyte upstream list refetches (Austin rows.json + 4 Caltrans districts + TfL + Ontario 511) infrequent. Frames are fetched per-request and are unaffected. */
export const CCTV_SOURCE_CACHE_MS = 15 * 60 * 1000;
/** Per-provider catalog-fetch timeout. Bounds the worst-case refresh so one
 * stalled upstream can't leave getCctvSources (and thus every CCTV route)
 * pending forever — a hung fetch aborts, the loader returns [], and
 * serve-stale/other packs take over. */
export const CCTV_SOURCE_FETCH_TIMEOUT_MS = 15 * 1000;
/** Tarktee's two DATEX feeds (120 and 160 KB) answered in 2 to 16.6 s across
 * ten requests on 2026-10-18, so the shared 15 s timeout dropped the Estonian
 * pack on about a third of loads. Both must arrive for any camera to load. */
export const TARKTEE_FETCH_TIMEOUT_MS = 30 * 1000;
/** Individual CCTV image fetches must settle before the active 10-second
 * client refresh cadence. A bounded miss can fall through to Street View or
 * the synthetic frame instead of leaving the browser preview pending. */
export const CCTV_FRAME_FETCH_TIMEOUT_MS = 8 * 1000;

/** Maximum buffered snapshot size. */
export const CCTV_FRAME_MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Deadline for upstream response headers; live bodies keep streaming afterward. */
export const CCTV_MEDIA_FETCH_TIMEOUT_MS = 15 * 1000;
/** Silence a live body may carry before the relay gives up on it. Twice the
 * header deadline, because a camera that is merely slow between frames is far
 * more common than one that has died mid-stream, and a viewer would rather
 * wait than be dropped. */
export const CCTV_MEDIA_IDLE_TIMEOUT_MS = 30 * 1000;
/** Declared size ceiling for fixed media responses. */
export const CCTV_MEDIA_MAX_BODY_BYTES = 64 * 1024 * 1024;

/**
 * Self-imposed request budgets for keyed camera lists, each kept under the
 * provider's own limit: Ontario 511 allows 10 calls per 60 s, TfL's keyed
 * product 500 per minute; the anonymous TfL figure is conservative and OHGO
 * states about 25 per second. Shared by every process using one cache
 * directory (rateBudget.js).
 */
export const CCTV_RATE_BUDGETS = Object.freeze({
  'ontario-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  tfl: Object.freeze({ limit: 450, windowMs: 60_000 }),
  'tfl-anonymous': Object.freeze({ limit: 30, windowMs: 60_000 }),
  ohgo: Object.freeze({ limit: 20, windowMs: 60_000 }),
  'wsdot-traveler': Object.freeze({ limit: 6, windowMs: 60_000 }),
  // The seven state 511 sites each allow 10 calls per 60 s (their
  // /developers/doc pages); ODOT TripCheck renews its inventory about once a day.
  drivenc: Object.freeze({ limit: 9, windowMs: 60_000 }),
  'idaho-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  'ga-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  udot: Object.freeze({ limit: 9, windowMs: 60_000 }),
  'az-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  'nevada-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  'la-511': Object.freeze({ limit: 9, windowMs: 60_000 }),
  'odot-tripcheck': Object.freeze({ limit: 4, windowMs: 24 * 60 * 60 * 1000 }),
});
/** Longest a camera-list loader waits for a free budget slot. */
export const CCTV_BUDGET_WAIT_MS = 2000;
/**
 * Version of what the camera loaders return. Part of every saved list's
 * fingerprint (packStatus.js): raise it with any change that alters a
 * loader's rows, so lists written by older code are never reused.
 */
export const CCTV_LIST_SCHEMA = 1;
/** Oldest saved camera list served when a refresh fails. */
export const CCTV_LIST_STALE_MAX_MS = 24 * 60 * 60 * 1000;
/**
 * Oldest saved list for packs whose frame URLs are copied verbatim and may
 * rotate (Tarktee, Florida). An older one, up to CCTV_LIST_STALE_MAX_MS, is
 * still served at the first catalog load of a process, but none of its
 * picture addresses is used: its cameras get the waiting card until the
 * new list is in (catalog.js runPack, cctv.js picturesHeld).
 */
export const CCTV_LIST_VOLATILE_STALE_MAX_MS = 30 * 60 * 1000;
/** How long a recorded failure (a negative record) counts for the start-up wait. */
export const CCTV_LIST_NEGATIVE_MS = 24 * 60 * 60 * 1000;
/** Keyed camera lists change rarely and sit at fixed per-camera paths: reuse them for 6 hours. */
export const CCTV_KEYED_LIST_REFRESH_MS = 6 * 60 * 60 * 1000;
/** Environment variables whose values must never be written into a saved list. */
export const CCTV_SECRET_ENV_NAMES = Object.freeze([
  'ONTARIO_511_API_KEY',
  'OTTAWA_CAMERA_CERTIFICATE',
  'TFL_APP_KEY',
  'WSDOT_API_KEY',
  'OHGO_API_KEY',
  'GOOGLE_MAPS_SERVER_API_KEY',
  'GOOGLE_MAPS_API_KEY',
  'DRIVENC_API_KEY',
  'IDAHO_511_API_KEY',
  'GA511_API_KEY',
  'UDOT_API_KEY',
  'AZ511_API_KEY',
  'NEVADA_511_API_KEY',
  'LA511_API_KEY',
  'ODOT_TRIPCHECK_API_KEY',
]);
/**
 * Most catalog slots keyed packs may add on top of the default cap and the
 * ceiling (cap.js); also widens the health map bound. 16,000 holds all
 * thirteen keyed packs (about 14,400 places); raised from 8,000 on
 * 2026-11-21 after the speed check at 23,350 cameras
 * (docs/CCTV-KEYED-PACKS.md, section 2).
 */
export const CCTV_KEYED_SLOTS_CEILING = 16000;

/**
 * OHGO (Ohio DOT) public API: the documented camera list, one request per
 * refresh with every page. Needs a free key (OHGO_API_KEY), sent in the
 * Authorization header, never in a URL.
 */
export const OHGO_CAMERAS_URL =
  'https://publicapi.ohgo.com/api/v1/cameras?page-all=true';
/** Every OHGO camera picture sits under this directory (the `:443` some rows spell is dropped). */
export const OHGO_IMAGE_ORIGIN = 'https://itscameras.dot.state.oh.us/images/';
export const DEFAULT_OHGO_MAX_SOURCES = 1500;
/** Hard ceiling on the OHGO list body. The live list is about 550 KB. */
export const OHGO_MAX_CATALOG_BYTES = 8 * 1024 * 1024;
/** Ground-elevation prior for Ohio cameras; the client's ground snap refines it. */
export const OHGO_GROUND_ELEVATION_M = 250;
export const OHGO_ANCHORS = [
  { lat: 39.9612, lon: -82.9988 }, // Columbus
  { lat: 41.4993, lon: -81.6944 }, // Cleveland
  { lat: 39.1031, lon: -84.512 }, // Cincinnati
  { lat: 41.6528, lon: -83.5379 }, // Toledo
  { lat: 41.0814, lon: -81.519 }, // Akron
  { lat: 39.7589, lon: -84.1916 }, // Dayton
];

/**
 * WSDOT Traveler Information API camera list (Washington State). Needs a free
 * access code (WSDOT_API_KEY), which travels in the query string; the URL is
 * never logged or stored.
 */
export const WSDOT_TRAVELER_CAMERAS_URL =
  'https://wsdot.wa.gov/Traffic/api/HighwayCameras/HighwayCamerasREST.svc/GetCamerasAsJson';
/** Most Washington cameras offered with a key (the rows beyond the keyless cap are reserved slots). */
export const DEFAULT_WSDOT_KEYED_MAX_SOURCES = 2000;
/** Hard ceiling on the Traveler API body. The live list is about 750 KB. */
export const WSDOT_TRAVELER_MAX_CATALOG_BYTES = 8 * 1024 * 1024;

/** Most London JamCams offered with TFL_APP_KEY (the rows beyond the keyless cap are reserved slots). */
export const DEFAULT_TFL_KEYED_MAX_SOURCES = 1000;

/** Longest wait for a state camera list (511 sites and TripCheck). */
export const STATE_LIST_FETCH_TIMEOUT_MS = 30 * 1000;
/** Hard ceiling on a state camera list body. */
export const STATE_LIST_MAX_CATALOG_BYTES = 16 * 1024 * 1024;
/** 511 stills change every few minutes behind a 10 to 60 s cache: ask at most once a minute. */
export const STATE_511_FRAME_REFRESH_MS = 60 * 1000;
/** ODOT TripCheck API: the documented CCTV inventory. The key travels in the Ocp-Apim-Subscription-Key header. */
export const ODOT_TRIPCHECK_INVENTORY_URL =
  'https://api.odot.state.or.us/tripcheck/Cctv/Inventory';
/** ODOT renews the inventory about once a day: reuse the saved list for 24 hours. */
export const ODOT_LIST_REFRESH_MS = 24 * 60 * 60 * 1000;
/** Oldest saved Oregon list served when a refresh fails. */
export const ODOT_LIST_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** ODOT renews a picture about every 5 minutes (the World pack's floor for the same cameras). */
export const TRIPCHECK_FRAME_REFRESH_MS = 5 * 60 * 1000;
/** A live Oregon list is used only when it matches at least this share of the saved Oregon cameras. */
export const ODOT_MIN_SAVED_MATCH_PERCENT = 60;
export const DEFAULT_OREGON_MAX_SOURCES = 2000;
export const OREGON_MAX_SOURCES_CEILING = 4000;
export const OREGON_ANCHORS = Object.freeze([
  Object.freeze({ lat: 45.5152, lon: -122.6784 }), // Portland
  Object.freeze({ lat: 44.9429, lon: -123.0351 }), // Salem
  Object.freeze({ lat: 44.0521, lon: -123.0868 }), // Eugene
  Object.freeze({ lat: 44.0582, lon: -121.3153 }), // Bend
  Object.freeze({ lat: 42.3265, lon: -122.8756 }), // Medford
]);
/** Packs whose pictures follow a per-camera refresh floor (the throttled path in cctv.js). */
export const CCTV_FLOORED_FRAME_PACKS = Object.freeze([
  'world-cameras',
  'oregon',
]);
/**
 * Who keeps its cameras when keyed packs want more than
 * CCTV_KEYED_SLOTS_CEILING places: earlier names first. A keyed pack that is
 * not listed comes after these, in table order (cap.js thinKeyedPacks).
 */
export const CCTV_KEYED_SLOT_PRIORITY = Object.freeze([
  'tfl',
  'ontario',
  'ottawa',
  'wsdot',
  'ohio',
  'north-carolina',
  'idaho',
  'oregon',
  'georgia',
  'utah',
  'arizona',
  'nevada',
  'louisiana',
]);

/**
 * Longest the first catalog load of a process waits for a pack whose last
 * two attempts were both slow (CCTV_BOOTSTRAP_SLOW_FAILS) and empty; the pack
 * then keeps loading and joins the catalog when it answers. 0 waits for every
 * pack, as before, and also serves no saved list older than its pack's
 * maximum age (CCTV_LIST_VOLATILE_STALE_MAX_MS).
 */
export const CCTV_BOOTSTRAP_PATIENCE_MS = 8000;
/** Slow failed attempts in a row that shorten a pack's start-up wait. */
export const CCTV_BOOTSTRAP_SLOW_FAILS = 2;
/** Follow-up assemblies a pack refused by its request budget may ask for in a row. */
export const CCTV_FOLLOW_UP_MAX_TRIES = 3;

/**
 * Frame broker (frameBroker.js) for ordinary still cameras. A last-good
 * request reuses a frame younger than CCTV_FRAME_FRESH_MS; waits
 * CCTV_FRAME_PATIENCE_MS for a running fetch before showing the held frame;
 * calls a held frame live while it is younger than CCTV_FRAME_LIVE_MAX_MS and
 * the last attempt succeeded; never shows a frame older than
 * CCTV_FRAME_STALE_MAX_MS. Failures back off from CCTV_FRAME_BACKOFF_BASE_MS,
 * doubling, up to CCTV_FRAME_BACKOFF_MAX_MS (network failures always wait the
 * base only). A failing camera is logged at most once per
 * CCTV_FRAME_LOG_INTERVAL_MS.
 */
export const CCTV_FRAME_FRESH_MS = 5000;
export const CCTV_FRAME_PATIENCE_MS = 2500;
export const CCTV_FRAME_LIVE_MAX_MS = 20000;
export const CCTV_FRAME_STALE_MAX_MS = 60000;
export const CCTV_FRAME_BACKOFF_BASE_MS = 10000;
/** 10 s, then 20 s: a camera that works again shows within about one refresh. */
export const CCTV_FRAME_BACKOFF_MAX_MS = 20000;
export const CCTV_FRAME_LOG_INTERVAL_MS = 300000;

/**
 * World and Ottawa frames (the throttled path in cctv.js): after a failed
 * refresh the previous picture is shown for at most this many refresh
 * periods (Ottawa 3 min, Oregon 15 min, MLIT 30 min), then the offline card.
 */
export const CCTV_THROTTLED_STALE_REFRESHES = 3;
/**
 * Extra wait on the Ottawa per-camera floor: in one process after the held
 * picture arrived, and on the floor saved on disk from before each request
 * leaves (CCTV_OTTAWA_SETTLE_MARGIN_MS covers a slow request).
 */
export const CCTV_OTTAWA_FLOOR_MARGIN_MS = 1500;
/**
 * The saved Ottawa floor is stamped before a request leaves, and a request
 * may take up to CCTV_FRAME_FETCH_TIMEOUT_MS to reach Ottawa. So when the
 * request has settled (a picture, an error, the timeout) the saved floor is
 * moved, if that is later, to the refresh period plus this margin after
 * that moment. A request reaches Ottawa no later than it settles, so two
 * requests for one camera, from any processes on the cache folder, arrive
 * at least 60.5 s apart. The half second is for a request given up while
 * still on its way: it assumes such a request reaches Ottawa within half a
 * second of the abort, which nothing here can check. It stays 1 s under
 * CCTV_OTTAWA_FLOOR_MARGIN_MS: the held picture arrives after its request
 * settled, so in one process, while that picture is held, the rule "60 s
 * plus that margin after the picture arrived" is the later one and a
 * successful request changes nothing there. A picture that is not held
 * (over 2 MB, or dropped from the picture store) is asked for again at the
 * saved floor: 60.5 s after its request settled, when that is later than
 * 61.5 s after it was sent.
 */
export const CCTV_OTTAWA_SETTLE_MARGIN_MS = 500;

/**
 * Street View stand-in (streetView.js): Google bills every Street View Static
 * request, so the frame route asks it at most CCTV_STREETVIEW_PER_MIN times
 * per 60 s and CCTV_STREETVIEW_PER_DAY times per 24 h over all cameras
 * (GEV_STREETVIEW_PER_MIN / GEV_STREETVIEW_PER_DAY, 0 never asks, at most the
 * _MAX values). 300 a day stays below Google's free 10,000 requests a month.
 * A picture is held for its Cache-Control max-age, at most
 * CCTV_STREETVIEW_MAX_HOLD_MS, CCTV_STREETVIEW_DEFAULT_HOLD_MS without one;
 * without a held picture a camera is asked about at most once per
 * CCTV_STREETVIEW_RETRY_MS. The memory holds at most
 * CCTV_STREETVIEW_MAX_PICTURES pictures and CCTV_STREETVIEW_MAX_BYTES.
 */
export const CCTV_STREETVIEW_PER_MIN = 6;
export const CCTV_STREETVIEW_PER_DAY = 300;
export const CCTV_STREETVIEW_PER_MIN_MAX = 60;
export const CCTV_STREETVIEW_PER_DAY_MAX = 10000;
export const CCTV_STREETVIEW_DEFAULT_HOLD_MS = 30 * 60 * 1000;
export const CCTV_STREETVIEW_MAX_HOLD_MS = 24 * 60 * 60 * 1000;
export const CCTV_STREETVIEW_RETRY_MS = 10 * 60 * 1000;
export const CCTV_STREETVIEW_MAX_PICTURES = 64;
export const CCTV_STREETVIEW_MAX_BYTES = 16 * 1024 * 1024;
/** The daily-cap information line is written at most once per this time. */
export const CCTV_STREETVIEW_LOG_INTERVAL_MS = 60 * 60 * 1000;
/** Names of the two Street View request budgets (rateBudget.js, /api/cctv/status). */
export const CCTV_STREETVIEW_MINUTE_BUDGET = 'streetview-minute';
export const CCTV_STREETVIEW_DAY_BUDGET = 'streetview-day';

/**
 * The still rhythm (rhythm.js, frameBroker.js): a gap between two pictures
 * is learned only when both are dated by the operator and no two upstream
 * answers between their sightings were more than CCTV_RHYTHM_CHAIN_GAP_MS
 * apart; the period is the shortest of the last CCTV_RHYTHM_HISTORY such
 * gaps, and a gap over CCTV_RHYTHM_MAX_PERIOD_MS teaches nothing. Only a
 * learned period of CCTV_RHYTHM_MIN_PERIOD_MS or more (the page's own
 * interval) lets the broker hold a picture until the next is due, less
 * CCTV_RHYTHM_DUE_MARGIN_MS (Last-Modified and Date have whole seconds);
 * every CCTV_RHYTHM_PROBE_EVERY-th cycle it also asks at half the period.
 * After the due time it asks in the plain way (never twice within
 * CCTV_FRAME_FRESH_MS). Without Last-Modified a changed picture is dated by
 * the fetch that saw it only when the answer before was at most
 * CCTV_RHYTHM_CHAIN_GAP_MS earlier. Every CCTV_FRAME_UNCONDITIONAL_EVERY-th
 * upstream request for a camera goes without conditional headers.
 * A Last-Modified more than CCTV_PICTURE_MAX_LAST_MODIFIED_AGE_MS before the
 * operator's Date header is not the picture's time (some servers send the
 * deploy time of a placeholder), and is never sent as If-Modified-Since.
 */
export const CCTV_RHYTHM_MIN_PERIOD_MS = 10_000;
export const CCTV_RHYTHM_MAX_PERIOD_MS = 15 * 60_000;
export const CCTV_RHYTHM_HISTORY = 8;
export const CCTV_RHYTHM_CHAIN_GAP_MS = 15_000;
export const CCTV_RHYTHM_DUE_MARGIN_MS = 2000;
export const CCTV_RHYTHM_PROBE_EVERY = 4;
export const CCTV_FRAME_UNCONDITIONAL_EVERY = 10;
export const CCTV_PICTURE_MAX_LAST_MODIFIED_AGE_MS = 24 * 60 * 60 * 1000;
