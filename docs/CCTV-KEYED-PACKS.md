# CCTV camera packs that use a key

This page explains the camera packs that need, or work better with, a free key
from their provider: what each key changes, the settings, the providers' terms
and limits, how the server keeps those limits, what it saves on disk, what a
picture request answers, and how to check that it all works.

The easy way to add a key is inside the app: open **POWER UP**, scroll to
**CAMERA SOURCES**, open it, paste the key into its row and press **SAVE KEYS**.
The app writes the key into `.env` and restarts its server by itself. Each row
then shows what the camera server reports for that pack: on with its camera
count, key rejected, key not set, still loading, or showing a saved list.

Keys can also go straight into the `.env` file at the top of the checkout.
Write only the variable name and its value, for example `OHGO_API_KEY=` followed
by your key, with nothing in front of the name. A key is never shown in the app,
written to a log, saved in a file other than `.env` or sent to the browser.
After adding or changing a key by hand, restart the app.

## 1. Camera packs that use a key

| Pack                     | Variable                    | Required or optional | What the key changes                                                                                                                                                                                                                                                                |
| ------------------------ | --------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ohio (OHGO)              | `OHGO_API_KEY`              | required             | Without it the pack is off. With it every Ohio DOT camera (about 1,100) is shown.                                                                                                                                                                                                   |
| Ontario 511              | `ONTARIO_511_API_KEY`       | required             | Without it the pack is off. With it every Ontario 511 camera is shown.                                                                                                                                                                                                              |
| Ottawa                   | `OTTAWA_CAMERA_CERTIFICATE` | required             | Without it the pack is off. With it the City of Ottawa traffic cameras are shown.                                                                                                                                                                                                   |
| Washington State (WSDOT) | `WSDOT_API_KEY`             | optional             | With it: every camera, through the documented WSDOT Traveler Information API, plus the few cameras only the public Travel Center layer lists. Without it: the nearest 250 cameras from the public layer.                                                                            |
| London (TfL JamCams)     | `TFL_APP_KEY`               | optional             | With it: every available JamCam. Without it: the nearest 250.                                                                                                                                                                                                                       |
| North Carolina (DriveNC) | `DRIVENC_API_KEY`           | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Idaho 511                | `IDAHO_511_API_KEY`         | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Georgia (511GA)          | `GA511_API_KEY`             | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Utah (UDOT Traffic)      | `UDOT_API_KEY`              | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Arizona (AZ511)          | `AZ511_API_KEY`             | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Nevada 511               | `NEVADA_511_API_KEY`        | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Louisiana (511LA)        | `LA511_API_KEY`             | required             | Without it the pack is off. With it every camera view the site lists is shown (stills only).                                                                                                                                                                                        |
| Oregon (TripCheck)       | `ODOT_TRIPCHECK_API_KEY`    | required             | Without it the pack is off and the 1,176 saved Oregon cameras are shown by the World pack as before. With it the cameras ODOT lists are served live by this pack under their saved ids, saved cameras ODOT does not list stay in the World pack, and cameras new at ODOT are added. |

Where each key is requested (all are free):

- `OHGO_API_KEY`: register at `https://publicapi.ohgo.com/accounts/registration`
  (how keys work: `https://publicapi.ohgo.com/docs/api-key`).
- `ONTARIO_511_API_KEY`: sign up at `511on.ca/my511/register`, then request a
  developer key at `511on.ca/developers/doc`.
- `OTTAWA_CAMERA_CERTIFICATE`: request it with the form under "About the data"
  on `traffic.ottawa.ca`.
- `WSDOT_API_KEY`: enter an email address at `https://wsdot.wa.gov/traffic/api/`
  to receive an access code.
- `TFL_APP_KEY`: sign up at `https://api-portal.tfl.gov.uk/`, subscribe to a
  product and copy its primary key.
- `DRIVENC_API_KEY`: request a developer key at
  `https://www.drivenc.gov/developers/doc`.
- `IDAHO_511_API_KEY`: request a developer key at
  `https://511.idaho.gov/developers/doc`.
- `GA511_API_KEY`: request a developer key at
  `https://511ga.org/developers/doc`.
- `UDOT_API_KEY`: request a developer key at
  `https://udottraffic.utah.gov/developers/doc`.
- `AZ511_API_KEY`: request a developer key at
  `https://www.az511.com/developers/doc`.
- `NEVADA_511_API_KEY`: request a developer key at
  `https://www.nvroads.com/developers/doc`.
- `LA511_API_KEY`: request a developer key at
  `https://www.511la.org/developers/doc`.
- `ODOT_TRIPCHECK_API_KEY`: sign up at
  `https://apiportal.odot.state.or.us/signup` and subscribe to the TripCheck
  API product; the key is its subscription key.

A pack whose required key is missing switches itself off. The server prints
one short information line per pack, for example
`[CCTV] Ohio cameras off: OHGO_API_KEY not set`, and its row in
`/api/cctv/status` says `Key not set: add OHGO_API_KEY to .env`. Washington and
London work without their keys and print nothing; their row says
`No key set (optional: WSDOT_API_KEY)` or `No key set (optional: TFL_APP_KEY)`.

The eight state packs work the same way. Without their keys the server prints
these eight lines, once each:

- `[CCTV] North Carolina cameras off: DRIVENC_API_KEY not set`
- `[CCTV] Idaho cameras off: IDAHO_511_API_KEY not set`
- `[CCTV] Georgia cameras off: GA511_API_KEY not set`
- `[CCTV] Utah cameras off: UDOT_API_KEY not set`
- `[CCTV] Arizona cameras off: AZ511_API_KEY not set`
- `[CCTV] Nevada cameras off: NEVADA_511_API_KEY not set`
- `[CCTV] Louisiana cameras off: LA511_API_KEY not set`
- `[CCTV] Oregon TripCheck cameras off: ODOT_TRIPCHECK_API_KEY not set`

and each row says `Key not set: add <NAME> to .env` (for example
`Key not set: add GA511_API_KEY to .env`). The Oregon line and row are the
standard ones, although the 1,176 saved Oregon cameras are still shown by the
World pack without the key.

## 2. Settings

All of these are optional and go in `.env` like a key.

| Setting                           | Default | Range      | Meaning                                                              |
| --------------------------------- | ------- | ---------- | -------------------------------------------------------------------- |
| `CCTV_OHIO_ENABLED`               | `1`     | `0` or `1` | `0` turns the Ohio pack off even when the key is set.                |
| `CCTV_OHIO_MAX_SOURCES`           | `1500`  | 8 to 3000  | Most Ohio cameras shown.                                             |
| `CCTV_WSDOT_KEYED_MAX_SOURCES`    | `2000`  | 8 to 4000  | Most Washington cameras shown when `WSDOT_API_KEY` is set.           |
| `CCTV_TFL_KEYED_MAX_SOURCES`      | `1000`  | 8 to 2000  | Most London cameras shown when `TFL_APP_KEY` is set.                 |
| `CCTV_NORTH_CAROLINA_ENABLED`     | `1`     | `0` or `1` | `0` turns the North Carolina pack off even when the key is set.      |
| `CCTV_NORTH_CAROLINA_MAX_SOURCES` | `2000`  | 8 to 4000  | Most North Carolina cameras shown (nearest the larger cities first). |
| `CCTV_IDAHO_ENABLED`              | `1`     | `0` or `1` | `0` turns the Idaho pack off even when the key is set.               |
| `CCTV_IDAHO_MAX_SOURCES`          | `1500`  | 8 to 3000  | Most Idaho cameras shown (nearest the larger cities first).          |
| `CCTV_GEORGIA_ENABLED`            | `1`     | `0` or `1` | `0` turns the Georgia pack off even when the key is set.             |
| `CCTV_GEORGIA_MAX_SOURCES`        | `5000`  | 8 to 8000  | Most Georgia cameras shown (nearest the larger cities first).        |
| `CCTV_UTAH_ENABLED`               | `1`     | `0` or `1` | `0` turns the Utah pack off even when the key is set.                |
| `CCTV_UTAH_MAX_SOURCES`           | `3000`  | 8 to 6000  | Most Utah cameras shown (nearest the larger cities first).           |
| `CCTV_ARIZONA_ENABLED`            | `1`     | `0` or `1` | `0` turns the Arizona pack off even when the key is set.             |
| `CCTV_ARIZONA_MAX_SOURCES`        | `1500`  | 8 to 3000  | Most Arizona cameras shown (nearest the larger cities first).        |
| `CCTV_NEVADA_ENABLED`             | `1`     | `0` or `1` | `0` turns the Nevada pack off even when the key is set.              |
| `CCTV_NEVADA_MAX_SOURCES`         | `1500`  | 8 to 3000  | Most Nevada cameras shown (nearest the larger cities first).         |
| `CCTV_LOUISIANA_ENABLED`          | `1`     | `0` or `1` | `0` turns the Louisiana pack off even when the key is set.           |
| `CCTV_LOUISIANA_MAX_SOURCES`      | `1000`  | 8 to 2000  | Most Louisiana cameras shown (nearest the larger cities first).      |
| `CCTV_OREGON_ENABLED`             | `1`     | `0` or `1` | `0` turns the Oregon pack off even when the key is set.              |
| `CCTV_OREGON_MAX_SOURCES`         | `2000`  | 8 to 4000  | Most Oregon cameras shown (nearest the larger cities first).         |
| `CCTV_STREETVIEW_FALLBACK`        | `on`    | `on`/`off` | `off`, `0` or `false`: no Street View stand-in (section 6).          |
| `GEV_STREETVIEW_PER_MIN`          | `6`     | 0 to 60    | Most Street View requests per 60 s, all cameras; 0 never asks.       |
| `GEV_STREETVIEW_PER_DAY`          | `300`   | 0 to 10000 | Most Street View requests per 24 h, all cameras; 0 never asks.       |

`CCTV_MAX_SOURCES` now means this:

- Unset: the catalog holds 7,350 cameras from the packs that need no key, plus
  the cameras of the keyed packs on top. Keyed packs have their own slots, so
  adding a key never changes which cameras a keyless pack shows. With the
  Ohio, Ontario, Washington and London keys the catalog holds about 11,350
  cameras.
- Set: it is the total number of cameras in the catalog, keyed packs
  included.

Keyed packs may add at most 16,000 places (`CCTV_KEYED_SLOTS_CEILING` in
`server/providers/cctv/constants.js`). With the eight keys of today they take
about 6,000 places (catalog about 13,350 cameras). With all thirteen keys they
want about 14,400 (the five waiting packs' sizes are estimates), so all five
waiting states (Georgia, Utah, Arizona, Nevada, Louisiana) then fit with every
camera and no pack gives way. Until 2026-11-21 the limit was 8,000: Georgia would have
shown about 1,500 of about 4,000 cameras and the other four none. When the
keyed packs want more places than the limit, packs earlier in this order keep
all their cameras: London, Ontario, Ottawa, Washington, Ohio,
North Carolina, Idaho, Oregon, Georgia, Utah, Arizona, Nevada, Louisiana. A
later pack gives up its most remote cameras first and may be left with none;
its status row and one log line say so. Keyless packs are never affected. When
`CCTV_MAX_SOURCES` is set, that number is the total and every pack shares it:
the order above and the 16,000 limit do not apply then, and a keyed pack can
take places from a keyless one.

The limit was raised after a speed check on 2026-11-21 on an Apple-silicon laptop
(Chrome 156.0.8078.47, new headless mode, GPU on through ANGLE Metal;
window and canvas 1440 by 900, DPR 1; one extra run at DPR 2 gave the same
figures). Each condition ran three times; each cell is middle / worst. The
terrain heights were saved first with the documented `--warm-terrain`. Frame
time is the time between animation frames over 30 s of turning at 12 degrees
per second; headless Chrome caps the page at 60 Hz, so 16.7 ms means every
frame was on time. Condition (ii) added 9,994 made-up still cameras (sizes of
the five waiting packs: Georgia 4,000, Utah 3,206, Arizona 1,040, Nevada 997,
Louisiana 751) in the browser only; the panel and the layer read 23,350.

| Figure                                                                   | Cameras off    | 13,356 cameras (today)       | 23,350 cameras (all keys)                                          | Limit (today / all keys) |
| ------------------------------------------------------------------------ | -------------- | ---------------------------- | ------------------------------------------------------------------ | ------------------------ |
| Longest pause (100 ms timer gap, switch-on and all turning)              | 110 / 113 ms   | 172 / 194 ms                 | 245 / 247 ms                                                       | 500 / 1,000 ms           |
| Longest long task                                                        | 0 / 0 ms       | 98 / 105 ms                  | 108 / 110 ms                                                       | (information)            |
| Camera count shown after switching Cameras on                            | -              | 254 / 255 ms                 | 541 / 544 ms                                                       | 2.0 / 3.4 s              |
| Frame time p95, whole globe                                              | 16.7 / 16.7 ms | 16.8 / 16.8 ms               | 16.7 / 16.8 ms                                                     | 25 / 33 ms               |
| Frame time p95, London (812 TfL cameras)                                 | 16.7 / 16.7 ms | 16.8 / 16.8 ms               | 16.8 / 16.8 ms                                                     | 25 / 33 ms               |
| Frame time p95, Atlanta (about 2,200 made-up cameras within 0.5 degrees) | -              | -                            | 16.8 / 16.8 ms (p99 worst 33.3 ms)                                 | 33 ms                    |
| Camera list (`GET /api/cctv/sources`, localhost)                         | -              | 9,346,114 bytes in 6 to 9 ms | 15,392,283 bytes (served in the browser; server time not measured) | 1.5 s                    |

With ground heights not yet saved for some cameras (a fresh install, or right
after a key adds cameras), the count first took 8.2 s, because the layer waited
up to 8 s for the heights. Since 2026-11-21 it waits at most 1.5 s: with the
height answers held back 10 s in the browser, the count showed after 1.67 to
1.70 s in three runs (13,348 cameras), and the held-back heights were applied
about 30 s later, the same values as with saved heights.

## 3. Providers, terms and limits

**OHGO (Ohio Department of Transportation).**
Camera list: `https://publicapi.ohgo.com/api/v1/cameras` (all pages in one
request). The key travels in the `Authorization` header, never in a web
address. Terms: `https://publicapi.ohgo.com/docs/terms-of-use`. The API's
welcome page states that ODOT data "is considered public domain". The terms
give 25 requests per second for one key as an example limit (subject to
change). Pictures are JPEG stills on
`https://itscameras.dot.state.oh.us/images/`, refreshed by the provider about
every 5 seconds. Credited in the Data attribution popover.

**WSDOT (Washington State Department of Transportation).**
Two feeds: the documented Traveler Information API
(`https://wsdot.wa.gov/Traffic/api/HighwayCameras/HighwayCamerasREST.svc/GetCamerasAsJson`,
the access code goes in the query string, so that address is never logged or
saved) and the public Travel Center camera layer the app has always used. Both
use the same camera ids, so a camera keeps its id (`wsdot-<number>`) with or
without the key. Use is under the WSDOT travel information disclaimer
(`https://wsdot.wa.gov/about/policies/travel-information-disclaimer`); no rate
limit is stated.

**TfL (Transport for London) JamCams.**
A keyed product allows 500 requests per minute (TfL API portal FAQ). The key
is sent only on the camera list request; pictures come from TfL's public
picture store.

**Ontario 511.**
10 calls per 60 seconds per key.

**City of Ottawa.**
One picture per camera per 60 seconds.

**The 511 state sites (North Carolina, Idaho, Georgia, Utah, Arizona, Nevada,
Louisiana).**
All seven use the same documented camera API, described on each site's
`/developers/doc` page: `https://<site>/api/v2/get/cameras?format=json`. The
key travels in the `key` query parameter, so that address is never logged or
saved. Each site allows ten calls every 60 seconds. Every camera view the site
lists as enabled becomes one camera, with the view's own id. Pictures are stills
at `https://<site>/map/Cctv/<viewId>`; no video is used. Each view of a camera
asks for its picture once a minute. The selected camera has two views (the
panel picture and the picture drawn on the globe), so its picture is fetched at
most twice a minute: measured on 2026-11-21, North Carolina 7 and Idaho 6
fetches in 3 minutes, none refused. The ten-calls limit is documented for the
API calls, and the app makes one list call per site every 6 hours. There is no
server-side minimum interval for these pictures (Ottawa and Oregon have one). A
site's own "no picture" image for an offline camera is shown as the site sends
it.

**Idaho 511.**
Idaho 511's terms say its information is the property of the Idaho
Transportation Department and may not be sold, resold as a value-added product
or distributed for profit. This app is free; anyone who distributes it for
profit must switch the pack off (`CCTV_IDAHO_ENABLED=0`).

**ODOT TripCheck (Oregon).**
ODOT asks for a credit such as 'Camera courtesy of ODOT'; it is shown in the
Data attribution list. The key travels in the `Ocp-Apim-Subscription-Key`
header. The inventory changes about once a day and pictures about every five
minutes. A live list is used only when it matches at least 60 percent of the
1,176 saved Oregon cameras; otherwise one warning line says so and the saved
cameras stay as they are. Camera list:
`https://api.odot.state.or.us/tripcheck/Cctv/Inventory`.

What ODOT publishes about the API, read on 2026-11-21 from its public pages:

- `https://www.tripcheck.com/Pages/API` says the TripCheck API gives developers
  the data shown on ODOT's traveler information site, cameras included, to
  "develop your own integrated applications" (websites and mobile apps), and
  lists the CCTV Inventory feed with a refresh rate of 24 hours. This pack asks
  for the list at most 4 times in 24 hours.
- The Getting Started Guide linked there (version 5, saved 2020-10-21) says a
  subscription key is issued after the subscriber accepts the Terms of Use
  shown inside the developer portal, and that the API answers `429` when its
  request rate limit is exceeded. It states no number for that limit.
- The Terms of Use themselves are shown only inside the portal at subscription,
  so their text is not copied here. Whoever holds the key accepted them when
  subscribing and should keep to them.
- ODOT's FAQ (`https://www.tripcheck.com/Pages/Frequently-Asked-Questions`)
  allows businesses, private citizens and organizations to use TripCheck data
  and images and asks for the credit above.

`CCTV_OREGON_ENABLED=0` turns the pack off without removing the key; the 1,176
saved Oregon cameras stay on either way.

## 4. How the limits are kept

**Request budgets.** The Ohio, Ontario 511, Washington (Traveler API), London
and state-pack camera-list requests first take a slot from a budget that stays
below the provider's limit. Ottawa's list has no budget; it is limited by the
6-hour list reuse below.

| Budget           | Allowed                                                     |
| ---------------- | ----------------------------------------------------------- |
| `ontario-511`    | 9 calls per 60 s (Ontario allows 10)                        |
| `tfl`            | 450 calls per 60 s (TfL allows 500)                         |
| `tfl-anonymous`  | 30 calls per 60 s (London without a key; a cautious figure) |
| `ohgo`           | 20 calls per 60 s                                           |
| `wsdot-traveler` | 6 calls per 60 s                                            |
| `drivenc`        | 9 calls per 60 s (North Carolina allows 10)                 |
| `idaho-511`      | 9 calls per 60 s (Idaho allows 10)                          |
| `ga-511`         | 9 calls per 60 s (Georgia allows 10)                        |
| `udot`           | 9 calls per 60 s (Utah allows 10)                           |
| `az-511`         | 9 calls per 60 s (Arizona allows 10)                        |
| `nevada-511`     | 9 calls per 60 s (Nevada allows 10)                         |
| `la-511`         | 9 calls per 60 s (Louisiana allows 10)                      |
| `odot-tripcheck` | 4 calls per 24 h (Oregon TripCheck)                         |

Two more budgets cap the Street View stand-in of the picture route (section
6): `streetview-minute`, 6 requests per 60 s, and `streetview-day`, 300
requests per 24 h, for all cameras together (`GEV_STREETVIEW_PER_MIN`,
`GEV_STREETVIEW_PER_DAY`).

The budgets are shared by every server process on this checkout (the desktop
app and a browser dev server started from the same folder count together) and
are kept across restarts. If no slot is free within 2 seconds, the pack keeps
showing its saved camera list and tries again later.

**The Ottawa floor.** Ottawa allows each camera to be read at most once a
minute. A server that still holds a camera's last picture reads that camera
again at the earliest 60 seconds plus a 1.5 second safety margin after that
picture arrived. The floor is also saved on disk and shared by every server
process started from the same folder, so a restart, or the browser dev server
and the desktop app running together, does not read a camera early. Before
each request is sent, the saved floor is set to 61.5 seconds later; when the
request has ended (with a picture, an error or the 8 second timeout) it is
moved, if that is later, to 60.5 seconds after that end. So a slow request
still keeps two requests for one camera at least 60.5 seconds apart,
whichever processes send them (the extra half second is for a request given
up at the timeout while it is still on its way). After a failed request the
next try also waits for those 60.5 seconds, and so does a server that does
not hold the picture (one over 2 MB, or pushed out of its picture store).
This holds only when every server process on the folder runs this version:
the browser dev server and the desktop app's own server pick it up when they
restart (quit the app and open it again). Known limit: if a server process
dies or hangs while its Ottawa request is under way, or cannot move the floor
when the request ends (another process holding the lock file for more than
half a second), the floor stays where the stamp put it, and the next request
for that camera may follow that one by as little as 61.5 seconds minus the
time it took to reach Ottawa.

**Camera lists are reused.** A pack's camera list is downloaded again only
when it is older than 6 hours for the keyed packs (Ohio, Ontario, Ottawa,
Washington, London and the seven 511 state packs), 24 hours for Oregon, or 15
minutes for every other pack. London and Washington without their key show
their keyless list, which is downloaded again after 15 minutes, as before the
keyed packs; the 6 hours apply only while `TFL_APP_KEY` or `WSDOT_API_KEY` is
set. A restart inside that time costs no provider call. If a download fails,
the last good list keeps being shown (for up to 24 hours; Oregon's for up to 7
days) instead of the pack disappearing. Estonia (Tarktee) and Florida copy
their picture addresses as the provider gives them, and those can change, so
their saved list counts for 30 minutes only. After a longer break (up to 24
hours) a start still shows their saved cameras at once, but asks none of
their saved picture addresses: those cameras show `WAITING FOR NEXT PICTURE`
until their new list is in, from the one download every start makes
(usually 5 to 25 seconds; 30 when Tarktee's feed times out). If that download
fails, their cameras leave the list, as before.
Each process asks Oregon once a day;
all processes on one cache folder together at most 4 times in 24 hours.

## 5. What is saved on disk

Everything lives in `.gev-cache/cctv/` inside the checkout:

- `list-<pack>.json`: the last good camera list of each pack, with the time it
  was downloaded and the last failure.
- `budget-<name>.json`: the times of recent requests for each request budget.
  The state packs add `list-north-carolina.json`, `list-idaho.json`,
  `list-georgia.json`, `list-utah.json`, `list-arizona.json`,
  `list-nevada.json`, `list-louisiana.json`, `list-oregon.json` and
  `budget-drivenc.json`, `budget-idaho-511.json`, `budget-ga-511.json`,
  `budget-udot.json`, `budget-az-511.json`, `budget-nevada-511.json`,
  `budget-la-511.json`, `budget-odot-tripcheck.json`. A pack without its key
  writes neither. `budget-streetview-minute.json` and
  `budget-streetview-day.json` appear only once Google Street View is asked
  (a Google server key set and the stand-in on).
- `floor-ottawa-frames.json`: when each Ottawa camera may be read next, for
  every server process on this folder: set before each request and moved
  later when a slow request ends (see "The Ottawa floor" in section 4).
- `rate-state.lock.sqlite`: a small lock file that keeps two server processes
  from changing a budget at the same moment.

Never a picture, never a key (Street View pictures are held in memory only).
Deleting the folder is safe: the server
downloads the lists again on its next start (within the budgets).

## 6. What a picture request answers

`GET /api/cctv/frame/<camera id>` always answers with a picture (HTTP 200),
even for an unknown or broken camera id. Two headers say what the picture is:

- `X-CCTV-Frame-State`: `live`, `stale` or `offline`.
- `X-CCTV-Frame-Age-Ms`: how old the picture is, in milliseconds. Present only
  for `live` and `stale`.

The three states:

- `live`: the camera's own, current picture.
- `stale`: the camera's own picture, but an older one, shown because the
  camera is slow or its last attempt failed.
- `offline`: not a picture from the camera (the placeholder card, a Street
  View picture or a maintenance card).

**`lastGood=1`.** The app's picture elements ask with `?lastGood=1` (a
browser's image request counts the same, unless the address says
`lastGood=0`). Such a request may reuse a picture fetched less than 5 seconds
ago, and while a camera is slow or failing it gets the last good picture,
marked `stale`. A plain request (curl, tools) to an ordinary camera always asks
the camera and never gets a held picture. World, Oregon and Ottawa cameras
follow their provider's refresh floor for every request (see the one-minute
rule below).

**The one-minute rule.** A held picture is shown for at most one minute. After
that a failing camera shows the "CAMERA OFFLINE" card until it answers again.
World, Oregon and Ottawa cameras, which may only be read every few minutes,
keep their last picture for at most three of their refresh periods (Ottawa 3
minutes).

**The Street View stand-in.** With a Google server key
(`GOOGLE_MAPS_SERVER_API_KEY`, else `GOOGLE_MAPS_API_KEY`), a camera with no
usable picture is shown as Google's Street View photo of its spot,
marked `offline` with `X-CCTV-Source: streetview`. Google bills every such
request, so the server keeps it small:

- `CCTV_STREETVIEW_FALLBACK=off` (or `0`, `false`) never asks Google; the
  camera then shows the card, exactly as without a key.
- A Street View photo is kept in memory and answers the camera's following
  requests for as long as Google's own `Cache-Control` allows (at most 24
  hours; 30 minutes when it gives no `max-age`; never with `no-store` or
  `no-cache`). At most 64 photos and 16 MB are kept, the oldest dropped first,
  one per camera and position.
- A camera without a kept photo is asked about at most once in 10 minutes,
  also after Google answered "no picture here" or with an error.
- The two budgets of section 4 hold for all cameras together. Over either,
  the camera shows the card. When the daily one is used up, one information
  line says so, at most once an hour, without key or address.

300 a day stays below Google's free 10,000 Street View Static requests a month,
so with the defaults the stand-in cannot cause a charge (unless something else
on the same billing account uses that allowance). A forwarded request
(through a reverse proxy) never reaches it, and neither does a World, Oregon
or Ottawa camera inside its refresh floor, nor a picture request that carries
`standIn=0` (the LIVE wall's, which shows no Street View photo): that one gets
the card, as without a key.

**The card.** A clear 960 by 540 card with one of five headlines:
`CAMERA OFFLINE`, `WAITING FOR NEXT PICTURE`, `NO PICTURE AVAILABLE`,
`CAMERA UNDER MAINTENANCE`, `LIVE VIDEO CAMERA`.

## 7. Checking it

`GET /api/cctv/status` (for example `http://localhost:4173/api/cctv/status`)
returns a small JSON answer: one row per camera pack under `packs`, the
catalog's facts under `catalog`, the request budgets under `budgets` and
picture counters under `frames`. How to read a pack row:

- `state`: `ok` (cameras loaded), `stale` (showing the saved list),
  `empty`, `error`, `key-missing`, `disabled`, `opt-in` or `loading`.
- `count`: cameras from this pack in the catalog; `available`: cameras the
  provider offered.
- `keyEnv`, `keySet`, `keyRejected`: the key's variable name (never its
  value), whether it is set, and whether the provider refused it.
  `keyRejected: true` means the key is wrong, whatever the `state` says.
- `message`: a short plain-English note, empty when there is nothing to say.
  A keyed pack that the keyed camera slots could not hold in full says so here,
  for example `Showing 1532 of 4000 cameras: the keyed camera slots are full`
  (also `Showing 0 of 2090 cameras: ...` for a pack left without room).

The two Street View budgets are listed under `budgets` while a Google server
key is set and the stand-in is on.

An internal error while answering a picture is still answered with the card
and noted in the server log, at most once per camera every 5 minutes, as
`[CCTV] camera frame unavailable: id=... pack=unknown reason=exception-<type>
failures=1 message=<reason>`. The reason is the error's text without the value
of any configured key, from its first 2,000 characters only, with every
address, every `name=value` pair, the word after `Bearer`, `APIKEY` or `Basic`
and every run of 24 or more letters, digits and `_-+/=%` (the shape of a key)
taken out, cut to 120 characters.

`catalog.keyedSlots` says how the keyed camera slots are used: `limit` (16,000,
or `null` when `CCTV_MAX_SOURCES` is set), `wanted` (places the keyed packs
asked for), `served` (places they got) and `thinned` (each pack that gave way,
with `wanted` and `kept`).

A five-line manual check:

1. Start the app and turn the cameras on.
2. Open an Ohio camera (near Columbus or Cleveland) and confirm a picture.
3. Unplug the network (or turn Wi-Fi off) and confirm the last picture stays
   for about a minute.
4. Confirm it then changes to the "CAMERA OFFLINE" card.
5. Plug the network back in and confirm the picture returns within a few
   seconds.

## 8. Changelog text

```md
- Add Ohio road cameras from the documented OHGO Public API (Ohio Department
  of Transportation) as a CCTV pack, on when `OHGO_API_KEY` is set. With
  `WSDOT_API_KEY`, Washington shows every camera through the WSDOT Traveler
  Information API plus the few only the public Travel Center layer lists;
  with `TFL_APP_KEY`, London shows every available JamCam. Keyed packs get
  their own catalog slots, so a key never changes what a keyless pack shows.
  Camera lists are saved in `.gev-cache/cctv/` and reused for 6 hours (keyed
  packs) or 15 minutes, and a failed refresh keeps the last good list.
  Request budgets shared by every server process keep Ontario 511 under 10
  calls per 60 s and TfL under 500 per minute, and Ottawa cameras are read at
  most once per 60 s across restarts. Picture answers carry
  `X-CCTV-Frame-State` (`live`, `stale`, `offline`) and
  `X-CCTV-Frame-Age-Ms`; with `lastGood=1` a slow or failing camera keeps its
  last picture for at most one minute, then shows a clear "CAMERA OFFLINE"
  card. A frame request always answers with a picture. New
  `/api/cctv/status` route with one row per pack ("key not set" and the
  rest).
- Add road cameras from North Carolina (DriveNC), Idaho 511, Georgia (511GA),
  Utah (UDOT Traffic), Arizona (AZ511), Nevada 511 and Louisiana (511LA)
  through their shared, documented 511 camera API, and an Oregon pack on the
  documented ODOT TripCheck API. Each pack is on when its key is set and off
  with a "key not set" note when it is not; stills only. With
  `ODOT_TRIPCHECK_API_KEY`, the Oregon cameras ODOT lists are served live under
  their saved ids and the World pack keeps the rest, so no camera is shown
  twice and none is lost. Request budgets keep each 511 site under ten calls
  per 60 s and TripCheck at 4 calls per 24 h. When the keyed packs want more
  than 16,000 places, later packs give way in a fixed order and say so; keyless
  packs never change.
- The CCTV Street View stand-in (a camera with no picture while a Google
  server key is set) now has an off switch (`CCTV_STREETVIEW_FALLBACK=off`),
  reuses each Google photo for its cache time (at most 24 h), asks about a
  camera at most once in 10 minutes otherwise, and keeps to 6 requests a
  minute and 300 a day (`GEV_STREETVIEW_PER_MIN`, `GEV_STREETVIEW_PER_DAY`),
  below Google's free monthly allowance. London and Washington without their
  keys refresh their camera lists every 15 minutes again, a camera that works
  again is asked after at most 20 s, and an error in the picture route logs
  its reason without addresses or keys.
```

No fragment is added to `changelog.d/`: file names there must start with an
upstream pull-request number (scripts/assemble-changelog.mjs), and this
checkout has none.

## 9. If this is offered upstream

These shared documents were left alone on purpose and would then need edits:

- `.env.example`: `OHGO_API_KEY`, `CCTV_OHIO_ENABLED`, `CCTV_OHIO_MAX_SOURCES`,
  `CCTV_WSDOT_KEYED_MAX_SOURCES`, `CCTV_TFL_KEYED_MAX_SOURCES`, `TFL_APP_KEY`
  and `WSDOT_API_KEY` (the last two are read by
  `server/providers/cctv/sources.js` and `wsdot.js` but missing from the file);
  and the `CCTV_MAX_SOURCES` line (unset: 7,350 plus the keyed packs' cameras;
  set: the total). For the state packs: the eight key names
  (`DRIVENC_API_KEY`, `IDAHO_511_API_KEY`, `GA511_API_KEY`, `UDOT_API_KEY`,
  `AZ511_API_KEY`, `NEVADA_511_API_KEY`, `LA511_API_KEY`,
  `ODOT_TRIPCHECK_API_KEY`) and the sixteen settings of section 2
  (`CCTV_<TOKEN>_ENABLED` and `CCTV_<TOKEN>_MAX_SOURCES` for `NORTH_CAROLINA`,
  `IDAHO`, `GEORGIA`, `UTAH`, `ARIZONA`, `NEVADA`, `LOUISIANA`, `OREGON`).
- `DATA_SOURCES.md`: an OHGO row and note; updated notes for WSDOT (Traveler
  API with a key), Ontario 511 (request budget), Ottawa (floor kept across
  restarts) and TfL (every JamCam with a key). Eight rows for the state packs:
  endpoint, terms, key status, caching (6 hours, Oregon 24 hours), Idaho's
  not-for-profit clause and ODOT's "Camera courtesy of ODOT" credit.
- `docs/CCTV_INTEGRATION.md`: the owner list (Ohio and the eight state packs),
  keyed packs reserve their own slots, the last-good rule, and
  `/api/cctv/status`.
- `docs/CURRENT-STATE.md`: the new pack, the saved lists and the frame states;
  the eight state packs, the keyed-slot priority and the Oregon deduplication.
- `README.md`: the camera count.
- `SECURITY.md`: camera lists, not pictures, are saved on disk, without
  credentials.
- `TESTING.md`: the manual check of section 7.
- Waiting since 22 November 2026: `docs/CURRENT-STATE.md` a paragraph on the
  LIVE camera wall, FOLLOW THE SUN and the camera panel finish (notes fold,
  grouped counts, bigger view and save; [CCTV-CLIENT-STATES.md](CCTV-CLIENT-STATES.md)
  section 9); `SECURITY.md` the additions of that night's security review: the
  camera lists and request budgets saved in `.gev-cache/cctv`, the keyed camera
  sources and how each key travels, the route `/api/cctv/status` and the 13
  camera key names Provider Settings may write (server review, finding 3; its
  live-video lease sentence is already corrected), and a word on the Mac app:
  the trade-offs of its macOS permissions and of its browser engine that never
  updates, its two log files and its test switches (desktop review, first info
  note); with them the Street View stand-in's switch and caps (section 6) and
  the route `POST /api/voice/status`, which answers only whether the OpenAI and
  Gemini keys are set.
